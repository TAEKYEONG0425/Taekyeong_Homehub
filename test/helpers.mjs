import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../lib/config.mjs';
import { createApp } from '../lib/app.mjs';

export function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'homehub-test-'));
}

/**
 * 테스트용 서버. 포트 0으로 띄워 병렬 테스트끼리 부딪히지 않는다.
 * dataDir을 넘기면 같은 상태 파일로 다시 띄울 수 있다(영속화 테스트).
 */
export async function startTestServer({ env = {}, dataDir = null } = {}) {
  const dir = dataDir || tempDir();
  const merged = {
    ...env,
    HOMEHUB_DATA_DIR: dir,
    HOMEHUB_STATE_FILE: env.HOMEHUB_STATE_FILE || path.join(dir, 'state.json'),
  };
  const config = loadConfig(merged);
  const app = createApp({ config });
  const server = http.createServer(app.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let closed = false;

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
      const res = await fetch(base + pathname, { headers });
      const body = await res.json().catch(() => null);
      return { status: res.status, body, headers: res.headers };
    },
    async post(pathname, payload, headers = {}) {
      const res = await fetch(base + pathname, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(payload ?? {}),
      });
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
