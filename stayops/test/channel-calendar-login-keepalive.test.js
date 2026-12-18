// StayOps — 2026-12-12 실서버 피드백 4건 통합 테스트. Run: npm test
//
// 여기서 보는 것(브라우저·실제 사이트는 절대 열지 않는다):
//  ① 꿀스테이 판매캘린더: 실서버 화면 글자(상태 배지가 객실 이름 **앞**에 오는 표) 파싱
//     + 요일 헤더·하단 버튼 줄(cells=7 오탐의 원인)이 상품으로 잡히지 않는지
//  ② 놀 첫 화면의 challenge-platform 스크립트만으로 bot_challenge 가 나지 않는지(오탐 완화)
//  ③ 네이버: 공개 달력이 nid.naver.com 으로 넘어가면 저장된 ID/PW 로 실제 로그인 후 다시 읽는지,
//     2단계·캡차는 그 코드로 멈추는지
//  ④ 채널 카드 상태 문구(코드별 한글 원인) + 자동 세션 유지(정상 채널만, 차단 채널 제외)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const parsers = require('../lib/channels/executor/parsers');
const guards = require('../lib/channels/executor/guards');
const sites = require('../lib/channels/executor/sites');
const keepalive = require('../lib/channels/keepalive');
const statusText = require('../lib/channels/status-text');

// ---- ① 꿀스테이 달력 ---------------------------------------------------------
// 2026-12-12 haemil 실서버 화면 그대로(날짜 칸 안의 글자 순서).
const KKUL_CELL = ['12', '변경', '마감', '디럭스', '판매1', '잔여0', '92,000 원', '17시 ~ 익일 11시',
  '마감', '미니룸', '판매0', '잔여1', '80,000 원', '17시 ~ 익일 11시'];

test('꿀스테이 파서: 배지가 객실 이름 앞에 와도 날짜별·객실별 상태·판매·잔여·금액을 읽는다', () => {
  const products = parsers.parseKkulstayCell(KKUL_CELL);
  assert.equal(products.length, 2);
  const dlx = products.find((p) => p.type === 'deluxe');
  assert.equal(dlx.name, '디럭스');
  assert.equal(dlx.state, '마감');
  assert.equal(dlx.open, false);
  assert.equal(dlx.sold, 1);
  assert.equal(dlx.remaining, 0);
  assert.equal(dlx.price, 92000);
  const mini = products.find((p) => p.type === 'mini');
  assert.equal(mini.state, '마감');
  assert.equal(mini.sold, 0);
  assert.equal(mini.remaining, 1);
  assert.equal(mini.price, 80000);
});

test('꿀스테이 파서: 판매·매진 표기와 "판매 2" 두 칸 표기도 읽는다(매진=판매중·잔여 0)', () => {
  const products = parsers.parseKkulstayCell(['13', '변경', '판매', '디럭스', '판매 2', '잔여 3', '105,000 원', '17시 ~ 익일 11시',
    '매진', '미니룸', '판매0', '잔여0', '80,000 원']);
  assert.equal(products.length, 2);
  const dlx = products.find((p) => p.type === 'deluxe');
  assert.equal(dlx.open, true);
  assert.equal(dlx.sold, 2);
  assert.equal(dlx.remaining, 3);
  assert.equal(dlx.price, 105000);
  const mini = products.find((p) => p.type === 'mini');
  assert.equal(mini.state, '매진');
  assert.equal(mini.open, true, '매진은 판매 중·잔여 0');
  assert.equal(mini.remaining, 0);
});

test('꿀스테이 파서: 하단 버튼·설정 글자를 객실 상품으로 만들지 않는다', () => {
  assert.deepEqual(parsers.parseKkulstayCell(['숙박 판매', '숙박 마감', '숙박 판매설정', '대실 판매', '대실 마감']), []);
  assert.deepEqual(parsers.parseKkulstayCell(['객실 설정', '변경']), []);
});

// 꿀스테이 어댑터의 달력 긁기·읽기 — 브라우저 없이 page.eval 결과를 흉내 낸다.
function scriptedPage(rules = [], { url = 'https://example.test/' } = {}) {
  const calls = [];
  return {
    calls,
    url: async () => url,
    goto: async (u) => { calls.push(['goto', u]); return u; },
    waitFor: async () => true,
    screenshot: async () => null,
    eval: async (expr) => {
      calls.push(['eval', String(expr)]);
      for (const [needle, value] of rules) {
        const hit = needle instanceof RegExp ? needle.test(expr) : String(expr).includes(needle);
        if (hit) return typeof value === 'function' ? value(expr) : value;
      }
      return null;
    },
  };
}
const LOGGED_IN = [/input\[type="password"\]/, { url: 'https://pms.coolstay.co.kr/motel-biz-pc/calendar', hasPw: false, onLogin: false, venue: true }];

test('꿀스테이 달력 읽기: 실서버 칸 글자로 날짜 칸을 채우고 같은 칸 중복은 한 번만 센다', async () => {
  const page = scriptedPage([
    LOGGED_IN,
    [/padStart\(2/, '2026-12'],
    [/디럭스/, {
      url: 'https://pms.coolstay.co.kr/motel-biz-pc/calendar', title: '판매캘린더',
      cells: [
        { date: null, lines: KKUL_CELL },
        { date: null, lines: KKUL_CELL },                                   // 같은 칸이 두 번 잡힌 경우
        { date: '2026-12-13', lines: ['13', '변경', '판매', '디럭스', '판매 2', '잔여 3', '105,000 원'] },
        { date: null, lines: ['일', '월', '화', '수', '목', '금', '토'] },   // 요일 헤더 7칸
        { date: null, lines: ['숙박 판매', '숙박 마감', '숙박 판매설정'] },  // 하단 버튼 줄
      ],
    }],
  ]);
  const r = await sites.byId('kkulstay').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.days['2026-12-12'].products.length, 2, '디럭스·미니룸 두 개(중복 없음)');
  assert.equal(r.days['2026-12-13'].products.length, 1);
  assert.equal(r.days['2026-12-13'].products[0].remaining, 3);
  assert.equal(Object.keys(r.days).length, 2, '요일 헤더·버튼 줄은 날짜가 되지 않는다');
});

test('꿀스테이 달력 읽기: 칸을 하나도 못 읽으면 조용히 성공하지 않고 ui_changed 로 멈춘다', async () => {
  const page = scriptedPage([
    LOGGED_IN,
    [/padStart\(2/, '2026-12'],
    [/디럭스/, { url: 'https://pms.coolstay.co.kr/motel-biz-pc/calendar', cells: [{ date: null, lines: ['숙박 판매', '숙박 마감'] }] }],
  ]);
  const r = await sites.byId('kkulstay').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'ui_changed');
  assert.match(r.detail, /cells=1/);
});

// ---- ② 놀 guards bot_challenge 오탐 완화 ------------------------------------
test('놀 인트로(로그인하기 + challenge-platform 스크립트)는 bot_challenge 가 아니다', () => {
  const intro = guards.classifyLoginPage({
    text: '놀 파트너센터\n사장님, 반갑습니다\n로그인하기\n이용약관',
    url: 'https://partner.yanolja.com/',
    hasPassword: false,
    hasChallenge: false,
    challengeScript: true,      // challenge-platform/scripts/precursor/main.js
    challengeStage: false,
    challengeFrame: false,
    hasEntryButton: true,
  }, '놀');
  assert.notEqual(intro.code, 'bot_challenge');
  assert.equal(intro.code, 'login_failed');
});

test('실제 챌린지 문구가 보이면 bot_challenge 로 멈춘다', () => {
  const blocked = guards.classifyLoginPage({ text: 'Performing security verification\n확인 중…', hasPassword: false }, '놀');
  assert.equal(blocked.code, 'bot_challenge');
  const korean = guards.classifyLoginPage({ text: '보안 확인 중입니다. 잠시만 기다려 주세요.', hasPassword: false }, '놀');
  assert.equal(korean.code, 'bot_challenge');
});

test('챌린지 판정: 스크립트 태그만으로는 차단 아님, 보이는 챌린지+들어갈 버튼 없음이면 차단', async () => {
  // 놀 인트로: precursor 스크립트 + 로그인하기 버튼
  assert.equal(guards.isChallengeShown({ challengeScript: true, challengeStage: false, challengeFrame: false, hasEntryButton: true }), false);
  assert.equal(guards.isChallengeShown({ challengeScript: true }), false);
  // 실제 차단: 보이는 챌린지 박스/iframe + 로그인·메인 버튼 없음
  assert.equal(guards.isChallengeShown({ challengeStage: true, hasEntryButton: false }), true);
  assert.equal(guards.isChallengeShown({ challengeFrame: true }), true);
  // readLoginState 는 페이지가 계산한 값을 그대로 전달한다(브라우저 없이 확인 가능한 부분).
  const fake = (value) => ({ eval: async () => value });
  const intro = await guards.readLoginState(fake({ text: '로그인하기', hasPassword: false, challengeScript: true, challengeStage: false, challengeFrame: false, hasEntryButton: true, hasChallenge: false }));
  assert.equal(intro.challengeScript, true);
  assert.equal(guards.classifyLoginPage(intro, '놀').code, 'login_failed');
  const broken = await guards.readLoginState({ eval: async () => { throw new Error('page gone'); } });
  assert.equal(broken.hasPassword, false);
});

// ---- ③ 네이버 로그인 리다이렉트 --------------------------------------------
// page.eval 응답을 스크립트별·호출 순서별로 돌려주는 가짜 페이지.
function naverPage({ loginState = [], visits = [] } = {}) {
  const calls = [];
  let onLogin = true;
  const state = { text: '네이버 로그인\n아이디\n비밀번호', hasPassword: true, hasOtpInput: false };
  return {
    calls,
    visits,
    current: 'https://nid.naver.com/nidlogin.login',
    setOnLogin(v) { onLogin = v; },
    setLoginState(v) { Object.assign(state, v); },
    url: async () => this.current,
    goto: async (u) => {
      calls.push(['goto', u]);
      this.current = u;
      // 공개 달력/로그인 페이지 모두 처음엔 로그인 화면으로 튕기는 상황을 흉내 낸다.
      onLogin = true;
      return u;
    },
    waitFor: async (expr) => {
      calls.push(['waitFor', String(expr)]);
      if (loginState.length) { const next = loginState.shift(); if (next && next.throw) { const e = new Error('timeout'); e.timeout = true; throw e; } }
      onLogin = false;
      this.current = 'https://partner.booking.naver.com/bizes/878582';
      return true;
    },
    screenshot: async () => null,
    eval: async (expr) => {
      calls.push(['eval', String(expr)]);
      const s = String(expr);
      // 로그인 폼 입력칸 목록(공통 도우미 fillLogin 이 읽는 스크립트)
      if (s.includes("querySelectorAll('input')") && s.includes('readOnly')) {
        return [
          { index: 0, type: 'text', name: 'id', placeholder: '아이디', ariaLabel: '', visible: true, disabled: false, readOnly: false },
          { index: 1, type: 'password', name: 'pw', placeholder: '비밀번호', ariaLabel: '', visible: true, disabled: false, readOnly: false },
        ];
      }
      if (s.includes('setValue(idEl')) {
        const m = /setValue\(idEl, "([^"]*)"/.exec(s);
        return { idValue: m ? m[1] : null, idName: 'id', idPlaceholder: '아이디', pwLength: 6 };
      }
      if (s.includes('nidlogin') && s.includes('hasPw')) return { url: this.current, onLogin, hasPw: onLogin };
      if (s.includes('challengeStage') || s.includes('challengeFrame')) return { ...state, url: this.current };
      return null;
    },
  };
}

test('네이버 login: 저장된 ID/PW 로그인 폼을 채우고 nid.naver.com 을 벗어나면 성공', async () => {
  const page = naverPage();
  const r = await sites.byId('naver').login(page, { loginId: 'xorud8584', password: 'secret' });
  assert.equal(r.ok, true, r.reason);
  assert.equal(page.calls.filter((c) => c[0] === 'goto')[0][1], 'https://nid.naver.com/nidlogin.login');
  assert.ok(page.calls.some((c) => c[0] === 'eval' && String(c[1]).includes('setValue')), '아이디/비밀번호를 넣는다');
  assert.ok(page.calls.some((c) => c[0] === 'eval' && String(c[1]).includes('로그인')), '로그인 버튼을 누른다');
});

test('네이버 login: 2단계 인증이 뜨면 otp_required, 캡차면 captcha_required 로 멈춘다', async () => {
  const otpPage = naverPage();
  otpPage.setOnLogin(true);
  otpPage.setLoginState({ text: '새 기기에서 로그인했습니다. 휴대폰으로 보낸 인증번호를 입력해 주세요.', hasOtpInput: true });
  otpPage.waitFor = async () => { const e = new Error('timeout'); e.timeout = true; throw e; };
  const otp = await sites.byId('naver').login(otpPage, { loginId: 'id', password: 'pw' });
  assert.equal(otp.code, 'otp_required');
  assert.match(otp.reason, /2단계|인증/);

  const capPage = naverPage();
  capPage.setLoginState({ text: '자동입력 방지 문자를 입력해 주세요', hasPassword: true, hasOtpInput: false });
  const cap = await sites.byId('naver').login(capPage, { loginId: 'id', password: 'pw' });
  assert.equal(cap.code, 'captcha_required');
});

test('네이버 login: 아이디/비밀번호가 없으면 직접 로그인 안내(계정을 건드리지 않는다)', async () => {
  const page = naverPage();
  const r = await sites.byId('naver').login(page, {});
  assert.equal(r.ok, false);
  assert.equal(r.code, 'manual_login_required');
  assert.equal(page.calls.filter((c) => c[0] === 'goto').length, 0, '페이지도 열지 않는다');
});

test('네이버 sync: 공개 달력이 로그인으로 튕기면 저장된 ID/PW 로 로그인하고 다시 들어가 읽는다', async () => {
  const page = naverPage();
  let stage = 0;
  page.eval = async (expr) => {
    const s = String(expr);
    if (s.includes("querySelectorAll('input')") && s.includes('readOnly')) {
      return [
        { index: 0, type: 'text', name: 'id', placeholder: '아이디', ariaLabel: '', visible: true, disabled: false, readOnly: false },
        { index: 1, type: 'password', name: 'pw', placeholder: '비밀번호', ariaLabel: '', visible: true, disabled: false, readOnly: false },
      ];
    }
    if (s.includes('setValue(idEl')) {
      const m = /setValue\(idEl, "([^"]*)"/.exec(s);
      return { idValue: m ? m[1] : null, idName: 'id', pwLength: 2 };
    }
    if (s.includes('nidlogin') && s.includes('hasPw')) {
      // 공개 달력 첫 진입(1회)과 재진입(3회)에서 로그인 여부가 달라진다.
      stage += 1;
      const onLogin = stage <= 1; // 1: 달력→로그인 리다이렉트, 2: 로그인 뒤 달력 재진입은 통과
      return { url: page.current, onLogin, hasPw: onLogin };
    }
    if (s.includes('challengeStage') || s.includes('challengeFrame')) {
      return { text: '네이버 로그인', hasPassword: true, hasOtpInput: false, hasEntryButton: true, challengeStage: false, challengeFrame: false };
    }
    if (s.includes('soldOut')) {
      return { url: page.current, days: [{ text: '12.13(일) 5매', day: 13, soldOut: false, stock: '5' }] };
    }
    return null;
  };
  const r = await sites.byId('naver').readMonth(page, { month: '2026-12', login: { loginId: 'id', password: 'pw' } });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.days['2026-12-13'].products[0].remaining, 5);
  assert.equal(r.loggedIn, true);
  const gotos = page.calls.filter((c) => c[0] === 'goto').map((c) => c[1]);
  assert.equal(gotos.filter((u) => /nid\.naver\.com/.test(u)).length, 1, '로그인 페이지로 한 번 들어간다');
  assert.equal(gotos.filter((u) => /booking\.naver\.com/.test(u)).length, 2, '달력 → 로그인 → 달력 재진입');
});

test('네이버 sync: 로그인해도 캡차로 막히면 ui_changed 가 아니라 captcha_required 로 알린다', async () => {
  const page = naverPage();
  page.setOnLogin(true);
  page.setLoginState({ text: '자동입력 방지 문자를 입력해 주세요', hasPassword: true, hasOtpInput: false });
  page.waitFor = async () => { const e = new Error('timeout'); e.timeout = true; throw e; };
  page.eval = async (expr) => {
    const s = String(expr);
    if (s.includes("querySelectorAll('input')") && s.includes('readOnly')) {
      return [
        { index: 0, type: 'text', name: 'id', placeholder: '아이디', ariaLabel: '', visible: true, disabled: false, readOnly: false },
        { index: 1, type: 'password', name: 'pw', placeholder: '비밀번호', ariaLabel: '', visible: true, disabled: false, readOnly: false },
      ];
    }
    if (s.includes('setValue(idEl')) return { idValue: 'id', idName: 'id', pwLength: 2 };
    if (s.includes('nidlogin') && s.includes('hasPw')) return { url: page.current, onLogin: true, hasPw: true };
    if (s.includes('challengeStage') || s.includes('challengeFrame')) {
      return { text: '자동입력 방지 문자를 입력해 주세요', hasPassword: true, hasOtpInput: false, hasEntryButton: false, challengeStage: false, challengeFrame: false };
    }
    return null;
  };
  const r = await sites.byId('naver').readMonth(page, { month: '2026-12', login: { loginId: 'id', password: 'pw' } });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'captcha_required');
  assert.match(r.error, /자동 로그인/);
});

// ---- ④ 카드 상태 문구 + 자동 세션 유지 --------------------------------------
test('카드 상태 문구: 실행기 코드를 원인별 한글로 바꾼다', () => {
  assert.match(statusText.stateOf({ code: 'bad_credentials' }).label, /비밀번호가 일치하지 않습니다/);
  assert.match(statusText.stateOf({ code: 'otp_required' }).label, /2차 인증/);
  assert.match(statusText.stateOf({ code: 'captcha_required' }).label, /2차 인증/);
  assert.match(statusText.stateOf({ code: 'bot_challenge' }).label, /봇 차단\(Cloudflare\)/);
  assert.match(statusText.stateOf({ code: 'bot_challenge' }).label, /쿠키 반입/);
  assert.match(statusText.stateOf({ code: 'session_expired' }).label, /로그인 세션 만료/);
  assert.match(statusText.stateOf({ code: 'login_timeout' }).label, /로그인 세션 만료/);
  assert.match(statusText.stateOf({ status: 'stale' }).label, /마지막 조회가 오래됨/);
  assert.equal(statusText.stateOf({ status: 'live' }).label, null);
  assert.equal(statusText.stateOf({ status: 'stale' }).retryLabel, '↻ 새로고침');
  assert.equal(statusText.stateOf({ code: 'session_expired' }).retryLabel, '↻ 다시 로그인');
  // 코드 없이 화면 글자만 있어도 되짚는다
  assert.equal(statusText.stateOf({ status: 'error', error: '아이디/비밀번호가 맞지 않습니다' }).code, 'bad_credentials');
});

test('자동 세션 유지: 정상 세션 채널만 다시 읽고, 인증·보안 차단 채널은 절대 건드리지 않는다', () => {
  const now = Date.parse('2026-12-12T09:00:00Z');
  const healthy = { at: '2026-12-12T05:00:00Z', session: { ok: true, at: '2026-12-12T05:00:00Z' } };
  const run = keepalive.decide({ channel: 'yeogi', now, entry: healthy, session: { hasSession: true }, status: 'live', pendingJobs: 0 });
  assert.equal(run.run, true);
  assert.equal(run.reason, 'keepalive');

  for (const code of ['bad_credentials', 'bot_challenge', 'otp_required', 'captcha_required', 'account_locked', 'login_timeout']) {
    const blocked = keepalive.decide({ channel: 'nol', now, entry: { session: { ok: false, at: '2026-12-12T05:00:00Z', code } }, session: { hasSession: false, code }, status: 'error', errorCode: code });
    assert.equal(blocked.run, false, `${code} 는 자동 재시도 금지`);
    assert.equal(blocked.reason, 'blocked', code);
  }
  // 코드가 없어도 화면 글자가 잠금·비밀번호면 건드리지 않는다.
  const lockedText = keepalive.decide({ channel: 'agoda', now, entry: { at: '2026-12-12T05:00:00Z' }, session: { hasSession: true }, status: 'live', error: '비밀번호를 5회 이상 잘못 입력하여 계정이 잠겼습니다' });
  assert.equal(lockedText.run, false);
  assert.equal(lockedText.reason, 'blocked');

  // 대기 작업이 있으면 중복 생성하지 않는다.
  assert.equal(keepalive.decide({ channel: 'yeogi', now, entry: healthy, session: { hasSession: true }, status: 'live', pendingJobs: 1 }).reason, 'pending');
  // 세션을 모르는 채널은 깨우지 않는다.
  assert.equal(keepalive.decide({ channel: 'naver', now, entry: null, session: { hasSession: null }, status: 'unknown' }).reason, 'no_session');
  // 방금 읽은 채널은 그대로 둔다.
  assert.equal(keepalive.decide({ channel: 'yeogi', now, entry: { at: new Date(now - 10 * 60000).toISOString() }, session: { hasSession: true }, status: 'live' }).reason, 'fresh');
});

test('자동 세션 유지 설정: 임시 STATE_FILE(테스트)에서는 타이머가 꺼지고, 주기는 env 로 바꾼다', () => {
  const tmpState = path.join(os.tmpdir(), 'stayops-test', 'state.json');
  assert.equal(keepalive.keepAliveEnabled({ STATE_FILE: tmpState }), false);
  assert.equal(keepalive.keepAliveEnabled({ STATE_FILE: tmpState, STAYOPS_KEEPALIVE: '1' }), true);
  assert.equal(keepalive.keepAliveEnabled({}), true);
  assert.equal(keepalive.keepAliveEnabled({ STAYOPS_KEEPALIVE: '0' }), false);
  assert.equal(keepalive.intervalMs({}), 40 * 60 * 1000, '기본 주기 40분(30~45분 대역)');
  assert.equal(keepalive.freshMs({}), Math.round(40 * 60 * 1000 * (2 / 3)));
  assert.equal(keepalive.intervalMs({ STAYOPS_KEEPALIVE_MS: '300000' }), 300000);
  assert.equal(keepalive.intervalMs({ STAYOPS_KEEPALIVE_MS: '10' }), 40 * 60 * 1000, '너무 짧은 값은 무시');
});

test('화면 연결: 카드마다 [다시 로그인/새로고침] 버튼과 상태 문구를 그린다(캐시 버스트 포함)', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(app, /data-refresh="\$\{ch\}"/, '카드별 다시 로그인 버튼');
  assert.match(app, /\/api\/channels\/live-status\/refresh/, '카드 1곳만 조회 요청');
  assert.match(app, /channels: \[ch\]/, '해당 채널 1개만 보낸다');
  assert.match(app, /chvRefreshBusy/, '진행 중 표시');
  assert.match(app, /조회 중…/, '로딩 문구');
  assert.match(app, /chvWaitLive/, '완료까지 폴링(SSE 보조)');
  assert.match(css, /\.chv2-retry/, '버튼 스타일');
  // 캐시 버스트 — 정확한 버전은 고정하지 않는다(다음 배포에서 또 올려도 깨지지 않게 하한만 본다).
  const appVer = /app\.js\?v=(\d{8}[a-z])/.exec(html);
  const cssVer = /style\.css\?v=(\d{8}[a-z])/.exec(html);
  assert.ok(appVer && appVer[1] >= '20261213c', 'app.js 캐시 버스트가 낡음');
  assert.ok(cssVer && cssVer[1] >= '20261213c', 'style.css 캐시 버스트가 낡음');
});

test('브리지 유닛: STAYOPS_HEADLESS=0 + xvfb-run 헤드풀 설정이 유닛 파일에 반영되어 있다', () => {
  const unit = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'stayops-bridge.service'), 'utf8');
  assert.match(unit, /Environment=STAYOPS_HEADLESS=0/);
  assert.match(unit, /ExecStart=\/usr\/bin\/xvfb-run -a \/usr\/bin\/node .*bridge\/worker\.js --allow-live --driver bridge\/driver-local\.js/);
  assert.match(unit, /--bridge-id haemil-executor --limit 2/, '기존 옵션 유지');
});

// ---- 서버 통합: 현황 API 상태 문구 + keep-alive 대상 선별 ---------------------
const PORT = 3602;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-bridge-token-keepalive';
const ROOT = path.join(__dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-keepalive-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

function startServer() {
  proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      STATE_FILE,
      STAYOPS_BRIDGE_TOKEN: TOKEN,
      STAYOPS_CAL_WEBHOOK_DISABLED: '1',
      STAYOPS_SSE_PING_MS: '200',
      // 방금 읽은 값도 keep-alive 대상이 되게 해서 선별 로직만 본다.
      STAYOPS_KEEPALIVE_FRESH_MS: '0',
    },
    stdio: 'pipe',
  });
  return (async () => {
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 아직 */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error('server did not start');
  })();
}
async function stopServer() {
  if (!proc) return;
  const p = proc; proc = null; p.kill();
  await new Promise((resolve) => { const t = setTimeout(resolve, 4000); p.once('exit', () => { clearTimeout(t); resolve(); }); });
}
const api = async (p, opts) => { const r = await fetch(BASE + p, opts); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const bridgePost = (p, o) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-stayops-bridge': TOKEN }, body: JSON.stringify(o) });
const bridgeGet = (p) => api(p, { headers: { 'x-stayops-bridge': TOKEN } });

async function completeJobFor(channel, { ok, evidence }) {
  await bridgePost('/api/channels/live-status/refresh', { date: '2026-12-12', channels: [channel] });
  const q = await bridgeGet('/api/channels/queue?status=pending_bridge');
  const job = q.body.jobs.find((j) => j.channel === channel);
  assert.ok(job, `${channel} 조회 작업이 있어야 한다`);
  const claim = await bridgePost(`/api/channels/jobs/${job.id}/claim`, { bridgeId: 'test-bridge', leaseMs: 60000 });
  await bridgePost(`/api/channels/jobs/${job.id}/complete`, { leaseToken: claim.body.leaseToken, ok, applied: false, evidence });
}

before(async () => { await startServer(); });
after(async () => { await stopServer(); });

test('현황 API: 채널마다 stateLabel·stateAction·retryLabel 이 실려 온다(원인 구분)', async () => {
  const liveEvidence = {
    readOnly: true,
    live: {
      month: '2026-12', source: 'executor',
      days: { '2026-12-12': { products: parsers.parseYeogiCell(['12', '미니룸', '판매', '판매', '0', '잔여', '1', '47,000']) } },
      session: { ok: true, at: new Date().toISOString() },
    },
  };
  await completeJobFor('yeogi', { ok: true, evidence: liveEvidence });
  await completeJobFor('nol', { ok: false, evidence: { code: 'bot_challenge', error: '놀 (NOL): Cloudflare 보안 확인 화면에서 멈췄습니다.' } });
  await completeJobFor('agoda', { ok: false, evidence: { code: 'bad_credentials', error: '아고다: 아이디/비밀번호가 맞지 않습니다.' } });

  const { body } = await api('/api/channels/live-status?date=2026-12-12');
  const byId = Object.fromEntries(body.channels.map((c) => [c.id, c]));
  assert.equal(byId.yeogi.stateLabel, null, '정상 채널은 경고 문구 없음');
  assert.equal(byId.yeogi.retryLabel, '↻ 새로고침');
  assert.match(byId.nol.stateLabel, /봇 차단\(Cloudflare\)/);
  assert.equal(byId.nol.stateAction, 'relogin');
  assert.equal(byId.nol.retryLabel, '↻ 다시 로그인');
  assert.match(byId.agoda.stateLabel, /비밀번호가 일치하지 않습니다/);
  assert.equal(byId.agoda.stateAction, 'settings');
  // 세션 목록에도 같은 문구가 보인다.
  const sessions = await api('/api/channels/sessions');
  assert.match(sessions.body.channels.find((c) => c.id === 'nol').stateLabel, /봇 차단/);
});

test('자동 세션 유지 API: 정상 세션 채널만 sync 를 넣고, 차단 채널은 이유와 함께 건너뛴다', async () => {
  const r = await bridgePost('/api/channels/keepalive', { reason: 'test' });
  assert.equal(r.status, 200);
  assert.equal(r.body.enabled, false, '임시 STATE_FILE(테스트)에서는 자동 타이머가 꺼져 있다');
  const targets = r.body.targets;
  assert.ok(targets.includes('yeogi'), '세션이 살아 있는 채널은 유지 대상');
  assert.ok(!targets.includes('nol'), '부트 차단 채널은 대상 아님');
  assert.ok(!targets.includes('agoda'), '비밀번호 오류 채널은 대상 아님');
  const decisions = Object.fromEntries(r.body.decisions.map((x) => [x.channel, x]));
  assert.equal(decisions.nol.reason, 'blocked');
  assert.equal(decisions.nol.code, 'bot_challenge');
  assert.equal(decisions.agoda.reason, 'blocked');
  assert.equal(decisions.agoda.code, 'bad_credentials');
  assert.equal(decisions.kkulstay.reason, 'no_session', '세션을 모르는 채널은 깨우지 않는다');
  assert.ok(r.body.jobs.every((j) => j.action === 'sync'), '가벼운 현황 읽기만 넣는다');
  assert.ok(r.body.jobs.every((j) => j.channel !== 'nol' && j.channel !== 'agoda'));
  // 채널별 건강 상태가 함께 온다(2026-12-19): state·reason·code 가 채널마다 붙는다.
  assert.ok(r.body.health && Array.isArray(r.body.health.channels), 'health.channels');
  assert.equal(r.body.health.cadenceMinutes, 40);
  const healthBy = Object.fromEntries(r.body.health.channels.map((x) => [x.channel, x]));
  assert.equal(healthBy.nol.state, 'blocked');
  assert.equal(healthBy.agoda.state, 'blocked');
  assert.equal(healthBy.kkulstay.state, 'no_session');
  assert.equal(healthBy.yeogi.state, 'due');
  // 마지막 건강 상태는 GET 으로도 읽힌다.
  const info = await bridgeGet('/api/channels/keepalive');
  assert.equal(info.status, 200);
  assert.equal(info.body.health.cadenceMinutes, 40);
  assert.ok(info.body.health.transport === 'home-agent' || info.body.health.transport === 'local-executor');
});
