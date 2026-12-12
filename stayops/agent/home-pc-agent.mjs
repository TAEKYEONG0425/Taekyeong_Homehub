#!/usr/bin/env node
// StayOps 집 PC 에이전트 — 집 PC 의 '진짜 크롬'을 서버가 쓰게 해 주는 작은 프로그램.
//
// 왜 필요한가
//  haemil 서버(데이터센터)에서 여는 크롬은 IP·브라우저 흔적 때문에 놀·네이버·여기어때의
//  봇 검사(Cloudflare)와 2차 인증에 막힌다. 집 PC 에서 크롬을 띄우고 그 크롬의 CDP(DevTools)를
//  서버로 **아웃바운드** 연결 하나로 넘기면, 서버는 사장님 집 회선·실제 프로필로 일할 수 있다.
//
// 안전 규칙
//  · 집 PC 에 들어오는 포트를 새로 열지 않는다 — 연결은 항상 집 PC → 서버(아웃바운드 WSS) 하나뿐.
//  · 크롬 DevTools 는 127.0.0.1 에만 열린다. 서버가 시킬 수 있는 일은
//    /json/version · /json/list 읽기와 /devtools/... 탭 중계뿐이다(그 밖의 경로는 거절).
//  · 토큰은 .env/환경변수로만 받는다(코드·GitHub 하드코딩 금지). 서버와 같은 값이어야 붙는다.
//  · 끊기면 지수 백오프(1s → 2s → 4s → … → 60s)로 스스로 다시 붙는다.
//
// 실행(Windows): start-stayops-agent.bat 더블클릭  또는  node home-pc-agent.mjs
// 설정: 같은 폴더의 .env (.env.example 참고)
//
// 이 파일은 Node 22 내장 모듈만 쓴다(외부 npm 패키지 없음 — 집 PC 에 npm install 할 일이 없다).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const AGENT_PROTOCOL = 'stayops-agent-v1';
export const TOKEN_PROTOCOL_PREFIX = 'stayops-token-';
export const AGENT_VERSION = '1.0.0';
export const DEFAULT_SERVER_WS_URL = 'wss://stayops.193-123-164-212.sslip.io/api/home-agent/ws';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- 설정 -------------------------------------------------------------------
// .env 는 '없으면 그냥 넘어간다'. 실제 환경변수가 .env 보다 우선한다(창에서 임시로 바꿀 때).
export function parseDotEnv(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const key = t.slice(0, eq).trim().replace(/^export\s+/, '');
    let value = t.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

export function loadDotEnv(dir = HERE) {
  try { return parseDotEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8')); } catch (_) { return {}; }
}

function firstExisting(paths) {
  for (const p of paths) {
    try { if (fs.existsSync(p)) return p; } catch (_) { /* 무시 */ }
  }
  return null;
}

export function defaultChromePath(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const candidates = [
      env.ProgramFiles && path.join(env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ].filter(Boolean);
    return firstExisting(candidates) || candidates[0] || 'chrome.exe';
  }
  if (platform === 'darwin') return firstExisting(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  return firstExisting(['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium']) || '/usr/bin/google-chrome';
}

export function defaultUserDataDir(platform = process.platform, env = process.env) {
  if (platform === 'win32' && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'StayOps', 'home-chrome');
  return path.join(os.homedir(), '.stayops', 'home-chrome');
}

const bool = (v) => /^(1|true|yes|on)$/i.test(String(v == null ? '' : v).trim());

export function resolveConfig(env = process.env, dotenv = {}) {
  const get = (key, fallback = '') => {
    const a = env[key];
    if (a != null && String(a).trim() !== '') return String(a).trim();
    const b = dotenv[key];
    if (b != null && String(b).trim() !== '') return String(b).trim();
    return fallback;
  };
  const num = (key, fallback) => {
    const n = Number(get(key, ''));
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const platform = env.STAYOPS_AGENT_PLATFORM || process.platform;
  return {
    serverWsUrl: get('STAYOPS_SERVER_WS_URL', DEFAULT_SERVER_WS_URL),
    token: get('STAYOPS_HOME_AGENT_TOKEN', ''),
    chromePort: num('STAYOPS_CHROME_PORT', 9222),
    chromePath: get('STAYOPS_CHROME', defaultChromePath(platform, env)),
    userDataDir: get('STAYOPS_CHROME_USER_DATA_DIR', defaultUserDataDir(platform, env)),
    headless: bool(get('STAYOPS_AGENT_HEADLESS', '')),
    width: num('STAYOPS_AGENT_WIDTH', 1280),
    height: num('STAYOPS_AGENT_HEIGHT', 900),
    startUrl: get('STAYOPS_AGENT_START_URL', 'about:blank'),
    connectTimeoutMs: num('STAYOPS_AGENT_CONNECT_TIMEOUT_MS', 30000),
    reconnectMaxMs: num('STAYOPS_AGENT_RECONNECT_MAX_MS', 60000),
    heartbeatTimeoutMs: num('STAYOPS_AGENT_HEARTBEAT_TIMEOUT_MS', 90000),
    chromeArgs: get('STAYOPS_CHROME_EXTRA_ARGS', ''),
    quiet: bool(get('STAYOPS_AGENT_QUIET', '')),
  };
}

// ---- 크롬 -------------------------------------------------------------------
// 127.0.0.1 에만 DevTools 를 연다. --remote-debugging-address 를 빼면 크롬은 기본으로 127.0.0.1 에만 연다.
export function buildChromeArgs(cfg) {
  const extra = String(cfg.chromeArgs || '').split(/\s+/).filter(Boolean);
  return [
    `--remote-debugging-port=${cfg.chromePort}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${cfg.userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,OptimizationHints,MediaRouter',
    // 서버 실행기(cdp.js)와 같은 정도의 자동화 흔적 제거 — 봇 검사 화면이 덜 뜬다.
    '--disable-blink-features=AutomationControlled',
    '--disable-infobars',
    `--window-size=${cfg.width},${cfg.height}`,
    ...(cfg.headless ? ['--headless=new'] : []),
    ...extra,
    cfg.startUrl || 'about:blank',
  ];
}

async function probeChrome(port, { timeoutMs = 1500 } = {}) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const info = await res.json();
    return info && info.webSocketDebuggerUrl ? info : null;
  } catch (_) {
    return null;
  }
}

// 이미 떠 있는 크롬(원격 디버깅 포트가 열린)이 있으면 그대로 쓰고, 없으면 새로 띄운다.
export async function ensureChrome(cfg, log = () => {}) {
  const existing = await probeChrome(cfg.chromePort);
  if (existing) {
    log(`이미 켜져 있는 크롬을 그대로 씁니다 (포트 ${cfg.chromePort}, ${existing.Browser || 'Chrome'}).`);
    return { port: cfg.chromePort, launched: false, proc: null, browser: existing.Browser || null };
  }
  try { fs.mkdirSync(cfg.userDataDir, { recursive: true }); } catch (_) { /* 무시 */ }
  log(`크롬을 띄웁니다: ${cfg.chromePath} (프로필 ${cfg.userDataDir})`);
  let proc;
  try {
    proc = spawn(cfg.chromePath, buildChromeArgs(cfg), { stdio: 'ignore', detached: false });
  } catch (err) {
    const e = new Error(`크롬을 실행하지 못했습니다 (${cfg.chromePath}). STAYOPS_CHROME 에 chrome.exe 경로를 넣어 주세요.`);
    e.code = 'CHROME_SPAWN';
    throw e;
  }
  let exited = null;
  proc.on('exit', (code) => { exited = code; proc.__exited = true; });
  proc.on('error', (err) => { exited = `error:${err && err.message}`; proc.__exited = true; });
  const deadline = Date.now() + cfg.connectTimeoutMs;
  while (Date.now() < deadline) {
    const info = await probeChrome(cfg.chromePort);
    if (info) {
      log(`크롬 DevTools 가 열렸습니다 (포트 ${cfg.chromePort}, ${info.Browser || 'Chrome'}).`);
      return { port: cfg.chromePort, launched: true, proc, browser: info.Browser || null };
    }
    if (proc.__exited) {
      // 이미 같은 프로필로 크롬이 켜져 있으면 새 크롬은 '탭만 열고' 바로 끝난다 → 디버깅 포트가 안 열린다.
      const e = new Error(`크롬이 바로 끝났습니다(exit ${exited}). 같은 프로필(${cfg.userDataDir})로 켜 둔 크롬이 있다면 모두 닫고 다시 실행해 주세요.`);
      e.code = 'CHROME_EXITED';
      throw e;
    }
    await sleep(300);
  }
  const e = new Error(`크롬 DevTools 포트(${cfg.chromePort})가 ${cfg.connectTimeoutMs}ms 안에 열리지 않았습니다.`);
  e.code = 'CHROME_TIMEOUT';
  throw e;
}

// ---- 재연결 지수 백오프 -------------------------------------------------------
// 1s → 2s → 4s → 8s → 16s → 32s → 60s(최대) … 서버가 잠깐 죽어도 1분마다 계속 시도한다.
export function backoffDelay(attempt, { baseMs = 1000, maxMs = 60000 } = {}) {
  const n = Math.max(0, Math.floor(Number(attempt) || 0));
  const raw = baseMs * (2 ** Math.min(n, 20));
  return Math.min(raw, maxMs);
}

// ---- 서버 터널 한 세션 -------------------------------------------------------
function toText(data) {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data)).toString('utf8');
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
  return String(data == null ? '' : data);
}

// 서버에 붙어 메시지를 중계한다. 끊기면 { lastedMs } 로 돌아온다(던지지 않는 것이 원칙).
async function runSession(cfg, chromePort, log, { WebSocketImpl = globalThis.WebSocket } = {}) {
  const startedAt = Date.now();
  const socket = new WebSocketImpl(cfg.serverWsUrl, [AGENT_PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${cfg.token}`]);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { socket.close(); } catch (_) { /* 무시 */ }
      reject(new Error(`서버 연결 시간 초과 (${cfg.serverWsUrl})`));
    }, 15000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`서버에 연결하지 못했습니다 (${cfg.serverWsUrl})`)); });
  });
  log(`서버에 연결되었습니다 → ${cfg.serverWsUrl}`);

  const opens = new Map();
  let lastSeen = Date.now();
  let lastErrText = '';
  const send = (obj) => {
    try { socket.send(JSON.stringify(obj)); return true; } catch (_) { return false; }
  };
  const reply = (obj) => send(obj);

  send({
    type: 'hello', hostname: os.hostname(), platform: `${os.platform()} ${os.release()}`,
    chromePort, version: AGENT_VERSION, agent: 'stayops-home-pc-agent',
  });

  async function handleHttp(msg) {
    const p = String(msg.path || '');
    if (!['/json', '/json/version', '/json/list'].includes(p)) {
      reply({ type: 'http-res', id: msg.id, status: 403, body: JSON.stringify({ error: '허용하지 않는 경로입니다.' }) });
      return;
    }
    try {
      const res = await fetch(`http://127.0.0.1:${chromePort}${p}`, { signal: AbortSignal.timeout(5000) });
      const body = await res.text();
      reply({ type: 'http-res', id: msg.id, status: res.status, body });
    } catch (err) {
      lastErrText = `http:${err && err.message ? err.message : err}`;
      reply({ type: 'http-res', id: msg.id, status: 502, body: JSON.stringify({ error: '집 PC 크롬에 닿지 못했습니다.' }) });
    }
  }

  function handleWsOpen(msg) {
    const p = String(msg.path || '');
    if (!p.startsWith('/devtools/')) {
      reply({ type: 'ws-error', id: msg.id, openId: msg.openId, error: '허용하지 않는 DevTools 경로입니다.' });
      return;
    }
    const openId = String(msg.openId || '');
    const target = new WebSocketImpl(`ws://127.0.0.1:${chromePort}${p}`);
    opens.set(openId, target);
    let opened = false;
    target.addEventListener('open', () => {
      opened = true;
      reply({ type: 'ws-opened', id: msg.id, openId });
    });
    target.addEventListener('message', (ev) => {
      const data = toText(ev.data);
      if (!send({ type: 'ws-message', openId, data })) { /* 서버가 끊기면 아래 close 로 정리된다 */ }
    });
    target.addEventListener('close', () => {
      opens.delete(openId);
      reply({ type: 'ws-closed', openId, code: 1000 });
    });
    target.addEventListener('error', () => {
      if (opened) return;
      opens.delete(openId);
      lastErrText = 'ws:devtools';
      reply({ type: 'ws-error', id: msg.id, openId, error: '집 PC 크롬의 DevTools 탭에 붙지 못했습니다.' });
    });
  }

  const closed = new Promise((resolve) => {
    socket.addEventListener('close', (ev) => resolve({ code: ev && ev.code, reason: ev && ev.reason }));
    socket.addEventListener('error', () => { /* close 가 뒤따른다 */ });
  });

  socket.addEventListener('message', (ev) => {
    lastSeen = Date.now();
    let msg = null;
    try { msg = JSON.parse(toText(ev.data)); } catch (_) { return; }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'ping': reply({ type: 'pong', at: Date.now() }); break;
      case 'hello-ack': log('서버가 연결을 확인했습니다.'); break;
      case 'http': handleHttp(msg); break;
      case 'ws-open': handleWsOpen(msg); break;
      case 'ws-send': {
        const t = opens.get(String(msg.openId || ''));
        if (t) { try { t.send(String(msg.data == null ? '' : msg.data)); } catch (_) { /* 무시 */ } }
        break;
      }
      case 'ws-close': {
        const id = String(msg.openId || '');
        const t = opens.get(id);
        opens.delete(id);
        if (t) { try { t.close(); } catch (_) { /* 무시 */ } }
        break;
      }
      default: break;
    }
  });

  const watchdog = setInterval(() => {
    if (Date.now() - lastSeen > cfg.heartbeatTimeoutMs) {
      log('서버 응답이 오랫동안 없어 연결을 다시 잡습니다.');
      try { socket.close(); } catch (_) { /* 무시 */ }
    }
  }, Math.max(5000, Math.round(cfg.heartbeatTimeoutMs / 3)));
  if (watchdog.unref) watchdog.unref();

  const how = await closed;
  clearInterval(watchdog);
  for (const t of opens.values()) { try { t.close(); } catch (_) { /* 무시 */ } }
  opens.clear();
  const lastedMs = Date.now() - startedAt;
  log(`서버 연결이 끝났습니다 (code ${how && how.code != null ? how.code : '?'}, ${Math.round(lastedMs / 1000)}초 유지)${lastErrText ? ` — 마지막 오류 ${lastErrText}` : ''}`);
  return { lastedMs };
}

// ---- 메인 루프 ---------------------------------------------------------------
export async function main({ env = process.env, dotenv = loadDotEnv(), log = console.log } = {}) {
  const cfg = resolveConfig(env, dotenv);
  if (!cfg.token) {
    log('[오류] STAYOPS_HOME_AGENT_TOKEN 이 없습니다. 같은 폴더 .env 에 서버와 같은 토큰을 넣어 주세요(.env.example 참고).');
    return { ok: false, code: 'no_token' };
  }
  log(`StayOps 집 PC 에이전트 v${AGENT_VERSION} 시작 — 서버 ${cfg.serverWsUrl} · 크롬 포트 ${cfg.chromePort}`);
  let chrome = null;
  let attempt = 0;
  while (true) {
    try {
      if (chrome && !(await probeChrome(chrome.port, { timeoutMs: 1000 }))) {
        log('크롬이 닫힌 것 같습니다 — 다시 확인합니다.');
        chrome = null;
      }
      if (!chrome) chrome = await ensureChrome(cfg, log);
      const { lastedMs } = await runSession(cfg, chrome.port, log);
      // 30초 넘게 붙어 있었다면 '정상 연결'로 보고 백오프를 처음부터 다시 센다.
      if (lastedMs > 30000) attempt = 0;
    } catch (err) {
      log(`연결 오류: ${err && err.message ? err.message : err}`);
      if (err && /^CHROME_/.test(String(err.code || ''))) chrome = null;
    }
    const delay = backoffDelay(attempt, { maxMs: cfg.reconnectMaxMs });
    attempt += 1;
    log(`재연결 대기 ${delay}ms (시도 ${attempt})`);
    await sleep(delay);
  }
}

const invokedDirectly = (() => {
  try { return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href; } catch (_) { return false; }
})();

if (invokedDirectly) {
  const quiet = bool(process.env.STAYOPS_AGENT_QUIET);
  const log = quiet ? () => {} : (...args) => console.log(...args);
  const stop = () => { log('에이전트를 멈춥니다.'); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  main({ log }).catch((err) => {
    console.error('예기치 못한 오류:', err && err.stack ? err.stack : err);
    process.exit(1);
  });
}
