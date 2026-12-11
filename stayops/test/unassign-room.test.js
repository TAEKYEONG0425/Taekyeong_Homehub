// 입실 취소(방 초기화) 테스트. Run: npm test
//
// 태경님 요청(2026-12-12): 하단 연장 바의 '연장 취소' 옆에 '입실 취소' 칩을 두고,
// 투숙 중인 호실 카드에 끌어다 놓으면
//  - 그 예약의 호실을 비워(roomId=null, assignment='unassigned') 미배정으로 되돌리고
//  - 걸려 있던 연장 상태도 함께 정리하고
//  - 캘린더 제목에서 앞 호실 번호를 떼어("306디럭스-황선민(때)도" → "디럭스-황선민(때)도")
//    구글 캘린더에도 즉시 반영하며(1분 지연 없음 — 2026-12-12)
//  - 실행취소(Undo)로 호실·제목·연장이 그대로 돌아온다.
//
// 실제 구글 캘린더는 건드리지 않는다(웹훅 없이 큐 상태만 확인).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3481;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-unassign-test-'));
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
    // 지연을 주지 않는다 — 운영 기본(즉시) 그대로. 웹훅이 없으니 큐에 pending으로 남는다.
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
const bookingById = async (id) => (await api('/api/bookings')).body.find(b => b.id === id);
const writeById = async (id) => (await api('/api/calendar/writes?limit=100')).body.writes.find(w => w.id === id);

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

test('입실 취소: 호실을 비우고, 연장을 정리하고, 캘린더 제목에서 호실 번호를 뗀다', async () => {
  const b = await createBooking({
    roomId: 'R306', typeId: 'DLX', channel: 'cash', guestName: '황선민',
    checkIn: '2027-05-01', checkOut: '2027-05-03',
    calendarEventId: 'ev_unassign_1', calendarTitle: '306디럭스-황선민(현)도',
  });
  assert.equal(b.roomId, 'R306');

  // 연장이 걸린 상태를 만든다(입실 취소 때 함께 정리되는지 보기 위해)
  const ext = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'needed' }));
  assert.equal(ext.status, 200, JSON.stringify(ext.body));
  assert.ok((await bookingById(b.id)).extension, '연장이 걸려 있어야 함');

  const { status, body } = await api(`/api/bookings/${b.id}/unassign-room`, json({}));
  assert.equal(status, 200, JSON.stringify(body));
  // ① 방 초기화 + 미배정
  assert.equal(body.booking.roomId, null);
  assert.equal(body.booking.assignment, 'unassigned');
  assert.equal(body.fromRoomId, 'R306');
  const saved = await bookingById(b.id);
  assert.equal(saved.roomId, null);
  assert.equal(saved.assignment, 'unassigned');
  // ② 연장 정리
  assert.equal(body.booking.extension, null);
  assert.equal(body.extensionRemoved, true);
  assert.equal(body.extensionCalendar.action, 'delete');
  // ③ 캘린더 제목: 앞 호실 번호만 떼고 나머지는 그대로
  assert.equal(body.calendarTitle, '디럭스-황선민(현)도');
  assert.equal(saved.calendarTitle, '디럭스-황선민(현)도');
  // ④ 즉시 제목 쓰기를 시도한다 — 이 테스트는 캘린더 웹훅 없이 돌기 때문에 pending(30분 백업 대기)
  assert.equal(body.calendarUpdate.status, 'pending');
  assert.match(body.calendarUpdate.note, /30분 백업/);
  const w = await writeById(body.calendarUpdate.writeId);
  assert.equal(w.oldSummary, '306디럭스-황선민(현)도');
  assert.equal(w.newSummary, '디럭스-황선민(현)도');
  assert.equal(w.reason, 'unassign-room');
  assert.equal(w.status, 'pending');
  // ⑤ 실행취소 스택에 쌓인다
  assert.match(body.undo.summary, /입실 취소/);
});

test('입실 취소 실행취소 → 호실·제목·연장이 그대로 돌아오고 대기 쓰기는 취소된다', async () => {
  const b = await createBooking({
    roomId: 'R307', typeId: 'DLX', channel: 'card', guestName: '김카드',
    checkIn: '2027-05-05', checkOut: '2027-05-06',
    calendarEventId: 'ev_unassign_2', calendarTitle: '307디럭스-김카드(카)차',
  });
  await api(`/api/bookings/${b.id}/extension`, json({ minutes: 180, payment: 'paid' }));
  const un = await api(`/api/bookings/${b.id}/unassign-room`, json({}));
  assert.equal(un.status, 200, JSON.stringify(un.body));
  assert.equal((await bookingById(b.id)).roomId, null);

  const undo = await api('/api/bookings/undo', json({}));
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  const back = await bookingById(b.id);
  assert.equal(back.roomId, 'R307');
  assert.equal(back.assignment, 'assigned');
  assert.equal(back.calendarTitle, '307디럭스-김카드(카)차');
  assert.ok(back.extension, '걸려 있던 연장도 되돌아와야 함');
  // 입실 취소가 만든 대기 쓰기는 구글에 가지 않도록 취소된다
  const w = await writeById(un.body.calendarUpdate.writeId);
  assert.equal(w.status, 'cancelled');
  const extW = await writeById(un.body.extensionCalendar.writeId);
  assert.equal(extW.status, 'cancelled');
});

test('대실 예약도 입실 취소할 수 있다 (대실 시간은 그대로 둔다)', async () => {
  const b = await createBooking({
    roomId: 'R308', channel: 'cash', guestName: '전혜수', kind: 'dayuse',
    checkIn: '2027-05-07', checkOut: '2027-05-07',
    timeRange: { startHour: 15, endHour: 20 },
    calendarEventId: 'ev_unassign_3', calendarTitle: '308대실-전혜수(현)도 15-20',
  });
  const { status, body } = await api(`/api/bookings/${b.id}/unassign-room`, json({}));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendarTitle, '대실-전혜수(현)도 15-20');
  assert.equal(body.extensionRemoved, false);
  assert.equal(body.extensionCalendar, null);
});

test('캘린더 제목이 없는 수기 예약은 미배정 제목을 새로 만든다', async () => {
  const b = await createBooking({
    roomId: 'R309', typeId: 'MINI', channel: 'card', guestName: '수기손님',
    checkIn: '2027-05-09', checkOut: '2027-05-10', transport: 'walk',
  });
  const { status, body } = await api(`/api/bookings/${b.id}/unassign-room`, json({}));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendarTitle, '미니-수기손님(카)도');
});

test('이미 미배정이거나 취소된 예약은 입실 취소할 수 없다', async () => {
  // 한 번 입실 취소한 예약은 이미 미배정 — 두 번 누르면 거절
  const a = await createBooking({
    roomId: 'R505', typeId: 'DLX', channel: 'cash', guestName: '미배정손님',
    checkIn: '2027-05-11', checkOut: '2027-05-12',
  });
  const first = await api(`/api/bookings/${a.id}/unassign-room`, json({}));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const already = await api(`/api/bookings/${a.id}/unassign-room`, json({}));
  assert.equal(already.status, 409, JSON.stringify(already.body));
  assert.equal(already.body.code, 'already_unassigned');

  const c = await createBooking({
    roomId: 'R302', typeId: 'DLX', channel: 'cash', guestName: '취소손님',
    checkIn: '2027-05-13', checkOut: '2027-05-14',
  });
  await api(`/api/bookings/${c.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'cancelled' }) });
  const cancelled = await api(`/api/bookings/${c.id}/unassign-room`, json({}));
  assert.equal(cancelled.status, 409, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.code, 'not_confirmed');
});
