// 호실 카드 위·아래 2단 + 방 이동 판정 테스트 — Node 내장만 사용. Run: npm test
// 태경님 요청(2026-12-12):
//  - 같은 방에 대실+숙박(또는 대실 여러 건)이 있어도 '방 이동' 경고를 띄우지 않는다
//    (숙박+숙박이 진짜 겹칠 때만 경고)
//  - 대실/연장이 함께 있으면 카드 안을 위·아래 2단으로: 윗단 대실(또는 연장), 아랫단 숙박 손님
//  - 지난 대실은 영업일 화면에서 윗단에서 사라지고, 연장은 시간이 지나도 유지
const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/room-card.js');

const ROOM = { id: 'R302', number: '302', typeId: 'DLX' };
const KST = (s) => new Date(Date.parse(s + '+09:00'));

const stay = (over) => Object.assign({
  id: 'B1', roomId: 'R302', typeId: 'DLX', kind: 'stay', status: 'confirmed',
  guestName: '김*수', checkIn: '2026-12-12', checkOut: '2026-12-13',
}, over || {});
const dayuse = (over) => Object.assign({
  id: 'D1', roomId: 'R302', kind: 'dayuse', status: 'confirmed',
  guestName: '홍길동', checkIn: '2026-12-12', checkOut: '2026-12-12',
  timeRange: { startHour: 15, endHour: 20 },
}, over || {});

// 오후 3시(대실 진행 중), 영업일 2026-12-12
const NOW_15 = KST('2026-12-12T15:00:00');

test('대실+숙박: 방 이동 경고 없음, 윗단 대실·아랫단 숙박 2단', () => {
  const card = R.buildCard({ room: ROOM, hits: [stay(), dayuse()], now: NOW_15 });
  assert.equal(card.move, false, '대실+숙박은 방 이동 경고가 아니어야 함');
  assert.equal(card.twoTier, true);
  assert.equal(card.main.id, 'B1', '아랫단은 숙박 손님');
  assert.equal(card.top.length, 1);
  assert.equal(card.top[0].kind, 'dayuse');
  assert.equal(card.top[0].text, '대실 15-20 홍길동');
});

test('대실 여러 건 + 숙박: 겹침과 무관하게 경고 없음, 윗단에 대실 전부', () => {
  const a = dayuse({ id: 'D1', guestName: '홍길동' });
  const b = dayuse({ id: 'D2', guestName: '이*영', timeRange: { startHour: 20, endHour: 23 } });
  const card = R.buildCard({ room: ROOM, hits: [stay(), a, b], now: NOW_15 });
  assert.equal(card.move, false);
  assert.equal(card.top.length, 2);
  assert.deepEqual(card.top.map(l => l.text), ['대실 15-20 홍길동', '대실 20-23 이*영']);
  assert.equal(card.main.id, 'B1');
});

test('숙박+숙박이 같은 방에서 진짜 겹치면 방 이동 경고', () => {
  const other = stay({ id: 'B2', guestName: '박*민', checkIn: '2026-12-12', checkOut: '2026-12-14' });
  assert.equal(R.moveConflict([stay(), other]), true);
  const card = R.buildCard({ room: ROOM, hits: [stay(), other], now: NOW_15 });
  assert.equal(card.move, true);
  assert.equal(card.twoTier, false, '숙박만 있으면 1단');
});

test('숙박이 날짜로 안 겹치면(체크아웃=다음 체크인) 경고 없음', () => {
  const next = stay({ id: 'B2', checkIn: '2026-12-13', checkOut: '2026-12-14' });
  assert.equal(R.moveConflict([stay(), next]), false);
});

test('대실은 종료 시각이 지나도 윗단에 그대로 유지된다 (정정: 자동 숨김 없음)', () => {
  const now = KST('2026-12-12T20:10:00'); // 15-20 대실 종료 후
  const card = R.buildCard({ room: ROOM, hits: [stay(), dayuse()], now });
  assert.equal(card.top.length, 1, '끝난 시각이어도 대실 줄은 남아야 함');
  assert.equal(card.top[0].kind, 'dayuse');
  assert.equal(card.top[0].text, '대실 15-20 홍길동');
  assert.equal(card.twoTier, true);
  assert.equal(card.main.id, 'B1');
  // 시간으로 지우는 개념 자체가 없다
  assert.equal(card.hiddenDayuse, undefined);
});

test('대실이 취소·삭제되어 예약이 빠지면 1단으로 돌아간다', () => {
  const card = R.buildCard({ room: ROOM, hits: [stay()] });
  assert.equal(card.top.length, 0);
  assert.equal(card.twoTier, false);
  assert.equal(card.main.id, 'B1');
  assert.equal(card.showMain, true);
  // 취소된 예약이 섞여 와도 카드에 올리지 않는다(캘린더에서 취소·삭제된 일정)
  const cancelled = R.buildCard({ room: ROOM, hits: [stay(), dayuse({ status: 'cancelled' })] });
  assert.equal(cancelled.top.length, 0, '취소된 대실은 윗단에 없어야 함');
  assert.equal(cancelled.twoTier, false);
});

test('연장은 시간이 지나도 윗단에 유지된다 (머스타드 강조 문구)', () => {
  const withExt = stay({ extension: { minutes: 90, payment: 'needed' } });
  const now = KST('2026-12-12T13:30:00'); // 12:30 연장 종료 시각이 지난 뒤
  const card = R.buildCard({ room: ROOM, hits: [withExt], now });
  assert.equal(card.top.length, 1);
  assert.equal(card.top[0].kind, 'extension');
  assert.equal(card.top[0].text, '연장 1시간 30분 (12:30) · 결제필요');
  assert.equal(card.top[0].paid, false);
  assert.equal(card.main.id, 'B1');
  assert.equal(card.twoTier, true);
});

test('연장 결제완료는 paid로 표시된다', () => {
  const withExt = stay({ extension: { minutes: 180, payment: 'paid' } });
  const card = R.buildCard({ room: ROOM, hits: [withExt], now: NOW_15 });
  assert.equal(card.top[0].text, '연장 3시간 (14:00) · 결제완료');
  assert.equal(card.top[0].paid, true);
});

test('숙박 없이 대실만 있으면 1단 카드 (대실이 카드의 주인공)', () => {
  const card = R.buildCard({ room: ROOM, hits: [dayuse()], now: NOW_15 });
  assert.equal(card.twoTier, false);
  assert.equal(card.main.id, 'D1');
  assert.equal(card.mainIsDayuse, true);
  assert.equal(card.showMain, true);
  assert.equal(card.move, false);
});

test('숙박 없이 대실만 여러 건이면 윗단에 전부 늘어놓는다', () => {
  const a = dayuse({ id: 'D1' });
  const b = dayuse({ id: 'D2', guestName: '이*영', timeRange: { startHour: 21, endHour: 23 } });
  const card = R.buildCard({ room: ROOM, hits: [a, b], now: NOW_15 });
  assert.equal(card.twoTier, true);
  assert.equal(card.top.length, 2);
  assert.equal(card.showMain, false, '윗단에 다 있으니 아랫단을 겹쳐 그리지 않는다');
});

test('대실은 방 이동 판정에서 아예 제외된다', () => {
  assert.equal(R.moveConflict([dayuse(), dayuse({ id: 'D2' })]), false);
  assert.equal(R.moveConflict([dayuse(), stay()]), false);
  assert.equal(R.moveConflict([stay(), stay({ id: 'B2' })]), true);
});
