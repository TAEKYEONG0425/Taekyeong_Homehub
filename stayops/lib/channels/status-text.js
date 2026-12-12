// StayOps — 채널 카드에 띄울 '지금 상태' 문구.
//
// 왜 필요한가(2026-12-12 태경 님 지시):
//   예전 화면은 실행기가 무엇 때문에 멈췄든 "로그인 세션이 만료되었습니다"로만 보여 줬다.
//   그러면 사장이 할 일이 다르다 — 비밀번호를 다시 넣어야 하는지, 폰이 아니라 PC에서
//   쿠키를 가져와야 하는지, 그냥 새로고침하면 되는지 구분이 안 된다.
//
// 그래서 실행기가 돌려준 코드(session.code / evidence.code)를 한 곳에서 한글 문구·다음 행동으로 옮긴다.
//   · 화면(public/app.js)은 서버가 내려준 stateLabel / stateAction / retryLabel 을 그대로 그린다.
//   · 서버(server.js)는 GET /api/channels/live-status 응답의 채널마다 state 를 붙인다.
//   · keep-alive(lib/channels/keepalive.js)는 같은 코드 목록(BLOCK_CODES)으로 자동 재시도를 막는다.
'use strict';

// 인증·보안 때문에 '사람이 손을 대야' 풀리는 코드 — 자동 재로그인/자동 유지 대상에서 뺀다.
const BLOCK_CODES = [
  'bad_credentials',      // 아이디/비밀번호 불일치 → 설정에서 재입력
  'account_locked',       // 계정 잠김 → 파트너센터에서 잠금 해제
  'otp_required',         // 2단계·새 기기 인증
  'captcha_required',     // 자동입력 방지(보안문자)
  'bot_challenge',        // Cloudflare 봇 차단
  'login_timeout',        // 로그인 화면에서 응답 없음
  'manual_login_required',// 어댑터가 자동 로그인을 켜지 않은 채널
];

const TEXT = {
  bad_credentials: { label: '비밀번호가 일치하지 않습니다 (설정 탭에서 재입력 필요)', action: 'settings', tone: 'err' },
  account_locked: { label: '계정이 잠겼습니다 (파트너센터에서 잠금 해제 후 다시 로그인)', action: 'settings', tone: 'err' },
  otp_required: { label: '2차 인증(새 기기 승인/보안문자) 필요', action: 'relogin', tone: 'err' },
  captcha_required: { label: '2차 인증(새 기기 승인/보안문자) 필요', action: 'relogin', tone: 'err' },
  bot_challenge: { label: '봇 차단(Cloudflare) — PC에서 로그인 쿠키 반입 필요', action: 'relogin', tone: 'err' },
  login_timeout: { label: '로그인 세션 만료 (다시 로그인 버튼으로 재시도)', action: 'relogin', tone: 'err' },
  session_expired: { label: '로그인 세션 만료 (다시 로그인 버튼으로 재시도)', action: 'relogin', tone: 'err' },
  manual_login_required: { label: '직접 로그인이 필요합니다 (다시 로그인 버튼으로 재시도)', action: 'relogin', tone: 'err' },
  login_failed: { label: '로그인에 실패했습니다 (다시 로그인 버튼으로 재시도)', action: 'relogin', tone: 'err' },
  public_stale: { label: '마지막 조회가 오래됨 (새로고침 필요)', action: 'refresh', tone: 'warn' },
  stale: { label: '마지막 조회가 오래됨 (새로고침 필요)', action: 'refresh', tone: 'warn' },
  read_failed: { label: '현황을 읽지 못했습니다 (새로고침 필요)', action: 'refresh', tone: 'warn' },
  ui_changed: { label: '예약처 화면이 바뀌어 읽지 못했습니다 (새로고침 후 확인)', action: 'refresh', tone: 'warn' },
  select_failed: { label: '예약처 달력에서 날짜 칸을 찾지 못했습니다 (새로고침 후 확인)', action: 'refresh', tone: 'warn' },
  needs_check: { label: '예약처 화면 확인이 필요합니다 (새로고침 후 확인)', action: 'refresh', tone: 'warn' },
  not_supported: { label: '이 예약처는 그 조작을 자동 반영하지 못합니다', action: 'refresh', tone: 'warn' },
};

// 코드가 없을 때 화면 글자로 원인을 되짚는다(마지막 수단 — 추측을 단정처럼 쓰지 않는다).
const INFER = [
  { re: /(비밀번호|아이디).{0,12}(일치|틀|맞지|확인)|bad_credentials/i, code: 'bad_credentials' },
  { re: /(인증\s*번호|2\s*단계|새\s*기기|기기\s*인증|OTP)/i, code: 'otp_required' },
  { re: /(캡\s*차|보안\s*문자|captcha|자동입력\s*방지)/i, code: 'captcha_required' },
  { re: /(cloudflare|봇\s*차단|turnstile|bot_challenge|security\s*verification)/i, code: 'bot_challenge' },
  { re: /(잠겼|잠금|account_locked)/i, code: 'account_locked' },
  { re: /(세션|로그인).{0,10}(만료|필요)|session_expired|로그인\s*화면/i, code: 'session_expired' },
];

function normalizeCode(code) {
  const c = String(code == null ? '' : code).trim();
  return c || null;
}

function isBlockCode(code) {
  return BLOCK_CODES.includes(normalizeCode(code));
}

function inferCode(error) {
  const text = String(error == null ? '' : error);
  if (!text) return null;
  for (const row of INFER) if (row.re.test(text)) return row.code;
  return null;
}

// 화면이 그릴 카드 상태 한 벌로 바꾼다.
//   input: { status 'live'|'stale'|'error'|'unknown', code, error, hasSession }
//   output: { code, label, action, tone, retryLabel, blocked }
function stateOf({ status = null, code = null, error = null, hasSession = null } = {}) {
  let resolved = normalizeCode(code) || inferCode(error);
  if (!resolved && status === 'stale') resolved = 'public_stale';
  if (!resolved && status === 'error') resolved = inferCode(error) || 'read_failed';

  const text = resolved ? TEXT[resolved] : null;
  if (text) {
    return {
      code: resolved,
      label: text.label,
      action: text.action,
      tone: text.tone,
      blocked: isBlockCode(resolved),
      retryLabel: text.action === 'refresh' ? '↻ 새로고침' : '↻ 다시 로그인',
    };
  }
  if (status === 'live') {
    return { code: null, label: null, action: null, tone: 'ok', blocked: false, retryLabel: '↻ 새로고침' };
  }
  if (hasSession === false) {
    return {
      code: 'session_expired',
      label: TEXT.session_expired.label,
      action: 'relogin',
      tone: 'err',
      blocked: false,
      retryLabel: '↻ 다시 로그인',
    };
  }
  return {
    code: null,
    label: '연결 상태 확인 필요 (새로고침 필요)',
    action: 'refresh',
    tone: 'warn',
    blocked: false,
    retryLabel: '↻ 새로고침',
  };
}

module.exports = { BLOCK_CODES, TEXT, isBlockCode, inferCode, stateOf, normalizeCode };
