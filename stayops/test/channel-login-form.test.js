// StayOps — 파트너센터 로그인 폼 · Cloudflare(보안 확인) · 세션 재사용 테스트. Run: npm test
//
// 2026-12-12 haemil 실서버 sync 테스트에서 드러난 두 가지:
//   ① 여기어때(ad.goodchoice.kr): 아이디 칸이 비어 "아이디를 입력해주세요." 에서 멈춤
//      → 페이지에 숨은 '휴대폰 인증' input#phone_number(type=text, display:none)가 먼저 있어
//        예전 셀렉터가 그 숨은 칸을 골랐다. 실제 칸은 <input name="uid">.
//   ② 놀(account.yanolja.biz): Cloudflare Turnstile("Performing security verification")에서 멈춤
//      → guards 가 bot_challenge 로 구분해 알리고, 세션(쿠키) 재사용 / 헤드풀(xvfb) 로 넘긴다.
//
// 실제 사이트·브라우저는 열지 않는다(가짜 페이지 + 순수 함수).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { pickLoginFields } = require('../lib/channels/executor/login-form');
const guards = require('../lib/channels/executor/guards');
const cdp = require('../lib/channels/executor/cdp');
const executor = require('../lib/channels/executor');
const sites = require('../lib/channels/executor/sites');
const helpers = require('../lib/channels/executor/sites/helpers');

// ---- ① 아이디 칸 고르기 ------------------------------------------------------

// ad.goodchoice.kr/login 실제 DOM(2026-12-12 브라우저로 확인):
//   [0] input#phone_number  type=text  display:none (휴대폰 인증 폼)
//   [1] input#phone_number_mask type=text readonly
//   [2] input#authenticationNumber type=text (숨은 폼 안)
//   [3] input[name="uid"] type=text placeholder="아이디를 입력해주세요"
//   [4] input[type="password"] placeholder="비밀번호를 입력해주세요"
//   [5] input[type="checkbox"]
const YEOGI_INPUTS = [
  { index: 0, type: 'text', name: 'phone_number', placeholder: '휴대폰 번호', visible: false, disabled: false, readOnly: true },
  { index: 1, type: 'text', name: 'phone_number_mask', placeholder: '휴대폰 번호', visible: false, disabled: false, readOnly: true },
  { index: 2, type: 'text', name: 'authenticationNumber', placeholder: '인증번호 4자리 입력', visible: false, disabled: false, readOnly: false },
  { index: 3, type: 'text', name: 'uid', placeholder: '아이디를 입력해주세요', visible: true, disabled: false, readOnly: false },
  { index: 4, type: 'password', name: '', placeholder: '비밀번호를 입력해주세요', visible: true, disabled: false, readOnly: false },
  { index: 5, type: 'checkbox', name: '', placeholder: '', visible: true, disabled: false, readOnly: false },
];

// account.yanolja.biz 실제 DOM: 이름 없는 text 칸(언어 선택) → name="id" → name="password"
const NOL_INPUTS = [
  { index: 0, type: 'text', name: '', placeholder: '', visible: true, disabled: false, readOnly: false },
  { index: 1, type: 'hidden', name: '', placeholder: '', visible: false, disabled: false, readOnly: false },
  { index: 2, type: 'text', name: 'id', placeholder: '아이디 입력', visible: true, disabled: false, readOnly: false },
  { index: 3, type: 'password', name: 'password', placeholder: '비밀번호 입력', visible: true, disabled: false, readOnly: false },
  { index: 4, type: 'checkbox', name: '', placeholder: '', visible: true, disabled: false, readOnly: false },
];

test('여기어때: 숨은 휴대폰 번호 칸이 아니라 name="uid" 아이디 칸을 고른다', () => {
  const pick = pickLoginFields(YEOGI_INPUTS);
  assert.equal(pick.id, 3, '아이디는 input[name="uid"]');
  assert.equal(pick.pw, 4);
  assert.equal(pick.why, 'name');
});

test('놀: 앞의 이름 없는 text 칸이 아니라 name="id" 를 고른다', () => {
  const pick = pickLoginFields(NOL_INPUTS);
  assert.equal(pick.id, 2);
  assert.equal(pick.pw, 3);
});

test('이름·placeholder 단서가 없으면 비밀번호 바로 앞 칸을 아이디로 본다(마지막 수단)', () => {
  const pick = pickLoginFields([
    { index: 0, type: 'text', name: '', placeholder: '검색', visible: true },
    { index: 1, type: 'text', name: '', placeholder: '', visible: true },
    { index: 2, type: 'password', name: '', placeholder: '', visible: true },
  ]);
  assert.equal(pick.id, 1);
  assert.equal(pick.pw, 2);
  assert.equal(pick.why, 'before-password');
});

test('보이는 칸만 고른다 — 숨은 칸·readonly 칸은 후보에서 빠진다', () => {
  const pick = pickLoginFields([
    { index: 0, type: 'text', name: 'uid', placeholder: '', visible: false },
    { index: 1, type: 'text', name: 'uid2', placeholder: '', visible: true, readOnly: true },
    { index: 2, type: 'text', name: 'loginId', placeholder: '', visible: true },
    { index: 3, type: 'password', name: '', placeholder: '', visible: true },
  ]);
  assert.equal(pick.id, 2);
});

function stubPage(rules, { url = 'https://example.test/' } = {}) {
  return {
    url: async () => url,
    goto: async (u) => u,
    waitFor: async () => true,
    screenshot: async () => null,
    eval: async (expr) => {
      for (const [needle, value] of rules) {
        const hit = needle instanceof RegExp ? needle.test(expr) : String(expr).includes(needle);
        if (hit) return typeof value === 'function' ? value(expr) : value;
      }
      return null;
    },
  };
}

test('fillLogin: 값이 실제로 들어갔는지 다시 읽어 확인한다(안 들어가면 id_not_filled)', async () => {
  const ok = stubPage([
    ['isVisible(el)', YEOGI_INPUTS],
    ['idValue:', { idValue: 'haemil-id', idName: 'uid', idPlaceholder: '아이디를 입력해주세요', pwLength: 8 }],
  ]);
  const r1 = await helpers.fillLogin(ok, { loginId: 'haemil-id', password: 'pw-123456' });
  assert.equal(r1.ok, true);
  assert.equal(r1.idName, 'uid');

  const rejected = stubPage([
    ['isVisible(el)', YEOGI_INPUTS],
    ['idValue:', { idValue: '', idName: 'uid', idPlaceholder: '아이디를 입력해주세요', pwLength: 8 }],
  ]);
  const r2 = await helpers.fillLogin(rejected, { loginId: 'haemil-id', password: 'pw-123456' });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'id_not_filled');
  assert.match(r2.reason, /아이디 칸/);
});

test('여기어때 login: 아이디가 안 들어가면 비밀번호를 눌러 보지 않고 id_not_filled 로 멈춘다', async () => {
  const page = stubPage([
    ['isVisible(el)', YEOGI_INPUTS],
    ['idValue:', { idValue: '', idName: 'uid', idPlaceholder: '아이디를 입력해주세요', pwLength: 8 }],
  ]);
  const r = await sites.byId('yeogi').login(page, { loginId: 'haemil-id', password: 'pw-123456' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'id_not_filled');
});

test('여기어때 login: 로그인 화면에 그대로 있으면 화면 오류 문구를 그대로 돌려준다', async () => {
  const page = stubPage([
    ['isVisible(el)', YEOGI_INPUTS],
    ['idValue:', { idValue: 'haemil-id', idName: 'uid', idPlaceholder: '아이디를 입력해주세요', pwLength: 8 }],
    ["__s.click('button', '로그인'", true],
    ['waitFor', null],
    ['bodyText()', '아이디를 입력해주세요. 비밀번호를 입력해주세요.'],
  ]);
  page.waitFor = async () => { const e = new Error('조건 대기 시간 초과: 여기어때 로그인 완료'); e.timeout = true; throw e; };
  const r = await sites.byId('yeogi').login(page, { loginId: 'haemil-id', password: 'pw-123456' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'login_failed');
  assert.match(r.reason, /아이디를 입력해주세요/);
});

// ---- ② Cloudflare / Turnstile ------------------------------------------------

test('guards: Cloudflare Turnstile 보안 확인을 bot_challenge 로 구분한다(비밀번호 오류와 다르다)', () => {
  const t1 = guards.classifyLoginPage({ text: 'Performing security verification', url: 'https://account.yanolja.biz/' }, '놀');
  assert.equal(t1.code, 'bot_challenge');
  assert.match(t1.error, /Cloudflare|Turnstile/);
  assert.match(t1.hint, /storageState|세션/);

  const t2 = guards.classifyLoginPage({ text: 'Just a moment...', hasPassword: true }, '놀');
  assert.equal(t2.code, 'bot_challenge');

  // iframe/cf 스크립트가 있으면 문구가 영어가 아니어도 잡는다
  const t3 = guards.classifyLoginPage({ text: '로그인', hasChallenge: true, hasPassword: true }, '놀');
  assert.equal(t3.code, 'bot_challenge');

  // 보안 확인이 없는 평범한 로그인 실패는 그대로 bad_credentials
  const plain = guards.classifyLoginPage({ text: '로그인', hasPassword: true }, '놀');
  assert.equal(plain.code, 'bad_credentials');
});

test('readLoginState: Cloudflare iframe·challenge 스크립트를 hasChallenge 로 읽는다', async () => {
  const yes = stubPage([['challenge-stage', { text: '', url: 'https://account.yanolja.biz/', hasPassword: false, hasChallenge: true }]]);
  const s1 = await guards.readLoginState(yes);
  assert.equal(s1.hasChallenge, true);
  const no = stubPage([['challenge-stage', { text: '', url: 'https://x/', hasPassword: true, hasChallenge: false }]]);
  const s2 = await guards.readLoginState(no);
  assert.equal(s2.hasChallenge, false);
});

test('ensureSession 흐름: 보안 확인(bot_challenge)이면 아이디/비밀번호를 넣지 않고 멈춘다', async () => {
  // runJob 은 브라우저를 띄우므로, 판단 로직(classify)만으로 확인한다 — executor 가 이 코드를 재시도 대상이 아닌 '중단'으로 다룬다.
  const api = require('node:fs').readFileSync(path.join(__dirname, '..', 'lib', 'channels', 'executor', 'index.js'), 'utf8');
  assert.match(api, /pre\.code === 'captcha_required' \|\| pre\.code === 'otp_required' \|\| pre\.code === 'account_locked' \|\| pre\.code === 'bot_challenge'/);
});

// ---- ③ 세션(쿠키/storageState) 재사용 ----------------------------------------

test('normalizeStorageState: Playwright storageState 와 쿠키 편집기 배열을 모두 받는다', () => {
  const pw = cdp.normalizeStorageState({
    cookies: [
      { name: 'NID_AUT', value: 'v1', domain: '.naver.com', path: '/', expires: 1790000000, httpOnly: true, secure: true, sameSite: 'None' },
      { name: 'noDomain', value: 'x' },
    ],
    origins: [{ origin: 'https://partner.yanolja.com', localStorage: [{ name: 'k', value: 'v' }, { bad: 1 }] }],
  });
  assert.equal(pw.cookies.length, 1, '도메인 없는 쿠키는 버린다');
  assert.equal(pw.cookies[0].sameSite, 'None');
  assert.equal(pw.cookies[0].expires, 1790000000);
  assert.deepEqual(pw.origins[0].localStorage, [{ name: 'k', value: 'v' }]);

  const arr = cdp.normalizeStorageState([
    { name: 'a', value: 'b', domain: 'account.yanolja.biz', expirationDate: 1790000123.9 },
  ]);
  assert.equal(arr.cookies.length, 1);
  assert.equal(arr.cookies[0].expires, 1790000124);
  assert.equal(arr.cookies[0].path, '/');
});

test('applyStorageState: 쿠키를 CDP Network.setCookie 로 넣고 값은 로그에 쓰지 않는다', async () => {
  const sent = [];
  const logs = [];
  const page = {
    send: async (method, params) => { sent.push([method, params]); if (method === 'Network.setCookie' && params.domain === 'bad.example') return { success: false }; return { success: true }; },
    goto: async () => '',
    eval: async () => 2,
  };
  const state = {
    cookies: [
      { name: 'sid', value: 'SECRET-VALUE', domain: '.yanolja.biz', path: '/', secure: true, httpOnly: true },
      { name: 'x', value: 'y', domain: 'bad.example', path: '/' },
    ],
    origins: [{ origin: 'https://partner.yanolja.com', localStorage: [{ name: 'k', value: 'v' }] }],
  };
  const r = await cdp.applyStorageState(page, state, { log: (m) => logs.push(m) });
  assert.ok(sent.some(([m]) => m === 'Network.enable'));
  const cookieCalls = sent.filter(([m]) => m === 'Network.setCookie');
  assert.equal(cookieCalls.length, 3, '실패한 1건은 url 방식으로 한 번 더 시도한다');
  assert.equal(r.cookies, 2);
  assert.equal(r.origins, 2);
  assert.equal(logs.join(' ').includes('SECRET-VALUE'), false, '쿠키 값은 로그에 남기지 않는다');
});

test('세션 파일 경로: 기본 data/sessions/<채널>.json, STAYOPS_STORAGE_STATE 가 있으면 그것을 쓴다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-state-'));
  const base = executor.storageStatePath(dir, 'nol', {});
  assert.equal(base, path.join(dir, 'sessions', 'nol.json'));
  const file = path.join(dir, 'one.json');
  assert.equal(executor.storageStatePath(dir, 'nol', { storageStatePath: file }), file);
  assert.equal(executor.storageStatePath(dir, 'nol', { storageStatePath: dir }), path.join(dir, 'nol.json'));

  // 파일이 있으면 개수를 읽고, 없으면 null
  assert.equal(executor.loadStorageState(dir, 'nol', {}), null);
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', 'nol.json'), JSON.stringify({ cookies: [{ name: 'a', value: 'b', domain: '.yanolja.biz' }] }));
  const loaded = executor.loadStorageState(dir, 'nol', {});
  assert.equal(loaded.cookies, 1);
  assert.equal(path.basename(loaded.file), 'nol.json');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('드라이버 환경설정: STAYOPS_HEADLESS=0 이면 헤드풀(화면 있는 크롬)로 뜬다', () => {
  const driver = require('../bridge/driver-local');
  const prev = { h: process.env.STAYOPS_HEADLESS, s: process.env.STAYOPS_STORAGE_STATE };
  try {
    process.env.STAYOPS_HEADLESS = '0';
    process.env.STAYOPS_STORAGE_STATE = '/tmp/sessions';
    const o = driver.optionsFromEnv();
    assert.equal(o.headless, false);
    assert.equal(o.storageStatePath, '/tmp/sessions');
    assert.equal(o.allowWrite, true);
    delete process.env.STAYOPS_HEADLESS;
    assert.equal(driver.optionsFromEnv().headless, true, '기본은 헤드리스');
  } finally {
    if (prev.h == null) delete process.env.STAYOPS_HEADLESS; else process.env.STAYOPS_HEADLESS = prev.h;
    if (prev.s == null) delete process.env.STAYOPS_STORAGE_STATE; else process.env.STAYOPS_STORAGE_STATE = prev.s;
  }
});

test('자동화 흔적 지우기 스크립트가 문법에 맞고 webdriver 를 숨긴다', () => {
  assert.doesNotThrow(() => new Function(cdp.STEALTH_SOURCE));
  assert.match(cdp.STEALTH_SOURCE, /navigator, 'webdriver'/);
});

test('worker: data/sessions/<채널>.json 이 있으면 그 채널을 \'세션 있음\'으로 보고한다', () => {
  const worker = require('../bridge/worker');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-sessions-'));
  assert.deepEqual(worker.detectStoredSessions(dir), {}, '빈 디렉터리');
  fs.writeFileSync(path.join(dir, 'nol.json'), '{"cookies":[{"name":"a","value":"b","domain":".yanolja.biz"}]}');
  fs.writeFileSync(path.join(dir, 'yeogi.json'), '{}');
  assert.deepEqual(worker.detectStoredSessions(dir), { nol: true }, '비어 있는 파일은 세션으로 보지 않는다');
  assert.deepEqual(worker.detectStoredSessions(path.join(dir, 'nope')), {}, '없는 디렉터리는 빈 값');
  fs.rmSync(dir, { recursive: true, force: true });
});
