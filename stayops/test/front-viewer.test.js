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
      for (const w of [...this.waiters]) if (w.pred(data)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(data); }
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
  waitFor(pred, { timeoutMs = 6000, label = '메시지' } = {}) {
    const hit = this.messages.find((m) => m && pred(m));
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve };
      this.waiters.push(w);
      setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(new Error(`${label} 대기 시간 초과 — 받은 메시지: ${JSON.stringify(this.messages).slice(0, 400)}`));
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
before(async () => {
  await startServer(await freePort());
});
after(async () => {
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
});

test('프런트 화면: 두 창의 프레임이 각각 도착하고 제목·해상도·프레임 시각이 보인다', async () => {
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
});

test('프런트 화면: MJPEG 스트림이 경계선과 JPEG 프레임을 내보낸다', async () => {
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
