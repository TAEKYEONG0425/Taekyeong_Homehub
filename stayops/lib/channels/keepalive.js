// StayOps — 채널 세션 유지(Keep-Alive).
//
// 왜 필요한가(2026-12-12 태경 님 지시 #7):
//   파트너센터 세션은 몇 시간 쓰지 않으면 만료된다. 만료되면 현황 카드가 '세션 만료'가 되고,
//   다시 로그인할 때 기기 인증·캡차가 끼어든다. 그래서 **이미 정상 로그인/세션이 살아 있는 채널만**
//   일정 주기로 가벼운 sync(현황 읽기) 작업을 넣어 세션을 따뜻하게 유지한다.
//
// 2026-12-19 개선(아고다·네이버 내부 API 1차 + 킵얼라이브):
//   - 기본 주기를 90분 → **40분**(30~45분 대역)으로 줄인다. STAYOPS_KEEPALIVE_MS 로 바꿀 수 있다.
//   - 읽기(sync)가 내부 API 우선으로 바뀌어(agoda·naver) 한 번의 유지 확인이 훨씬 가볍다.
//   - close/open(bulk-apply 포함)처럼 **쓰기 작업이 큐에 대기 중이면** 유지 작업을 넣지 않고
//     reason:'write_queued' 로 비켜 준다(쓰기를 막지 않는다 — non-blocking).
//   - 같은 주기 안의 최근 실패(인증·보안 차단 외)는 reason:'recent_error' 로 건너뛰어
//     실패 채널을 연달아 깨우지 않는다(스팸 방지).
//   - 채널별 건강 상태(state·reason·code·nextAt)를 decide 결과에 담고 healthOf() 로 묶어 준다.
//     서버는 /api/channels/keepalive 로 그대로 내려준다.
//
// 계정 잠김 방지(필수 안전장치):
//   - bad_credentials·bot_challenge·otp_required·captcha_required·account_locked 같은
//     인증·보안 차단 상태의 채널은 **절대 자동 재시도하지 않는다**(비밀번호를 반복해 넣다 잠그는 일 방지).
//   - 이미 대기 중인 작업이 있으면 새로 만들지 않는다.
//   - 최근에 값을 읽은 채널(기본 주기의 2/3 이내)은 건드리지 않는다.
'use strict';
const path = require('path');
const os = require('os');
const statusText = require('./status-text');

// 40분 — 30~45분 권장 대역. 환경변수 STAYOPS_KEEPALIVE_MS(>= 60초)로 바꿀 수 있다.
const DEFAULT_INTERVAL_MS = 40 * 60 * 1000;
// 호환용 상한 — freshMs() 는 min(이 값, 주기의 2/3).
const DEFAULT_FRESH_MS = 60 * 60 * 1000;

// 자동 세션 유지를 켤지 — 운영(haemil)은 켜고, 테스트처럼 STATE_FILE 을 임시 폴더로 돌렸을 때는 끈다.
// STAYOPS_KEEPALIVE=1 강제 / =0 정지. (경쟁가 자동 수집과 같은 규칙 — lib/competitor-schedule.js 참고)
function keepAliveEnabled(env = process.env, opts = {}) {
  const flag = env.STAYOPS_KEEPALIVE;
  if (flag === '0' || flag === 'false') return false;
  if (flag === '1') return true;
  const tmp = path.resolve(opts.tmpdir || os.tmpdir());
  const sf = env.STATE_FILE;
  if (sf && path.resolve(sf).startsWith(tmp + path.sep)) return false;
  return true;
}

function intervalMs(env = process.env) {
  const raw = Number(env.STAYOPS_KEEPALIVE_MS);
  return Number.isFinite(raw) && raw >= 60 * 1000 ? Math.round(raw) : DEFAULT_INTERVAL_MS;
}

function freshMs(env = process.env) {
  const raw = Number(env.STAYOPS_KEEPALIVE_FRESH_MS);
  if (Number.isFinite(raw) && raw >= 0) return Math.round(raw);
  // 주기의 2/3 — 40분 주기면 약 26.7분. 테스트에서 주기를 줄이면 같이 줄어든다.
  return Math.min(DEFAULT_FRESH_MS, Math.round(intervalMs(env) * (2 / 3)));
}

// 저장된 실패 코드 — live.setError 가 entry.session.code 에 남긴다(예전 데이터는 entry.code).
function errorCodeOf(entry) {
  if (!entry) return null;
  const code = entry.session && entry.session.code ? entry.session.code : (entry.code || null);
  return statusText.normalizeCode(code);
}

function isoOrNull(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// 채널 하나를 자동 유지해도 되는지 판단한다(순수 함수 — 브라우저·파일 없이 테스트).
//   facts: { channel, now, entry, session:{hasSession,at}, status, pendingJobs, pendingWriteJobs,
//            errorCode, error, intervalMs, freshMs }
// 반환: { channel, run:true|false, reason, code, state, nextAt }
//   reason/state:
//     'due'          넣는다(keepalive)
//     'write_queued' close/open·bulk-apply 같은 쓰기 작업이 대기 중 — 비켜 준다
//     'pending'      다른 작업(주로 sync)이 이미 대기 중
//     'blocked'      인증·보안 차단 — 절대 자동 재시도 안 함
//     'session_expired' 로그인 세션 만료 — 사람이 다시 로그인해야 풀린다(반복 시도 안 함)
//     'no_session'   아직 정상 세션이 확인되지 않은 채널 — 깨우지 않는다
//     'recent_error' 같은 주기 안에 실패한 기록이 있음 — 연달아 깨우지 않는다
//     'fresh'        최근에 읽음 / 주기 꺼짐(interval<=0)
function decide({ channel = null, now = Date.now(), entry = null, session = null, status = null,
  pendingJobs = 0, pendingWriteJobs = 0, errorCode = null, error = null,
  intervalMs: interval = DEFAULT_INTERVAL_MS, freshMs: fresh = DEFAULT_FRESH_MS } = {}) {
  const code = statusText.normalizeCode(errorCode) || errorCodeOf(entry || {});
  const out = (extra) => ({ channel, run: false, reason: null, code, state: null, nextAt: null, ...extra });

  if (Number(pendingWriteJobs) > 0) return out({ reason: 'write_queued', state: 'write_queued' });
  if (Number(pendingJobs) > 0) return out({ reason: 'pending', state: 'pending' });

  // 인증·보안 차단 상태는 자동 재시도 금지(계정 잠김 방지).
  if (statusText.isBlockCode(code)) return out({ reason: 'blocked', state: 'blocked' });
  // 코드가 없어도 화면 글자가 비밀번호·캡차·봇차단을 말하면 손대지 않는다.
  const inferred = error ? statusText.inferCode(error) : null;
  if (inferred && statusText.isBlockCode(inferred)) {
    return out({ reason: 'blocked', code: code || inferred, state: 'blocked' });
  }

  const hasSession = Boolean(session && session.hasSession === true);
  // 로그인 세션이 만료된 채널은 자동 유지 대상에서 뺀다 — 사람이 다시 로그인해야 풀린다.
  // (현황 데이터가 아직 신선해 status 가 live 로 보여도 반복해서 깨우지 않는다.)
  if (code === 'session_expired' && !hasSession) return out({ reason: 'session_expired', state: 'session_expired' });

  // 아직 정상 세션이 확인된 채널만 유지한다(모르는 채널을 깨우려 로그인하지 않는다).
  if (!hasSession && status !== 'live') return out({ reason: 'no_session', state: 'no_session' });

  // 같은 주기 안의 최근 실패(차단 코드는 위에서 이미 걸러짐) — 실패한 채널을 연달아 깨우지 않는다.
  const errAt = entry && entry.errorAt ? Date.parse(entry.errorAt) : NaN;
  if (code && Number.isFinite(errAt) && now - errAt < fresh) {
    return out({ reason: 'recent_error', state: 'error', nextAt: isoOrNull(errAt + fresh) });
  }

  const at = entry && entry.at ? Date.parse(entry.at) : NaN;
  if (Number.isFinite(at) && now - at < fresh) {
    return out({ reason: 'fresh', state: 'fresh', nextAt: isoOrNull(at + Math.max(interval, fresh)) });
  }
  if (interval <= 0) return out({ reason: 'fresh', state: 'off' });

  return out({ run: true, reason: 'keepalive', state: 'due', nextAt: isoOrNull(now) });
}

// 채널별 건강 상태 묶음 — 그대로 API 응답에 실어 화면·로그가 읽게 한다.
//   homeAgentConnected 를 주면 어느 실행 경로(집 PC 크롬 / 로컬 크롬)로 유지 확인이 가는지 함께 남긴다.
function healthOf(decisions = [], { now = Date.now(), intervalMs: interval = DEFAULT_INTERVAL_MS, freshMs: fresh = DEFAULT_FRESH_MS, homeAgentConnected = null } = {}) {
  const channels = (Array.isArray(decisions) ? decisions : []).map((d) => ({
    channel: d.channel,
    state: d.state || (d.run ? 'due' : (d.reason || 'unknown')),
    run: Boolean(d.run),
    reason: d.reason || null,
    code: d.code || null,
    nextAt: d.nextAt || null,
  }));
  const counts = {};
  for (const c of channels) counts[c.state] = (counts[c.state] || 0) + 1;
  const connected = homeAgentConnected == null ? null : Boolean(homeAgentConnected);
  return {
    at: new Date(now).toISOString(),
    intervalMs: interval,
    freshMs: fresh,
    cadenceMinutes: Math.round(interval / 60000),
    homeAgentConnected: connected,
    transport: connected == null ? null : (connected ? 'home-agent' : 'local-executor'),
    counts,
    channels,
  };
}

module.exports = {
  DEFAULT_INTERVAL_MS, DEFAULT_FRESH_MS,
  keepAliveEnabled, intervalMs, freshMs, errorCodeOf, decide, healthOf,
};
