// StayOps — 경쟁가 매일 17:00(KST) 자동 수집 스케줄 계산
//
// 태경 님 요청(2026-12-12): "두시간 말고 매일 오후 5시에 긁어오게 하고 수동으로
// 긁어올 수 있게 새로고침 넣어줘". 서버가 3시간마다 긁던 것을 **매일 17:00 KST 한 번**으로
// 바꾸고, 언제든 [지금 가격 새로고침]으로 다시 받을 수 있게 한다.
//
// 계산은 KST(+09:00, 서머타임 없음) 고정 오프셋으로 한다. 서버 TZ가 무엇이든
// (systemd는 TZ=Asia/Seoul, 테스트는 임의) 같은 시각에 돌게 하려는 것이다.
// 순수 함수만 두어 타이머 없이 테스트한다 — 실제 타이머는 server.js가 건다.
const path = require('path');
const os = require('os');

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAILY_HOUR_KST = 17; // 오후 5시
const DAY_MS = 24 * 60 * 60 * 1000;

// now를 KST 벽시계로 본 연·월·일·시. (UTC 성분에 +9시간을 더한 값을 쓴다)
function kstDateParts(now) {
  const t = new Date(new Date(now).getTime() + KST_OFFSET_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate(), h: t.getUTCHours(), min: t.getUTCMinutes() };
}
// KST 기준 그 날의 hour:00:00을 실제 UTC 시각(Date)으로.
function kstAt(y, m, d, hour = DAILY_HOUR_KST) {
  return new Date(Date.UTC(y, m, d, hour, 0, 0, 0) - KST_OFFSET_MS);
}

// 다음 17:00 KST. 지금이 정확히 17:00:00이면 **내일** 17:00을 준다(같은 순간에 두 번 돌지 않게).
function nextDailyRunAt(now = new Date(), hour = DAILY_HOUR_KST) {
  const p = kstDateParts(now);
  let target = kstAt(p.y, p.m, p.d, hour);
  if (target.getTime() <= new Date(now).getTime()) target = new Date(target.getTime() + DAY_MS);
  return target;
}

// 지금(=now) 시점에서 이미 지나간 가장 최근 17:00 KST. 오늘 17:00 전이면 어제 17:00.
// "오늘 17:00 수집을 놓쳤는지"를 판단할 때 쓴다.
function lastDailyRunAt(now = new Date(), hour = DAILY_HOUR_KST) {
  const p = kstDateParts(now);
  let target = kstAt(p.y, p.m, p.d, hour);
  if (target.getTime() > new Date(now).getTime()) target = new Date(target.getTime() - DAY_MS);
  return target;
}

// 밀린 17:00 수집이 있는지 — 마지막 성공 수집이 최근 17:00 경계보다 이전이면 true.
//  · 서버가 17:00에 꺼져 있었거나(cron이 아니라 Node 타이머라 재기동이 필요하다),
//  · 17:00 이후에 처음 켜진 경우 그날 한 번은 받아 두게 한다.
function isDailyRunMissed(now, lastCollectedAt, hour = DAILY_HOUR_KST) {
  const boundary = lastDailyRunAt(now, hour);
  if (!lastCollectedAt) return true;
  const t = new Date(lastCollectedAt).getTime();
  if (!Number.isFinite(t)) return true;
  return t < boundary.getTime();
}

// 자동 수집을 켜 둁지 정한다.
//  · STAYOPS_COMPETITOR_AUTOCOLLECT=0 → 끔 / =1 → 강제로 켜기
//  · 지정이 없으면 운영(haemil)에서는 켜고, 테스트처럼 STATE_FILE 을 임시 폴더로 돌렸을 때만 끈다.
//    (2026-12-12 전에는 STATE_FILE 이 있으면 무조건 꺼서, 운영 /etc/stayops.env 가
//     STATE_FILE 을 넘기는 바람에 3시간 자동 수집이 한 번도 안 돌았다 — 매일 17:00도 그대로 죽었을 것이다.)
function autoCollectEnabled(env = process.env, opts = {}) {
  const flag = env.STAYOPS_COMPETITOR_AUTOCOLLECT;
  if (flag === '0') return false;
  if (flag === '1') return true;
  const tmp = path.resolve(opts.tmpdir || os.tmpdir());
  const sf = env.STATE_FILE;
  if (sf && path.resolve(sf).startsWith(tmp + path.sep)) return false;
  return true;
}

// 사람이 읽는 KST 표기 — '2026-12-12 17:00'
function formatKst(date) {
  const p = kstDateParts(date);
  const two = (n) => String(n).padStart(2, '0');
  return `${p.y}-${two(p.m + 1)}-${two(p.d)} ${two(p.h)}:${two(p.min)}`;
}

// '약 3시간 12분 뒤' — 기동 로그에 다음 실행까지 얼마나 남았는지 보여 준다.
function humanizeDelay(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 60000)); // 분 단위(반올림)
  const d = Math.floor(total / 1440);
  const h = Math.floor((total % 1440) / 60);
  const m = total % 60;
  const parts = [];
  if (d) parts.push(`${d}일`);
  if (h) parts.push(`${h}시간`);
  if (m || !parts.length) parts.push(`${m}분`);
  return '약 ' + parts.join(' ') + ' 뒤';
}

// 기동 시 무엇을 할지 한 번에 정한다(서버가 그대로 따른다).
//  - bootstrap: 저장된 경쟁가가 하나도 없음 → 곧바로 한 번 받아 화면을 채운다.
//  - catchUp:   데이터는 있는데 오늘 17:00 수집을 놓침 → 곧바로 한 번 받아 채운다.
//  - nextRunAt: 다음 17:00 KST.
function planDailySchedule({ now = new Date(), lastCollectedAt = null, hasData = false, hour = DAILY_HOUR_KST } = {}) {
  const nextRunAt = nextDailyRunAt(now, hour);
  const bootstrap = !hasData;
  const catchUp = !bootstrap && isDailyRunMissed(now, lastCollectedAt, hour);
  return {
    hour,
    nextRunAt,
    nextRunAtKst: formatKst(nextRunAt),
    bootstrap,
    catchUp,
    // 곧바로 한 번 돌릴지(부트스트랩·밀린 수집). 타이머는 nextRunAt에 다시 건다.
    runNow: bootstrap || catchUp,
  };
}

module.exports = {
  KST_OFFSET_MS, DAILY_HOUR_KST, DAY_MS,
  kstDateParts, kstAt, nextDailyRunAt, lastDailyRunAt, isDailyRunMissed,
  formatKst, humanizeDelay, planDailySchedule, autoCollectEnabled,
};
