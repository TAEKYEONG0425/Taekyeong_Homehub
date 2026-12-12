// StayOps 타입 단위 예약·재배정·자동 차단 테스트 — Node 내장만 사용.
// Run: npm test (node --test test/)
// 별도 포트/임시 STATE_FILE 사용. 날짜는 시드 예약과 안 겹치는
// 2027-01-10~16을 쓰고, 조기 퇴실 테스트만 오늘 날짜를 쓴다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3460;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-auto-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE },
    stdio: 'pipe',
  });
  return waitUp();
}
async function stopServer() {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); proc = null; }
}
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const patchJson = (o) => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

// 타입 예약 n건을 만들어서 날짜를 채운다. 확정 타입 기준 DLX 14실 / MINI 2실이라
// 16실을 다 채우려면 두 타입을 섞어야 한다.
async function fillRooms(checkIn, checkOut, dlxCount, miniCount) {
  const made = [];
  for (let i = 0; i < dlxCount; i++) {
    const r = await api('/api/bookings', json({ typeId: 'DLX', channel: 'manual', guestName: `채우기-D${i}`, checkIn, checkOut }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    made.push(r.body);
  }
  for (let i = 0; i < miniCount; i++) {
    const r = await api('/api/bookings', json({ typeId: 'MINI', channel: 'manual', guestName: `채우기-M${i}`, checkIn, checkOut }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    made.push(r.body);
  }
  return made;
}
async function fillAll(checkIn, checkOut) {
  return fillRooms(checkIn, checkOut, 14, 2);
}

test('타입 단위 예약: 빈 호실 자동 배정 (디럭스→301호, 미니→309호, 대실)', async () => {
  const dlx = await api('/api/bookings', json({ typeId: 'DLX', channel: 'naver', guestName: '자동배정-D', checkIn: '2027-01-10', checkOut: '2027-01-11' }));
  assert.equal(dlx.status, 201);
  assert.equal(dlx.body.roomId, 'R301'); // 디럭스 객실 중 첫 빈 방
  assert.equal(dlx.body.assignment, 'assigned');
  assert.equal(dlx.body.autoAssigned, true);
  const mini = await api('/api/bookings', json({ typeId: 'MINI', channel: 'yeogi', guestName: '자동배정-M', checkIn: '2027-01-10', checkOut: '2027-01-11' }));
  assert.equal(mini.status, 201);
  assert.equal(mini.body.roomId, 'R309'); // 미니룸(309·509) 중 첫 빈 방
  assert.equal(mini.body.assignment, 'assigned');
  const dayuse = await api('/api/bookings', json({ kind: 'dayuse', channel: 'nol', guestName: '대실손님', checkIn: '2027-01-10', checkOut: '2027-01-10', timeRange: { startHour: 15, endHour: 20 } }));
  assert.equal(dayuse.status, 201);
  assert.ok(dayuse.body.roomId, '대실도 빈 방을 자동 배정한다');
  assert.equal(dayuse.body.kind, 'dayuse');
  // 객실 지정도 타입도 없으면 400
  const bad = await api('/api/bookings', json({ channel: 'manual', guestName: '모름', checkIn: '2027-01-10', checkOut: '2027-01-11' }));
  assert.equal(bad.status, 400);
});

test('빈 방 없으면 미배정으로 저장 (거부 안 함)', async () => {
  await fillAll('2027-01-12', '2027-01-13');
  const extra = await api('/api/bookings', json({ typeId: 'DLX', channel: 'naver', guestName: '미배정손님', checkIn: '2027-01-12', checkOut: '2027-01-13' }));
  assert.equal(extra.status, 201);
  assert.equal(extra.body.roomId, null);
  assert.equal(extra.body.assignment, 'unassigned');
  assert.match(extra.body.note || '', /미배정/);
  const grid = await api('/api/rooms/grid?date=2027-01-12');
  assert.equal(grid.body.unassignedCount, 1);
  assert.equal(grid.body.unassigned[0].id, extra.body.id);
});

test('겹침 + 빈 방 없음: 오버부킹으로 저장 (409 거부 안 함)', async () => {
  await fillAll('2027-01-13', '2027-01-14');
  const { status, body } = await api('/api/bookings', json({
    roomId: 'R301', channel: 'naver', guestName: '꽉찬날손님', checkIn: '2027-01-13', checkOut: '2027-01-14',
  }));
  assert.equal(status, 201);
  assert.equal(body.roomId, 'R301');
  assert.equal(body.roomChanged, false);
  assert.equal(body.overbooked, true);
  const list = await api('/api/bookings?from=2027-01-13&to=2027-01-14');
  const mine = list.body.find(b => b.id === body.id);
  assert.equal(mine.overbooked, true);
});

test('15개 차단: 예약 15개면 채널 자동 닫기, 취소하면 다시 열기', async () => {
  const made = await fillRooms('2027-01-14', '2027-01-15', 14, 1);
  assert.equal(made.length, 15);
  // 15번째 예약 응답에 자동 차단 기록이 있어야 함
  assert.ok(made[14].autoBlockChanges.some(c => c.action === 'auto-close' && c.date === '2027-01-14'));
  const blocks = await api('/api/channels/blocks?date=2027-01-14');
  assert.equal(blocks.body.active.length, 1);
  assert.equal(blocks.body.active[0].date, '2027-01-14');
  assert.deepEqual(blocks.body.active[0].channels, ['naver', 'yeogi', 'nol', 'kkulstay', 'agoda']);
  // 시뮬레이션(dry-run)에서도 파트너 채널 5곳 전부 닫힘
  const sim = await api('/api/pricing/simulate', json({ date: '2027-01-14', typeId: 'DLX' }));
  assert.equal(sim.body.autoBlock.active, true);
  assert.equal(sim.body.autoBlock.bookingsCount, 15);
  for (const ch of ['naver', 'yeogi', 'nol', 'kkulstay', 'agoda']) {
    assert.equal(sim.body.channels.find(c => c.id === ch).open, false, ch + ' should be closed');
  }
  // 한 건 취소하면 14개로 줄어서 차단 해제
  const cancel = await api('/api/bookings/' + made[0].id, patchJson({ status: 'cancelled' }));
  assert.equal(cancel.body.status, 'cancelled');
  assert.ok(cancel.body.autoBlockChanges.some(c => c.action === 'auto-reopen'));
  const blocks2 = await api('/api/channels/blocks?date=2027-01-14');
  assert.equal(blocks2.body.active.length, 0);
  const sim2 = await api('/api/pricing/simulate', json({ date: '2027-01-14', typeId: 'DLX' }));
  assert.equal(sim2.body.autoBlock.active, false);
  assert.equal(sim2.body.channels.find(c => c.id === 'naver').open, true);
});

test('16개 초과: 17번째 예약은 오버부킹 표시 (초과분만)', async () => {
  const made = await fillAll('2027-01-15', '2027-01-16');
  assert.equal(made.length, 16);
  const extra = await api('/api/bookings', json({ typeId: 'MINI', channel: 'yeogi', guestName: '초과손님', checkIn: '2027-01-15', checkOut: '2027-01-16' }));
  assert.equal(extra.status, 201);
  assert.equal(extra.body.assignment, 'unassigned');
  assert.equal(extra.body.overbooked, true);
  const list = await api('/api/bookings?from=2027-01-15&to=2027-01-16');
  const mine = list.body.find(b => b.id === extra.body.id);
  assert.equal(mine.overbooked, true);
  // 16실 안에 들어간 예약들은 오버부킹이 아니다
  const placed = list.body.filter(b => b.id !== extra.body.id && b.kind !== 'dayuse');
  assert.equal(placed.length, 16);
  assert.ok(placed.every(b => b.overbooked === false));
  const st = await api('/api/status');
  assert.ok(st.body.overbookedCount >= 1);
});

test('조기 퇴실: 퇴실하면 닫혔던 채널 다시 열기', async () => {
  // 영업일 '오늘'과 그날 이미 잡혀 있는 예약 수를 서버에서 받아, 15실이 되도록만 채운다.
  // (예전에는 UTC 날짜 + 고정 13건이라 실행 시각·시드에 따라 16실이 되어 실패했다.)
  const st = await api('/api/status');
  const today = st.body.today;
  const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  const all = await api('/api/bookings');
  const occupied = (all.body || []).filter((b) => b.status === 'confirmed' && b.kind !== 'dayuse' && b.checkIn <= today && b.checkOut > today);
  let freeDlx = 14 - occupied.filter((b) => b.typeId === 'DLX').length;
  let freeMini = 2 - occupied.filter((b) => b.typeId === 'MINI').length;
  const made = [];
  while (occupied.length + made.length < 15 && (freeDlx > 0 || freeMini > 0)) {
    const useDlx = freeDlx > 0;
    const one = await fillRooms(today, tomorrow, useDlx ? 1 : 0, useDlx ? 0 : 1);
    if (useDlx) freeDlx -= 1; else freeMini -= 1;
    made.push(...one);
  }
  assert.equal(occupied.length + made.length, 15, '오늘 15실을 채운다');
  assert.equal(made.length, 15 - occupied.length);
  const blocks = await api('/api/channels/blocks?date=' + today);
  assert.equal(blocks.body.active.length, 1, '오늘 예약 15개면 차단돼야 함');
  // 한 방 입실 후 조기 퇴실
  const target = made[0];
  const checkin = await api('/api/rooms-control', json({ roomId: target.roomId, action: 'checkin' }));
  assert.equal(checkin.status, 200);
  const checkout = await api('/api/rooms-control', json({ roomId: target.roomId, action: 'checkout', note: '조기 퇴실 테스트' }));
  assert.equal(checkout.status, 200);
  assert.equal(checkout.body.booking.status, 'checkedout');
  assert.equal(checkout.body.booking.earlyCheckout, true);
  assert.equal(checkout.body.booking.checkOut, today);
  assert.ok(checkout.body.autoBlockChanges.some(c => c.action === 'auto-reopen'));
  const blocks2 = await api('/api/channels/blocks?date=' + today);
  assert.equal(blocks2.body.active.length, 0, '조기 퇴실로 14개가 되면 차단 해제');
  const sim = await api('/api/pricing/simulate', json({ date: today, typeId: 'DLX' }));
  assert.equal(sim.body.autoBlock.active, false);
});

test('4x4 땡겨 넣기: 미배정을 빈 호실 카드로 배정', async () => {
  const date = '2027-01-16';
  const made = await fillAll(date, '2027-01-17');
  const extra = await api('/api/bookings', json({ typeId: 'DLX', channel: 'naver', guestName: '끌어넣기손님', checkIn: date, checkOut: '2027-01-17' }));
  assert.equal(extra.body.assignment, 'unassigned');
  // 호실판: 층당 8실, 미배정 1건이 아래 목록에 있다
  let grid = await api('/api/rooms/grid?date=' + date);
  assert.equal(grid.body.floors[0].rooms.length, 8);
  assert.equal(grid.body.floors[1].rooms.length, 8);
  assert.equal(grid.body.unassignedCount, 1);
  assert.equal(grid.body.unassigned[0].id, extra.body.id);
  assert.ok(grid.body.floors.flatMap(f => f.rooms).every(r => r.status !== 'free'), '꽉 찼으니 빈 방이 없어야 함');
  // 한 방을 비우면(취소) 그 방 카드가 free가 된다
  await api('/api/bookings/' + made[0].id, patchJson({ status: 'cancelled' }));
  grid = await api('/api/rooms/grid?date=' + date);
  const freeRoom = grid.body.floors.flatMap(f => f.rooms).find(r => r.status === 'free');
  assert.ok(freeRoom, '취소한 방이 free로 보여야 함');
  // 미배정 손님을 빈 방 카드로 끌어다 넣기 (assign-room 호출)
  const assign = await api('/api/bookings/' + extra.body.id + '/assign-room', json({ roomId: freeRoom.id }));
  assert.equal(assign.status, 200);
  assert.equal(assign.body.booking.roomId, freeRoom.id);
  assert.equal(assign.body.booking.assignment, 'assigned');
  grid = await api('/api/rooms/grid?date=' + date);
  assert.equal(grid.body.unassignedCount, 0);
  const placed = grid.body.floors.flatMap(f => f.rooms).find(r => r.id === freeRoom.id);
  assert.equal(placed.status, 'occupied');
  assert.equal(placed.booking.guestName, '끌어넣기손님');
  // 배정된 방과 겹치는 날짜에 미배정 예약을 같은 방에 또 넣으면
  // 명시적 배정은 유지되고 오버부킹으로 표시된다
  const extra2 = await api('/api/bookings', json({ typeId: 'MINI', channel: 'yeogi', guestName: '겹치기손님', checkIn: date, checkOut: '2027-01-17' }));
  assert.equal(extra2.body.assignment, 'unassigned');
  const assign2 = await api('/api/bookings/' + extra2.body.id + '/assign-room', json({ roomId: freeRoom.id }));
  assert.equal(assign2.status, 200);
  assert.equal(assign2.body.booking.overbooked, true);
});
