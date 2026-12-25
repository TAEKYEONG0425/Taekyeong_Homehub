/**
 * Home Assistant 연동 테스트.
 *
 * 지키는 것
 *  - HA_BASE_URL·HA_TOKEN이 없으면 /api/ha/*는 configured:false로 조용히 안내하고 HA를 부르지 않는다.
 *  - health·devices·control이 HA REST API(/api/, /api/states, /api/services/{domain}/{service})를
 *    토큰을 붙여 부르고, 토큰은 응답·오류 어디에도 나오지 않는다.
 *  - 기기 목록은 허용 도메인만 정리하고 잠깐 캐시하며, 제어는 허용 목록·숫자 범위를 검증한다.
 *  - HA가 설정·연결됐을 때만 하이브리드 AI가 homebrain·ha 동작을 고르고, 검증 후 실행한다.
 *    HA가 없거나 끊기면 기존 홈브레인·AI 동작은 그대로다.
 *  - 화면은 설정 전·연결됨·연결 끊김·제어 실패를 배지·안내·오류 칸으로 보여 준다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { buildHaControlPlan, filterAndNormalizeStates, normalizeHvacMode } from '../lib/ha.mjs';
import { formatHaDeviceLines, normalizeHomebrainRoom, validateHybridActions } from '../lib/ha-router.mjs';
import { parseHybridAnswer } from '../lib/ai-chat.mjs';
import { createHarness, startTestServer } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('index.html');

const HA_ENV = { HA_BASE_URL: 'http://ha.local:8123', HA_TOKEN: 'ha-test-token' };
const HB_ENV = {
  HOMEBRAIN_ACCOUNT: 'test-account',
  HOMEBRAIN_PASSWORD: 'homebrain-test',
  HOMEBRAIN_APT_NUM: 'test-apt-code',
};
const GEMINI_KEY = 'AIzaSyTest_ha_key_1234567890';

const HA_STATES = [
  { entity_id: 'light.living_room', state: 'on', attributes: { friendly_name: '거실 조명', brightness: 180, supported_features: 40 } },
  { entity_id: 'light.desk_lamp', state: 'off', attributes: { friendly_name: '책상 스탠드' } },
  { entity_id: 'switch.coffee', state: 'off', attributes: { friendly_name: '커피머신' } },
  { entity_id: 'climate.living_ac', state: 'cool', attributes: { friendly_name: '거실 에어컨', temperature: 24, current_temperature: 26, min_temp: 16, max_temp: 30, hvac_modes: ['off', 'cool', 'heat', 'dry', 'fan_only'] } },
  { entity_id: 'media_player.living_tv', state: 'playing', attributes: { friendly_name: '거실 TV', volume_level: 0.35, is_volume_muted: false, source: 'HDMI 1', source_list: ['HDMI 1', 'Netflix'], media_title: '뉴스' } },
  { entity_id: 'fan.bedroom_fan', state: 'on', attributes: { friendly_name: '방1 선풍기', percentage: 50 } },
  { entity_id: 'cover.living_blind', state: 'closed', attributes: { friendly_name: '거실 블라인드', current_position: 0 } },
  { entity_id: 'sensor.living_temp', state: '23.4', attributes: { friendly_name: '거실 온도', unit_of_measurement: '°C', device_class: 'temperature' } },
  { entity_id: 'binary_sensor.front_door', state: 'off', attributes: { friendly_name: '현관문', device_class: 'door' } },
  // 허용 도메인 밖 — 응답에서 빠져야 한다.
  { entity_id: 'automation.morning', state: 'on', attributes: { friendly_name: '아침 자동화' } },
  { entity_id: 'person.taekyeong', state: 'home', attributes: { friendly_name: '태경' } },
  { entity_id: 'zone.home', state: '1', attributes: { friendly_name: '집' } },
  { entity_id: 'weather.home', state: 'sunny', attributes: {} },
  { entity_id: 'script.night', state: 'off', attributes: {} },
];

const HB_ROOMS = [
  { room_num: 1, name: '거실' },
  { room_num: 2, name: '방1' },
  { room_num: 3, name: '방2' },
  { room_num: 4, name: '방3' },
];

function homebrainHouse() {
  const lights = HB_ROOMS.map((room, index) => ({
    ...room,
    lights: [{ light_num: 1, onoff: index === 0 ? 1 : 0 }],
  }));
  const sockets = HB_ROOMS.map((room) => ({
    ...room,
    wall_sockets: [{ wall_socket_num: 1, onoff: 0, current_power: 0 }],
  }));
  const heating = HB_ROOMS.map((room, index) => ({
    type: 'heating',
    room_num: room.room_num,
    unit_num: 1,
    name: room.name,
    onoff: index === 0 ? 1 : 0,
    mode: index === 0 ? 1 : 0,
    setting_temperature: 22,
    temperature: 21,
    error_code: '',
  }));
  return { lights, sockets, heating };
}

/**
 * 가짜 세상 — HA(ha.local)·홈브레인(api.dasangng.co.kr)·Gemini를 호스트로 갈라 응답한다.
 * 보낸 요청은 전부 calls에 남는다.
 */
function createWorld({ ha = { online: true, token: 'ha-test-token', states: HA_STATES, serviceStatus: 200 }, gemini = null, homebrain = false } = {}) {
  const calls = [];
  const house = homebrain ? homebrainHouse() : null;
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const method = String(init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    const bodyText = typeof init.body === 'string' ? init.body : '';
    let body = null;
    try {
      body = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      body = bodyText;
    }
    calls.push({ url: String(url), host: parsed.host, pathname: parsed.pathname, method, headers, body, init });

    if (parsed.host === 'ha.local:8123') {
      if (!ha.online) throw new TypeError('fetch failed');
      if (headers.Authorization !== `Bearer ${ha.token}`) return new Response('401: Unauthorized', { status: 401 });
      if (parsed.pathname === '/api/' && method === 'GET') return json({ message: 'API running.' });
      if (parsed.pathname === '/api/states' && method === 'GET') return json(ha.states);
      if (parsed.pathname.startsWith('/api/services/') && method === 'POST') {
        if (ha.serviceStatus !== 200) return json({ message: 'boom' }, ha.serviceStatus);
        return json([]);
      }
      return new Response('not found', { status: 404 });
    }

    if (parsed.host === 'api.dasangng.co.kr') {
      if (!house) throw new Error('homebrain not expected');
      if (parsed.pathname === '/account/login2') return json({ access_token: 'Bearer test-token', apt_name: '테스트단지' });
      if (parsed.pathname === '/account/refresh') return json({ access_token: 'Bearer test-token-2' });
      if (parsed.pathname === '/remote') return json({ light: 1, wall_socket: 1, heating: 1, cooling: 0 });
      if (parsed.pathname === '/remote/light') return json(house.lights);
      if (parsed.pathname === '/remote/wall_socket') return json(house.sockets);
      if (parsed.pathname === '/remote/heating') return json(house.heating);
      if (method === 'PUT' || method === 'POST') return json({});
      return json({ message: 'not found' }, 404);
    }

    if (parsed.host === 'generativelanguage.googleapis.com') {
      const text = typeof gemini === 'function' ? gemini(body) : (gemini ?? '{"speech":"알겠어요."}');
      return json({ candidates: [{ content: { parts: [{ text }] } }] });
    }

    throw new Error(`unexpected fetch: ${url}`);
  };
  fetchImpl.calls = calls;
  return { fetchImpl, calls };
}

function localDate() {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

/* ---------------------------------------------------------------- 설정 */

test('설정 — HA_BASE_URL·HA_TOKEN을 읽고 끝 슬래시를 떼며 예전 HA_URL도 받는다', () => {
  const cfg = loadConfig({ HA_BASE_URL: 'http://ha.local:8123///', HA_TOKEN: '  tok  ' });
  assert.equal(cfg.ha.url, 'http://ha.local:8123');
  assert.equal(cfg.ha.token, 'tok');
  assert.ok(cfg.ha.timeoutMs >= 500 && cfg.ha.timeoutMs <= 15000);
  assert.ok(cfg.ha.ttlMs >= 1000 && cfg.ha.ttlMs <= 120000);

  const legacy = loadConfig({ HA_URL: 'http://old.local:8123/', HA_TOKEN: 't' });
  assert.equal(legacy.ha.url, 'http://old.local:8123');
  assert.equal(loadConfig({}).ha.url, '');
  assert.equal(loadConfig({ HA_BASE_URL: 'http://new.local:8123', HA_URL: 'http://old.local:8123' }).ha.url, 'http://new.local:8123');
});

/* ---------------------------------------------------------------- 미설정 */

test('HA 미설정 — health·devices는 200에 configured:false, control은 400, HA 요청은 0회', async (t) => {
  const world = createWorld();
  const s = await startTestServer({ fetchImpl: world.fetchImpl });
  t.after(() => s.close());

  const health = await s.get('/api/ha/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, false);
  assert.equal(health.body.configured, false);
  assert.equal(health.body.reachable, false);
  assert.match(health.body.message, /HA_BASE_URL/);
  assert.match(health.body.message, /HA_TOKEN/);

  const devices = await s.get('/api/ha/devices');
  assert.equal(devices.status, 200);
  assert.equal(devices.body.ok, false);
  assert.equal(devices.body.configured, false);
  assert.equal(devices.body.reachable, false);
  assert.deepEqual(devices.body.devices, []);
  assert.equal(devices.body.count, 0);

  const control = await s.post('/api/ha/control', { entity_id: 'light.desk_lamp', action: 'turn_on' });
  assert.equal(control.status, 400);
  assert.equal(control.body.ok, false);
  assert.equal(control.body.code, 'not_configured');

  assert.equal(world.calls.length, 0, '설정 전에는 HA로 아무 요청도 보내지 않아야 합니다.');

  // 기존 상태·홈브레인 API는 그대로 동작한다.
  const status = await s.get('/api/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.integrations.ha.configured, false);
  const hb = await s.get('/api/homebrain');
  assert.equal(hb.status, 200);
  assert.equal(hb.body.configured, false);
});

/* ---------------------------------------------------------------- health */

test('연결 확인 — GET {HA_BASE_URL}/api/에 Bearer 토큰으로 묻고, 토큰은 응답에 없다', async (t) => {
  const world = createWorld();
  const s = await startTestServer({ env: { HA_BASE_URL: 'http://ha.local:8123/', HA_TOKEN: 'ha-test-token' }, fetchImpl: world.fetchImpl });
  t.after(() => s.close());

  const res = await s.get('/api/ha/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.configured, true);
  assert.equal(res.body.reachable, true);
  assert.equal(res.body.message, 'API running.');
  assert.ok(!JSON.stringify(res.body).includes('ha-test-token'));
  const call = world.calls.find((item) => item.pathname === '/api/');
  assert.ok(call, 'HA /api/를 불러야 합니다.');
  assert.equal(call.headers.Authorization, 'Bearer ha-test-token');
  assert.match(String(call.url), /^http:\/\/ha\.local:8123\/api\/$/);

  // 토큰이 틀리면 401 → reachable:false, 토큰 값은 나가지 않는다.
  const badAuth = createWorld({ ha: { online: true, token: 'other-token', states: HA_STATES, serviceStatus: 200 } });
  const sb = await startTestServer({ env: HA_ENV, fetchImpl: badAuth.fetchImpl });
  t.after(() => sb.close());
  const unauth = await sb.get('/api/ha/health');
  assert.equal(unauth.status, 200);
  assert.equal(unauth.body.ok, false);
  assert.equal(unauth.body.configured, true);
  assert.equal(unauth.body.reachable, false);
  assert.match(unauth.body.message, /토큰/);
  assert.ok(!JSON.stringify(unauth.body).includes('ha-test-token'));

  // 네트워크 오류도 크래시 없이 안내
  const down = createWorld({ ha: { online: false, token: 'ha-test-token', states: HA_STATES, serviceStatus: 200 } });
  const sd = await startTestServer({ env: HA_ENV, fetchImpl: down.fetchImpl });
  t.after(() => sd.close());
  const offline = await sd.get('/api/ha/health');
  assert.equal(offline.status, 200);
  assert.equal(offline.body.ok, false);
  assert.equal(offline.body.reachable, false);
  assert.match(offline.body.message, /연결하지 못/);
});

/* ---------------------------------------------------------------- devices */

test('기기 목록 — 허용 도메인만 정리하고 잠깐 캐시한다', async (t) => {
  const world = createWorld();
  const s = await startTestServer({ env: HA_ENV, fetchImpl: world.fetchImpl });
  t.after(() => s.close());

  const res = await s.get('/api/ha/devices');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.configured, true);
  assert.equal(res.body.reachable, true);
  assert.equal(res.body.count, 9);
  assert.equal(res.body.devices.length, 9);
  assert.ok(res.body.syncedAt);
  assert.ok(!JSON.stringify(res.body).includes('ha-test-token'));

  const byId = new Map(res.body.devices.map((device) => [device.entity_id, device]));
  for (const excluded of ['automation.morning', 'person.taekyeong', 'zone.home', 'weather.home', 'script.night']) {
    assert.equal(byId.has(excluded), false, `${excluded}는 빠져야 합니다.`);
  }

  const light = byId.get('light.living_room');
  assert.equal(light.domain, 'light');
  assert.equal(light.name, '거실 조명');
  assert.equal(light.state, 'on');
  assert.equal(light.controllable, true);
  assert.equal(light.attributes.brightness, 180);
  assert.equal(light.attributes.brightness_pct, 71);
  assert.equal('supported_features' in light.attributes, false);
  assert.equal(byId.get('light.desk_lamp').name, '책상 스탠드');

  const climate = byId.get('climate.living_ac');
  assert.equal(climate.attributes.temperature, 24);
  assert.equal(climate.attributes.current_temperature, 26);
  assert.deepEqual(climate.attributes.hvac_modes, ['off', 'cool', 'heat', 'dry', 'fan_only']);

  const tv = byId.get('media_player.living_tv');
  assert.equal(tv.attributes.volume_level, 0.35);
  assert.equal(tv.attributes.is_volume_muted, false);
  assert.equal(tv.attributes.source, 'HDMI 1');

  const sensor = byId.get('sensor.living_temp');
  assert.equal(sensor.controllable, false);
  assert.equal(sensor.attributes.unit_of_measurement, '°C');
  assert.equal(byId.get('binary_sensor.front_door').controllable, false);

  // 도메인 순서는 늘 같다.
  const order = ['light', 'switch', 'climate', 'media_player', 'fan', 'cover', 'sensor', 'binary_sensor'];
  const seq = res.body.devices.map((device) => order.indexOf(device.domain));
  assert.deepEqual(seq, [...seq].sort((a, b) => a - b));

  // 캐시 — 10초 안의 두 번째 호출은 HA를 다시 부르지 않는다. refresh=1만 새로 읽는다.
  const statesCalls = () => world.calls.filter((call) => call.pathname === '/api/states').length;
  assert.equal(statesCalls(), 1);
  const again = await s.get('/api/ha/devices');
  assert.equal(again.body.count, 9);
  assert.equal(statesCalls(), 1);
  const refreshed = await s.get('/api/ha/devices?refresh=1');
  assert.equal(refreshed.body.count, 9);
  assert.equal(statesCalls(), 2);
});

/* ---------------------------------------------------------------- control */

test('제어 — 허용 목록·숫자 범위를 검증하고 HA 서비스로 보낸다', async (t) => {
  const world = createWorld();
  const s = await startTestServer({ env: HA_ENV, fetchImpl: world.fetchImpl });
  t.after(() => s.close());
  await s.get('/api/ha/devices');

  const post = (payload) => s.post('/api/ha/control', payload);
  const serviceCalls = () => world.calls.filter((call) => call.method === 'POST' && call.pathname.startsWith('/api/services/'));

  // 조명 — 켜면서 밝기%
  let res = await post({ entity_id: 'light.desk_lamp', action: 'turn_on', brightness_pct: 70 });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.domain, 'light');
  assert.equal(res.body.service, 'turn_on');
  assert.deepEqual(res.body.data, { entity_id: 'light.desk_lamp', brightness_pct: 70 });
  assert.match(res.body.message, /책상 스탠드/);
  assert.equal(serviceCalls().length, 1);
  assert.equal(serviceCalls()[0].pathname, '/api/services/light/turn_on');
  assert.deepEqual(serviceCalls()[0].body, { entity_id: 'light.desk_lamp', brightness_pct: 70 });

  // 밝기 전용 동작
  res = await post({ entity_id: 'light.living_room', action: 'set_brightness', brightness_pct: 40 });
  assert.equal(res.body.service, 'turn_on');
  assert.equal(res.body.data.brightness_pct, 40);

  // 스위치
  res = await post({ entity_id: 'switch.coffee', action: 'toggle' });
  assert.equal(res.body.service, 'toggle');
  assert.equal(res.body.action, 'toggle');

  // 공조 — 온도(소수 한 자리), 모드(한국어 별칭 허용)
  res = await post({ entity_id: 'climate.living_ac', action: 'set_temperature', temperature: 22.5 });
  assert.equal(res.body.service, 'set_temperature');
  assert.equal(res.body.data.temperature, 22.5);
  res = await post({ entity_id: 'climate.living_ac', action: 'set_hvac_mode', mode: '냉방' });
  assert.equal(res.body.data.hvac_mode, 'cool');

  // 미디어 — 볼륨%→0~1, 입력 전환
  res = await post({ entity_id: 'media_player.living_tv', action: 'volume_set', volume_pct: 30 });
  assert.equal(res.body.data.volume_level, 0.3);
  res = await post({ entity_id: 'media_player.living_tv', action: 'select_source', source: 'Netflix' });
  assert.equal(res.body.data.source, 'Netflix');
  res = await post({ entity_id: 'media_player.living_tv', action: 'volume_mute', muted: true });
  assert.equal(res.body.data.is_volume_muted, true);

  // 선풍기·커버
  res = await post({ entity_id: 'fan.bedroom_fan', action: 'set_percentage', percentage: 80 });
  assert.equal(res.body.data.percentage, 80);
  res = await post({ entity_id: 'cover.living_blind', action: 'set_position', position: 50 });
  assert.equal(res.body.service, 'set_position');
  assert.equal(res.body.data.position, 50);

  // 잘못된 요청 — HA로 보내지 않는다.
  const before = serviceCalls().length;
  const cases = [
    [{ entity_id: 'bad id', action: 'turn_on' }, 'invalid_entity'],
    [{ entity_id: 'sensor.living_temp', action: 'turn_on' }, 'not_controllable'],
    [{ entity_id: 'light.desk_lamp', action: 'explode' }, 'unsupported_action'],
    [{ entity_id: 'climate.living_ac', action: 'set_temperature', temperature: 99 }, 'bad_temperature'],
    [{ entity_id: 'climate.living_ac', action: 'set_temperature' }, 'bad_temperature'],
    [{ entity_id: 'light.desk_lamp', action: 'turn_on', brightness_pct: 150 }, 'bad_brightness'],
    [{ entity_id: 'media_player.living_tv', action: 'volume_set', volume_level: 2 }, 'bad_volume'],
    [{ entity_id: 'climate.living_ac', action: 'set_hvac_mode', hvac_mode: 'turbo' }, 'bad_hvac_mode'],
    [{ entity_id: 'cover.living_blind', action: 'set_position', position: -5 }, 'bad_position'],
    [{ entity_id: 'fan.bedroom_fan', action: 'set_percentage', percentage: 'abc' }, 'bad_percentage'],
  ];
  for (const [payload, code] of cases) {
    const bad = await post(payload);
    assert.equal(bad.status, 400, JSON.stringify(payload));
    assert.equal(bad.body.ok, false);
    assert.equal(bad.body.code, code, JSON.stringify(payload));
  }
  assert.equal(serviceCalls().length, before, '검증에 걸린 요청은 HA로 가면 안 됩니다.');

  // HA가 500을 돌려주면 502 + 안내, 토큰은 응답에 없다.
  const failing = createWorld({ ha: { online: true, token: 'ha-test-token', states: HA_STATES, serviceStatus: 500 } });
  const sf = await startTestServer({ env: HA_ENV, fetchImpl: failing.fetchImpl });
  t.after(() => sf.close());
  const err = await sf.post('/api/ha/control', { entity_id: 'light.desk_lamp', action: 'turn_on' });
  assert.equal(err.status, 502);
  assert.equal(err.body.ok, false);
  assert.equal(err.body.code, 'ha_error');
  assert.match(err.body.message, /HTTP 500/);
  assert.ok(!JSON.stringify(err.body).includes('ha-test-token'));
});

test('API 키 가드 — HOMEHUB_API_KEY가 있으면 /api/ha/*도 키 없이는 401', async (t) => {
  const world = createWorld();
  const s = await startTestServer({ env: { HOMEHUB_API_KEY: 'api-key-test', ...HA_ENV }, fetchImpl: world.fetchImpl });
  t.after(() => s.close());
  const headers = { 'X-Homehub-Key': 'api-key-test' };

  assert.equal((await s.get('/api/ha/health')).status, 401);
  assert.equal((await s.get('/api/ha/devices')).status, 401);
  assert.equal((await s.post('/api/ha/control', { entity_id: 'light.desk_lamp', action: 'turn_on' })).status, 401);
  assert.equal(world.calls.length, 0, '인증 전에는 HA를 부르지 않아야 합니다.');

  assert.equal((await s.get('/api/ha/health', headers)).status, 200);
  assert.equal((await s.get('/api/ha/devices', headers)).status, 200);
  const control = await s.post('/api/ha/control', { entity_id: 'light.desk_lamp', action: 'turn_on' }, headers);
  assert.equal(control.status, 200);
  assert.equal(control.body.ok, true);
});

/* ---------------------------------------------------------------- 하이브리드 AI */

test('하이브리드 AI — HA·홈브레인 기기 목록을 함께 주고 두 기기 동작을 검증해 실행한다', async (t) => {
  const actionReply = JSON.stringify({
    speech: '안방 불을 끄고 거실 TV를 켰어요.',
    actions: [
      { route: 'homebrain', kind: 'light', room: 'bedroom2', action: 'turn_off' },
      { route: 'ha', entity_id: 'media_player.living_tv', action: 'turn_on' },
    ],
  });
  const world = createWorld({ gemini: () => actionReply, homebrain: true });
  const s = await startTestServer({ env: { ...HB_ENV, ...HA_ENV, GEMINI_API_KEY: GEMINI_KEY }, fetchImpl: world.fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice', { text: '오늘 비 오는데 아기랑 뭐 할까?' });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.handled, true);
  assert.equal(res.body.usedAi, true);
  assert.equal(res.body.hybrid, true);
  assert.deepEqual(res.body.intents, ['ai.command']);
  assert.equal(res.body.commands.length, 2);
  assert.equal(res.body.commands[0].route, 'homebrain');
  assert.equal(res.body.commands[0].target, 'homebrain.light.bedroom2');
  assert.equal(res.body.commands[1].route, 'ha');
  assert.equal(res.body.commands[1].target, 'media_player.living_tv');
  assert.equal(res.body.results.length, 2);
  assert.equal(res.body.results.every((item) => item.ok), true);
  assert.match(res.body.speech, /안방|거실|켰어요|껐어요/);

  // 홈브레인 — 방2(room_num 3) 조명 끄기 PUT
  const puts = world.calls.filter((call) => call.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].pathname, '/remote/light/3');
  assert.equal(puts[0].body, 'onoff=0');

  // HA — 미디어 플레이어 켜기 서비스 호출
  const haCalls = world.calls.filter((call) => call.method === 'POST' && call.pathname.startsWith('/api/services/'));
  assert.equal(haCalls.length, 1);
  assert.equal(haCalls[0].pathname, '/api/services/media_player/turn_on');
  assert.deepEqual(haCalls[0].body, { entity_id: 'media_player.living_tv' });
  assert.equal(haCalls[0].headers.Authorization, 'Bearer ha-test-token');

  // Gemini 프롬프트 — 두 기기 목록과 명령 라우팅 지시가 함께 들어갔다.
  const geminiCall = world.calls.find((call) => call.host === 'generativelanguage.googleapis.com');
  const sent = JSON.stringify(geminiCall.body);
  assert.match(sent, /\[Home Assistant 기기\]/);
  assert.match(sent, /media_player\.living_tv/);
  assert.match(sent, /\[홈브레인 기기\]/);
  assert.match(sent, /homebrain\.light\.bedroom2/);
  assert.match(sent, /명령 라우팅/);
  assert.ok(!sent.includes('ha-test-token'));

  // 키·토큰은 응답 어디에도 없다.
  assert.ok(!JSON.stringify(res.body).includes('ha-test-token'));
  assert.ok(!JSON.stringify(res.body).includes(GEMINI_KEY));
});

test('하이브리드 AI — 목록에 없는 기기·읽기 전용 센서·모르는 route는 실행하지 않는다', async (t) => {
  const actionReply = JSON.stringify({
    speech: '일부는 실행하지 못했어요.',
    actions: [
      { route: 'ha', entity_id: 'sensor.living_temp', action: 'turn_on' },
      { route: 'ha', entity_id: 'light.not_in_list', action: 'turn_on' },
      { route: 'ha', entity_id: 'light.desk_lamp', action: 'turn_on' },
      { route: 'vehicle', target: 'vehicle.primary', action: 'unlock' },
    ],
  });
  const world = createWorld({ gemini: () => actionReply, homebrain: true });
  const s = await startTestServer({ env: { ...HB_ENV, ...HA_ENV, GEMINI_API_KEY: GEMINI_KEY }, fetchImpl: world.fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice', { text: '집에 있는 기기 하나만 켜 줘' });
  assert.equal(res.status, 200);
  assert.equal(res.body.hybrid, true);
  assert.equal(res.body.ok, false, '거절된 동작이 있으면 ok:false로 알려야 합니다.');
  assert.equal(res.body.results.length, 1);
  assert.equal(res.body.results[0].ok, true);
  assert.equal(res.body.rejected.length, 3);
  assert.deepEqual(
    res.body.rejected.map((item) => item.code).sort(),
    ['not_controllable', 'unknown_device', 'unknown_route'].sort(),
  );

  const haCalls = world.calls.filter((call) => call.method === 'POST' && call.pathname.startsWith('/api/services/'));
  assert.equal(haCalls.length, 1);
  assert.equal(haCalls[0].pathname, '/api/services/light/turn_on');
  assert.deepEqual(haCalls[0].body, { entity_id: 'light.desk_lamp' });
});

test('HA 미설정 — 하이브리드 지시·기기 목록 없이 기존 AI 말만 돌려주고 동작을 실행하지 않는다', async (t) => {
  const reply = JSON.stringify({
    speech: '거실 조명이 켜져 있어요.',
    actions: [{ route: 'ha', entity_id: 'light.desk_lamp', action: 'turn_on' }],
  });
  const world = createWorld({ gemini: () => reply, homebrain: true });
  const s = await startTestServer({ env: { ...HB_ENV, GEMINI_API_KEY: GEMINI_KEY }, fetchImpl: world.fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice', { text: '오늘 비 오는데 아기랑 뭐 할까?' });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.usedAi, true);
  assert.equal(res.body.hybrid, undefined);
  assert.deepEqual(res.body.commands, []);
  assert.deepEqual(res.body.results, []);

  // HA도 홈브레인 PUT도 실행되지 않았다.
  assert.equal(world.calls.some((call) => call.host === 'ha.local:8123'), false);
  assert.equal(world.calls.some((call) => call.method === 'PUT'), false);

  const geminiCall = world.calls.find((call) => call.host === 'generativelanguage.googleapis.com');
  const sent = JSON.stringify(geminiCall.body);
  assert.ok(!sent.includes('[Home Assistant 기기]'));
  assert.ok(!sent.includes('명령 라우팅'));

  // 기존 홈브레인 음성 명령은 그대로 돈다.
  const voice = await s.post('/api/voice', { text: '거실 불 켜줘' });
  assert.equal(voice.body.ok, true);
  assert.equal(voice.body.commands[0].route, 'homebrain');
  assert.equal(voice.body.intents[0], 'light.living.on');
});

test('HA 설정은 됐지만 연결이 끊기면 — 하이브리드를 끄고 기존 홈브레인·AI 동작을 유지한다', async (t) => {
  const reply = '평범한 답이에요.';
  const world = createWorld({ ha: { online: false, token: 'ha-test-token', states: HA_STATES, serviceStatus: 200 }, gemini: () => reply, homebrain: true });
  const s = await startTestServer({ env: { ...HB_ENV, ...HA_ENV, GEMINI_API_KEY: GEMINI_KEY }, fetchImpl: world.fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/voice', { text: '오늘 비 오는데 아기랑 뭐 할까?' });
  assert.equal(res.body.ok, true);
  assert.equal(res.body.usedAi, true);
  assert.equal(res.body.hybrid, undefined);
  assert.equal(res.body.speech, reply);

  const geminiCall = world.calls.find((call) => call.host === 'generativelanguage.googleapis.com');
  const sent = JSON.stringify(geminiCall.body);
  assert.ok(!sent.includes('[Home Assistant 기기]'));

  const voice = await s.post('/api/voice', { text: '거실 불 켜줘' });
  assert.equal(voice.body.ok, true);
  assert.equal(voice.body.commands[0].route, 'homebrain');
  // HA 연결 실패는 한 번 시도하고 잠깐 캐시된다.
  assert.equal(world.calls.filter((call) => call.host === 'ha.local:8123').length, 1);
});

test('하이브리드 오디오 — AI가 고른 actions를 실행하고 결과를 돌려준다', async (t) => {
  const audioAnswer = JSON.stringify({
    transcript: '금콩아 책상 스탠드 켜 줘',
    command: '',
    reply: '',
    actions: [{ route: 'ha', entity_id: 'light.desk_lamp', action: 'turn_on' }],
  });
  const world = createWorld({ gemini: () => audioAnswer, homebrain: true });
  const s = await startTestServer({ env: { ...HB_ENV, ...HA_ENV, GEMINI_API_KEY: GEMINI_KEY }, fetchImpl: world.fetchImpl });
  t.after(() => s.close());

  const audio = Buffer.alloc(4096, 7).toString('base64');
  const res = await s.post('/api/voice-audio', { audioBase64: audio, mimeType: 'audio/webm' });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.handled, true);
  assert.equal(res.body.hybrid, true);
  assert.equal(res.body.mode, 'audio');
  assert.equal(res.body.usedAi, true);
  assert.equal(res.body.transcript, '금콩아 책상 스탠드 켜 줘');
  assert.equal(res.body.results.length, 1);
  assert.equal(res.body.commands[0].route, 'ha');

  const haCalls = world.calls.filter((call) => call.method === 'POST' && call.pathname.startsWith('/api/services/'));
  assert.equal(haCalls.length, 1);
  assert.equal(haCalls[0].pathname, '/api/services/light/turn_on');
  assert.deepEqual(haCalls[0].body, { entity_id: 'light.desk_lamp' });

  const geminiCall = world.calls.find((call) => call.host === 'generativelanguage.googleapis.com');
  assert.match(JSON.stringify(geminiCall.body), /light\.desk_lamp/);
});

/* ---------------------------------------------------------------- 라우터 단위 */

test('라우터 단위 — 방 별칭·hvac 모드·AI JSON 파싱·기기 줄 만들기', () => {
  assert.equal(normalizeHomebrainRoom('안방'), 'bedroom2');
  assert.equal(normalizeHomebrainRoom('침실 3'), 'bedroom3');
  assert.equal(normalizeHomebrainRoom('room2'), 'bedroom2');
  assert.equal(normalizeHomebrainRoom('living'), 'living');
  assert.equal(normalizeHomebrainRoom('옥상'), '');

  assert.equal(normalizeHvacMode('냉방'), 'cool');
  assert.equal(normalizeHvacMode('HEAT'), 'heat');
  assert.equal(normalizeHvacMode('turbo'), '');

  assert.deepEqual(
    parseHybridAnswer('```json\n{"speech":"켰어요","actions":[{"route":"ha","entity_id":"light.desk_lamp","action":"turn_on"}]}\n```'),
    { speech: '켰어요', actions: [{ route: 'ha', entity_id: 'light.desk_lamp', action: 'turn_on' }] },
  );
  assert.deepEqual(parseHybridAnswer('그냥 말이에요'), { speech: '그냥 말이에요', actions: [] });

  const cards = filterAndNormalizeStates(HA_STATES);
  const lines = formatHaDeviceLines(cards);
  assert.equal(lines.length, 9);
  assert.ok(lines.some((line) => line.includes('light.desk_lamp') && line.includes('책상 스탠드') && line.includes('제어가능')));
  assert.ok(lines.some((line) => line.includes('sensor.living_temp') && line.includes('읽기전용')));

  // 서버 검증 단위 — 목록 밖 엔티티·범위 밖 온도 거절
  const verdict = validateHybridActions(
    [
      { route: 'ha', entity_id: 'light.desk_lamp', action: 'turn_on' },
      { route: 'ha', entity_id: 'climate.living_ac', action: 'set_temperature', temperature: 60 },
      { route: 'homebrain', kind: 'heating', room: '안방', action: 'set_mode', mode: '외출' },
    ],
    {
      haDevices: cards,
      homebrainSnapshot: { ok: true, lights: [], sockets: [], heating: [{ key: 'bedroom2', name: '방2', unit: 1, on: false, mode: 0, target: 22 }] },
      haConfigured: true,
      homebrainConfigured: true,
    },
  );
  assert.equal(verdict.accepted.length, 2);
  assert.equal(verdict.rejected.length, 1);
  assert.equal(verdict.rejected[0].code, 'bad_temperature');
  assert.equal(verdict.accepted[1].command.target, 'homebrain.heating.bedroom2');
  assert.deepEqual(verdict.accepted[1].params, { mode: 'away' });

  // buildHaControlPlan 단위
  assert.equal(buildHaControlPlan('sensor.living_temp', 'turn_on').code, 'not_controllable');
  assert.equal(buildHaControlPlan('light.x', 'turn_on', { brightness_pct: '잘못' }).code, 'bad_brightness');
  assert.equal(buildHaControlPlan('light.x', 'turn_on').ok, true);
});

/* ---------------------------------------------------------------- 화면 */

function haSandbox(options = {}) {
  const { sandbox, byId } = createHarness(html, options);
  return { HH: sandbox.HomeHub, byId, sandbox };
}

test('화면 — HA 설정 전에는 배지 "설정 전"과 HA_BASE_URL·HA_TOKEN 안내를 보여 준다', () => {
  const { HH, byId } = haSandbox();
  HH.state.ha = { ...HH.state.ha, known: true, configured: false, reachable: false, devices: [], count: 0 };
  HH.renderHA();

  assert.equal(byId.get('ha-badge').textContent, '설정 전');
  assert.equal(byId.get('ha-badge').dataset.state, 'off');
  const markup = byId.get('ha-list').innerHTML;
  assert.match(markup, /HA_BASE_URL/);
  assert.match(markup, /HA_TOKEN/);
  assert.match(markup, /설정 시 기기 자동 표시/);
  assert.equal(byId.get('ha-error').hidden, true);
  assert.match(byId.get('ha-status').textContent, /HA_BASE_URL/);

  // 섹션·연결 확인 버튼이 화면에 있다.
  assert.ok(html.includes('id="ha"'));
  assert.ok(html.includes('id="ha-check"'));
  assert.ok(html.includes('연결 확인'));
  assert.ok(html.includes('data-act="ha:health"'));
});

test('화면 — HA 연결됨이면 도메인별로 묶고 제어 버튼·읽기 전용 센서를 그린다', () => {
  const { HH, byId } = haSandbox();
  const devices = filterAndNormalizeStates(HA_STATES);
  HH.state.ha = { ...HH.state.ha, known: true, configured: true, reachable: true, devices, count: devices.length, syncedAt: '2026-12-25T01:54:00.000Z' };
  HH.renderHA();

  assert.equal(byId.get('ha-badge').textContent, 'HA 연결됨');
  assert.equal(byId.get('ha-badge').dataset.state, 'connected');
  assert.match(byId.get('ha-status').textContent, /9개 기기 연결됨/);

  const markup = byId.get('ha-list').innerHTML;
  for (const domain of ['light', 'switch', 'climate', 'media_player', 'fan', 'cover', 'sensor', 'binary_sensor']) {
    assert.match(markup, new RegExp(`data-domain="${domain}"`), `${domain} 묶음이 있어야 합니다.`);
  }
  assert.match(markup, /조명/);
  assert.match(markup, /거실 조명/);
  assert.match(markup, /책상 스탠드/);
  assert.equal((markup.match(/class="ha-group"/g) || []).length, 8);

  // 제어 버튼 — 켜짐은 누르면 끄기(data-on="false"), 꺼짐은 누르면 켜기(data-on="true")
  assert.match(markup, /data-act="ha:power" data-entity="light\.desk_lamp" data-on="true"/);
  assert.match(markup, /data-act="ha:power" data-entity="light\.living_room" data-on="false"/);
  assert.match(markup, /data-act="ha:brightness" data-entity="light\.living_room" data-value="60"/);
  assert.match(markup, /data-act="ha:temp" data-entity="climate\.living_ac" data-delta="-1"/);
  assert.match(markup, /data-act="ha:mode" data-entity="climate\.living_ac" data-mode="cool"/);
  assert.match(markup, /data-act="ha:volume" data-entity="media_player\.living_tv" data-delta="0\.1"/);
  assert.match(markup, /data-act="ha:mute" data-entity="media_player\.living_tv"/);
  assert.match(markup, /data-act="ha:media" data-entity="media_player\.living_tv"/);
  assert.match(markup, /data-act="ha:fan" data-entity="fan\.bedroom_fan" data-value="60"/);
  assert.match(markup, /data-act="ha:cover" data-entity="cover\.living_blind" data-action="close_cover"/);

  // 센서 카드는 제어 버튼 없이 읽기 전용
  const start = markup.indexOf('data-entity="sensor.living_temp"');
  const end = markup.indexOf('</article>', start) + '</article>'.length;
  const sensorCard = markup.slice(start, end);
  assert.ok(sensorCard.includes('읽기 전용'));
  assert.ok(!sensorCard.includes('ha:power'));
  assert.match(sensorCard, /23\.4 °C/);
});

test('화면 — HA 연결 끊김이면 배지 "연결 끊김"과 이유를 보여 준다', () => {
  const { HH, byId } = haSandbox();
  HH.state.ha = { ...HH.state.ha, known: true, configured: true, reachable: false, message: 'Home Assistant에 연결하지 못했어요. (HA_BASE_URL·네트워크 확인)', devices: [] };
  HH.renderHA();
  assert.equal(byId.get('ha-badge').textContent, '연결 끊김');
  assert.equal(byId.get('ha-badge').dataset.state, 'error');
  assert.match(byId.get('ha-list').innerHTML, /연결하지 못했어요/);
  assert.match(byId.get('ha-status').textContent, /연결하지 못했어요/);
});

test('화면 — HA 제어는 X-Homehub-Key를 붙여 /api/ha/control로 보내고, 실패는 오류 칸에 남긴다', async () => {
  const sent = [];
  const { HH, byId } = haSandbox({
    globals: {
      localStorage: { getItem: () => 'test-homehub-key', setItem() {}, removeItem() {} },
    },
    fetch: async (url, init = {}) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      sent.push({ url: String(url), method: String(init.method || 'GET'), headers: init.headers || {}, body });
      if (String(url).includes('/api/ha/control')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, entity_id: 'light.desk_lamp', message: '책상 스탠드를 켰어요.' }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, configured: true, reachable: true, devices: [], count: 0, syncedAt: '2026-12-25T01:54:00.000Z' }) };
    },
  });
  HH.state.backend = 'live';
  HH.state.ha = {
    ...HH.state.ha, known: true, configured: true, reachable: true, count: 1,
    devices: [{ entity_id: 'light.desk_lamp', domain: 'light', name: '책상 스탠드', state: 'off', attributes: {}, controllable: true }],
  };

  const ok = await HH.haControl('light.desk_lamp', 'turn_on', {}, '책상 스탠드 켜기');
  assert.equal(ok, true);
  const control = sent.find((item) => item.url.endsWith('/api/ha/control'));
  assert.ok(control, 'POST /api/ha/control을 보내야 합니다.');
  assert.equal(control.method, 'POST');
  assert.equal(control.headers['X-Homehub-Key'], 'test-homehub-key');
  assert.deepEqual(control.body, { entity_id: 'light.desk_lamp', action: 'turn_on' });
  assert.ok(sent.some((item) => item.method === 'GET' && item.url.includes('/api/ha/devices?refresh=1')));
  assert.equal(byId.get('ha-error').hidden, true);

  // 실패 — 502 응답의 안내 문구가 #ha-error에 보인다.
  const failSent = [];
  const failed = haSandbox({
    globals: { localStorage: { getItem: () => 'test-homehub-key', setItem() {}, removeItem() {} } },
    fetch: async (url, init = {}) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      failSent.push({ url: String(url), method: String(init.method || 'GET'), body });
      if (String(url).includes('/api/ha/control')) {
        return { ok: false, status: 502, json: async () => ({ ok: false, code: 'ha_error', message: 'Home Assistant가 오류를 돌려줬어요. (HTTP 500)' }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, configured: true, reachable: true, devices: [], count: 0 }) };
    },
  });
  const HH2 = failed.HH;
  HH2.state.backend = 'live';
  HH2.state.ha = {
    ...HH2.state.ha, known: true, configured: true, reachable: true, count: 1,
    devices: [{ entity_id: 'light.desk_lamp', domain: 'light', name: '책상 스탠드', state: 'off', attributes: {}, controllable: true }],
  };
  const notOk = await HH2.haControl('light.desk_lamp', 'turn_on', {}, '책상 스탠드 켜기');
  assert.equal(notOk, false);
  assert.equal(HH2.state.ha.error, 'Home Assistant가 오류를 돌려줬어요. (HTTP 500)');
  assert.equal(failed.byId.get('ha-error').hidden, false);
  assert.match(failed.byId.get('ha-error').textContent, /HTTP 500/);
  // 실패 뒤에도 기존 카드는 그대로 남는다.
  assert.match(failed.byId.get('ha-list').innerHTML, /책상 스탠드/);
});

test('화면 — 연결 확인 버튼은 /api/ha/health를 부르고, 연결되면 기기 목록을 새로 읽는다', async () => {
  const sent = [];
  const { HH, byId } = haSandbox({
    fetch: async (url, init = {}) => {
      sent.push({ url: String(url), method: String(init.method || 'GET') });
      if (String(url).includes('/api/ha/health')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, configured: true, reachable: true, message: 'API running.' }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, configured: true, reachable: true, devices: filterAndNormalizeStates(HA_STATES), count: 9, syncedAt: '2026-12-25T01:54:00.000Z' }) };
    },
  });
  HH.state.backend = 'live';
  HH.state.ha = { ...HH.state.ha, known: true, configured: true, reachable: false, message: '연결 안 됨', devices: [] };

  const ok = await HH.checkHAHealth();
  assert.equal(ok, true);
  assert.ok(sent.some((item) => item.url.endsWith('/api/ha/health')));
  assert.ok(sent.some((item) => item.method === 'GET' && item.url.includes('/api/ha/devices?refresh=1')));
  assert.equal(HH.state.ha.reachable, true);
  assert.equal(byId.get('ha-badge').textContent, 'HA 연결됨');
  assert.match(byId.get('ha-list').innerHTML, /거실 조명/);

  // 설정 전이면 200에 configured:false — 배지는 설정 전, 안내 문구.
  const off = haSandbox({
    fetch: async (url) => {
      if (String(url).includes('/api/ha/health')) {
        return { ok: true, status: 200, json: async () => ({ ok: false, configured: false, reachable: false, message: 'Home Assistant가 아직 설정되지 않았어요. (HA_BASE_URL · HA_TOKEN)' }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: false, configured: false, reachable: false, devices: [], count: 0, message: '설정 전' }) };
    },
  });
  off.HH.state.backend = 'live';
  const offOk = await off.HH.checkHAHealth();
  assert.equal(offOk, false);
  assert.equal(off.byId.get('ha-badge').textContent, '설정 전');
  assert.match(off.byId.get('ha-list').innerHTML, /HA_BASE_URL/);
});
