// StayOps — 구글 캘린더 '즉시 반영' + 수기 예약 일정 만들기 테스트. Run: npm test
//
// 태경님 요청(2026-12-12):
//  1) 1분 지연을 없앤다 — + 예약 추가·방 배정·방 이동·맞바꾸기·입실 취소·연장·실행취소가
//     **모두 즉시** 구글 캘린더에 반영된다. 이미 반영된 변경의 실행취소는 되돌림을 즉시 보낸다.
//  2) + 예약 추가(POST /api/bookings)는 해밀스테이 캘린더에 종일 일정을 바로 만들고,
//     돌려받은 eventId를 예약에 저장해 이후 방 이동·연장·입실 취소도 같은 일정을 고친다.
//
// 실제 구글 캘린더는 절대 건드리지 않는다 — 웹훅은 로컬 목 서버(Apps Script 대역)로만 보낸다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3511;
const BASE = `http://127.0.0.1:${PORT}`;
const MOCK_PORT = 3512;
const WEBHOOK_URL = `http://127.0.0.1:${MOCK_PORT}/hook`;
const SECRET = 'instant-test-secret';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-instant-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;
let mockServer;
const received = [];
let mockMode = 'ok'; // ok | fail
let mockSeq = 0;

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
        if (mockMode === 'fail') return res.end(JSON.stringify({ ok: false, error: 'event_not_found' }));
        if (body.secret !== SECRET) return res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
        if (mockMode === 'no_id' && body.action === 'create') {
          // 옛 Apps Script처럼 {ok:true}만 돌려주고 eventId를 안 주는 경우
          return res.end(JSON.stringify({ ok: true }));
        }
        mockSeq += 1;
        // 실제 Apps Script처럼 만든/고친 일정의 eventId를 돌려준다.
        return res.end(JSON.stringify({
          ok: true,
          action: body.action || 'update',
          eventId: body.eventId || `evt-instant-${mockSeq}`,
          title: body.summary || body.newSummary || null,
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
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 아직 */ }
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
      // 지연을 일부러 주지 않는다 — 운영 기본(즉시) 그대로 돈다.
    },
    stdio: 'pipe',
  });
  await waitUp();
});

after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); }
  if (mockServer) await new Promise(r => mockServer.close(r));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const bookingById = async (id) => (await api('/api/bookings')).body.find(b => b.id === id);
const writeById = async (id) => (await api('/api/calendar/writes?limit=300')).body.writes.find(w => w.id === id);
const created = () => received.filter(x => x.action === 'create');
const updates = () => received.filter(x => !x.action);

async function createBooking(o) {
  const { status, body } = await api('/api/bookings', json(o));
  assert.equal(status, 201, JSON.stringify(body));
  return body;
}

// ---- 0) 설정: 지연 0(즉시) ----
test('서버 기본값은 지연 0ms — status의 calendarDelaySec 0 · calendarMode instant', async () => {
  const st = await api('/api/status');
  assert.equal(st.body.calendarDelaySec, 0);
  assert.equal(st.body.calendarMode, 'instant');
});

// ---- 1) + 예약 추가 → 캘린더에 새 종일 일정 ----
test('+ 예약 추가: 즉시 캘린더에 종일 일정을 만들고 eventId를 예약에 저장한다', async () => {
  received.length = 0;
  const b = await createBooking({
    roomId: 'R305', typeId: 'DLX', channel: 'cash', guestName: '김수기',
    checkIn: '2027-08-01', checkOut: '2027-08-03', pricePerNight: 85000,
  });
  // 예약 응답에 캘린더 결과가 함께 온다 — 큐에만 쌓이지 않고 이 요청 안에서 보냈다.
  assert.equal(b.calendarCreate.status, 'sent', JSON.stringify(b.calendarCreate));
  assert.ok(b.calendarCreate.eventId, 'eventId를 돌려받아야 함');
  assert.equal(b.calendarEventId, b.calendarCreate.eventId, '예약의 calendarEventId에 즉시 저장');
  assert.equal(b.calendarCreate.title, '305디럭스-김수기(현)');
  assert.equal(b.calendarCreate.date, '2027-08-01');
  assert.equal(b.calendarCreate.endDate, '2027-08-03');
  assert.equal(b.calendarCreate.allDay, true);
  // 실제 요청 본문 — Apps Script create 계약
  const req = created().find(x => x.summary === '305디럭스-김수기(현)');
  assert.ok(req, 'create 요청이 있어야 함');
  assert.equal(req.secret, SECRET);
  assert.equal(req.allDay, true);
  assert.equal(req.date, '2027-08-01');
  assert.equal(req.endDate, '2027-08-03');
  assert.match(String(req.description), new RegExp(`\\[STAYOPS_BOOKING:${b.id}\\]`));
  assert.equal(req.key, b.id, 'Apps Script가 같은 예약의 중복 생성을 막도록 key를 함께 보낸다');
  // 저장된 예약에도 eventId가 남아 이후 변경이 같은 일정을 고친다
  const saved = await bookingById(b.id);
  assert.equal(saved.calendarEventId, b.calendarCreate.eventId);
  assert.equal(saved.calendarTitle, '305디럭스-김수기(현)');
  const w = await writeById(b.calendarCreate.writeId);
  assert.equal(w.kind, 'create');
  assert.equal(w.status, 'done');
});

test('카드 예약은 (카)로, 대실은 체크인 하루 종일 일정으로 만든다', async () => {
  received.length = 0;
  // 미니룸 2실(309·509)을 먼저 채워 두면 카드 예약은 미배정(호실 없음) 제목이 된다.
  await createBooking({ typeId: 'MINI', channel: 'cash', guestName: '선점1', checkIn: '2027-08-05', checkOut: '2027-08-06' });
  await createBooking({ typeId: 'MINI', channel: 'cash', guestName: '선점2', checkIn: '2027-08-05', checkOut: '2027-08-06' });
  const card = await createBooking({
    typeId: 'MINI', channel: 'card', guestName: '박카드',
    checkIn: '2027-08-05', checkOut: '2027-08-06',
  });
  assert.equal(card.assignment, 'unassigned');
  assert.equal(card.calendarTitle, '미니-박카드(카)'); // 호실 미지정(미배정) 제목
  const day = await createBooking({
    typeId: null, kind: 'dayuse', channel: 'cash', guestName: '이대실',
    checkIn: '2027-08-07', checkOut: '2027-08-07', timeRange: { startHour: 15, endHour: 20 },
  });
  assert.equal(day.calendarCreate.date, '2027-08-07');
  assert.equal(day.calendarCreate.endDate, '2027-08-08', '대실은 체크인 하루 종일');
  const titles = created().map(x => x.summary);
  assert.ok(titles.includes('미니-박카드(카)'), titles.join(' / '));
  assert.ok(titles.includes('301대실-이대실(현) 15-20'), titles.join(' / '));
});

// ---- 2) 방 배정·이동·맞바꾸기·입실취소·연장 = 즉시 ----
test('방 배정은 응답을 돌려주기 전에 이미 구글 캘린더에 반영된다 (1분 대기 없음)', async () => {
  received.length = 0;
  const b = await createBooking({
    roomId: 'R306', typeId: 'DLX', channel: 'naver', guestName: '배정손님',
    checkIn: '2027-08-10', checkOut: '2027-08-11',
  });
  received.length = 0; // 예약 추가(create) 요청은 빼고 본다
  const { status, body } = await api(`/api/bookings/${b.id}/assign-room`, json({ roomId: 'R307' }));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendarTitle, '307디럭스-배정손님(네)');
  assert.equal(body.calendarUpdate.status, 'sent');
  assert.ok(body.calendarUpdate.sentAt, '반영 시각이 남아야 함');
  assert.equal(body.calendarUpdate.delaySec, 0);
  // 응답 시점에 목 서버가 이미 새 제목을 받아 두었다
  const sent = updates().find(x => x.eventId === b.calendarEventId);
  assert.ok(sent, 'assign-room 웹훅이 응답 전에 나가야 함');
  assert.equal(sent.newSummary, '307디럭스-배정손님(네)');
  const w = await writeById(body.calendarUpdate.writeId);
  assert.equal(w.status, 'done');
  assert.equal(w.delayMs, 0);
});

test('맞바꾸기는 두 일정 모두 즉시 반영된다', async () => {
  const a = await createBooking({ roomId: 'R501', typeId: 'DLX', channel: 'yeogi', guestName: '갑', checkIn: '2027-08-12', checkOut: '2027-08-13' });
  const b = await createBooking({ roomId: 'R502', typeId: 'DLX', channel: 'agoda', guestName: '을', checkIn: '2027-08-12', checkOut: '2027-08-13' });
  received.length = 0;
  const { status, body } = await api('/api/bookings/swap-rooms', json({ bookingIdA: a.id, bookingIdB: b.id }));
  assert.equal(status, 200, JSON.stringify(body));
  assert.ok(body.calendarWrites.every(w => w.calendarStatus === 'sent' && w.status === 'done'), JSON.stringify(body.calendarWrites));
  const got = updates().map(x => x.eventId);
  assert.ok(got.includes(a.calendarEventId) && got.includes(b.calendarEventId), got.join(','));
});

test('입실 취소는 호실 번호를 뗀 제목을 즉시 보낸다', async () => {
  const b = await createBooking({
    roomId: 'R508', typeId: 'DLX', channel: 'cash', guestName: '취소손님',
    checkIn: '2027-08-14', checkOut: '2027-08-15',
  });
  received.length = 0;
  const { status, body } = await api(`/api/bookings/${b.id}/unassign-room`, json({}));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendarTitle, '디럭스-취소손님(현)');
  assert.equal(body.calendarUpdate.status, 'sent');
  const sent = updates().find(x => x.eventId === b.calendarEventId);
  assert.ok(sent, '입실 취소 웹훅이 즉시 나가야 함');
  assert.equal(sent.newSummary, '디럭스-취소손님(현)');
});

test('연장은 노란 일정(colorId 5)을 즉시 만들고 eventId를 기억한다', async () => {
  const b = await createBooking({
    roomId: 'R509', typeId: 'MINI', channel: 'card', guestName: '연장손님',
    checkIn: '2027-08-16', checkOut: '2027-08-17',
  });
  received.length = 0;
  const { status, body } = await api(`/api/bookings/${b.id}/extension`, json({ minutes: 90, payment: 'needed' }));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendar.status, 'sent');
  assert.equal(body.calendar.title, '509호 연장 1시간 30분 결제필요');
  const sent = received.find(x => x.action === 'upsertExtension');
  assert.ok(sent, 'upsertExtension이 즉시 나가야 함');
  assert.equal(sent.colorId, '5');
  assert.equal(sent.date, '2027-08-17'); // 연장 일정은 체크아웃 당일(태경님 2026-12-13 정정)
  const saved = await bookingById(b.id);
  assert.equal(saved.extension.calendarEventId, sent.eventId || body.calendar.eventId);
  assert.ok(saved.extension.calendarEventId, '연장 일정 eventId가 저장돼야 함');
});

// ---- 3) 실행취소 — 이미 반영된 변경도 즉시 원복 ----
test('이미 반영된 배정의 실행취소는 되돌림 제목을 즉시 보낸다', async () => {
  const b = await createBooking({
    roomId: 'R503', typeId: 'DLX', channel: 'kkulstay', guestName: '원복손님',
    checkIn: '2027-08-18', checkOut: '2027-08-19',
  });
  const assigned = await api(`/api/bookings/${b.id}/assign-room`, json({ roomId: 'R505' }));
  assert.equal(assigned.body.calendarUpdate.status, 'sent');
  received.length = 0;
  const undo = await api('/api/bookings/undo', json({}));
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(undo.body.calendar.cancelled.length, 0, '이미 반영됐으므로 취소할 대기 쓰기는 없다');
  assert.equal(undo.body.calendar.reverts.length, 1);
  assert.match(undo.body.calendar.note, /즉시 원래대로 되돌렸습니다/);
  // 되돌림 요청도 응답 전에 이미 나갔다
  const revert = updates().find(x => x.eventId === b.calendarEventId && x.newSummary === '503디럭스-원복손님(꿀)');
  assert.ok(revert, '되돌림 웹훅이 즉시 나가야 함');
  const back = await bookingById(b.id);
  assert.equal(back.roomId, 'R503');
  assert.equal(back.calendarTitle, '503디럭스-원복손님(꿀)');
});

// ---- 4) 실패는 pending으로 남겨 백업이 마무리 ----
test('웹훅이 실패하면 pending으로 남겨 30분 백업에 맡긴다 (숨기지 않는다)', async () => {
  const b = await createBooking({
    roomId: 'R506', typeId: 'DLX', channel: 'cash', guestName: '실패손님',
    checkIn: '2027-08-20', checkOut: '2027-08-21',
  });
  mockMode = 'fail';
  const { status, body } = await api(`/api/bookings/${b.id}/assign-room`, json({ roomId: 'R507' }));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendarUpdate.status, 'pending');
  assert.match(body.calendarUpdate.note, /30분 백업/);
  const w = await writeById(body.calendarUpdate.writeId);
  assert.equal(w.status, 'pending');
  assert.equal(w.lastError, 'event_not_found');
  mockMode = 'ok';
});

// ---- 5) 옛 Apps Script(eventId를 안 돌려줌) — 성공으로 속지 않는다 ----
test('create 응답에 eventId가 없으면 pending으로 남긴다 (옛 Apps Script)', async () => {
  mockMode = 'no_id';
  const b = await createBooking({
    roomId: 'R508', typeId: 'DLX', channel: 'cash', guestName: '옛스크립트',
    checkIn: '2027-08-22', checkOut: '2027-08-23',
  });
  assert.equal(b.calendarCreate.status, 'pending', JSON.stringify(b.calendarCreate));
  assert.equal(b.calendarEventId, null, 'eventId를 못 받았으니 비워 둔다');
  const w = await writeById(b.calendarCreate.writeId);
  assert.equal(w.status, 'pending');
  assert.equal(w.lastError, 'no_event_id');
  mockMode = 'ok';
});

// ---- 6) 입구 검증·중복 방지 ----
test('예약 추가: 달력에 없는 날짜(2027-02-30)는 400 bad_date로 막는다', async () => {
  const bad = await api('/api/bookings', json({
    roomId: 'R301', typeId: 'DLX', channel: 'cash', guestName: '날짜오류',
    checkIn: '2027-02-30', checkOut: '2027-03-02',
  }));
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
  assert.equal(bad.body.code, 'bad_date');
  // 시각이 붙은 날짜(ISO)는 날짜만 잘라 저장한다 — 만들 때는 받아 준다.
  const isoCheckIn = await api('/api/bookings', json({
    roomId: 'R302', typeId: 'DLX', channel: 'cash', guestName: '날짜시각',
    checkIn: '2027-03-01T15:00:00', checkOut: '2027-03-02',
  }));
  assert.equal(isoCheckIn.status, 201, JSON.stringify(isoCheckIn.body));
  assert.equal(isoCheckIn.body.checkIn, '2027-03-01', '시각은 떼고 날짜만 저장');
  // 목 서버로 create가 나가지 않았다(잘못된 날짜)
  assert.equal(received.filter(x => x.summary && x.summary.includes('날짜오류')).length, 0);
});

test('생성 응답이 늦어 eventId가 비어도, 표식([STAYOPS_BOOKING]) 일정이 먼저 보이면 연결만 한다(중복 생성 금지)', async () => {
  mockMode = 'no_id';
  const b = await createBooking({
    roomId: 'R305', typeId: 'DLX', channel: 'cash', guestName: '늦은일정',
    checkIn: '2027-09-01', checkOut: '2027-09-02',
  });
  assert.equal(b.calendarEventId, null, '응답에 eventId가 없어 비어 있음');
  mockMode = 'ok';
  const r = await fetch(BASE + '/api/calendar/webhook-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Stayops-Cal-Secret': SECRET },
    body: JSON.stringify({
      mode: 'changes',
      window: { from: '2027-09-01', to: '2027-09-03' },
      events: [{
        id: 'evt-late-1', summary: '305디럭스-늦은일정(현)',
        start: '2027-09-01', end: '2027-09-02',
        description: `[STAYOPS_BOOKING:${b.id}]`,
      }],
    }),
  });
  const body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.equal(body.counts.created, 0, '같은 예약을 또 만들면 안 됨');
  assert.equal(body.counts.linked, 1);
  assert.equal(body.linked[0].id, b.id);
  const saved = await bookingById(b.id);
  assert.equal(saved.calendarEventId, 'evt-late-1', '늦게 도착한 일정만 연결');
  const sameGuest = (await api('/api/bookings?from=2027-08-31&to=2027-09-03')).body
    .filter(x => x.guestName === '늦은일정' && x.status === 'confirmed');
  assert.equal(sameGuest.length, 1, '중복 예약이 생기면 안 됨');
});
