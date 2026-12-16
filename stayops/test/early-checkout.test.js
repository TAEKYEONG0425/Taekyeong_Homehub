// 조기 [퇴실] 버튼 — 퇴실 상태 저장·토글·실행취소·퇴실 방 새 배정 테스트. Run: npm test
//
// 태경님 요청(2026-12-12):
//  - 호실 카드판 하단 액션 바(연장 취소·입실 취소 옆)에 [퇴실] 버튼
//  - [퇴실]을 누른 뒤 객실(또는 2단 카드의 그 예약 칸)을 누르면 그 예약이
//    checkedOut:true / checkedOutAt 로 저장되고 SSE(rev)로 즉시 동기화
//  - 퇴실한 카드는 흐리게(화면) 남고, 다시 누르면 퇴실 취소(checkedOut:false)
//    또는 실행취소(↶)로 되돌린다
//  - 퇴실한 방에는 새 숙박(또는 대실)을 바로 배정할 수 있고, 같은 방에 함께 있을 때는
//    새 숙박이 위칸·흐린 퇴실 카드가 아래칸(칸 순서는 room-card.js가 정한다)
//
// 실제 구글 캘린더는 건드리지 않는다(웹훅 없이 돌린다 — 퇴실은 캘린더를 쓰지 않는다).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3495;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-early-checkout-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
const RoomCard = require('../public/room-card.js');
let proc;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 아직 */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}
before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE },
    stdio: 'pipe',
  });
  await waitUp();
});
after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const bookingById = async (id) => (await api('/api/bookings')).body.find(b => b.id === id);

async function createBooking(o) {
  const { status, body } = await api('/api/bookings', json(o));
  assert.equal(status, 201, JSON.stringify(body));
  return body;
}
async function gridRoom(roomId, date) {
  const grid = (await api('/api/rooms/grid?date=' + date)).body;
  return grid.floors.flatMap(f => f.rooms).find(r => r.id === roomId) || null;
}

test('퇴실: checkedOut·checkedOutAt·checkedOutDate를 저장하고 방은 비운다 (예약은 확정 그대로)', async () => {
  const b = await createBooking({
    roomId: 'R501', typeId: 'DLX', channel: 'cash', guestName: '조기퇴실손님',
    checkIn: '2027-06-01', checkOut: '2027-06-03',
  });
  // 퇴실 전: 그 방은 투숙 중
  assert.equal((await gridRoom('R501', '2027-06-01')).status, 'occupied');

  const { status, body } = await api(`/api/bookings/${b.id}/checkout`, json({}));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(body.checkedOut, true);
  // ① 예약은 status='confirmed' 그대로 — 카드·기록이 남는다
  assert.equal(body.booking.status, 'confirmed');
  assert.equal(body.booking.roomId, 'R501');
  assert.equal(body.booking.checkedOut, true);
  assert.ok(body.booking.checkedOutAt && !Number.isNaN(Date.parse(body.booking.checkedOutAt)), 'checkedOutAt 시각이 있어야 함');
  assert.match(body.booking.checkedOutDate, /^\d{4}-\d{2}-\d{2}$/, '퇴실한 영업일을 남긴다');
  // ② 저장 확인(다른 화면도 같은 값을 본다)
  const saved = await bookingById(b.id);
  assert.equal(saved.checkedOut, true);
  assert.equal(saved.checkedOutAt, body.booking.checkedOutAt);
  // ③ 방은 빈 방이 되고, 카드는 흐린 '퇴실'로 남는다
  const room = await gridRoom('R501', '2027-06-01');
  assert.equal(room.status, 'free', '퇴실한 방은 빈 방(새 숙박을 받을 수 있다)');
  assert.equal(room.bookingCount, 1, '퇴실 카드는 호실판에 남아 있어야 한다');
  assert.equal(room.checkedOut.id, b.id);
  // ④ 실행취소 스택에 쌓인다
  assert.match(body.undo.summary, /조기 퇴실/);
});

test('퇴실한 방에 새 숙박을 바로 넣는다 — 충돌·오버부킹 없음, 화면은 위칸 새 숙박·아래칸 퇴실 카드', async () => {
  // 앞 테스트에서 R501의 2027-06-01~03 예약을 퇴실시켜 두었다.
  const old = (await api('/api/bookings')).body.find(b => b.roomId === 'R501' && b.checkedOut);
  assert.ok(old, '퇴실한 카드가 있어야 함');

  const neu = await createBooking({
    roomId: 'R501', typeId: 'DLX', channel: 'yeogi', guestName: '새숙박손님',
    checkIn: '2027-06-01', checkOut: '2027-06-02',
  });
  // ① 같은 방·같은 날짜인데도 충돌로 다른 방에 밀리지 않는다
  assert.equal(neu.roomId, 'R501', '퇴실한 방에는 새 숙박이 그대로 들어간다');
  assert.equal(neu.overbooked, false);
  assert.doesNotMatch(String(neu.note || ''), /겹치는 예약/, '퇴실 완료 예약은 충돌로 보지 않는다');
  // ② 오버부킹 표시도 없다(2팀이 같은 방에 있지만 한 팀은 나갔다)
  const list = (await api('/api/bookings')).body;
  const old2 = list.find(b => b.id === old.id);
  const new2 = list.find(b => b.id === neu.id);
  assert.equal(newOld(old2, new2), false, '퇴실 카드와 새 숙박은 오버부킹이 아니다');
  // ③ 화면(카드) 순서 — 새 숙박이 위칸, 흐린 퇴실 카드가 아래칸
  const card = RoomCard.buildCard({
    room: { id: 'R501', number: '501', typeId: 'DLX' },
    hits: [old2, new2],
    formatName: n => n,
    date: '2027-06-01',
  });
  assert.equal(card.cellCount, 2);
  assert.deepEqual(card.cells.map(c => c.bookingId), [neu.id, old.id], '위칸=새 숙박, 아래칸=퇴실 카드');
  assert.deepEqual(card.cells.map(c => c.checkedOut), [false, true]);
  assert.equal(card.checkedOutCount, 1);
  assert.equal(card.move, false, '퇴실 카드는 방 이동 경고 대상이 아니다');
  // ④ 잔여 계산에도 방이 다시 잡힌다(퇴실 → 새 숙박)
  const sim = await api('/api/pricing/simulate', json({ date: '2027-06-01', typeId: 'DLX' }));
  assert.equal(sim.status, 200);
  assert.equal(sim.body.remainingAll, 15, '16실 중 1실만 사용(퇴실 카드는 자리를 차지하지 않는다)');
});

// 오버부킹 표시 판정 도우미 (서버 응답의 overbooked는 예약별로 붙어 온다)
function newOld(a, b) {
  return Boolean(a && a.overbooked) || Boolean(b && b.overbooked);
}

test('미배정 예약을 퇴실한 방에 놓으면 겹쳐 넣기가 아니라 일반 배정', async () => {
  // R507을 2027-06-05~06 숙박으로 채웠다가 퇴실시킨다
  const first = await createBooking({
    roomId: 'R507', typeId: 'DLX', channel: 'card', guestName: '먼저간손님',
    checkIn: '2027-06-05', checkOut: '2027-06-06',
  });
  const out = await api(`/api/bookings/${first.id}/checkout`, json({}));
  assert.equal(out.status, 200, JSON.stringify(out.body));

  // 같은 기간 미배정 예약(호실을 붙였다가 [입실 취소]로 미배정으로 돌린다)
  const raw = await createBooking({
    roomId: 'R508', typeId: 'DLX', channel: 'cash', guestName: '나중손님',
    checkIn: '2027-06-05', checkOut: '2027-06-06',
  });
  const unOut = await api(`/api/bookings/${raw.id}/unassign-room`, json({}));
  assert.equal(unOut.status, 200, JSON.stringify(unOut.body));
  const un = unOut.body.booking;
  assert.equal(un.assignment, 'unassigned');
  const res = await api(`/api/bookings/${un.id}/assign-room`, json({ roomId: 'R507' }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.booking.roomId, 'R507');
  assert.equal(res.body.stacked, false, '퇴실 카드와는 겹쳐 넣기(2단)가 아니다');
  assert.equal(res.body.stackCount, 1);
});

test('퇴실 되돌리기(checkedOut:false)와 실행취소(↶) — 둘 다 원래대로 돌아온다', async () => {
  const b = await createBooking({
    roomId: 'R503', typeId: 'DLX', channel: 'cash', guestName: '되돌림손님',
    checkIn: '2027-06-10', checkOut: '2027-06-12',
  });
  const out = await api(`/api/bookings/${b.id}/checkout`, json({}));
  assert.equal(out.status, 200, JSON.stringify(out.body));

  // ① 같은 [퇴실] 모드로 다시 누르면 퇴실 취소
  const back = await api(`/api/bookings/${b.id}/checkout`, json({ checkedOut: false }));
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal(back.body.checkedOut, false);
  assert.equal(back.body.booking.checkedOut, false);
  assert.equal(back.body.booking.checkedOutAt, null);
  assert.equal(back.body.booking.checkedOutDate, null);
  assert.equal((await gridRoom('R503', '2027-06-10')).status, 'occupied', '다시 묵는 중인 방');

  // ② 다시 퇴실한 뒤 실행취소(↶)로도 되돌아온다
  const out2 = await api(`/api/bookings/${b.id}/checkout`, json({}));
  assert.equal(out2.status, 200, JSON.stringify(out2.body));
  assert.equal((await bookingById(b.id)).checkedOut, true);
  const undo = await api('/api/bookings/undo', json({}));
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.match(undo.body.summary, /조기 퇴실/);
  const restored = await bookingById(b.id);
  assert.equal(restored.checkedOut, false, '실행취소로 퇴실 전 상태로 돌아온다');
  assert.equal(restored.checkedOutAt, null);
});

test('대실도 퇴실할 수 있고, 미배정·취소·없는 예약은 거절한다', async () => {
  // 대실 — 그 날짜에 카드가 있고, 퇴실하면 방이 빈다
  const day = await createBooking({
    roomId: 'R509', channel: 'cash', guestName: '대실손님', kind: 'dayuse',
    checkIn: '2027-06-15', checkOut: '2027-06-15', timeRange: { startHour: 15, endHour: 20 },
  });
  const out = await api(`/api/bookings/${day.id}/checkout`, json({}));
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(out.body.booking.kind, 'dayuse');
  assert.equal((await gridRoom('R509', '2027-06-15')).status, 'free');

  // 미배정 예약 — 호실을 붙였다가 [입실 취소]로 미배정으로 돌린 뒤 [퇴실]을 시도한다
  const rawUn = await createBooking({
    roomId: 'R506', typeId: 'DLX', channel: 'cash', guestName: '미배정손님',
    checkIn: '2027-06-16', checkOut: '2027-06-17',
  });
  const unAssigned = await api(`/api/bookings/${rawUn.id}/unassign-room`, json({}));
  assert.equal(unAssigned.status, 200, JSON.stringify(unAssigned.body));
  const un = unAssigned.body.booking;
  assert.equal(un.roomId, null);
  const unOut = await api(`/api/bookings/${un.id}/checkout`, json({}));
  assert.equal(unOut.status, 409, JSON.stringify(unOut.body));
  assert.equal(unOut.body.code, 'unassigned');

  // 취소된 예약
  const c = await createBooking({
    roomId: 'R505', typeId: 'DLX', channel: 'cash', guestName: '취소손님',
    checkIn: '2027-06-18', checkOut: '2027-06-19',
  });
  await api(`/api/bookings/${c.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'cancelled' }) });
  const cOut = await api(`/api/bookings/${c.id}/checkout`, json({}));
  assert.equal(cOut.status, 409, JSON.stringify(cOut.body));
  assert.equal(cOut.body.code, 'not_confirmed');

  // 없는 예약
  const missing = await api('/api/bookings/B9999/checkout', json({}));
  assert.equal(missing.status, 404);
});

test('같은 상태로 다시 눌러도 실행취소가 쌓이지 않는다(unchanged)', async () => {
  const b = await createBooking({
    roomId: 'R502', typeId: 'DLX', channel: 'naver', guestName: '중복손님',
    checkIn: '2027-06-20', checkOut: '2027-06-21',
  });
  const first = await api(`/api/bookings/${b.id}/checkout`, json({}));
  assert.equal(first.status, 200);
  const before = (await api('/api/bookings/undo')).body.count;
  const again = await api(`/api/bookings/${b.id}/checkout`, json({}));
  assert.equal(again.status, 200);
  assert.equal(again.body.unchanged, true);
  const afterCount = (await api('/api/bookings/undo')).body.count;
  assert.equal(afterCount, before, '같은 동작을 반복해도 실행취소가 늘지 않는다');
});

test('조기 퇴실로 15실이 깨지면 닫혔던 채널을 다시 연다', async () => {
  const date = '2027-07-01';
  const next = '2027-07-02';
  const rooms = (await api('/api/rooms')).body.rooms;
  const made = [];
  for (const r of rooms.slice(0, 15)) {
    made.push(await createBooking({
      roomId: r.id, typeId: 'DLX', channel: 'cash', guestName: '만실손님' + made.length,
      checkIn: date, checkOut: next,
    }));
  }
  // 15실 → 파트너 채널 자동 마감 기록이 살아 있다
  const blocks = (await api('/api/channels/blocks')).body.blocks || [];
  const active = blocks.find(b => b.date === date && b.active);
  assert.ok(active, '15실이면 그 날짜 자동 마감 기록이 있어야 함');

  // 한 팀이 조기 퇴실 → 14실 → 다시 열기
  const out = await api(`/api/bookings/${made[0].id}/checkout`, json({}));
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.ok((out.body.autoBlockChanges || []).some(c => c.action === 'auto-reopen'), '조기 퇴실로 채널을 다시 연다');
  const blocks2 = (await api('/api/channels/blocks')).body.blocks || [];
  assert.equal(blocks2.filter(b => b.date === date && b.active).length, 0, '자동 마감이 풀려야 함');
});

test('이미 배정된 숙박 카드를 퇴실 카드가 남은 방으로 옮긴다 — 막히지 않고 위 새 숙박·아래 퇴실 카드 2단', async () => {
  // ① R501에 3박 숙박을 넣고 퇴실시킨다(흐린 퇴실 카드만 남은 방)
  const old = await createBooking({
    roomId: 'R501', typeId: 'DLX', channel: 'card', guestName: '퇴실된손님',
    checkIn: '2027-08-01', checkOut: '2027-08-03',
  });
  const out = await api(`/api/bookings/${old.id}/checkout`, json({}));
  assert.equal(out.status, 200, JSON.stringify(out.body));
  // ② 다른 방(R502)에 이미 배정된 숙박 카드를 만든다 — 이 카드를 퇴실 카드 방으로 끌어 옮기는 상황
  const moving = await createBooking({
    roomId: 'R502', typeId: 'DLX', channel: 'yeogi', guestName: '옮길손님',
    checkIn: '2027-08-01', checkOut: '2027-08-04',
  });
  // ③ 방 이동 API(POST assign-room)가 퇴실 카드를 충돌로 보지 않고 그 방에 받는다
  const res = await api(`/api/bookings/${moving.id}/assign-room`, json({ roomId: 'R501' }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.booking.roomId, 'R501', '퇴실 카드가 남은 방으로 그대로 옮겨진다');
  // ④ 호실판: 예약 2건(퇴실 카드 + 새 숙박)·2칸으로 쌓인다
  const room = await gridRoom('R501', '2027-08-01');
  assert.equal(room.bookingCount, 2);
  assert.equal(room.cellCount, 2);
  assert.equal(room.checkedOut.id, old.id);
  // ⑤ 카드 계산(room-card): 위칸=새 숙박, 아래칸=흐린 퇴실 카드, 방 이동 경고 없음
  const list = (await api('/api/bookings')).body;
  const hits = [list.find(b => b.id === old.id), list.find(b => b.id === moving.id)];
  const card = RoomCard.buildCard({
    room: { id: 'R501', number: '501', typeId: 'DLX' }, hits, formatName: n => n, date: '2027-08-01',
  });
  assert.equal(card.cellCount, 2);
  assert.deepEqual(card.cells.map(c => c.bookingId), [moving.id, old.id], '위칸=옮긴 숙박, 아래칸=퇴실 카드');
  assert.deepEqual(card.cells.map(c => c.checkedOut), [false, true]);
  assert.equal(card.checkedOutCount, 1);
  assert.equal(card.move, false);
});

test('대실 퇴실 후 같은 방에 새 숙박을 배정하면 퇴실 대실 + 새 숙박이 2단으로 쌓인다', async () => {
  // ① R505에 대실을 넣고 퇴실시킨다
  const day = await createBooking({
    roomId: 'R505', channel: 'cash', guestName: '대실나간손님', kind: 'dayuse',
    checkIn: '2027-08-10', checkOut: '2027-08-10', timeRange: { startHour: 14, endHour: 19 },
  });
  const out = await api(`/api/bookings/${day.id}/checkout`, json({}));
  assert.equal(out.status, 200, JSON.stringify(out.body));
  // ② 같은 방에 새 숙박을 배정한다
  const stay = await createBooking({
    roomId: 'R505', typeId: 'DLX', channel: 'cash', guestName: '새숙박손님',
    checkIn: '2027-08-10', checkOut: '2027-08-11',
  });
  assert.equal(stay.roomId, 'R505', '대실 퇴실 카드가 남은 방에 새 숙박이 그대로 들어간다');
  assert.equal(stay.overbooked, false);
  // ③ 호실판·카드: 새 숙박(위) + 퇴실한 대실(아래) 2단
  const room = await gridRoom('R505', '2027-08-10');
  assert.equal(room.status, 'occupied');
  assert.equal(room.bookingCount, 2);
  assert.equal(room.cellCount, 2);
  assert.equal(room.checkedOut.id, day.id);
  const list = (await api('/api/bookings')).body;
  const card = RoomCard.buildCard({
    room: { id: 'R505', number: '505', typeId: 'DLX' },
    hits: [list.find(b => b.id === day.id), list.find(b => b.id === stay.id)],
    formatName: n => n, date: '2027-08-10',
  });
  assert.equal(card.cellCount, 2);
  assert.deepEqual(card.cells.map(c => c.bookingId), [stay.id, day.id], '위칸=새 숙박, 아래칸=퇴실한 대실');
  assert.deepEqual(card.cells.map(c => c.checkedOut), [false, true]);
  assert.equal(card.move, false);
});
