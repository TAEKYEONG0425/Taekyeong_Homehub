/**
 * API 인증 테스트 — HOMEHUB_API_KEY(화면/쓰기)와 HOMEHUB_RELAY_KEY(릴레이) 분리,
 * 릴레이 fail-closed, 인증 쿠키, 401 반복 제한.
 * 실제 기기 조작은 하지 않는다(쓰기는 육아 타이머 시작 같은 로컬 상태만).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestServer } from './helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_KEY = 'api-key-for-test';
const RELAY_KEY = 'relay-key-for-test';
const apiHeader = { 'X-Homehub-Key': API_KEY };

test('API 키 설정 시 — 읽기·쓰기 모두 키 없음/틀림 401, 맞음 통과, health만 공개', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_API_KEY: API_KEY, HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  const health = await s.get('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.authRequired, true);

  // 읽기
  assert.equal((await s.get('/api/status')).status, 401);
  assert.equal((await s.get('/api/status', { 'X-Homehub-Key': 'wrong' })).status, 401);
  assert.equal((await s.get('/api/status', apiHeader)).status, 200);
  assert.equal((await s.get('/api/status', { Authorization: `Bearer ${API_KEY}` })).status, 200);
  // 릴레이 키로는 화면 API를 못 연다(키 분리).
  assert.equal((await s.get('/api/status', { 'X-Homehub-Key': RELAY_KEY })).status, 401);

  // 쓰기 (POST/PATCH/DELETE)
  assert.equal((await s.post('/api/timers/feeding/start', {})).status, 401);
  assert.equal((await s.post('/api/timers/feeding/start', {}, { 'X-Homehub-Key': 'wrong' })).status, 401);
  const started = await s.post('/api/timers/feeding/start', {}, apiHeader);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal((await s.patch('/api/routines/nope', {})).status, 401);
  assert.notEqual((await s.patch('/api/routines/nope', {}, apiHeader)).status, 401);
  assert.equal((await s.delete('/api/routines/nope')).status, 401);
  assert.notEqual((await s.delete('/api/routines/nope', apiHeader)).status, 401);
});

test('API 키 미설정 시 — 기존처럼 열리되 health에 authRequired:false로 드러난다', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  const health = await s.get('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.authRequired, false);
  assert.equal((await s.get('/api/status')).status, 200);
  assert.equal((await s.post('/api/timers/feeding/start', {})).status, 200);
});

test('인증 쿠키 — 헤더 통과 시 HMAC 쿠키를 내려주고, 쿠키만으로도 읽힌다(사진·음성용)', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_API_KEY: API_KEY, HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  const first = await s.get('/api/status', apiHeader);
  assert.equal(first.status, 200);
  const setCookie = first.headers.get('set-cookie') || '';
  assert.match(setCookie, /^homehub_api=[0-9a-f]{64};/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.ok(!setCookie.includes(API_KEY), '쿠키에 키 값이 그대로 들어가면 안 된다');

  const cookie = setCookie.split(';')[0];
  assert.equal((await s.get('/api/status', { Cookie: cookie })).status, 200);
  assert.equal((await s.get('/api/status', { Cookie: 'homehub_api=deadbeef' })).status, 401);
});

test('릴레이 fail-closed — 릴레이 키가 없으면 어떤 키를 줘도 401', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_API_KEY: API_KEY, HOMEHUB_RELAY_KEY: '' } });
  t.after(() => s.close());

  assert.equal((await s.get('/api/relay/pending')).status, 401);
  assert.equal((await s.get('/api/relay/pending', apiHeader)).status, 401);
  assert.equal((await s.post('/api/relay/result', { id: 'cmd_1', ok: true })).status, 401);
  // 화면 API는 API 키로 여전히 열린다.
  assert.equal((await s.get('/api/status', apiHeader)).status, 200);
});

test('릴레이 키 분리 — 릴레이는 릴레이 키로만, API 키로는 못 연다', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_API_KEY: API_KEY, HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  assert.equal((await s.get('/api/relay/pending')).status, 401);
  assert.equal((await s.get('/api/relay/pending', apiHeader)).status, 401);
  assert.equal((await s.get('/api/relay/pending', { 'X-Homehub-Key': RELAY_KEY })).status, 200);
  assert.equal(
    (await s.post('/api/relay/result', { id: 'cmd_999', ok: true }, { 'X-Homehub-Key': RELAY_KEY })).status,
    404,
    '릴레이 키가 맞으면 인증을 지나 라우트까지 닿는다',
  );
});

test('NORR 수신 — 방 키 방식 유지, 키가 아예 없으면 fail-closed', async (t) => {
  const open = await startTestServer({ env: { HOMEHUB_API_KEY: API_KEY, HOMEHUB_RELAY_KEY: '' } });
  t.after(() => open.close());
  assert.equal((await open.post('/api/norr/incoming', { text: 'hello' })).status, 401);
  assert.equal((await open.post('/api/norr/incoming', { text: 'hello' }, apiHeader)).status, 401);

  const s = await startTestServer({
    env: { HOMEHUB_API_KEY: API_KEY, HOMEHUB_RELAY_KEY: RELAY_KEY, NORR_KEY: 'room-key-for-test' },
  });
  t.after(() => s.close());
  assert.equal((await s.post('/api/norr/incoming', { text: 'hello' })).status, 401);
  assert.equal(
    (await s.post('/api/norr/incoming', { text: 'hello' }, { 'X-Mailbox-Key': 'room-key-for-test' })).status,
    200,
  );
});

test('매크로 이벤트 — API 키 가드 예외지만 자기 토큰 없이는 401', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_API_KEY: API_KEY, HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  const res = await s.post('/api/macrodroid/event', { event: 'arrived' });
  assert.equal(res.status, 401);
  assert.notEqual(res.body?.code, 'unauthorized', 'API 키가 아니라 매크로 토큰 검사에서 막혀야 한다');
});

test('401 반복 제한 — 같은 IP에서 10번 틀리면 잠깐 429', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_API_KEY: API_KEY, HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  for (let i = 0; i < 10; i += 1) {
    assert.equal((await s.get('/api/status', { 'X-Homehub-Key': 'wrong' })).status, 401, `${i + 1}번째`);
  }
  const limited = await s.get('/api/status', apiHeader);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
});

test('프론트 — 키를 localStorage에 보관해 헤더로 붙이고, 키 값은 코드에 없다', () => {
  for (const file of ['app.js', 'monchhichi-homehub/app.js']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(src, /homehub\.apiKey/, file);
    assert.match(src, /X-Homehub-Key/, file);
    assert.match(src, /prompt\(/, file);
    assert.ok(!src.includes(API_KEY), file);
  }
});

test('홈브레인 경로 — 키 없으면 401, 키 있으면 가드 통과(미설정이라 실제 제어 없음)', async (t) => {
  // 홈브레인 계정 env를 넣지 않으므로 configured:false — 외부 호출 없이 로컬에서만 막힌다.
  const s = await startTestServer({ env: { HOMEHUB_API_KEY: API_KEY, HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  // 읽기 (GET /api/homebrain)
  assert.equal((await s.get('/api/homebrain')).status, 401);
  assert.equal((await s.get('/api/homebrain', { 'X-Homehub-Key': 'wrong' })).status, 401);
  const snap = await s.get('/api/homebrain', apiHeader);
  assert.equal(snap.status, 200);
  assert.equal(snap.body.configured, false);

  // 쓰기 (POST /api/homebrain/control) — 조명·콘센트·난방 직접 제어 경로도 같은 가드를 받는다.
  const payload = { type: 'light', room: 'living', action: 'on' };
  assert.equal((await s.post('/api/homebrain/control', payload)).status, 401);
  assert.equal((await s.post('/api/homebrain/control', payload, { 'X-Homehub-Key': 'wrong' })).status, 401);
  assert.equal(
    (await s.post('/api/homebrain/control', payload, { 'X-Homehub-Key': RELAY_KEY })).status,
    401,
    '릴레이 키로는 홈브레인 제어를 못 연다(키 분리)',
  );
  const passed = await s.post('/api/homebrain/control', payload, apiHeader);
  assert.notEqual(passed.status, 401, 'API 키가 맞으면 가드를 지나 라우트까지 닿는다');
  assert.equal(passed.body?.ok, false, '홈브레인 미설정이라 실제 기기 제어는 일어나지 않는다');
  assert.equal(passed.body?.code, 'not_configured');
});
