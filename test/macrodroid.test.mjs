import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildTriggerUrl,
  cleanParams,
  createMacroDroid,
  isAllowedTriggerUrl,
  macroKeyFor,
  macroParamsFor,
  mask,
  normalizeDeviceId,
  normalizeIdentifier,
  triggerMacro,
  TRIGGER_BASE,
} from '../lib/macrodroid.mjs';
import { startTestServer, createHarness, tempDir } from './helpers.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

/** 매크로드로이드 웹훅만 가로채는 가짜 fetch — 다른 서비스 호출은 조용히 성공시킨다. */
function fakeTrigger({ status = 200, fail = false } = {}) {
  const calls = [];
  const fn = async (url, options = {}) => {
    const target = String(url);
    if (!target.startsWith(TRIGGER_BASE)) return { ok: true, status: 200, json: async () => ({}) };
    calls.push({ url: target, options });
    if (fail) throw new Error('boom');
    return { ok: status >= 200 && status < 300, status };
  };
  fn.calls = calls;
  return fn;
}

const DEVICE_ID = 'c306bcd7-5f78-4895-bee4-69600af77d4d';

/* ------------------------------------------------------------ 순수 함수 */

test('매크로드로이드 — deviceId·identifier는 정해진 글자만 통과한다(SSRF 방어)', () => {
  assert.equal(normalizeDeviceId(DEVICE_ID), DEVICE_ID);
  assert.equal(normalizeDeviceId(` "${DEVICE_ID}" `), DEVICE_ID);
  for (const bad of ['', '   ', '../../etc/passwd', 'http://evil.example/x', 'evil.example/x', 'a b', 'localhost:8787', '<script>']) {
    assert.equal(normalizeDeviceId(bad), '', `허용되면 안 됨: ${bad}`);
  }

  assert.equal(normalizeIdentifier('homehub_tv_on'), 'homehub_tv_on');
  assert.equal(normalizeIdentifier('a.b-c_1'), 'a.b-c_1');
  for (const bad of ['', '-start', '../x', 'a/b', 'a?b=1', 'a#b', '홈허브', 'x'.repeat(65)]) {
    assert.equal(normalizeIdentifier(bad), '', `허용되면 안 됨: ${bad}`);
  }
});

test('매크로드로이드 — 주소는 trigger.macrodroid.com 한 칸일 때만 만든다', () => {
  assert.equal(buildTriggerUrl(DEVICE_ID, 'homehub_tv_on'), `${TRIGGER_BASE}/${DEVICE_ID}/homehub_tv_on`);
  assert.equal(buildTriggerUrl('http://evil.example', 'homehub_tv_on'), null);
  assert.equal(buildTriggerUrl(DEVICE_ID, '../etc'), null);

  assert.equal(isAllowedTriggerUrl(`${TRIGGER_BASE}/${DEVICE_ID}/homehub_tv_on`), true);
  assert.equal(isAllowedTriggerUrl(`${TRIGGER_BASE}/${DEVICE_ID}/homehub_tv_on?value=1`), true);
  for (const bad of [
    `http://${'trigger.macrodroid.com'}/${DEVICE_ID}/homehub_tv_on`,
    `https://evil.example/${DEVICE_ID}/homehub_tv_on`,
    `https://trigger.macrodroid.com.evil.example/${DEVICE_ID}/x`,
    `https://trigger.macrodroid.com@evil.example/${DEVICE_ID}/x`,
    'https://127.0.0.1/x/y',
    'https://10.0.0.5/x/y',
    `https://trigger.macrodroid.com/${DEVICE_ID}`,
    `https://trigger.macrodroid.com/${DEVICE_ID}/x/y`,
    `https://trigger.macrodroid.com:8443/${DEVICE_ID}/x`,
  ]) {
    assert.equal(isAllowedTriggerUrl(bad), false, `차단돼야 함: ${bad}`);
  }
});

test('매크로드로이드 — triggerMacro는 안전한 URL로만 GET하고 실패해도 던지지 않는다', async () => {
  const fetchImpl = fakeTrigger();
  const ok = await triggerMacro({ deviceId: DEVICE_ID, identifier: 'homehub_tv_on', params: { value: '거실 TV 켜짐 & 확인' }, fetchImpl });
  assert.equal(ok.ok, true);
  assert.equal(ok.status, 200);
  assert.equal(fetchImpl.calls.length, 1);
  const url = new URL(fetchImpl.calls[0].url);
  assert.equal(url.protocol, 'https:');
  assert.equal(url.hostname, 'trigger.macrodroid.com');
  assert.equal(url.pathname, `/${DEVICE_ID}/homehub_tv_on`);
  // 한글·공백·&는 인코딩돼 나간다(그대로 붙이지 않는다).
  assert.equal(url.searchParams.get('value'), '거실 TV 켜짐 & 확인');
  assert.ok(!/ /.test(url.search), '공백이 그대로 나가면 안 됨');
  assert.equal(fetchImpl.calls[0].options.method, 'GET');
  assert.equal(fetchImpl.calls[0].options.redirect, 'error');

  // 위험한 값은 fetch를 부르지도 않는다.
  const before = fetchImpl.calls.length;
  const blocked = await triggerMacro({ deviceId: 'http://169.254.169.254/latest', identifier: 'x', fetchImpl });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'invalid_target');
  assert.equal(fetchImpl.calls.length, before);

  const down = await triggerMacro({ deviceId: DEVICE_ID, identifier: 'homehub_tv_on', fetchImpl: fakeTrigger({ fail: true }) });
  assert.equal(down.ok, false);
  assert.equal(down.code, 'network');

  const notFound = await triggerMacro({ deviceId: DEVICE_ID, identifier: 'homehub_tv_on', fetchImpl: fakeTrigger({ status: 404 }) });
  assert.equal(notFound.ok, false);
  assert.equal(notFound.status, 404);
});

test('매크로드로이드 — 넘길 변수는 목록에 있는 것만, 기기 명령은 켜기·끄기만 매크로로 잡는다', () => {
  assert.deepEqual(cleanParams({ value: '1', text: 'x', script: 'rm -rf /', nested: { a: 1 }, volume: 30 }), {
    value: '1',
    text: 'x',
    volume: '30',
  });
  assert.deepEqual(cleanParams(null), {});

  assert.equal(macroKeyFor({ target: 'media_player.living_tv', action: 'turn_on' }), 'tv_on');
  assert.equal(macroKeyFor({ target: 'tv', action: 'turn_off' }), 'tv_off');
  assert.equal(macroKeyFor({ target: 'tv', action: 'select_source', params: { source: 'YouTube' } }), 'tv_youtube');
  assert.equal(macroKeyFor({ target: 'light.living', action: 'turn_off' }), 'light_off');
  assert.equal(macroKeyFor({ target: 'heat.living', action: 'turn_on' }), 'heating_on');
  // 지금 상태를 모르는 동작·매크로가 없는 기기는 부르지 않는다.
  assert.equal(macroKeyFor({ target: 'tv', action: 'toggle' }), null);
  assert.equal(macroKeyFor({ target: 'vent', action: 'turn_on' }), null);
  assert.equal(macroKeyFor({ target: 'light.living', action: 'volume_set' }), null);

  assert.deepEqual(macroParamsFor({ action: 'turn_on', params: { brightness_pct: 40, text: '아주 긴 지시문' } }), { brightness: '40' });
  assert.deepEqual(macroParamsFor({ action: 'select_source', params: { source: 'YouTube' } }), { source: 'YouTube' });
});

test('매크로드로이드 — 마스킹은 앞을 가리고 끝 4글자만 남긴다', () => {
  assert.equal(mask(DEVICE_ID), `••••••${DEVICE_ID.slice(-4)}`);
  assert.equal(mask(''), '');
  assert.equal(mask('abc'), '••••');
});

/* -------------------------------------------------------------- API */

test('매크로드로이드 — 설정 저장 후에도 Device ID 원문은 어디에도 나가지 않는다', async (t) => {
  const fetchImpl = fakeTrigger();
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());

  const before = await s.get('/api/macrodroid/config');
  assert.equal(before.status, 200);
  assert.equal(before.body.configured, false);
  assert.equal(before.body.deviceIdMasked, '');
  assert.ok(Array.isArray(before.body.macros));
  assert.ok(before.body.macros.some((m) => m.key === 'tv_on' && m.identifier === 'homehub_tv_on'));

  const saved = await s.post('/api/macrodroid/config', { deviceId: DEVICE_ID });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ok, true);
  assert.equal(saved.body.configured, true);
  assert.equal(saved.body.deviceIdMasked, `••••••${DEVICE_ID.slice(-4)}`);
  assert.ok(saved.body.message.includes('저장'));

  for (const res of [saved, before, await s.get('/api/macrodroid/config'), await s.get('/api/status'), await s.get('/api/config')]) {
    assert.ok(!JSON.stringify(res.body).includes(DEVICE_ID), 'Device ID 원문이 응답에 들어갔습니다.');
  }

  // 형식이 틀린 Device ID는 저장되지 않는다.
  const bad = await s.post('/api/macrodroid/config', { deviceId: 'http://evil.example/x' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.ok, false);
  assert.ok(bad.body.message.length > 0);

  const status = await s.get('/api/status');
  assert.equal(status.body.integrations.macrodroid.configured, true);

  // 해제하면 configured가 false로 돌아간다.
  const cleared = await s.post('/api/macrodroid/config', { deviceId: '' });
  assert.equal(cleared.body.configured, false);
});

test('매크로드로이드 — TV·조명·난방 명령이면 웹훅을 함께 쏜다(토글은 안 쏨)', async (t) => {
  const fetchImpl = fakeTrigger();
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());

  // 설정 전에는 아무것도 보내지 않는다.
  const beforeSetup = await s.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'turn_on' });
  assert.equal(beforeSetup.body.ok, true);
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(beforeSetup.body.macrodroid, undefined);

  await s.post('/api/macrodroid/config', { deviceId: DEVICE_ID });

  const tvOn = await s.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'turn_on' });
  assert.equal(tvOn.body.ok, true);
  assert.equal(tvOn.body.macrodroid.fired, true);
  assert.equal(tvOn.body.macrodroid.key, 'tv_on');
  assert.equal(tvOn.body.macrodroid.ok, true);
  assert.equal(new URL(fetchImpl.calls.at(-1).url).pathname, `/${DEVICE_ID}/homehub_tv_on`);
  // 링콩 릴레이도 그대로 나간다(기존 동작 유지).
  assert.equal(tvOn.body.pending, true);

  const tvToggle = await s.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'toggle' });
  assert.equal(tvToggle.body.macrodroid, undefined);
  const callsAfterToggle = fetchImpl.calls.length;

  const lightOff = await s.post('/api/command', { route: 'thinqapp', target: 'light.living', action: 'turn_off' });
  assert.equal(lightOff.body.macrodroid.key, 'light_off');
  assert.equal(fetchImpl.calls.length, callsAfterToggle + 1);

  const heatOn = await s.post('/api/command', { route: 'thinqapp', target: 'heat.living', action: 'turn_on' });
  assert.equal(heatOn.body.macrodroid.key, 'heating_on');

  const youtube = await s.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'select_source', params: { source: 'YouTube' } });
  assert.equal(youtube.body.macrodroid.key, 'tv_youtube');
  assert.equal(new URL(fetchImpl.calls.at(-1).url).searchParams.get('source'), 'YouTube');

  // 이름을 비우면 그 매크로만 부르지 않는다.
  await s.post('/api/macrodroid/config', { macros: { light_off: '' } });
  const quiet = await s.post('/api/command', { route: 'thinqapp', target: 'light.living', action: 'turn_off' });
  assert.equal(quiet.body.macrodroid, undefined);
});

test('매크로드로이드 — 장면(거실 모드)도 조명·TV 매크로를 함께 부른다', async (t) => {
  const fetchImpl = fakeTrigger();
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());
  await s.post('/api/macrodroid/config', { deviceId: DEVICE_ID });

  const living = await s.post('/api/command', { route: 'scene', scene: 'living', params: {} });
  assert.equal(living.body.ok, true);
  assert.ok(Array.isArray(living.body.macrodroid));
  const keys = living.body.macrodroid.map((item) => item.key).sort();
  assert.deepEqual(keys, ['light_on', 'tv_on']);
  const paths = fetchImpl.calls.map((call) => new URL(call.url).pathname);
  assert.ok(paths.includes(`/${DEVICE_ID}/homehub_light_on`));
  assert.ok(paths.includes(`/${DEVICE_ID}/homehub_tv_on`));
});

test('매크로드로이드 — 테스트 발신은 설정 전에는 400, 설정 뒤에는 실제 웹훅으로 나간다', async (t) => {
  const fetchImpl = fakeTrigger({ status: 500 });
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());

  const denied = await s.post('/api/macrodroid/test', { key: 'tv_on' });
  assert.equal(denied.status, 400);
  assert.equal(denied.body.code, 'not_configured');
  assert.equal(fetchImpl.calls.length, 0);

  await s.post('/api/macrodroid/config', { deviceId: DEVICE_ID });

  const unknown = await s.post('/api/macrodroid/test', { key: 'nope' });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, 'unknown_macro');

  const slash = await s.post('/api/macrodroid/test', { identifier: '../etc/passwd' });
  assert.equal(slash.status, 400);
  assert.equal(slash.body.code, 'invalid_identifier');

  // 폰이 500을 돌려줘도 서버는 이유를 담아 200으로 알려 준다(화면이 경고만 띄우면 된다).
  const failed = await s.post('/api/macrodroid/test', { key: 'tv_on' });
  assert.equal(failed.status, 200);
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.status, 500);
  assert.equal(failed.body.identifier, 'homehub_tv_on');
  assert.ok(!JSON.stringify(failed.body).includes(DEVICE_ID));

  const good = await s.post('/api/macrodroid/test', { key: 'light_on', params: { value: '테스트' } });
  assert.equal(good.body.ok, false); // 이 서버의 가짜 fetch는 늘 500
  assert.equal(new URL(fetchImpl.calls.at(-1).url).searchParams.get('value'), '테스트');

  const info = await s.get('/api/macrodroid/config');
  assert.equal(info.body.lastTest.identifier, 'homehub_light_on');
  assert.equal(info.body.lastTest.ok, false);
  assert.ok(info.body.recent.some((item) => item.key === 'tv_on'), '최근 기록에 테스트가 남아야 합니다.');
});

test('매크로드로이드 — 역방향 이벤트는 토큰이 맞을 때만 받는다', async (t) => {
  const s = await startTestServer({ fetchImpl: fakeTrigger() });
  t.after(() => s.close());

  // 토큰이 없으면 열린 입구를 만들지 않는다.
  const noSecret = await s.post('/api/macrodroid/event', { event: 'return_home' });
  assert.equal(noSecret.status, 401);
  assert.equal(noSecret.body.code, 'missing_secret');

  const rotated = await s.post('/api/macrodroid/config', { deviceId: DEVICE_ID, rotateSecret: true });
  const secret = rotated.body.webhookSecretValue;
  assert.ok(typeof secret === 'string' && secret.length >= 12, '새 토큰이 한 번은 보여야 합니다.');
  assert.equal(rotated.body.webhookSecret.configured, true);
  assert.ok(rotated.body.webhookSecret.masked.startsWith('••••••'));

  // 다시 읽으면 원문은 없다.
  const info = await s.get('/api/macrodroid/config');
  assert.ok(!JSON.stringify(info.body).includes(secret));

  const wrong = await s.post('/api/macrodroid/event', { event: 'return_home' }, { 'X-Macrodroid-Secret': 'nope-nope-nope' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.code, 'bad_secret');

  const ok = await s.post('/api/macrodroid/event', { event: 'return_home', value: '현관' }, { 'X-Macrodroid-Secret': secret });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.event.event, 'return_home');
  assert.equal(ok.body.event.value, '현관');

  const office = await s.get('/api/office');
  assert.ok(office.body.messages.some((m) => m.text.includes('return_home')));

  const after = await s.get('/api/macrodroid/config');
  assert.equal(after.body.lastEvent.event, 'return_home');

  // 직접 정한 토큰도 받는다.
  const manual = await s.post('/api/macrodroid/config', { webhookSecret: 'my-own-secret-1234' });
  assert.equal(manual.body.webhookSecretValue, undefined, '직접 넣은 토큰은 응답에 되돌려 주지 않는다.');
  const manualOk = await s.post('/api/macrodroid/event', {}, { 'X-Macrodroid-Secret': 'my-own-secret-1234' });
  assert.equal(manualOk.status, 200);
});

test('매크로드로이드 — 설정은 data/macrodroid.json에 남아 서버를 다시 켜도 이어진다', async (t) => {
  const dir = tempDir();
  const fetchImpl = fakeTrigger();
  const first = await startTestServer({ dataDir: dir, fetchImpl });
  await first.post('/api/macrodroid/config', { deviceId: DEVICE_ID, macros: { tv_on: 'fold7_tv_on' } });
  await first.close({ cleanup: false });

  const savedFile = path.join(dir, 'macrodroid.json');
  assert.ok(fs.existsSync(savedFile), 'data/macrodroid.json이 만들어져야 합니다.');
  const raw = JSON.parse(fs.readFileSync(savedFile, 'utf8'));
  assert.equal(raw.deviceId, DEVICE_ID);

  const second = await startTestServer({ dataDir: dir, fetchImpl });
  t.after(() => second.close());
  const info = await second.get('/api/macrodroid/config');
  assert.equal(info.body.configured, true);
  const tvOn = info.body.macros.find((m) => m.key === 'tv_on');
  assert.equal(tvOn.identifier, 'fold7_tv_on');

  const sent = await second.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'turn_on' });
  assert.equal(new URL(fetchImpl.calls.at(-1).url).pathname, `/${DEVICE_ID}/fold7_tv_on`);
  assert.equal(sent.body.macrodroid.ok, true);
});

test('매크로드로이드 — 저장소는 깨진 파일·이상한 값이 있어도 안전한 기본값으로 시작한다', async (t) => {
  const dir = tempDir();
  const file = path.join(dir, 'macrodroid.json');
  fs.writeFileSync(file, JSON.stringify({
    deviceId: 'http://evil.example/x',
    macros: { tv_on: 'a/b', light_on: '' },
    webhookSecret: 'short',
  }), 'utf8');

  const store = createMacroDroid({ file, fetchImpl: fakeTrigger() });
  const info = store.publicInfo();
  assert.equal(info.configured, false);
  assert.equal(info.webhookSecret.configured, false);
  const tvOn = info.macros.find((m) => m.key === 'tv_on');
  assert.equal(tvOn.identifier, 'homehub_tv_on', '깨진 이름은 기본값으로 되돌아갑니다.');
  const lightOn = info.macros.find((m) => m.key === 'light_on');
  assert.equal(lightOn.identifier, '', '비워 둔 매크로는 빈 채로 남습니다.');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
});

test('매크로드로이드 — 제어판 카드가 매크로 목록·테스트 버튼을 그린다(실서버 연동)', async (t) => {
  const fetchImpl = fakeTrigger();
  const server = await startTestServer({ fetchImpl });
  t.after(() => server.close());
  await server.post('/api/macrodroid/config', { deviceId: DEVICE_ID });

  const liveFetch = (url, init) => fetch(server.base + url, init);
  const { sandbox, byId } = createHarness(html, { fetch: liveFetch });
  await new Promise((resolve) => setTimeout(resolve, 120));

  const HH = sandbox.HomeHub;
  assert.ok(HH, 'HomeHub 전역이 없습니다.');
  assert.equal(HH.state.backend, 'live');
  assert.equal(HH.state.macrodroid.configured, true);
  assert.equal(byId.get('macrodroid-badge').textContent, '설정됨');
  assert.match(byId.get('macrodroid-device-state').textContent, /••••••/);

  const list = byId.get('macrodroid-macros').innerHTML;
  assert.ok(list.includes('data-macro="tv_on"'), 'TV 켜기 줄이 없습니다.');
  assert.ok(list.includes('homehub_tv_on'), '기본 매크로 이름이 보이지 않습니다.');
  assert.ok(list.includes('data-act="macrodroid:test"'), '테스트 버튼이 없습니다.');
  assert.ok(!list.includes(DEVICE_ID), 'Device ID 원문이 화면 HTML에 들어갔습니다.');

  // 화면에서 테스트를 누르면 서버가 실제 웹훅을 쏜다.
  const before = fetchImpl.calls.length;
  await HH.testMacrodroid('light_on');
  assert.equal(fetchImpl.calls.length, before + 1);
  assert.equal(new URL(fetchImpl.calls.at(-1).url).pathname, `/${DEVICE_ID}/homehub_light_on`);

  // 화면에서 Device ID를 넣어 저장하면 서버에 남고, 화면에는 원문이 남지 않는다.
  byId.get('macrodroid-device-id').value = '11111111-2222-3333-4444-555555555555';
  await HH.saveMacrodroid();
  const info = await server.get('/api/macrodroid/config');
  assert.equal(info.body.configured, true);
  assert.equal(byId.get('macrodroid-device-id').value, '', '저장 뒤 입력칸을 비워야 합니다.');
  assert.ok(!JSON.stringify(info.body).includes('11111111-2222-3333-4444-555555555555'));
});
