/**
 * 하이브리드 AI 대화(Gemini/OpenAI 폴백) 테스트.
 *
 * 지키는 것
 *  - 정해진 명령(가전·타이머·일정·예약·모드)은 외부 AI를 **0회** 부른다.
 *  - 파서가 못 읽은 자유 질문만 부르고, 응답에 usedAi:true와 답을 담는다.
 *  - 키 미설정·429·5xx·시간 초과·네트워크 오류면 크래시 없이 기존 안내로 폴백한다.
 *  - 키는 응답·/api/config·/api/status 어디에도 나오지 않는다.
 *  - AI의 답은 말일 뿐 — 위험한 조작을 자동 실행하지 않는다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.mjs';
import { AI_SPEECH_MAX_CHARS, clipSpeech, formatContext, oneLineSpeech, publicAiInfo, redactSecrets, resolveProvider } from '../lib/ai-chat.mjs';

const GEMINI_KEY = 'AIzaSyTest_gemini_key_1234567890';
const OPENAI_KEY = 'sk-test-openai-key-1234567890abcdef';
const UNKNOWN = '오늘 비 오는데 아기랑 뭐 할까?';
const GEMINI_ANSWER = '비 오는 날엔 아기랑 거실에서 그림책을 보는 게 어때요? 창밖 빗소리도 들려 줘요.';

/**
 * fetch 대역. 모든 호출을 calls에 남기고, Gemini/OpenAI 응답 모양을 그대로 흉내 낸다.
 * delayMs: Infinity면 끝나지 않는 요청(타임아웃 검증용) — signal abort로만 거부된다.
 */
function fakeAi({
  provider = 'gemini',
  answer = GEMINI_ANSWER,
  status = 200,
  body = null,
  delayMs = 0,
} = {}) {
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

    const payload = body || (provider === 'gemini'
      ? { candidates: [{ content: { parts: [{ text: answer }] } }] }
      : { choices: [{ message: { content: answer } }] });
    setTimeout(() => {
      resolve(new Response(JSON.stringify(payload), {
        status,
        headers: { 'content-type': 'application/json' },
      }));
    }, delayMs);
  });
  fetchImpl.calls = calls;
  return fetchImpl;
}

test('정해진 명령 “거실 에어컨 꺼 줘”는 외부 AI를 0회 부른다', async (t) => {
  const fetchImpl = fakeAi();
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice', { text: '거실 에어컨 꺼 줘' });
  assert.equal(res.status, 200);
  assert.equal(res.body.handled, true);
  assert.equal(res.body.usedAi, false);
  assert.deepEqual(res.body.intents, ['ac.off']);
  assert.equal(fetchImpl.calls.length, 0);
});

test('정해진 명령 여러 종류(타이머·조명·날씨·일정·예약)도 AI를 부르지 않는다', async (t) => {
  const fetchImpl = fakeWithCounter();
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  const phrases = [
    '분유 120ml 먹였어',
    '거실 불 켜',
    '오늘 날씨 어때',
    '내일 병원 일정 추가해줘',
    '30분 뒤에 거실 불 꺼 예약해',
  ];
  for (const text of phrases) {
    const res = await s.post('/api/voice', { text });
    assert.equal(res.body.handled, true, `못 알아들음: ${text}`);
    assert.equal(res.body.usedAi, false, `AI를 부름: ${text}`);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

/** 호출만 세는 fetch — 정해진 명령이 AI로 새는지 본다. */
function fakeWithCounter() {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test('자유 질문만 AI로 — usedAi:true, 답변·상황 요약·모델이 함께 온다', async (t) => {
  const fetchImpl = fakeAi();
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY, HOMEHUB_GEMINI_MODEL: 'gemini-3.5-flash-lite' }, fetchImpl });
  t.after(() => s.close());

  // 상황 요약에 들어갈 것들 — 오늘 일정 하나, 돌고 있는 수유 타이머.
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  assert.equal((await s.post('/api/schedule', { title: '병원', date: today })).body.ok, true);
  assert.equal((await s.post('/api/timers/feeding/start', {})).body.ok, true);

  const res = await s.post('/api/voice', { text: UNKNOWN });
  assert.equal(res.status, 200);
  assert.equal(res.body.handled, true);
  assert.equal(res.body.usedAi, true);
  assert.deepEqual(res.body.commands, []);
  assert.deepEqual(res.body.intents, ['ai.chat']);
  assert.equal(res.body.speech, GEMINI_ANSWER);
  assert.deepEqual(res.body.ai, { provider: 'gemini', model: 'gemini-3.5-flash-lite' });

  const call = fetchImpl.calls[0];
  assert.match(call.url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(call.headers['x-goog-api-key'], GEMINI_KEY);
  assert.equal(call.init.method, 'POST');

  const sent = JSON.stringify(call.payload);
  assert.match(sent, /지금 홈허브 상황/);
  assert.match(sent, /대구/);
  assert.match(sent, /오늘 일정: 병원/);
  assert.match(sent, /켜져 있는 가전: 없음/);
  assert.match(sent, /수유/);
  assert.match(sent, /오늘 비 오는데 아기랑 뭐 할까/);
  // 키는 응답 어디에도 없다.
  assert.ok(!JSON.stringify(res.body).includes(GEMINI_KEY));
});

test('Gemini 요청 본문에는 thinkingConfig를 넣지 않는다 (3.5-flash-lite가 400으로 거절)', async (t) => {
  const fetchImpl = fakeAi();
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice', { text: UNKNOWN });
  assert.equal(res.body.usedAi, true);
  const sent = JSON.stringify(fetchImpl.calls[0].payload);
  assert.ok(!sent.includes('thinkingConfig'));
  assert.ok(!sent.includes('thinkingBudget'));
  assert.equal(fetchImpl.calls[0].payload.generationConfig.thinkingConfig, undefined);
});

test('키가 없으면 AI를 부르지 않고 기존 안내로 답한다', async (t) => {
  const fetchImpl = fakeAi();
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice', { text: UNKNOWN });
  assert.equal(res.status, 200);
  assert.equal(res.body.handled, false);
  assert.equal(res.body.usedAi, false);
  assert.match(res.body.speech, /못 알아들었어요/);
  assert.equal(fetchImpl.calls.length, 0);

  const config = await s.get('/api/config');
  assert.deepEqual(config.body.ai, { configured: false, provider: null, model: '' });
});

test('429·5xx·네트워크 오류는 크래시 없이 기존 안내로 폴백한다', async (t) => {
  for (const [label, fetchImpl, expectedCode] of [
    ['429', fakeAi({ status: 429 }), 'ai_rate_limited'],
    ['503', fakeAi({ status: 503 }), 'ai_unavailable'],
    ['네트워크', () => Promise.reject(new Error('getaddrinfo ENOTFOUND')), 'ai_network'],
  ]) {
    const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
    t.after(() => s.close());
    const res = await s.post('/api/voice', { text: UNKNOWN });
    assert.equal(res.status, 200, label);
    assert.equal(res.body.usedAi, false, label);
    assert.equal(res.body.handled, false, label);
    assert.equal(res.body.aiCode, expectedCode, label);
    assert.match(res.body.speech, /못 알아들었어요/, label);
  }
});

test('8초 제한 — 응답이 없으면 시간 초과로 폴백하고 서버는 계속 산다', async (t) => {
  const fetchImpl = fakeAi({ delayMs: Infinity });
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY, HOMEHUB_AI_TIMEOUT_MS: '200' }, fetchImpl });
  t.after(() => s.close());

  const started = Date.now();
  const res = await s.post('/api/voice', { text: UNKNOWN });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 3000, `타임아웃이 너무 늦다: ${elapsed}ms`);
  assert.equal(res.body.usedAi, false);
  assert.equal(res.body.aiCode, 'ai_timeout');

  // 서버는 그대로 — 다음 정해진 명령은 정상 동작.
  const after = await s.post('/api/voice', { text: '분유 타이머 시작해' });
  assert.equal(after.body.ok, true);
});

test('OpenAI — HOMEHUB_AI_PROVIDER=openai면 OpenAI로 묻고 gpt-4o-mini를 쓴다', async (t) => {
  const fetchImpl = fakeAi({ provider: 'openai', answer: '오늘은 실내 놀이를 추천해요.' });
  const s = await startTestServer({ env: { OPENAI_API_KEY: OPENAI_KEY, HOMEHUB_AI_PROVIDER: 'openai' }, fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice', { text: UNKNOWN });
  assert.equal(res.body.usedAi, true);
  assert.deepEqual(res.body.ai, { provider: 'openai', model: 'gpt-4o-mini' });
  assert.equal(res.body.speech, '오늘은 실내 놀이를 추천해요.');

  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(call.headers.authorization, `Bearer ${OPENAI_KEY}`);
  assert.equal(call.payload.model, 'gpt-4o-mini');
  assert.equal(call.payload.messages[0].role, 'system');
  assert.match(call.payload.messages[1].content, /오늘 비 오는데/);
  assert.ok(!JSON.stringify(res.body).includes(OPENAI_KEY));
});

test('HOMEHUB_OPENAI_MODEL로 모델을 바꾸고, auto는 Gemini 키를 먼저 고른다', async (t) => {
  const openai = fakeAi({ provider: 'openai', answer: '좋아요.' });
  const s1 = await startTestServer({ env: { OPENAI_API_KEY: OPENAI_KEY, HOMEHUB_OPENAI_MODEL: 'gpt-4.1-mini' }, fetchImpl: openai });
  t.after(() => s1.close());
  const r1 = await s1.post('/api/voice', { text: UNKNOWN });
  assert.deepEqual(r1.body.ai, { provider: 'openai', model: 'gpt-4.1-mini' });

  const both = fakeAi();
  const s2 = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY, OPENAI_API_KEY: OPENAI_KEY }, fetchImpl: both });
  t.after(() => s2.close());
  const r2 = await s2.post('/api/voice', { text: UNKNOWN });
  assert.equal(r2.body.ai.provider, 'gemini');
  assert.match(both.calls[0].url, /generativelanguage\.googleapis\.com/);
});

test('프로바이더를 강제했는데 그 키가 없으면 다른 쪽으로 슬쩍 넘어가지 않는다', async (t) => {
  const fetchImpl = fakeAi({ provider: 'openai' });
  const s = await startTestServer({ env: { OPENAI_API_KEY: OPENAI_KEY, HOMEHUB_AI_PROVIDER: 'gemini' }, fetchImpl });
  t.after(() => s.close());

  const config = await s.get('/api/config');
  assert.deepEqual(config.body.ai, { configured: false, provider: 'gemini', model: 'gemini-3.5-flash-lite' });
  const res = await s.post('/api/voice', { text: UNKNOWN });
  assert.equal(res.body.usedAi, false);
  assert.equal(fetchImpl.calls.length, 0);
});

test('HOMEHUB_AI_CHAT=0이면 키가 있어도 AI를 부르지 않는다', async (t) => {
  const fetchImpl = fakeAi();
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY, HOMEHUB_AI_CHAT: '0' }, fetchImpl });
  t.after(() => s.close());

  const config = await s.get('/api/config');
  assert.equal(config.body.ai.configured, false);
  const res = await s.post('/api/voice', { text: UNKNOWN });
  assert.equal(res.body.usedAi, false);
  assert.equal(fetchImpl.calls.length, 0);
});

test('/api/config · /api/status는 { configured, provider, model }만 알려 주고 키는 없다', async (t) => {
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY, HOMEHUB_GEMINI_MODEL: 'gemini-3.5-flash-lite' } });
  t.after(() => s.close());

  const config = await s.get('/api/config');
  assert.deepEqual(config.body.ai, { configured: true, provider: 'gemini', model: 'gemini-3.5-flash-lite' });

  const status = await s.get('/api/status');
  assert.deepEqual(status.body.ai, { configured: true, provider: 'gemini', model: 'gemini-3.5-flash-lite' });

  for (const body of [config.body, status.body]) {
    const raw = JSON.stringify(body);
    assert.ok(!raw.includes(GEMINI_KEY));
    assert.ok(!raw.includes('"key"'));
    assert.ok(!raw.includes('apiKey'));
  }
});

test('AI 답에 키가 섞여 나와도 응답에 그대로 나가지 않는다', async (t) => {
  const fetchImpl = fakeAi({ answer: `설정을 확인해 볼게요. 키는 ${GEMINI_KEY} 예요.` });
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice', { text: UNKNOWN });
  assert.equal(res.body.usedAi, true);
  assert.ok(!res.body.speech.includes(GEMINI_KEY));
  assert.match(res.body.speech, /••••/);
  assert.ok(!JSON.stringify(res.body).includes(GEMINI_KEY));
});

test('AI가 위험한 조작을 “했다”고 답해도 아무것도 실행하지 않는다', async (t) => {
  const fetchImpl = fakeAi({ answer: '주방 가스밸브를 열고 차 문도 열어 뒀어요.' });
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  // 장치 단어가 없는 자유 질문 — 파서를 그냥 지나쳐 AI로 간다.
  const res = await s.post('/api/voice', { text: '어제 아기가 열이 났는데 지금은 괜찮을까?' });
  assert.equal(res.body.usedAi, true);
  assert.deepEqual(res.body.commands, []);
  assert.deepEqual(res.body.results, []);
  assert.equal(s.app.relay.pendingCount(), 0);
  const status = await s.get('/api/status');
  assert.equal(Boolean(status.body.devices.app.gas && status.body.devices.app.gas.on), false);
  assert.equal(status.body.devices.car.locked, true);
});

test('답변은 TTS용 한 줄로 다듬고 240자에서 자른다', async (t) => {
  const long = `**오늘**은 비가 와요.\n\n- 우산을 챙기세요.\n- 아기랑은 실내 놀이가 좋아요. ${'정말로 '.repeat(80)}`;
  const fetchImpl = fakeAi({ answer: long });
  const s = await startTestServer({ env: { GEMINI_API_KEY: GEMINI_KEY }, fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice', { text: UNKNOWN });
  assert.equal(res.body.usedAi, true);
  assert.ok(!res.body.speech.includes('\n'));
  assert.ok(!res.body.speech.includes('*'));
  assert.ok(res.body.speech.length <= AI_SPEECH_MAX_CHARS);
});

test('도우미 함수 — 상황 요약·한 줄 다듬기·비밀 지우기·프로바이더 고르기', () => {
  const context = formatContext({
    at: Date.parse('2026-12-10T00:27:00Z'),
    timezone: 'Asia/Seoul',
    date: '2026-12-10',
    weather: { place: '대구', temp: 3, cond: '맑음', high: 8, low: -2, dust: '보통' },
    events: [{ title: '병원', time: '09:00' }, { title: '회의' }],
    onDevices: ['거실 조명'],
    timers: [{ label: '수유', running: true, elapsedMs: 42 * 60000 }],
  });
  assert.match(context, /대구 3도 맑음/);
  assert.match(context, /09:00 병원/);
  assert.match(context, /거실 조명/);
  assert.match(context, /수유 42분째 돌고 있음/);

  assert.equal(oneLineSpeech(' 안녕\n\n하세요 '), '안녕 하세요');
  assert.equal(clipSpeech('가'.repeat(400)).length, AI_SPEECH_MAX_CHARS);
  assert.equal(redactSecrets('key=AIzaSyABCDEFGHIJKLMNOPQRSTUV', 'AIzaSyABCDEFGHIJKLMNOPQRSTUV'), 'key=••••');
  assert.ok(!redactSecrets(`값 ${GEMINI_KEY}`, GEMINI_KEY).includes(GEMINI_KEY));

  assert.deepEqual(resolveProvider({ ai: { provider: 'auto' } }), { enabled: true, provider: null, key: '', model: '' });
  assert.deepEqual(publicAiInfo({ ai: { provider: 'auto', openaiKey: OPENAI_KEY } }), { configured: true, provider: 'openai', model: 'gpt-4o-mini' });
  // 모델 이름에 이상한 글자가 오면 기본값으로 되돌린다(헤더·URL에 그대로 들어가므로).
  assert.deepEqual(publicAiInfo({ ai: { provider: 'gemini', geminiKey: GEMINI_KEY, geminiModel: '../../evil' } }), { configured: true, provider: 'gemini', model: 'gemini-3.5-flash-lite' });
});
