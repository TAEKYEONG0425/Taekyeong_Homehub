// StayOps — 경쟁가 하루 4회(KST) 자동 수집 스케줄 계산
//
// 태경 님 요청(2026-12-12): "경쟁사 가격을 하루 4번(11시·16시·19시·22시) 긁어오게 해줘".
//   - 전에는 매일 17:00 KST 한 번이었다(그 전에는 3시간마다).
//   - 기본 시각: 11:00 / 16:00 / 19:00 / 22:00 KST — `STAYOPS_COMPETITOR_TIMES`로 바꿀 수 있다.
//     (예: STAYOPS_COMPETITOR_TIMES="09:00,13:00,18:00,21:00", 형식이 틀린 값은 버리고 기본값으로 돌아간다)
//
// 계산은 KST(+09:00, 서머타임 없음) 고정 오프셋으로 한다. 서버 TZ가 무엇이든
// (systemd는 TZ=Asia/Seoul, 테스트는 임의) 같은 시각에 돌게 하려는 것이다.
// 순수 함수만 두어 타이머 없이 테스트한다 — 실제 타이머는 server.js가 건다.
const path = require('path');
const os = require('os');

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// 하루 4회 기본 시각 (KST). 태경 님 확정: 11:00 / 16:00 / 19:00 / 22:00.
const DEFAULT_TIMES = Object.freeze(['11:00', '16:00', '19:00', '22:00']);
const DEFAULT_TIMES_ENV = 'STAYOPS_COMPETITOR_TIMES';
// 예전 단일 시각(매일 17:00) 호환용 — 옛 함수 이름은 이 시각을 기본값으로 쓴다.
const DAILY_HOUR_KST = 17;

const two = (n) => String(n).padStart(2, '0');

// now를 KST 벽시계로 본 연·월·일·시·분. (UTC 성분에 +9시간을 더한 값을 쓴다)
function kstDateParts(now) {
  const t = new Date(new Date(now).getTime() + KST_OFFSET_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate(), h: t.getUTCHours(), min: t.getUTCMinutes() };
}
// KST 기준 그 날의 hour:minute:00을 실제 UTC 시각(Date)으로.
function kstAt(y, m, d, hour = DAILY_HOUR_KST, minute = 0) {
  return new Date(Date.UTC(y, m, d, hour, minute, 0, 0) - KST_OFFSET_MS);
}

// '11', '11:00', '9:05' → '11:00' / '09:05'. 형식이 틀리면 null.
function parseTimeToken(token) {
  const m = String(token == null ? '' : token).trim().match(/^(\d{1,2})(?::(\d{1,2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] == null ? 0 : m[2]);
  if (!Number.isInteger(h) || h < 0 || h > 23) return null;
  if (!Number.isInteger(min) || min < 0 || min > 59) return null;
  return `${two(h)}:${two(min)}`;
}

// 시각 목록을 오름차순·중복 제거로 정리한다. 비면 기본 4회로 돌아간다.
function normalizeTimes(times) {
  const list = (Array.isArray(times) ? times : String(times == null ? '' : times).split(/[,;\s]+/))
    .map(parseTimeToken)
    .filter(Boolean);
  const uniq = [...new Set(list)].sort();
  return uniq.length ? uniq : [...DEFAULT_TIMES];
}

// STAYOPS_COMPETITOR_TIMES 값 해석 — { times, source, invalid }.
//  · 없음/빈 값 → 기본 4회(default)
//  · 하나라도 쓸 수 있는 시각이 있으면 그것만 쓴다(env)
//  · 전부 형식이 틀리면 기본 4회로 되돌리고 invalid에 남긴다(수집이 멈추지 않게)
function parseScheduleTimes(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return { times: [...DEFAULT_TIMES], source: 'default', invalid: [] };
  const parts = raw.split(/[,;\s]+/).filter(Boolean);
  const times = [];
  const invalid = [];
  for (const p of parts) {
    const t = parseTimeToken(p);
    if (t) times.push(t); else invalid.push(p);
  }
  if (!times.length) return { times: [...DEFAULT_TIMES], source: 'default', invalid };
  return { times: normalizeTimes(times), source: 'env', invalid };
}
function scheduleTimesFromEnv(env = process.env) {
  return parseScheduleTimes(env && env[DEFAULT_TIMES_ENV]);
}

// '11:00·16:00·19:00·22:00' — 로그·화면 표기
function formatTimes(times) {
  return normalizeTimes(times).join('·');
}

function minutesOf(t) { const [h, m] = t.split(':').map(Number); return h * 60 + m; }

// 다음 수집 시각 — 오늘 남은 시각 중 지금보다 뒤인 첫 시각, 없으면 내일 첫 시각.
// 지금이 정확히 그 시각이면 **다음**(내일 그 시각 또는 그 뒤 시각)을 준다(같은 순간에 두 번 돌지 않게).
function nextRunAt(now = new Date(), times = DEFAULT_TIMES) {
  const list = normalizeTimes(times);
  const nowMs = new Date(now).getTime();
  const p = kstDateParts(now);
  for (const t of list) {
    const [h, m] = t.split(':').map(Number);
    const at = kstAt(p.y, p.m, p.d, h, m);
    if (at.getTime() > nowMs) return at;
  }
  const [h, m] = list[0].split(':').map(Number);
  const t = new Date(Date.UTC(p.y, p.m, p.d) + DAY_MS);
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), h, m, 0, 0) - KST_OFFSET_MS);
}

// 지금(=now) 시점에서 이미 지나간 가장 최근 수집 시각. 오늘 첫 시각 전이면 어제 마지막 시각.
function lastRunAt(now = new Date(), times = DEFAULT_TIMES) {
  const list = normalizeTimes(times);
  const nowMs = new Date(now).getTime();
  const p = kstDateParts(now);
  for (let i = list.length - 1; i >= 0; i--) {
    const [h, m] = list[i].split(':').map(Number);
    const at = kstAt(p.y, p.m, p.d, h, m);
    if (at.getTime() <= nowMs) return at;
  }
  const [h, m] = list[list.length - 1].split(':').map(Number);
  const t = new Date(Date.UTC(p.y, p.m, p.d) - DAY_MS);
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), h, m, 0, 0) - KST_OFFSET_MS);
}

// 밀린 수집이 있는지 — 마지막 성공 수집이 가장 최근 수집 시각보다 이전이면 true.
//  · 서버가 그 시각에 꺼져 있었거나(cron이 아니라 Node 타이머라 재기동이 필요하다),
//  · 그 시각 이후에 처음 켜진 경우 한 번은 받아 두게 한다.
function isRunMissed(now, lastCollectedAt, times = DEFAULT_TIMES) {
  const boundary = lastRunAt(now, times);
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
//  - catchUp:   데이터는 있는데 가장 최근 수집 시각을 놓침 → 곧바로 한 번 받아 채운다.
//  - nextRunAt: 다음 수집 시각(하루 4회 중 다음 것).
function planSchedule({ now = new Date(), lastCollectedAt = null, hasData = false, times = DEFAULT_TIMES } = {}) {
  const list = normalizeTimes(times);
  const next = nextRunAt(now, list);
  const bootstrap = !hasData;
  const catchUp = !bootstrap && isRunMissed(now, lastCollectedAt, list);
  return {
    times: list,
    timesText: formatTimes(list),
    nextRunAt: next,
    nextRunAtKst: formatKst(next),
    bootstrap,
    catchUp,
    // 곧바로 한 번 돌릴지(부트스트랩·밀린 수집). 타이머는 nextRunAt에 다시 건다.
    runNow: bootstrap || catchUp,
  };
}

// ---- 예전 단일 시각(매일 17:00) API 호환 -----------------------------------
// 다른 코드·지난 테스트가 부르는 이름은 그대로 두되, 내부는 위 다중 시각 계산을 쓴다.
function nextDailyRunAt(now = new Date(), hour = DAILY_HOUR_KST) {
  return nextRunAt(now, [`${two(hour)}:00`]);
}
function lastDailyRunAt(now = new Date(), hour = DAILY_HOUR_KST) {
  return lastRunAt(now, [`${two(hour)}:00`]);
}
function isDailyRunMissed(now, lastCollectedAt, hour = DAILY_HOUR_KST) {
  return isRunMissed(now, lastCollectedAt, [`${two(hour)}:00`]);
}
function planDailySchedule({ now = new Date(), lastCollectedAt = null, hasData = false, hour = DAILY_HOUR_KST } = {}) {
  return planSchedule({ now, lastCollectedAt, hasData, times: [`${two(hour)}:00`] });
}

module.exports = {
  KST_OFFSET_MS, DAILY_HOUR_KST, DAY_MS,
  DEFAULT_TIMES, DEFAULT_TIMES_ENV,
  kstDateParts, kstAt,
  parseTimeToken, normalizeTimes, parseScheduleTimes, scheduleTimesFromEnv, formatTimes, minutesOf,
  nextRunAt, lastRunAt, isRunMissed,
  formatKst, humanizeDelay, planSchedule, autoCollectEnabled,
  // 예전 이름(호환)
  nextDailyRunAt, lastDailyRunAt, isDailyRunMissed, planDailySchedule,
};
