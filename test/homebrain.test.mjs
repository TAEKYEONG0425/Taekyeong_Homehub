/**
 * 홈브레인(다산지앤지) 클라우드 연동 테스트 — 인터넷 없이 가짜 서버로 돈다.
 *
 * 가짜 서버가 돌려주는 응답 모양은 APK v2.0.8에서 확인한 모델 그대로다
 * (RemoteLight·RemoteSocket·RemoteHC·RemoteAvailable).
 * 실제 집 기기를 켜고 끄는 쓰기는 여기서도 하지 않는다 — fetch를 전부 가로챈다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../lib/config.mjs';
import { HEATING_MODE, createHomebrain } from '../lib/homebrain.mjs';
import { parseVoice } from '../lib/voice-parser.mjs';
import { startTestServer } from './helpers.mjs';

const ENV = {
  HOMEBRAIN_ACCOUNT: 'test-account',
  HOMEBRAIN_PASSWORD: 'homebrain-test',
  HOMEBRAIN_APT_NUM: 'test-apt-code',
};
// 프롬프트에 평문을 넣지 않으려고 미리 만들어 둔 SHA-256('homebrain-test').
const PASSWORD_SHA256 = 'c0482dcb3af793eba5d6a1d966213c0786d92e4d27aa4e129bca18f95f530577';

const LIGHTS = [
  {
    room_num: 1,
    room_serial_num: 11,
    name: '거실',
    light_auto_use: 0,
    lights: [
      { light_num: 1, light_serial_num: 101, onoff: 0 },
      { light_num: 2, light_serial_num: 102, onoff: 1 },
    ],
  },
  { room_num: 2, room_serial_num: 12, name: '방1', light_auto_use: 0, lights: [{ light_num: 1, light_serial_num: 201, onoff: 0 }] },
];

const SOCKETS = [
  {
    room_num: 1,
    room_serial_num: 11,
    name: '거실',
    wall_sockets: [
      { wall_socket_num: 1, wall_socket_serial_num: 301, onoff: 0, auto_use: 0, current_power: 0 },
      { wall_socket_num: 2, wall_socket_serial_num: 302, onoff: 1, auto_use: 0, current_power: 12.5 },
    ],
  },
  { room_num: 3, room_serial_num: 13, name: '방2', wall_sockets: [{ wall_socket_num: 1, wall_socket_serial_num: 401, onoff: 0 }] },
];

const HEATING = [
  {
    type: 'heating',
    room_num: 1,
    unit_num: 1,
    name: '거실',
    onoff: 0,
    mode: 0,
    setting_temperature: 22,
    temperature: 21,
    wind_speed: 0,
    wind_direction: 0,
    valve: 0,
    ai_use: 0,
    error_code: '',
  },
  {
    type: 'heating',
    room_num: 2,
    unit_num: 1,
    name: '방1',
    onoff: 1,
    mode: 1,
    setting_temperature: 23,
    temperature: 23,
    wind_speed: 0,
    wind_direction: 0,
    valve: 0,
    ai_use: 0,
    error_code: '',
  },
];

/** 홈브레인 클라우드 흉내 — 경로별로 실제 앱과 같은 모양을 돌려주고, 보낸 요청을 기록한다. */
function fakeHomebrain({ token = 'Bearer token-1', refreshToken = 'Bearer token-2', available = { light: 1, wall_socket: 1, heating: 1, cooling: 0 } } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const path = parsed.pathname;
    const method = String(init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    const body = init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : null;
    calls.push({ path, method, headers, body });
    const json = (data, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => data,
    });
    if (path === '/account/login2' && method === 'POST') {
      return json({ access_token: token, refresh_token: 'refresh-1', apt_name: '테스트단지', profile_num: 0, dong: '101', ho: '1205' });
    }
    if (path === '/account/refresh' && method === 'POST') return json({ access_token: refreshToken });
    if (path === '/remote') return json(available);
    if (path === '/remote/light') return json(LIGHTS);
    if (path === '/remote/wall_socket') return json(SOCKETS);
    if (path === '/remote/heating') return json(HEATING);
    if (method === 'PUT') return json({});
    return json({ message: 'not found' }, 404);
  };
  return { calls, fetchImpl };
}

function client(extraEnv = {}, fakeImpl = null) {
  const fake = fakeImpl || fakeHomebrain();
  const config = loadConfig({ ...ENV, ...extraEnv });
  const homebrain = createHomebrain({ config, fetchImpl: fake.fetchImpl, now: () => Date.parse('2026-12-14T10:00:00+09:00') });
  return { homebrain, calls: fake.calls, fetchImpl: fake.fetchImpl };
}

/* ---------------------------------------------------------------- 로그인·토큰 */

test('홈브레인 — 로그인은 앱과 같은 필드·SHA-256 hex·Android_109로 보낸다', async () => {
  const { homebrain, calls } = client();
  const snap = await homebrain.snapshot();
  assert.equal(snap.ok, true);

  const login = calls.find((call) => call.path === '/account/login2');
  assert.ok(login, '로그인 요청이 있어야 합니다.');
  assert.equal(login.method, 'POST');
  assert.equal(login.body.account, 'test-account');
  assert.equal(login.body.password, PASSWORD_SHA256, '평문이 아니라 SHA-256 hex로 보내야 합니다.');
  assert.equal(login.body.apt_num, 'test-apt-code');
  assert.equal(login.body.self_account, '1');
  assert.equal(login.body.profile_num, '0');
  // 동·호수를 설정하지 않았으면 빈 값으로 보내지 않는다.
  assert.equal('dong' in login.body, false);
  assert.equal('ho' in login.body, false);
  assert.equal(login.headers['user-agent'], 'Android_109');
  assert.match(login.headers['content-type'], /application\/x-www-form-urlencoded/);
});

test('홈브레인 — 미리 만든 SHA-256을 주면 그것을 그대로 쓰고, 동·호수는 설정했을 때만 보낸다', async () => {
  const { homebrain, calls } = client({
    HOMEBRAIN_PASSWORD: '',
    HOMEBRAIN_PASSWORD_SHA256: PASSWORD_SHA256,
    HOMEBRAIN_DONG: '101',
    HOMEBRAIN_HO: '1205',
  });
  await homebrain.snapshot();
  const login = calls.find((call) => call.path === '/account/login2');
  assert.equal(login.body.password, PASSWORD_SHA256);
  assert.equal(login.body.dong, '101');
  assert.equal(login.body.ho, '1205');
});

test('홈브레인 — 로그인 토큰은 받은 그대로 Authorization에 넣는다(Bearer 중복 금지)', async () => {
  const { homebrain, calls } = client();
  await homebrain.snapshot();
  const remote = calls.find((call) => call.path === '/remote');
  assert.equal(remote.headers.authorization, 'Bearer token-1');

  const bare = client({}, fakeHomebrain({ token: 'plain-token' }));
  await bare.homebrain.snapshot();
  const bareRemote = bare.calls.find((call) => call.path === '/remote');
  assert.equal(bareRemote.headers.authorization, 'Bearer plain-token');
});

test('홈브레인 — 401이면 새 토큰을 받아 한 번 다시 보낸다', async () => {
  const calls = [];
  let remoteCount = 0;
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(String(url)).pathname;
    const method = String(init.method || 'GET').toUpperCase();
    calls.push({ path, method, headers: init.headers || {} });
    const json = (data, status = 200) => ({ ok: status < 300, status, json: async () => data });
    if (path === '/account/login2') return json({ access_token: 'Bearer old' });
    if (path === '/account/refresh') return json({ access_token: 'Bearer new' });
    if (path === '/remote') {
      remoteCount += 1;
      if (remoteCount === 1) return json({ message: 'expired' }, 401);
      return json({ light: 1, wall_socket: 1, heating: 1, cooling: 0 });
    }
    if (path === '/remote/light') return json(LIGHTS);
    if (path === '/remote/wall_socket') return json(SOCKETS);
    if (path === '/remote/heating') return json(HEATING);
    return json({});
  };
  const config = loadConfig(ENV);
  const homebrain = createHomebrain({ config, fetchImpl });
  const snap = await homebrain.snapshot();
  assert.equal(snap.ok, true);
  assert.ok(calls.some((call) => call.path === '/account/refresh'), 'refresh를 불러야 합니다.');
  const retried = calls.filter((call) => call.path === '/remote');
  assert.equal(retried[1].headers.authorization, 'Bearer new');
});

/* ---------------------------------------------------------------- 상태 조회 */

test('홈브레인 — 상태는 방·조명·콘센트·난방으로 정리하고 계정 정보는 담지 않는다', async () => {
  const { homebrain } = client();
  const snap = await homebrain.snapshot();
  assert.equal(snap.ok, true);
  assert.equal(snap.configured, true);
  assert.equal(snap.aptName, '테스트단지');
  assert.deepEqual(snap.capabilities, { light: 1, wall_socket: 1, heating: 1, cooling: 0 });

  assert.equal(snap.lights.length, 2);
  assert.equal(snap.lights[0].key, 'living');
  assert.equal(snap.lights[0].on, true, '한 칸이라도 켜져 있으면 켜짐');
  assert.deepEqual(snap.lights[0].units.map((u) => u.on), [false, true]);
  assert.equal(snap.lights[1].key, 'bedroom1');

  assert.equal(snap.sockets[0].count, 2);
  assert.equal(snap.sockets[0].units[1].power, 12.5);

  assert.equal(snap.heating.length, 2);
  assert.equal(snap.heating[0].on, false);
  assert.equal(snap.heating[0].modeLabel, '난방 OFF');
  assert.equal(snap.heating[1].mode, HEATING_MODE.heating);
  assert.equal(snap.heating[1].modeLabel, '난방중');
  assert.equal(snap.heating[1].target, 23);

  const serialized = JSON.stringify(snap);
  assert.equal(serialized.includes('test-account'), false);
  assert.equal(serialized.includes(PASSWORD_SHA256), false);
  assert.equal(serialized.includes('token-1'), false);
});

test('홈브레인 — 상태 조회는 캐시를 쓰고 refresh=1이면 다시 읽는다', async () => {
  const { homebrain, calls } = client();
  await homebrain.snapshot();
  const first = calls.filter((call) => call.path === '/remote/light').length;
  await homebrain.snapshot();
  assert.equal(calls.filter((call) => call.path === '/remote/light').length, first, '캐시 안에서 다시 부르지 않는다.');
  await homebrain.snapshot({ refresh: true });
  assert.equal(calls.filter((call) => call.path === '/remote/light').length, first + 1);
});

/* ---------------------------------------------------------------- 제어 */

test('홈브레인 — 조명은 방 전체(remote/light/{room})로 켜고, 유닛을 주면 그 유닛만 끈다', async () => {
  const { homebrain, calls } = client();
  const on = await homebrain.control({ kind: 'light', room: 'living', action: 'turn_on' });
  assert.equal(on.ok, true);
  assert.equal(on.message, '거실 조명을 켰어요.');
  const put = calls.filter((call) => call.method === 'PUT').pop();
  assert.equal(put.path, '/remote/light/1');
  assert.deepEqual(put.body, { onoff: '1' });

  const off = await homebrain.control({ kind: 'light', room: 'bedroom1', action: 'turn_off', unit: 1 });
  assert.equal(off.ok, true);
  const unitPut = calls.filter((call) => call.method === 'PUT').pop();
  assert.equal(unitPut.path, '/remote/light/2/1');
  assert.deepEqual(unitPut.body, { onoff: '0' });
});

test('홈브레인 — 콘센트는 유닛이 여러 개면 번호를 요구하고, 하나면 알아서 고른다', async () => {
  const { homebrain, calls } = client();
  const needUnit = await homebrain.control({ kind: 'socket', room: 'living', action: 'turn_on' });
  assert.equal(needUnit.ok, false);
  assert.equal(needUnit.code, 'unit_required');
  assert.deepEqual(needUnit.choices, [1, 2]);

  const single = await homebrain.control({ kind: 'socket', room: 'bedroom2', action: 'turn_on' });
  assert.equal(single.ok, true);
  assert.equal(calls.filter((call) => call.method === 'PUT').pop().path, '/remote/wall_socket/3/1');

  const pick = await homebrain.control({ kind: 'socket', room: 'living', unit: 2, action: 'turn_off' });
  assert.equal(pick.ok, true);
  const put = calls.filter((call) => call.method === 'PUT').pop();
  assert.equal(put.path, '/remote/wall_socket/1/2');
  assert.deepEqual(put.body, { onoff: '0' });
});

test('홈브레인 — 난방은 mode(0~6)와 temperature만 보낸다', async () => {
  const { homebrain, calls } = client();

  const off = await homebrain.control({ kind: 'heating', room: 'bedroom1', action: 'turn_off' });
  assert.equal(off.ok, true);
  let put = calls.filter((call) => call.method === 'PUT').pop();
  assert.equal(put.path, '/remote/heating/2/1');
  assert.deepEqual(put.body, { mode: '0' });
  assert.equal(off.message, '방1 난방을 껐어요.');

  const on = await homebrain.control({ kind: 'heating', room: 'living', action: 'turn_on' });
  assert.equal(on.ok, true);
  put = calls.filter((call) => call.method === 'PUT').pop();
  assert.deepEqual(put.body, { mode: '1' });

  const temp = await homebrain.control({ kind: 'heating', room: 'living', action: 'set_temperature', params: { temperature: 24 } });
  assert.equal(temp.ok, true);
  put = calls.filter((call) => call.method === 'PUT').pop();
  assert.deepEqual(put.body, { temperature: '24' });
  assert.equal(temp.message, '거실 난방을 24도로 맞췄어요.');

  const away = await homebrain.control({ kind: 'heating', room: 'living', action: 'set_mode', params: { mode: 'away' } });
  assert.equal(away.ok, true);
  put = calls.filter((call) => call.method === 'PUT').pop();
  assert.deepEqual(put.body, { mode: '2' });
  assert.match(away.message, /외출 모드/);

  const bad = await homebrain.control({ kind: 'heating', room: 'living', action: 'set_mode', params: { mode: '없는모드' } });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'bad_mode');
});

test('홈브레인 — 없는 방·종류는 서버에 쓰지 않고 이유를 알려 준다', async () => {
  const { homebrain, calls } = client();
  const before = calls.filter((call) => call.method === 'PUT').length;
  const room = await homebrain.control({ kind: 'socket', room: 'bedroom3', action: 'turn_on' });
  assert.equal(room.ok, false);
  assert.equal(room.code, 'room_not_found');
  const kind = await homebrain.control({ kind: 'tv', room: 'living', action: 'turn_on' });
  assert.equal(kind.ok, false);
  assert.equal(kind.code, 'unknown_type');
  assert.equal(calls.filter((call) => call.method === 'PUT').length, before);
});

test('홈브레인 — 계정 설정이 없으면 요청을 보내지 않는다', async () => {
  let called = 0;
  const config = loadConfig({});
  const homebrain = createHomebrain({
    config,
    fetchImpl: async () => {
      called += 1;
      throw new Error('should not be called');
    },
  });
  assert.equal(homebrain.configured, false);
  const snap = await homebrain.snapshot();
  assert.equal(snap.configured, false);
  assert.deepEqual(snap.lights, []);
  const control = await homebrain.control({ kind: 'light', room: 'living', action: 'turn_on' });
  assert.equal(control.ok, false);
  assert.equal(control.code, 'not_configured');
  assert.equal(called, 0);
  assert.equal(homebrain.status().mode, 'off');
});

/* ---------------------------------------------------------------- 서버 API */

test('API — GET /api/homebrain은 설정 여부와 방·기기 목록을 준다', async (t) => {
  const fake = fakeHomebrain();
  const s = await startTestServer({ env: ENV, fetchImpl: fake.fetchImpl });
  t.after(() => s.close());

  const res = await s.get('/api/homebrain');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.configured, true);
  assert.equal(res.body.rooms.length, 3);
  assert.equal(res.body.lights[0].name, '거실');
  assert.equal(res.body.deviceCount, 6);
  const text = JSON.stringify(res.body);
  assert.equal(text.includes('test-account'), false);
  assert.equal(text.includes(PASSWORD_SHA256), false);

  const status = await s.get('/api/status');
  assert.equal(status.body.homebrain.configured, true);
  assert.equal(status.body.integrations.homebrain.mode, 'live');
});

test('API — POST /api/command route homebrain이 실제 PUT까지 보낸다', async (t) => {
  const fake = fakeHomebrain();
  const s = await startTestServer({ env: ENV, fetchImpl: fake.fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/command', { route: 'homebrain', target: 'homebrain.light.living', action: 'turn_on' });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.message, '거실 조명을 켰어요.');
  const put = fake.calls.filter((call) => call.method === 'PUT').pop();
  assert.equal(put.path, '/remote/light/1');
  assert.deepEqual(put.body, { onoff: '1' });
});

test('API — POST /api/homebrain/control은 온도·유닛을 그대로 받는다', async (t) => {
  const fake = fakeHomebrain();
  const s = await startTestServer({ env: ENV, fetchImpl: fake.fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/homebrain/control', { type: 'heating', room: 'bedroom1', unit: 1, action: 'set_temperature', temperature: 25 });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.temperature, 25);
  const put = fake.calls.filter((call) => call.method === 'PUT').pop();
  assert.equal(put.path, '/remote/heating/2/1');
  assert.deepEqual(put.body, { temperature: '25' });
});

test('API — 홈브레인 계정이 없으면 400과 안내 문구, 기기 제어는 하지 않는다', async (t) => {
  let calls = 0;
  const s = await startTestServer({
    fetchImpl: async () => {
      calls += 1;
      throw new Error('should not be called');
    },
  });
  t.after(() => s.close());

  const res = await s.post('/api/command', { route: 'homebrain', target: 'homebrain.light.living', action: 'turn_on' });
  assert.equal(res.status, 400);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.code, 'not_configured');
  assert.match(res.body.message, /HOMEBRAIN_ACCOUNT/);
  assert.equal(calls, 0);

  const snap = await s.get('/api/homebrain');
  assert.equal(snap.body.configured, false);
  assert.match(snap.body.message, /설정되지 않았어요/);
});

/* ---------------------------------------------------------------- 음성 명령 */

test('음성 — 콘센트는 홈브레인 라우트로 방까지 지정해 읽는다', () => {
  const living = parseVoice('거실 콘센트 꺼');
  assert.equal(living.commands[0].route, 'homebrain');
  assert.equal(living.commands[0].target, 'homebrain.socket.living');
  assert.equal(living.commands[0].action, 'turn_off');

  const bedroom = parseVoice('침실2 콘센트 켜줘');
  assert.equal(bedroom.commands[0].target, 'homebrain.socket.bedroom2');
  assert.equal(bedroom.commands[0].action, 'turn_on');
});

test('음성 — 안방은 방2로 읽고, 거실로 잘못 잡지 않는다', () => {
  const parsed = parseVoice('안방 콘센트 꺼');
  assert.equal(parsed.commands[0].route, 'homebrain');
  assert.equal(parsed.commands[0].target, 'homebrain.socket.bedroom2');

  // 홈브레인에 없는 방(주방)은 거실로 바꿔 잡지 않고 파서가 넘긴다.
  const kitchen = parseVoice('주방 콘센트 꺼');
  assert.notEqual(kitchen.ok && kitchen.commands[0].route, 'homebrain');
});

test('음성 — 난방 온도·모드는 홈브레인이 설정된 집에서만 홈브레인으로 간다', () => {
  const on = parseVoice('거실 난방 22도로 해줘', { nowMs: Date.parse('2026-12-14T10:00:00+09:00'), homebrain: true });
  assert.equal(on.commands[0].route, 'homebrain');
  assert.equal(on.commands[0].target, 'homebrain.heating.living');
  assert.equal(on.commands[0].action, 'set_temperature');
  assert.equal(on.commands[0].params.temperature, 22);

  const away = parseVoice('침실1 난방 외출 모드로 해줘', { homebrain: true });
  assert.equal(away.commands[0].route, 'homebrain');
  assert.equal(away.commands[0].action, 'set_mode');
  assert.equal(away.commands[0].params.mode, 'away');

  const without = parseVoice('거실 난방 22도로 해줘');
  assert.notEqual(without.ok && without.commands[0].route, 'homebrain');
});

test('음성 — 홈브레인이 설정된 집은 조명·난방 켜기·끄기도 서버가 직접 제어한다', () => {
  const heat = parseVoice('거실 난방 켜', { homebrain: true });
  assert.equal(heat.commands[0].route, 'homebrain');
  assert.equal(heat.commands[0].target, 'homebrain.heating.living');
  assert.equal(heat.commands[0].action, 'turn_on');

  const light = parseVoice('거실 불 꺼', { homebrain: true });
  assert.equal(light.commands[0].route, 'homebrain');
  assert.equal(light.commands[0].target, 'homebrain.light.living');
  assert.equal(light.commands[0].action, 'turn_off');

  // 설정이 없으면 예전처럼 ThinQ 앱(링콩) 길로 내려간다.
  const fallbackHeat = parseVoice('거실 난방 켜');
  assert.equal(fallbackHeat.commands[0].route, 'thinqapp');
  const fallbackLight = parseVoice('거실 불 꺼');
  assert.equal(fallbackLight.commands[0].route, 'thinqapp');
});

test('음성 — "홈브레인"을 직접 말하면 조명도 홈브레인으로 제어한다', () => {
  const parsed = parseVoice('홈브레인 거실 조명 켜');
  assert.equal(parsed.commands[0].route, 'homebrain');
  assert.equal(parsed.commands[0].target, 'homebrain.light.living');
  assert.equal(parsed.commands[0].action, 'turn_on');
});

/* ---------------------------------------------------------------- 화면 */

test('화면 — 홈브레인 카드가 방·조명·콘센트·난방을 그리고 누를 곳에 핸들러가 있다', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { createHarness } = await import('./helpers.mjs');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const appjs = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

  for (const id of ['homebrain', 'homebrain-list', 'homebrain-badge', 'homebrain-status', 'homebrain-refresh']) {
    assert.ok(html.includes(`id="${id}"`), `index.html에 #${id}가 없습니다.`);
  }
  for (const act of ['hb:refresh', 'hb:power', 'hb:temp', 'hb:mode']) {
    assert.ok(appjs.includes(`case '${act}':`), `handleAction에 '${act}' 분기가 없습니다.`);
  }

  const { sandbox, byId } = createHarness(html);
  const HH = sandbox.HomeHub;
  HH.state.homebrain = {
    ...HH.state.homebrain,
    configured: true,
    known: true,
    connected: true,
    aptName: '테스트단지',
    rooms: [{ room_num: 1, name: '거실', key: 'living' }],
    lights: [{ room: 1, key: 'living', name: '거실', on: true, count: 2, units: [{ unit: 1, on: false }, { unit: 2, on: true }] }],
    sockets: [{ room: 1, key: 'living', name: '거실', on: false, count: 2, units: [{ unit: 1, on: false }, { unit: 2, on: false }] }],
    heating: [{ room: 1, key: 'living', name: '거실', unit: 1, on: true, mode: 1, modeName: 'heating', modeLabel: '난방중', target: 23, current: 22 }],
  };
  HH.renderHomebrain();

  const markup = byId.get('homebrain-list').innerHTML;
  assert.match(markup, /거실 조명/);
  assert.match(markup, /거실 난방/);
  assert.match(markup, /data-act="hb:power"/);
  assert.match(markup, /data-act="hb:temp"/);
  assert.match(markup, /data-act="hb:mode"/);
  assert.match(markup, /23℃/, '난방 설정 온도가 카드에 보여야 합니다.');
  assert.match(markup, /hb-card/);
  assert.equal(byId.get('homebrain-badge').textContent.includes('연결됨'), true);
});

test('홈브레인 — 한 방에 난방기가 여러 대면 유닛을 골라 보내고, 없으면 묻는다', async () => {
  const twoHeaters = [
    ...HEATING,
    { type: 'heating', room_num: 2, unit_num: 2, name: '방1', onoff: 0, mode: 0, setting_temperature: 20, temperature: 20, error_code: '' },
  ];
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(String(url)).pathname;
    const method = String(init.method || 'GET').toUpperCase();
    const body = init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : null;
    const json = (data, status = 200) => ({ ok: status < 300, status, json: async () => data, calls: null });
    if (path === '/account/login2') return json({ access_token: 'Bearer t' });
    if (path === '/remote') return json({ light: 1, wall_socket: 1, heating: 1, cooling: 0 });
    if (path === '/remote/light') return json(LIGHTS);
    if (path === '/remote/wall_socket') return json(SOCKETS);
    if (path === '/remote/heating') return json(twoHeaters);
    if (method === 'PUT') return { ok: true, status: 200, body, json: async () => ({}) };
    return json({});
  };
  const config = loadConfig(ENV);
  const homebrain = createHomebrain({ config, fetchImpl });

  const asked = await homebrain.control({ kind: 'heating', room: 'bedroom1', action: 'turn_on' });
  assert.equal(asked.ok, false);
  assert.equal(asked.code, 'unit_required');
  assert.deepEqual(asked.choices, [1, 2]);

  const picked = await homebrain.control({ kind: 'heating', room: 'bedroom1', unit: 2, action: 'set_temperature', params: { temperature: 21 } });
  assert.equal(picked.ok, true);
  assert.equal(picked.unit, 2);
});
