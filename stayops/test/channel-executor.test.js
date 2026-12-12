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
  const kkul = executor.blockedTypes(sites.byId('kkulstay'), { deluxe: { open: false } });
  assert.equal(kkul.length, 1);
  assert.equal(kkul[0].need, 'close');
  const naver = executor.blockedTypes(sites.byId('naver'), { deluxe: { price: 90000 } });
  assert.equal(naver[0].need, 'price');
  const agoda = executor.blockedTypes(sites.byId('agoda'), { mini: { open: true } });
  assert.equal(agoda[0].need, 'open');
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
