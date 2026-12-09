/**
 * 디지털 액자 — 사진 여러 장 올리기·지우기(/api/frame/photos)와 넘기는 간격 설정(/api/frame/settings).
 * 사진은 data/frame-photos/에 0600으로 저장되고, 예전 data/frame/ 사진도 이어서 쓴다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer, tempDir } from './helpers.mjs';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** 원본 바이트 POST·DELETE용 raw http (fetch는 이미지 바이트를 마음대로 못 넣는다). */
function sendRaw(base, { method = 'POST', path: pathname = '/api/frame/photos', headers = {}, body = null } = {}) {
  const url = new URL(base + pathname);
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        agent: false,
        headers: { ...(payload ? { 'content-length': payload.length } : {}), ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(buffer.toString('utf8'));
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, body: json, buffer });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('POST /api/frame/photos — 사진을 data/frame-photos/에 0600으로 저장한다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const up = await sendRaw(s.base, {
    path: '/api/frame/photos?name=%EA%B0%80%EC%A1%B1%EC%82%AC%EC%A7%84',
    headers: { 'content-type': 'image/png' },
    body: TINY_PNG,
  });
  assert.equal(up.status, 201, up.buffer.toString('utf8'));
  assert.equal(up.body.ok, true);
  assert.equal(up.body.photo.name, '가족사진');
  assert.equal(up.body.photo.mime, 'image/png');
  assert.match(up.body.photo.src, /^\/api\/photos\/[A-Za-z0-9_-]+\/file$/);
  assert.equal(up.body.slideshow.intervalSec, 12);

  const dir = path.join(s.dataDir, 'frame-photos');
  const files = fs.readdirSync(dir);
  assert.deepEqual(files, [`${up.body.photo.id}.png`]);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(dir, files[0])).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  }

  // 목록은 정식 경로로도, 예전 경로로도 같은 것을 준다.
  const list = await s.get('/api/frame/photos');
  assert.equal(list.status, 200);
  assert.equal(list.body.photos.length, 1);
  assert.equal(list.body.slideshow.count, 1);
  const legacy = await s.get('/api/photos');
  assert.equal(legacy.body.photos.length, 1);

  const file = await sendRaw(s.base, { method: 'GET', path: up.body.photo.src });
  assert.equal(file.status, 200);
  assert.equal(file.headers['content-type'], 'image/png');
  assert.deepEqual(file.buffer, TINY_PNG);
});

test('POST /api/frame/photos — 여러 장을 차례로 올리고 지운다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const ids = [];
  for (const name of ['첫째', '둘째', '셋째']) {
    const up = await sendRaw(s.base, {
      path: `/api/frame/photos?name=${encodeURIComponent(name)}`,
      headers: { 'content-type': 'image/png' },
      body: TINY_PNG,
    });
    assert.equal(up.status, 201);
    ids.push(up.body.photo.id);
  }
  const list = await s.get('/api/frame/photos');
  assert.deepEqual(list.body.photos.map((p) => p.name), ['첫째', '둘째', '셋째']);

  // DELETE /api/frame/photos/:id
  const del = await sendRaw(s.base, { method: 'DELETE', path: `/api/frame/photos/${ids[1]}` });
  assert.equal(del.status, 200, del.buffer.toString('utf8'));
  assert.equal(del.body.ok, true);
  assert.deepEqual(del.body.photos.map((p) => p.name), ['첫째', '셋째']);
  assert.equal(fs.existsSync(path.join(s.dataDir, 'frame-photos', `${ids[1]}.png`)), false);

  // 예전 프런트가 쓰는 POST …/delete도 그대로 동작한다.
  const del2 = await s.post(`/api/frame/photos/${ids[0]}/delete`);
  assert.equal(del2.status, 200);
  assert.deepEqual(del2.body.photos.map((p) => p.name), ['셋째']);

  // 없는 사진·경로 순회 시도는 404.
  const missing = await sendRaw(s.base, { method: 'DELETE', path: '/api/frame/photos/p_nope' });
  assert.equal(missing.status, 404);
  const escape = await sendRaw(s.base, { method: 'DELETE', path: '/api/frame/photos/..%2Fstate.json' });
  assert.equal(escape.status, 404);
});

test('POST /api/frame/photos/:id — 숨김·보임을 바꾼다(지우지 않는다)', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const up = await sendRaw(s.base, { headers: { 'content-type': 'image/png' }, body: TINY_PNG });
  const id = up.body.photo.id;

  const hidden = await s.post(`/api/frame/photos/${id}`, { visible: false });
  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.photo.visible, false);
  assert.equal(hidden.body.slideshow.count, 0);

  const standby = await s.get('/api/standby');
  assert.equal(standby.body.photos.length, 1);
  assert.equal(standby.body.slideshow.count, 0);
});

test('POST /api/frame/settings — 사진 넘기는 간격을 10~30초 안에서 바꾼다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const initial = await s.get('/api/frame/settings');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.slideshow.intervalSec, 12);
  assert.equal(initial.body.slideshow.minSec, 10);
  assert.equal(initial.body.slideshow.maxSec, 30);

  const saved = await s.post('/api/frame/settings', { intervalSec: 20 });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.slideshow.intervalSec, 20);

  const standby = await s.get('/api/standby');
  assert.equal(standby.body.slideshow.intervalSec, 20);

  // 범위를 벗어나면 10~30 사이로 자른다.
  const tooSlow = await s.post('/api/frame/settings', { intervalSec: 90 });
  assert.equal(tooSlow.body.slideshow.intervalSec, 30);
  const tooFast = await s.post('/api/frame/settings', { intervalSec: 2 });
  assert.equal(tooFast.body.slideshow.intervalSec, 10);

  const bad = await s.post('/api/frame/settings', { intervalSec: '자주' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'invalid_interval');
});

test('액자 설정·사진 목록은 새로 띄워도 남아 있다', async (t) => {
  const dir = tempDir();
  const s = await startTestServer({ dataDir: dir });
  t.after(() => s.close({ cleanup: true }));

  await s.post('/api/frame/settings', { intervalSec: 15 });
  await sendRaw(s.base, { headers: { 'content-type': 'image/png' }, body: TINY_PNG });
  await s.close({ cleanup: false });

  const again = await startTestServer({ dataDir: dir });
  t.after(() => again.close());
  const settings = await again.get('/api/frame/settings');
  assert.equal(settings.body.slideshow.intervalSec, 15);
  const list = await again.get('/api/frame/photos');
  assert.equal(list.body.photos.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('예전 data/frame/ 사진은 data/frame-photos/로 옮겨 이어 쓴다', async (t) => {
  const dir = tempDir();
  const oldDir = path.join(dir, 'frame');
  fs.mkdirSync(oldDir, { recursive: true });
  const id = 'p_0123456789ab';
  fs.writeFileSync(path.join(oldDir, `${id}.png`), TINY_PNG, { mode: 0o644 });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    photos: [{ id, ext: 'png', name: '옛 사진', bytes: TINY_PNG.length, visible: true, addedAt: '2026-12-09T12:00:00.000Z' }],
  }));

  const s = await startTestServer({ dataDir: dir });
  t.after(() => s.close({ cleanup: true }));

  const list = await s.get('/api/frame/photos');
  assert.equal(list.body.photos.length, 1);
  assert.equal(list.body.photos[0].name, '옛 사진');
  const moved = path.join(dir, 'frame-photos', `${id}.png`);
  assert.equal(fs.existsSync(moved), true);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(moved).mode & 0o777, 0o600);
    // 원본은 지우지 않는다.
    assert.equal(fs.existsSync(path.join(oldDir, `${id}.png`)), true);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('POST /api/frame/photos — 사진이 아니거나 너무 크면 받지 않는다', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_PHOTO_MAX_KB: '4' } });
  t.after(() => s.close());

  const notImage = await sendRaw(s.base, { headers: { 'content-type': 'image/png' }, body: '그냥 글' });
  assert.equal(notImage.status, 415);

  const wrongType = await sendRaw(s.base, { headers: { 'content-type': 'text/plain' }, body: TINY_PNG });
  assert.equal(wrongType.status, 415);

  const big = Buffer.concat([TINY_PNG, Buffer.alloc(5 * 1024, 0x11)]);
  const tooBig = await sendRaw(s.base, { headers: { 'content-type': 'image/png' }, body: big });
  assert.equal(tooBig.status, 413);

  const list = await s.get('/api/frame/photos');
  assert.equal(list.body.photos.length, 0);
});
