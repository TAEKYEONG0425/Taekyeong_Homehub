// 미배정 → 이미 손님이 있는 방 '겹쳐 넣기'(2단·3단) 테스트. Run: npm test
//
// 태경님 요청(2026-12-12, 금콩 경유):
//  - 미배정 예약(숙박이든 대실이든)을 이미 투숙 중인 방에 끌어다 놓아도
//    "이미 손님이 있어요" / 겹침 충돌로 막지 않고 그 방에 겹쳐 쌓이게(2단·3단) 해 주세요.
//  - 기존 손님과 맞바꾸지 않는다 — 같은 방에 함께 들어간다.
//  - 각 건은 개별 카드로 서서 따로 다른 방으로 빼거나 '입실 취소'할 수 있어야 한다.
//  - 객실 타입 제약(미니룸에 디럭스 불가)은 그대로, 기존 빈 방 배정·이동·맞바꾸기는 그대로.
//
// API 쪽: POST /api/bookings/:id/assign-room 에 { roomId, stack: true }로 요청한다.
// 별도 포트/임시 STATE_FILE 사용. 시드 예약과 겹치지 않는 2027-06-xx를 쓴다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3491;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-stack-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    // 웹훅 없이 큐 상태만 본다(실제 구글 캘린더는 건드리지 않는다).
    env: { ...process.env, PORT: String(PORT), STATE_FILE },
    stdio: 'pipe',
  });
  return waitUp();
}
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const byId = async (id) => (await api('/api/bookings')).body.find(b => b.id === id);

before(async () => { await startServer(); });
after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function stay(o) {
  const { status, body } = await api('/api/bookings', json(o));
  assert.equal(status, 201, JSON.stringify(body));
  return body;
}
// 미배정 예약 — 실제 흐름과 같게 501호에 넣었다가 '입실 취소'로 미배정으로 되돌려 만든다
// (수기 추가는 빈 방을 자동 배정하기 때문). 501호는 그 날짜에 비어 있다.
async function unassigned(o) {
  const b = await stay({ ...o, roomId: 'R501' });
  const un = await api(`/api/bookings/${b.id}/unassign-room`, json({}));
  assert.equal(un.status, 200, JSON.stringify(un.body));
  const saved = await byId(b.id);
  assert.equal(saved.roomId, null, '미배정으로 되돌아와야 함');
  assert.equal(saved.assignment, 'unassigned');
  assert.equal(saved.typeId, b.typeId, '상품 타입은 그대로');
  return saved;
}
// 그 방·그 날짜에 서 있는 카드 수(칸 수) — 화면은 이 수만큼 개별 카드를 그린다
async function roomCardCount(roomId, date) {
  const grid = (await api('/api/rooms/grid?date=' + date)).body;
  for (const f of grid.floors) {
    const r = f.rooms.find(x => x.id === roomId);
    if (r) return r.bookingCount;
  }
  return 0;
}
// 그 방·그 날짜에 걸린 확정 예약만 (시드 예약과 섞이지 않게 날짜로 좁힌다)
const inRoom = async (roomId, date) => (await api('/api/bookings')).body
  .filter(b => b.roomId === roomId && b.status === 'confirmed' && b.checkIn === date);

test('미배정 숙박 → 이미 손님이 있는 방: 막지 않고 2단·3단으로 겹쳐 쌓인다', async () => {
  const first = await stay({ roomId: 'R302', typeId: 'DLX', channel: 'cash', guestName: '원래손님', checkIn: '2027-06-01', checkOut: '2027-06-02' });
  const second = await unassigned({ typeId: 'DLX', channel: 'yeogi', guestName: '겹쳐손님', checkIn: '2027-06-01', checkOut: '2027-06-02' });

  // ① 2단 — "이미 손님이 있어요"로 막지 않고 그 방에 함께 들어간다
  const res2 = await api(`/api/bookings/${second.id}/assign-room`, json({ roomId: 'R302', stack: true }));
  assert.equal(res2.status, 200, JSON.stringify(res2.body));
  assert.equal(res2.body.booking.roomId, 'R302', '겹쳐 넣어도 그 방에 들어간다');
  assert.equal(res2.body.booking.assignment, 'assigned');
  assert.equal(res2.body.stacked, true, '겹쳐 넣었다고 알려 준다');
  assert.equal(res2.body.stackCount, 2, '2단');
  assert.match(res2.body.note, /2단/);
  assert.equal((await byId(first.id)).roomId, 'R302', '기존 손님은 그 방에 그대로(맞바꾸지 않는다)');
  assert.equal(await roomCardCount('R302', '2027-06-01'), 2);

  // ② 3단 — 한 번 더 겹치면 세 건이 같은 방에 쌓인다
  const third = await unassigned({ typeId: 'DLX', channel: 'naver', guestName: '삼단손님', checkIn: '2027-06-01', checkOut: '2027-06-02' });
  const res3 = await api(`/api/bookings/${third.id}/assign-room`, json({ roomId: 'R302', stack: true }));
  assert.equal(res3.status, 200, JSON.stringify(res3.body));
  assert.equal(res3.body.stacked, true);
  assert.equal(res3.body.stackCount, 3, '3단');
  assert.equal(await roomCardCount('R302', '2027-06-01'), 3);
  const all = await inRoom('R302', '2027-06-01');
  assert.equal(all.length, 3, '세 건 모두 그 방');
  assert.equal(new Set(all.map(b => b.id)).size, 3, '각자 다른 예약 = 개별 카드');

  // ③ 한 건만 입실 취소 — 그 건만 미배정으로 빠지고 나머지는 그 방에 남는다
  const un = await api(`/api/bookings/${second.id}/unassign-room`, json({}));
  assert.equal(un.status, 200, JSON.stringify(un.body));
  assert.equal((await byId(second.id)).roomId, null);
  assert.equal((await byId(second.id)).assignment, 'unassigned');
  assert.equal((await inRoom('R302', '2027-06-01')).length, 2, '나머지 두 건은 그대로');
  // 실행취소 → 다시 3단
  const undo = await api('/api/bookings/undo', json({}));
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal((await byId(second.id)).roomId, 'R302');
  assert.equal(await roomCardCount('R302', '2027-06-01'), 3);

  // ④ 한 건만 다른 빈 방으로 빼기 — 쌓인 카드가 각자 따로 움직인다
  const move = await api(`/api/bookings/${third.id}/assign-room`, json({ roomId: 'R307' }));
  assert.equal(move.status, 200, JSON.stringify(move.body));
  assert.equal(move.body.booking.roomId, 'R307');
  assert.equal(await roomCardCount('R302', '2027-06-01'), 2, '뺀 만큼 2단으로');
  assert.equal(await roomCardCount('R307', '2027-06-01'), 1);
  // ⑤ 실행취소 → 겹쳐 있던 방으로 그대로 돌아온다(그때 함께 있던 손님과의 겹침은 막지 않는다)
  const undoMove = await api('/api/bookings/undo', json({}));
  assert.equal(undoMove.status, 200, JSON.stringify(undoMove.body));
  assert.equal((await byId(third.id)).roomId, 'R302');
  assert.equal(await roomCardCount('R302', '2027-06-01'), 3, '다시 3단');
  assert.equal(await roomCardCount('R307', '2027-06-01'), 0);
});

test('미배정 대실도 유숙방에 겹쳐 들어간다 (숙박 + 대실 = 2단)', async () => {
  const stayOne = await stay({ roomId: 'R303', typeId: 'DLX', channel: 'cash', guestName: '숙박손님', checkIn: '2027-06-05', checkOut: '2027-06-06' });
  const day = await unassigned({ channel: 'card', guestName: '대실손님', kind: 'dayuse', checkIn: '2027-06-05', checkOut: '2027-06-05', timeRange: { startHour: 15, endHour: 20 } });
  assert.equal(day.kind, 'dayuse');

  const res = await api(`/api/bookings/${day.id}/assign-room`, json({ roomId: 'R303', stack: true }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.booking.roomId, 'R303');
  assert.equal(res.body.booking.kind, 'dayuse', '대실은 대실로 남는다');
  assert.equal(res.body.stacked, true);
  assert.equal(res.body.stackCount, 2);
  assert.equal((await byId(stayOne.id)).roomId, 'R303', '숙박 손님은 그대로');
  assert.equal(await roomCardCount('R303', '2027-06-05'), 2);
});

test('객실 타입 제약은 그대로 — 디럭스 예약은 미니룸(309)에 겹쳐 넣을 수 없다', async () => {
  await stay({ roomId: 'R309', typeId: 'MINI', channel: 'cash', guestName: '미니손님', checkIn: '2027-06-07', checkOut: '2027-06-08' });
  const dlx = await unassigned({ typeId: 'DLX', channel: 'yeogi', guestName: '디럭스손님', checkIn: '2027-06-07', checkOut: '2027-06-08' });
  const res = await api(`/api/bookings/${dlx.id}/assign-room`, json({ roomId: 'R309', stack: true }));
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.code, 'type_mismatch');
  assert.equal(res.body.blockedRoomId, 'R309');
  assert.equal((await byId(dlx.id)).roomId, null, '막혔으면 미배정 그대로');
  assert.notEqual(await roomCardCount('R309', '2027-06-07'), 2);
  // 반대(미니 예약 → 디럭스 방)는 된다 — 미니 손님은 디럭스 방에 들어간다(사장 확정)
  const mini = await unassigned({ typeId: 'MINI', channel: 'naver', guestName: '미니업글', checkIn: '2027-06-07', checkOut: '2027-06-08' });
  const ok = await api(`/api/bookings/${mini.id}/assign-room`, json({ roomId: 'R305', stack: true }));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.booking.roomId, 'R305');
});

test('빈 방 배정은 예전 그대로 — stack 없이 보내면 겹침 없이 한 칸으로 들어간다', async () => {
  const u = await unassigned({ typeId: 'DLX', channel: 'cash', guestName: '빈방손님', checkIn: '2027-06-09', checkOut: '2027-06-10' });
  const res = await api(`/api/bookings/${u.id}/assign-room`, json({ roomId: 'R306' }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.booking.roomId, 'R306');
  assert.equal(res.body.stacked, false);
  assert.equal(res.body.stackCount, 1);
  assert.equal(await roomCardCount('R306', '2027-06-09'), 1);
});
