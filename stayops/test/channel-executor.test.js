// StayOps — 채널 실행기 단위 테스트(브라우저를 띄우지 않는 부분만). Run: npm test
//
// 실제 사이트는 절대 열지 않는다. 여기서 보는 것:
//  ① 작업 → 타입별 규칙 변환(마감/열기·객실 수)
//  ② 채널별 실행 능력(capabilities)에 따른 차단 — 안 되는 일은 실행 전에 막는다
//  ③ 알 수 없는 채널·잘못된 날짜는 브라우저를 열지 않고 바로 오류
//  ④ 실행기 포트/프로필 경로 같은 잡일
const { test } = require('node:test');
const assert = require('node:assert/strict');
const executor = require('../lib/channels/executor');
const sites = require('../lib/channels/executor/sites');
const cdp = require('../lib/channels/executor/cdp');
const guards = require('../lib/channels/executor/guards');

test('마감 작업은 3타입 전부 open:false 로 펼쳐진다', () => {
  const rules = executor.rulesForJob({ action: 'close-today', date: '2026-12-12' }, sites.byId('yeogi'));
  assert.deepEqual(Object.keys(rules).sort(), ['dayuse', 'deluxe', 'mini']);
  for (const t of Object.keys(rules)) assert.deepEqual(rules[t], { open: false });
});

test('1실 열기는 열기 + 잔여 1(지정하면 그 수)', () => {
  const rules = executor.rulesForJob({ action: 'open-today', date: '2026-12-12' }, sites.byId('yeogi'));
  for (const t of Object.keys(rules)) assert.deepEqual(rules[t], { open: true, allotment: 1 });
  const two = executor.rulesForJob({ action: 'open-today', date: '2026-12-12', remaining: 2 }, sites.byId('yeogi'));
  assert.equal(two.deluxe.allotment, 2);
});

test('bulk-apply 는 작업에 실린 규칙을 그대로 쓴다', () => {
  const rules = { deluxe: { open: true, price: 65000, allotment: 2 } };
  assert.deepEqual(executor.rulesForJob({ action: 'bulk-apply', roomRules: rules }, sites.byId('nol')), rules);
});

test('실행 능력이 없는 채널은 그 항목이 차단된다', () => {
  assert.deepEqual(executor.blockedTypes(sites.byId('yeogi'), { deluxe: { open: false } }), []);
  assert.deepEqual(executor.blockedTypes(sites.byId('nol'), { mini: { open: true } }), []);
  // 2026-12-12: 꿀스테이·네이버·아고다도 열기/닫기·객실 수 실행을 켰다 — 막히지 않는다.
  assert.deepEqual(executor.blockedTypes(sites.byId('kkulstay'), { deluxe: { open: false } }), []);
  assert.deepEqual(executor.blockedTypes(sites.byId('naver'), { deluxe: { price: 90000 } }), []);
  assert.deepEqual(executor.blockedTypes(sites.byId('agoda'), { mini: { open: true } }), []);
  // 능력이 빠진 채널(모르는 사이트)은 그대로 막는다 — 게이트 자체는 살아 있다.
  const bare = { capabilities: {} };
  assert.equal(executor.blockedTypes(bare, { deluxe: { open: true } })[0].need, 'open');
  assert.equal(executor.blockedTypes(bare, { deluxe: { open: false } })[0].need, 'close');
  assert.equal(executor.blockedTypes(bare, { deluxe: { allotment: 2 } })[0].need, 'allotment');
  assert.equal(executor.blockedTypes(bare, { deluxe: { price: 90000 } })[0].need, 'price');
});

test('5개 채널 모두 읽기 능력과 파트너 URL 이 있다', () => {
  assert.equal(sites.LIST.length, 5);
  for (const site of sites.LIST) {
    assert.ok(site.partnerUrl, `${site.id} partnerUrl`);
    assert.ok(site.loginUrl, `${site.id} loginUrl`);
    assert.ok(site.capabilities && site.capabilities.read, `${site.id} 읽기`);
    assert.equal(typeof site.readMonth, 'function');
    assert.equal(typeof site.apply, 'function');
  }
});

test('알 수 없는 채널은 브라우저 없이 unknown_channel', async () => {
  const r = await executor.runJob({ id: 'J1', channel: 'bogus', action: 'sync', date: '2026-12-12' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'unknown_channel');
});

test('날짜가 없으면 브라우저 없이 bad_date', async () => {
  const r = await executor.runJob({ id: 'J2', channel: 'yeogi', action: 'sync' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'bad_date');
});

test('빈 포트를 잡을 수 있다(브라우저 실행 전 준비)', async () => {
  const port = await cdp.freePort();
  assert.equal(typeof port, 'number');
  assert.ok(port > 1024);
});

test('프로필 경로는 채널별로 분리된다(쿠키 섞임 방지)', () => {
  const a = executor.profileDir('/tmp/data', 'yeogi');
  const b = executor.profileDir('/tmp/data', 'nol');
  assert.notEqual(a, b);
  assert.ok(a.endsWith('/browser/yeogi'));
});

// ---- 2026-12-12 추가: 로그인 실패 진단(캡차·2단계·잠금) ----
test('로그인 화면 판별: 캡차·2단계 인증·계정 잠김·비밀번호 오류를 구분한다', () => {
  const cap = guards.classifyLoginPage({ text: '자동입력 방지 문자를 입력해 주세요', hasPassword: true }, '여기어때');
  assert.equal(cap.code, 'captcha_required');
  assert.match(cap.error, /여기어때/);
  assert.match(cap.hint, /직접 로그인/);

  const otp = guards.classifyLoginPage({ text: '휴대폰으로 보낸 인증번호를 입력해 주세요', hasOtpInput: true }, '놀');
  assert.equal(otp.code, 'otp_required');
  const otpText = guards.classifyLoginPage({ text: '2단계 인증이 필요합니다. OTP 번호 입력' }, '아고다');
  assert.equal(otpText.code, 'otp_required');

  const locked = guards.classifyLoginPage({ text: '비밀번호를 5회 이상 잘못 입력하여 계정이 잠겼습니다' }, '꿀스테이');
  assert.equal(locked.code, 'account_locked');

  const bad = guards.classifyLoginPage({ text: '로그인', hasPassword: true }, '네이버');
  assert.equal(bad.code, 'bad_credentials');

  const unknown = guards.classifyLoginPage({ text: '업체 화면', hasPassword: false }, '여기어때');
  assert.equal(unknown.code, 'login_failed');
  assert.match(unknown.error, /직접 로그인/);
  // 자동으로 풀지 않는다는 사실을 문구로 남긴다
  assert.match(cap.error, /캡차/);
});

test('explainLoginFailure: 페이지 글자를 읽어 코드를 정하고, 어댑터 코드가 있으면 그것을 우선한다', async () => {
  const captchaPage = { eval: async () => ({ text: '보안문자 입력', url: 'https://example/login', hasPassword: true }) };
  const r = await guards.explainLoginFailure(captchaPage, '놀');
  assert.equal(r.code, 'captcha_required');
  assert.equal(r.url, 'https://example/login');

  const manual = await guards.explainLoginFailure(captchaPage, '놀', { code: 'manual_login_required', reason: '직접 로그인해 주세요.' });
  assert.equal(manual.code, 'manual_login_required');
  assert.equal(manual.error, '직접 로그인해 주세요.');

  const brokenPage = { eval: async () => { throw new Error('page gone'); } };
  const fallback = await guards.explainLoginFailure(brokenPage, '아고다');
  assert.equal(fallback.code, 'login_failed');
});

test('수동 로그인 채널(아고다·네이버): 자동 로그인 대신 이유 있는 실패를 돌려준다', async () => {
  for (const id of ['agoda', 'naver']) {
    const r = await sites.byId(id).login();
    assert.equal(r.ok, false, `${id} 자동 로그인 미지원`);
    assert.match(String(r.reason), /인증|캡차|2단계/);
  }
});

test('5개 사이트가 같은 실행 인터페이스(login·isLoggedIn·readMonth·apply)와 능력표를 갖는다', () => {
  for (const site of sites.LIST) {
    for (const fn of ['isLoggedIn', 'login', 'readMonth', 'apply']) {
      assert.equal(typeof site[fn], 'function', `${site.id} ${fn}`);
    }
    const caps = site.capabilities;
    for (const key of ['read', 'open', 'close', 'price', 'allotment']) {
      assert.ok(key in caps, `${site.id} capabilities.${key}`);
    }
  }
});
