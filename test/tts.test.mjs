/**
 * 한국어 자연어 TTS 검사 — 순수 함수(문장 정리·SSML·프레임)와 캐시·타임아웃·폴백,
 * 실제 HTTP 라우트(200/400/413/415/429/503), 가짜 Edge 서버로 본 WebSocket 합성까지.
 *
 * 진짜 마이크로소프트 Edge에는 붙지 않는다(테스트는 인터넷 없이 돈다).
 * 대신 Edge와 같은 규격으로 답하는 가짜 WebSocket 서버를 띄워 클라이언트를 확인한다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TTS_VOICE,
  TTS_MAX_CHARS,
  TTS_VOICES,
  buildSsml,
  createTts,
  edgeSecMsGec,
  edgeSynthesize,
  encodeClientFrame,
  edgeTimestamp,
  normalizeTtsText,
  normalizeTtsVoice,
  parseAudioFrame,
  readServerFrame,
} from '../lib/tts.mjs';
import { createHarness, startTestServer } from './helpers.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MP3 = Buffer.from([0xff, 0xf3, 0x64, 0xc4, 0x00, 0x11, 0x22, 0x33]);

/* --------------------------------------------------------------- 순수 함수 */

test('tts — 문장 정리: 줄바꿈·제어문자·연속 공백을 하나로 모은다', () => {
  assert.equal(normalizeTtsText('  분유\n\n120ml\t먹였어  '), '분유 120ml 먹였어');
  assert.equal(normalizeTtsText('안녕\u0007하세요'), '안녕 하세요');
  assert.equal(normalizeTtsText(null), '');
  assert.equal(normalizeTtsText(123), '');
});

test('tts — 목소리 화이트리스트: 기본값·허용·거절', () => {
  assert.equal(normalizeTtsVoice(''), DEFAULT_TTS_VOICE);
  assert.equal(normalizeTtsVoice(undefined), DEFAULT_TTS_VOICE);
  assert.equal(normalizeTtsVoice('ko-KR-InJoonNeural'), 'ko-KR-InJoonNeural');
  assert.equal(normalizeTtsVoice('ko-KR-EvilNeural'), null);
  assert.equal(normalizeTtsVoice("ko-KR-SunHiNeural'><script>"), null);
  assert.deepEqual(Object.keys(TTS_VOICES).sort(), ['ko-KR-InJoonNeural', 'ko-KR-SunHiNeural']);
});

test('tts — SSML: 문장은 이스케이프하고 목소리는 화이트리스트 값만 들어간다', () => {
  const ssml = buildSsml('a < b & "c"', 'ko-KR-SunHiNeural');
  assert.ok(ssml.includes('a &lt; b &amp; &quot;c&quot;'));
  assert.ok(ssml.includes("<voice name='ko-KR-SunHiNeural'>"));
  assert.ok(!ssml.includes('<script'));
  assert.throws(() => buildSsml('안녕', 'ko-KR-NopeNeural'), /목소리/);
});

test('tts — Sec-MS-GEC v2: `<16 hex>-<64 hex>`이고 5분 창 안에서는 같은 값', () => {
  const base = Date.UTC(2026, 11, 9, 12, 0, 0);
  const first = edgeSecMsGec(base);
  assert.match(first, /^[0-9A-F]{16}-[0-9A-F]{64}$/);
  assert.equal(edgeSecMsGec(base + 60_000), first);
  assert.equal(edgeSecMsGec(base + 299_000), first);
  assert.notEqual(edgeSecMsGec(base + 300_000), first);
  // 공개 구현 rany2/edge-tts 7.3.1(파이썬)이 같은 시각에 만드는 값과 같은지.
  assert.equal(
    edgeSecMsGec(1791888000 * 1000),
    '492D7694A183A45E-56E821F95D4579C5B7C7E33DC7303FF379EC36D510213555BBBB9EB17EF15876',
  );
  assert.equal(
    edgeSecMsGec(1765312276 * 1000),
    'BAAA4F52FE82EE56-5CF6B33125F9E305A57DB34D6450F0F44A184241799D74231BF42B275931DD0A',
  );
  assert.equal(
    edgeSecMsGec(1700000000 * 1000),
    '2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2',
  );
});

test('tts — Sec-MS-GEC v1: 예전 형식(64자 hex)도 버전을 지정하면 그대로 만든다', () => {
  assert.equal(
    edgeSecMsGec(Date.UTC(2026, 11, 9, 20, 13, 58), '1-143.0.3650.75'),
    '4B5182CDD9BA5F30CC8A75CD6B9E7B42C6C6D4EBE188402DBA2986F058857815',
  );
  assert.match(edgeSecMsGec(Date.UTC(2026, 11, 9, 20, 13, 58), '1-143.0.3650.75'), /^[0-9A-F]{64}$/);
});

test('tts — X-Timestamp: Edge가 쓰는 자바스크립트식 UTC 문자열', () => {
  assert.equal(
    edgeTimestamp(new Date('2026-12-09T20:13:58Z')),
    'Wed Dec 09 2026 20:13:58 GMT+0000 (Coordinated Universal Time)',
  );
});

test('tts — 오디오 프레임: 헤더 길이를 읽고 오디오만 떼어 낸다', () => {
  const header = Buffer.from('X-RequestId:abc\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n', 'utf8');
  const length = Buffer.alloc(2);
  length.writeUInt16BE(header.length, 0);
  const frame = Buffer.concat([length, header, MP3]);
  assert.deepEqual(parseAudioFrame(frame), MP3);

  const notAudio = Buffer.from('X-RequestId:abc\r\nPath:turn.end\r\n', 'utf8');
  const other = Buffer.concat([length, notAudio, MP3]);
  assert.equal(parseAudioFrame(other), null);
  assert.equal(parseAudioFrame(Buffer.from([0x00])), null);
});

test('tts — WebSocket 프레임: 클라이언트는 마스킹하고, 서버 프레임은 길이별로 읽는다', () => {
  const small = encodeClientFrame(0x1, '안녕');
  assert.equal(small[1] & 0x80, 0x80, '클라이언트 프레임은 마스킹되어야 합니다.');
  const mask = small.subarray(2, 6);
  const plain = Buffer.from('안녕', 'utf8');
  for (let i = 0; i < plain.length; i += 1) assert.equal(small[6 + i] ^ mask[i % 4], plain[i]);

  const long = Buffer.alloc(200, 7);
  const encodedLong = encodeClientFrame(0x1, long);
  assert.equal(encodedLong[1] & 0x7f, 126, '126바이트 이상은 확장 길이를 씁니다.');

  // 서버 → 클라이언트(마스킹 없음) 프레임을 그대로 읽어 본다.
  const text = Buffer.from('Path:turn.end\r\n', 'utf8');
  const serverFrame = Buffer.concat([Buffer.from([0x81, text.length]), text]);
  const parsed = readServerFrame(serverFrame);
  assert.equal(parsed.fin, true);
  assert.equal(parsed.opcode, 0x1);
  assert.equal(parsed.payload.toString('utf8'), 'Path:turn.end\r\n');
  assert.equal(parsed.consumed, serverFrame.length);

  // 덜 왔으면 null — 이어 붙여 다시 읽는다.
  assert.equal(readServerFrame(serverFrame.subarray(0, 3)), null);
  const big = Buffer.alloc(70_000, 1);
  const bigHeader = Buffer.alloc(10);
  bigHeader[0] = 0x82;
  bigHeader[1] = 127;
  bigHeader.writeBigUInt64BE(BigInt(big.length), 2);
  const bigParsed = readServerFrame(Buffer.concat([bigHeader, big]));
  assert.equal(bigParsed.payload.length, 70_000);
});

/* --------------------------------------------------------------- 캐시 · 정책 */

function fakeSynth({ audio = MP3, delayMs = 0, calls = [] } = {}) {
  return async ({ text, voice }) => {
    calls.push({ text, voice });
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return { audio, contentType: 'audio/mpeg' };
  };
}

test('tts — 캐시: 같은 문장은 두 번 합성하지 않는다', async () => {
  const calls = [];
  const tts = createTts({ config: { tts: {} }, synthesizeImpl: fakeSynth({ calls }) });
  const first = await tts.synthesize({ text: '분유 타이머를 시작했어요.', voice: DEFAULT_TTS_VOICE });
  const second = await tts.synthesize({ text: '  분유 타이머를  시작했어요.  ', voice: DEFAULT_TTS_VOICE });
  assert.equal(first.cache, 'miss');
  assert.equal(second.cache, 'hit');
  assert.equal(calls.length, 1);
  assert.deepEqual(second.audio, MP3);
  assert.equal(tts.stats().hits, 1);
});

test('tts — LRU: 상한을 넘으면 가장 오래 안 쓴 문장부터 버린다', async () => {
  const calls = [];
  const tts = createTts({ config: { tts: { cacheLimit: 2 } }, synthesizeImpl: fakeSynth({ calls }) });
  await tts.synthesize({ text: '하나' });
  await tts.synthesize({ text: '둘' });
  await tts.synthesize({ text: '하나' }); // 하나를 다시 써서 '둘'이 가장 오래됨
  await tts.synthesize({ text: '셋' }); // 여기서 '둘' 밀려남
  assert.equal(tts.stats().cacheSize, 2);
  const again = await tts.synthesize({ text: '둘' });
  assert.equal(again.cache, 'miss');
  assert.equal(calls.length, 4);
});

test('tts — 캐시 TTL: 시간이 지나면 다시 합성한다', async () => {
  let clock = 1_000_000;
  const calls = [];
  const tts = createTts({
    config: { tts: { cacheTtlMs: 1000 } },
    now: () => clock,
    synthesizeImpl: fakeSynth({ calls }),
  });
  await tts.synthesize({ text: '안녕하세요' });
  clock += 500;
  assert.equal((await tts.synthesize({ text: '안녕하세요' })).cache, 'hit');
  clock += 2000;
  assert.equal((await tts.synthesize({ text: '안녕하세요' })).cache, 'miss');
  assert.equal(calls.length, 2);
});

test('tts — 동시 요청: 같은 문장이 겹치면 합성은 한 번만 돈다', async () => {
  const calls = [];
  const tts = createTts({ config: { tts: {} }, synthesizeImpl: fakeSynth({ calls, delayMs: 30 }) });
  const [a, b, c] = await Promise.all([
    tts.synthesize({ text: '같은 문장' }),
    tts.synthesize({ text: '같은 문장' }),
    tts.synthesize({ text: '같은 문장' }),
  ]);
  assert.equal(calls.length, 1);
  for (const result of [a, b, c]) assert.deepEqual(result.audio, MP3);
});

test('tts — 합성 실패: tts_failed로 감싸고 통계에 남긴다', async () => {
  const tts = createTts({
    config: { tts: {} },
    synthesizeImpl: async () => {
      throw new Error('boom');
    },
  });
  await assert.rejects(() => tts.synthesize({ text: '안녕' }), (error) => error.code === 'tts_failed');
  assert.equal(tts.stats().failures, 1);
});

test('tts — 타임아웃: 제한 시간을 넘기면 tts_timeout', async () => {
  const tts = createTts({
    config: { tts: { timeoutMs: 30 } },
    synthesizeImpl: async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { audio: MP3 };
    },
  });
  await assert.rejects(() => tts.synthesize({ text: '느린 문장' }), (error) => error.code === 'tts_timeout');
});

test('tts — 입력 검증: 빈 문장·너무 긴 문장·모르는 목소리·꺼짐', async () => {
  const tts = createTts({ config: { tts: {} }, synthesizeImpl: fakeSynth() });
  await assert.rejects(() => tts.synthesize({ text: '   ' }), (error) => error.code === 'tts_text_required');
  await assert.rejects(() => tts.synthesize({ text: '가'.repeat(TTS_MAX_CHARS + 1) }), (error) => error.code === 'tts_text_too_long');
  await assert.rejects(() => tts.synthesize({ text: '안녕', voice: 'ko-KR-HackerNeural' }), (error) => error.code === 'tts_voice_invalid');

  const off = createTts({ config: { tts: { enabled: false } }, synthesizeImpl: fakeSynth() });
  await assert.rejects(() => off.synthesize({ text: '안녕' }), (error) => error.code === 'tts_disabled');
});

test('tts — 레이트 리밋: 분당 상한을 넘으면 tts_rate_limited', async () => {
  let clock = 5_000_000;
  const tts = createTts({
    config: { tts: { ratePerMinute: 2 } },
    now: () => clock,
    synthesizeImpl: fakeSynth(),
  });
  await tts.synthesize({ text: '하나' });
  await tts.synthesize({ text: '둘' });
  await assert.rejects(() => tts.synthesize({ text: '셋' }), (error) => error.code === 'tts_rate_limited');
  clock += 61_000;
  await tts.synthesize({ text: '넷' }); // 창이 지나면 다시 된다
});

/* ------------------------------------------------------------------ HTTP 라우트 */

async function rawRequest(base, { method = 'POST', path: target = '/api/tts', headers = {}, body = null } = {}) {
  const url = new URL(base + target);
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
          ...(payload ? { 'content-length': payload.length } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buffer: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    req.end(payload || undefined);
  });
}

test('api — GET /api/tts: MP3를 주고, 같은 문장은 캐시에서 바로 준다', async () => {
  const calls = [];
  const server = await startTestServer({ ttsSynthesize: fakeSynth({ calls }) });
  try {
    const url = `${server.base}/api/tts?text=${encodeURIComponent('분유 120ml 먹였어요')}&voice=ko-KR-InJoonNeural`;
    const first = await fetch(url);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-type'), 'audio/mpeg');
    assert.equal(first.headers.get('x-tts-cache'), 'miss');
    assert.match(first.headers.get('cache-control'), /max-age/);
    assert.deepEqual(Buffer.from(await first.arrayBuffer()), MP3);

    const second = await fetch(url);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-tts-cache'), 'hit');
    await second.arrayBuffer();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].voice, 'ko-KR-InJoonNeural');
  } finally {
    await server.close();
  }
});

test('api — POST /api/tts: 본문으로 문장과 목소리를 받는다', async () => {
  const calls = [];
  const server = await startTestServer({ ttsSynthesize: fakeSynth({ calls }) });
  try {
    const res = await server.post('/api/tts', { text: '안녕하세요', voice: 'ko-KR-SunHiNeural' });
    assert.equal(res.status, 200);
    assert.equal(calls[0].text, '안녕하세요');
  } finally {
    await server.close();
  }
});

test('api — GET /api/tts: 문장이 없으면 400, 300자를 넘으면 413', async () => {
  const server = await startTestServer({ ttsSynthesize: fakeSynth() });
  try {
    const empty = await server.get('/api/tts');
    assert.equal(empty.status, 400);
    assert.equal(empty.body.ok, false);

    const long = await server.get(`/api/tts?text=${encodeURIComponent('가'.repeat(TTS_MAX_CHARS + 1))}`);
    assert.equal(long.status, 413);
    assert.equal(long.body.maxChars, TTS_MAX_CHARS);
  } finally {
    await server.close();
  }
});

test('api — POST /api/tts: JSON이 아니면 415, 모르는 목소리는 400', async () => {
  const server = await startTestServer({ ttsSynthesize: fakeSynth() });
  try {
    const wrongType = await rawRequest(server.base, {
      headers: { 'content-type': 'text/plain' },
      body: 'text=안녕',
    });
    assert.equal(wrongType.status, 415);

    const badVoice = await server.post('/api/tts', { text: '안녕', voice: 'ko-KR-EvilNeural' });
    assert.equal(badVoice.status, 400);
    assert.equal(badVoice.body.code, 'tts_voice_invalid');
  } finally {
    await server.close();
  }
});

test('api — 합성이 실패하면 503을 준다(화면이 브라우저 음성으로 내려가는 신호)', async () => {
  const server = await startTestServer({
    ttsSynthesize: async () => {
      throw new Error('edge down');
    },
  });
  try {
    const res = await server.get('/api/tts?text=%EC%95%88%EB%85%95');
    assert.equal(res.status, 503);
    assert.equal(res.body.code, 'tts_failed');
  } finally {
    await server.close();
  }
});

test('api — TTS도 교차 사이트 POST는 403으로 막고, 분당 상한을 넘으면 429', async () => {
  const server = await startTestServer({ ttsSynthesize: fakeSynth() });
  try {
    const cross = await rawRequest(server.base, {
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
      body: { text: '안녕' },
    });
    assert.equal(cross.status, 403);
  } finally {
    await server.close();
  }

  const limited = await startTestServer({ env: { HOMEHUB_TTS_RATE_PER_MINUTE: '2' }, ttsSynthesize: fakeSynth() });
  try {
    const one = await limited.get('/api/tts?text=%ED%95%98%EB%82%98');
    const two = await limited.get('/api/tts?text=%EB%91%98');
    const three = await limited.get('/api/tts?text=%EC%85%8B');
    assert.equal(one.status, 200);
    assert.equal(two.status, 200);
    assert.equal(three.status, 429);
    assert.equal(three.headers.get('retry-after'), '60');
  } finally {
    await limited.close();
  }
});

test('api — /api/config가 목소리 목록과 글자 수 상한을 알려 준다', async () => {
  const server = await startTestServer({ ttsSynthesize: fakeSynth() });
  try {
    const res = await server.get('/api/config');
    assert.equal(res.status, 200);
    const tts = res.body.tts;
    assert.equal(tts.endpoint, '/api/tts');
    assert.equal(tts.maxChars, TTS_MAX_CHARS);
    assert.deepEqual(tts.voices.map((v) => v.id).sort(), ['ko-KR-InJoonNeural', 'ko-KR-SunHiNeural']);
  } finally {
    await server.close();
  }
});

/* ---------------------------------------------------- 가짜 Edge 서버(WebSocket) */

/** Edge와 같은 규격으로 101·오디오 프레임·turn.end를 돌려주는 가짜 서버. */
async function startFakeEdge({ audio = MP3, refuse = false, fragments = false, cutShort = false } = {}) {
  const seen = { url: '', messages: [] };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });

  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    seen.url = req.url || '';
    if (refuse) {
      socket.write('HTTP/1.1 403 Forbidden\r\ncontent-type: application/json\r\ncontent-length: 2\r\n\r\n{}');
      socket.end();
      return;
    }
    const accept = crypto.createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);

    const sendFrame = (opcode, payload, { fin = true } = {}) => {
      const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
      let header;
      if (data.length < 126) {
        header = Buffer.from([(fin ? 0x80 : 0) | opcode, data.length]);
      } else {
        header = Buffer.alloc(4);
        header[0] = (fin ? 0x80 : 0) | opcode;
        header[1] = 126;
        header.writeUInt16BE(data.length, 2);
      }
      socket.write(Buffer.concat([header, data]));
    };

    const audioMessage = () => {
      const header = Buffer.from('X-RequestId:abc\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n', 'utf8');
      const length = Buffer.alloc(2);
      length.writeUInt16BE(header.length, 0);
      return Buffer.concat([length, header, audio]);
    };

    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        if (buffer.length < 2) return;
        const opcode = buffer[0] & 0x0f;
        let length = buffer[1] & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2);
          offset = 4;
        }
        if (buffer.length < offset + 4 + length) return;
        const mask = buffer.subarray(offset, offset + 4);
        offset += 4;
        const data = Buffer.allocUnsafe(length);
        for (let i = 0; i < length; i += 1) data[i] = buffer[offset + i] ^ mask[i % 4];
        buffer = buffer.subarray(offset + length);

        if (opcode === 0x8) {
          socket.end();
          return;
        }
        if (opcode === 0x9) continue;
        if (opcode !== 0x1) continue;

        const message = data.toString('utf8');
        seen.messages.push(message);
        if (!message.includes('Path:ssml')) continue;

        sendFrame(0x1, 'X-RequestId:abc\r\nPath:turn.start\r\n\r\n{}');
        if (fragments) {
          const frame = audioMessage();
          const cut = 2 + 20;
          sendFrame(0x2, frame.subarray(0, cut), { fin: false });
          sendFrame(0x0, frame.subarray(cut), { fin: true });
        } else {
          sendFrame(0x2, audioMessage());
        }
        if (cutShort) {
          socket.end(); // turn.end 없이 끊는다.
          return;
        }
        sendFrame(0x1, 'X-RequestId:abc\r\nPath:turn.end\r\n\r\n{}');
      }
    });
    socket.on('error', () => {});
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    endpoint: `ws://127.0.0.1:${server.address().port}/consumer/speech/synthesize/readaloud/edge/v1`,
    seen,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('edge — 가짜 서버와 실제로 합성한다(SSML·설정·오디오 프레임)', async () => {
  const edge = await startFakeEdge();
  try {
    const result = await edgeSynthesize({
      text: '분유 타이머를 시작했어요.',
      voice: 'ko-KR-InJoonNeural',
      endpoint: edge.endpoint,
      timeoutMs: 3000,
    });
    assert.equal(result.contentType, 'audio/mpeg');
    assert.deepEqual(result.audio, MP3);

    const params = new URL(edge.seen.url, 'ws://local').searchParams;
    assert.equal(params.get('TrustedClientToken'), '6A5AA1D4EAFF4E9FB37E23D68491D6F4');
    assert.match(params.get('Sec-MS-GEC'), /^[0-9A-F]{16}-[0-9A-F]{64}$/);
    assert.equal(params.get('Sec-MS-GEC-Version'), '2-143.0.3650.75');
    assert.ok(params.get('ConnectionId'));

    const config = edge.seen.messages.find((m) => m.includes('Path:speech.config'));
    assert.ok(config.includes('audio-24khz-48kbitrate-mono-mp3'));
    const ssml = edge.seen.messages.find((m) => m.includes('Path:ssml'));
    assert.ok(ssml.includes("<voice name='ko-KR-InJoonNeural'>"));
    assert.ok(ssml.includes('분유 타이머를 시작했어요.'));
    assert.ok(ssml.includes("xml:lang='ko-KR'"));
  } finally {
    await edge.close();
  }
});

test('edge — 오디오가 여러 프레임으로 쪼개져 와도 이어 붙인다', async () => {
  const edge = await startFakeEdge({ fragments: true });
  try {
    const result = await edgeSynthesize({ text: '조각난 오디오', endpoint: edge.endpoint, timeoutMs: 3000 });
    assert.deepEqual(result.audio, MP3);
  } finally {
    await edge.close();
  }
});

test('edge — 서버가 연결을 거절하면 tts_failed로 실패한다', async () => {
  const edge = await startFakeEdge({ refuse: true });
  try {
    await assert.rejects(
      () => edgeSynthesize({ text: '안녕', endpoint: edge.endpoint, timeoutMs: 2000 }),
      (error) => error.code === 'tts_failed',
    );
  } finally {
    await edge.close();
  }
});

test('edge — turn.end 없이 끊기면 잘린 오디오를 쓰지 않고 실패한다', async () => {
  const edge = await startFakeEdge({ cutShort: true });
  try {
    await assert.rejects(
      () => edgeSynthesize({ text: '안녕', endpoint: edge.endpoint, timeoutMs: 2000 }),
      (error) => error.code === 'tts_failed',
    );
  } finally {
    await edge.close();
  }
});

/* ------------------------------------------------------------------ 화면 연결 */
test('화면 — 목소리 선택·테스트 버튼이 있고 /api/tts를 먼저 부른다', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const appjs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.ok(html.includes('id="tts-voice"'), '목소리 선택 칸이 있어야 합니다.');
  assert.ok(html.includes('ko-KR-SunHiNeural') && html.includes('ko-KR-InJoonNeural'), '두 목소리를 고를 수 있어야 합니다.');
  assert.ok(html.includes('value="browser"'), '브라우저 기본 음성도 고를 수 있어야 합니다.');
  assert.ok(html.includes('data-act="tts:test"'), '테스트(미리듣기) 버튼이 있어야 합니다.');
  assert.ok(appjs.includes("tts: '/api/tts'"), '/api/tts 주소가 설정에 있어야 합니다.');
  assert.ok(appjs.includes('new Audio()'), '서버 음성을 재생할 Audio 객체가 있어야 합니다.');
  assert.ok(appjs.includes('speechSynthesis'), '실패하면 기존 브라우저 음성으로 내려가야 합니다.');
  assert.ok(appjs.includes('homehub.ttsVoice'), '고른 목소리를 기억해야 합니다.');
});

/** 브라우저 API(Audio·speechSynthesis)를 흉내 내는 하네스로 app.js를 실제로 돌린다. */
async function harnessWithAudio({ rejectServer = true } = {}) {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const attempts = [];
  const spoken = [];
  const state = { paused: 0 };
  class FakeAudio {
    constructor() {
      this.src = '';
      this.onplaying = null;
      this.onended = null;
      this.onerror = null;
    }

    play() {
      attempts.push(this.src);
      if (this.src.startsWith('data:')) return Promise.resolve();
      if (rejectServer) return Promise.reject(new Error('NotAllowedError'));
      if (typeof this.onplaying === 'function') this.onplaying();
      return Promise.resolve();
    }

    pause() { state.paused += 1; }

    removeAttribute(name) { if (name === 'src') this.src = ''; }

    load() {}
  }
  class FakeUtterance {
    constructor(text) { this.text = text; }
  }
  const synth = {
    speak(utter) { spoken.push(utter.text); },
    cancel() {},
    getVoices() { return [{ lang: 'ko-KR', name: 'Yuna' }]; },
    addEventListener() {},
  };
  const { sandbox, byId } = createHarness(html, {
    globals: { Audio: FakeAudio, SpeechSynthesisUtterance: FakeUtterance, speechSynthesis: synth },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { sandbox, byId, attempts, spoken, state };
}

test('화면 — speak(): 서버 음성을 먼저 재생하고, 실패하면 브라우저 음성으로 매끄럽게 내려간다', async () => {
  const { sandbox, attempts, spoken } = await harnessWithAudio();
  const TTS = sandbox.HomeHub.TTS;
  assert.equal(TTS.voice, DEFAULT_TTS_VOICE);
  assert.equal(TTS.speak('분유 타이머를 시작했어요.'), true);

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(attempts.length, 1);
  assert.ok(attempts[0].includes('/api/tts?text='), '먼저 서버 TTS를 불러야 합니다.');
  assert.ok(attempts[0].includes('voice=ko-KR-SunHiNeural'));
  assert.equal(spoken.length, 1, '서버가 실패하면 브라우저 음성으로 읽어야 합니다.');
  assert.equal(spoken[0], '분유 타이머를 시작했어요.');
});

test('화면 — speak(): 연속으로 말하면 앞 재생을 끊고, 음소거면 아무것도 하지 않는다', async () => {
  const { sandbox, attempts, state, spoken } = await harnessWithAudio({ rejectServer: false });
  const TTS = sandbox.HomeHub.TTS;
  TTS.speak('첫 번째 안내');
  TTS.speak('두 번째 안내');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(state.paused >= 1, '앞 오디오를 pause로 멈춰야 합니다.');
  assert.equal(attempts.length, 2);

  const before = attempts.length;
  TTS.toggle(); // 음소거
  assert.equal(TTS.speak('조용히 해야 해요'), false);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(attempts.length, before, '음소거 중에는 재생하지 않습니다.');
  assert.equal(spoken.length, 0);
});

test('화면 — 목소리 선택: 브라우저 기본을 고르면 서버 TTS를 부르지 않고, 테스트는 한 문장 읽어 준다', async () => {
  const { sandbox, byId, attempts, spoken } = await harnessWithAudio();
  const TTS = sandbox.HomeHub.TTS;
  assert.equal(TTS.setVoice('browser'), 'browser');
  assert.equal(byId.get('tts-voice').value, 'browser', '선택 칸이 고른 값으로 맞춰져야 합니다.');
  TTS.speak('브라우저 목소리로 읽어요');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(attempts.length, 0, '브라우저 기본을 고르면 /api/tts를 부르지 않습니다.');
  assert.equal(spoken.length, 1);

  assert.equal(TTS.setVoice('ko-KR-InJoonNeural'), 'ko-KR-InJoonNeural');
  assert.equal(TTS.setVoice('이상한목소리'), DEFAULT_TTS_VOICE, '모르는 값은 기본으로 돌립니다.');
  assert.equal(TTS.preview(), true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(attempts.some((url) => url.includes('voice=ko-KR-SunHiNeural')), '테스트는 지금 고른 목소리로 읽습니다.');
});

test('tts — 연속 실패하면 잠시 쉰다: 매번 6초를 기다리지 않고 바로 503', async () => {
  let clock = 1_000_000;
  let calls = 0;
  const tts = createTts({
    config: { tts: { breakerFailures: 2, breakerCooldownMs: 30_000 } },
    now: () => clock,
    synthesizeImpl: async () => {
      calls += 1;
      throw new Error('down');
    },
  });
  await assert.rejects(() => tts.synthesize({ text: '하나' }), (error) => error.code === 'tts_failed');
  await assert.rejects(() => tts.synthesize({ text: '둘' }), (error) => error.code === 'tts_failed');
  assert.ok(tts.stats().pausedUntil > clock, '두 번 실패하면 잠시 쉬어야 합니다.');
  await assert.rejects(() => tts.synthesize({ text: '셋' }), (error) => error.code === 'tts_unavailable');
  assert.equal(calls, 2, '쉬는 동안에는 합성기를 부르지 않습니다.');

  clock += 31_000;
  await assert.rejects(() => tts.synthesize({ text: '넷' }), (error) => error.code === 'tts_failed');
  assert.equal(calls, 3, '쉬는 시간이 지나면 다시 시도합니다.');
});

test('tts — 한 번 성공하면 실패 횟수가 초기화된다', async () => {
  let fail = true;
  const tts = createTts({
    config: { tts: { breakerFailures: 2 } },
    synthesizeImpl: async () => {
      if (fail) throw new Error('down');
      return { audio: MP3 };
    },
  });
  await assert.rejects(() => tts.synthesize({ text: '하나' }), (error) => error.code === 'tts_failed');
  fail = false;
  await tts.synthesize({ text: '둘' });
  fail = true;
  await assert.rejects(() => tts.synthesize({ text: '셋' }), (error) => error.code === 'tts_failed');
  assert.equal(tts.stats().pausedUntil, 0, '성공 뒤에는 실패 횟수가 0부터 다시 셉니다.');
});
