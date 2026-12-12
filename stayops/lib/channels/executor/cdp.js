// StayOps — 아주 작은 Chrome DevTools Protocol(CDP) 클라이언트.
//
// 외부 라이브러리(puppeteer/playwright) 없이 Node 22의 내장 WebSocket만 쓴다.
// haemil 서버는 메모리 1GB라서 브라우저 자동화 라이브러리 묶음을 올리지 않는다.
//
// 하는 일
//  1) google-chrome 을 headless로 띄운다(프로필 디렉터리를 채널별로 고정 → 쿠키 유지).
//  2) /json/version 으로 DevTools WebSocket 주소를 받아 붙는다.
//  3) 페이지 하나를 열고 navigate / evaluate / screenshot / waitFor 만 제공한다.
//
// 이 파일은 '브라우저를 다루는 최소 도구'일 뿐, 어떤 사이트를 어떻게 바꿀지는
// lib/channels/executor/sites/*.js 가 정한다.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
// 페이지 안 도구(__s) 원문 — 붙는 순간과 모든 새 문서에 먼저 넣는다.
//  (2026-12-12 실서버: cdp.attach 로 붙은 '직접 로그인' 창에서 페이지가 다시 그려지면
//   __s 가 사라져 `ReferenceError: __s is not defined` 로 자동 입력이 실패했다.)
const pageAgent = require('./page-agent');

const DEFAULT_CHROME = process.env.STAYOPS_CHROME || '/usr/bin/google-chrome';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// CDP 키 이벤트 정의 — Enter 는 '\r' 텍스트까지 넣어야 페이지가 키 입력으로 받는다.
const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 },
};

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

class Conn {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch (_) { return; }
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        const key = msg.method + (msg.sessionId ? `:${msg.sessionId}` : '');
        for (const cb of this.listeners.get(key) || []) { try { cb(msg.params); } catch (_) { /* ignore */ } }
        for (const cb of this.listeners.get(msg.method) || []) { try { cb(msg.params); } catch (_) { /* ignore */ } }
      }
    });
  }

  on(event, cb) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(cb);
  }

  send(method, params = {}, { sessionId = null, timeoutMs = 30000 } = {}) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 시간 초과: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.ws.send(JSON.stringify(payload)); } catch (err) { clearTimeout(timer); this.pending.delete(id); reject(err); }
    });
  }

  close() { try { this.ws.close(); } catch (_) { /* ignore */ } }
}

class Page {
  constructor({ conn, sessionId, proc, userDataDir, log }) {
    this.conn = conn;
    this.sessionId = sessionId;
    this.proc = proc;
    this.userDataDir = userDataDir;
    this.log = log || (() => {});
  }

  async send(method, params = {}, opts = {}) {
    return this.conn.send(method, params, { ...opts, sessionId: this.sessionId });
  }

  async url() {
    const r = await this.eval('location.href');
    return typeof r === 'string' ? r : '';
  }

  // ---- 실제 입력(사람이 쓰는 것과 같은 신뢰된 이벤트) --------------------------
  // 왜 필요한가(2026-12-12 haemil 실서버): 네이버 로그인(nid.naver.com/nidlogin.login)은
  // 로그인 버튼이 `<button type="button">` + JS 핸들러라서, 페이지 스크립트로 만든
  // 합성 이벤트(dispatchEvent(new MouseEvent('click')))로는 폼 제출이 일어나지 않았다.
  // CDP Input.* 로 보낸 입력은 브라우저가 진짜 사용자 입력으로 처리한다.
  //  - 좌표는 뷰포트 CSS 픽셀(getBoundingClientRect 기준)
  async mouseClick(x, y, { button = 'left', clickCount = 1 } = {}) {
    const cx = Math.round(Number(x));
    const cy = Math.round(Number(y));
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new Error('마우스 클릭 좌표가 올바르지 않습니다.');
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none', buttons: 0 });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button, buttons: 1, clickCount });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button, buttons: 0, clickCount });
    return { x: cx, y: cy };
  }

  // 키 입력(Enter 로 폼 제출). keyDown 에 text:'\r' 을 함께 넣어야 제출된다.
  async pressKey(key = 'Enter') {
    const def = KEYS[key] || KEYS.Enter;
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...def });
    const up = { ...def };
    delete up.text;
    delete up.unmodifiedText;
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...up });
    return def.key;
  }

  async title() {
    const r = await this.eval('document.title');
    return typeof r === 'string' ? r : '';
  }

  // 페이지 안에서 식을 실행하고 JSON 값을 돌려받는다.
  async eval(expression, { timeoutMs = 30000 } = {}) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
      timeout: timeoutMs,
    }, { timeoutMs: timeoutMs + 5000 });
    if (r && r.exceptionDetails) {
      const d = r.exceptionDetails;
      const text = (d.exception && (d.exception.description || d.exception.value)) || d.text || '페이지 스크립트 오류';
      const err = new Error(String(text).split('\n')[0].slice(0, 300));
      err.pageError = true;
      throw err;
    }
    return r && r.result ? r.result.value : undefined;
  }

  async goto(url, { timeoutMs = 45000, settleMs = 800, textWaitMs = 8000 } = {}) {
    this.log(`  goto ${url}`);
    await this.send('Page.navigate', { url }, { timeoutMs });
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const state = await this.eval('document.readyState');
        if (state === 'complete') break;
      } catch (_) { /* 새 문서 로딩 중 */ }
      await sleep(250);
    }
    // SPA(Vue·React)는 readyState=complete 뒤에 화면을 그린다 —
    // 빈 화면을 증거로 남기지 않도록 본문 글자가 생길 때까지 조금 기다린다.
    const textStart = Date.now();
    while (Date.now() - textStart < textWaitMs) {
      try {
        const len = await this.eval('(document.body && document.body.innerText ? document.body.innerText.trim().length : 0)');
        if (Number(len) > 30) break;
      } catch (_) { /* 무시 */ }
      await sleep(300);
    }
    if (settleMs) await sleep(settleMs);
    return this.url();
  }

  // 조건식이 true가 될 때까지 기다린다. false면 시간 초과 오류.
  async waitFor(expression, { timeoutMs = 20000, intervalMs = 300, label = null } = {}) {
    const start = Date.now();
    let last = null;
    while (Date.now() - start < timeoutMs) {
      try {
        last = await this.eval(`Boolean(${expression})`);
        if (last === true) return true;
      } catch (_) { /* 로딩 중 */ }
      await sleep(intervalMs);
    }
    const err = new Error(`조건 대기 시간 초과: ${label || expression}`);
    err.timeout = true;
    throw err;
  }

  async screenshot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, { timeoutMs: 30000 });
    if (!r || !r.data) return null;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }

  async setViewport(width, height) {
    try {
      await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    } catch (_) { /* 무시 */ }
  }

  async close() {
    try { await this.send('Page.close', {}, { timeoutMs: 5000 }); } catch (_) { /* ignore */ }
    try { this.conn.close(); } catch (_) { /* ignore */ }
    return killChrome(this.proc);
  }

  // 붙어 있던 세션만 놓는다 — 크롬(사용자가 보는 창)은 그대로 둔다.
  //  직접 로그인 창처럼 '이미 떠 있는 크롬'에 붙었을 때는 close() 를 부르면 안 된다
  //  (Page.close 는 그 탭을 닫아 버린다).
  async detach() { try { this.conn.close(); } catch (_) { /* ignore */ } }
}

function killChrome(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.killed) return resolve();
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) { /* ignore */ } resolve(); }, 4000);
    proc.once('exit', () => { clearTimeout(timer); resolve(); });
    try { proc.kill('SIGTERM'); } catch (_) { clearTimeout(timer); resolve(); }
  });
}

// chrome 실행 → 페이지 1개 열기
async function launch({
  executablePath = DEFAULT_CHROME,
  userDataDir,
  headless = true,
  width = 1440,
  height = 1100,
  userAgent = process.env.STAYOPS_USER_AGENT || DEFAULT_UA,
  locale = process.env.STAYOPS_LOCALE || 'ko-KR',
  timezone = 'Asia/Seoul',
  extraArgs = [],
  stealth = true,
  log = () => {},
  connectTimeoutMs = 30000,
} = {}) {
  if (!userDataDir) throw new Error('userDataDir가 필요합니다(채널별 프로필).');
  fs.mkdirSync(userDataDir, { recursive: true });
  const port = await freePort();
  const envExtra = String(process.env.STAYOPS_CHROME_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);
  const args = [
    headless ? '--headless=new' : '--start-maximized',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=Translate,OptimizationHints,MediaRouter',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-sandbox',
    '--no-zygote',
    '--disable-extensions',
    '--mute-audio',
    '--hide-scrollbars',
    '--password-store=basic',
    '--use-mock-keychain',
    // 봇 검사(Cloudflare Turnstile) 완화 — 자동화 표시를 줄인다.
    ...(stealth ? ['--disable-blink-features=AutomationControlled', '--disable-infobars'] : []),
    `--window-size=${width},${height}`,
    `--lang=${locale}`,
    `--user-agent=${userAgent}`,
    'about:blank',
    ...envExtra,
    ...extraArgs,
  ];
  const proc = spawn(executablePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-4000); });
  proc.on('error', (err) => { stderr += `\nspawn error: ${err.message}`; });

  const start = Date.now();
  let wsUrl = null;
  while (Date.now() - start < connectTimeoutMs) {
    if (proc.exitCode != null) throw new Error(`Chrome이 바로 종료되었습니다(exit ${proc.exitCode}): ${stderr.slice(-600)}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2500) });
      if (res.ok) {
        const info = await res.json();
        if (info && info.webSocketDebuggerUrl) { wsUrl = info.webSocketDebuggerUrl; break; }
      }
    } catch (_) { /* 아직 뜨는 중 */ }
    await sleep(300);
  }
  if (!wsUrl) {
    await killChrome(proc);
    throw new Error(`Chrome DevTools 접속 실패(포트 Overlay ${port}): ${stderr.slice(-600)}`);
  }

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DevTools WebSocket 연결 시간 초과')), 15000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
    ws.addEventListener('error', (e) => { clearTimeout(timer); reject(new Error(`DevTools WebSocket 오류: ${e.message || 'error'}`)); });
  });
  const conn = new Conn(ws);
  try {
    return await bindPage(conn, {
      proc, userDataDir, log, timezone, locale,
      viewport: { width, height }, enableStealth: stealth,
    });
  } catch (err) {
    await killChrome(proc);
    throw err;
  }
}

// DevTools 연결(conn)에 페이지 하나를 붙여 조작할 수 있게 돌려준다.
//  - preferHttpPage: about:blank 대신 실제 http(s) 탭을 고른다(이미 떠 있는 크롬에 붙을 때).
//  - viewport: null 이면 창 크기를 건드리지 않는다(사용자가 보는 원격 화면을 줄이지 않으려고).
async function bindPage(conn, {
  proc = null, userDataDir = null, log = () => {},
  preferHttpPage = false, timezone = 'Asia/Seoul', locale = 'ko-KR',
  viewport = null, enableStealth = false, injectAgent = true,
} = {}) {
  const targets = await conn.send('Target.getTargets');
  const pages = (targets.targetInfos || []).filter((t) => t.type === 'page');
  const pageTarget = (preferHttpPage ? pages.find((t) => /^https?:/i.test(String(t.url || ''))) : null) || pages[0];
  if (!pageTarget) throw new Error('브라우저에 페이지 대상을 만들지 못했습니다.');
  const attached = await conn.send('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true });
  const page = new Page({ conn, sessionId: attached.sessionId, proc, userDataDir, log });
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  if (timezone) { try { await page.send('Emulation.setTimezoneOverride', { timezoneId: timezone }); } catch (_) { /* 구버전 무시 */ } }
  if (locale) { try { await page.send('Emulation.setLocaleOverride', { locale }); } catch (_) { /* 무시 */ } }
  if (viewport && viewport.width && viewport.height) await page.setViewport(viewport.width, viewport.height);
  // 페이지 도구(__s)를 '지금 문서'와 '앞으로 열리는 모든 문서'에 넣는다.
  //  - 지금 넣기만 하면 페이지가 한 번 다시 그려질 때 사라진다(실서버 cdp.attach 사고).
  //  - 실패해도 붙기는 계속한다 — 부르는 쪽(helpers.evalWithAgent)이 필요할 때 다시 넣는다.
  if (injectAgent) {
    try { await page.send('Page.addScriptToEvaluateOnNewDocument', { source: pageAgent.SOURCE }); } catch (_) { /* 구버전 무시 */ }
    try { await page.eval(pageAgent.SOURCE); } catch (_) { /* 아직 로딩 중 — evalWithAgent 가 다시 넣는다 */ }
  }
  // navigator.webdriver 같은 자동화 표시를 지운다(모든 새 문서에 먼저 넣는다).
  if (enableStealth) {
    try {
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: STEALTH_SOURCE });
      await page.eval(STEALTH_SOURCE);
    } catch (_) { /* 무시 */ }
  }
  return page;
}

// 이미 떠 있는 크롬(--remote-debugging-port)에 붙는다 — 크롬을 띄우지도, 죽이지도 않는다.
//  쓰는 곳: 채널 '직접 로그인' 창에서 저장된 아이디/비밀번호를 미리 채워 두기.
//  실패는 전부 Error 로 던진다 — 부르는 쪽이 조용히 건너뛰고 창은 그대로 살아 있어야 한다.
async function attach({
  port,
  proc = null,
  log = () => {},
  isAlive = null,
  connectTimeoutMs = 8000,
  wsTimeoutMs = 8000,
  timezone = null,
  locale = null,
  preferHttpPage = true,
  injectAgent = true,
  wsRetries = 1,
} = {}) {
  const p = Number(port);
  if (!p || p <= 0) throw new Error('DevTools 포트가 없습니다.');
  const start = Date.now();
  let wsUrl = null;
  while (Date.now() - start < connectTimeoutMs) {
    if (isAlive && isAlive() === false) throw new Error('크롬이 이미 종료되었습니다.');
    if (proc && proc.exitCode != null) throw new Error(`크롬이 이미 종료되었습니다(exit ${proc.exitCode}).`);
    try {
      const res = await fetch(`http://127.0.0.1:${p}/json/version`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const info = await res.json();
        if (info && info.webSocketDebuggerUrl) { wsUrl = info.webSocketDebuggerUrl; break; }
      }
    } catch (_) { /* 아직 뜨는 중 */ }
    await sleep(200);
  }
  if (!wsUrl) throw new Error(`DevTools 접속 실패(포트 ${p})`);

  // DevTools 목록은 떴는데 WebSocket 이 아직 안 받는 순간이 있다(크롬이 막 뜰 때) —
  //  한 번 더 붙어 본다. 두 번째도 안 되면 그때 오류로 끝낸다.
  let ws = null;
  let lastErr = null;
  for (let attempt = 0; attempt <= Math.max(0, Number(wsRetries) || 0); attempt += 1) {
    const socket = new WebSocket(wsUrl);
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('DevTools WebSocket 연결 시간 초과')), wsTimeoutMs);
        socket.addEventListener('open', () => { clearTimeout(timer); resolve(); });
        socket.addEventListener('error', (e) => { clearTimeout(timer); reject(new Error(`DevTools WebSocket 오류: ${e.message || 'error'}`)); });
      });
      ws = socket;
      break;
    } catch (err) {
      lastErr = err;
      try { socket.close(); } catch (_) { /* 무시 */ }
      if (isAlive && isAlive() === false) break;
      await sleep(300);
    }
  }
  if (!ws) throw lastErr || new Error(`DevTools WebSocket 오류(포트 ${p})`);
  const conn = new Conn(ws);
  // 붙기만 한다 — proc 은 넘기지 않는다(detach/close 가 이 창을 죽이면 안 된다).
  return bindPage(conn, { proc: null, userDataDir: null, log, preferHttpPage, timezone, locale, viewport: null, injectAgent });
}

// ---- 집 PC 원격 CDP (StayOps 서버의 집 PC 역터널 경유) ---------------------
//  집 PC 에이전트(agent/home-pc-agent.mjs)가 아웃바운드 WSS 로 StayOps 서버에 붙어 있으면
//  서버가 /api/home-agent/json/* 와 /api/home-agent/devtools/<경로> 로 그 크롬의 CDP 를 중계한다.
//  그래서 haemil 서버(또는 그 브리지)는 '집 PC 의 실제 크롬·실제 회선'에 그대로 붙어 일할 수 있다.
//  (Node 22 내장 WebSocket 만 쓴다 — 외부 라이브러리 없음.)
function wsUrlFrom(baseUrl, wsPath) {
  const u = new URL(String(baseUrl));
  const proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
  const p = String(wsPath || '');
  if (/^wss?:/i.test(p)) return p;
  return `${proto}//${u.host}${p.startsWith('/') ? '' : '/'}${p}`;
}

// 집 PC 에이전트 연결 상태 — 서버가 알려 주는 값 그대로.
async function homeAgentStatus({ baseUrl, token = '', timeoutMs = 4000 } = {}) {
  if (!baseUrl) throw new Error('집 PC 서버 주소가 없습니다.');
  const res = await fetch(`${String(baseUrl).replace(/\/$/, '')}/api/home-agent/status`, {
    headers: token ? { 'x-stayops-home-agent-token': token } : {},
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`집 PC 상태를 읽지 못했습니다(${res.status}).`);
  return res.json();
}

// 집 PC 의 크롬에 붙는다 — cdp.attach 와 같은 Page 를 돌려준다.
//  · 집 PC 에이전트가 끊겨 있으면 서버가 409 로 알려 준다 → 부르는 쪽이 로컬 실행으로 되돌아간다.
async function attachRemote({
  baseUrl, token = '', httpTimeoutMs = 6000, wsTimeoutMs = 10000,
  preferHttpPage = true, injectAgent = true,
  timezone = 'Asia/Seoul', locale = 'ko-KR', log = () => {},
  wsRetries = 1,
} = {}) {
  if (!baseUrl) throw new Error('집 PC 서버 주소가 없습니다.');
  const root = String(baseUrl).replace(/\/$/, '');
  const headers = token ? { 'x-stayops-home-agent-token': token } : {};
  let info = null;
  try {
    const res = await fetch(`${root}/api/home-agent/json/version`, { headers, signal: AbortSignal.timeout(httpTimeoutMs) });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `집 PC 크롬에 닿지 못했습니다(${res.status}).`);
    }
    info = await res.json();
  } catch (err) {
    throw new Error(`집 PC 크롬에 닿지 못했습니다: ${err && err.message ? err.message : err}`);
  }
  if (!info || !info.webSocketDebuggerUrl) throw new Error('집 PC 크롬의 DevTools 주소를 받지 못했습니다.');
  const wsUrl = wsUrlFrom(root, info.webSocketDebuggerUrl);
  let ws = null;
  let lastErr = null;
  for (let attempt = 0; attempt <= Math.max(0, Number(wsRetries) || 0); attempt += 1) {
    const socket = new WebSocket(wsUrl);
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('집 PC DevTools 연결 시간 초과')), wsTimeoutMs);
        socket.addEventListener('open', () => { clearTimeout(timer); resolve(); });
        socket.addEventListener('error', (e) => { clearTimeout(timer); reject(new Error(`집 PC DevTools 연결 오류: ${e.message || 'error'}`)); });
      });
      ws = socket;
      break;
    } catch (err) {
      lastErr = err;
      try { socket.close(); } catch (_) { /* 무시 */ }
      await sleep(300);
    }
  }
  if (!ws) throw lastErr || new Error('집 PC DevTools 연결 오류');
  const conn = new Conn(ws);
  log(`  집 PC 크롬에 붙었습니다 (${info.Browser || 'Chrome'})`);
  // 붙기만 한다 — 집 PC 의 크롬 창을 죽이지 않는다(proc 없음).
  return bindPage(conn, { proc: null, userDataDir: null, log, preferHttpPage, timezone, locale, viewport: null, injectAgent });
}

// 봇 검사 완화용 최소 스크립트 — 자동화 흔적만 지운다(사이트를 속여 조작하지 않는다).
const STEALTH_SOURCE = `(() => {
  try {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    if (!navigator.languages || navigator.languages.length === 0) Object.defineProperty(navigator, 'languages', { get: () => ['ko-KR', 'ko', 'en-US', 'en'] });
    Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
    if (navigator.permissions && navigator.permissions.query) {
      const q = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (p) => (p && p.name === 'notifications' ? Promise.resolve({ state: Notification.permission }) : q(p));
    }
    if (!window.chrome) window.chrome = { runtime: {} };
  } catch (_) { /* 무시 */ }
})();`;

// 외부 PC에서 로그인해 추출한 쿠키/ storageState JSON 을 이 브라우저에 넣는다.
//  - Playwright: { cookies:[{name,value,domain,path,...}], origins:[{origin,localStorage:[{name,value}]}] }
//  - 쿠키 편집기 내보내기: [{name,value,domain,...}] 배열 그대로도 받는다.
// 쿠키 값은 로그에 쓰지 않는다(개수·도메인만).
function normalizeStorageState(state) {
  const list = Array.isArray(state) ? state : (state && Array.isArray(state.cookies) ? state.cookies : []);
  const origins = (!Array.isArray(state) && state && Array.isArray(state.origins)) ? state.origins : [];
  const sameSite = (v) => {
    const s = String(v || '').toLowerCase();
    if (s === 'strict' || s === 'lax' || s === 'none') return s.charAt(0).toUpperCase() + s.slice(1);
    return undefined;
  };
  const cookies = [];
  for (const c of list) {
    if (!c || !c.name || c.value == null) continue;
    const domain = String(c.domain || '').trim();
    if (!domain) continue;
    const rawExp = c.expires != null ? c.expires : (c.expirationDate != null ? c.expirationDate : null);
    cookies.push({
      name: String(c.name),
      value: String(c.value),
      domain,
      path: String(c.path || '/'),
      secure: Boolean(c.secure),
      httpOnly: Boolean(c.httpOnly),
      sameSite: sameSite(c.sameSite),
      expires: rawExp != null && Number.isFinite(Number(rawExp)) ? Math.round(Number(rawExp)) : undefined,
    });
  }
  const cleanOrigins = origins
    .filter((o) => o && typeof o.origin === 'string' && /^https?:\/\//.test(o.origin))
    .map((o) => ({
      origin: o.origin,
      localStorage: (Array.isArray(o.localStorage) ? o.localStorage : [])
        .filter((it) => it && it.name != null)
        .map((it) => ({ name: String(it.name), value: String(it.value == null ? '' : it.value) })),
    }));
  return { cookies, origins: cleanOrigins };
}

async function applyStorageState(page, state, { log = () => {}, settleMs = 400 } = {}) {
  const { cookies, origins } = normalizeStorageState(state);
  if (!cookies.length && !origins.length) return { cookies: 0, origins: 0 };
  try { await page.send('Network.enable'); } catch (_) { /* 구버전 무시 */ }
  let set = 0;
  for (const c of cookies) {
    const params = { ...c };
    if (params.expires == null) delete params.expires;
    if (params.sameSite == null) delete params.sameSite;
    try {
      const r = await page.send('Network.setCookie', params);
      if (r && r.success === false) throw new Error('cookie rejected');
      set += 1;
    } catch (_) {
      // domain 대신 url 로 한 번 더 시도(호스트 전용 쿠키·도메인 불일치)
      try {
        const retry = { ...params };
        delete retry.domain;
        const host = c.domain.replace(/^\./, '');
        retry.url = `https://${host}${c.path || '/'}`;
        const r2 = await page.send('Network.setCookie', retry);
        if (!r2 || r2.success !== false) set += 1;
      } catch (_) { /* 못 넣은 쿠키는 건너뛴다 */ }
    }
  }
  let originsSet = 0;
  for (const o of origins) {
    if (!o.localStorage.length) continue;
    try {
      await page.goto(o.origin, { settleMs });
      const n = await page.eval(`(() => {
        const items = ${JSON.stringify(o.localStorage)};
        let n = 0;
        for (const it of items) { try { localStorage.setItem(it.name, it.value); n += 1; } catch (_) { /* 무시 */ } }
        return n;
      })()`);
      originsSet += Number(n) || 0;
    } catch (_) { /* 무시 */ }
  }
  log(`  세션 가져오기: 쿠키 ${set}/${cookies.length}개, localStorage ${originsSet}개 (${origins.length}개 origin)`);
  return { cookies: set, origins: originsSet };
}

module.exports = {
  launch, attach, attachRemote, homeAgentStatus, freePort, sleep, applyStorageState, normalizeStorageState,
  STEALTH_SOURCE, DEFAULT_CHROME, DEFAULT_UA, KEYS, Conn, Page,
};
