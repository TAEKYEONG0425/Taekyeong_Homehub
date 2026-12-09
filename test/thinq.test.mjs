/**
 * LG ThinQ Connect(공식 API) 어댑터 테스트.
 * - 요청 헤더(Authorization·x-country·x-client-id·x-api-key·x-message-id·x-service-phase)
 * - 기기 목록·상태 정규화(세탁기처럼 배열로 오는 상태 포함)
 * - 전원 지원 범위와 제어 본문, 잘못된 본문 거부
 * - 401/416(code 1222)/타임아웃/429 처리, 일부 기기 실패에도 나머지 표시
 * - /api/thinq 계열 라우트·/api/status 연동 표시·토큰 미노출
 * - /api/command의 thinq 라우트가 실기기로 나가는지, 프론트 연결부
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestServer } from './helpers.mjs';
import { loadConfig } from '../lib/config.mjs';
import {
  createThinq,
  newMessageId,
  normalizeDeviceList,
  powerCapability,
  summarizeState,
  describeState,
  unwrapResponse,
} from '../lib/thinq.mjs';
import { thinqCards } from '../lib/devices.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

const TOKEN = 'thinqpat_test_do_not_leak_0001';

const AC_ID = 'ac-living-0001';
const WASHER_ID = 'washer-0002';
const DISH_ID = 'dish-0003';
const FRIDGE_ID = 'fridge-0004';

const DEVICES = [
  { deviceId: AC_ID, deviceInfo: { deviceType: 'DEVICE_AIR_CONDITIONER', modelName: 'CST_570004_WW', alias: '거실에어컨', reportable: true } },
  { deviceId: WASHER_ID, deviceInfo: { deviceType: 'DEVICE_WASHER', modelName: 'F8L2CNV2T8', alias: '세탁기', reportable: true } },
  { deviceId: DISH_ID, deviceInfo: { deviceType: 'DEVICE_DISH_WASHER', modelName: 'D141110', alias: '식기세척기', reportable: true } },
  { deviceId: FRIDGE_ID, deviceInfo: { deviceType: 'DEVICE_REFRIGERATOR', modelName: '2BUS2SO43PFWC', alias: '냉장고', reportable: true } },
];

const STATES = {
  [AC_ID]: {
    runState: { currentState: 'NORMAL' },
    airConJobMode: { currentJobMode: 'COOL' },
    airQualitySensor: { PM10: 9, humidity: 52 },
    temperature: { currentTemperature: 24, targetTemperature: 22, unit: 'C' },
    airFlow: { windStrength: 'HIGH' },
    operation: { airConOperationMode: 'POWER_OFF' },
  },
  // 세탁기 state는 배열로 온다.
  [WASHER_ID]: [{
    runState: { currentState: 'RUNNING' },
    remoteControlEnable: { remoteControlEnabled: true },
    timer: { remainHour: 1, remainMinute: 5, totalHour: 1, totalMinute: 30 },
  }],
  [DISH_ID]: {
    doorStatus: { doorState: 'CLOSE' },
    runState: { currentState: 'POWER_OFF' },
    timer: { remainHour: 0, remainMinute: 0 },
  },
  [FRIDGE_ID]: {
    temperature: [
      { targetTemperature: 3, unit: 'C', locationName: 'FRIDGE' },
      { targetTemperature: -18, unit: 'C', locationName: 'FREEZER' },
    ],
  },
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** LG ThinQ API를 흉내 내는 fetch. calls에 요청을 남긴다. */
function makeThinqFetch({ devices = DEVICES, states = STATES, fail = {}, onControl = null } = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const headers = {};
    for (const [k, v] of Object.entries(init.headers || {})) headers[String(k).toLowerCase()] = v;
    const entry = {
      url: parsed.pathname,
      origin: parsed.origin,
      method: String(init.method || 'GET').toUpperCase(),
      headers,
      body: init.body ? JSON.parse(String(init.body)) : null,
    };
    calls.push(entry);
    if (fail[parsed.pathname]) return fail[parsed.pathname](entry);

    if (parsed.pathname === '/devices') return jsonResponse({ messageId: 'm', timestamp: 't', response: devices });
    const match = /^\/devices\/([^/]+)\/(state|profile|control)$/.exec(parsed.pathname);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (match[2] === 'state') {
        const state = states[id];
        if (!state) return jsonResponse({ messageId: 'm', error: { code: '1222', message: 'Not connected device' } }, 416);
        return jsonResponse({ messageId: 'm', timestamp: 't', response: state });
      }
      if (match[2] === 'profile') return jsonResponse({ response: { property: {} } });
      if (onControl) return onControl(id, entry.body);
      return jsonResponse({ messageId: 'm', timestamp: 't', response: {} });
    }
    return jsonResponse({ error: { code: '404', message: 'not found' } }, 404);
  };
  impl.calls = calls;
  return impl;
}

function adapter(fetchImpl, env = {}) {
  const config = loadConfig({
    HOMEHUB_DATA_DIR: fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'homehub-thinq-')),
    WEATHER_LIVE: '0',
    THINQ_TOKEN: TOKEN,
    ...env,
  });
  return createThinq({ config, fetchImpl });
}

/* ------------------------------------------------------------------ 단위 */

test('thinq — x-message-id는 매번 새 base64url 22자', () => {
  const a = newMessageId();
  const b = newMessageId();
  assert.equal(a.length, 22);
  assert.match(a, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(a, b);
});

test('thinq — 기기 목록 정규화(종류·별칭·모델)', () => {
  const list = normalizeDeviceList({ response: DEVICES });
  assert.equal(list.length, 4);
  assert.deepEqual(list[0], {
    deviceId: AC_ID,
    deviceType: 'DEVICE_AIR_CONDITIONER',
    alias: '거실에어컨',
    modelName: 'CST_570004_WW',
    reportable: true,
    kind: 'aircon',
    typeLabel: '에어컨',
  });
  assert.equal(list[1].kind, 'washer');
  assert.equal(normalizeDeviceList({ response: [] }).length, 0);
  assert.equal(normalizeDeviceList(null).length, 0);
});

test('thinq — state가 배열이면 첫 항목을 쓴다(세탁기)', () => {
  const one = unwrapResponse({ response: STATES[WASHER_ID] });
  assert.equal(one.runState.currentState, 'RUNNING');
  assert.equal(unwrapResponse({ response: [{ a: 1 }, { a: 2 }] }).a, 1);
  assert.equal(unwrapResponse({ response: null }), null);
});

test('thinq — 상태 요약: 에어컨·세탁기·식기세척기·냉장고', () => {
  const ac = summarizeState('DEVICE_AIR_CONDITIONER', STATES[AC_ID]);
  assert.equal(ac.powered, false);
  assert.equal(ac.mode, 'COOL');
  assert.equal(ac.targetTemp, 22);
  assert.equal(ac.currentTemp, 24);
  assert.equal(ac.pm10, 9);
  assert.equal(ac.humidity, 52);
  assert.equal(describeState('DEVICE_AIR_CONDITIONER', ac), '꺼짐');

  const washer = summarizeState('DEVICE_WASHER', STATES[WASHER_ID]);
  assert.equal(washer.running, true);
  assert.equal(washer.remainMinutes, 65);
  assert.match(describeState('DEVICE_WASHER', washer), /작동 중 · 1시간 5분 남음/);

  const dish = summarizeState('DEVICE_DISH_WASHER', STATES[DISH_ID]);
  assert.equal(dish.powered, false);
  assert.equal(dish.door, 'CLOSE');
  assert.equal(describeState('DEVICE_DISH_WASHER', dish), '꺼짐');

  const fridge = summarizeState('DEVICE_REFRIGERATOR', STATES[FRIDGE_ID]);
  assert.equal(fridge.fridgeTemp, 3);
  assert.equal(fridge.freezerTemp, -18);
  assert.equal(describeState('DEVICE_REFRIGERATOR', fridge), '냉장 3°C · 냉동 -18°C');
});

test('thinq — 전원 지원 범위는 실계정 프로필 기준', () => {
  assert.deepEqual(powerCapability('DEVICE_AIR_CONDITIONER'), { supported: true, canOn: true, canOff: true, group: 'operation', key: 'airConOperationMode' });
  assert.equal(powerCapability('DEVICE_WASHER').canOn, false);
  assert.equal(powerCapability('DEVICE_WASHER').canOff, true);
  assert.equal(powerCapability('DEVICE_DRYER').canOn, false);
  assert.equal(powerCapability('DEVICE_DISH_WASHER').supported, false);
  assert.equal(powerCapability('DEVICE_REFRIGERATOR').canOff, false);
});

test('thinq — 요청 헤더가 공식 규격과 같다', async () => {
  const fetchImpl = makeThinqFetch();
  const thinq = adapter(fetchImpl);
  const list = await thinq.listDevices();
  assert.equal(list.ok, true);
  const call = fetchImpl.calls[0];
  assert.equal(call.origin, 'https://api-kic.lgthinq.com');
  assert.equal(call.url, '/devices');
  assert.equal(call.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(call.headers['x-country'], 'KR');
  assert.equal(call.headers['x-client-id'], 'taekyeong-homehub');
  assert.equal(call.headers['x-api-key'], 'v6GFvkweNo7DK7yD3ylIZ9w52aKBU0eJ7wLXkSR3');
  assert.equal(call.headers['x-service-phase'], 'OP');
  assert.match(call.headers['x-message-id'], /^[A-Za-z0-9_-]{22}$/);

  await thinq.getState(AC_ID);
  assert.notEqual(fetchImpl.calls[0].headers['x-message-id'], fetchImpl.calls[1].headers['x-message-id'], '요청마다 새 메시지 id');
});

test('thinq — 전체 스냅샷: 기기·상태·연결 대수, 토큰 미노출', async () => {
  const fetchImpl = makeThinqFetch();
  const thinq = adapter(fetchImpl);
  const snap = await thinq.snapshot({ refresh: true });
  assert.equal(snap.ok, true);
  assert.equal(snap.configured, true);
  assert.equal(snap.count, 4);
  assert.equal(snap.onlineCount, 4);
  assert.equal(snap.connected, true);
  const ac = snap.devices.find((d) => d.deviceId === AC_ID);
  assert.equal(ac.alias, '거실에어컨');
  assert.equal(ac.stateText, '꺼짐');
  assert.equal(ac.power.canOn, true);
  const dish = snap.devices.find((d) => d.deviceId === DISH_ID);
  assert.equal(dish.power.supported, false);
  assert.ok(!JSON.stringify(snap).includes(TOKEN), '응답에 토큰이 있으면 안 된다.');
});

test('thinq — 연결 끊긴 기기(416/1222)는 offline으로, 나머지는 그대로', async () => {
  const fetchImpl = makeThinqFetch({ states: { ...STATES, [DISH_ID]: null } });
  const thinq = adapter(fetchImpl);
  const snap = await thinq.snapshot({ refresh: true });
  const dish = snap.devices.find((d) => d.deviceId === DISH_ID);
  assert.equal(dish.online, false);
  assert.equal(dish.error, 'offline');
  assert.equal(dish.stateText, '연결 끊김');
  assert.equal(snap.onlineCount, 3);
  assert.equal(snap.devices.find((d) => d.deviceId === AC_ID).online, true);
});

test('thinq — 401은 auth, 429는 rate_limited, 타임아웃은 timeout', async () => {
  const authFetch = makeThinqFetch({ fail: { '/devices': () => jsonResponse({ error: { code: '401', message: 'invalid token' } }, 401) } });
  const auth = await adapter(authFetch).snapshot({ refresh: true });
  assert.equal(auth.ok, false);
  assert.equal(auth.error, 'auth');
  assert.match(auth.message, /PAT/);
  assert.ok(!JSON.stringify(auth).includes(TOKEN));

  const limitedFetch = makeThinqFetch({ fail: { '/devices': () => jsonResponse({}, 429) } });
  assert.equal((await adapter(limitedFetch).snapshot({ refresh: true })).error, 'rate_limited');

  const timeoutFetch = async () => {
    const error = new Error('timeout');
    error.name = 'TimeoutError';
    throw error;
  };
  const timed = await adapter(timeoutFetch).snapshot({ refresh: true });
  assert.equal(timed.error, 'timeout');
});

test('thinq — 전원 제어 본문과 지원하지 않는 방향', async () => {
  const fetchImpl = makeThinqFetch();
  const thinq = adapter(fetchImpl);

  const on = await thinq.setPower(AC_ID, true);
  assert.equal(on.ok, true);
  const control = fetchImpl.calls.find((c) => c.url === `/devices/${AC_ID}/control`);
  assert.equal(control.method, 'POST');
  assert.deepEqual(control.body, { operation: { airConOperationMode: 'POWER_ON' } });
  assert.equal(control.headers['x-conditional-control'], 'true');

  const washerOn = await thinq.setPower(WASHER_ID, true);
  assert.equal(washerOn.ok, false);
  assert.equal(washerOn.code, 'unsupported_power');

  const washerOff = await thinq.setPower(WASHER_ID, false);
  assert.equal(washerOff.ok, true);
  assert.deepEqual(
    fetchImpl.calls.filter((c) => c.url === `/devices/${WASHER_ID}/control`).pop().body,
    { operation: { washerOperationMode: 'POWER_OFF' } },
  );

  const dish = await thinq.setPower(DISH_ID, false);
  assert.equal(dish.code, 'unsupported_power');

  const unknown = await thinq.setPower('nope', false);
  assert.equal(unknown.code, 'device_not_found');
});

test('thinq — 제어 본문 검증: 허용 그룹·스칼라 값만', async () => {
  const fetchImpl = makeThinqFetch();
  const thinq = adapter(fetchImpl);
  const bad = await thinq.control(AC_ID, { hack: { evil: 1 } });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'invalid_payload');
  assert.equal(fetchImpl.calls.length, 0, '잘못된 본문은 LG로 보내지 않는다.');

  const ok = await thinq.control(AC_ID, { temperature: { targetTemperature: 23 } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.payload, { temperature: { targetTemperature: 23 } });
});

test('thinq — 별칭·deviceId로 기기 찾기', async () => {
  const thinq = adapter(makeThinqFetch());
  assert.equal((await thinq.resolveDevice('세탁기')).device.deviceId, WASHER_ID);
  assert.equal((await thinq.resolveDevice(`thinq.${AC_ID}`)).device.deviceId, AC_ID);
  assert.equal((await thinq.resolveDevice('거실에어컨')).device.alias, '거실에어컨');
  assert.equal((await thinq.resolveDevice('없는기기')).code, 'device_not_found');
});

test('thinq — 토큰이 없으면 호출하지 않고 not_configured', async () => {
  let called = 0;
  const thinq = adapter(async () => {
    called += 1;
    return jsonResponse({});
  }, { THINQ_TOKEN: '' });
  const snap = await thinq.snapshot();
  assert.equal(snap.configured, false);
  assert.equal(snap.error, 'not_configured');
  assert.equal(called, 0);
});

test('thinq — 스냅샷 캐시는 TTL 안에서 다시 부르지 않는다', async () => {
  const fetchImpl = makeThinqFetch();
  const thinq = adapter(fetchImpl);
  await thinq.snapshot({ refresh: true });
  const before = fetchImpl.calls.length;
  const cached = await thinq.snapshot();
  assert.equal(cached.cached, true);
  assert.equal(fetchImpl.calls.length, before);
});

/* ------------------------------------------------------------------ HTTP */

test('HTTP — /api/thinq 목록·카드, 토큰 미노출', async (t) => {
  const fetchImpl = makeThinqFetch();
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl });
  t.after(() => s.close());

  const res = await s.get('/api/thinq');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.configured, true);
  assert.equal(res.body.count, 4);
  assert.equal(res.body.cards.length, 4);
  const ac = res.body.cards.find((c) => c.alias === '거실에어컨');
  assert.equal(ac.icon, '❄️');
  assert.equal(ac.stateText, '꺼짐');
  assert.deepEqual(ac.power, { supported: true, canOn: true, canOff: true });
  assert.ok(!JSON.stringify(res.body).includes(TOKEN));

  const again = await s.get('/api/thinq');
  assert.equal(again.body.cached, true);

  const single = await s.get(`/api/thinq/devices/${AC_ID}`);
  assert.equal(single.status, 200);
  assert.equal(single.body.summary.targetTemp, 22);
  assert.equal(single.body.power.canOn, true);
});

test('HTTP — 전원 제어 라우트가 LG로 본문을 보낸다', async (t) => {
  const fetchImpl = makeThinqFetch();
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl });
  t.after(() => s.close());

  const off = await s.post(`/api/thinq/devices/${AC_ID}/power`, { on: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.ok, true);
  assert.equal(off.body.powered, false);
  assert.match(off.body.message, /거실에어컨/);
  const control = fetchImpl.calls.filter((c) => c.url === `/devices/${AC_ID}/control`).pop();
  assert.deepEqual(control.body, { operation: { airConOperationMode: 'POWER_OFF' } });

  const bad = await s.post(`/api/thinq/devices/${AC_ID}/power`, { on: 'yes' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.ok, false);

  const unsupported = await s.post(`/api/thinq/devices/${DISH_ID}/power`, { on: false });
  assert.equal(unsupported.status, 400);
  assert.equal(unsupported.body.code, 'unsupported_power');

  const missing = await s.get('/api/thinq/devices/nope-0000');
  assert.equal(missing.status, 404);
});

test('HTTP — /api/status·/api/config가 연동 상태를 알린다', async (t) => {
  const fetchImpl = makeThinqFetch();
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl });
  t.after(() => s.close());

  await s.get('/api/thinq');
  const status = await s.get('/api/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.thinq.configured, true);
  assert.equal(status.body.thinq.mode, 'live');
  assert.equal(status.body.thinq.connected, true);
  assert.equal(status.body.thinq.count, 4);
  assert.equal(status.body.integrations.thinq.mode, 'live');

  const config = await s.get('/api/config');
  assert.equal(config.body.integrations.thinq.configured, true);
});

test('HTTP — 토큰이 없으면 시뮬레이션으로 표시한다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const res = await s.get('/api/thinq');
  assert.equal(res.body.configured, false);
  assert.equal(res.body.error, 'not_configured');
  assert.deepEqual(res.body.cards, []);

  const status = await s.get('/api/status');
  assert.equal(status.body.integrations.thinq.mode, 'simulation');
  assert.equal(status.body.thinq.connected, false);
});

test('HTTP — ThinQ 토큰이 있으면 /api/command가 실기기로 나간다', async (t) => {
  const fetchImpl = makeThinqFetch();
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl });
  t.after(() => s.close());

  const off = await s.post('/api/command', { route: 'thinq', target: 'climate.living_aircon', action: 'turn_off' });
  assert.equal(off.status, 200);
  assert.equal(off.body.ok, true);
  assert.equal(off.body.live, true);
  assert.equal(off.body.deviceId, AC_ID);
  const control = fetchImpl.calls.filter((c) => c.url === `/devices/${AC_ID}/control`).pop();
  assert.deepEqual(control.body, { operation: { airConOperationMode: 'POWER_OFF' } });

  const temp = await s.post('/api/command', { route: 'thinq', target: '거실에어컨', action: 'set_temperature', params: { temperature: 23 } });
  assert.equal(temp.body.ok, true);
  assert.equal(temp.body.targetTemp, 23);

  const washerOn = await s.post('/api/command', { route: 'thinq', target: 'sensor.living_washer', action: 'turn_on' });
  assert.equal(washerOn.status, 400);
  assert.match(washerOn.body.message, /켜기를 보낼 수 없어요/);

  const status = await s.post('/api/command', { route: 'thinq', target: 'sensor.living_washer', action: 'status' });
  assert.equal(status.body.ok, true);
  assert.match(status.body.message, /작동 중/);

  const unknown = await s.post('/api/command', { route: 'thinq', target: '없는기기', action: 'turn_off' });
  assert.equal(unknown.status, 404);
});

/* --------------------------------------------------------------- 프론트 */

test('프론트 — 제어판에 ThinQ 실시간 가전 영역과 연결 배지', () => {
  const html = read('index.html');
  const appjs = read('app.js');
  const css = read('style.css');
  for (const id of ['thinq', 'thinq-badge', 'thinq-list', 'thinq-status', 'thinq-note']) {
    assert.ok(html.includes(`id="${id}"`), `index.html에 #${id}가 없습니다.`);
  }
  assert.ok(html.includes('LG ThinQ 실시간 가전'));
  assert.ok(appjs.includes("'ThinQ: 연결'"));
  assert.ok(appjs.includes('data-act="thinq:power"'));
  assert.ok(appjs.includes('case \'thinq:power\':'));
  assert.ok(appjs.includes('loadThinq'), 'app.js가 /api/thinq를 불러야 합니다.');
  assert.ok(appjs.includes("thinq: '/api/thinq'"));
  assert.ok(css.includes('.thinq-card'));
  assert.ok(css.includes('.thinq-badge[data-state="ok"]'));
});

test('thinqCards — 서버 요약을 카드로 옮긴다', () => {
  const cards = thinqCards({
    devices: [
      { deviceId: AC_ID, alias: '거실에어컨', typeLabel: '에어컨', modelName: 'M', kind: 'aircon', online: true, stateText: '켜짐 22°C', power: { supported: true, canOn: true, canOff: true }, summary: { powered: true } },
      { deviceId: DISH_ID, alias: '식기세척기', typeLabel: '식기세척기', kind: 'dishwasher', online: false, stateText: '연결 끊김', power: { supported: false, canOn: false, canOff: false } },
    ],
  });
  assert.equal(cards.length, 2);
  assert.equal(cards[0].icon, '❄️');
  assert.equal(cards[0].power.canOn, true);
  assert.equal(cards[1].online, false);
  assert.equal(cards[1].power.supported, false);
  assert.deepEqual(thinqCards(null), []);
});
