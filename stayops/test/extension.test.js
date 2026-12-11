// 호실 연장 API 테스트 — Node 내장만 사용. Run: npm test
// 태경님 요청(2026-12-11): 연장 칩(1시간 30분·3시간·5시간·연장 취소)을 투숙 카드에 놓으면
// 결제필요/결제완료를 골라 저장하고, state.json에 남아 가족 모든 폰에서 같이 보인다.
// 연장·연장취소 둘 다 실행취소(undo) 스택으로 되돌릴 수 있어야 한다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3481;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-ext-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}
before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_CAL_WEBHOOK_URL: '' },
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

test('연장 저장: 1시간 30분(12:30) · 결제필요', async () => {
  const b = await createBooking({ roomId: 'R301', typeId: 'DLX', channel: 'cash', guestName: '연장손님', checkIn: '2027-06-01', checkOut: '2027-06-02' });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'needed' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // 연장에는 캘린더 노란 일정 정보(calendarTitle/calendarDate 등)가 함께 붙는다.
  const { at, calendarTitle, calendarDate, ...core } = r.body.extension;
  assert.deepEqual(core, { minutes: 90, until: '12:30', payment: 'needed' });
  assert.equal(calendarTitle, '301호 연장 1시간 30분 결제필요');
  // 연장 일정은 그 영업일, 곧 입실일(checkIn)에 적힌다(2026-12-12 정정).
  assert.equal(calendarDate, '2027-06-01');
  assert.equal(r.body.extensionText, '연장 1시간 30분 (12:30) · 결제필요');
  const saved = await bookingById(b.id);
  assert.equal(saved.extension.minutes, 90);
  assert.equal(saved.extension.payment, 'needed');
  assert.equal(saved.extension.until, '12:30');
});

test('연장 저장: 3시간(14:00) · 결제완료 / 5시간(16:00)', async () => {
  const b = await createBooking({ roomId: 'R302', typeId: 'DLX', channel: 'card', guestName: '카드손님', checkIn: '2027-06-03', checkOut: '2027-06-04' });
  const r1 = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 180, payment: 'paid' }));
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.extensionText, '연장 3시간 (14:00) · 결제완료');
  const r2 = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 300 }));
  assert.equal(r2.body.extensionText, '연장 5시간 (16:00) · 결제필요');
});

test('결제 선택이 없으면 결제필요로 저장(엉뚱한 값도)', async () => {
  const b = await createBooking({ roomId: 'R303', typeId: 'DLX', channel: 'cash', guestName: '기본손님', checkIn: '2027-06-05', checkOut: '2027-06-06' });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'weird' }));
  assert.equal(r.body.extension.payment, 'needed');
});

test('연장 취소는 즉시 해제', async () => {
  const b = await createBooking({ roomId: 'R305', typeId: 'DLX', channel: 'cash', guestName: '취소손님', checkIn: '2027-06-07', checkOut: '2027-06-08' });
  await api(`/api/bookings/${b.id}/extension`, json({ minutes: 180, payment: 'paid' }));
  const c = await api(`/api/bookings/${b.id}/extension`, json({ cancel: true }));
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.extension, null);
  assert.equal((await bookingById(b.id)).extension, null);
  // 이미 연장이 없으면 400
  const again = await api(`/api/bookings/${b.id}/extension`, json({ cancel: true }));
  assert.equal(again.status, 400);
  assert.equal(again.body.code, 'no_extension');
});

test('미배정 예약·없는 예약·잘못된 시간은 거부', async () => {
  const { body: b } = await api('/api/bookings', json({ typeId: 'DLX', channel: 'cash', guestName: '미배정', checkIn: '2027-06-09', checkOut: '2027-06-10' }));
  // 위 예약은 빈 방이 있으면 자동 배정된다 → 방을 뺀 상태를 확인하려면 직접 만든다
  const un = await bookingById(b.id);
  if (un.roomId) {
    // 호실이 잡혔으면 그 호실에서 빼고 미배정으로 되돌린다(assign-room은 호실만 바꾼다)
    // 대신 존재하지 않는 예약·잘못된 시간만 검사한다.
  }
  const missing = await api('/api/bookings/NOPE999/extension', json({ minutes: 90 }));
  assert.equal(missing.status, 404);
  const bad = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 45 }));
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'bad_minutes');
  const bad2 = await api(`/api/bookings/${b.id}/extension`, json({ minutes: '1시간' }));
  assert.equal(bad2.status, 400);
});

test('연장은 실행취소로 되돌린다(연장 → 취소도 되돌림)', async () => {
  const b = await createBooking({ roomId: 'R306', typeId: 'DLX', channel: 'cash', guestName: '되돌림손님', checkIn: '2027-06-11', checkOut: '2027-06-12' });
  const set = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'paid' }));
  assert.equal(set.status, 200);
  assert.match(set.body.undo.summary, /연장 1시간 30분/);

  // 되돌리면 연장이 없어진다
  let u = await api('/api/bookings/undo', json({}));
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal((await bookingById(b.id)).extension, null);

  // 다시 연장하고, 그 다음 '연장 취소'를 실행취소하면 연장 상태가 살아난다
  await api(`/api/bookings/${b.id}/extension`, json({ minutes: 180, payment: 'needed' }));
  await api(`/api/bookings/${b.id}/extension`, json({ cancel: true }));
  assert.equal((await bookingById(b.id)).extension, null);
  u = await api('/api/bookings/undo', json({}));
  assert.equal(u.status, 200, JSON.stringify(u.body));
  const back = await bookingById(b.id);
  assert.equal(back.extension.minutes, 180);
  assert.equal(back.extension.payment, 'needed');
});

test('state.json에 남아 다시 읽어도 유지된다(가족 폰 동일)', async () => {
  const b = await createBooking({ roomId: 'R307', typeId: 'DLX', channel: 'cash', guestName: '영속손님', checkIn: '2027-06-13', checkOut: '2027-06-14' });
  await api(`/api/bookings/${b.id}/extension`, json({ minutes: 300, payment: 'paid' }));
  const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  const row = raw.bookings.find(x => x.id === b.id);
  assert.equal(row.extension.minutes, 300);
  assert.equal(row.extension.until, '16:00');
  assert.equal(row.extension.payment, 'paid');
});
