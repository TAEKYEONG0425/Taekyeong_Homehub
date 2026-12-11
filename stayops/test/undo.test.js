// 실행취소(Undo) + 구글 캘린더 1분 지연 반영 테스트. Run: npm test
//
// 태경님 요청(2026-12-11):
//  - 방 배정·이동·맞바꾸기·연쇄이동은 ▶ 실행취소로 즉시 원상 복구
//  - 캘린더 반영은 1분 뒤. 그 전에 실행취소하면 대기 쓰기는 cancelled(구글에 안 감)
//  - 이미 1분이 지나 반영된 뒤 실행취소하면 되돌림 쓰기를 다시 1분 지연 큐에 넣는다
//
// 실제 구글 캘린더는 절대 건드리지 않는다 — 웹훅은 로컬 목 서버로만 보낸다.
// 지연 시간은 STAYOPS_CAL_DELAY_MS로 짧게(300ms) 줄여 검증한다(운영 기본 60초).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3476;
const BASE = `http://127.0.0.1:${PORT}`;
const MOCK_PORT = 3478;
const WEBHOOK_URL = `http://127.0.0.1:${MOCK_PORT}/hook`;
const SECRET = 'undo-test-secret';
const DELAY_MS = 1200;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-undo-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;
let mockServer;
const received = [];

async function startMock() {
  mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch (_) { body = {}; }
      received.push(body);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: true, eventId: body.eventId, title: body.newSummary }));
    });
  });
  await new Promise(r => mockServer.listen(MOCK_PORT, '127.0.0.1', r));
}
async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), STATE_FILE,
      STAYOPS_CAL_WEBHOOK_URL: WEBHOOK_URL, STAYOPS_CAL_WEBHOOK_SECRET: SECRET,
      STAYOPS_CAL_DELAY_MS: String(DELAY_MS), STAYOPS_CAL_FLUSH_TICK_MS: '40',
    },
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
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 4000, step = 50) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(step);
  }
  return null;
}
const bookingById = async (id) => (await api('/api/bookings')).body.find(b => b.id === id);
const writeById = async (id) => (await api('/api/calendar/writes?limit=100')).body.writes.find(w => w.id === id);

before(async () => { await startMock(); await startServer(); });
after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); }
  if (mockServer) await new Promise(r => mockServer.close(r));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function createBooking(o) {
  const { status, body } = await api('/api/bookings', json(o));
  assert.equal(status, 201, JSON.stringify(body));
  return body;
}

test('배정 직후에는 캘린더로 보내지 않고 1분 지연 큐에 둔다', async () => {
  received.length = 0;
  const b = await createBooking({
    roomId: 'R501', typeId: 'DLX', channel: 'yeogi', guestName: '지연손님',
    checkIn: '2027-04-01', checkOut: '2027-04-02',
    calendarEventId: 'ev_delay_1', calendarTitle: '501디럭스-지연손님(때)도',
  });
  const { status, body } = await api(`/api/bookings/${b.id}/assign-room`, json({ roomId: 'R502' }));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendarUpdate.status, 'delayed');
  assert.equal(body.calendarUpdate.delaySec, Math.round(DELAY_MS / 1000));
  assert.ok(body.calendarUpdate.scheduledAt, 'scheduledAt이 있어야 한다');
  const w = await writeById(body.calendarUpdate.writeId);
  assert.equal(w.status, 'delayed');
  assert.equal(w.oldSummary, '501디럭스-지연손님(때)도');
  assert.equal(w.newSummary, '502디럭스-지연손님(때)도');
  // 아직 지연 시간 전 → 웹훅 호출 없음
  assert.equal(received.filter(x => x.eventId === 'ev_delay_1').length, 0);
  // 지연 시간이 지나면 자동으로 나간다
  const sent = await waitFor(() => received.find(x => x.eventId === 'ev_delay_1'));
  assert.ok(sent, '지연 뒤 웹훅이 나가야 한다');
  assert.equal(sent.newSummary, '502디럭스-지연손님(때)도');
  const done = await waitFor(async () => {
    const x = await writeById(body.calendarUpdate.writeId);
    return x && x.status === 'done' ? x : null;
  });
  assert.ok(done, '웹훅 성공이면 done');
});

test('1분 안에 실행취소 → 호실 원복 + 대기 쓰기 취소(구글에는 아예 안 감)', async () => {
  received.length = 0;
  const b = await createBooking({
    roomId: 'R503', typeId: 'DLX', channel: 'agoda', guestName: '취소손님',
    checkIn: '2027-04-03', checkOut: '2027-04-04',
    calendarEventId: 'ev_undo_1', calendarTitle: '503디럭스-취소손님(아)도',
  });
  const assigned = await api(`/api/bookings/${b.id}/assign-room`, json({ roomId: 'R505' }));
  assert.equal(assigned.body.calendarUpdate.status, 'delayed');
  assert.equal((await bookingById(b.id)).roomId, 'R505');

  const st = await api('/api/bookings/undo');
  assert.ok(st.body.count >= 1);
  assert.match(st.body.last.summary, /이동|배정/);

  const undo = await api('/api/bookings/undo', json({}));
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(undo.body.calendar.cancelled.length, 1);
  assert.equal(undo.body.remaining, st.body.count - 1);
  // 호실·제목이 배정 전으로 돌아간다
  const back = await bookingById(b.id);
  assert.equal(back.roomId, 'R503');
  assert.equal(back.calendarTitle, '503디럭스-취소손님(아)도');
  const w = await writeById(assigned.body.calendarUpdate.writeId);
  assert.equal(w.status, 'cancelled');
  // 지연 시간이 지나도 구글(목 웹훅)에는 가지 않는다
  await sleep(DELAY_MS + 250);
  assert.equal(received.filter(x => x.eventId === 'ev_undo_1').length, 0, '취소된 쓰기는 전송되지 않아야 한다');
});

test('이미 반영된 뒤 실행취소 → 되돌림 쓰기를 다시 1분 지연 큐에 넣는다', async () => {
  received.length = 0;
  const b = await createBooking({
    roomId: 'R506', typeId: 'DLX', channel: 'naver', guestName: '원복손님',
    checkIn: '2027-04-05', checkOut: '2027-04-06',
    calendarEventId: 'ev_undo_2', calendarTitle: '506디럭스-원복손님(네)도',
  });
  const assigned = await api(`/api/bookings/${b.id}/assign-room`, json({ roomId: 'R507' }));
  const wid = assigned.body.calendarUpdate.writeId;
  // 먼저 실제 반영(done)될 때까지 기다린다
  const done = await waitFor(async () => {
    const x = await writeById(wid);
    return x && x.status === 'done' ? x : null;
  });
  assert.ok(done, '먼저 구글에 반영되어야 한다');
  assert.equal(received.filter(x => x.eventId === 'ev_undo_2').length, 1);

  const undo = await api('/api/bookings/undo', json({}));
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(undo.body.calendar.cancelled.length, 0);
  assert.equal(undo.body.calendar.reverts.length, 1, '원복 쓰기가 큐에 들어가야 한다');
  assert.match(undo.body.calendar.note, /되돌립니다/);
  const back = await bookingById(b.id);
  assert.equal(back.roomId, 'R506');
  // 원복 쓰기도 1분 지연 → 시간이 지나면 옛 제목으로 되돌린다
  const revert = await waitFor(() => received.filter(x => x.eventId === 'ev_undo_2' && x.newSummary === '506디럭스-원복손님(네)도')[0]);
  assert.ok(revert, '원복 웹훅이 나가야 한다');
});

test('맞바꾸기 실행취소는 두 방을 함께 되돌리고 대기 쓰기 2건을 취소한다', async () => {
  received.length = 0;
  const a = await createBooking({
    roomId: 'R301', typeId: 'DLX', channel: 'manual', guestName: '갑',
    checkIn: '2027-04-07', checkOut: '2027-04-08', calendarEventId: 'ev_swap_u_a', calendarTitle: '301디럭스-갑(현)',
  });
  const b = await createBooking({
    roomId: 'R302', typeId: 'DLX', channel: 'manual', guestName: '을',
    checkIn: '2027-04-07', checkOut: '2027-04-08', calendarEventId: 'ev_swap_u_b', calendarTitle: '302디럭스-을(현)',
  });
  const sw = await api('/api/bookings/swap-rooms', json({ bookingIdA: a.id, bookingIdB: b.id }));
  assert.equal(sw.status, 200, JSON.stringify(sw.body));
  assert.equal(sw.body.calendarWrites.every(w => w.status === 'delayed'), true);

  const undo = await api('/api/bookings/undo', json({}));
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(undo.body.calendar.cancelled.length, 2);
  assert.equal((await bookingById(a.id)).roomId, 'R301');
  assert.equal((await bookingById(b.id)).roomId, 'R302');
  assert.equal((await bookingById(a.id)).calendarTitle, '301디럭스-갑(현)');
  await sleep(DELAY_MS + 200);
  assert.equal(received.filter(x => x.eventId === 'ev_swap_u_a' || x.eventId === 'ev_swap_u_b').length, 0);
});

test('연쇄이동(연박 배정)도 한 번에 되돌린다', async () => {
  received.length = 0;
  // 2027-05-01~02 1박 손님이 302호에 있고, 그 방에 2박 연박을 넣으면 1박 손님이 501~508로 밀린다.
  const one = await createBooking({
    roomId: 'R302', typeId: 'DLX', channel: 'manual', guestName: '일박손님',
    checkIn: '2027-05-01', checkOut: '2027-05-02',
  });
  // 호실이 없는 캘린더 제목 → 미배정 예약으로 들어온다(실제 흐름과 같게)
  const imp = await api('/api/import/calendar', json({
    events: [{ id: 'ev-undo-long', title: '디럭스-연박손님(현)', start: '2027-05-01', end: '2027-05-03' }],
  }));
  assert.equal(imp.status, 200, JSON.stringify(imp.body));
  const long = imp.body.bookings[0];
  assert.equal(long.assignment, 'unassigned');
  const res = await api(`/api/bookings/${long.id}/assign-room`, json({ roomId: 'R302' }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.movedStays.length, 1);
  const moved = res.body.movedStays[0];
  assert.equal((await bookingById(one.id)).roomId, moved.to);

  const undo = await api('/api/bookings/undo', json({}));
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(undo.body.restored.length, 2, '연박 + 밀린 1박 손님 모두 되돌린다');
  const backOne = await bookingById(one.id);
  assert.equal(backOne.roomId, 'R302');
  const backLong = await bookingById(long.id);
  assert.equal(backLong.roomId, null);
  assert.equal(backLong.assignment, 'unassigned');
});

test('되돌릴 내역이 없으면 409 (스택을 다 비운 뒤)', async () => {
  for (let i = 0; i < 30; i++) {
    const st = await api('/api/bookings/undo');
    if (!st.body.count) break;
    const r = await api('/api/bookings/undo', json({}));
    if (r.status !== 200) break; // 충돌이면 더 되돌리지 않는다
  }
  const st = await api('/api/bookings/undo');
  if (st.body.count === 0) {
    const none = await api('/api/bookings/undo', json({}));
    assert.equal(none.status, 409);
    assert.equal(none.body.code, 'no_undo');
  }
});

test('status: 캘린더 지연 건수와 실행취소 건수를 알려 준다', async () => {
  const st = await api('/api/status');
  assert.equal(typeof st.body.calendarWritesDelayed, 'number');
  assert.equal(typeof st.body.undoCount, 'number');
  assert.equal(st.body.calendarDelaySec, Math.round(DELAY_MS / 1000));
});
