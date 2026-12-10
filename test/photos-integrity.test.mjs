/**
 * 액자 사진 — '끝까지 온 사진'인지 확인하고, 액자에 넣을 크기를 읽는 검사.
 *
 * 업로드가 중간에 끊기면 파일 앞부분만 저장되어, 브라우저는 사진을 반쯤만 그린 채
 * '로딩이 덜 된' 것처럼 보여 준다. 그래서 서버는 저장 전에 파일의 끝(JPEG EOI·PNG IEND·
 * WebP RIFF 길이)을 확인하고, 끝이 없으면 incomplete_image(400)로 돌려보낸다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { detectImageType, imageSize, isCompleteImage } from '../lib/photos.mjs';
import { startTestServer } from './helpers.mjs';

/** 8x6 JPEG(632바이트) — 실제 사진 파일과 같은 구조(SOI … EOI). */
const SMALL_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAGAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCaiiivGPaP/9k=',
  'base64',
);

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** VP8X(확장) WebP 머리 — 캔버스 1200x1600. */
function webpVp8x() {
  const chunk = Buffer.from('VP8X', 'ascii');
  const body = Buffer.alloc(10);
  body[0] = 0;
  body.writeUIntLE(1200 - 1, 4, 3);
  body.writeUIntLE(1600 - 1, 7, 3);
  const payload = Buffer.concat([chunk, Buffer.from([10, 0, 0, 0]), body]);
  const riff = Buffer.concat([Buffer.from('WEBP', 'ascii'), payload]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(riff.length, 4);
  return Buffer.concat([head, riff]);
}

/** VP8L(무손실) WebP 머리 — 64x32. */
function webpVp8l() {
  const chunk = Buffer.from('VP8L', 'ascii');
  const body = Buffer.alloc(5);
  body[0] = 0x2f;
  body.writeUInt32LE((64 - 1) | ((32 - 1) << 14), 1);
  const payload = Buffer.concat([chunk, Buffer.from([5, 0, 0, 0]), body]);
  const riff = Buffer.concat([Buffer.from('WEBP', 'ascii'), payload]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(riff.length, 4);
  return Buffer.concat([head, riff]);
}

/** 원본 바이트 POST용 raw http. */
function sendRaw(base, { path: pathname = '/api/frame/photos', headers = {}, body = null } = {}) {
  const url = new URL(base + pathname);
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: 'POST',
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

/* ------------------------------------------------------------------ 단위 검사 */

test('사진 끝 확인 — JPEG는 EOI(FFD9)가 있어야 끝까지 온 파일이다', () => {
  assert.equal(detectImageType(SMALL_JPEG), 'image/jpeg');
  assert.equal(isCompleteImage(SMALL_JPEG), true);
  assert.equal(isCompleteImage(SMALL_JPEG.subarray(0, SMALL_JPEG.length - 2)), false, 'EOI를 잘라 낸 사진을 통과시키면 안 됩니다.');
  assert.equal(isCompleteImage(SMALL_JPEG.subarray(0, 200)), false);
  // 끝에 여분 바이트가 조금 붙어 있어도(카메라가 패딩을 넣는 경우) 사진으로 본다.
  assert.equal(isCompleteImage(Buffer.concat([SMALL_JPEG, Buffer.alloc(6, 0x00)])), true);
});

test('사진 끝 확인 — PNG는 IEND, WebP는 RIFF 길이로 본다', () => {
  assert.equal(detectImageType(TINY_PNG), 'image/png');
  assert.equal(isCompleteImage(TINY_PNG), true);
  assert.equal(isCompleteImage(TINY_PNG.subarray(0, TINY_PNG.length - 6)), false, 'IEND를 잘라 낸 PNG를 통과시키면 안 됩니다.');

  const webp = webpVp8x();
  assert.equal(detectImageType(webp), 'image/webp');
  assert.equal(isCompleteImage(webp), true);
  assert.equal(isCompleteImage(webp.subarray(0, webp.length - 4)), false, 'RIFF 길이보다 짧은 WebP를 통과시키면 안 됩니다.');
});

test('사진 크기 — WebP도 가로·세로를 읽는다', () => {
  assert.deepEqual(imageSize(webpVp8x(), 'image/webp'), { width: 1200, height: 1600 });
  assert.deepEqual(imageSize(webpVp8l(), 'image/webp'), { width: 64, height: 32 });
  assert.deepEqual(imageSize(SMALL_JPEG, 'image/jpeg'), { width: 8, height: 6 });
  assert.deepEqual(imageSize(TINY_PNG, 'image/png'), { width: 1, height: 1 });
});

/* -------------------------------------------------------------- 실제 업로드 검사 */

test('POST /api/frame/photos — 끝까지 오지 않은 사진은 저장하지 않는다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const broken = await sendRaw(s.base, {
    headers: { 'content-type': 'image/jpeg' },
    body: SMALL_JPEG.subarray(0, SMALL_JPEG.length - 2),
  });
  assert.equal(broken.status, 400, broken.buffer.toString('utf8'));
  assert.equal(broken.body.ok, false);
  assert.equal(broken.body.code, 'incomplete_image');
  assert.match(broken.body.message, /다시/);

  const brokenPng = await sendRaw(s.base, {
    headers: { 'content-type': 'image/png' },
    body: TINY_PNG.subarray(0, TINY_PNG.length - 6),
  });
  assert.equal(brokenPng.status, 400);
  assert.equal(brokenPng.body.code, 'incomplete_image');

  // 깨진 업로드는 목록·폴더에 아무것도 남기지 않는다.
  const list = await s.get('/api/frame/photos');
  assert.equal(list.body.photos.length, 0);
  const dir = path.join(s.dataDir, 'frame-photos');
  assert.equal(fs.existsSync(dir) ? fs.readdirSync(dir).length : 0, 0);

  // 끝까지 온 사진은 그대로 받아 크기까지 기록한다.
  const good = await sendRaw(s.base, { headers: { 'content-type': 'image/jpeg' }, body: SMALL_JPEG });
  assert.equal(good.status, 201, good.buffer.toString('utf8'));
  assert.equal(good.body.photo.width, 8);
  assert.equal(good.body.photo.height, 6);
  assert.equal(fs.readdirSync(dir).length, 1);
});
