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

// ---- 개별 칸 (태경님 2026-12-12) ----------------------------------------------
// 윗단(대실)·아랫단(숙박)을 한 카드에 넣지 않고, 예약 한 건 = 칸 한 장으로 나눈다.
// 각 칸은 자기 bookingId로 따로 끌려 대실만·숙박만 다른 방으로 옮길 수 있다.
test('대실+숙박은 칸 두 장 — 위 대실, 아래 숙박, 각자 자기 id', () => {
  const card = R.buildCard({ room: ROOM, hits: [stay(), dayuse()] });
  assert.equal(card.cellCount, 2);
  assert.deepEqual(card.cells.map(c => c.kind), ['dayuse', 'stay']);
  assert.deepEqual(card.cells.map(c => c.bookingId), ['D1', 'B1']);
  assert.equal(card.cells[0].isDayuse, true);
  assert.equal(card.cells[1].isDayuse, false);
  // 칸은 자기 예약만 들고 있다 — 숙박 배지가 대실 칸에 섞이지 않는다
  assert.equal(card.cells[0].booking.id, 'D1');
  assert.equal(card.cells[1].booking.id, 'B1');
});

test('연장은 숙박 칸에만 붙는다 (대실 칸에는 붙지 않는다)', () => {
  const withExt = stay({ extension: { minutes: 90, payment: 'needed' } });
  const card = R.buildCard({ room: ROOM, hits: [withExt, dayuse()] });
  assert.equal(card.cells[0].extension, null);
  assert.equal(card.cells[0].extText, '');
  assert.equal(card.cells[1].extension.minutes, 90);
  assert.equal(card.cells[1].extText, '연장 1시간 30분 (12:30) · 결제필요');
});

test('대실만 여러 건이면 칸도 여러 장 — 숙박 없이도 각각 따로 옮길 수 있다', () => {
  const a = dayuse({ id: 'D1' });
  const b = dayuse({ id: 'D2', guestName: '이*영', timeRange: { startHour: 20, endHour: 23 } });
  const card = R.buildCard({ room: ROOM, hits: [a, b] });
  assert.equal(card.cellCount, 2);
  assert.deepEqual(card.cells.map(c => c.bookingId), ['D1', 'D2']);
  // 한 건짜리 방은 칸도 한 장
  assert.equal(R.buildCard({ room: ROOM, hits: [a] }).cellCount, 1);
  assert.equal(R.buildCard({ room: ROOM, hits: [stay()] }).cellCount, 1);
  assert.equal(R.buildCard({ room: ROOM, hits: [] }).cellCount, 0);
});

test('취소된 예약은 칸도 만들지 않는다', () => {
  const card = R.buildCard({ room: ROOM, hits: [stay(), dayuse({ status: 'cancelled' })] });
  assert.deepEqual(card.cells.map(c => c.bookingId), ['B1']);
  assert.equal(card.cellCount, 1);
});

// ---- 조기 퇴실([퇴실]) 카드 (태경님 2026-12-12) ----------------------------------
//   퇴실한 카드는 흐리게 아래칸 — 같은 방에 새 숙박이 들어오면 새 숙박이 위칸에 선다.
//   퇴실한 날보다 앞선 날짜를 보면 그때는 아직 묵던 중이라 흐리게 그리지 않는다.
const outStay = (over) => stay(Object.assign({
  id: 'B9', guestName: '나간손님', checkIn: '2026-12-10', checkOut: '2026-12-13',
  checkedOut: true, checkedOutAt: '2026-12-12T05:10:00.000Z', checkedOutDate: '2026-12-12',
}, over || {}));

const newStay = stay({ id: 'B10', guestName: '새손님', checkIn: '2026-12-12', checkOut: '2026-12-14' });

test('퇴실 카드 + 새 숙박: 새 숙박이 위칸, 흐린 퇴실 카드는 아래칸', () => {
  const card = R.buildCard({ room: ROOM, hits: [outStay(), newStay], date: '2026-12-12' });
  assert.equal(card.cellCount, 2);
  assert.deepEqual(card.cells.map(c => c.bookingId), ['B10', 'B9'], '위칸=새 숙박, 아래칸=퇴실 카드');
  assert.deepEqual(card.cells.map(c => c.checkedOut), [false, true]);
  assert.equal(card.checkedOutCount, 1);
  assert.equal(card.move, false, '퇴실 카드는 숙박 겹침 경고에서 빠진다');
  // 주인공(아랫단 기준)은 아직 묵는 중인 새 숙박
  assert.equal(card.main.id, 'B10');
});

test('퇴실 카드만 있는 방: 칸 한 장이 흐린 퇴실 카드', () => {
  const card = R.buildCard({ room: ROOM, hits: [outStay()], date: '2026-12-12' });
  assert.equal(card.cellCount, 1);
  assert.equal(card.cells[0].checkedOut, true);
  assert.equal(card.move, false);
});

test('퇴실한 날보다 앞선 날짜에는 흐리게 그리지 않는다 (그때는 묵던 중)', () => {
  const past = R.buildCard({ room: ROOM, hits: [outStay()], date: '2026-12-10' });
  assert.equal(past.cells[0].checkedOut, false);
  assert.equal(R.checkedOutOn(outStay(), '2026-12-10'), false);
  assert.equal(R.checkedOutOn(outStay(), '2026-12-12'), true);
  assert.equal(R.checkedOutOn(outStay(), '2026-12-13'), true);
  assert.equal(R.checkedOutOn(newStay, '2026-12-12'), false, '퇴실 안 한 예약은 늘 false');
});

test('퇴실 카드는 방 이동 경고 판정에서 빠진다', () => {
  assert.equal(R.moveConflict([outStay(), newStay, stay({ id: 'B11' })]), true, '남은 숙박끼리 겹치면 그대로 경고');
  assert.equal(R.moveConflict([outStay(), newStay]), false);
});

// ---- 칸 배경 색 (태경님 2026-12-12 최종 색상 규칙) ------------------------------
//   연장(노랑) 최우선 > 대실(연한 파랑) > 연박 2박 이상(연한 연두) > 일반 1박(기본)
test('칸 색상: 연장이 가장 먼저, 그다음 대실, 그다음 연박(2박 이상), 나머지는 1박', () => {
  // 연장이 걸린 숙박 — 연박이어도 연장(노랑)이 최우선
  assert.equal(R.cellTone(stay({ extension: { minutes: 90, payment: 'needed' }, checkIn: '2026-12-12', checkOut: '2026-12-15' })), 'ext');
  // 대실
  assert.equal(R.cellTone(dayuse()), 'dayuse');
  // 2박·3박 연박 — 연한 연두
  assert.equal(R.cellTone(stay({ checkIn: '2026-12-12', checkOut: '2026-12-14' })), 'long');
  assert.equal(R.cellTone(stay({ checkIn: '2026-12-12', checkOut: '2026-12-15' })), 'long');
  // 1박은 기본
  assert.equal(R.cellTone(stay({ checkIn: '2026-12-12', checkOut: '2026-12-13' })), 'single');
  // 연장이 취소된 예약은 연박 규칙으로 돌아간다
  assert.equal(R.cellTone(stay({ extension: null, checkIn: '2026-12-12', checkOut: '2026-12-15' })), 'long');
  assert.equal(R.cellTone(null), 'single');
});
