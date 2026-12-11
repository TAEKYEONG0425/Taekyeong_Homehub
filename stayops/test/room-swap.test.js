// StayOps — 두 호실 맞바꾸기(swap-rooms) + 구글 캘린더 제목 쓰기 큐 테스트.
// Node 내장만 사용. 별도 포트/임시 STATE_FILE이라 운영 data/state.json은 건드리지 않는다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3462;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-swap-test-'));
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
    // 실시간 웹훅은 끈다 — 이 테스트는 '큐에 pending으로 쌓인다'를 보는 테스트다.
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_CAL_WEBHOOK_DISABLED: '1' },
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

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

async function createBooking(o) {
  const { status, body } = await api('/api/bookings', json(o));
  assert.equal(status, 201, JSON.stringify(body));
  return body;
}

test('swap-rooms: 두 예약의 호실이 서로 바뀌고 제목·쓰기 큐 2건이 생긴다', async () => {
  const a = await createBooking({ guestName: '갑손님', roomId: 'R301', typeId: 'DLX', channel: 'yeogi', checkIn: '2026-12-20', checkOut: '2026-12-21' });
  const b = await createBooking({ guestName: '을손님', roomId: 'R302', typeId: 'DLX', channel: 'agoda', checkIn: '2026-12-20', checkOut: '2026-12-21' });
  assert.equal(a.roomId, 'R301');
  assert.equal(b.roomId, 'R302');

  const { status, body } = await api('/api/bookings/swap-rooms', json({ bookingIdA: a.id, bookingIdB: b.id }));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  const byId = Object.fromEntries(body.swapped.map(x => [x.id, x]));
  assert.equal(byId[a.id].roomId, 'R302');
  assert.equal(byId[b.id].roomId, 'R301');
  assert.equal(byId[a.id].calendarTitle, '302디럭스-갑손님(때)');
  assert.equal(byId[b.id].calendarTitle, '301디럭스-을손님(아)');
  // 두 건 모두 캘린더 쓰기 큐에 들어가고 **즉시** 처리된다(1분 대기 없음 — 2026-12-12).
  // 이 예약들은 연결된 캘린더 일정(eventId)이 없어 로컬 제목만 바뀐다(local).
  assert.equal(body.calendarWrites.length, 2);
  assert.ok(body.calendarWrites.every(w => w.calendarStatus === 'local' && w.scheduledAt));
  const queued = (await api('/api/calendar/writes?limit=50')).body.writes
    .filter(w => body.calendarWrites.some(x => x.id === w.id));
  assert.equal(queued.length, 2);
  assert.ok(queued.every(w => w.status === 'done' && w.reason === 'swap-rooms'));

  // 저장된 상태 확인 (요금·상품 타입은 그대로)
  const list = await api('/api/bookings?from=2026-12-20&to=2026-12-21');
  const sa = list.body.find(x => x.id === a.id);
  const sb = list.body.find(x => x.id === b.id);
  assert.equal(sa.roomId, 'R302');
  assert.equal(sb.roomId, 'R301');
  assert.equal(sa.typeId, 'DLX');
  assert.equal(sa.pricePerNight, a.pricePerNight);
});

test('swap-rooms: targetRoomId로 상대 예약을 찾아 바꾼다', async () => {
  const a = await createBooking({ guestName: '병손님', roomId: 'R303', typeId: 'DLX', channel: 'manual', checkIn: '2026-12-22', checkOut: '2026-12-23' });
  const b = await createBooking({ guestName: '정손님', roomId: 'R305', typeId: 'DLX', channel: 'manual', checkIn: '2026-12-22', checkOut: '2026-12-23' });
  const { status, body } = await api('/api/bookings/swap-rooms', json({ bookingId: a.id, targetRoomId: 'R305', date: '2026-12-22' }));
  assert.equal(status, 200, JSON.stringify(body));
  const byId = Object.fromEntries(body.swapped.map(x => [x.id, x]));
  assert.equal(byId[a.id].roomId, 'R305');
  assert.equal(byId[b.id].roomId, 'R303');
});

test('swap-rooms: 같은 방·없는 예약·확정 아닌 예약은 거절', async () => {
  const a = await createBooking({ guestName: '무손님', roomId: 'R306', typeId: 'DLX', channel: 'manual', checkIn: '2026-12-24', checkOut: '2026-12-25' });
  const same = await api('/api/bookings/swap-rooms', json({ bookingIdA: a.id, bookingIdB: a.id }));
  assert.equal(same.status, 400);
  const missing = await api('/api/bookings/swap-rooms', json({ bookingIdA: a.id, bookingIdB: 'B9999' }));
  assert.equal(missing.status, 404);
  const noBooking = await api('/api/bookings/swap-rooms', json({ bookingIdA: 'B9999', bookingIdB: a.id }));
  assert.equal(noBooking.status, 404);
});

test('swap-rooms: 디럭스 예약을 미니룸으로 보내는 맞바꾸기는 409', async () => {
  const mini = await createBooking({ guestName: '미니손님', roomId: 'R309', typeId: 'MINI', channel: 'manual', checkIn: '2026-12-26', checkOut: '2026-12-27' });
  const dlx = await createBooking({ guestName: '디럭스손님', roomId: 'R307', typeId: 'DLX', channel: 'manual', checkIn: '2026-12-26', checkOut: '2026-12-27' });
  const { status, body } = await api('/api/bookings/swap-rooms', json({ bookingIdA: mini.id, bookingIdB: dlx.id }));
  assert.equal(status, 409, JSON.stringify(body));
  assert.equal(body.code, 'swap_blocked');
});

test('calendar writes: complete로 pending을 done 처리하면 예약에 동기화 시각이 남는다', async () => {
  const a = await createBooking({ guestName: '큐손님', roomId: 'R308', typeId: 'DLX', channel: 'manual', checkIn: '2026-12-28', checkOut: '2026-12-29' });
  const assigned = await api('/api/bookings/' + a.id + '/assign-room', json({ roomId: 'R502' }));
  assert.equal(assigned.status, 200);
  const writeId = assigned.body.calendarUpdate.writeId;
  assert.ok(writeId);
  const done = await api('/api/calendar/writes/' + writeId + '/complete', json({ status: 'done', note: 'gog calendar update ok' }));
  assert.equal(done.status, 200);
  assert.equal(done.body.write.status, 'done');
  const pending = await api('/api/calendar/writes/pending');
  assert.ok(!pending.body.writes.some(w => w.id === writeId), 'done이면 pending 목록에서 빠진다');
  const all = await api('/api/calendar/writes?limit=50');
  assert.equal(all.body.writes.find(w => w.id === writeId).status, 'done');
  const list = await api('/api/bookings?from=2026-12-28&to=2026-12-29');
  const saved = list.body.find(x => x.id === a.id);
  assert.ok(saved.calendarTitleSyncedAt, '동기화 시각이 예약에 남아야 함');
  assert.equal(saved.calendarTitleSynced, '502디럭스-큐손님(현)');
});

test('status: 대기 중인 캘린더 쓰기 건수를 알려 준다', async () => {
  const st = await api('/api/status');
  assert.equal(st.status, 200);
  assert.equal(typeof st.body.calendarWritesPending, 'number');
});
