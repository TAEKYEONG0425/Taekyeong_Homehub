// StayOps — 실시간 구글 캘린더 웹훅(Apps Script) + 제목 호실만 교체 테스트.
// Node 내장만 사용. 실제 구글 캘린더·운영 data/state.json은 절대 건드리지 않는다:
//  - 웹훅은 로컬 목 서버로만 보낸다.
//  - 서버는 임시 STATE_FILE로 띄운다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const calwebhook = require('../lib/calwebhook');
const { replaceRoomNumber, titleForRoom, buildCalendarTitle } = require('../lib/calendar');

const PORT = 3466;
const BASE = `http://127.0.0.1:${PORT}`;
const MOCK_PORT = 3471;
const WEBHOOK_URL = `http://127.0.0.1:${MOCK_PORT}/hook`;
const SECRET = 'test-secret-123';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-calwebhook-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;
let mockServer;
const received = [];
let mockMode = 'ok'; // ok | not_found | html500

// ---- 목 Apps Script 서버 -------------------------------------------------
// 실제 Apps Script처럼 POST → 302(googleusercontent) → GET 결과 형태도 재현한다.
async function startMock() {
  mockServer = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/hook') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw); } catch (_) { body = {}; }
        received.push({ url: req.url, body });
        if (mockMode === 'redirect') {
          res.writeHead(302, { Location: `http://127.0.0.1:${MOCK_PORT}/echo?lib=1` });
          return res.end();
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (mockMode === 'not_found') return res.end(JSON.stringify({ ok: false, error: 'event_not_found' }));
        if (mockMode === 'html500') { res.writeHead(500, { 'Content-Type': 'text/html' }); return res.end('<html>error</html>'); }
        if (mockMode === 'slow') {
          // 느린 Apps Script 재현(백그라운드 반영 테스트용)
          return setTimeout(() => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ ok: true, eventId: body.eventId, title: body.newSummary }));
          }, 600);
        }
        return res.end(JSON.stringify({ ok: true, eventId: body.eventId, title: body.newSummary }));
      });
      return;
    }
    if (req.method === 'GET' && req.url.startsWith('/echo')) {
      // Apps Script는 302를 따라온 GET에 최종 JSON을 돌려준다.
      received.push({ url: req.url, body: null });
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify({ ok: true, viaRedirect: true }));
    }
    res.writeHead(404); res.end('not found');
  });
  await new Promise((r) => mockServer.listen(MOCK_PORT, '127.0.0.1', r));
}

async function waitUp(port = PORT) {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/status`); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
function spawnServer(port, stateFile, extraEnv = {}) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), STATE_FILE: stateFile, ...extraEnv },
    stdio: 'pipe',
  });
}
function startServer() {
  proc = spawnServer(PORT, STATE_FILE, {
    STAYOPS_CAL_WEBHOOK_URL: WEBHOOK_URL, STAYOPS_CAL_WEBHOOK_SECRET: SECRET,
    STAYOPS_CAL_WEBHOOK_TIMEOUT_MS: '1500',
  });
  return waitUp();
}
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

before(async () => { await startMock(); });
after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); }
  if (mockServer) await new Promise(r => mockServer.close(r));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---- 1) 제목: 앞 3자리 호실만 바꾸고 뒷부분은 그대로 ----------------------
test('제목: 앞 3자리 호실만 교체, 손님이 붙인 뒷부분은 한 글자도 바꾸지 않는다', () => {
  const raw = '305미니-차유미(때)차 3257. 미리주차';
  assert.equal(replaceRoomNumber(raw, '509'), '509미니-차유미(때)차 3257. 미리주차');
  // 같은 호실이면 완전히 동일
  assert.equal(replaceRoomNumber(raw, '305'), raw);
  // 실제 사고(W0008) 재현: 예전 buildCalendarTitle은 "...미리주(현)차"로 망가뜨렸다.
  const broken = buildCalendarTitle({
    roomNumber: '509', typeId: 'MINI', kind: 'stay',
    guestName: '차유미(때)차 3257. 미리주', channel: 'manual', transport: 'car', timeRange: null,
  });
  assert.equal(broken, '509미니-차유미(때)차 3257. 미리주(현)차');
  // 그래서 제목은 재조립하지 않고 앞자리만 바꾼다.
  assert.equal(titleForRoom({ calendarTitle: raw }, '509'), '509미니-차유미(때)차 3257. 미리주차');
});

test('제목: 미배정(호실 없음)은 맨 앞에 호실만 붙이고 원본 유지', () => {
  assert.equal(replaceRoomNumber('미니-윤승주(때)차', '303'), '303미니-윤승주(때)차');
  assert.equal(titleForRoom({ calendarTitle: '미니-윤승주(때)차' }, '303'), '303미니-윤승주(때)차');
  assert.equal(titleForRoom({ calendarTitle: '디럭스-정효진(때)도' }, '301'), '301디럭스-정효진(때)도');
});

test('제목: 공백·대실·시간 표기가 섞여도 뒷부분 그대로', () => {
  assert.equal(replaceRoomNumber('305 디럭스-김준재(야)차', '501'), '501 디럭스-김준재(야)차');
  assert.equal(replaceRoomNumber('306대실-김동혁(꿀)차 18:30-23:30', '508'), '508대실-김동혁(꿀)차 18:30-23:30');
  assert.equal(replaceRoomNumber('306디럭스-카드 34만', '301'), '301디럭스-카드 34만');
});

test('제목: 원본 제목이 없으면 예약 필드로 만든다 (예전 동작 유지)', () => {
  assert.equal(titleForRoom({ calendarTitle: null, typeId: 'MINI', guestName: '윤승주', channel: 'yeogi', transport: 'car' }, '303'),
    '303미니-윤승주(때)차');
  // rawTitle이 있으면 calendarTitle보다 우선
  assert.equal(titleForRoom({ rawTitle: '305미니-차유미(때)차 3257. 미리주차', calendarTitle: '엉뚱한 제목' }, '509'),
    '509미니-차유미(때)차 3257. 미리주차');
});

// ---- 2) 설정 로드 ---------------------------------------------------------
test('설정: 환경변수 우선, 없으면 data/.cal-webhook.json, 둘 다 없으면 비활성', () => {
  const fromEnv = calwebhook.loadConfig({ stateFile: STATE_FILE, env: { STAYOPS_CAL_WEBHOOK_URL: 'https://example.com/exec', STAYOPS_CAL_WEBHOOK_SECRET: 's' } });
  assert.equal(fromEnv.enabled, true);
  assert.equal(fromEnv.source, 'env');

  const cfgFile = path.join(tmpDir, '.cal-webhook.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ url: 'https://example.com/exec', secret: 'file-secret' }), { mode: 0o600 });
  const fromFile = calwebhook.loadConfig({ stateFile: STATE_FILE, env: {} });
  assert.equal(fromFile.enabled, true);
  assert.equal(fromFile.url, 'https://example.com/exec');
  assert.equal(fromFile.source, cfgFile);

  fs.unlinkSync(cfgFile);
  const none = calwebhook.loadConfig({ stateFile: path.join(tmpDir, 'nope', 'state.json'), env: {} });
  assert.equal(none.enabled, false);
});

test('설정: describe()는 secret을 노출하지 않는다', () => {
  const d = calwebhook.describe({ enabled: true, url: 'https://script.google.com/macros/s/abc/exec', secret: 'super-secret', source: 'env' });
  assert.equal(d.enabled, true);
  assert.equal(d.host, 'script.google.com');
  assert.equal(JSON.stringify(d).includes('super-secret'), false);
});

// ---- 3) pushWrite: 성공·실패·리다이렉트·타임아웃 ---------------------------
test('pushWrite: {ok:true}면 성공, 요청 본문은 {secret,eventId,newSummary}', async () => {
  mockMode = 'ok';
  received.length = 0;
  const cfg = { enabled: true, url: WEBHOOK_URL, secret: SECRET, source: 'test' };
  const r = await calwebhook.pushWrite(cfg, { eventId: 'ev_1', newSummary: '509미니-차유미(때)차 3257. 미리주차' });
  assert.equal(r.ok, true);
  assert.equal(received.length, 1);
  assert.deepEqual(received[0].body, { secret: SECRET, eventId: 'ev_1', newSummary: '509미니-차유미(때)차 3257. 미리주차' });
});

test('pushWrite: {ok:false,error:event_not_found}는 실패로 돌려준다', async () => {
  mockMode = 'not_found';
  const cfg = { enabled: true, url: WEBHOOK_URL, secret: SECRET, source: 'test' };
  const r = await calwebhook.pushWrite(cfg, { eventId: 'ev_missing', newSummary: 'x' });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'event_not_found');
});

test('pushWrite: 302 리다이렉트를 따라가 최종 JSON을 읽는다 (Apps Script 동작)', async () => {
  mockMode = 'redirect';
  received.length = 0;
  const cfg = { enabled: true, url: WEBHOOK_URL, secret: SECRET, source: 'test' };
  const r = await calwebhook.pushWrite(cfg, { eventId: 'ev_redirect', newSummary: 'y' });
  assert.equal(r.ok, true);
  assert.equal(r.data.viaRedirect, true);
  assert.equal(received.length, 2, 'POST 1회 + 리다이렉트 GET 1회');
});

test('pushWrite: 500/HTML·시간초과·eventId 없음은 실패로 남긴다', async () => {
  mockMode = 'html500';
  const cfg = { enabled: true, url: WEBHOOK_URL, secret: SECRET, source: 'test' };
  const r500 = await calwebhook.pushWrite(cfg, { eventId: 'ev_500', newSummary: 'z' });
  assert.equal(r500.ok, false);
  assert.equal(r500.error, 'http_500');

  assert.equal((await calwebhook.pushWrite(cfg, { eventId: '', newSummary: 'z' })).error, 'no_event_id');
  assert.equal((await calwebhook.pushWrite({ enabled: false, url: WEBHOOK_URL, secret: '' }, { eventId: 'a', newSummary: 'b' })).error, 'webhook_disabled');

  // 느린 서버 + 짧은 타임아웃
  const slow = http.createServer((req, res) => { setTimeout(() => { res.end('{"ok":true}'); }, 800); });
  await new Promise(r => slow.listen(MOCK_PORT + 1, '127.0.0.1', r));
  try {
    const rSlow = await calwebhook.pushWrite({ enabled: true, url: `http://127.0.0.1:${MOCK_PORT + 1}/hook`, secret: SECRET },
      { eventId: 'ev_slow', newSummary: 'z' }, { timeoutMs: 150 });
    assert.equal(rSlow.ok, false);
    assert.equal(rSlow.error, 'timeout');
  } finally {
    await new Promise(r => slow.close(r));
  }
  mockMode = 'ok';
});

// ---- 4) API 통합: assign-room 즉시 done / 실패 시 pending ------------------
async function createBooking(o) {
  const { status, body } = await api('/api/bookings', json(o));
  assert.equal(status, 201, JSON.stringify(body));
  return body;
}

test('assign-room: 웹훅 성공이면 즉시 done, 제목은 앞 호실만 바뀐다', async () => {
  await startServer();
  mockMode = 'ok';
  received.length = 0;
  const b = await createBooking({
    roomId: 'R305', typeId: 'MINI', channel: 'yeogi', guestName: '차유미',
    checkIn: '2026-12-25', checkOut: '2026-12-26',
    calendarEventId: 'ev_live_1', calendarTitle: '305미니-차유미(때)차 3257. 미리주차',
  });
  const { status, body } = await api(`/api/bookings/${b.id}/assign-room`, json({ roomId: 'R509' }));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendarTitle, '509미니-차유미(때)차 3257. 미리주차');
  assert.equal(body.calendarUpdate.status, 'done');
  assert.equal(body.calendarUpdate.realtime.ok, true);

  // 목 웹훅에 원본 비밀·이벤트·새 제목이 그대로 갔다
  const sent = received.find(x => x.body && x.body.eventId === 'ev_live_1');
  assert.ok(sent, '웹훅 POST가 있어야 한다');
  assert.equal(sent.body.secret, SECRET);
  assert.equal(sent.body.newSummary, '509미니-차유미(때)차 3257. 미리주차');

  // 큐에도 done + resultNote로 남는다
  const writes = await api('/api/calendar/writes?limit=20');
  const w = writes.body.writes.find(x => x.eventId === 'ev_live_1');
  assert.equal(w.status, 'done');
  assert.equal(w.resultNote, 'apps-script-realtime');
  assert.equal(w.oldSummary, '305미니-차유미(때)차 3257. 미리주차');
  assert.equal(w.newSummary, '509미니-차유미(때)차 3257. 미리주차');
});

test('assign-room: 웹훅 실패(event_not_found)면 pending으로 남겨 백업에 맡긴다', async () => {
  mockMode = 'not_found';
  const b = await createBooking({
    roomId: 'R301', typeId: 'DLX', channel: 'naver', guestName: '실패손님',
    checkIn: '2026-12-26', checkOut: '2026-12-27',
    calendarEventId: 'ev_live_missing', calendarTitle: '301디럭스-실패손님(네)도',
  });
  const { status, body } = await api(`/api/bookings/${b.id}/assign-room`, json({ roomId: 'R302' }));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendarUpdate.status, 'queued');
  assert.equal(body.calendarUpdate.realtime.ok, false);
  assert.equal(body.calendarUpdate.realtime.error, 'event_not_found');

  const pending = await api('/api/calendar/writes/pending');
  const w = pending.body.writes.find(x => x.eventId === 'ev_live_missing');
  assert.ok(w, 'pending이어야 한다');
  assert.equal(w.status, 'pending');
  assert.equal(w.newSummary, '302디럭스-실패손님(네)도');
  assert.equal(w.lastError, 'event_not_found');
});

test('assign-room: eventId 없는 수기 예약은 웹훅을 부르지 않고 로컬만 반영', async () => {
  mockMode = 'ok';
  received.length = 0;
  const b = await createBooking({
    roomId: 'R303', typeId: 'DLX', channel: 'manual', guestName: '수기손님',
    checkIn: '2026-12-27', checkOut: '2026-12-28', calendarTitle: '카드 10',
  });
  const { status, body } = await api(`/api/bookings/${b.id}/assign-room`, json({ roomId: 'R306' }));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.calendarUpdate.status, 'local');
  assert.equal(received.length, 0, 'eventId 없으면 웹훅 호출 없음');
  const pending = await api('/api/calendar/writes/pending');
  const w = pending.body.writes.find(x => x.bookingId === b.id);
  assert.equal(w.status, 'pending');
  assert.equal(w.eventId, null);
});

test('swap-rooms: 두 건 모두 웹훅으로 즉시 반영되고 호실만 교체된다', async () => {
  mockMode = 'ok';
  received.length = 0;
  const a = await createBooking({
    roomId: 'R307', typeId: 'DLX', channel: 'agoda', guestName: '갑',
    checkIn: '2026-12-28', checkOut: '2026-12-29',
    calendarEventId: 'ev_swap_a', calendarTitle: '307디럭스-갑(아)도 12월 28일 도착 예정',
  });
  const b = await createBooking({
    roomId: 'R308', typeId: 'DLX', channel: 'yeogi', guestName: '을',
    checkIn: '2026-12-28', checkOut: '2026-12-29',
    calendarEventId: 'ev_swap_b', calendarTitle: '308디럭스-을(때)차',
  });
  const { status, body } = await api('/api/bookings/swap-rooms', json({ bookingIdA: a.id, bookingIdB: b.id }));
  assert.equal(status, 200, JSON.stringify(body));
  const byId = Object.fromEntries(body.swapped.map(x => [x.id, x]));
  // 뒷부분 원본 보존 확인 ("12월 28일 도착 예정"이 붙은 제목)
  assert.equal(byId[a.id].calendarTitle, '308디럭스-갑(아)도 12월 28일 도착 예정');
  assert.equal(byId[b.id].calendarTitle, '307디럭스-을(때)차');
  assert.equal(body.calendarWrites.every(w => w.status === 'done'), true);
  assert.equal(received.filter(x => x.body).length, 2);
});

test('응답 예산 초과 시 바로 \'반영 중\'으로 응답하고 백그라운드에서 done 처리', async () => {
  const ALT_PORT = 3468;
  const ALT_BASE = `http://127.0.0.1:${ALT_PORT}`;
  const altState = path.join(tmpDir, 'alt-state.json');
  const alt = spawnServer(ALT_PORT, altState, {
    STAYOPS_CAL_WEBHOOK_URL: WEBHOOK_URL, STAYOPS_CAL_WEBHOOK_SECRET: SECRET,
    STAYOPS_CAL_WEBHOOK_BUDGET_MS: '50', STAYOPS_CAL_WEBHOOK_TIMEOUT_MS: '5000',
  });
  try {
    await waitUp(ALT_PORT);
    mockMode = 'slow';
    const post = async (p, body) => {
      const r = await fetch(ALT_BASE + p, json(body));
      return { status: r.status, body: await r.json().catch(() => ({})) };
    };
    const created = await post('/api/bookings', {
      roomId: 'R501', typeId: 'DLX', channel: 'naver', guestName: '느린손님',
      checkIn: '2026-12-29', checkOut: '2026-12-30',
      calendarEventId: 'ev_slow_1', calendarTitle: '501디럭스-느린손님(네)도',
    });
    assert.equal(created.status, 201);
    const t0 = Date.now();
    const res = await post(`/api/bookings/${created.body.id}/assign-room`, { roomId: 'R502' });
    const ms = Date.now() - t0;
    assert.equal(res.body.calendarTitle, '502디럭스-느린손님(네)도');
    assert.equal(res.body.calendarUpdate.status, 'pending');
    assert.ok(ms < 550, `응답은 빨라야 한다 (${ms}ms)`);
    // 백그라운드 반영이 끝나면 done
    let w = null;
    for (let i = 0; i < 40; i++) {
      const r = await fetch(`${ALT_BASE}/api/calendar/writes?limit=10`).then(x => x.json());
      w = r.writes.find(x => x.eventId === 'ev_slow_1');
      if (w && w.status === 'done') break;
      await new Promise(r2 => setTimeout(r2, 100));
    }
    assert.equal(w.status, 'done');
    assert.equal(w.resultNote, 'apps-script-realtime');
  } finally {
    alt.kill();
    await new Promise(r => alt.once('exit', r));
    mockMode = 'ok';
  }
});

test('status: calendarWebhook 상태를 secret 없이 알려준다', async () => {
  const { body } = await api('/api/status');
  assert.equal(body.calendarWebhook.enabled, true);
  assert.equal(JSON.stringify(body).includes(SECRET), false);
});
