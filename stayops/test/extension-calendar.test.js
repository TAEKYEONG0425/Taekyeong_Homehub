// 호실 연장 → 구글 캘린더 '노란색' 일정 테스트 — Node 내장만 사용. Run: npm test
// 태경님 요구(2026-12-11, #39102): 연장을 저장하면
//   "301호 연장 1시간 30분 결제필요" 같은 노란색(colorId 5) 일정이 구글 캘린더에 적혀야 한다.
// 여기서는 실제 구글 캘린더를 절대 건드리지 않는다 — 웹훅은 로컬 목 서버로만 보낸다.
// (실제 '해밀스테이' 캘린더의 기존 연장 일정이 모두 colorId 5=Banana라 색을 5로 맞췄다.)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseCalendarTitle, isExtensionTitle } = require('../lib/calendar');
const calsync = require('../lib/calsync');

const PORT = 3491;
const BASE = `http://127.0.0.1:${PORT}`;
const MOCK_PORT = 3492;
const WEBHOOK_URL = `http://127.0.0.1:${MOCK_PORT}/hook`;
const SECRET = 'test-secret-ext-5';
const DELAY_MS = 250;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-extcal-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;
let mockServer;
const received = [];
let mockSeq = 0;

// ---- 목 Apps Script -------------------------------------------------------
async function startMock() {
  mockServer = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/hook') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw); } catch (_) { body = {}; }
        received.push(body);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (body.secret !== SECRET) return res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
        if (body.action === 'deleteExtension') {
          return res.end(JSON.stringify({ ok: true, deleted: true, eventId: body.eventId || null }));
        }
        mockSeq += 1;
        // 실제 Apps Script처럼 만들거나 고친 일정의 eventId를 돌려준다.
        return res.end(JSON.stringify({
          ok: true,
          action: body.action || 'update',
          eventId: body.eventId || `evt-ext-${mockSeq}`,
          title: body.summary || null,
          colorId: body.colorId || '5',
          created: !body.eventId,
        }));
      });
      return;
    }
    res.writeHead(404); res.end('no');
  });
  await new Promise((r) => mockServer.listen(MOCK_PORT, '127.0.0.1', r));
}

async function waitUp() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}

before(async () => {
  await startMock();
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      STATE_FILE,
      STAYOPS_CAL_WEBHOOK_URL: WEBHOOK_URL,
      STAYOPS_CAL_WEBHOOK_SECRET: SECRET,
      STAYOPS_CAL_DELAY_MS: String(DELAY_MS),
      STAYOPS_CAL_FLUSH_TICK_MS: '50',
    },
    stdio: 'pipe',
  });
  await waitUp();
});

after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); }
  if (mockServer) { await new Promise(r => mockServer.close(r)); }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const bookingById = async (id) => (await api('/api/bookings')).body.find(b => b.id === id);
const writesFor = async (id) => (await api('/api/calendar/writes?limit=300')).body.writes.filter(w => w.bookingId === id);
async function createBooking(o) {
  const { status, body } = await api('/api/bookings', json(o));
  assert.equal(status, 201, JSON.stringify(body));
  return body;
}
async function waitFor(fn, ms = 4000) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) return null;
    await new Promise(r => setTimeout(r, 60));
  }
}

// ---- 제목·색·날짜 -----------------------------------------------------------
test('연장 제목: 301호 연장 1시간 30분 결제필요 (노란색 5 · 체크아웃 당일)', async () => {
  const b = await createBooking({ roomId: 'R301', typeId: 'DLX', channel: 'cash', guestName: '김연장', checkIn: '2027-07-01', checkOut: '2027-07-02' });
  const { status, body } = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'needed' }));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendar.title, '301호 연장 1시간 30분 결제필요');
  assert.equal(body.calendar.colorId, '5');
  assert.equal(body.calendar.color, '노란색');
  assert.equal(body.calendar.date, '2027-07-02'); // 체크아웃 당일 종일 일정(태경님 2026-12-13 정정)
  assert.equal(body.calendar.action, 'upsert');
  assert.equal(body.calendar.queued, true);
  const w = (await writesFor(b.id)).find(x => x.id === body.calendar.writeId);
  assert.equal(w.kind, 'extension');
  assert.equal(w.action, 'upsert');
  assert.equal(w.colorId, '5');
  assert.equal(w.summary, '301호 연장 1시간 30분 결제필요');
  assert.equal(w.date, '2027-07-02');
  assert.equal(w.marker, `[STAYOPS_EXT:${b.id}]`);
  assert.equal(w.status, 'delayed');
});

test('연장 제목: 305호 3시간 결제완료 / 501호 5시간 결제필요', async () => {
  const b1 = await createBooking({ roomId: 'R305', typeId: 'DLX', channel: 'card', guestName: '박삼시', checkIn: '2027-07-03', checkOut: '2027-07-04' });
  const r1 = await api(`/api/bookings/${b1.id}/extension`, json({ minutes: 180, payment: 'paid' }));
  assert.equal(r1.body.calendar.title, '305호 연장 3시간 결제완료');
  const b2 = await createBooking({ roomId: 'R501', typeId: 'DLX', channel: 'cash', guestName: '이오시', checkIn: '2027-07-05', checkOut: '2027-07-06' });
  const r2 = await api(`/api/bookings/${b2.id}/extension`, json({ minutes: 300 }));
  assert.equal(r2.body.calendar.title, '501호 연장 5시간 결제필요');
});

test('date를 보내면 그 날짜로 적는다', async () => {
  const b = await createBooking({ roomId: 'R302', typeId: 'DLX', channel: 'cash', guestName: '날짜손님', checkIn: '2027-07-07', checkOut: '2027-07-08' });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'needed', date: '2027-07-07' }));
  assert.equal(r.body.calendar.date, '2027-07-07');
  assert.equal(r.body.extension.calendarDate, '2027-07-07');
});

// ---- 실행취소 --------------------------------------------------------------
test('실행취소(1분 안): 노란 일정 쓰기를 취소하고 구글에는 보내지 않는다', async () => {
  const b = await createBooking({ roomId: 'R303', typeId: 'DLX', channel: 'cash', guestName: '취소손님', checkIn: '2027-07-09', checkOut: '2027-07-10' });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 180, payment: 'needed' }));
  const wid = r.body.calendar.writeId;
  const u = await api('/api/bookings/undo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.ok(u.body.calendar.cancelled.includes(wid), JSON.stringify(u.body.calendar));
  const before = received.length;
  await new Promise(r2 => setTimeout(r2, DELAY_MS + 400));
  const w = (await writesFor(b.id)).find(x => x.id === wid);
  assert.equal(w.status, 'cancelled');
  // 연장도 되돌아가고, 웹훅으로 나간 요청이 없다.
  const saved = await bookingById(b.id);
  assert.equal(saved.extension, null);
  const extPush = received.slice(before).filter(x => x.action === 'upsertExtension' && x.key === b.id);
  assert.equal(extPush.length, 0);
});

// ---- 실제 웹훅 반영 --------------------------------------------------------
test('지연 시간이 지나면 Apps Script로 upsertExtension(colorId 5)을 보내고 eventId를 기억한다', async () => {
  const b = await createBooking({ roomId: 'R306', typeId: 'DLX', channel: 'cash', guestName: '반영손님', checkIn: '2027-07-11', checkOut: '2027-07-12' });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'needed' }));
  const wid = r.body.calendar.writeId;
  const done = await waitFor(async () => {
    const w = (await writesFor(b.id)).find(x => x.id === wid);
    return w && w.status === 'done' ? w : null;
  });
  assert.ok(done, '연장 쓰기가 done이 되지 않음');
  const sent = received.find(x => x.action === 'upsertExtension' && x.key === b.id);
  assert.ok(sent, '웹훅 요청이 없음');
  assert.equal(sent.secret, SECRET);
  assert.equal(sent.summary, '306호 연장 1시간 30분 결제필요');
  assert.equal(sent.colorId, '5');
  assert.equal(sent.date, '2027-07-12');
  const saved = await bookingById(b.id);
  assert.equal(saved.extension.calendarEventId, done.eventId);
  assert.equal(saved.extension.calendarColorId, '5');
  assert.equal(saved.extension.calendarTitle, '306호 연장 1시간 30분 결제필요');

  // 결제필요 → 결제완료: 같은 eventId를 고쳐 쓴다(새 일정을 만들지 않는다).
  const r2 = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'paid' }));
  assert.equal(r2.body.calendar.title, '306호 연장 1시간 30분 결제완료');
  const done2 = await waitFor(async () => {
    const w = (await writesFor(b.id)).find(x => x.id === r2.body.calendar.writeId);
    return w && w.status === 'done' ? w : null;
  });
  assert.ok(done2, '결제완료 쓰기가 done이 되지 않음');
  const sent2 = received.filter(x => x.action === 'upsertExtension' && x.key === b.id).pop();
  assert.equal(sent2.summary, '306호 연장 1시간 30분 결제완료');
  assert.equal(sent2.eventId, done.eventId);
});

test('연장 취소: 노란 일정을 지우는 deleteExtension을 보낸다', async () => {
  const b = await createBooking({ roomId: 'R308', typeId: 'DLX', channel: 'cash', guestName: '지움손님', checkIn: '2027-07-13', checkOut: '2027-07-14' });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 300, payment: 'paid' }));
  const created = await waitFor(async () => {
    const w = (await writesFor(b.id)).find(x => x.id === r.body.calendar.writeId);
    return w && w.status === 'done' ? w : null;
  });
  assert.ok(created, '처음 연장 일정이 만들어지지 않음');
  const c = await api(`/api/bookings/${b.id}/extension`, json({ cancel: true }));
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.calendar.action, 'delete');
  const done = await waitFor(async () => {
    const w = (await writesFor(b.id)).find(x => x.id === c.body.calendar.writeId);
    return w && w.status === 'done' ? w : null;
  });
  assert.ok(done, '삭제 쓰기가 done이 되지 않음');
  const sent = received.filter(x => x.action === 'deleteExtension' && x.key === b.id).pop();
  assert.ok(sent, 'deleteExtension 요청이 없음');
  assert.equal(sent.eventId, created.eventId);
  const saved = await bookingById(b.id);
  assert.equal(saved.extension, null);
});

test('호실을 옮기면 노란 연장 일정 제목도 새 호실로 다시 쓴다', async () => {
  const b = await createBooking({ roomId: 'R309', typeId: 'MINI', channel: 'cash', guestName: '이동손님', checkIn: '2027-07-15', checkOut: '2027-07-16' });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 180, payment: 'needed' }));
  await waitFor(async () => {
    const w = (await writesFor(b.id)).find(x => x.id === r.body.calendar.writeId);
    return w && w.status === 'done';
  });
  const mv = await api(`/api/bookings/${b.id}/assign-room`, json({ roomId: 'R507' }));
  assert.equal(mv.status, 200, JSON.stringify(mv.body));
  const moved = await waitFor(async () => {
    return (await writesFor(b.id)).find(x => x.kind === 'extension' && x.summary && x.summary.startsWith('507호'));
  });
  assert.ok(moved, '새 호실 연장 쓰기가 없음');
  assert.equal(moved.summary, '507호 연장 3시간 결제필요');
  assert.equal(moved.action, 'upsert');
});

// ---- 캘린더 → StayOps 오인 방지 -------------------------------------------
test('연장 표시 일정은 예약으로 읽지 않는다 (^000호 연장...)', () => {
  assert.equal(isExtensionTitle('301호 연장 1시간 30분 결제필요'), true);
  assert.equal(isExtensionTitle('305호 연장 3시간 결제완료'), true);
  assert.equal(isExtensionTitle('501호 연장 5시간 결제필요'), true);
  assert.equal(isExtensionTitle('508연장-1만 연장완료'), true);   // 손으로 적은 기존 표기
  assert.equal(isExtensionTitle('306-1:30 연장'), true);
  assert.equal(isExtensionTitle('307대실-우나현(연장)15-20'), false); // 진짜 대실 예약
  assert.equal(isExtensionTitle('306디럭스-이다영(때)도'), false);
  assert.equal(parseCalendarTitle('301호 연장 1시간 30분 결제필요'), null);

  const rooms = [{ id: 'R301', number: '301', typeId: 'DLX' }];
  const types = [{ id: 'DLX', name: '디럭스' }, { id: 'MINI', name: '미니룸' }];
  const n = calsync.normalizeEvent(
    { id: 'ev1', summary: '301호 연장 1시간 30분 결제필요', start: { date: '2027-07-02' }, end: { date: '2027-07-03' } },
    types, rooms,
  );
  assert.equal(n.skip, true);
  assert.match(n.reason, /연장/);
  // 진짜 예약은 그대로 읽는다.
  const ok = calsync.normalizeEvent(
    { id: 'ev2', summary: '301디럭스-김연장(때)도', start: { date: '2027-07-01' }, end: { date: '2027-07-02' } },
    types, rooms,
  );
  assert.equal(ok.skip, false);
  assert.equal(ok.guestName, '김연장');
});

test('같은 연장을 다시 저장하면 아직 안 나간 이전 쓰기는 대체(cancelled)된다', async () => {
  const b = await createBooking({ roomId: 'R502', typeId: 'DLX', channel: 'cash', guestName: '연속손님', checkIn: '2027-07-17', checkOut: '2027-07-18' });
  const r1 = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'needed' }));
  const r2 = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 300, payment: 'paid' }));
  const list = await writesFor(b.id);
  const w1 = list.find(x => x.id === r1.body.calendar.writeId);
  const w2 = list.find(x => x.id === r2.body.calendar.writeId);
  assert.equal(w1.status, 'cancelled');
  assert.match(String(w1.resultNote), /superseded/);
  assert.ok(w2);
  assert.equal(w2.summary, '502호 연장 5시간 결제완료');
});
