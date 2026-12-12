// StayOps — 프런트 PC '객실 화면 보기'(1번 창 SMP + 2번 창 CCTV) 역터널 테스트.
//
// 실제 프런트 PC·실제 창 없이, 로컬에서 진짜 WebSocket 으로 다음을 확인한다.
//  1) [터널] 프런트 PC 뷰어(가짜) → StayOps 서버(/api/front-viewer/ws)로 붙고 상태가 connected 가 되는지
//  2) [거부] 토큰이 틀리면 401 로 끊고, 토큰이 없는 서버는 터널을 아예 열지 않는지
//  3) [2개 슬롯] smp(1번 창)·cctv(2번 창) 프레임이 각각 도착하고 상태·해상도·창 제목이 보이는지
//  4) [화면] /front-viewer/ 와 /cctv/bright/ 가 열리고, MJPEG·스냅숏이 JPEG 를 내보내는지
//  5) [제어] 1번 창 터치가 프런트 PC 로 전달되는지 / 2번 창(cctv) 제어는 403 으로 막히는지
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const hubMod = require('../lib/front-viewer/hub');

const ROOT = path.join(__dirname, '..');
const TOKEN = 'test-front-viewer-token-0425';
const WS_PATH = '/api/front-viewer/ws';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 아주 작은 'JPEG 처럼 보이는' 바이트 — 허브는 시작(FF D8)·끝(FF D9)만 확인한다.
function fakeJpeg(fill = 0x20, size = 600) {
  const b = Buffer.alloc(size, fill);
  b[0] = 0xff; b[1] = 0xd8;
  b[size - 2] = 0xff; b[size - 1] = 0xd9;
  return b;
}

// ---- 가짜 프런트 PC 뷰어(진짜 WebSocket 클라이언트) ------------------------
class FakeAgent {
  constructor(url, protocols) {
    this.messages = [];
    this.ws = new WebSocket(url, protocols);
    this.waiters = [];
    this.closed = false;
    this.ws.addEventListener('message', (ev) => {
      let data = null;
      try { data = JSON.parse(String(ev.data)); } catch (_) { data = null; }
      this.messages.push(data);
      for (const w of [...this.waiters]) {
        if (w.from > 0 ? this.messages.length - 1 < w.from : false) continue;
        if (w.pred(data)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(data); }
      }
    });
    this.ws.addEventListener('close', () => { this.closed = true; });
  }
  opened() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(this));
      this.ws.addEventListener('error', () => reject(new Error('WebSocket 연결 실패')));
      setTimeout(() => reject(new Error('WebSocket 연결 시간 초과')), 6000);
    });
  }
  send(obj) { this.ws.send(JSON.stringify(obj)); }
  waitFor(pred, { timeoutMs = 6000, label = '메시지', from = 0 } = {}) {
    const hit = this.messages.slice(from).find((m) => m && pred(m));
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve, from };
      this.waiters.push(w);
      setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(new Error(`${label} 대기 시간 초과 — 받은 메시지: ${JSON.stringify(this.messages.slice(from)).slice(0, 400)}`));
      }, timeoutMs);
    });
  }
  close() { try { this.ws.close(); } catch (_) { /* 무시 */ } this.closed = true; }
}

// ---- StayOps 테스트 서버 ----------------------------------------------------
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-front-viewer-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let SERVER_PORT = 0;
let serverProc = null;
let serverLog = '';

async function startServer(port) {
  SERVER_PORT = port || SERVER_PORT;
  serverProc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      PORT: String(SERVER_PORT),
      STATE_FILE,
      STAYOPS_DATA_DIR: path.join(tmpDir, 'data'),
      STAYOPS_FRONT_VIEWER_TOKEN: TOKEN,
      // 테스트에서는 유예를 짧게(기본 7초) — 시청 종료 뒤 자동 중단을 빨리 확인한다.
      STAYOPS_CCTV_WATCH_GRACE_MS: '900',
      STAYOPS_MANUAL_LOGIN_FAKE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (d) => { serverLog = (serverLog + d.toString()).slice(-8000); });
  serverProc.stderr.on('data', (d) => { serverLog = (serverLog + d.toString()).slice(-8000); });
  for (let i = 0; i < 100; i += 1) {
    try { const r = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/status`); if (r.ok) return; } catch (_) { /* 아직 */ }
    await sleep(150);
  }
  throw new Error(`테스트 서버가 뜨지 않았습니다: ${serverLog.slice(-500)}`);
}
async function stopServer() {
  if (!serverProc) return;
  const p = serverProc;
  serverProc = null;
  p.kill();
  await new Promise((resolve) => { p.once('exit', resolve); setTimeout(resolve, 3000); });
  await sleep(120);
}
async function api(p, opts = {}) {
  const r = await fetch(`http://127.0.0.1:${SERVER_PORT}${p}`, opts);
  const type = String(r.headers.get('content-type') || '');
  let body = null;
  if (type.includes('application/json')) { try { body = await r.json(); } catch (_) { body = null; } }
  else { try { body = await r.text(); } catch (_) { body = null; } }
  return { status: r.status, body, headers: r.headers };
}
async function postJson(p, obj) {
  return api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
}
async function waitFor(fn, { timeoutMs = 10000, intervalMs = 120, label = '조건' } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try { last = await fn(); if (last) return last; } catch (_) { /* 아직 */ }
    await sleep(intervalMs);
  }
  throw new Error(`${label} 대기 시간 초과 (${timeoutMs}ms) — ${JSON.stringify(last)}`);
}

let agent = null;
let cctvStreamCtrl = null;
before(async () => {
  await startServer(await freePort());
});
after(async () => {
  if (cctvStreamCtrl) { try { cctvStreamCtrl.abort(); } catch (_) { /* 무시 */ } cctvStreamCtrl = null; }
  if (agent) agent.close();
  await stopServer();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ==== 1) 단위 ===============================================================
test('프런트 화면: 토큰은 헤더·쿼리·서브프로토콜 어느 길로 와도 읽는다', () => {
  const req = (headers, url = WS_PATH) => ({ headers, url });
  assert.equal(hubMod.readToken(req({ authorization: 'Bearer abc123' })), 'abc123');
  assert.equal(hubMod.readToken(req({ 'x-stayops-front-viewer-token': 'hdr-1' })), 'hdr-1');
  assert.equal(hubMod.readToken(req({}, `${WS_PATH}?token=q-1`)), 'q-1');
  assert.equal(hubMod.readToken(req({ 'sec-websocket-protocol': 'stayops-front-viewer-v1, stayops-token-proto-1' })), 'proto-1');
  assert.equal(hubMod.readToken(req({})), '');
  assert.equal(hubMod.sameToken('abc', 'abc'), true);
  assert.equal(hubMod.sameToken('abc', 'abd'), false);
  assert.equal(hubMod.sameToken('', ''), false);
});

test('프런트 화면: 1번 창(smp)만 손으로 만질 수 있고 2번 창(cctv)은 읽기 전용이다', () => {
  assert.equal(hubMod.SLOTS.smp.interactive, true);
  assert.equal(hubMod.SLOTS.cctv.interactive, false);
  assert.equal(hubMod.SLOTS.smp.path, '/front-viewer/');
  assert.equal(hubMod.SLOTS.cctv.path, '/cctv/bright/');
  assert.deepEqual(hubMod.SLOT_IDS, ['smp', 'cctv']);
});

test('프런트 화면: 토큰이 없는 서버는 터널을 아예 받지 않는다', () => {
  const hub = hubMod.createHub({ token: '' });
  assert.equal(hub.configured, false);
  assert.equal(hub.authorize({ headers: { authorization: 'Bearer anything' } }), false);
  hub.close();
});

test('프런트 화면: 허브는 연결이 없으면 409, 2번 창 제어는 403, 좌표가 없으면 400', () => {
  const hub = hubMod.createHub({ token: 't' });
  try {
    assert.equal(hub.control('cctv', { action: 'click', x: 0.5, y: 0.5 }).status, 403);
    assert.equal(hub.control('cctv', { action: 'click', x: 0.5, y: 0.5 }).code, 'read_only');
    assert.equal(hub.control('nope', { action: 'click' }).status, 400);
    assert.equal(hub.control('smp', { action: 'click', x: 0.5, y: 0.5 }).status, 409);
    // 가짜 연결을 붙이면 1번 창 제어는 전달된다.
    const sent = [];
    hub.agent = { conn: { send: (s) => { sent.push(JSON.parse(s)); return true; }, close: () => {}, ping: () => {} } };
    assert.equal(hub.control('smp', { action: 'click', x: 1.5, y: -0.2 }).status, 200);
    assert.equal(sent[0].type, 'control');
    assert.equal(sent[0].slot, 'smp');
    assert.equal(sent[0].x, 1, '좌표는 0~1 로 잘린다');
    assert.equal(sent[0].y, 0);
    assert.equal(hub.control('smp', { action: 'click' }).status, 400);
    assert.equal(hub.control('smp', { action: 'dance', x: 0.1, y: 0.1 }).status, 400);
  } finally { hub.close(); }
});

test('프런트 화면: PC 시계가 5분 느려 at 이 300초 과거여도 서버 수신 시각 기준으로 live: true 를 유지한다', () => {
  // 서버 시각은 고정 — PC 가 보낸 at 만 5분(300초) 과거로 둔다.
  const SERVER_NOW = Date.parse('2026-12-13T03:00:00.000Z');
  const hub = hubMod.createHub({ token: 't', now: () => SERVER_NOW });
  try {
    hub.agent = {
      id: 1, lastSeenAt: SERVER_NOW, hello: true,
      conn: { send: () => true, close: () => {}, ping: () => {} },
    };
    const jpeg = fakeJpeg(0x55, 800).toString('base64');
    const pcAt = new Date(SERVER_NOW - 300 * 1000).toISOString(); // 프런트 PC 시계가 5분 느림
    hub._onFrame(hub.agent, { type: 'frame', slot: 'smp', seq: 1, at: pcAt, width: 720, height: 450, data: jpeg });
    let view = hub.slotView('smp');
    assert.equal(view.live, true, 'PC 시계가 느리다고 live:false 로 오판하면 안 된다');
    assert.equal(view.ageMs, 0, '나이는 서버가 받은 시각 기준이어야 한다');
    assert.equal(view.at, new Date(SERVER_NOW).toISOString(), 'at 은 서버 수신 시각');
    assert.equal(view.clientAt, pcAt, 'PC 가 보낸 시각은 참고용으로만 남긴다');
    // 반대쪽(PC 시계가 5분 빠름)도 서버 수신 시각을 쓴다.
    hub._onFrame(hub.agent, { type: 'frame', slot: 'smp', seq: 2, at: new Date(SERVER_NOW + 300 * 1000).toISOString(), data: jpeg });
    view = hub.slotView('smp');
    assert.equal(view.live, true);
    assert.equal(view.ageMs, 0);
    // at 이 아예 없거나 깨져 있어도 서버 수신 시각으로 본다.
    hub._onFrame(hub.agent, { type: 'frame', slot: 'smp', seq: 3, data: jpeg });
    view = hub.slotView('smp');
    assert.equal(view.live, true);
    assert.equal(view.clientAt, null);
  } finally { hub.close(); }
});

test('프런트 화면: 온디맨드 시청 상태 — 기본 유예 7초, 1번 창(smp)은 대상이 아니다', () => {
  const hub = hubMod.createHub({ token: 't' });
  try {
    assert.equal(hub.watchGraceMs, 7000);
    assert.deepEqual(hub.watchInfo('cctv'), { slot: 'cctv', active: false, watchers: 0, graceMs: 7000, stopping: false, since: null });
    assert.equal(hub.watchInfo('smp'), null);
    assert.equal(hub.watchStart('smp').status, 400);
    assert.equal(hub.watchStart('smp').code, 'not_on_demand');
    assert.equal(hub.watchStop('smp').status, 400);
    assert.equal(hub.status().watch.active, false);
  } finally { hub.close(); }
});

test('프런트 화면: 시청 중에 프런트 PC 가 새로 붙으면 watch active:true 를 바로 받는다', () => {
  const hub = hubMod.createHub({
    token: 't',
    setTimeoutFn: (fn) => ({ fn, unref() {} }), clearTimeoutFn: () => {},
  });
  try {
    const first = [];
    hub.agent = { conn: { send: (s) => { first.push(JSON.parse(s)); return true; }, close: () => {}, ping: () => {} } };
    hub.watchStreamOpen('cctv');
    assert.equal(hub.watchInfo('cctv').active, true);
    assert.equal(first.length, 1);
    assert.deepEqual({ type: first[0].type, slot: first[0].slot, active: first[0].active }, { type: 'watch', slot: 'cctv', active: true });
    // 새 PC 가 붙은 상황 — 새 연결에 현재 시청 상태를 내려 준다.
    const second = [];
    hub.agent = { conn: { send: (s) => { second.push(JSON.parse(s)); return true; }, close: () => {}, ping: () => {} } };
    hub._syncWatch(hub.agent);
    assert.equal(second.length, 1);
    assert.deepEqual({ type: second[0].type, slot: second[0].slot, active: second[0].active }, { type: 'watch', slot: 'cctv', active: true });
    // 시청자가 없으면 새 PC 에는 active:false 로 알린다(대기).
    const nobody = hubMod.createHub({ token: 't', setTimeoutFn: (fn) => ({ fn, unref() {} }), clearTimeoutFn: () => {} });
    const third = [];
    nobody.agent = { conn: { send: (s) => { third.push(JSON.parse(s)); return true; }, close: () => {}, ping: () => {} } };
    nobody._syncWatch(nobody.agent);
    assert.equal(third.length, 1);
    assert.equal(third[0].active, false);
    nobody.close();
  } finally { hub.close(); }
});

// ==== 2) 토큰 거부 ==========================================================
test('프런트 화면: 잘못된 토큰으로는 붙지 못한다(401)', async () => {
  const before = (await api('/api/front-viewer/status')).body.connections;
  const outcome = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${SERVER_PORT}${WS_PATH}`, ['stayops-front-viewer-v1', 'stayops-token-wrong-token']);
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    ws.addEventListener('open', () => { finish('open'); try { ws.close(); } catch (_) { /* 무시 */ } });
    ws.addEventListener('error', () => finish('error'));
    ws.addEventListener('close', (ev) => finish(`close:${ev.code}`));
    setTimeout(() => finish('timeout'), 5000);
  });
  assert.notEqual(outcome, 'open', `잘못된 토큰인데 붙었다: ${outcome}`);
  await sleep(150);
  const st = (await api('/api/front-viewer/status')).body;
  assert.equal(st.connections, before, '거부된 연결은 연결 수에 세지 않는다');
});

// ==== 3) 역터널 연결 + 2개 슬롯 =============================================
test('프런트 화면: 붙으면 connected 가 되고, 아직 창을 안 골랐으면 두 창 모두 waiting 이다', async () => {
  agent = new FakeAgent(`ws://127.0.0.1:${SERVER_PORT}${WS_PATH}`, ['stayops-front-viewer-v1', `stayops-token-${TOKEN}`]);
  await agent.opened();
  agent.send({ type: 'hello', hostname: 'FRONT-PC', platform: 'Windows', version: '1.0.0' });
  await agent.waitFor((m) => m.type === 'hello-ack', { label: 'hello-ack' });
  const st = await waitFor(async () => {
    const r = await api('/api/front-viewer/status');
    return r.body && r.body.connected ? r.body : null;
  }, { label: '프런트 PC 연결' });
  assert.equal(st.enabled, true);
  assert.equal(st.agent.hostname, 'FRONT-PC');
  assert.equal(st.agent.hello, true);
  assert.equal(st.paths.smp, '/front-viewer/');
  assert.equal(st.paths.cctv, '/cctv/bright/');
  assert.equal(st.slots.smp.interactive, true);
  assert.equal(st.slots.cctv.interactive, false);
  assert.equal(st.slots.cctv.readOnly, true);
  assert.equal(st.slots.smp.waiting, true);
  assert.equal(st.slots.cctv.selected, false);
  // 새로 붙은 PC 에는 두 창을 대기로 알린다 — 2번 창은 시청 전이므로 active:false.
  const w = await agent.waitFor((m) => m.type === 'watch' && m.slot === 'cctv', { label: 'watch 동기화' });
  assert.equal(w.active, false);
  assert.equal(st.watch.slot, 'cctv');
  assert.equal(st.watch.active, false);
  assert.equal(st.slots.cctv.watching, false);
});

// 온디맨드 — 평소에는 프런트 PC 가 2번 창을 찍지 않고, [▶ CCTV 보기] 동안에만 송출한다.
test('프런트 화면: 시청 전에는 2번 창 송출이 꺼져 있고(active:false), 그동안 온 프레임은 버린다', async () => {
  let st = (await api('/api/front-viewer/status')).body;
  assert.deepEqual({ slot: st.watch.slot, active: st.watch.active, watchers: st.watch.watchers }, { slot: 'cctv', active: false, watchers: 0 });
  assert.equal(st.watch.graceMs, 900, '테스트는 유예를 900ms 로 줄여 돌린다(STAYOPS_CCTV_WATCH_GRACE_MS)');
  assert.equal(st.slots.cctv.onDemand, true);
  // 프런트 PC 가 시청 전에 (실수로) 보낸 cctv 프레임은 화면에 올리지 않는다.
  const beforeSeq = st.slots.cctv.seq;
  agent.send({
    type: 'frame', slot: 'cctv', seq: 1, at: new Date().toISOString(),
    width: 640, height: 360, format: 'jpeg', data: fakeJpeg(0x55, 700).toString('base64'),
  });
  await sleep(400);
  st = (await api('/api/front-viewer/status')).body;
  assert.equal(st.slots.cctv.seq, beforeSeq, '시청 전 프레임은 seq 를 올리지 않는다');
  assert.equal(st.slots.cctv.live, false);
});

test('프런트 화면: [▶ CCTV 보기] 로 시청을 시작하면 프런트 PC 가 watch active:true 를 받고 화면이 흐른다', async () => {
  const from = agent.messages.length;
  const r = await postJson('/api/front-viewer/watch', { slot: 'cctv', action: 'start' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.watch.active, true);
  const on = await agent.waitFor((m) => m.type === 'watch' && m.slot === 'cctv' && m.active === true, { from, label: '송출 시작' });
  assert.equal(on.active, true);
  const st = (await api('/api/front-viewer/status')).body;
  assert.equal(st.watch.active, true);
  assert.equal(st.slots.cctv.watching, true);
  // 화면이 여는 MJPEG 스트림 — 이 스트림이 열려 있는 동안이 '시청자 1명' 이다.
  cctvStreamCtrl = new AbortController();
  const res = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/front-viewer/stream/cctv`, { signal: cctvStreamCtrl.signal });
  assert.equal(res.status, 200);
  const watching = await waitFor(async () => {
    const x = (await api('/api/front-viewer/status')).body;
    return x.watch.active && x.watch.watchers === 1 ? x : null;
  }, { label: '시청자 1명' });
  assert.equal(watching.slots.cctv.watching, true);
  // 시청 중에는 온 프레임이 정상으로 올라온다.
  agent.send({
    type: 'frame', slot: 'cctv', seq: 2, at: new Date().toISOString(),
    width: 640, height: 360, format: 'jpeg', data: fakeJpeg(0x66, 700).toString('base64'),
  });
  const live = await waitFor(async () => {
    const x = (await api('/api/front-viewer/status')).body;
    return x.slots.cctv.live ? x : null;
  }, { label: '시청 중 프레임' });
  assert.equal(live.slots.cctv.watching, true);
});

test('프런트 화면: 시청을 멈추고 화면을 닫으면 유예(900ms) 뒤 watch active:false 로 송출을 끊는다', async () => {
  const stop = await postJson('/api/front-viewer/watch', { slot: 'cctv', action: 'stop' });
  assert.equal(stop.status, 200, JSON.stringify(stop.body));
  assert.equal(stop.body.ok, true);
  // 화면을 닫은 것과 같다 — MJPEG 스트림이 끊긴다.
  const from = agent.messages.length;
  cctvStreamCtrl.abort();
  cctvStreamCtrl = null;
  const off = await agent.waitFor((m) => m.type === 'watch' && m.slot === 'cctv' && m.active === false, { from, timeoutMs: 5000, label: '송출 중단' });
  assert.equal(off.active, false);
  const st = (await api('/api/front-viewer/status')).body;
  assert.equal(st.watch.active, false);
  assert.equal(st.slots.cctv.watching, false);
  assert.equal(st.slots.cctv.live, false, '중단 뒤에는 마지막 화면도 지운다(대기)');
  assert.equal(st.watch.watchers, 0);
});

test('프런트 화면: 스트림만 열려도(시작 알림 없이) 시청으로 보고, 끊기면 유예 뒤 멈춘다', async () => {
  const from = agent.messages.length;
  const ctrl = new AbortController();
  const res = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/front-viewer/stream/cctv`, { signal: ctrl.signal });
  assert.equal(res.status, 200);
  const on = await agent.waitFor((m) => m.type === 'watch' && m.active === true, { from, label: '스트림으로 시청 시작' });
  assert.equal(on.slot, 'cctv');
  assert.equal((await api('/api/front-viewer/status')).body.watch.watchers, 1, '열린 스트림 수가 시청자 수다');
  const from2 = agent.messages.length;
  ctrl.abort();
  try { await res.body.cancel(); } catch (_) { /* 이미 끊김 */ }
  const off = await agent.waitFor((m) => m.type === 'watch' && m.active === false, { from: from2, timeoutMs: 5000, label: '스트림 끊김 뒤 송출 중단' });
  assert.equal(off.active, false);
  const after = (await api('/api/front-viewer/status')).body;
  assert.equal(after.watch.active, false);
  assert.equal(after.watch.watchers, 0);
});

test('프런트 화면: 시작 알림 뒤 스트림이 따라오지 않아도 유예 뒤 스스로 끈다', async () => {
  const from = agent.messages.length;
  await postJson('/api/front-viewer/watch', { slot: 'cctv', action: 'start' });
  await agent.waitFor((m) => m.type === 'watch' && m.active === true, { from, label: '송출 시작' });
  const off = await agent.waitFor((m) => m.type === 'watch' && m.active === false, { from, timeoutMs: 5000, label: '스트림 없음 — 자동 중단' });
  assert.equal(off.active, false);
});

test('프런트 화면: 두 창의 프레임이 각각 도착하고 제목·해상도·프레임 시각이 보인다', async () => {
  // 2번 창은 시청 중일 때만 프레임을 받는다 — 먼저 [▶ CCTV 보기] 를 누른 것과 같게 한다.
  const start = await postJson('/api/front-viewer/watch', { slot: 'cctv', action: 'start' });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  cctvStreamCtrl = new AbortController();
  const stream = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/front-viewer/stream/cctv`, { signal: cctvStreamCtrl.signal });
  assert.equal(stream.status, 200);
  const smpJpeg = fakeJpeg(0x40, 900);
  const cctvJpeg = fakeJpeg(0x70, 700);
  agent.send({ type: 'slot', slot: 'smp', selected: true, title: 'SMP 객실 현황판', width: 1280, height: 800 });
  agent.send({ type: 'slot', slot: 'cctv', selected: true, title: 'JWC CMS 6-3F 밝히는 CCTV', width: 1920, height: 1080 });
  agent.send({
    type: 'frame', slot: 'smp', seq: 1, at: new Date().toISOString(),
    width: 720, height: 450, format: 'jpeg', data: smpJpeg.toString('base64'), title: 'SMP 객실 현황판',
  });
  agent.send({
    type: 'frame', slot: 'cctv', seq: 1, at: new Date().toISOString(),
    width: 640, height: 360, format: 'jpeg', data: cctvJpeg.toString('base64'), title: 'JWC CMS 6-3F 밝히는 CCTV',
  });
  const st = await waitFor(async () => {
    const r = await api('/api/front-viewer/status');
    const s = r.body && r.body.slots;
    return s && s.smp.live && s.cctv.live ? r.body : null;
  }, { label: '두 창 프레임' });
  assert.equal(st.slots.smp.title, 'SMP 객실 현황판');
  assert.equal(st.slots.smp.width, 720);
  assert.equal(st.slots.smp.height, 450);
  assert.equal(st.slots.smp.bytes, smpJpeg.length);
  assert.match(st.slots.smp.at, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(st.slots.smp.atKst, /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(st.slots.smp.frames >= 1, true);
  assert.equal(st.slots.cctv.title, 'JWC CMS 6-3F 밝히는 CCTV');
  assert.equal(st.slots.cctv.width, 640);
  assert.equal(st.slots.cctv.height, 360);
  assert.equal(st.slots.smp.waiting, false);
  // 2번 창은 16:9 (모바일 390px 기준 비율)
  assert.equal(Math.round((st.slots.cctv.width / st.slots.cctv.height) * 100), 178);
  // 이 테스트에서 연 시청 스트림은 닫는다(유예 뒤 서버가 스스로 송출을 끈다).
  cctvStreamCtrl.abort();
  cctvStreamCtrl = null;
});

test('프런트 화면: 깨진 프레임(JPEG 아님)은 버리고 상태를 바꾸지 않는다', async () => {
  const before = (await api('/api/front-viewer/status')).body;
  agent.send({ type: 'frame', slot: 'smp', seq: 99, width: 1, height: 1, data: Buffer.from('not-a-jpeg-at-all-not-a-jpeg-at-all-not-a-jpeg-at-all-not-a-jpeg-at-all-not-a-jpeg-at-all-not-a-jpeg-at-all').toString('base64') });
  await sleep(350);
  const after = (await api('/api/front-viewer/status')).body;
  assert.equal(after.slots.smp.seq, before.slots.smp.seq, '깨진 프레임은 seq 를 올리지 않는다');
  assert.equal(after.rejectedFrames > before.rejectedFrames, true);
});

// ==== 4) 화면·MJPEG·스냅숏 ==================================================
test('프런트 화면: /front-viewer/ 는 1번 창(보기+터치) 화면을 연다', async () => {
  const { status, body } = await api('/front-viewer/');
  assert.equal(status, 200);
  assert.match(String(body), /1번 창/);
  assert.match(String(body), /\/api\/front-viewer\/stream\/smp/);
  assert.match(String(body), /\/api\/front-viewer\/control/);
  assert.match(String(body), /터치/);
  // 폰 화면(모바일) 대응 — viewport 메타가 있어야 한다.
  assert.match(String(body), /name="viewport"/);
  // 하단 큰 버튼 바는 없앴다 — 터치 제어는 기본으로 켜져 있고 버튼은 [↻ 새로고침] 하나만 남긴다.
  const slim = String(body);
  assert.match(slim, /id="btnReload"/);
  assert.equal(slim.includes('btnTouch'), false, '터치 켜기/끄기 버튼은 없앤다');
  assert.equal(slim.includes('btnPick'), false, '1번 창 다시 고르기 버튼은 없앤다');
  assert.equal(/href="\/cctv\/bright\//.test(slim), false, '2번 창 링크는 1번 창 화면에서 없앤다');
  // 하단 정보줄(창·해상도·프레임)과 머리말을 없애고 화면을 꽉 채운다 — 레터박스 없음.
  assert.equal(slim.includes('id="metaLine"'), false, '하단 메타 줄은 없앤다');
  assert.equal(slim.includes('id="metaTitle"'), false, '해상도·프레임 메타는 없앤다');
  assert.equal(/<footer/.test(slim), false, '하단 푸터는 없앤다');
  assert.match(slim, /object-fit:\s*fill/, '검은 레터박스 없이 화면을 채운다(object-fit: fill)');
  assert.match(slim, /getBoundingClientRect/, '터치 좌표는 화면 사각형 기준 0~1 비율');
});

// 1번 창 페이지의 스크립트를 가짜 DOM 위에서 그대로 돌린다 — 크롭 상수·좌표 역보정·재연결을
//  HTML 문자열이 아니라 **실제 계산 결과**로 확인하기 위해서다(그림·네트워크는 건드리지 않는다).
function loadFrontViewerPage(html) {
  const script = String(html).match(/<script>([\s\S]*?)<\/script>/)[1];
  const els = new Map();
  const listeners = { document: {}, window: {} };
  const initialClass = (id) => {
    const m = String(html).match(new RegExp(`<img[^>]*id="${id}"[^>]*class="([^"]*)"`));
    return m ? m[1].split(/\s+/).filter(Boolean) : [];
  };
  function makeEl(id) {
    const handlers = {};
    const classes = new Set(initialClass(id));
    let src = '';
    let sets = 0;
    const el = {
      id, style: {}, hidden: false, textContent: '', offsetWidth: 0,
      complete: false, naturalWidth: 0, onload: null, onerror: null, handlers,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      has: (c) => classes.has(c),
      srcSets: () => sets,
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      getAttribute(name) { return name === 'src' ? (src || null) : null; },
      removeAttribute() { src = ''; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 390, height: 844 }; },
    };
    Object.defineProperty(el, 'src', { get: () => src, set: (v) => { src = v; sets += 1; } });
    return el;
  }
  const document = {
    visibilityState: 'visible',
    getElementById(id) { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); },
    addEventListener(type, fn) { (listeners.document[type] = listeners.document[type] || []).push(fn); },
  };
  const window = {
    addEventListener(type, fn) { (listeners.window[type] = listeners.window[type] || []).push(fn); },
  };
  const state = { status: { connected: true, slots: { smp: { selected: true, live: true } } } };
  const sandbox = {
    window, document, console, Date, JSON, Math, Promise, Object, Array, String, Number, RegExp,
    setTimeout, clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(state.status) }),
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: 'front-viewer/index.html' });
  return {
    els,
    get: (id) => els.get(id),
    setStatus: (s) => { state.status = s; },
    fire: (scope, type, ev = {}) => {
      const fns = (scope === 'document' ? listeners.document : listeners.window)[type] || [];
      for (const fn of fns) fn(ev);
    },
    crop: window.__frontViewerCrop,
  };
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

test('프런트 화면: 1번 창 그림은 화면에서 다시 자르지 않고 100% 로 채운다(이중 크롭 없음)', async () => {
  const { body } = await api('/front-viewer/');
  const page = loadFrontViewerPage(body);
  const c = page.crop;
  assert.ok(c, '좌표 역보정 상수가 내보내져야 한다');
  // PC(HaemilViewer.exe)가 이미 16실만 잘라 보내므로, 화면에서는 확대·이동 없이 그대로 채운다.
  assert.equal(c.CROP_X, 0.126);
  assert.equal(c.CROP_Y, 0.100);
  assert.equal(c.CROP_W, 0.838);
  assert.equal(c.CROP_H, 0.458);
  for (const id of ['screen', 'screenBuf']) {
    const el = page.get(id);
    assert.equal(el.style.left, '0%', `${id} left`);
    assert.equal(el.style.top, '0%', `${id} top`);
    assert.equal(el.style.width, '100%', `${id} width`);
    assert.equal(el.style.height, '100%', `${id} height`);
  }
  // 예전 이중 크롭(음수 left · 1/CROP_W 배 확대) 계산이 남아 있으면 다시 뭉개진다.
  const html = String(body);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.equal(script.includes('1 / CROP_W'), false, '그림을 키우는 배율 계산은 없앤다');
  assert.equal(script.includes('CROP_X / CROP_W'), false, '왼쪽으로 밀어 내는 계산은 없앤다');
  assert.equal(script.includes('CROP_Y / CROP_H'), false, '위로 밀어 내는 계산은 없앤다');
  assert.match(script, /object-fit|fill/, '받은 그림을 무대에 꽉 채운다');
  assert.match(script, /function fillStage\(\)/, '100% 채우기는 fillStage() 하나로 한다');
  // PC 쪽 같은 값으로 자르는지 — 상수가 어긋나면 터치가 엉뚱한 곳을 눌린다.
  const cs = fs.readFileSync(path.join(__dirname, '..', '..', 'front-viewer', 'HaemilViewer.cs'), 'utf8');
  const csNum = (name) => {
    const m = cs.match(new RegExp(`${name} = ([0-9.]+)`));
    return m ? Number(m[1]) : NaN;
  };
  assert.equal(csNum('SMP_CROP_X'), c.CROP_X, 'PC 크롭 X 가 화면과 같다');
  assert.equal(csNum('SMP_CROP_Y'), c.CROP_Y, 'PC 크롭 Y 가 화면과 같다');
  assert.equal(csNum('SMP_CROP_W'), c.CROP_W, 'PC 크롭 W 가 화면과 같다');
  assert.equal(csNum('SMP_CROP_H'), c.CROP_H, 'PC 크롭 H 가 화면과 같다');
  // 상수는 '덜 잘라 내고 더 남기는' 쪽으로 어긋나면 안 된다 — 타일 밖(표·메뉴바)이 다시 보인다.
  assert.equal(c.CROP_X > 0.10 && c.CROP_X < 0.15, true, `CROP_X=${c.CROP_X}`);
  assert.equal(c.CROP_X + c.CROP_W > 0.95 && c.CROP_X + c.CROP_W < 0.98, true, '오른쪽 메뉴바는 밖으로');
  assert.equal(c.CROP_Y + c.CROP_H < 0.60, true, '아래 빈 여백은 밖으로');
});

test('프런트 화면: 터치 좌표는 PC 원본 창 좌표(0~1)로 되돌린다', async () => {
  const { body } = await api('/front-viewer/');
  const page = loadFrontViewerPage(body);
  const { CROP_X, CROP_Y, CROP_W, CROP_H, toOrig, mapPointToOriginal } = page.crop;
  assert.equal(typeof toOrig, 'function');
  assert.equal(typeof mapPointToOriginal, 'function', 'mapPointToOriginal 이름으로도 내보낸다');
  assert.equal(mapPointToOriginal(0.25, 0.25).x, toOrig(0.25, 0.25).x, '같은 계산을 쓴다');
  // 화면 왼쪽 위(0,0) = 원본 크롭 시작점, 오른쪽 아래(1,1) = 크롭 끝점.
  const topLeft = toOrig(0, 0);
  assert.equal(topLeft.x, CROP_X);
  assert.equal(topLeft.y, CROP_Y);
  const bottomRight = toOrig(1, 1);
  assert.equal(bottomRight.x, CROP_X + 1 * CROP_W);
  assert.equal(bottomRight.y, CROP_Y + 1 * CROP_H);
  const half = toOrig(0.5, 0.5);
  assert.equal(half.x, CROP_X + 0.5 * CROP_W);
  assert.equal(half.y, CROP_Y + 0.5 * CROP_H);
  // 화면 가운데를 누르면 원본 프레임 가운데(0.5, 0.5) 근처로 간다 — 크롭만 하고 배율을 안 되돌리면 어긋난다.
  assert.equal(Math.abs(half.x - 0.545) < 0.06, true, `가운데 x=${half.x}`);
  assert.equal(Math.abs(half.y - 0.329) < 0.06, true, `가운데 y=${half.y}`);
  // 범위를 벗어난 비율은 0~1 로 잘린다.
  const outlier = toOrig(-3, 9);
  assert.equal(outlier.x, topLeft.x);
  assert.equal(outlier.y, bottomRight.y);
  const outlier2 = toOrig(9, -3);
  assert.equal(outlier2.x, bottomRight.x);
  assert.equal(outlier2.y, topLeft.y);
});

test('프런트 화면: 백그라운드 복귀 재연결 — 새 프레임이 그려진 뒤에만 층을 바꿔 검은 화면이 없다', async () => {
  const { body } = await api('/front-viewer/');
  const page = loadFrontViewerPage(body);
  await sleepMs(40);   // 첫 상태 확인 → 뒤 층에 스트림 연결
  const a = page.get('screen');
  const b = page.get('screenBuf');
  const first = a.getAttribute('src') ? a : b;
  assert.match(String(first.getAttribute('src')), /^\/api\/front-viewer\/stream\/smp\?t=\d+$/, '스트림은 뒤 층에 받는다');
  // 첫 프레임이 그려지면(onload) 그 층이 앞으로 나오고, 이전 층은 감추고 연결을 닫는다.
  first.onload();
  const frontEl = a.has('off') ? b : a;
  const backEl = frontEl === a ? b : a;
  assert.equal(frontEl.has('off'), false, '그려진 층이 보인다');
  assert.equal(backEl.has('off'), true, '이전 층은 감춘다');
  assert.equal(backEl.getAttribute('src'), null, '이전 스트림은 닫는다');
  const beforeSets = backEl.srcSets();
  // 복귀(focus) → 300ms 디바운스 → 뒤 층에 새 스트림. 그 사이에도 앞 층은 감추지 않는다.
  page.fire('window', 'focus');
  await sleepMs(150);
  assert.equal(backEl.srcSets(), beforeSets, '디바운스 전에는 새로 붙지 않는다');
  assert.equal(frontEl.has('off'), false, '재연결 중에도 이전 화면이 그대로 보인다');
  await sleepMs(260);
  assert.equal(backEl.srcSets(), beforeSets + 1, '디바운스 뒤 한 번 붙는다');
  assert.match(String(backEl.getAttribute('src')), /\?t=\d+/, '새 시각으로 다시 연결한다');
  assert.equal(backEl.src, backEl.getAttribute('src'));
  assert.equal(frontEl.has('off'), false, '새 프레임이 그려지기 전에는 이전 화면을 감추지 않는다(검은 화면 없음)');
  assert.notEqual(frontEl.getAttribute('src'), null, '이전 화면도 살아 있다');
  // 새 층이 그려진 뒤에야 바꾼다.
  backEl.onload();
  assert.equal(backEl.has('off'), false);
  assert.equal(frontEl.has('off'), true);
  assert.equal(frontEl.getAttribute('src'), null);
});

test('프런트 화면: 복귀 이벤트(visibilitychange·pageshow·focus)는 300ms 로 모아 한 번만 재연결한다', async () => {
  const { body } = await api('/front-viewer/');
  const page = loadFrontViewerPage(body);
  await sleepMs(40);
  const a = page.get('screen');
  const b = page.get('screenBuf');
  (a.getAttribute('src') ? a : b).onload();
  const frontEl = a.has('off') ? b : a;
  const backEl = frontEl === a ? b : a;
  const beforeSets = backEl.srcSets();
  assert.equal(page.crop.RECONNECT_DEBOUNCE_MS, 300);
  // 앱을 내렸다 올리면 세 이벤트가 거의 같이 온다 — 그래도 한 번만 붙는다.
  page.fire('document', 'visibilitychange', {});
  page.fire('window', 'pageshow', { persisted: true });
  page.fire('window', 'focus', {});
  await sleepMs(120);
  assert.equal(backEl.srcSets(), beforeSets, '아직 300ms 가 안 지났다');
  await sleepMs(300);
  assert.equal(backEl.srcSets(), beforeSets + 1, '세 이벤트가 한 번으로 모인다');
  assert.equal(frontEl.has('off'), false, '재연결 중에도 화면은 그대로');
});

test('프런트 화면: /cctv/bright/ 는 2번 창 16:9 읽기 전용 화면을 연다', async () => {
  const { status, body } = await api('/cctv/bright/');
  assert.equal(status, 200);
  const html = String(body);
  assert.match(html, /밝히는 CCTV/);
  assert.match(html, /6-3F/);
  assert.match(html, /읽기 전용/);
  assert.match(html, /16 \/ 9/);
  assert.match(html, /\/api\/front-viewer\/stream\/cctv/);
  // 읽기 전용 — 이 화면은 제어 API 를 부르지 않는다.
  assert.equal(html.includes('/api/front-viewer/control'), false, '2번 창 화면은 제어를 보내면 안 된다');
  // 온디맨드 — 처음부터 스트림을 당기지 않고, 16:9 무대 가운데 [▶ CCTV 보기] 버튼만 보여 준다.
  assert.match(html, /▶ CCTV 보기/);
  assert.match(html, /id="btnWatch"/);
  assert.match(html, /id="btnStop"/);
  assert.match(html, /\/api\/front-viewer\/watch/);
  assert.match(html, /sendBeacon|keepalive/);
  assert.match(html, /pagehide|beforeunload/);
  assert.equal(/<img id="screen"[^>]*\bsrc=/.test(html), false, '처음에는 img 에 스트림 주소를 넣지 않는다');
  // 상단 제목줄·하단 정보줄은 없앤다 — JWC CMS 창의 가운데 영상만 잘라 16:9 로 꽉 채운다.
  assert.equal(html.includes('id="chip"'), false, '상단 제목·상태 칩은 없앤다');
  assert.equal(html.includes('id="metaTitle"'), false, '하단 메타 줄은 없앤다');
  assert.equal(/<header/.test(html), false, '상단 머리말은 없앤다');
  assert.equal(/<footer/.test(html), false, '하단 푸터는 없앤다');
  assert.match(html, /overflow: hidden/, '크롭 상자가 영상 밖을 잘라 낸다');
  // 크롭: left 12.5% / top 10% / width 69% / height 67.5% → 확대·이동한 값
  assert.match(html, /left: -18\.1159%/, '왼쪽 메뉴 12.5% 를 밖으로 밀어 낸다');
  assert.match(html, /top: -14\.8148%/, '위 제목줄 10% 를 밖으로 밀어 낸다');
  assert.match(html, /width: 144\.9275%/, '가로 69% 를 16:9 무대에 꽉 차게 키운다');
  assert.match(html, /height: 148\.1481%/, '세로 67.5% 를 16:9 무대에 꽉 차게 키운다');
});

test('프런트 화면: MJPEG 스트림이 경계선과 JPEG 프레임을 내보낸다', async () => {
  // 2번 창은 시청 중일 때만 프레임이 올라온다 — 시청을 시작하고 프레임을 하나 보낸 뒤에 연다.
  await postJson('/api/front-viewer/watch', { slot: 'cctv', action: 'start' });
  agent.send({
    type: 'frame', slot: 'cctv', seq: 10, at: new Date().toISOString(),
    width: 640, height: 360, format: 'jpeg', data: fakeJpeg(0x5a, 800).toString('base64'),
  });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  const res = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/front-viewer/stream/cctv`, { signal: ctrl.signal });
  assert.equal(res.status, 200);
  assert.match(String(res.headers.get('content-type')), /multipart\/x-mixed-replace; boundary=stayopsframe/);
  const reader = res.body.getReader();
  let buf = Buffer.alloc(0);
  try {
    while (buf.length < 400) {
      const { value, done } = await reader.read();
      if (done) break;
      buf = Buffer.concat([buf, Buffer.from(value)]);
    }
  } catch (_) { /* 중단 */ }
  clearTimeout(timer);
  try { await reader.cancel(); } catch (_) { /* 무시 */ }
  const text = buf.toString('latin1');
  assert.match(text, /--stayopsframe/);
  assert.match(text, /Content-Type: image\/jpeg/);
  const soi = buf.indexOf(Buffer.from([0xff, 0xd8]));
  assert.notEqual(soi, -1, 'JPEG 시작 바이트가 있어야 한다');
});

test('프런트 화면: 스냅숏(/api/front-viewer/frame/smp.jpg)이 JPEG 를 돌려준다', async () => {
  const r = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/front-viewer/frame/smp.jpg`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  const buf = Buffer.from(await r.arrayBuffer());
  assert.equal(buf[0], 0xff);
  assert.equal(buf[1], 0xd8);
  // 없는 슬롯·프레임 없음은 409.
  const none = await api('/api/front-viewer/frame/nope.jpg');
  assert.equal(none.status, 404);
});

// ==== 5) 제어 ===============================================================
test('프런트 화면: 1번 창 터치(클릭·더블클릭·스크롤)가 프런트 PC 로 전달된다', async () => {
  const before = agent.messages.filter((m) => m && m.type === 'control').length;
  let r = await postJson('/api/front-viewer/control', { slot: 'smp', action: 'click', x: 0.25, y: 0.75 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  const click = await agent.waitFor((m) => m.type === 'control' && m.action === 'click', { label: '클릭 전달' });
  assert.equal(click.slot, 'smp');
  assert.equal(click.x, 0.25);
  assert.equal(click.y, 0.75);

  r = await postJson('/api/front-viewer/control', { slot: 'smp', action: 'dblclick', x: 0.5, y: 0.5 });
  assert.equal(r.status, 200);
  await agent.waitFor((m) => m.type === 'control' && m.action === 'dblclick', { label: '더블클릭 전달' });

  r = await postJson('/api/front-viewer/control', { slot: 'smp', action: 'scroll', x: 0.5, y: 0.5, dy: -3 });
  assert.equal(r.status, 200);
  const scroll = await agent.waitFor((m) => m.type === 'control' && m.action === 'scroll', { label: '스크롤 전달' });
  assert.equal(scroll.dy, -3);
  assert.equal(agent.messages.filter((m) => m && m.type === 'control').length, before + 3);
});

test('프런트 화면: 2번 창(밝히는 CCTV) 제어 요청은 403 으로 거부하고 프런트 PC 로 보내지 않는다', async () => {
  const before = agent.messages.filter((m) => m && m.type === 'control').length;
  for (const action of ['click', 'dblclick', 'scroll', 'key']) {
    const r = await postJson('/api/front-viewer/control', { slot: 'cctv', action, x: 0.5, y: 0.5, dy: 1, key: 'enter' });
    assert.equal(r.status, 403, `${action} 은 403 이어야 한다`);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.code, 'read_only');
    assert.match(r.body.error, /보기 전용/);
  }
  await sleep(250);
  assert.equal(agent.messages.filter((m) => m && m.type === 'control').length, before, '2번 창 제어는 한 건도 전달되면 안 된다');
});

test('프런트 화면: 잘못된 슬롯·좌표·JSON 은 400 으로 돌려준다', async () => {
  let r = await postJson('/api/front-viewer/control', { slot: 'zzz', action: 'click', x: 0.1, y: 0.1 });
  assert.equal(r.status, 400);
  r = await postJson('/api/front-viewer/control', { slot: 'smp', action: 'click' });
  assert.equal(r.status, 400);
  r = await postJson('/api/front-viewer/control', { slot: 'smp', action: 'warp', x: 0.1, y: 0.1 });
  assert.equal(r.status, 400);
  r = await api('/api/front-viewer/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
  assert.equal(r.status, 400);
});

test('프런트 화면: 창 다시 고르기 요청이 프런트 PC 로 전달된다(2번 창도 허용)', async () => {
  let r = await postJson('/api/front-viewer/select', { slot: 'cctv' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const sel = await agent.waitFor((m) => m.type === 'select' && m.slot === 'cctv', { label: '창 선택 요청' });
  assert.equal(sel.slot, 'cctv');
  r = await postJson('/api/front-viewer/select', { slot: 'nope' });
  assert.equal(r.status, 400);
});

// ==== 6) 끊김 ===============================================================
test('프런트 화면: 프런트 PC 가 끊기면 상태가 connected:false 로 바뀌고 제어는 409 가 된다', async () => {
  agent.close();
  const st = await waitFor(async () => {
    const r = await api('/api/front-viewer/status');
    return r.body && !r.body.connected ? r.body : null;
  }, { label: '끊김 반영' });
  assert.equal(st.connected, false);
  assert.equal(st.slots.smp.live, false);
  assert.equal(st.slots.cctv.live, false);
  const r = await postJson('/api/front-viewer/control', { slot: 'smp', action: 'click', x: 0.5, y: 0.5 });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'front_viewer_offline');
  // 다시 붙으면 그대로 동작한다(프런트 PC 는 스스로 재연결한다).
  const again = new FakeAgent(`ws://127.0.0.1:${SERVER_PORT}${WS_PATH}`, ['stayops-front-viewer-v1', `stayops-token-${TOKEN}`]);
  await again.opened();
  const st2 = await waitFor(async () => {
    const r = await api('/api/front-viewer/status');
    return r.body && r.body.connected ? r.body : null;
  }, { label: '재연결' });
  assert.equal(st2.connected, true);
  again.close();
});

// ==== 7) 문서·실행 파일 =====================================================
test('프런트 화면: 문서에 Caddy Basic Auth 예외와 토큰·두 주소 안내가 있다', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'front-viewer.md'), 'utf8');
  assert.match(doc, /path \/api\/front-viewer\/ws/);
  assert.match(doc, /basic_auth/);
  assert.match(doc, /STAYOPS_FRONT_VIEWER_TOKEN/);
  assert.match(doc, /\/front-viewer\//);
  assert.match(doc, /\/cctv\/bright\//);
  assert.match(doc, /HaemilViewer\.exe/);
  assert.match(doc, /16:9|16 \/ 9/);
  // 온디맨드(2번 창) — 볼 때만 송출, 시청 API, 유예 설정, 평소 0fps
  assert.match(doc, /\/api\/front-viewer\/watch/);
  assert.match(doc, /STAYOPS_CCTV_WATCH_GRACE_MS/);
  assert.match(doc, /\[▶ CCTV 보기\]/);
  assert.match(doc, /0fps|온디맨드/);
});

test('프런트 화면: Windows 실행 파일 소스·매니페스트·빌드 스크립트가 갖춰져 있다', () => {
  const root = path.join(ROOT, '..');
  const cs = fs.readFileSync(path.join(root, 'front-viewer', 'HaemilViewer.cs'), 'utf8');
  const manifest = fs.readFileSync(path.join(root, 'front-viewer', 'app.manifest'), 'utf8');
  const build = fs.readFileSync(path.join(root, 'front-viewer', 'build-exe.bat'), 'utf8');
  // 단일 .exe — .NET Framework + ClientWebSocket, 외부 라이브러리 없음
  assert.match(cs, /ClientWebSocket/);
  assert.match(cs, /PrintWindow/);
  assert.match(cs, /wss:\/\/stayops\.193-123-164-212\.sslip\.io\/api\/front-viewer\/ws/);
  assert.match(cs, /window\.json/);
  assert.match(cs, /백오프/);
  // 1번 창만 제어 — 2번 창은 보기 전용
  assert.match(cs, /"cctv"/);
  assert.match(cs, /ReadOnly|읽기 전용/);
  // 2번 창 온디맨드 — 서버의 watch 명령이 올 때만 찍는다(평소 0fps).
  assert.match(cs, /"watch"/);
  assert.match(cs, /HandleWatch/);
  assert.match(cs, /OnDemand/);
  assert.match(cs, /Watching/);
  // cloudflared·SOLAPI 같은 옛 경로로 실제 호출하는 코드는 넣지 않는다(설명 주석은 무관).
  assert.equal(/cloudflared\.exe|api\.solapi\.com|solapi\.com/i.test(cs), false, 'cloudflared·SOLAPI 발송 로직은 넣지 않는다');
  // SMP 관리자 창 UIPI 대응 — 관리자 권한 매니페스트
  assert.match(manifest, /requireAdministrator/);
  assert.match(manifest, /asmv3|requestedPrivileges/);
  // Windows 에 들어 있는 csc.exe 로 바로 빌드(외부 런타임·NuGet 없음)
  assert.match(build, /csc\.exe/);
  assert.match(build, /\/target:winexe/);
  assert.match(build, /\/out:HaemilViewer\.exe/);
  assert.match(build, /\/win32manifest:app\.manifest/);
  assert.match(build, /\/langversion:5/);
  assert.match(build, /System\.Windows\.Forms\.dll/);
});
