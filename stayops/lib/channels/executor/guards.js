// StayOps — 파트너센터 로그인 화면 판별(캡차·2단계 인증·계정 잠김).
//
// 실행기(executor)가 자동 로그인을 시도했는데 화면이 업체 화면으로 넘어가지 않을 때,
// "그냥 실패"가 아니라 **왜** 멈췄는지 사람이 읽을 수 있는 코드로 돌려준다.
//   - captcha_required : 자동입력 방지(캡차)가 떠 있음 → 실행기 PC에서 사람이 한 번 풀어야 함
//   - otp_required     : 인증번호·2단계 인증·기기 인증 화면
//   - account_locked   : 비밀번호 오류 횟수 초과·계정 잠김·차단 문구
//   - bad_credentials  : 비밀번호 입력칸은 있는데 로그인이 안 됨
//   - login_failed     : 그 외(업체 화면이 확인되지 않음)
// 화면 글자만 보고 판단하므로, 사이트 개편으로 문구가 바뀌면 login_failed 로 떨어진다
// (조용히 성공으로 꾸미지 않는다).
'use strict';

const CAPTCHA_PAT = /(캡\s*차|captcha|자동\s*입력\s*방지|보안\s*문자|로봇이\s*아닙니다|reCAPTCHA|hCaptcha|이미지\s*인증)/i;
// Cloudflare / Turnstile 로봇 검사 — 캡차와 따로 진단한다(사람이 브라우저에서 한 번 통과하거나 쿠키를 가져오면 된다).
// 주의 1: 'Cloudflare' 단어만으로 잡으면 사이트 꼬리말('Performance & security by Cloudflare')까지 걸린다.
// 주의 2(2026-12-12 haemil 실서버): 놀 첫 화면(로그인하기 인트로)에는 Cloudflare가 기본으로 넣는
//   `challenge-platform/scripts/precursor/main.js` 스크립트가 늘 붙어 있다. 스크립트 태그가 있다고
//   차단 화면으로 보면 로그인 버튼을 누르기도 전에 bot_challenge 로 멈춘다(오탐).
//   → **실제 차단 문구**가 보일 때, 또는 보이는 #challenge-stage / challenges.cloudflare.com iframe이
//     있는데 로그인·메인 버튼이 하나도 없을 때만 챌린지로 본다(readLoginState.hasChallenge).
const CHALLENGE_PAT = /(Performing security verification|Just a moment|Checking your browser|Verify you are human|Verifying you are human|security\s*verification|보안\s*확인\s*중|로봇이\s*아닌지\s*확인|자동화된\s*(?:요청|접근)\s*(?:을|를)?\s*확인)/i;
const OTP_PAT = /(인증\s*번호|인증번호|OTP|2\s*단계\s*인증|추가\s*인증|휴대폰\s*인증|휴대전화\s*인증|기기\s*인증|일회용\s*비밀번호|인증\s*코드)/i;
const LOCK_PAT = /(비밀번호를?\s*\d+\s*회\s*이상|비밀번호\s*오류\s*횟수|계정이?\s*잠|일시\s*정지|이용이?\s*제한|차단되었|접속이?\s*제한)/;

// 순수 함수 — 페이지에서 읽은 값만으로 판단한다(단위 테스트 가능).
// state = { text, url, hasPassword, hasOtpInput, hasChallenge, challengeStage, challengeFrame, hasEntryButton }

// 화면 구조로 '진짜 챌린지 화면'인지 판단한다.
//  - 보이는 #challenge-stage / challenges.cloudflare.com iframe 이 있고
//  - 로그인·메인 같은 들어갈 버튼이 하나도 없을 때만 차단으로 본다.
//  - challenge-platform/precursor 스크립트 태그는 근거로 쓰지 않는다(놀 인트로 오탐의 원인).
function isChallengeShown(state = {}) {
  if (state.hasChallenge === true) return true;
  const structural = state.challengeStage === true || state.challengeFrame === true;
  return structural && state.hasEntryButton !== true;
}

function classifyLoginPage(state = {}, siteName = '파트너센터') {
  const text = String(state.text || '');
  const hasOtpInput = state.hasOtpInput === true
    || /(인증번호|인증\s*코드|cert(?:ification)?\s*(?:no|number)|otp)/i.test(text) && /input|입력/i.test(text);
  // Cloudflare Turnstile 은 캡차보다 먼저 본다 — '사람이 브라우저에서 한 번 통과'가 해법이고,
  // 비밀번호 재시도나 캡차 풀이와 다른 대응이 필요하다.
  if (isChallengeShown(state) || CHALLENGE_PAT.test(text)) {
    return {
      code: 'bot_challenge',
      error: `${siteName}: Cloudflare/Turnstile 보안 확인(로봇 검사) 화면에서 멈췄습니다. 비밀번호 문제가 아닙니다.`,
      hint: '실행기 PC에서 한 번 직접 로그인해 이 브라우저 프로필에 세션을 남기거나, 외부 PC에서 로그인해 추출한 쿠키(storageState JSON)를 data/sessions/<채널>.json 으로 넣어 주세요. 헤드리스가 원인이면 STAYOPS_HEADLESS=0 + xvfb 로 실행하세요.',
    };
  }
  if (CAPTCHA_PAT.test(text)) {
    return {
      code: 'captcha_required',
      error: `${siteName}: 자동입력 방지(캡차)가 떠 있어 자동 로그인을 멈췄습니다. 실행기 PC에서 한 번 직접 로그인해 주세요.`,
      hint: '캡차는 자동으로 풀지 않습니다 — 브리지 실행기 화면에서 직접 로그인하면 세션이 저장됩니다.',
    };
  }
  if (OTP_PAT.test(text) && (hasOtpInput || /인증\s*(?:번호|코드)|OTP/i.test(text))) {
    return {
      code: 'otp_required',
      error: `${siteName}: 2단계 인증(인증번호·기기 인증)이 필요해 자동 로그인을 멈췄습니다. 실행기 PC에서 직접 인증해 주세요.`,
      hint: '인증번호는 사람만 받을 수 있습니다 — 한 번 직접 인증하면 그 브라우저 프로필의 세션이 유지됩니다.',
    };
  }
  if (LOCK_PAT.test(text)) {
    return {
      code: 'account_locked',
      error: `${siteName}: 계정이 잠겼거나 접속이 제한된 것으로 보입니다(비밀번호 오류 횟수 초과 등). 파트너센터에서 확인해 주세요.`,
      hint: '자동 로그인을 더 시도하면 잠금이 길어질 수 있어 여기서 멈춥니다.',
    };
  }
  if (state.hasPassword) {
    return {
      code: 'bad_credentials',
      error: `${siteName}: 아이디/비밀번호가 맞지 않거나 추가 확인이 필요합니다. 설정의 파트너 계정을 확인해 주세요.`,
      hint: '비밀번호를 바꿨다면 StayOps 설정 → 예약처 계정에 새 비밀번호를 넣어 주세요.',
    };
  }
  return {
    code: 'login_failed',
    error: `${siteName}: 로그인 후에도 업체 화면이 확인되지 않습니다(세션 만료 또는 화면 개편). 실행기에서 직접 로그인해 주세요.`,
    hint: '파트너센터에서 직접 로그인한 뒤 다시 조회해 주세요.',
  };
}

// 페이지에서 판별에 필요한 값만 읽는다. page.eval 이 실패해도 던지지 않는다.
async function readLoginState(page) {
  try {
    const r = await page.eval(`(() => {
      const t = (document.body ? document.body.innerText : '') || '';
      const visible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const st = getComputedStyle(el);
        return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity || 1) > 0.05;
      };
      const norm2 = (s) => String(s == null ? '' : s).replace(/[ \t\n]+/g, ' ').trim();
      // 화면에 실제로 보이는 챌린지 박스/iframe 인가(스크립트 태그는 근거로 쓰지 않는다).
      const challengeStage = [...document.querySelectorAll('#challenge-stage, #cf-challenge-running, #challenge-form')].some(visible);
      const challengeFrame = [...document.querySelectorAll('iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"]')].some(visible);
      const challengeScript = [...document.querySelectorAll('script[src]')].some((s) => /challenge-platform|challenges\.cloudflare\.com|turnstile/i.test(s.src || ''));
      // 로그인하기·메인 같은 들어가는 버튼이 화면에 있으면 차단 화면이 아니다(놀 인트로 화면).
      const hasEntryButton = [...document.querySelectorAll('button,a,[role="button"],input[type="submit"],input[type="button"]')]
        .filter(visible)
        .some((el) => /로그인|로그인하기|sign\\s*in|log\\s*in|메인|홈|계정|마이페이지/i.test(norm2(el.innerText || el.value || '')));
      return {
        text: t.slice(0, 4000),
        url: location.href,
        title: document.title || '',
        hasPassword: !!document.querySelector('input[type="password"]'),
        hasOtpInput: !!document.querySelector('input[autocomplete="one-time-code"], input[inputmode="numeric"][maxlength="6"], input[name*="otp" i], input[name*="cert" i]'),
        challengeStage,
        challengeFrame,
        challengeScript,
        hasEntryButton,
        hasChallenge: (challengeStage || challengeFrame) && !hasEntryButton,
      };
    })()`);
    return r && typeof r === 'object' ? r : { text: '', url: '', hasPassword: false };
  } catch (_) {
    return { text: '', url: '', hasPassword: false };
  }
}

// 로그인 실패 후: 화면을 읽어 코드·이유·안내를 만든다.
// 이미 사이트 어댑터가 code를 돌려줬으면 그 코드를 우선한다.
async function explainLoginFailure(page, siteName, loginResult = null) {
  const state = await readLoginState(page);
  const guessed = classifyLoginPage(state, siteName);
  const code = (loginResult && loginResult.code) || guessed.code;
  const error = (loginResult && loginResult.reason) || guessed.error;
  return { ...guessed, code, error, hint: (loginResult && loginResult.hint) || guessed.hint, url: state.url };
}

module.exports = { classifyLoginPage, isChallengeShown, readLoginState, explainLoginFailure, CAPTCHA_PAT, CHALLENGE_PAT, OTP_PAT, LOCK_PAT };
