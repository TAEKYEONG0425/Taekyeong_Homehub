// 미배정 휴지통 삭제 테스트. Run: npm test
//
// 태경님 요청(2026-12-12): "미배정칸 바로 아래에는 휴지통을 놓고 미배정에 있는 예약 넣어서 삭제".
//  - DELETE /api/bookings/:id 는 **미배정(roomId 없음) · 확정** 예약만 지운다.
//    호실에 앉은 예약은 [입실 취소]로 미배정으로 뺀 뒤에 지운다(방·캘린더 제목이 엉키지 않게).
//  - 지운 기록은 status='cancelled' · deleted=true로 남긴다(캘린더 동기화가 되살리지 못하게).
//  - 연결된 구글 캘린더 일정(eventId)도 함께 지운다 — 웹훅이 없으면 pending으로 남아
//    30분 백업이 마무리한다.
// 실제 구글 캘린더는 건드리지 않는다(웹훅 없이 큐 상태만 확인).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const calwebhook = require('../lib/calwebhook');
const calsync = require('../lib/calsync');

const PORT = 3487;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-trash-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_CAL_WEBHOOK_DISABLED: '1' },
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
const bookingById = async (id) => (await api('/api/bookings')).body.find(b => b.id === id);
const writeById = async (id) => (await api('/api/calendar/writes?limit=200')).body.writes.find(w => w.id === id);

before(async () => { await startServer(); });
after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function createBooking(o) {
  const { status, body } = await api('/api/bookings', json(o));
  assert.equal(status, 201, JSON.stringify(body));
  return body;
}

// 호실에 앉힌 뒤 [입실 취소]로 미배정까지 만드는 실제 흐름
async function makeUnassigned(o) {
  const b = await createBooking(o);
  const un = await api(`/api/bookings/${b.id}/unassign-room`, json({}));
  assert.equal(un.status, 200, JSON.stringify(un.body));
  assert.equal(un.body.booking.roomId, null);
  return bookingById(b.id);
}

test('휴지통 삭제: 미배정 예약을 지우고 캘린더 일정 삭제를 큐에 넣는다', async () => {
  const b = await makeUnassigned({
    roomId: 'R301', typeId: 'DLX', channel: 'yeogi', guestName: '삭제손님',
    checkIn: '2027-07-01', checkOut: '2027-07-02',
    calendarEventId: 'ev_trash_1', calendarTitle: '301디럭스-삭제손님(때)도',
  });
  assert.equal(b.assignment, 'unassigned');

  const { status, body } = await api(`/api/bookings/${b.id}`, { method: 'DELETE' });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.deleted, true);
  assert.equal(body.bookingId, b.id);
  // 연결된 캘린더 일정도 지우는 쓰기가 만들어졌다(웹훅 없음 → pending, 30분 백업이 마무리)
  assert.ok(body.calendarUpdate && body.calendarUpdate.writeId, JSON.stringify(body.calendarUpdate));
  assert.equal(body.calendarUpdate.eventId, 'ev_trash_1');
  assert.equal(body.calendarUpdate.status, 'pending');

  // 기록은 deleted 묘비로 남는다 — 목록·집계에서 빠진다.
  const saved = await bookingById(b.id);
  assert.equal(saved.status, 'cancelled');
  assert.equal(saved.deleted, true);
  assert.equal(saved.deletedReason, 'unassigned-delete');
  const st = await api('/api/status');
  assert.equal(st.body.unassignedCount, 0, '미배정 집계에서 빠져야 함');

  // 큐: kind='delete' · eventId · action='delete'
  const w = await writeById(body.calendarUpdate.writeId);
  assert.equal(w.kind, 'delete');
  assert.equal(w.action, 'delete');
  assert.equal(w.eventId, 'ev_trash_1');
  assert.equal(w.bookingId, b.id);
  assert.equal(w.status, 'pending');
});

test('호실이 배정된 예약은 휴지통으로 지울 수 없다(먼저 입실 취소)', async () => {
  const b = await createBooking({
    roomId: 'R302', typeId: 'DLX', channel: 'cash', guestName: '배정손님',
    checkIn: '2027-07-03', checkOut: '2027-07-04',
  });
  const { status, body } = await api(`/api/bookings/${b.id}`, { method: 'DELETE' });
  assert.equal(status, 409, JSON.stringify(body));
  assert.equal(body.code, 'assigned');
  const saved = await bookingById(b.id);
  assert.equal(saved.status, 'confirmed', '지워지지 않아야 함');
  assert.equal(saved.deleted, undefined);
});

test('없는 예약·이미 지운 예약은 404', async () => {
  const none = await api('/api/bookings/B9999', { method: 'DELETE' });
  assert.equal(none.status, 404);
  const b = await makeUnassigned({
    roomId: 'R303', typeId: 'DLX', channel: 'cash', guestName: '두번손님',
    checkIn: '2027-07-05', checkOut: '2027-07-06',
  });
  assert.equal((await api(`/api/bookings/${b.id}`, { method: 'DELETE' })).status, 200);
  const again = await api(`/api/bookings/${b.id}`, { method: 'DELETE' });
  assert.equal(again.status, 404, '두 번째 삭제는 404');
});

test('캘린더 일정이 없는 예약은 로컬에서만 지운다(calendarUpdate none)', async () => {
  const b = await makeUnassigned({
    roomId: 'R305', typeId: 'MINI', channel: 'card', guestName: '로컬손님',
    checkIn: '2027-07-07', checkOut: '2027-07-08',
  });
  // makeUnassigned가 만든 'create'(수기 예약 일정 만들기) 쓰기는 pending — 삭제가 대신한다.
  const { status, body } = await api(`/api/bookings/${b.id}`, { method: 'DELETE' });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendarUpdate.status, 'none');
  const writes = (await api('/api/calendar/writes?limit=200')).body.writes.filter(w => w.bookingId === b.id);
  assert.ok(writes.every(w => w.status !== 'pending' && w.status !== 'delayed'), '남은 대기 쓰기는 없어야 함');
  assert.ok(writes.every(w => w.kind !== 'create' || w.status === 'cancelled'), '일정 만들기 쓰기는 취소돼야 함');
});

test('지운 예약은 캘린더 동기화가 되살리지 않는다(묘비)', () => {
  const state = {
    bookings: [{
      id: 'B0001', roomId: null, typeId: 'DLX', channel: 'yeogi', guestName: '삭제손님',
      checkIn: '2027-07-01', checkOut: '2027-07-02', pricePerNight: 50000, totalPrice: 50000,
      status: 'cancelled', deleted: true, deletedReason: 'unassigned-delete',
      source: 'calendar', kind: 'stay', assignment: 'unassigned',
      calendarEventId: 'ev_trash_1', calendarTitle: '디럭스-삭제손님(때)도',
    }],
    nextBooking: 2,
  };
  const report = calsync.reconcile(state, {
    events: [{ id: 'ev_trash_1', summary: '디럭스-삭제손님(때)도', start: '2027-07-01', end: '2027-07-02' }],
    window: { from: '2027-06-30', to: '2027-07-03' },
    roomTypes: [{ id: 'DLX', name: '디럭스', basePrice: 50000 }, { id: 'MINI', name: '미니룸', basePrice: 40000 }],
    rooms: [{ id: 'R301', number: '301', typeId: 'DLX' }],
  });
  assert.equal(report.created.length, 0, '다시 만들면 안 됨');
  assert.equal(report.updated.length, 0, '되살리면 안 됨');
  assert.equal(report.suppressed.length, 1);
  assert.equal(report.counts.suppressed, 1);
  assert.equal(state.bookings[0].status, 'cancelled');
  assert.equal(state.bookings[0].deleted, true);
});

test('pushWrite(delete): 이미 배포된 Apps Script의 deleteExtension으로 eventId를 지운다', async () => {
  const seen = [];
  const cfg = { enabled: true, url: 'https://script.example/exec', secret: 's' };
  const fetchImpl = async (url, init) => {
    seen.push(JSON.parse(init.body));
    return { status: 200, text: async () => JSON.stringify({ ok: true, deleted: true }) };
  };
  const r = await calwebhook.pushWrite(cfg, {
    kind: 'delete', action: 'delete', eventId: 'ev_trash_9', bookingId: 'B0042',
    date: '2027-07-01', oldSummary: '디럭스-손님(때)도',
  }, { fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].action, 'deleteExtension', '배포된 웹앱이 아는 동작 이름');
  assert.equal(seen[0].eventId, 'ev_trash_9');
  assert.equal(seen[0].key, 'B0042');
  assert.equal(seen[0].secret, 's');
});
