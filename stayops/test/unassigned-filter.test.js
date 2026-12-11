// 미배정 날짜 필터 테스트 — Node 내장만 사용. Run: npm test
// 태경님 지적: 기준일을 12/11 → 12/12 → 12/19로 바꿔도 미배정 카드가
// 날짜와 무관하게 그대로 5~7건 보였다. 선택일에 걸리는 예약만 보여야 한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const U = require('../public/unassigned-filter.js');

const LIST = [
  { id: 'U1', stayType: '숙박', checkIn: '2026-12-11', checkOut: '2026-12-12' },
  { id: 'U2', stayType: '숙박', checkIn: '2026-12-11', checkOut: '2026-12-13' }, // 2박
  { id: 'U3', stayType: '숙박', checkIn: '2026-12-12', checkOut: '2026-12-13' },
  { id: 'U4', stayType: '대실', checkIn: '2026-12-12', checkOut: '2026-12-12' },
  { id: 'U5', stayType: '숙박', checkIn: '2026-12-19', checkOut: '2026-12-20' },
  { id: 'U6', stayType: '숙박', checkIn: null, checkOut: null }, // 날짜 미정
];

const ids = (date) => U.onDate(LIST, date).map(u => u.id);

test('숙박은 입실일 ~ 퇴실 전날까지 걸린다', () => {
  assert.equal(U.occursOn(LIST[0], '2026-12-11'), true);
  assert.equal(U.occursOn(LIST[0], '2026-12-12'), false); // 퇴실일에는 안 걸린다
  assert.equal(U.occursOn(LIST[1], '2026-12-12'), true); // 2박째
  assert.equal(U.occursOn(LIST[1], '2026-12-13'), false);
});

test('대실은 입실한 그날에만 걸린다', () => {
  assert.equal(U.occursOn(LIST[3], '2026-12-12'), true);
  assert.equal(U.occursOn(LIST[3], '2026-12-11'), false);
  assert.equal(U.occursOn(LIST[3], '2026-12-13'), false);
});

test('대실 판정은 kind=dayuse(서버 원본)도 같다', () => {
  assert.equal(U.occursOn({ id: 'X', kind: 'dayuse', checkIn: '2026-12-12', checkOut: '2026-12-13' }, '2026-12-12'), true);
  assert.equal(U.occursOn({ id: 'X', kind: 'dayuse', checkIn: '2026-12-12', checkOut: '2026-12-13' }, '2026-12-13'), false);
});

test('날짜별 미배정 목록이 실제로 달라진다 (12/11 ↔ 12/12 ↔ 12/19)', () => {
  assert.deepEqual(ids('2026-12-11'), ['U1', 'U2', 'U6']);
  assert.deepEqual(ids('2026-12-12'), ['U2', 'U3', 'U4', 'U6']);
  assert.deepEqual(ids('2026-12-13'), ['U6']);
  assert.deepEqual(ids('2026-12-19'), ['U5', 'U6']);
  // 12/13은 2박(U2)이 퇴실한 날이라 안 걸린다
  assert.ok(!ids('2026-12-13').includes('U2'));
});

test('날짜 미정 미배정은 어느 날짜에서도 보인다', () => {
  for (const d of ['2026-12-11', '2026-12-12', '2026-12-19', '2027-01-01']) {
    assert.ok(ids(d).includes('U6'), d);
  }
});

test('다른 날 건수 힌트 = 전체 - 선택일', () => {
  assert.equal(U.onOtherDates(LIST, '2026-12-11'), 3); // U3, U4, U5
  assert.equal(U.onOtherDates(LIST, '2026-12-19'), 4);
  assert.equal(U.onOtherDates([], '2026-12-19'), 0);
});

test('퇴실일이 없거나 깨진 값이면 하루짜리로 본다', () => {
  const u = { id: 'Y', stayType: '숙박', checkIn: '2026-12-15', checkOut: '' };
  assert.equal(U.occursOn(u, '2026-12-15'), true);
  assert.equal(U.occursOn(u, '2026-12-16'), false);
});
