// 호실 연장 노란 일정의 **날짜** 회귀 테스트 — Node 내장만 사용. Run: npm test
// 태경님 정정(2026-12-12): 연장 일정은 퇴실일(checkOut, 토요일)이 아니라
//   그 영업일인 **입실일(checkIn, 금요일)**에 적혀야 한다.
//   "금요일 입실(12/11~12/12) 숙박을 금요일에 보며 연장하면 금요일(12/11)에 적힌다."
// 그리고 이미 토요일에 만들어 둔 연장(eventId 보유)도 '연장 취소'·'실행취소'가
//   그 eventId로 정상 삭제(action:'delete')되는지 함께 확인한다(금콩 측 확인 요청).
// 실제 구글 캘린더는 절대 건드리지 않는다 — 웹훅은 로컬 목 서버로만 보낸다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3531;
const BASE = `http://127.0.0.1:${PORT}`;
const MOCK_PORT = 3532;
const WEBHOOK_URL = `http://127.0.0.1:${MOCK_PORT}/hook`;
const SECRET = 'test-secret-ext-date';
const DELAY_MS = 200;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-extdate-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;
let mockServer;
const received = [];
let mockSeq = 0;

// 금요일 입실 → 토요일 퇴실(1박). 2027-01-08 = 금요일, 2027-01-09 = 토요일.
const FRI = '2027-01-08';
const SAT = '2027-01-09';

async function startMock() {
  mockServer = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/hook') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw); } catch (_) { body = {}; }
        received.push({ at: Date.now(), body });
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (body.secret !== SECRET) return res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
        if (body.action === 'deleteExtension') {
          // 실제 Apps Script처럼 eventId가 없으면 그 날(date) 표식으로 찾는다.
          return res.end(JSON.stringify({ ok: true, deleted: Boolean(body.eventId || body.date), eventId: body.eventId || null }));
        }
        mockSeq += 1;
        return res.end(JSON.stringify({
          ok: true,
          action: body.action || 'update',
          eventId: body.eventId || `evt-date-${mockSeq}`,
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
function startServer() {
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
  return waitUp();
}
async function stopServer() {
  if (!proc) return;
  const p = proc;
  proc = null;
  p.kill();
  await new Promise(r => p.once('exit', r));
}

before(async () => {
  await startMock();
  await startServer();
});
after(async () => {
  await stopServer();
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
const extPushes = (id, action) => received.filter(x => x.body.action === action && x.body.key === id).map(x => x.body);
async function createBooking(o) {
  const { status, body } = await api('/api/bookings', json(o));
  assert.equal(status, 201, JSON.stringify(body));
  return body;
}
async function waitFor(fn, ms = 5000) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) return null;
    await new Promise(r => setTimeout(r, 60));
  }
}

// ---- 1) 날짜: 입실일(금요일) -------------------------------------------------
test('금요일 입실(1/8~1/9) 숙박 연장은 토요일(1/9)이 아니라 금요일(1/8)에 적힌다', async () => {
  const b = await createBooking({ roomId: 'R302', typeId: 'DLX', channel: 'cash', guestName: '금요손님', checkIn: FRI, checkOut: SAT });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'needed' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // 응답·저장 모두 금요일
  assert.equal(r.body.calendar.date, FRI);
  assert.equal(r.body.extension.calendarDate, FRI);
  // 웹훅으로도 금요일로 나간다
  const sent = await waitFor(() => extPushes(b.id, 'upsertExtension')[0] || null);
  assert.ok(sent, 'upsertExtension 요청이 없음');
  assert.equal(sent.date, FRI);
  assert.equal(sent.summary, '302호 연장 1시간 30분 결제필요');
  assert.equal(sent.colorId, '5');
  const w = (await writesFor(b.id)).find(x => x.kind === 'extension' && x.action === 'upsert');
  assert.equal(w.date, FRI);
});

test('화면이 보고 있던 날(date)을 보내면 그 날에 적힌다 — 연박 중 첫날을 보고 연장', async () => {
  const b = await createBooking({ roomId: 'R303', typeId: 'DLX', channel: 'cash', guestName: '연박손님', checkIn: '2027-01-13', checkOut: '2027-01-15' });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 180, payment: 'paid', date: '2027-01-14' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.calendar.date, '2027-01-14');
  assert.equal(r.body.extension.calendarDate, '2027-01-14');
});

test('대실(체크아웃 없음)은 입실일에 적힌다', async () => {
  const b = await createBooking({ roomId: 'R305', typeId: 'DLX', channel: 'cash', guestName: '대실손님', kind: 'dayuse', checkIn: '2027-01-20', checkOut: '2027-01-20', timeRange: '10:00-14:00' });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'needed' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.calendar.date, '2027-01-20');
});

// ---- 2) 예전(토요일)에 만든 연장도 eventId로 지운다 --------------------------
test('예전에 토요일(1/9)에 만든 연장도 "연장 취소"가 그 eventId로 지운다', async () => {
  const b = await createBooking({ roomId: 'R306', typeId: 'DLX', channel: 'cash', guestName: '옛연장손님', checkIn: FRI, checkOut: SAT });
  // 예전 동작 그대로 토요일(date=checkOut)에 만든 연장 — eventId가 예약에 저장된다.
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 300, payment: 'paid', date: SAT }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.calendar.date, SAT);
  const created = await waitFor(async () => {
    const w = (await writesFor(b.id)).find(x => x.id === r.body.calendar.writeId);
    return w && w.status === 'done' ? w : null;
  });
  assert.ok(created, '옛 연장 일정 쓰기가 done이 되지 않음');
  const saved = await bookingById(b.id);
  assert.equal(saved.extension.calendarEventId, created.eventId);
  assert.equal(saved.extension.calendarDate, SAT);

  // 연장 취소 → 기존 eventId 그대로 deleteExtension
  const c = await api(`/api/bookings/${b.id}/extension`, json({ cancel: true }));
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.calendar.action, 'delete');
  const sent = await waitFor(() => extPushes(b.id, 'deleteExtension')[0] || null);
  assert.ok(sent, 'deleteExtension 요청이 없음');
  assert.equal(sent.eventId, created.eventId, '기존 eventId로 지워야 함');
  assert.equal(sent.date, SAT, '그 일정이 실제로 적힌 날(토요일)로 찾아야 함');
  const dw = await waitFor(async () => {
    const w = (await writesFor(b.id)).find(x => x.id === c.body.calendar.writeId);
    return w && w.status === 'done' ? w : null;
  });
  assert.ok(dw, '삭제 쓰기가 done이 되지 않음');
  const after = await bookingById(b.id);
  assert.equal(after.extension, null);
});

test('그 "연장 취소"를 실행취소하면 같은 eventId로 다시 살린다(새 일정을 만들지 않음)', async () => {
  const b = await createBooking({ roomId: 'R307', typeId: 'DLX', channel: 'cash', guestName: '되돌림손님', checkIn: FRI, checkOut: SAT });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 180, payment: 'needed', date: SAT }));
  const created = await waitFor(async () => {
    const w = (await writesFor(b.id)).find(x => x.id === r.body.calendar.writeId);
    return w && w.status === 'done' ? w : null;
  });
  assert.ok(created, '옛 연장 일정이 만들어지지 않음');
  await api(`/api/bookings/${b.id}/extension`, json({ cancel: true }));
  const del = await waitFor(() => extPushes(b.id, 'deleteExtension')[0] || null);
  assert.ok(del, 'deleteExtension 요청이 없음');
  assert.equal(del.eventId, created.eventId);

  const u = await api('/api/bookings/undo', json({}));
  assert.equal(u.status, 200, JSON.stringify(u.body));
  // 되돌림은 같은 eventId를 upsert로 고쳐 쓴다(새로 만들지 않는다).
  const back = await waitFor(() => extPushes(b.id, 'upsertExtension').filter(x => x.eventId === created.eventId)[0] || null);
  assert.ok(back, '같은 eventId로 되살리는 upsertExtension이 없음');
  assert.equal(back.date, SAT, '원래 적혀 있던 날(토요일)로 되살려야 함');
  const saved = await bookingById(b.id);
  assert.equal(saved.extension.minutes, 180);
  assert.equal(saved.extension.calendarEventId, created.eventId);
});

// ---- 3) eventId가 없는 옛 연장(웹훅 없이 큐에만 남은 것)도 그 날로 찾아 지운다 ----
test('eventId가 없는 옛 연장도 저장된 날(토요일)로 deleteExtension을 보낸다', async () => {
  const b = await createBooking({ roomId: 'R308', typeId: 'DLX', channel: 'cash', guestName: '무아이디손님', checkIn: FRI, checkOut: SAT });
  const r = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'needed', date: SAT }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await waitFor(async () => {
    const w = (await writesFor(b.id)).find(x => x.id === r.body.calendar.writeId);
    return w && w.status === 'done' ? w : null;
  });
  // 예전에 웹훅 없이 만들어진 연장처럼 만든다 — 예약에는 날짜만 남고 eventId는 없다.
  await stopServer();
  const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  const row = state.bookings.find(x => x.id === b.id);
  assert.ok(row && row.extension, '연장 상태가 저장되어 있어야 함');
  delete row.extension.calendarEventId;
  row.extension.calendarDate = SAT;
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');
  await startServer();

  const c = await api(`/api/bookings/${b.id}/extension`, json({ cancel: true }));
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.calendar.action, 'delete');
  const sent = await waitFor(() => extPushes(b.id, 'deleteExtension').pop() || null);
  assert.ok(sent, 'deleteExtension 요청이 없음');
  assert.equal(sent.eventId, undefined, 'eventId가 없으면 날짜로 찾아야 함');
  assert.equal(sent.date, SAT, '저장된 날(토요일)로 찾아야 함');
  const after = await bookingById(b.id);
  assert.equal(after.extension, null);
});

// ---- 4) 화면: 보고 있는 날짜를 함께 보낸다 -----------------------------------
test('화면은 연장 요청에 보고 있던 기준일(baseDate)을 함께 보낸다', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.match(app, /date: payload\.date \|\| extensionBoardDate\(b\)/, 'postExtension이 기준일을 보내지 않음');
  // 기준일이 그 예약의 숙박 기간(대실은 입실일) 밖이면 보내지 않는다.
  const src = app.slice(app.indexOf('function extensionBoardDate'), app.indexOf('async function postExtension'));
  assert.match(src, /if \(b\.kind === 'dayuse'\) return checkIn && day === checkIn \? day : null;/);
  assert.match(src, /if \(checkIn && day < checkIn\) return null;/);
  assert.match(src, /if \(checkOut && day >= checkOut\) return null;/);
});

test('extensionBoardDate: 숙박 기간 안의 날만 기준일로 쓴다', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const start = app.indexOf('function extensionBoardDate');
  const body = app.slice(start, app.indexOf('async function postExtension'));
  const make = new Function('baseDate', body + '\nreturn extensionBoardDate;');
  const b = { kind: 'stay', checkIn: FRI, checkOut: SAT };
  assert.equal(make(FRI)(b), FRI, '금요일(입실일)에 보면 금요일');
  assert.equal(make(SAT)(b), null, '토요일(퇴실일)은 숙박 기간 밖');
  assert.equal(make('2027-01-01')(b), null, '입실 전은 숙박 기간 밖');
  assert.equal(make('')(b), null, '기준일이 없으면 null(서버가 입실일로 정한다)');
  const long = { kind: 'stay', checkIn: '2027-01-13', checkOut: '2027-01-16' };
  assert.equal(make('2027-01-15')(long), '2027-01-15', '연박 중간 날도 그 날');
  const day = { kind: 'dayuse', checkIn: '2027-01-20', checkOut: '2027-01-20' };
  assert.equal(make('2027-01-20')(day), '2027-01-20');
  assert.equal(make('2027-01-21')(day), null);
});
