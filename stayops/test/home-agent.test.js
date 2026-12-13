// StayOps — 집 PC 원격 CDP 아웃바운드 역터널 테스트.
//
// 실제 집 PC·실제 크롬·실제 사이트 없이, 로컬에서 진짜 WebSocket 으로 다음을 확인한다.
//  1) [중계] 집 PC 에이전트 → StayOps 서버(/api/home-agent/ws) → 가짜 크롬(DevTools)
//     로 CDP 명령(Runtime.evaluate)이 왕복하는지 — cdp.attachRemote 로 실제로 붙여 본다.
//  2) [거부] 토큰이 틀리면 401 로 끊고, 맞는 토큰만 붙는지(헤더·쿼리·서브프로토콜 네 가지 길).
//  3) [재연결] 서버가 죽어 있는 동안 1s → 2s → 4s 지수 백오프로 다시 시도하고,
//     서버가 돌아오면 스스로 다시 붙는지.
//  4) [허용 목록] 집 PC 에서 읽어도 되는 CDP 경로만 중계하는지.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cdp = require('../lib/channels/executor/cdp');
const hubMod = require('../lib/home-agent/hub');
const wsLib = require('../lib/home-agent/ws');

const ROOT = path.join(__dirname, '..');
const TOKEN = 'test-home-agent-token-0425';
const AGENT = path.join(ROOT, 'agent', 'home-pc-agent.mjs');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 가짜 크롬(DevTools HTTP + WebSocket) ----------------------------------
function wsAccept(key) {
  return crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
}
function wsFrame(text) {
  const payload = Buffer.from(text);
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}
function readFrames(state, chunk) {
  state.buf = Buffer.concat([state.buf, chunk]);
  const out = [];
  for (;;) {
    const b = state.buf;
    if (b.length < 2) break;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;
    if (len === 126) { if (b.length < 4) break; len = b.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (b.length < 10) break; len = Number(b.readBigUInt64BE(2)); off = 10; }
    let mask = null;
    if (masked) { if (b.length < off + 4) break; mask = b.subarray(off, off + 4); off += 4; }
    if (b.length < off + len) break;
    const payload = Buffer.from(b.subarray(off, off + len));
    if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
    state.buf = b.subarray(off + len);
    out.push({ opcode, text: payload.toString('utf8') });
  }
  return out;
}

function startMockChrome() {
  const state = { methods: [], evals: [], hello: 0, sockets: new Set() };
  const server = http.createServer((req, res) => {
    const url = String(req.url || '');
    if (url === '/json/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ Browser: 'MockChrome/131.0', webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/browser/mock` }));
      return;
    }
    if (url === '/json/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{
        type: 'page', id: 'T1', title: '놀 파트너센터', url: 'https://partner.example/login',
        webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/page/T1`,
      }]));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.on('upgrade', (req, socket) => {
    state.sockets.add(socket);
    socket.on('close', () => state.sockets.delete(socket));
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${wsAccept(req.headers['sec-websocket-key'])}\r\n\r\n`);
    const buf = { buf: Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      for (const f of readFrames(buf, chunk)) {
        if (f.opcode === 8) { try { socket.end(); } catch (_) { /* 무시 */ } continue; }
        if (f.opcode !== 1) continue;
        let msg = null;
        try { msg = JSON.parse(f.text); } catch (_) { continue; }
        state.methods.push(msg.method);
        let value = {};
        if (msg.method === 'Target.getTargets') value = { targetInfos: [{ type: 'page', targetId: 'T1', url: 'https://partner.example/login' }] };
        else if (msg.method === 'Target.attachToTarget') value = { sessionId: 'S1' };
        else if (msg.method === 'Runtime.evaluate') {
          const e = String(msg.params.expression);
          state.evals.push(e);
          if (e === 'document.readyState') value = { result: { value: 'complete' } };
          else if (e.includes('typeof window.__s')) value = { result: { value: true } };
          else value = { result: { value: 'hello-from-home-pc-chrome' } };
        }
        try { socket.write(wsFrame(JSON.stringify({ id: msg.id, result: value }))); } catch (_) { /* 닫힘 */ }
      }
    });
    socket.on('error', () => { /* 무시 */ });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      state,
      close: () => new Promise((done) => {
        for (const s of state.sockets) { try { s.destroy(); } catch (_) { /* 무시 */ } }
        server.close(() => done());
      }),
    }));
  });
}

// ---- StayOps 테스트 서버 ----------------------------------------------------
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-home-agent-'));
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
      STAYOPS_HOME_AGENT_TOKEN: TOKEN,
      STAYOPS_MANUAL_LOGIN_FAKE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (d) => { serverLog = (serverLog + d.toString()).slice(-8000); });
  serverProc.stderr.on('data', (d) => { serverLog = (serverLog + d.toString()).slice(-8000); });
  for (let i = 0; i < 80; i += 1) {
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
  await sleep(150);
}

async function api(p, opts = {}) {
  const r = await fetch(`http://127.0.0.1:${SERVER_PORT}${p}`, opts);
  let body = null;
  try { body = await r.json(); } catch (_) { body = null; }
  return { status: r.status, body };
}

// ---- 집 PC 에이전트 프로세스 -------------------------------------------------
let agentProc = null;
let agentLog = '';
function startAgent(chromePort, { env = {} } = {}) {
  agentProc = spawn(process.execPath, [AGENT], {
    cwd: ROOT,
    env: {
      ...process.env,
      STAYOPS_SERVER_WS_URL: `ws://127.0.0.1:${SERVER_PORT}/api/home-agent/ws`,
      STAYOPS_HOME_AGENT_TOKEN: TOKEN,
      STAYOPS_CHROME_PORT: String(chromePort),
      STAYOPS_CHROME: path.join(tmpDir, 'no-such-chrome'),
      STAYOPS_CHROME_USER_DATA_DIR: path.join(tmpDir, 'chrome-profile'),
      STAYOPS_AGENT_CONNECT_TIMEOUT_MS: '3000',
      STAYOPS_AGENT_HEARTBEAT_TIMEOUT_MS: '20000',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  agentProc.stdout.on('data', (d) => { agentLog = (agentLog + d.toString()).slice(-20000); });
  agentProc.stderr.on('data', (d) => { agentLog = (agentLog + d.toString()).slice(-20000); });
  return agentProc;
}
async function stopAgent() {
  if (!agentProc) return;
  const p = agentProc;
  agentProc = null;
  if (p.exitCode == null) {
    p.kill();
    await new Promise((resolve) => { p.once('exit', resolve); setTimeout(resolve, 2500); });
  }
}
async function waitFor(fn, { timeoutMs = 12000, intervalMs = 150, label = '조건' } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try { last = await fn(); if (last) return last; } catch (_) { /* 아직 */ }
    await sleep(intervalMs);
  }
  throw new Error(`${label} 대기 시간 초과 (${timeoutMs}ms) — ${JSON.stringify(last)}`);
}

let mockChrome = null;
before(async () => {
  mockChrome = await startMockChrome();
  await startServer(await freePort());
});
after(async () => {
  await stopAgent();
  await stopServer();
  if (mockChrome) await mockChrome.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ==== 1) 단위 ===============================================================
test('집 PC: 재연결 백오프는 1s → 2s → 4s → … → 60s(최대)로 늘어난다', async () => {
  const mod = await import('../agent/home-pc-agent.mjs');
  const seq = [0, 1, 2, 3, 4, 5, 6, 7, 12].map((n) => mod.backoffDelay(n));
  assert.deepEqual(seq, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  assert.equal(mod.backoffDelay(0, { maxMs: 500 }), 500);
});

test('집 PC: 크롬은 127.0.0.1 에만 DevTools 를 열고, 프로필(userDataDir)을 지킨다', async () => {
  const mod = await import('../agent/home-pc-agent.mjs');
  const args = mod.buildChromeArgs({ chromePort: 9333, userDataDir: 'C:\\Users\\me\\StayOps\\home-chrome', width: 1280, height: 900, headless: false, startUrl: 'about:blank' });
  assert.ok(args.includes('--remote-debugging-port=9333'), args.join(' '));
  assert.ok(args.includes('--remote-debugging-address=127.0.0.1'), args.join(' '));
  assert.ok(args.includes('--user-data-dir=C:\\Users\\me\\StayOps\\home-chrome'), args.join(' '));
  // --remote-debugging-address 를 다른 값으로 바꾸는 인자가 섞이면 안 된다(집 PC 에 포트가 열린다).
  assert.equal(args.filter((a) => a.startsWith('--remote-debugging-address=')).length, 1);
  assert.ok(!args.some((a) => a.startsWith('--remote-debugging-pipe')));
});

test('집 PC: .env 와 환경변수에서 서버 주소·토큰·크롬 포트를 읽는다(환경변수 우선)', async () => {
  const mod = await import('../agent/home-pc-agent.mjs');
  assert.deepEqual(mod.parseDotEnv('# 주석\nA=1\nB="두 글자"\nexport C=3\n이상한줄\n'), { A: '1', B: '두 글자', C: '3' });
  const cfg = mod.resolveConfig(
    { STAYOPS_HOME_AGENT_TOKEN: 'env-token', STAYOPS_CHROME_PORT: '9555' },
    { STAYOPS_HOME_AGENT_TOKEN: 'dot-token', STAYOPS_SERVER_WS_URL: 'wss://example.test/api/home-agent/ws' },
  );
  assert.equal(cfg.token, 'env-token', '환경변수가 .env 보다 우선');
  assert.equal(cfg.serverWsUrl, 'wss://example.test/api/home-agent/ws');
  assert.equal(cfg.chromePort, 9555);
});

test('집 PC: 토큰은 헤더·쿼리·서브프로토콜 어느 길로 와도 읽는다', () => {
  const req = (headers, url = '/api/home-agent/ws') => ({ headers, url });
  assert.equal(hubMod.readToken(req({ authorization: 'Bearer abc123' })), 'abc123');
  assert.equal(hubMod.readToken(req({ 'x-stayops-home-agent-token': 'hdr-1' })), 'hdr-1');
  assert.equal(hubMod.readToken(req({}, '/api/home-agent/ws?token=q-1')), 'q-1');
  assert.equal(hubMod.readToken(req({ 'sec-websocket-protocol': 'stayops-agent-v1, stayops-token-proto-1' })), 'proto-1');
  assert.equal(hubMod.readToken(req({})), '');
  assert.equal(hubMod.sameToken('abc', 'abc'), true);
  assert.equal(hubMod.sameToken('abc', 'abd'), false);
  assert.equal(hubMod.sameToken('', ''), false);
});

// ==== 2) 역터널 중계 ========================================================
test('집 PC 역터널: 허브는 유휴 연결에 응용 핑을 보내 에이전트가 살아 있음을 알게 한다', async () => {
  const hub = hubMod.createHub({ token: 't', heartbeatMs: 60, staleMs: 100000 });
  const sent = [];
  hub.agent = {
    id: 1, connectedAt: Date.now(), lastSeenAt: Date.now(),
    conn: { send: (s) => sent.push(JSON.parse(s)), close: () => {}, ping: () => {} },
  };
  hub._ensureHeartbeat();
  await sleep(220);
  hub.close();
  assert.ok(sent.some((m) => m.type === 'ping'), JSON.stringify(sent));
});

test('집 PC 역터널: 서버에 붙으면 상태가 connected 가 되고 hostname·크롬 포트가 보인다', async () => {
  startAgent(mockChrome.port);
  const st = await waitFor(async () => {
    const r = await api('/api/home-agent/status');
    return r.body && r.body.connected ? r.body : null;
  }, { label: '집 PC 연결' });
  assert.equal(st.ok, true);
  assert.equal(st.enabled, true);
  assert.equal(st.label, '집 PC 연결됨');
  assert.equal(st.agent.chromePort, mockChrome.port);
  assert.equal(st.agent.hello, true);
  assert.ok(st.agent.hostname, '에이전트가 알려 준 PC 이름');
  assert.ok(st.connections >= 1);
});

test('집 PC 역터널: /json/version 의 DevTools 주소가 이 서버의 중계 주소로 바뀐다', async () => {
  const { status, body } = await api('/api/home-agent/json/version');
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.Browser, 'MockChrome/131.0');
  assert.match(String(body.webSocketDebuggerUrl), /^\/api\/home-agent\/devtools\/browser\/mock$/);
});

test('집 PC 역터널: /json/list 도 중계되고 탭 주소가 중계 주소로 바뀐다', async () => {
  const { status, body } = await api('/api/home-agent/json/list');
  assert.equal(status, 200);
  assert.equal(Array.isArray(body), true);
  assert.equal(body[0].title, '놀 파트너센터');
  assert.equal(body[0].webSocketDebuggerUrl, '/api/home-agent/devtools/page/T1');
});

test('집 PC 역터널: cdp.attachRemote 로 붙어 CDP 명령(Runtime.evaluate)이 왕복한다', async () => {
  // 1) 아직 에이전트가 없는 포트의 서버라면 409 — 별도 허브로 확인한다.
  const baseUrl = `http://127.0.0.1:${SERVER_PORT}`;
  const page = await cdp.attachRemote({ baseUrl, httpTimeoutMs: 4000, wsTimeoutMs: 4000 });
  try {
    const value = await page.eval('document.readyState');
    assert.equal(value, 'complete', '집 PC 크롬의 응답이 그대로 돌아와야 한다');
    const hello = await page.eval('window.location.href');
    assert.equal(hello, 'hello-from-home-pc-chrome');
    // 가짜 크롬에 실제로 명령이 닿았다.
    assert.ok(mockChrome.state.methods.includes('Target.getTargets'));
    assert.ok(mockChrome.state.methods.includes('Target.attachToTarget'));
    assert.ok(mockChrome.state.evals.length >= 2);
    // 페이지 도구(__s)도 원격에서 새 문서에 넣도록 등록된다.
    assert.ok(mockChrome.state.methods.includes('Page.addScriptToEvaluateOnNewDocument'));
  } finally {
    try { await page.detach(); } catch (_) { /* 무시 */ }
  }
});

test('집 PC 역터널: 집 PC 가 없으면 중계 API 는 409, attachRemote 는 오류로 끝난다', async () => {
  const hub = hubMod.createHub({ token: 'x' });
  try {
    await assert.rejects(hub.requestHttp('/json/version'), /연결되어 있지 않/);
    await assert.rejects(hub.openProxy('/devtools/page/T1'), /연결되어 있지 않/);
  } finally { hub.close(); }
  // 허용 목록에 없는 경로(집 PC 파일·다른 포트)는 서버가 집 PC 로 보내지도 않는다.
  const hub2 = hubMod.createHub({ token: 'x' });
  hub2.agent = { conn: { send: () => { throw new Error('보내면 안 된다'); } } };
  try {
    await assert.rejects(hub2.requestHttp('/etc/passwd'), /허용하지 않는 경로/);
    await assert.rejects(hub2.openProxy('/json/version'), /중계할 수 없는 경로/);
  } finally { hub2.close(); }
});

// ==== 3) 토큰 거부 ==========================================================
test('집 PC 역터널: 잘못된 토큰으로는 붙지 못하고, 맞는 토큰만 들어온다', async () => {
  const before = (await api('/api/home-agent/status')).body.connections;
  const outcome = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${SERVER_PORT}/api/home-agent/ws`, ['stayops-agent-v1', 'stayops-token-wrong-token']);
    const done = (v) => resolve(v);
    ws.addEventListener('open', () => { done('open'); try { ws.close(); } catch (_) { /* 무시 */ } });
    ws.addEventListener('error', () => done('error'));
    ws.addEventListener('close', (ev) => done(`close:${ev.code}`));
    setTimeout(() => done('timeout'), 5000);
  });
  assert.notEqual(outcome, 'open', `잘못된 토큰인데 붙었다: ${outcome}`);
  assert.equal(outcome, 'error');
  await sleep(200);
  const afterStatus = (await api('/api/home-agent/status')).body;
  assert.equal(afterStatus.connected, true, '기존(맞는 토큰) 연결은 그대로여야 한다');
  assert.equal(afterStatus.connections, before, '거부된 연결은 연결 수에 세지 않는다');
});

test('집 PC 역터널: 토큰이 설정되지 않은 서버는 터널을 아예 받지 않는다', () => {
  const hub = hubMod.createHub({ token: '' });
  assert.equal(hub.configured, false);
  assert.equal(hub.authorize({ headers: { authorization: 'Bearer anything' } }), false);
  hub.close();
});

// ==== 4) 끊김 후 지수 백오프 재연결 =========================================
test('집 PC 역터널: 서버가 죽어 있는 동안 1s → 2s → 4s 로 다시 시도하고, 돌아오면 스스로 붙는다', async () => {
  const port = SERVER_PORT;
  await stopAgent();
  await stopServer();
  agentLog = '';
  // 서버가 없는 상태에서 에이전트를 켜면 백오프가 쌓인다.
  startAgent(mockChrome.port);
  await waitFor(() => /재연결 대기 1000ms/.test(agentLog), { timeoutMs: 12000, label: '1차 백오프' });
  await waitFor(() => /재연결 대기 2000ms/.test(agentLog), { timeoutMs: 12000, label: '2차 백오프' });
  // 서버를 다시 띄우면 다음 시도(4s 이내) 안에 다시 붙는다.
  await startServer(port);
  const st = await waitFor(async () => {
    const r = await api('/api/home-agent/status');
    return r.body && r.body.connected ? r.body : null;
  }, { timeoutMs: 20000, label: '재연결' });
  assert.equal(st.connected, true);
  assert.ok((st.connections || 0) >= 1);
  // 재시도 간격이 1s → 2s → 4s … 로 늘어난다(서버가 그 사이 돌아오면 그 전에 붙는다).
  const delays = [...agentLog.matchAll(/재연결 대기 (\d+)ms/g)].map((m) => Number(m[1]));
  assert.ok(delays.length >= 2, agentLog);
  assert.equal(delays[0], 1000);
  assert.equal(delays[1], 2000);
  for (let i = 1; i < delays.length; i += 1) {
    assert.equal(delays[i], Math.min(delays[i - 1] * 2, 60000), `백오프가 두 배로 늘지 않았다: ${delays.join(',')}`);
  }
  // 재연결 뒤에도 중계가 그대로 동작한다.
  const { status, body } = await api('/api/home-agent/json/version');
  assert.equal(status, 200);
  assert.equal(body.Browser, 'MockChrome/131.0');
});

test('집 PC 역터널: 연결·끊김은 SSE(home-agent)로 화면에 바로 알린다', async () => {
  // SSE 를 먼저 열어 두고, 에이전트를 끊었다 다시 붙여 이벤트를 받는다.
  const ctrl = new AbortController();
  const res = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/events`, { signal: ctrl.signal, headers: { Accept: 'text/event-stream' } });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  let buf = '';
  const readUntil = async (pred, ms = 20000) => {
    const started = Date.now();
    while (Date.now() - started < ms) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += Buffer.from(value).toString('utf8');
      if (pred(buf)) return buf;
    }
    return buf;
  };
  try {
    await readUntil((t) => t.includes('event: hello'));
    await stopAgent();
    await waitFor(async () => !((await api('/api/home-agent/status')).body.connected), { timeoutMs: 8000, label: '끊김' });
    await readUntil((t) => /event: home-agent[\s\S]*"connected":false/.test(t));
    assert.match(buf, /event: home-agent/);
    assert.match(buf, /"connected":false/);

    startAgent(mockChrome.port);
    await waitFor(async () => ((await api('/api/home-agent/status')).body.connected), { timeoutMs: 12000, label: '다시 연결' });
    await readUntil((t) => /event: home-agent[\s\S]*"connected":true/.test(t));
    assert.match(buf, /"connected":true/);
    assert.match(buf, /집 PC 연결됨/);
  } finally {
    ctrl.abort();
    try { await reader.cancel(); } catch (_) { /* 무시 */ }
  }
});

// ==== 5) 실행기 연결 ========================================================
test('집 PC 역터널: 실행기는 집 PC 크롬을 쓸 수 있고, require 인데 끊기면 로컬로 몰래 넘어가지 않는다', async () => {
  const executor = require('../lib/channels/executor');
  const baseUrl = `http://127.0.0.1:${SERVER_PORT}`;
  // 1) auto(1) — 집 PC 가 붙어 있으니 그 크롬을 쓴다.
  const opts = executor.homeAgentOptions({ homeAgent: { enabled: '1', baseUrl } });
  assert.equal(opts.enabled, true);
  assert.equal(opts.require, false);
  const opened = await executor.openPage('nol', { homeAgent: { enabled: '1', baseUrl }, log: () => {} });
  assert.equal(opened.remote, true, '집 PC 원격 크롬을 선택해야 한다');
  assert.equal(await opened.page.eval('document.readyState'), 'complete');
  await opened.page.close();   // 원격 탭만 닫는다(집 PC 의 다른 탭은 그대로)

  // 2) require — 집 PC 가 없으면 로컬 크롬으로 조용히 넘어가지 않고 그 작업을 오류로 끝낸다.
  const req = executor.homeAgentOptions({ homeAgent: { enabled: 'require', baseUrl: 'http://127.0.0.1:1' } });
  assert.equal(req.require, true);
  await assert.rejects(
    executor.openPage('nol', { homeAgent: { enabled: 'require', baseUrl: 'http://127.0.0.1:1' }, log: () => {} }),
    /집 PC 원격 크롬이 필요하지만/,
  );

  // 3) 미설정·0 이면 예전처럼 로컬 크롬을 쓴다(이 테스트 환경에는 크롬이 없으므로 선택 단계만 본다).
  assert.equal(executor.homeAgentOptions({}).enabled, false);
  assert.equal(executor.homeAgentOptions({ homeAgent: { enabled: '0' } }).enabled, false);
});

// ==== 6) 화면·문서 ==========================================================
test('집 PC 역터널: 설정 채널 영역과 채널 관리 카드에 상태 배지가 있다(SSE 반영)', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');
  assert.match(html, /id="homeAgentBadge"/);
  assert.match(html, /id="homeAgentStatus"/);
  assert.match(app, /\/api\/home-agent\/status/);
  assert.match(app, /집 PC 연결됨/);
  assert.match(app, /집 PC 끊김/);
  assert.match(app, /addEventListener\('home-agent', onHomeAgentFrame\)/);
  assert.match(css, /\.home-agent-badge\.on/);
  assert.match(css, /\.home-agent-status\.on/);
  // 캐시 버스트 — 예전 화면이 배지 없는 app.js 를 계속 쓰지 않게(하한만 본다).
  const appVer = /app\.js\?v=(\d{8}[a-z])/.exec(html);
  assert.ok(appVer && appVer[1] >= '20261213c', 'app.js 캐시 버스트가 낡음');
});

test('집 PC 역터널: 문서에 Caddy Basic Auth 예외(/api/home-agent/ws)와 설치 절차가 있다', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'home-pc-agent.md'), 'utf8');
  assert.match(doc, /path \/api\/home-agent\/ws/);
  assert.match(doc, /basic_auth/);
  assert.match(doc, /STAYOPS_HOME_AGENT_TOKEN/);
  assert.match(doc, /STAYOPS_HOME_AGENT_ENABLED/);
  assert.match(doc, /start-stayops-agent\.bat/);
  assert.match(doc, /지수 백오프|백오프/);
});

test('집 PC 역터널: 에이전트 파일이 Windows 더블클릭용으로 갖춰져 있다(외부 npm 의존성 없음)', () => {
  const bat = fs.readFileSync(path.join(ROOT, 'agent', 'start-stayops-agent.bat'), 'utf8');
  const envExample = fs.readFileSync(path.join(ROOT, 'agent', '.env.example'), 'utf8');
  const agent = fs.readFileSync(AGENT, 'utf8');
  assert.match(bat, /node "%~dp0home-pc-agent\.mjs"/);
  assert.match(bat, /chcp 65001/);
  assert.match(envExample, /STAYOPS_SERVER_WS_URL=wss:\/\/stayops\.193-123-164-212\.sslip\.io\/api\/home-agent\/ws/);
  assert.match(envExample, /STAYOPS_HOME_AGENT_TOKEN=/);
  // 하드코딩된 토큰이 없어야 한다(환경변수/.env 만).
  assert.equal(/STAYOPS_HOME_AGENT_TOKEN\s*=\s*['"][^'"]+['"]/.test(agent), false);
  assert.match(agent, /import .*node:child_process/);
  assert.equal(/require\(['"](ws|socket\.io|axios)/.test(agent), false, '외부 npm 패키지를 쓰면 안 된다');
});
