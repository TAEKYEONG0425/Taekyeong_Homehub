// StayOps — 네이버(nid.naver.com/nidlogin.login) 로그인 '실제 제출' 테스트. Run: npm test
//
// 왜 필요한가(2026-12-12 haemil 실서버):
//   아이디·비밀번호는 입력됐는데 오류 문구·캡차·새 기기 인증 없이 로그인 화면에 그대로 남았다.
//   원인은 페이지 스크립트로 만든 합성 클릭(`dispatchEvent(new MouseEvent('click'))`) —
//   네이버 로그인 버튼은 `<button type="button">` + JS 핸들러 구조라 신뢰된 입력이 아니면
//   폼 제출이 일어나지 않는다. 실제 네이버 화면(2026-12-12 브라우저로 확인):
//     form[name="frmNIDLogin"] · #id · #pw · button#loginBtn_row(type=button, 보임)
//     button#loginBtn_column(type=button, 숨김) · 오류 글자는 div.form_message(.error) 에만 보인다.
//
// 여기서 보는 것(브라우저·실제 사이트는 열지 않는다):
//  ① cdp.Page.mouseClick / pressKey 가 CDP Input.* 로 실제 입력을 보내는지
//  ② submitLoginForm 이 '마우스 클릭 → Enter → JS 폴백' 순서로 제출하는지
//  ③ 로그인 실패 evidence 가 clicked·afterUrl·errorText 세 가지만 남기고 본문을 덤프하지 않는지
//  ④ 실행기(ensureSession)·공개 달력 읽기(readPublic)가 그 증거를 그대로 올려 보내는지
const { test } = require('node:test');
const assert = require('node:assert/strict');

const cdp = require('../lib/channels/executor/cdp');
const helpers = require('../lib/channels/executor/sites/helpers');
const sites = require('../lib/channels/executor/sites');
const executor = require('../lib/channels/executor');

// 네이버 로그인 버튼(실제 좌표) — 보이는 것은 row 쪽이고 column 은 0x0 이다.
const NAVER_BUTTON = {
  ok: true, selector: '#loginBtn_row', tag: 'BUTTON', id: 'loginBtn_row',
  text: '로그인', disabled: false, x: 953, y: 470, w: 420, h: 48,
};
const LOGIN_URL = 'https://nid.naver.com/nidlogin.login';
const AFTER_URL = 'https://nid.naver.com/nidlogin.login?mode=form&url=https%3A%2F%2Fpartner.booking.naver.com';
const NAVER_ERROR = '아이디 또는 비밀번호가 올바르지 않습니다. 다시 확인해 주세요.';

// ---- ① CDP 실제 입력 --------------------------------------------------------

function fakePageWithConn() {
  const sent = [];
  const conn = {
    async send(method, params) { sent.push([method, params]); return {}; },
    close() {},
    on() {},
  };
  const page = new cdp.Page({ conn, sessionId: 'S1', proc: null, userDataDir: '/tmp/stayops-test', log: () => {} });
  return { page, sent };
}

test('cdp.mouseClick: 좌표를 반올림해 mouseMoved→mousePressed→mouseReleased 를 보낸다', async () => {
  const { page, sent } = fakePageWithConn();
  const at = await page.mouseClick(953.4, 470.6);
  assert.deepEqual(at, { x: 953, y: 471 });
  assert.deepEqual(sent.map(([m]) => m), ['Input.dispatchMouseEvent', 'Input.dispatchMouseEvent', 'Input.dispatchMouseEvent']);
  assert.deepEqual(sent.map(([, p]) => p.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  const pressed = sent[1][1];
  assert.equal(pressed.x, 953);
  assert.equal(pressed.y, 471);
  assert.equal(pressed.button, 'left');
  assert.equal(pressed.buttons, 1, '누르는 동안 버튼이 눌린 상태여야 한다');
  assert.equal(sent[2][1].buttons, 0);
});

test('cdp.pressKey(Enter): text:"\\r" 과 가상키 13 을 넣어 keyDown/keyUp 을 보낸다', async () => {
  const { page, sent } = fakePageWithConn();
  assert.equal(await page.pressKey('Enter'), 'Enter');
  assert.deepEqual(sent.map(([m]) => m), ['Input.dispatchKeyEvent', 'Input.dispatchKeyEvent']);
  const down = sent[0][1];
  const up = sent[1][1];
  assert.equal(down.type, 'keyDown');
  assert.equal(down.key, 'Enter');
  assert.equal(down.code, 'Enter');
  assert.equal(down.windowsVirtualKeyCode, 13);
  assert.equal(down.nativeVirtualKeyCode, 13);
  assert.equal(down.text, '\r', 'Enter 는 \\r 텍스트가 있어야 폼이 제출된다');
  assert.equal(up.type, 'keyUp');
  assert.equal(up.text, undefined);
});

test('cdp.mouseClick: 좌표가 숫자가 아니면 실제 입력을 보내지 않고 멈춘다', async () => {
  const { page, sent } = fakePageWithConn();
  await assert.rejects(() => page.mouseClick(NaN, 10), /좌표/);
  assert.equal(sent.length, 0);
});

// ---- ② submitLoginForm 순서 --------------------------------------------------

// submitLoginForm 이 부르는 스크립트를 문자열로 구분해 응답하는 가짜 페이지.
function submitPage({
  states = null,               // loginSubmitState 응답 순서(없으면 로그인 화면 그대로)
  clickProbe = NAVER_BUTTON,
  focus = { ok: true, label: '#pw' },
  jsResult = { clicked: null },
  withSend = true,
} = {}) {
  const calls = [];
  let stateIndex = 0;
  const page = {
    calls,
    eval: async (expr) => {
      const s = String(expr);
      calls.push(['eval', s]);
      if (s.includes('errorText:') && s.includes('hasPassword')) {
        if (!states) return { url: LOGIN_URL, hasPassword: true, errorText: null };
        const st = states[Math.min(stateIndex, states.length - 1)];
        stateIndex += 1;
        return st;
      }
      if (s.includes('scrollIntoView')) return clickProbe;
      if (s.includes('document.activeElement === el')) return focus;
      if (s.includes('requestSubmit')) return jsResult;
      return null;
    },
  };
  if (withSend) page.send = async (m, p) => { calls.push(['send', m, p]); return {}; };
  return page;
}

test('submitLoginForm: 버튼 중심 좌표로 실제 마우스 클릭하고 클릭 후 증거를 돌려준다', async () => {
  const page = submitPage({
    states: [
      { url: LOGIN_URL, hasPassword: true, errorText: null },
      { url: AFTER_URL, hasPassword: true, errorText: NAVER_ERROR },
    ],
  });
  const r = await helpers.submitLoginForm(page, { waitMs: 300, pollMs: 50 });
  const sent = page.calls.filter((c) => c[0] === 'send');
  assert.deepEqual(sent.map((c) => c[1]), ['Input.dispatchMouseEvent', 'Input.dispatchMouseEvent', 'Input.dispatchMouseEvent']);
  assert.equal(sent[1][2].x, 953, '버튼 중심 x 좌표');
  assert.equal(sent[1][2].y, 470, '버튼 중심 y 좌표');
  assert.equal(r.changed, true);
  assert.equal(r.method, 'mouse');
  assert.equal(r.clicked, 'mouse:button#loginBtn_row');
  assert.equal(r.afterUrl, AFTER_URL);
  assert.equal(r.errorText, NAVER_ERROR);
  assert.equal(sent.some((c) => c[1] === 'Input.dispatchKeyEvent'), false, '제출되면 Enter 를 또 누르지 않는다');
});

test('submitLoginForm: 마우스 클릭이 먹히지 않으면 #pw 포커스 + Enter 로 제출한다', async () => {
  const page = submitPage();   // 클릭해도 화면이 그대로인 상황
  const r = await helpers.submitLoginForm(page, { waitMs: 150, pollMs: 30 });
  const keys = page.calls.filter((c) => c[0] === 'send' && c[1] === 'Input.dispatchKeyEvent');
  assert.equal(keys.length, 2, 'keyDown + keyUp');
  assert.equal(keys[0][2].type, 'keyDown');
  assert.equal(keys[0][2].text, '\r');
  assert.equal(keys[0][2].windowsVirtualKeyCode, 13);
  assert.ok(page.calls.some((c) => c[0] === 'eval' && String(c[1]).includes('document.activeElement === el')), '#pw 에 포커스를 준다');
  assert.equal(r.clicked, 'mouse:button#loginBtn_row|enter');
  assert.equal(r.method, 'enter');
});

test('submitLoginForm: 실제 입력을 보낼 수 없는 페이지(가짜)는 기다리지 않고 JS 폴백으로 간다', async () => {
  const page = submitPage({ withSend: false, jsResult: { clicked: 'js-click', target: 'button#loginBtn_row' } });
  const r = await helpers.submitLoginForm(page);
  assert.equal(r.clicked, 'js-click');
  assert.equal(r.method, 'js-click');
  assert.equal(page.calls.some((c) => c[0] === 'send'), false);
  // 페이지로 보낸 스크립트가 모두 문법에 맞는지(이스케이프 실수 방지)
  for (const [, expr] of page.calls.filter((c) => c[0] === 'eval')) {
    assert.doesNotThrow(() => new Function('__s', 'location', 'document', 'getComputedStyle', expr), `스크립트 문법: ${String(expr).slice(0, 60)}`);
  }
});

test('submitLoginForm: 버튼을 못 찾아도 requestSubmit 폴백을 시도하고 clicked 를 남긴다', async () => {
  const page = submitPage({
    withSend: false,
    clickProbe: { ok: false, seen: ['로그인'] },
    jsResult: { clicked: 'requestSubmit', target: 'frmNIDLogin' },
  });
  const r = await helpers.submitLoginForm(page);
  assert.equal(r.method, 'requestSubmit');
  assert.equal(r.clicked, 'requestSubmit');
  assert.ok(r.attempts.some((a) => a.how === 'mouse' && a.skipped === 'submit_button_not_found'));
});

test('submitLoginForm: 클릭 뒤 페이지가 넘어가는 중(eval 실패)이면 제출된 것으로 보고 Enter 를 또 누르지 않는다', async () => {
  let clickedOnce = false;
  const page = {
    calls: [],
    eval: async (expr) => {
      const s = String(expr);
      page.calls.push(['eval', s]);
      if (s.includes('errorText:') && s.includes('hasPassword')) {
        if (clickedOnce) throw new Error('Execution context was destroyed');
        return { url: LOGIN_URL, hasPassword: true, errorText: null };
      }
      if (s.includes('scrollIntoView')) return NAVER_BUTTON;
      if (s.includes('requestSubmit')) return { clicked: 'js-click' };
      return null;
    },
    send: async (m, p) => { page.calls.push(['send', m, p]); if (m === 'Input.dispatchMouseEvent' && p.type === 'mouseReleased') clickedOnce = true; return {}; },
  };
  const r = await helpers.submitLoginForm(page, { waitMs: 2000, pollMs: 50 });
  assert.equal(r.changed, true, '이동 중이면 제출된 것으로 본다');
  assert.equal(r.method, 'mouse');
  assert.equal(page.calls.some((c) => c[0] === 'send' && c[1] === 'Input.dispatchKeyEvent'), false);
  assert.equal(page.calls.some((c) => c[0] === 'eval' && String(c[1]).includes('requestSubmit')), false, 'JS 폴백까지 가지 않는다');
});

test('loginSubmitState: 페이지 이동 중 eval 이 실패해도 던지지 않고 null 증거를 돌려준다', async () => {
  const state = await helpers.loginSubmitState({ eval: async () => { throw new Error('gone'); } });
  assert.equal(state.url, null);
  assert.equal(state.errorText, null);
  assert.equal(state.moving, true);
});

test('loginSubmitControl: 숨은 column 버튼(0x0)이 아니라 보이는 row 버튼을 쓴다', async () => {
  const page = submitPage();
  const ctl = await helpers.loginSubmitControl(page);
  assert.equal(ctl.ok, true);
  assert.equal(ctl.id, 'loginBtn_row');
  assert.equal(ctl.label, 'button#loginBtn_row', '버튼을 id 로 알아볼 수 있게 남긴다');
  assert.ok(ctl.w > 0 && ctl.h > 0);
});

// ---- ③ 로그인 실패 evidence는 세 가지만 ---------------------------------------

// 네이버 로그인 화면을 흉내 낸 페이지(입력·제출·오류 요소).
function naverLoginPage({ errorText = NAVER_ERROR, submitPath = 'js-click', onLogin = true } = {}) {
  const calls = [];
  return {
    calls,
    url: async () => LOGIN_URL,
    goto: async (u) => { calls.push(['goto', u]); return u; },
    waitFor: async () => { calls.push(['waitFor']); const e = new Error('조건 대기 시간 초과: 네이버 로그인 완료'); e.timeout = true; throw e; },
    screenshot: async () => null,
    eval: async (expr) => {
      const s = String(expr);
      calls.push(['eval', s]);
      if (s.includes("querySelectorAll('input')") && s.includes('readOnly')) {
        return [
          { index: 0, type: 'text', name: 'id', placeholder: '아이디', ariaLabel: '', visible: true, disabled: false, readOnly: false },
          { index: 1, type: 'password', name: 'pw', placeholder: '비밀번호', ariaLabel: '', visible: true, disabled: false, readOnly: false },
        ];
      }
      if (s.includes('setValue(idEl')) {
        const m = /setValue\(idEl, "([^"]*)"/.exec(s);
        return { idValue: m ? m[1] : null, idName: 'id', idPlaceholder: '아이디', pwLength: 8 };
      }
      if (s.includes('errorText:') && s.includes('hasPassword')) return { url: LOGIN_URL, hasPassword: true, errorText };
      if (s.includes('scrollIntoView')) return NAVER_BUTTON;
      if (s.includes('document.activeElement === el')) return { ok: false };
      if (s.includes('requestSubmit')) return { clicked: submitPath, target: 'button#loginBtn_row' };
      if (s.includes('nidlogin') && s.includes('hasPw')) return { url: LOGIN_URL, onLogin, hasPw: true };
      if (s.includes('challengeStage') || s.includes('challengeFrame')) {
        return {
          text: '네이버 로그인\n아이디 또는 전화번호\n비밀번호', url: LOGIN_URL, hasPassword: true,
          hasOtpInput: false, hasEntryButton: true, challengeStage: false, challengeFrame: false,
        };
      }
      return null;
    },
  };
}

test('네이버 login 실패: evidence 는 clicked·afterUrl·errorText 세 가지만(본문 덤프 없음)', async () => {
  const page = naverLoginPage();
  const r = await sites.byId('naver').login(page, { loginId: 'xorud8584', password: 'secret' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'login_failed');
  assert.deepEqual(Object.keys(r.evidence).sort(), ['afterUrl', 'clicked', 'errorText']);
  assert.equal(r.evidence.clicked, 'js-click');
  assert.equal(r.evidence.afterUrl, LOGIN_URL);
  assert.equal(r.evidence.errorText, NAVER_ERROR);
  assert.equal(r.detail, undefined, '예전 detail(입력칸 목록) 대신 evidence 를 쓴다');
  assert.match(r.reason, /아이디 또는 비밀번호가 올바르지 않습니다/);
  assert.ok(JSON.stringify(r.evidence).length < 400, '증거가 길지 않다(본문 덤프 없음)');
});

test('네이버 login 실패: 버튼을 찾지 못하면 그 사실을 그대로 알린다', async () => {
  // 버튼을 못 찾아 제출 자체가 안 됐고, 오류 문구도 뜨지 않은 상황.
  const page = naverLoginPage({ errorText: null });
  const evalOriginal = page.eval;
  page.eval = async (expr) => {
    const s = String(expr);
    if (s.includes('scrollIntoView')) return { ok: false, seen: ['아이디 찾기', '회원가입'] };
    if (s.includes('requestSubmit')) return { clicked: null };
    return evalOriginal(expr);
  };
  const r = await sites.byId('naver').login(page, { loginId: 'id', password: 'pw' });
  assert.equal(r.ok, false);
  assert.equal(r.evidence.clicked, null);
  assert.equal(r.evidence.errorText, null);
  assert.match(r.reason, /로그인 버튼을 찾지 못해|로그인 화면에 그대로/);
});

// ---- ④ 실행기·공개 달력 읽기로 증거 전달 -------------------------------------

test('readPublic: 로그인 실패 증거(clicked/afterUrl/errorText)를 evidence 로 돌려준다', async () => {
  const page = naverLoginPage();
  const r = await sites.byId('naver').readPublic(page, { month: '2026-12', login: { loginId: 'id', password: 'pw' } });
  assert.equal(r.ok, false);
  assert.deepEqual(Object.keys(r.evidence).sort(), ['afterUrl', 'clicked', 'errorText']);
  assert.equal(r.evidence.errorText, NAVER_ERROR);
  assert.equal(r.detail, undefined, 'detail 에 페이지 내용을 담지 않는다');
});

test('ensureSession: 로그인 실패 증거를 login 필드로 그대로 올려 보낸다', async () => {
  const evidence = { clicked: 'mouse:button#loginBtn_row', afterUrl: LOGIN_URL, errorText: NAVER_ERROR };
  const page = {
    goto: async () => LOGIN_URL,
    eval: async () => ({
      text: '네이버 로그인\n아이디 또는 전화번호\n비밀번호', url: LOGIN_URL, hasPassword: true,
      hasOtpInput: false, hasEntryButton: true, challengeStage: false, challengeFrame: false,
    }),
    url: async () => LOGIN_URL,
  };
  const site = {
    id: 'naver', name: '네이버 스마트플레이스', partnerUrl: 'https://partner.booking.naver.com/bizes/878582',
    isLoggedIn: async () => ({ ok: false, reason: '네이버 로그인 화면입니다(세션 만료).' }),
    login: async () => ({ ok: false, code: 'login_failed', reason: `네이버 로그인 실패: ${NAVER_ERROR}`, hint: '아이디/비밀번호 확인', evidence }),
  };
  const session = await executor.ensureSession(page, site, { secrets: { naver: { loginId: 'id', password: 'pw' } } });
  assert.equal(session.ok, false);
  assert.equal(session.code, 'login_failed');
  assert.deepEqual(session.login, evidence);
});

test('ensureSession: 어댑터가 증거를 남기지 않으면 login 은 null 이다(빈 객체로 꾸미지 않는다)', async () => {
  const page = {
    goto: async () => LOGIN_URL,
    eval: async () => ({
      text: '네이버 로그인\n아이디\n비밀번호', url: LOGIN_URL, hasPassword: true,
      hasOtpInput: false, hasEntryButton: true, challengeStage: false, challengeFrame: false,
    }),
    url: async () => LOGIN_URL,
  };
  const site = {
    id: 'naver', name: '네이버 스마트플레이스', partnerUrl: 'https://partner.booking.naver.com/bizes/878582',
    isLoggedIn: async () => ({ ok: false, reason: '세션 만료' }),
    login: async () => ({ ok: false, code: 'login_failed', reason: '네이버 로그인 실패' }),
  };
  const session = await executor.ensureSession(page, site, { secrets: { naver: { loginId: 'id', password: 'pw' } } });
  assert.equal(session.login, null);
});
