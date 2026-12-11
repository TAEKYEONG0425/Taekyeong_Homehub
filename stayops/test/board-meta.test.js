// 호실 카드 타입 배지·주간 달력 건수 표기 테스트 — Node 내장만 사용. Run: npm test
// 태경님 요청: 디럭스 방에 미니 예약 손님이 배정(업그레이드)된 카드를 한눈에 구분.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const B = require('../public/board-meta.js');

const DLX_ROOM = { id: 'R302', number: '302', typeId: 'DLX' };
const MINI_ROOM = { id: 'R309', number: '309', typeId: 'MINI' };
const stay = (typeId) => ({ id: 'B1', typeId, kind: 'stay', checkIn: '2026-12-11', checkOut: '2026-12-12' });
const dayuse = (timeRange) => ({ id: 'B2', typeId: null, kind: 'dayuse', checkIn: '2026-12-11', checkOut: '2026-12-11', timeRange });

test('디럭스 예약은 디럭스 배지', () => {
  const b = B.typeBadge(stay('DLX'), DLX_ROOM);
  assert.equal(b.kind, 'dlx');
  assert.equal(b.label, '디럭스');
});

test('미니 예약이 미니룸(309·509)에 있으면 일반 미니 배지', () => {
  const b = B.typeBadge(stay('MINI'), MINI_ROOM);
  assert.equal(b.kind, 'mini');
  assert.equal(b.label, '미니');
  assert.match(b.title, /미니룸 예약/);
  assert.doesNotMatch(b.title, /업그레이드/);
});

test('미니 예약이 디럭스 방에 배정되면 업그레이드 배지(mini-up)', () => {
  const b = B.typeBadge(stay('MINI'), DLX_ROOM);
  assert.equal(b.kind, 'mini-up');
  assert.equal(b.label, '미니');
  assert.match(b.title, /업그레이드/);
});

test('대실은 시간까지 배지에 표시', () => {
  assert.equal(B.typeBadge(dayuse({ startHour: 15, endHour: 20 }), DLX_ROOM).label, '대실 15–20');
  assert.equal(B.typeBadge(dayuse({ startHour: 9, endHour: 12 }), MINI_ROOM).label, '대실 9–12');
  // 서버 원본 문자열 시간대도 읽는다
  assert.equal(B.typeBadge(dayuse('15:00–20:00'), DLX_ROOM).label, '대실 15–20');
  // stayType '대실'만 있어도 대실로 본다
  const b = B.typeBadge({ id: 'X', stayType: '대실', checkIn: '2026-12-11' }, DLX_ROOM);
  assert.equal(b.kind, 'day');
});

test('타입을 모르는 예약·방은 배지를 붙이지 않는다', () => {
  assert.equal(B.typeBadge(stay(null), DLX_ROOM), null);
  assert.equal(B.typeBadge(null, DLX_ROOM), null);
  // 방 타입을 모르면 미니 예약은 업그레이드가 아니라 일반 미니로 둔다
  assert.equal(B.typeBadge(stay('MINI'), { id: 'R?', typeId: null }).kind, 'mini');
});

test('주간 달력 건수: 숙박·대실을 나눠 표기', () => {
  assert.equal(B.countText(B.dayCounts([])), '-');
  assert.equal(B.countText(B.dayCounts([stay('DLX'), stay('MINI'), stay('DLX')])), '3건');
  assert.equal(B.countText(B.dayCounts([dayuse({ startHour: 15, endHour: 20 }), dayuse(null)])), '대2');
  assert.equal(B.countText(B.dayCounts([stay('DLX'), stay('MINI'), dayuse({ startHour: 15, endHour: 20 })])), '숙2·대1');
  // kind가 없고 stayType만 있는 카드도 대실로 센다
  assert.equal(B.countText(B.dayCounts([{ stayType: '숙박' }, { stayType: '대실' }])), '숙1·대1');
});

test('dayCounts 합계는 목록 길이와 같다', () => {
  const list = [stay('DLX'), dayuse(null), stay('MINI')];
  const c = B.dayCounts(list);
  assert.equal(c.total, 3);
  assert.equal(c.stay + c.day, 3);
});
