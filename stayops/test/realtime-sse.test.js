// 실시간 동기화(SSE) + 0초 낙관적 UI 테스트. Run: npm test
//
// 태경님 요청(2026-12-12): "다른 앱·인터넷 창에도 바꾼 게 1초 안에 보이게, 손에는 0초로".
//  1) 서버 GET /api/events — text/event-stream. 상태가 바뀌면 { type:'state-changed', rev, at }를
//     연결된 모든 화면에 즉시 보낸다(배정·입실취소·연장·삭제 등 persist()가 도는 모든 지점).
//  2) GET /api/version — { rev, at, clients } 경량 폴백(WebView에서 SSE가 끊겨도 5초마다 따라잡는다).
//  3) 테스트가 끝나면 SSE 연결이 깔끔히 닫히고(clients 0), 소켓이 열린 채로도 서버가 정상 종료된다.
//  4) public/app.js — 낙관적 UI(API await 전에 render) · EventSource · visibilitychange 배선 확인.
//
// 실제 구글 캘린더는 건드리지 않는다(웹훅 없이 큐 상태만 본다).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3498;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-sse-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
const ROOT = path.join(__dirname, '..');
let proc;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      STATE_FILE,
      STAYOPS_CAL_WEBHOOK_DISABLED: '1',
      // keepalive 핑을 짧게 — 테스트가 25초를 기다리지 않는다.
      STAYOPS_SSE_PING_MS: '200',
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
  await new Promise((resolve) => {
    const t = setTimeout(resolve, 4000);
    p.once('exit', () => { clearTimeout(t); resolve(); });
  });
}
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

// ---- SSE 클라이언트(테스트용) ------------------------------------------------
async function openSse() {
  const ctrl = new AbortController();
  const r = await fetch(BASE + '/api/events', { signal: ctrl.signal, headers: { Accept: 'text/event-stream' } });
  const st = { r, ctrl, reader: r.body.getReader(), dec: new TextDecoder(), buf: '' };
  st.close = () => { try { ctrl.abort(); } catch (_) { } };
  return st;
}
async function readUntil(st, pred, ms = 6000) {
  const deadline = Date.now() + ms;
  while (!pred(st.buf)) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error('timeout — 지금까지 받은 것: ' + JSON.stringify(st.buf.slice(-300)));
    const chunk = await Promise.race([
      st.reader.read(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('read timeout')), left)),
    ]);
    if (chunk.done) throw new Error('SSE 스트림이 끝났습니다 — 지금까지: ' + JSON.stringify(st.buf.slice(-300)));
    st.buf += st.dec.decode(chunk.value, { stream: true });
  }
  return st.buf;
}
// 받은 본문에서 state-changed 이벤트들을 꺼낸다.
function stateEvents(buf) {
  const out = [];
  for (const block of buf.split('\n\n')) {
    if (!block.includes('event: state-changed')) continue;
    const m = /data:\s*(\{[^]*\})/.exec(block);
    if (!m) continue;
    try { out.push(JSON.parse(m[1])); } catch (_) { /* 조각난 프레임은 건너뛴다 */ }
  }
  return out;
}
async function waitClients(expected, ms = 5000) {
  const deadline = Date.now() + ms;
  let last = null;
  while (Date.now() < deadline) {
    last = (await api('/api/version')).body;
    if (last && last.clients === expected) return last;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`SSE 연결 수가 ${expected}가 되지 않았습니다 (마지막 ${JSON.stringify(last)})`);
}

before(async () => { await startServer(); });
after(async () => {
  await stopServer();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---- 1. 연결 자체 ------------------------------------------------------------
test('SSE: GET /api/events 는 text/event-stream + 첫 프레임 hello(rev)', async () => {
  const sse = await openSse();
  try {
    assert.match(String(sse.r.headers.get('content-type')), /text\/event-stream/);
    assert.match(String(sse.r.headers.get('cache-control')), /no-cache/);
    await readUntil(sse, (b) => b.includes('event: hello'));
    const m = /data:\s*(\{[^]*\})/.exec(sse.buf.slice(sse.buf.indexOf('event: hello')));
    const hello = JSON.parse(m[1]);
    assert.equal(hello.type, 'hello');
    assert.equal(typeof hello.rev, 'number');
    assert.ok(hello.rev >= 0);
    // 연결이 살아 있는 동안 /api/version의 clients에 잡힌다.
    const v = await waitClients(1);
    assert.ok(v.rev >= hello.rev);
  } finally {
    sse.close();
    await waitClients(0);
  }
});

test('SSE: 25초 keepalive 대신 설정한 주기로 ": ping" 주석을 보낸다', async () => {
  const sse = await openSse();
  try {
    await readUntil(sse, (b) => b.includes(': ping'), 5000);
    assert.ok(sse.buf.includes(': ping'), 'ping 주석 프레임이 없습니다');
  } finally {
    sse.close();
    await waitClients(0);
  }
});

// ---- 2. 실제 변경 브로드캐스트 ------------------------------------------------
test('SSE: 예약 추가·배정·입실취소·연장·삭제마다 state-changed rev가 오른다', async () => {
  const sse = await openSse();
  try {
    await readUntil(sse, (b) => b.includes('event: hello'));
    const hello = stateEvents(sse.buf);
    const startRev = (() => {
      const m = /data:\s*(\{[^]*\})/.exec(sse.buf.slice(sse.buf.indexOf('event: hello')));
      return JSON.parse(m[1]).rev;
    })();
    let lastRev = startRev;

    // (a) 예약 추가 → state-changed
    const created = await api('/api/bookings', json({
      roomId: 'R301', typeId: 'DLX', channel: 'cash', guestName: 'SSE확인',
      checkIn: '2077-04-01', checkOut: '2077-04-03',
    }));
    assert.equal(created.status, 201);
    const id = created.body.id;
    assert.ok(id, '예약 번호가 없습니다');
    await readUntil(sse, (b) => stateEvents(b).some(e => e.rev > lastRev));
    let revs = stateEvents(sse.buf).map(e => e.rev);
    lastRev = Math.max(lastRev, ...revs);

    // (b) 호실 배정(이동) → state-changed
    const assigned = await api(`/api/bookings/${id}/assign-room`, json({ roomId: 'R302' }));
    assert.equal(assigned.status, 200);
    await readUntil(sse, (b) => stateEvents(b).some(e => e.rev > lastRev));
    lastRev = Math.max(lastRev, ...stateEvents(sse.buf).map(e => e.rev));

    // (c) 연장 → state-changed
    const ext = await api(`/api/bookings/${id}/extension`, json({ minutes: 90, payment: 'needed' }));
    assert.equal(ext.status, 200);
    await readUntil(sse, (b) => stateEvents(b).some(e => e.rev > lastRev));
    lastRev = Math.max(lastRev, ...stateEvents(sse.buf).map(e => e.rev));

    // (d) 입실 취소(미배정으로) → state-changed
    const un = await api(`/api/bookings/${id}/unassign-room`, json({}));
    assert.equal(un.status, 200);
    await readUntil(sse, (b) => stateEvents(b).some(e => e.rev > lastRev));
    lastRev = Math.max(lastRev, ...stateEvents(sse.buf).map(e => e.rev));

    // (e) 미배정 삭제(휴지통) → state-changed
    const del = await api(`/api/bookings/${id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    await readUntil(sse, (b) => stateEvents(b).some(e => e.rev > lastRev));

    const events = stateEvents(sse.buf);
    assert.ok(events.length >= 5, `state-changed가 5번 이상 와야 합니다 (받은 ${events.length}건)`);
    // rev는 단조 증가한다(같은 값이 다시 오면 폰이 따라잡을 수 없다).
    const revsAll = events.map(e => e.rev);
    for (let i = 1; i < revsAll.length; i++) assert.ok(revsAll[i] > revsAll[i - 1], `rev가 증가하지 않았습니다: ${revsAll[i - 1]} → ${revsAll[i]}`);
    assert.equal(events[events.length - 1].type, 'state-changed');
    assert.ok(events[events.length - 1].at, 'at(시각)이 없습니다');

    // /api/version도 같은 rev를 본다 — SSE를 놓친 폰이 이 값으로 따라잡는다.
    const v = (await api('/api/version')).body;
    assert.ok(v.rev >= events[events.length - 1].rev, `version rev(${v.rev})가 마지막 SSE rev보다 작습니다`);
  } finally {
    sse.close();
    await waitClients(0);
  }
});

test('SSE: 연결을 닫으면 서버 목록에서도 곧바로 빠진다(clients 0)', async () => {
  const a = await openSse();
  const b = await openSse();
  await readUntil(a, (x) => x.includes('event: hello'));
  await readUntil(b, (x) => x.includes('event: hello'));
  await waitClients(2);
  a.close();
  await waitClients(1);
  b.close();
  const v = await waitClients(0);
  assert.equal(v.clients, 0);
});

test('SSE: 화면 새로고침(loadAll)이 쓰지 않은 저장을 만들지 않는다 — 알림 순환 없음', async () => {
  // loadAll()이 부르는 GET들을 그대로 재생해도 state-changed가 오면 안 된다.
  // (예전엔 GET /api/channels/jobs가 expireLeases(state); persist();를 무조건 불러서
  //   화면이 새로고침할 때마다 rev가 올라가 무한 새로고침 순환이 생겼다.)
  const sse = await openSse();
  try {
    await readUntil(sse, (b) => b.includes('event: hello'));
    const before = (await api('/api/version')).body.rev;
    const urls = [
      '/api/status', '/api/rooms', '/api/channels', '/api/bookings',
      '/api/pricing/rules', '/api/competitors?radiusKm=3', '/api/channels/status',
      '/api/channels/jobs?limit=20', '/api/channels/jobs?status=pending_bridge&limit=20', '/api/memos',
    ];
    for (const u of urls) { const r = await fetch(BASE + u); await r.text(); }
    await new Promise(r => setTimeout(r, 1200));
    const after = (await api('/api/version')).body.rev;
    assert.equal(after, before, `화면 새로고침만으로 rev가 올라간다(${before} → ${after}) — 알림 순환이 생긴다`);
    assert.equal(stateEvents(sse.buf).length, 0, 'GET만 했는데 state-changed가 왔습니다');
  } finally {
    sse.close();
    await waitClients(0);
  }
});

// ---- 3. 프론트 배선(낙관적 UI · SSE 구독) ------------------------------------
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

function fnBody(name) {
  const i = app.indexOf(`async function ${name}(`);
  assert.ok(i >= 0, `${name} 함수가 없습니다`);
  const j = app.indexOf('\n}\n', i);
  assert.ok(j > i, `${name} 함수 끝을 찾지 못했습니다`);
  return app.slice(i, j + 2);
}

test('낙관적 UI: 배정·이동·맞바꾸기·입실취소·삭제·연장은 API await 전에 먼저 그린다', () => {
  for (const name of ['assignRoom', 'moveBooking', 'swapRooms', 'unassignBooking', 'deleteUnassignedBooking', 'postExtension']) {
    const body = fnBody(name);
    const paint = body.indexOf('paintBoardInstant()');
    const call = body.indexOf('await api(');
    assert.ok(paint >= 0, `${name}: paintBoardInstant() 호출이 없습니다`);
    assert.ok(call >= 0, `${name}: await api( 호출이 없습니다`);
    assert.ok(paint < call, `${name}: 서버 응답 await 전에 화면을 그려야 합니다 (낙관적 UI)`);
    assert.ok(body.includes('beginOptimistic()'), `${name}: 스냅샷(beginOptimistic)이 없습니다`);
    assert.ok(body.includes('rollbackOptimistic('), `${name}: 실패 시 스냅샷 롤백이 없습니다`);
  }
  // 스냅샷·복원·즉시 그리기 도구
  assert.match(app, /function boardSnapshot\(\)/);
  assert.match(app, /function restoreBoardSnapshot\(snap\)/);
  assert.match(app, /function paintBoardInstant\(\)/);
  assert.match(app, /function rollbackOptimistic\((snap|s)\)/);
  // 서버가 방을 고르는 auto·연쇄 이동(chain)은 서버 결과를 기다린다 — 정합성 유지
  const assign = fnBody('assignRoom');
  assert.match(assign, /chainable\(u, roomId\)/);
  assert.match(assign, /const instant = !auto && !chain/);
});

test('낙관적 UI: 서버 실패(409 등)면 스냅샷으로 되돌리고 에러 토스트를 띄운다', () => {
  const body = fnBody('assignRoom');
  const catchAt = body.indexOf('} catch (err) {');
  assert.ok(catchAt > 0);
  const tail = body.slice(catchAt);
  assert.match(tail, /rollbackOptimistic\(snap\)/);
  assert.match(tail, /showAssignMsg\([^)]*(배정 실패|err\.message)/);
  for (const name of ['moveBooking', 'swapRooms', 'unassignBooking', 'deleteUnassignedBooking', 'postExtension']) {
    const b = fnBody(name);
    const c = b.indexOf('} catch (err) {');
    assert.ok(c > 0, `${name}: catch 블록이 없습니다`);
    assert.match(b.slice(c), /rollbackOptimistic\(snap\)/, `${name}: 실패 시 롤백이 없습니다`);
  }
});

test('SSE 구독: EventSource(/api/events) + state-changed + 150ms 디바운스 + visibilitychange', () => {
  assert.match(app, /new EventSource\('\/api\/events'\)/);
  assert.match(app, /addEventListener\('state-changed'/);
  assert.match(app, /type !== 'state-changed'/);
  assert.match(app, /setTimeout\(flushRemoteReload, waitMs == null \? 150 : waitMs\)/, '150ms 디바운스가 없습니다');
  assert.match(app, /document\.addEventListener\('visibilitychange', handleVisibilityChange\)/);
  assert.match(app, /if \(document\.hidden\) return;/);
  assert.match(app, /es\.onerror/, '끊겼을 때 재연결 배선이 없습니다');
  assert.match(app, /scheduleStreamReconnect\(\)/);
  assert.match(app, /initRealtime\(\);/);
});

test('SSE 수신: 드래그·입력·모달 중에는 덮어쓰지 않고 pendingReload로 미룬다', () => {
  assert.match(app, /function isBoardBusy\(\)/);
  assert.match(app, /if \(dragPayload \|\| touchDrag\) return true;/);
  assert.match(app, /'INPUT' \|\| tag === 'TEXTAREA' \|\| tag === 'SELECT'/);
  assert.match(app, /querySelectorAll\('\.modal'\)/);
  assert.match(app, /let pendingReload = false;/);
  assert.match(app, /if \(isBoardBusy\(\) && Date\.now\(\) - pendingSince < 20000\)/);
  assert.match(app, /function flushPendingReloadIfReady\(\)/);
  assert.match(app, /setInterval\(flushPendingReloadIfReady, 1000\)/, '드래그가 끝난 뒤 적용할 1초 감시가 없습니다');
});

test('버전 폴백: GET /api/version 을 5초마다 확인해 rev가 다를 때만 새로 그린다', () => {
  assert.match(server, /if \(p === '\/api\/version' && req\.method === 'GET'\)/);
  assert.match(server, /rev: stateRev, at: lastStateChangeAt, clients: sseClients\.size/);
  assert.match(app, /api\('\/api\/version'\)/);
  assert.match(app, /setInterval\(pollVersion, 5000\)/);
  assert.match(app, /if \(rev > lastKnownRev\) requestReload\('version', 0\)/);
  assert.match(app, /lastKnownRev = Number\(st\.rev\) \|\| lastKnownRev;/);
});

test('서버: SSE 헤더·keepalive·rev 브로드캐스트가 persist() 한 곳에서 나온다', () => {
  assert.match(server, /'Content-Type': 'text\/event-stream; charset=utf-8'/);
  assert.match(server, /'Cache-Control': 'no-cache, no-transform'/);
  assert.match(server, /': ping\\n\\n'/);
  assert.match(server, /const SSE_PING_MS = \(\(\) => \{/);
  assert.match(server, /broadcastStateChanged/);
  assert.match(server, /stateRev \+= 1;/);
  // persist() 끝에서 알린다 — 저장되는 모든 변경(메모·캘린더 인바운드 포함)이 알림 대상이다.
  const persistAt = server.indexOf('function persist() {');
  const persistEnd = server.indexOf('\n}\n', persistAt);
  assert.ok(server.slice(persistAt, persistEnd).includes('broadcastStateChanged()'), 'persist()가 SSE 알림을 부르지 않습니다');
  // 서버 종료 시 SSE 소켓 정리
  assert.match(server, /server\.on\('close', sseCloseAll\)/);
  assert.match(server, /function sseCloseAll\(\)/);
});

test('index.html: app.js 캐시 버스트(?v=)가 이 기능 이전 버전보다 새것', () => {
  const m = /src="app\.js\?v=(\d{8}[a-z])"/.exec(html);
  assert.ok(m, 'app.js?v=... 태그가 없습니다');
  // 정확한 값을 고정하지 않는다 — 앞으로 캐시 버스트를 또 올려도 이 테스트가 깨지지 않게.
  // (20261212i = 실시간 동기화 이전 마지막 버전)
  assert.ok(m[1] >= '20261212j', `app.js 캐시 버스트가 올라가지 않았습니다: ${m[1]}`);
});

// ---- 4. 정리(서버 종료) ------------------------------------------------------
test('SSE 소켓이 열린 채로도 서버가 정상 종료된다', async () => {
  const sse = await openSse();
  await readUntil(sse, (b) => b.includes('event: hello'));
  assert.ok(proc, '서버 프로세스가 없습니다');
  const p = proc;
  proc = null;
  const exited = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 4000);
    p.once('exit', () => { clearTimeout(t); resolve(true); });
    p.kill();
  });
  sse.close();
  assert.equal(exited, true, 'SSE 연결이 열린 채로 프로세스가 끝나지 않았습니다(소켓 정리 필요)');
});
