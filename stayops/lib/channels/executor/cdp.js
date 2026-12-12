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

const DEFAULT_CHROME = process.env.STAYOPS_CHROME || '/usr/bin/google-chrome';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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
  userAgent = DEFAULT_UA,
  locale = 'ko-KR',
  timezone = 'Asia/Seoul',
  extraArgs = [],
  log = () => {},
  connectTimeoutMs = 30000,
} = {}) {
  if (!userDataDir) throw new Error('userDataDir가 필요합니다(채널별 프로필).');
  fs.mkdirSync(userDataDir, { recursive: true });
  const port = await freePort();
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
    `--window-size=${width},${height}`,
    `--lang=${locale}`,
    `--user-agent=${userAgent}`,
    'about:blank',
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

  const targets = await conn.send('Target.getTargets');
  const pageTarget = (targets.targetInfos || []).find((t) => t.type === 'page');
  if (!pageTarget) { await killChrome(proc); throw new Error('브라우저에 페이지 대상을 만들지 못했습니다.'); }
  const attached = await conn.send('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true });
  const sessionId = attached.sessionId;
  const page = new Page({ conn, sessionId, proc, userDataDir, log });
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  try { await page.send('Emulation.setTimezoneOverride', { timezoneId: timezone }); } catch (_) { /* 구버전 무시 */ }
  try { await page.send('Emulation.setLocaleOverride', { locale }); } catch (_) { /* 무시 */ }
  await page.setViewport(width, height);
  return page;
}

module.exports = { launch, freePort, sleep, DEFAULT_CHROME, DEFAULT_UA, Conn, Page };
