// StayOps — 5개 예약처 어댑터 공통 인터페이스·입력 검증 테스트. Run: npm test
//
// 실제 파트너센터는 열지 않는다. 어댑터가 만드는 '실행 계획(plan)'과
// queue가 작업을 만들기 전에 부르는 공통 검증(lib/channels/validate.js)만 본다.
// 5곳이 같은 액션 이름·같은 오류 코드·같은 입력 규칙을 쓰는지 확인한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const channels = require('../lib/channels');
const validate = require('../lib/channels/validate');
const bulkPlan = require('../lib/channels/bulk-plan');

const ALL = channels.LIST;

test('5개 어댑터가 같은 인터페이스를 갖는다(id·name·kind·URL·plan·validate)', () => {
  assert.equal(ALL.length, 5);
  assert.deepEqual(ALL.map((c) => c.id), ['agoda', 'yeogi', 'nol', 'kkulstay', 'naver']);
  for (const a of ALL) {
    assert.ok(a.name, `${a.id} name`);
    assert.ok(a.kind, `${a.id} kind`);
    assert.match(a.partnerUrl, /^https:\/\//, `${a.id} partnerUrl`);
    assert.match(a.loginUrl, /^https:\/\//, `${a.id} loginUrl`);
    assert.ok(a.sessionHint, `${a.id} sessionHint`);
    assert.equal(typeof a.plan, 'function', `${a.id} plan`);
    assert.equal(typeof a.validate, 'function', `${a.id} validate`);
    for (const action of validate.ACTIONS) {
      if (action === 'bulk-apply') continue;
      const plan = a.plan(action, { date: '2026-12-12' });
      assert.ok(plan && Array.isArray(plan.steps) && plan.steps.length > 0, `${a.id} ${action} plan`);
      assert.equal(plan.steps[0].do, 'goto');
      assert.ok(plan.url);
    }
    assert.equal(a.plan('delete-everything', { date: '2026-12-12' }), null, `${a.id} 알 수 없는 액션은 계획 없음`);
  }
});

test('공통 검증: 모든 채널이 같은 코드·문구로 잘못된 입력을 거부한다', () => {
  for (const a of ALL) {
    const unknown = a.validate('nope', { date: '2026-12-12' });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.code, 'unknown_action');
    assert.match(unknown.error, /알 수 없는 채널 작업/);

    const badDate = a.validate('close-today', { date: '2026-02-30' });
    assert.equal(badDate.ok, false);
    assert.equal(badDate.code, 'bad_date');

    const noDate = a.validate('sync', {});
    assert.equal(noDate.ok, false);
    assert.equal(noDate.code, 'bad_date');

    const good = a.validate('close-today', { date: '2026-12-12' });
    assert.equal(good.ok, true, `${a.id} 정상 날짜`);
  }
});

test('공통 검증: bulk-apply 규칙(타입·금액·객실 수·한 달)을 같은 기준으로 본다', () => {
  const dates = ['2026-12-12', '2026-12-13'];
  const rules = { deluxe: { open: false, price: 85000, allotment: 2 } };
  for (const a of ALL) {
    assert.equal(a.validate('bulk-apply', { dates, rules }).ok, true, `${a.id} 정상 규칙`);
    assert.equal(a.validate('bulk-apply', { dates, rules: {} }).code, 'no_rules');
    assert.equal(a.validate('bulk-apply', { dates, rules: { suite: { open: false } } }).code, 'bad_type');
    assert.equal(a.validate('bulk-apply', { dates, rules: { deluxe: {} } }).code, 'bad_rules');
    assert.equal(a.validate('bulk-apply', { dates, rules: { deluxe: { price: -1 } } }).code, 'bad_rules');
    assert.equal(a.validate('bulk-apply', { dates, rules: { deluxe: { allotment: 100 } } }).code, 'bad_rules');
    assert.equal(a.validate('bulk-apply', { dates, rules: { deluxe: { open: 'yes' } } }).code, 'bad_rules');
    assert.equal(a.validate('bulk-apply', { dates: [], rules }).code, 'no_dates');
    assert.equal(a.validate('bulk-apply', { dates: ['2026-12-12', '2027-01-02'], rules }).code, 'cross_month');
    assert.equal(a.validate('bulk-apply', { dates: ['2026-12-32'], rules }).code, 'bad_date');
  }
});

test('bulk-apply 계획: 날짜×타입 단계와 규칙이 실행기에 그대로 실린다', () => {
  for (const a of ALL) {
    const dates = ['2026-12-12', '2026-12-13'];
    const rules = { deluxe: { open: true, price: 79000, allotment: 2 }, mini: { open: false } };
    const plan = a.plan('bulk-apply', { dates, rules });
    assert.ok(plan, `${a.id} bulk plan`);
    assert.deepEqual(plan.dates, dates);
    assert.deepEqual(plan.rules, rules);
    const bulk = plan.steps.filter((s) => s.do === 'bulk');
    assert.equal(bulk.length, 2, `${a.id} 타입 2개 = bulk 단계 2개`);
    assert.deepEqual(bulk[0].dates, dates);
    assert.equal(bulk[0].open, true);
    assert.equal(bulk[0].price, 79000);
    assert.equal(bulk[1].open, false);
    // 날짜·규칙이 없으면 계획을 만들지 않는다(작업도 만들지 않음).
    assert.equal(a.plan('bulk-apply', { dates: [], rules }), null);
    assert.equal(a.plan('bulk-apply', { dates, rules: {} }), null);
    assert.equal(bulkPlan.plan(a, { dates, rules }).confirmation.includes('2일'), true);
  }
});

test('open-today 잔여 수 검증: 0~99 정수만 통과', () => {
  const a = ALL[0];
  assert.equal(a.validate('open-today', { date: '2026-12-12', remaining: 1 }).ok, true);
  assert.equal(a.validate('open-today', { date: '2026-12-12', remaining: 0 }).ok, true);
  assert.equal(a.validate('open-today', { date: '2026-12-12', remaining: 100 }).code, 'bad_remaining');
  assert.equal(a.validate('open-today', { date: '2026-12-12', remaining: 1.5 }).code, 'bad_remaining');
  assert.equal(a.validate('open-today', { date: '2026-12-12', remaining: -1 }).code, 'bad_remaining');
});
