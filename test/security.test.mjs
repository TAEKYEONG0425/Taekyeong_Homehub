/**
 * 보안 보완 테스트 — Content-Type 검사(415), 교차 출처 POST 차단(403), 200KB 초과 413.
 * fetch는 Origin·Content-Length 같은 헤더를 마음대로 못 넣으므로 raw http로 요청을 만든다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestServer } from './helpers.mjs';

const KB = 1024;

/** raw HTTP 요청. 본문은 chunkSize 단위로 나눠 쓴다(큰 본문 업로드 재현). */
function send(base, { method = 'POST', path = '/api/command', headers = {}, body = null, chunkSize = 16 * KB } = {}) {
  const url = new URL(base + path);
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        agent: false,
        headers: {
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, body: parsed });
        });
      },
    );
    req.on('error', reject);
    if (!payload) {
      req.end();
      return;
    }
    let offset = 0;
    const writeNext = () => {
      while (offset < payload.length) {
        const slice = payload.subarray(offset, offset + chunkSize);
        offset += slice.length;
        if (!req.write(slice)) {
          req.once('drain', writeNext);
          return;
        }
      }
      req.end();
    };
    writeNext();
  });
}

const COMMAND = { route: 'ha', target: 'light.living_room', action: 'turn_on', params: {} };

test('Content-Type이 application/json이 아니면 415로 거부한다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  for (const path of ['/api/command', '/api/voice', '/api/relay/result', '/api/norr/incoming']) {
    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', '']) {
      const res = await send(s.base, {
        path,
        headers: contentType ? { 'content-type': contentType } : { 'content-type': '' },
        body: JSON.stringify({ text: '거실 불 꺼', id: 'cmd_1' }),
      });
      assert.equal(res.status, 415, `${path} · ${contentType || 'Content-Type 없음'}`);
      assert.equal(res.body?.ok, false);
      assert.match(res.body?.message || '', /application\/json/);
    }
  }

  // JSON이면 파라미터(; charset=utf-8)나 +json 접미사도 통과한다.
  const ok = await send(s.base, {
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(COMMAND),
  });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.ok, true);

  const suffix = await send(s.base, {
    headers: { 'content-type': 'application/merge-patch+json' },
    body: JSON.stringify(COMMAND),
  });
  assert.equal(suffix.status, 200, suffix.text);
});

test('본문 없는 POST는 Content-Type 없이도 그대로 동작한다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const res = await send(s.base, { path: '/api/timers/feeding/start', body: null });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.timer.running, true);
});

test('교차 출처 POST는 403, 같은 출처·로컬 CLI는 허용한다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());
  const origin = s.base;
  const host = new URL(s.base).host;

  const evil = await send(s.base, { headers: { origin: 'https://evil.example' }, body: JSON.stringify(COMMAND) });
  assert.equal(evil.status, 403);
  assert.equal(evil.body?.ok, false);
  assert.equal(evil.headers['access-control-allow-origin'], undefined);

  // Sec-Fetch-Site: cross-site (Origin이 없어도) — LAN CSRF 차단
  const crossSite = await send(s.base, { headers: { 'sec-fetch-site': 'cross-site' }, body: JSON.stringify(COMMAND) });
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.body?.ok, false);

  // 같은 호스트(프론트엔드가 스스로 호출하는 경우)
  const same = await send(s.base, { headers: { origin, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify(COMMAND) });
  assert.equal(same.status, 200, same.text);
  assert.equal(same.headers['access-control-allow-origin'], origin);
  assert.match(same.headers.vary || '', /Origin/);

  // same-site / none
  for (const site of ['same-site', 'none']) {
    const res = await send(s.base, { headers: { 'sec-fetch-site': site }, body: JSON.stringify(COMMAND) });
    assert.equal(res.status, 200, `${site}: ${res.text}`);
  }

  // Origin 없는 curl·테스트 클라이언트
  const cli = await send(s.base, { body: JSON.stringify(COMMAND) });
  assert.equal(cli.status, 200, cli.text);

  // Host 헤더가 같아도 Origin이 허용 목록 밖이면 막힌다.
  const otherHost = await send(s.base, { headers: { origin: 'https://evil.example', host }, body: JSON.stringify(COMMAND) });
  assert.equal(otherHost.status, 403);

  // 다른 API 경로도 같다.
  const voice = await send(s.base, { path: '/api/voice', headers: { origin: 'https://evil.example' }, body: JSON.stringify({ text: '불 꺼' }) });
  assert.equal(voice.status, 403);
});

test('ALLOWED_ORIGINS에 있는 출처는 허용하고 그 Origin만 돌려준다', async (t) => {
  const s = await startTestServer({ env: { ALLOWED_ORIGINS: 'https://ipad.home.example, https://home.example' } });
  t.after(() => s.close());

  const allowed = await send(s.base, {
    headers: { origin: 'https://ipad.home.example', 'sec-fetch-site': 'cross-site' },
    body: JSON.stringify(COMMAND),
  });
  assert.equal(allowed.status, 403, 'Sec-Fetch-Site: cross-site는 목록에 있어도 차단');

  const allowedSameSite = await send(s.base, {
    headers: { origin: 'https://ipad.home.example', 'sec-fetch-site': 'same-site' },
    body: JSON.stringify(COMMAND),
  });
  assert.equal(allowedSameSite.status, 200, allowedSameSite.text);
  assert.equal(allowedSameSite.headers['access-control-allow-origin'], 'https://ipad.home.example');

  const other = await send(s.base, { headers: { origin: 'https://evil.example', 'sec-fetch-site': 'same-site' }, body: JSON.stringify(COMMAND) });
  assert.equal(other.status, 403);

  // GET 응답의 CORS도 같은 규칙
  const status = await send(s.base, { method: 'GET', path: '/api/status', headers: { origin: 'https://ipad.home.example' } });
  assert.equal(status.status, 200);
  assert.equal(status.headers['access-control-allow-origin'], 'https://ipad.home.example');

  const statusEvil = await send(s.base, { method: 'GET', path: '/api/status', headers: { origin: 'https://evil.example' } });
  assert.equal(statusEvil.status, 200);
  assert.equal(statusEvil.headers['access-control-allow-origin'], undefined);

  const preflight = await send(s.base, { method: 'OPTIONS', path: '/api/command', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], undefined);
});

test('200KB를 넘는 본문은 연결 리셋 없이 413 JSON으로 돌아온다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const big = JSON.stringify({ route: 'agent', target: 'homebrain', action: 'call', params: { text: 'x'.repeat(300 * KB) } });
  assert.ok(Buffer.byteLength(big) > 300 * KB);

  // 1) Content-Length를 붙인 업로드 (fetch/브라우저와 같은 형태)
  const withLength = await send(s.base, { body: big });
  assert.equal(withLength.status, 413, withLength.text);
  assert.equal(withLength.body?.ok, false);
  assert.match(withLength.body?.message || '', /너무 커요/);
  assert.match(withLength.body?.message || '', /200KB/);

  // 2) 본문을 조금씩 나눠 보내는 업로드도 같은 응답을 받는다
  const chunked = await send(s.base, { body: big, chunkSize: 4 * KB });
  assert.equal(chunked.status, 413, chunked.text);
  assert.equal(chunked.body?.ok, false);

  // 3) 다른 POST 경로도 같다
  const voice = await send(s.base, { path: '/api/voice', body: JSON.stringify({ text: 'y'.repeat(210 * KB) }) });
  assert.equal(voice.status, 413, voice.text);
  assert.equal(voice.body?.ok, false);

  // 4) 413 뒤에도 서버는 정상 동작한다
  const health = await send(s.base, { method: 'GET', path: '/api/health' });
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);

  const normal = await send(s.base, { body: JSON.stringify(COMMAND) });
  assert.equal(normal.status, 200, normal.text);

  // 5) 정확히 한도 이하(190KB)는 통과한다
  const under = JSON.stringify({ route: 'ha', target: 'light.living_room', action: 'turn_on', params: { memo: 'z'.repeat(190 * KB) } });
  const underRes = await send(s.base, { body: under });
  assert.equal(underRes.status, 200, `190KB 본문이 거부됨: ${underRes.status} ${underRes.text.slice(0, 120)}`);
});

test('너무 큰 본문은 서버를 막지 않는다 — 응답 후 다음 요청이 바로 처리된다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  // 한도 + 1MB를 훌쩍 넘는 업로드는 서버가 버리다가 연결을 끊는다(에러 또는 빈 응답 허용).
  const huge = 'q'.repeat(3 * KB * KB);
  let outcome;
  try {
    const res = await send(s.base, { body: JSON.stringify({ text: huge }), chunkSize: 64 * KB });
    outcome = `status:${res.status}`;
  } catch (error) {
    outcome = `error:${error.code || error.message}`;
  }
  assert.match(outcome, /^(status:413|error:(ECONNRESET|EPIPE))/);

  const health = await send(s.base, { method: 'GET', path: '/api/health' });
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
});
