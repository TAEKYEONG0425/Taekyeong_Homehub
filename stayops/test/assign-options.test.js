// [오늘 일정] 미배정 카드 → 바로 호실 배정: 후보 계산(assign-options.js) 테스트. Run: npm test
//
// 태경님 요청(2026-12-13, 금콩 경유):
//   "'오늘 일정'에 미배정 예약이 있으면 그 카드를 눌러 그 자리에서 빈 방을 골라 배정하게."
//
// 확인하는 것
//  1) 그 예약 기간(대실은 그 날)이 비어 있는 방이 '빈 방'으로 먼저 온다
//  2) 이미 손님이 있는 방은 '사용 중'(겹쳐 배정)으로 구분되고, 숙박 손님이 있는 방은
//     대실 예약에도 겹침으로 잡힌다(같은 기준: 서버 overlapsBooking)
//  3) 연박인데 방에 1박 손님만 걸려 있으면 '1박 손님 이동 후 배정'
//  4) 조기 퇴실([퇴실])한 손님은 방을 비워 준다 / 취소 예약도 잡지 않는다
//  5) 디럭스 예약은 미니룸 후보에서 빠진다(미니는 디럭스 방에 들어간다)
const { test } = require('node:test');
const assert = require('node:assert/strict');

const A = require('../public/assign-options.js');

const ROOMS = [
  { id: 'R301', number: '301', typeId: 'DLX' },
  { id: 'R302', number: '302', typeId: 'DLX' },
  { id: 'R501', number: '501', typeId: 'MINI' },
  { id: 'R502', number: '502', typeId: 'MINI' },
];
const rooms = (list) => list.map(r => ROOMS.find(x => x.id === r));
const stay = (o) => ({ status: 'confirmed', kind: 'stay', ...o });
const dayuse = (o) => ({ status: 'confirmed', kind: 'dayuse', ...o });

test('빈 방이 먼저, 사용 중인 방은 뒤 — 호실 번호 순으로 정렬된다', () => {
  const booking = { id: 'U1', typeId: 'DLX', kind: 'stay', checkIn: '2027-06-10', checkOut: '2027-06-12' };
  const bookings = [
    stay({ id: 'B1', roomId: 'R301', guestName: '황선민', checkIn: '2027-06-10', checkOut: '2027-06-12' }),
  ];
  const out = A.roomChoices({ booking, rooms: ROOMS, bookings });
  // 디럭스 예약 → 미니룸(501·502)은 후보에서 빠진다
  assert.deepEqual(out.rooms.map(r => r.id), ['R302', 'R301']);
  assert.deepEqual(out.counts, { free: 1, chain: 0, busy: 1 });
  assert.equal(out.rooms[0].state, 'free');
  assert.equal(out.rooms[0].number, '302');
  assert.equal(out.rooms[1].state, 'busy');
  assert.deepEqual(out.rooms[1].occupants.map(o => o.guestName), ['황선민']);
  // 묶음 순서: 빈 방 → (1박 이동) → 사용 중
  assert.deepEqual(out.groups.map(g => g.key), ['free', 'busy']);
  assert.deepEqual(out.groups[0].rooms.map(r => r.id), ['R302']);
});

test('숙박 손님이 있는 방은 대실 예약에도 [사용 중]이다 (서버와 같은 겹침 기준)', () => {
  // 대실 예약은 상품 타입이 없다(제목 '대실-이름(...)') — 방 크기를 가리지 않는다.
  const booking = { id: 'U2', typeId: null, kind: 'dayuse', checkIn: '2027-06-10', checkOut: '2027-06-10', timeRange: '15:00–20:00' };
  const bookings = [
    stay({ id: 'B1', roomId: 'R301', guestName: '김손님', checkIn: '2027-06-09', checkOut: '2027-06-11' }),
    dayuse({ id: 'B2', roomId: 'R302', guestName: '이손님', checkIn: '2027-06-10', checkOut: '2027-06-10' }),
  ];
  const out = A.roomChoices({ booking, rooms: ROOMS, bookings });
  assert.equal(A.stateOf(booking, rooms(['R301'])[0], bookings), 'busy');
  assert.equal(A.stateOf(booking, rooms(['R302'])[0], bookings), 'busy');
  assert.equal(out.counts.free, 2);
  assert.equal(out.counts.busy, 2);
  // 대실은 방 크기를 가리지 않는다 — 미니룸도 후보에 남는다(빈 방이므로 맨 앞)
  assert.deepEqual(out.rooms.map(r => r.id), ['R501', 'R502', 'R301', 'R302']);
});

test('다른 날 대실은 그 날 숙박 예약을 막지 않는다', () => {
  const booking = { id: 'U3', typeId: 'DLX', kind: 'stay', checkIn: '2027-06-10', checkOut: '2027-06-12' };
  const bookings = [
    dayuse({ id: 'B1', roomId: 'R301', guestName: '이손님', checkIn: '2027-06-09', checkOut: '2027-06-09' }),
  ];
  const out = A.roomChoices({ booking, rooms: ROOMS, bookings });
  assert.equal(A.stateOf(booking, rooms(['R301'])[0], bookings), 'free');
  assert.equal(out.counts.free, 2);
  assert.equal(out.counts.busy, 0);
});

test('연박인데 방에 1박 손님만 있으면 [1박 손님 이동 후 배정]', () => {
  const booking = { id: 'U4', typeId: 'DLX', kind: 'stay', checkIn: '2027-06-10', checkOut: '2027-06-13' };
  const bookings = [
    stay({ id: 'B1', roomId: 'R301', guestName: '1박손님', checkIn: '2027-06-11', checkOut: '2027-06-12' }),
  ];
  const out = A.roomChoices({ booking, rooms: ROOMS, bookings });
  assert.equal(A.stateOf(booking, rooms(['R301'])[0], bookings), 'chain');
  assert.deepEqual(out.groups.map(g => g.key), ['free', 'chain']);
  assert.deepEqual(out.rooms.map(r => r.id), ['R302', 'R301']);
  // 1박 예약이면 같은 방이라도 '이동'이 아니라 '사용 중'(겹쳐 배정)이다
  const oneNight = { ...booking, checkIn: '2027-06-11', checkOut: '2027-06-12' };
  assert.equal(A.stateOf(oneNight, rooms(['R301'])[0], bookings), 'busy');
});

test('연박이어도 2박 손님이 걸려 있으면 [사용 중] (서버가 옮길 수 없다)', () => {
  const booking = { id: 'U5', typeId: 'DLX', kind: 'stay', checkIn: '2027-06-10', checkOut: '2027-06-13' };
  const bookings = [
    stay({ id: 'B1', roomId: 'R301', guestName: '2박손님', checkIn: '2027-06-10', checkOut: '2027-06-12' }),
  ];
  assert.equal(A.stateOf(booking, rooms(['R301'])[0], bookings), 'busy');
});

test('조기 퇴실([퇴실])·취소 예약은 방을 비워 준다', () => {
  const booking = { id: 'U6', typeId: 'DLX', kind: 'stay', checkIn: '2027-06-10', checkOut: '2027-06-11' };
  const bookings = [
    stay({ id: 'B1', roomId: 'R301', guestName: '나간손님', checkIn: '2027-06-10', checkOut: '2027-06-11', checkedOut: true }),
    stay({ id: 'B2', roomId: 'R302', guestName: '취소손님', checkIn: '2027-06-10', checkOut: '2027-06-11', status: 'cancelled' }),
  ];
  const out = A.roomChoices({ booking, rooms: ROOMS, bookings });
  assert.equal(out.counts.free, 2);
  assert.equal(out.counts.busy, 0);
});

test('미니 예약은 디럭스 방도 후보 — 디럭스 예약만 미니룸이 빠진다', () => {
  const mini = { id: 'U7', typeId: 'MINI', kind: 'stay', checkIn: '2027-06-10', checkOut: '2027-06-11' };
  const dlx = { id: 'U8', typeId: 'DLX', kind: 'stay', checkIn: '2027-06-10', checkOut: '2027-06-11' };
  assert.deepEqual(A.roomChoices({ booking: mini, rooms: ROOMS, bookings: [] }).rooms.map(r => r.id),
    ['R301', 'R302', 'R501', 'R502']);
  assert.deepEqual(A.roomChoices({ booking: dlx, rooms: ROOMS, bookings: [] }).rooms.map(r => r.id),
    ['R301', 'R302']);
});

test('날짜가 없는 미배정은 판단할 수 없으니 모든 방을 빈 방으로 둔다', () => {
  const booking = { id: 'U9', typeId: 'DLX', kind: 'stay', checkIn: '', checkOut: '' };
  const bookings = [stay({ id: 'B1', roomId: 'R301', checkIn: '2027-06-10', checkOut: '2027-06-11' })];
  const out = A.roomChoices({ booking, rooms: ROOMS, bookings });
  assert.equal(out.counts.free, 2);
  assert.equal(out.counts.busy, 0);
});

test('자기 자신은 겹침으로 세지 않는다 (방 이동 시)', () => {
  const moved = stay({ id: 'B1', typeId: 'DLX', roomId: 'R301', checkIn: '2027-06-10', checkOut: '2027-06-12' });
  const out = A.roomChoices({ booking: moved, rooms: ROOMS, bookings: [moved] });
  assert.equal(A.stateOf(moved, rooms(['R301'])[0], [moved]), 'free');
  assert.equal(out.counts.free, 2);
});

// ---- 드롭다운 HTML (화면과 같은 문자열을 테스트가 직접 본다) -------------------
test('드롭다운: 빈 방 → 1박 이동 → 사용 중 순서의 optgroup + 이름 표시', () => {
  const booking = { id: 'U10', typeId: 'DLX', kind: 'stay', checkIn: '2027-06-10', checkOut: '2027-06-13' };
  const bookings = [
    stay({ id: 'B1', roomId: 'R301', guestName: '1박손님', checkIn: '2027-06-11', checkOut: '2027-06-12' }),
    stay({ id: 'B2', roomId: 'R302', guestName: '황선민', checkIn: '2027-06-10', checkOut: '2027-06-13' }),
    stay({ id: 'B3', roomId: 'R501', guestName: '미니손님', checkIn: '2027-06-10', checkOut: '2027-06-13' }),
  ];
  const info = A.roomChoices({ booking, rooms: ROOMS, bookings });
  // 디럭스 예약이라 미니룸(501)은 후보에서 빠지고, 301=1박 이동 · 302=사용 중
  const html = A.selectOptionsHtml(info, { typeLabel: id => ({ DLX: '디럭스', MINI: '미니룸' })[id] || '' });
  const free = html.indexOf('<optgroup label="빈 방 · 0">');
  const chain = html.indexOf('<optgroup label="1박 손님 이동 후 배정 · 1">');
  const busy = html.indexOf('<optgroup label="사용 중 · 겹쳐 배정 · 1">');
  assert.ok(chain >= 0 && busy > chain, '1박 이동 → 사용 중 순서가 아님');
  assert.equal(free, -1, '빈 방이 없으면 빈 방 묶음은 그리지 않는다');
  assert.match(html, /<option value="R301" data-state="chain">301호 · 디럭스 · 1박 손님 이동<\/option>/);
  assert.match(html, /<option value="R302" data-state="busy">302호 · 디럭스 · 사용 중\(황선민\)<\/option>/);
  assert.doesNotMatch(html, /R501/, '디럭스 예약에 미니룸이 섞임');
});

test('드롭다운 HTML은 값·이름을 escape하고, 빈 방을 맨 앞에 둔다', () => {
  const booking = { id: 'U11', typeId: null, kind: 'dayuse', checkIn: '2027-06-10', checkOut: '2027-06-10' };
  const bookings = [
    stay({ id: 'B1', roomId: 'R301', guestName: '<b>이상한</b>이름', checkIn: '2027-06-09', checkOut: '2027-06-11' }),
  ];
  const info = A.roomChoices({ booking, rooms: ROOMS, bookings });
  const html = A.selectOptionsHtml(info, {});
  assert.ok(html.indexOf('<optgroup label="빈 방 · 3">') === 0, '빈 방 묶음이 먼저가 아님');
  assert.match(html, /&lt;b&gt;이상한&lt;\/b&gt;이름/);
  assert.doesNotMatch(html, /<b>이상한<\/b>/);
  // 타입 이름을 안 주면 호실 번호만
  assert.match(html, />501호<\/option>/);
});
