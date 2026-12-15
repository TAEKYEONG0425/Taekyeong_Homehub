import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { createApp } from '../lib/app.mjs';

export function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'homehub-test-'));
}

/**
 * 테스트용 서버. 포트 0으로 띄워 병렬 테스트끼리 부딪히지 않는다.
 * dataDir을 넘기면 같은 상태 파일로 다시 띄울 수 있다(영속화 테스트).
 */
export async function startTestServer({ env = {}, dataDir = null, fetchImpl = null, lookupImpl = null, allowLocalIcs = true, ttsSynthesize = null } = {}) {
  const dir = dataDir || tempDir();
  // 릴레이는 키가 없으면 401로 닫힌다(fail-closed). 기존 테스트가 큐 흐름 자체를 보므로
  // 명시하지 않으면 테스트용 릴레이 키를 넣고, 아래 get/post가 릴레이 경로에만 헤더를 붙인다.
  // HOMEHUB_RELAY_KEY를 직접 넘긴 테스트(빈 문자열 포함)는 그 값을 그대로 쓰고 헤더도 직접 책임진다.
  const relayKeyExplicit = 'HOMEHUB_RELAY_KEY' in env;
  const merged = {
    HOMEHUB_RELAY_KEY: 'test-relay-key',
    ...env,
    HOMEHUB_DATA_DIR: dir,
    HOMEHUB_STATE_FILE: env.HOMEHUB_STATE_FILE || path.join(dir, 'state.json'),
    // 테스트는 인터넷 없이 돌아야 하므로 실시간 날씨 조회는 기본으로 끈다(날씨 테스트만 WEATHER_LIVE=1).
    WEATHER_LIVE: env.WEATHER_LIVE || '0',
  };
  const config = loadConfig(merged);
  const app = createApp({
    config,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(lookupImpl ? { lookupImpl } : {}),
    // TTS 테스트는 인터넷 없이 가짜 합성기를 넣는다.
    ...(ttsSynthesize ? { ttsSynthesize } : {}),
    // 테스트에서만: 로컬 가짜 ICS 서버(127.0.0.1)를 쓰기 위한 구멍. 서버 코드는 이 값을 받지 않는다.
    icsHostAllowlist: allowLocalIcs ? ['127.0.0.1'] : [],
  });
  const server = http.createServer(app.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let closed = false;

  function relayHeaders(pathname, headers) {
    if (relayKeyExplicit || !String(pathname).startsWith('/api/relay/')) return headers;
    const has = Object.keys(headers).some((k) => ['x-homehub-key', 'authorization'].includes(k.toLowerCase()));
    return has ? headers : { 'X-Homehub-Key': 'test-relay-key', ...headers };
  }

  return {
    base,
    app,
    config,
    dataDir: dir,
    server,
    async close({ cleanup = !dataDir } = {}) {
      if (closed) return;
      closed = true;
      await new Promise((resolve) => server.close(resolve));
      if (cleanup) fs.rmSync(dir, { recursive: true, force: true });
    },
    async get(pathname, headers = {}) {
      const res = await fetch(base + pathname, { headers: relayHeaders(pathname, headers) });
      const body = await res.json().catch(() => null);
      return { status: res.status, body, headers: res.headers };
    },
    async post(pathname, payload, headers = {}) {
      const res = await fetch(base + pathname, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...relayHeaders(pathname, headers) },
        body: JSON.stringify(payload ?? {}),
      });
      const body = await res.json().catch(() => null);
      return { status: res.status, body, headers: res.headers };
    },
    async patch(pathname, payload, headers = {}) {
      const res = await fetch(base + pathname, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(payload ?? {}),
      });
      const body = await res.json().catch(() => null);
      return { status: res.status, body, headers: res.headers };
    },
    async delete(pathname, headers = {}) {
      const res = await fetch(base + pathname, { method: 'DELETE', headers });
      const body = await res.json().catch(() => null);
      return { status: res.status, body, headers: res.headers };
    },
  };
}

/** 테스트용 가짜 NORR 방 서버. 받은 글은 received에 쌓인다. */
export async function startFakeNorr({ room = 'room1' } = {}) {
  const received = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(raw || '{}');
        } catch {
          body = { raw };
        }
        received.push({ url: req.url, headers: req.headers, body });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, id: received.length }));
      });
      return;
    }
    if (req.url?.startsWith(`/api/rooms/${room}/messages`)) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, messages: [] }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"ok":false}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    received,
    room,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/**
 * 프론트엔드 검사용 가짜 DOM. app.js를 vm에서 실제로 실행하고,
 * #id 참조와 innerHTML로 생긴 id를 모두 등록해 준다.
 */
const HARNESS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function createHarness(sourceHtml, options = {}) {
  const byId = new Map();
  const selectorEls = new Map();

  function makeClassList() {
    const set = new Set();
    return {
      add: (...names) => names.forEach((n) => set.add(n)),
      remove: (...names) => names.forEach((n) => set.delete(n)),
      toggle: (name, force) => {
        const on = force === undefined ? !set.has(name) : Boolean(force);
        if (on) set.add(name);
        else set.delete(name);
        return on;
      },
      contains: (name) => set.has(name),
    };
  }

  function register(id) {
    if (!byId.has(id)) byId.set(id, createEl('div', id));
    return byId.get(id);
  }

  function createEl(tag = 'div', id = '') {
    const node = {
      tagName: String(tag).toUpperCase(),
      id,
      className: '',
      textContent: '',
      value: '',
      hidden: false,
      disabled: false,
      complete: true,
      naturalWidth: 0,
      dataset: {},
      attrs: {},
      children: [],
      childElementCount: 0,
      style: { setProperty() {}, width: '' },
      classList: makeClassList(),
      _html: '',
      setAttribute(name, value) { node.attrs[name] = String(value); },
      getAttribute(name) { return name in node.attrs ? node.attrs[name] : null; },
      removeAttribute(name) { delete node.attrs[name]; },
      addEventListener() {},
      removeEventListener() {},
      appendChild(child) {
        node.children.push(child);
        node.childElementCount = node.children.length;
        return child;
      },
      remove() {},
      focus() {},
      closest() { return null; },
      querySelector() { return createEl('div'); },
      querySelectorAll() { return []; },
    };
    Object.defineProperty(node, 'innerHTML', {
      get() { return node._html; },
      set(value) {
        node._html = String(value);
        const ids = [...node._html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
        node.children = ids.map((childId) => register(childId));
        node.childElementCount = node.children.length;
      },
    });
    return node;
  }

  for (const match of sourceHtml.matchAll(/\bid="([^"]+)"/g)) register(match[1]);

  const document = {
    hidden: false,
    readyState: 'complete',
    activeElement: null,
    body: createEl('body'),
    documentElement: createEl('html'),
    createElement: (tag) => createEl(tag),
    getElementById: (id) => register(id),
    querySelector(selector) {
      if (selector.startsWith('#')) return register(selector.slice(1));
      if (!selectorEls.has(selector)) selectorEls.set(selector, createEl('div'));
      return selectorEls.get(selector);
    },
    querySelectorAll() { return []; },
    addEventListener() {},
  };

  const sandbox = {
    console,
    document,
    localStorage: { getItem: () => null, setItem() {} },
    fetch: options.fetch || (() => Promise.reject(new Error('offline'))),
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    AbortController,
    URL,
    encodeURIComponent,
    decodeURIComponent,
    Math,
    Date,
    JSON,
    Promise,
    navigator: { userAgent: 'node-test' },
  };
  // 테스트가 넣고 싶은 전역(Audio·speechSynthesis 같은 브라우저 API)을 덮어쓸 수 있다.
  if (options.globals) Object.assign(sandbox, options.globals);
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  const script = options.script || fs.readFileSync(path.join(HARNESS_ROOT, 'app.js'), 'utf8');
  vm.runInContext(script, sandbox, { filename: 'app.js' });

  return { sandbox, document, byId };
}
