/**
 * 2단계 음성 명령 — /api/voice-audio (Gemini 오디오 직통) 테스트.
 *
 * 지키는 것
 *  - 오디오를 base64로 받아 형식(MIME)·크기를 먼저 검사하고, 이상하면 400/413으로 돌려준다.
 *  - GEMINI_API_KEY가 있으면 inlineData로 소리를 넘겨 전사 + 의도를 한 번에 받아
 *    정해진 명령은 기존 executor로 그대로 실행한다(위험 동작 규칙도 그대로).
 *  - 키가 없거나 Gemini가 실패하면 fallback:'voice'와 한국어 안내로 알리고,
 *    기존 텍스트 /api/voice 흐름은 아무 영향이 없다.
 *  - 키는 응답·/api/config 어디에도 나오지 않는다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.mjs';

const GEMINI_KEY = 'AIzaSyTest_voice_audio_key_1234567890';

/** 오디오 원본 바이트 → base64(브라우저가 보내는 모양). */
const audio = (bytes = 4096, fill = 5) => Buffer.alloc(bytes, fill).toString('base64');

/**
 * Gemini 대역 — 보낸 요청을 calls에 남기고, 정해진 JSON(전사·명령·답)을 돌려준다.
 * delayMs: Infinity면 끝나지 않는 요청(시간 초과 검증용).
 */
function fakeGemini({ transcript = '거실 불 꺼', command = '거실 불 꺼', reply = '', status = 200, delayMs = 0 } = {}) {
  const calls = [];
  const fetchImpl = (url, init = {}) => new Promise((resolve, reject) => {
    calls.push({
      url: String(url),
      init,
      headers: init.headers || {},
      payload: typeof init.body === 'string' ? JSON.parse(init.body) : null,
    });
    const signal = init.signal;
    if (signal && signal.aborted) {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      return;
    }
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }
    if (delayMs === Infinity) return;
    const answer = JSON.stringify({ transcript, command, reply });
    setTimeout(() => {
      resolve(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: answer }] } }] }), {
        status,
        headers: { 'content-type': 'application/json' },
      }));
    }, delayMs);
  });
  fetchImpl.calls = calls;
  return fetchImpl;
}

const timerOf = (body, id) => (body.timers || []).find((timer) => timer.id === id);

test('음성 오디오 — Gemini inlineData로 전사·명령을 한 번에 받아 기존 executor로 실행한다', async (t) => {
  const fetchImpl = fakeGemini({ transcript: '금콩아 분유 120미리 먹였어', command: '분유 120ml 먹였어', reply: '' });
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice-audio', { audioBase64: audio(), mimeType: 'audio/webm;codecs=opus' });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.handled, true);
  assert.equal(res.body.usedAi, true);
  assert.equal(res.body.mode, 'audio');
  assert.equal(res.body.transcript, '금콩아 분유 120미리 먹였어');
  assert.equal(res.body.heard, '금콩아 분유 120미리 먹였어');
  assert.deepEqual(res.body.intents, ['timer.log']);
  assert.equal(res.body.commands[0].route, 'timer');
  assert.equal(res.body.commands[0].target, 'feeding');
  assert.equal(res.body.commands[0].params.amountMl, 120);
  // 실제로 기록까지 됐는지 — 응답의 타이머 상태로 확인.
  assert.equal(timerOf(res.body, 'feeding').history.at(-1).amountMl, 120);
  assert.ok(res.body.speech);

  // Gemini에는 소리가 inlineData로, 파라미터를 뗀 MIME으로 들어간다.
  assert.equal(fetchImpl.calls.length, 1, '오디오 한 건에 Gemini 호출도 한 번이어야 합니다');
  const call = fetchImpl.calls[0];
  assert.match(call.url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(call.headers['x-goog-api-key'], GEMINI_KEY);
  const parts = call.payload.contents[0].parts;
  assert.deepEqual(parts[0].inlineData, { mimeType: 'audio/webm', data: audio() });
  assert.match(parts[1].text, /지금 홈허브 상황/);
  assert.match(parts[1].text, /transcript/);
  assert.ok(!JSON.stringify(res.body).includes(GEMINI_KEY), '키가 응답에 나왔어요');
});

test('음성 오디오 — command가 비어도 전사한 말이 명령이면 실행한다', async (t) => {
  const fetchImpl = fakeGemini({ transcript: '거실 에어컨 꺼 줘', command: '', reply: '' });
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice-audio', { audioBase64: audio(), mimeType: 'audio/mp4' });
  assert.equal(res.status, 200);
  assert.equal(res.body.handled, true);
  assert.deepEqual(res.body.intents, ['ac.off']);
  assert.equal(res.body.commands[0].action, 'turn_off');
});

test('음성 오디오 — 명령이 아닌 질문은 Gemini의 답을 읽어 주고 아무것도 실행하지 않는다', async (t) => {
  const fetchImpl = fakeGemini({ transcript: '오늘 비 오는데 아기랑 뭐 하지', command: '', reply: '비 오는 날엔 거실에서 그림책을 보는 게 좋아요.' });
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice-audio', { audioBase64: audio(), mimeType: 'audio/webm' });
  assert.equal(res.status, 200);
  assert.equal(res.body.handled, true);
  assert.equal(res.body.usedAi, true);
  assert.equal(res.body.mode, 'audio');
  assert.equal(res.body.transcript, '오늘 비 오는데 아기랑 뭐 하지');
  assert.deepEqual(res.body.commands, []);
  assert.deepEqual(res.body.results, []);
  assert.deepEqual(res.body.intents, ['ai.chat']);
  assert.match(res.body.speech, /그림책/);
  assert.equal(s.app.relay.pendingCount(), 0);
});

test('음성 오디오 — 못 알아들으면 다시 말해 달라고 하고 화면 인식 폴백을 알린다', async (t) => {
  const fetchImpl = fakeGemini({ transcript: '', command: '', reply: '' });
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice-audio', { audioBase64: audio(), mimeType: 'audio/webm' });
  assert.equal(res.status, 200);
  assert.equal(res.body.handled, false);
  assert.equal(res.body.code, 'voice_audio_unparsed');
  assert.equal(res.body.fallback, 'voice');
  assert.match(res.body.speech, /다시 말씀해 주세요/);
});

test('음성 오디오 — 형식·크기 검사(MIME·base64·짧은 녹음·상한)', async (t) => {
  const fetchImpl = fakeGemini();
  const s = await startTestServer({
    env: { GEMINI_API_KEY: GEMINI_KEY, HOMEHUB_VOICE_AUDIO_MAX_KB: '256' },
    fetchImpl,
  });
  t.after(() => s.close());

  const cases = [
    ['MIME 없음', { audioBase64: audio() }, 400, 'voice_audio_type'],
    ['MIME 이상', { audioBase64: audio(), mimeType: 'application/json' }, 400, 'voice_audio_type'],
    ['MIME 목록 밖', { audioBase64: audio(), mimeType: 'audio/x-m4a' }, 400, 'voice_audio_type'],
    ['빈 녹음', { audioBase64: '', mimeType: 'audio/webm' }, 400, 'voice_audio_empty'],
    ['base64 아님', { audioBase64: 'not base64!!', mimeType: 'audio/webm' }, 400, 'voice_audio_bad_base64'],
    ['너무 짧음', { audioBase64: audio(64), mimeType: 'audio/webm' }, 400, 'voice_audio_too_small'],
    ['상한 초과', { audioBase64: audio(300 * 1024), mimeType: 'audio/webm' }, 413, 'voice_audio_too_large'],
  ];
  for (const [label, payload, status, code] of cases) {
    const res = await s.post('/api/voice-audio', payload);
    assert.equal(res.status, status, `${label}: ${res.status} ${JSON.stringify(res.body)}`);
    assert.equal(res.body.code, code, label);
    assert.equal(res.body.fallback, 'voice', label);
  }
  assert.equal(fetchImpl.calls.length, 0, '검사에서 걸러진 요청은 Gemini로 가면 안 됩니다.');

  // 허용 형식 다섯 가지는 통과해야 한다(파라미터가 붙어도 기본 형식만 본다).
  for (const mimeType of ['audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm;codecs=opus']) {
    const res = await s.post('/api/voice-audio', { audioBase64: audio(), mimeType });
    assert.equal(res.status, 200, `${mimeType}: ${JSON.stringify(res.body)}`);
  }
});

test('음성 오디오 — 본문이 상한을 넘으면 413이고 서버는 살아 있다', async (t) => {
  const fetchImpl = fakeGemini();
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY, HOMEHUB_VOICE_AUDIO_MAX_KB: '256' }, fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice-audio', { audioBase64: audio(900 * 1024), mimeType: 'audio/webm' });
  assert.equal(res.status, 413);
  assert.match(res.body.message, /너무 커요/);

  const after = await s.get('/api/health');
  assert.equal(after.status, 200);
});

test('음성 오디오 — Gemini 키가 없으면 503 + 안내, 기존 텍스트 /api/voice는 그대로 돈다', async (t) => {
  const fetchImpl = fakeGemini();
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice-audio', { audioBase64: audio(), mimeType: 'audio/webm' });
  assert.equal(res.status, 503);
  assert.equal(res.body.code, 'voice_audio_unconfigured');
  assert.equal(res.body.fallback, 'voice');
  assert.match(res.body.message, /Gemini|브라우저 음성 인식/);
  assert.equal(fetchImpl.calls.length, 0);

  const text = await s.post('/api/voice', { text: '분유 120ml 먹였어' });
  assert.equal(text.status, 200);
  assert.equal(text.body.handled, true);
  assert.deepEqual(text.body.intents, ['timer.log']);
});

test('음성 오디오 — Gemini 429·네트워크 오류는 안내로 폴백하고 서버는 계속 돈다', async (t) => {
  for (const [label, fetchImpl, code] of [
    ['429', fakeGemini({ status: 429 }), 'ai_rate_limited'],
    ['네트워크', () => Promise.reject(new Error('getaddrinfo ENOTFOUND')), 'ai_network'],
  ]) {
    const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
    t.after(() => s.close());

    const res = await s.post('/api/voice-audio', { audioBase64: audio(), mimeType: 'audio/webm' });
    assert.equal(res.status, 200, label);
    assert.equal(res.body.code, code, label);
    assert.equal(res.body.fallback, 'voice', label);
    assert.match(res.body.message, /다시/, label);

    const text = await s.post('/api/voice', { text: '분유 120ml 먹였어' });
    assert.equal(text.body.handled, true, label);
  }
});

test('음성 오디오 — Gemini 시간 초과도 브라우저 인식 폴백으로 끝난다', async (t) => {
  const fetchImpl = fakeGemini({ delayMs: Infinity });
  const s = await startTestServer({
    env: { GEMINI_API_KEY: GEMINI_KEY, HOMEHUB_VOICE_AUDIO_TIMEOUT_MS: '2000' },
    fetchImpl,
  });
  t.after(() => s.close());

  const started = Date.now();
  const res = await s.post('/api/voice-audio', { audioBase64: audio(), mimeType: 'audio/webm' });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 6000, `제한 시간이 너무 늦다: ${elapsed}ms`);
  assert.equal(res.status, 200);
  assert.equal(res.body.code, 'ai_timeout');
  assert.equal(res.body.fallback, 'voice');
});

test('음성 오디오 — 1분에 너무 많이 부르면 429로 막고 브라우저 인식으로 돌린다', async (t) => {
  const fetchImpl = fakeGemini();
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  let last = null;
  for (let i = 0; i < 21; i += 1) {
    last = await s.post('/api/voice-audio', { audioBase64: audio(), mimeType: 'audio/webm' });
  }
  assert.equal(last.status, 429);
  assert.equal(last.body.code, 'voice_audio_rate_limited');
  assert.equal(last.body.fallback, 'voice');
  assert.equal(fetchImpl.calls.length, 20, '상한을 넘은 요청은 Gemini로 가면 안 됩니다.');
});

test('/api/config의 voice.audio — Gemini 키가 있을 때만 enabled, 키는 어디에도 없다', async (t) => {
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY } });
  t.after(() => s.close());

  const config = await s.get('/api/config');
  assert.equal(config.status, 200);
  const audioCfg = config.body.voice.audio;
  assert.equal(audioCfg.endpoint, '/api/voice-audio');
  assert.equal(audioCfg.enabled, true);
  assert.equal(audioCfg.maxBytes, 4 * 1024 * 1024);
  assert.ok(audioCfg.maxSeconds >= 3 && audioCfg.maxSeconds <= 5);
  assert.ok(audioCfg.mimeTypes.includes('audio/webm'));
  assert.ok(audioCfg.mimeTypes.includes('audio/mp4'));
  assert.ok(!JSON.stringify(config.body).includes(GEMINI_KEY));

  const none = await startTestServer();
  t.after(() => none.close());
  const off = await none.get('/api/config');
  assert.equal(off.body.voice.audio.enabled, false, '키가 없으면 화면은 녹음하지 않아야 합니다');
});

test('음성 오디오 — 다른 사이트(CSRF)·JSON 아닌 본문은 기존 보안 규칙으로 막는다', async (t) => {
  const fetchImpl = fakeGemini();
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  const cross = await s.post('/api/voice-audio', { audioBase64: audio(), mimeType: 'audio/webm' }, { 'sec-fetch-site': 'cross-site' });
  assert.equal(cross.status, 403);

  const plain = await fetch(`${s.base}/api/voice-audio`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'audio',
  });
  assert.equal(plain.status, 415);
  assert.equal(fetchImpl.calls.length, 0);
});
