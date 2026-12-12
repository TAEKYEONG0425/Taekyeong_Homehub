// StayOps — 채널 세션 유지(Keep-Alive).
//
// 왜 필요한가(2026-12-12 태경 님 지시 #7):
//   파트너센터 세션은 몇 시간 쓰지 않으면 만료된다. 만료되면 현황 카드가 '세션 만료'가 되고,
//   다시 로그인할 때 기기 인증·캡차가 끼어든다. 그래서 **이미 정상 로그인/세션이 살아 있는 채널만**
//   일정 주기(기본 90분)로 가벼운 sync(현황 읽기) 작업을 넣어 세션을 따뜻하게 유지한다.
//
// 계정 잠김 방지(필수 안전장치):
//   - bad_credentials·bot_challenge·otp_required·captcha_required·account_locked 같은
//     인증·보안 차단 상태의 채널은 **절대 자동 재시도하지 않는다**(비밀번호를 반복해 넣다 잠그는 일 방지).
//   - 이미 대기 중인 작업이 있으면 새로 만들지 않는다.
//   - 최근에 값을 읽은 채널(기본 60분 이내)은 건드리지 않는다.
'use strict';
const path = require('path');
const os = require('os');
const statusText = require('./status-text');

const DEFAULT_INTERVAL_MS = 90 * 60 * 1000; // 90분
const DEFAULT_FRESH_MS = 60 * 60 * 1000;    // 최근 60분 안에 읽었으면 그대로 둔다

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
  // 주기의 2/3 — 90분 주기면 60분. 테스트에서 주기를 줄이면 같이 줄어든다.
  return Math.min(DEFAULT_FRESH_MS, Math.round(intervalMs(env) * (2 / 3)));
}

// 저장된 실패 코드 — live.setError 가 entry.session.code 에 남긴다(예전 데이터는 entry.code).
function errorCodeOf(entry) {
  if (!entry) return null;
  const code = entry.session && entry.session.code ? entry.session.code : (entry.code || null);
  return statusText.normalizeCode(code);
}

// 채널 하나를 자동 유지해도 되는지 판단한다(순수 함수 — 브라우저·파일 없이 테스트).
//   facts: { channel, now, entry, session:{hasSession,at}, status, pendingJobs, errorCode, error,
//            intervalMs, freshMs }
// 반환: { channel, run:true|false, reason, code }
//   reason: 'keepalive'(넣는다) | 'pending' | 'blocked' | 'no_session' | 'fresh'
function decide({ channel = null, now = Date.now(), entry = null, session = null, status = null,
  pendingJobs = 0, errorCode = null, error = null,
  intervalMs: interval = DEFAULT_INTERVAL_MS, freshMs: fresh = DEFAULT_FRESH_MS } = {}) {
  const code = statusText.normalizeCode(errorCode) || errorCodeOf(entry || {});

  if (Number(pendingJobs) > 0) return { channel, run: false, reason: 'pending', code };

  // 인증·보안 차단 상태는 자동 재시도 금지(계정 잠김 방지).
  if (statusText.isBlockCode(code)) return { channel, run: false, reason: 'blocked', code };
  // 코드가 없어도 화면 글자가 비밀번호·캡차·봇차단을 말하면 손대지 않는다.
  if (error && statusText.inferCode(error) && statusText.isBlockCode(statusText.inferCode(error))) {
    return { channel, run: false, reason: 'blocked', code: code || statusText.inferCode(error) };
  }

  // 아직 정상 세션이 확인된 채널만 유지한다(모르는 채널을 깨우려 로그인하지 않는다).
  const hasSession = Boolean(session && session.hasSession === true);
  if (!hasSession && status !== 'live') return { channel, run: false, reason: 'no_session', code };

  const at = entry && entry.at ? Date.parse(entry.at) : NaN;
  if (Number.isFinite(at) && now - at < fresh) return { channel, run: false, reason: 'fresh', code };
  if (interval <= 0) return { channel, run: false, reason: 'fresh', code };

  return { channel, run: true, reason: 'keepalive', code };
}

module.exports = {
  DEFAULT_INTERVAL_MS, DEFAULT_FRESH_MS,
  keepAliveEnabled, intervalMs, freshMs, errorCodeOf, decide,
};
