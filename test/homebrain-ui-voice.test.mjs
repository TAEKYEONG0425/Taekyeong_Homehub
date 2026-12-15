/**
 * 홈브레인 12개 기기(거실·방1~3 × 조명·콘센트·난방) — 화면 보드와 음성 명령 테스트.
 *
 * 실제 집 기기는 건드리지 않는다. 클라우드(fetch)는 전부 가짜로 가로채고,
 * 화면은 test/helpers.mjs의 가짜 DOM(vm)에서 app.js를 실제로 돌려 확인한다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseVoice } from '../lib/voice-parser.mjs';
import { createHarness, startTestServer } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

const ENV = {
  HOMEBRAIN_ACCOUNT: 'test-account',
  HOMEBRAIN_PASSWORD: 'homebrain-test',
  HOMEBRAIN_APT_NUM: 'test-apt-code',
};

/** 이 집의 12개 기기 — 거실 · 방1 · 방2 · 방3 × 조명 · 콘센트 · 난방. */
const ROOMS = [
  { room_num: 1, name: '거실' },
  { room_num: 2, name: '방1' },
  { room_num: 3, name: '방2' },
  { room_num: 4, name: '방3' },
];

function houseState() {
  const lights = ROOMS.map((room, index) => ({
    ...room,
    lights: [{ light_num: 1, onoff: index === 0 ? 1 : 0 }],
  }));
  const sockets = ROOMS.map((room) => ({
    ...room,
    wall_sockets: [{ wall_socket_num: 1, onoff: 0, current_power: 0 }],
  }));
  const heating = ROOMS.map((room, index) => ({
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

/** 홈브레인 클라우드 흉내 — 보낸 요청을 calls에 그대로 남긴다. */
function fakeCloud() {
  const calls = [];
  const house = houseState();
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const pathname = parsed.pathname;
    const method = String(init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    const form = init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : null;
    calls.push({ pathname, method, headers, form });
    const json = (data, status = 200) => ({ ok: status < 300, status, json: async () => data });
    if (pathname === '/account/login2') return json({ access_token: 'Bearer test-token', apt_name: '테스트단지' });
    if (pathname === '/account/refresh') return json({ access_token: 'Bearer test-token-2' });
    if (pathname === '/remote') return json({ light: 1, wall_socket: 1, heating: 1, cooling: 0 });
    if (pathname === '/remote/light') return json(house.lights);
    if (pathname === '/remote/wall_socket') return json(house.sockets);
    if (pathname === '/remote/heating') return json(house.heating);
    if (method === 'PUT') return json({});
    return json({ message: 'not found' }, 404);
  };
  return { calls, fetchImpl };
}

/* ---------------------------------------------------------------- 화면 (12칸) */

function boardSandbox() {
  const html = read('index.html');
  const { sandbox, byId } = createHarness(html);
  return { HH: sandbox.HomeHub, byId };
}

test('화면 — 12칸 보드는 거실·방1~3 × 조명·콘센트·난방을 늘 같은 자리에 그린다', () => {
  const { HH, byId } = boardSandbox();
  HH.state.homebrain = {
    ...HH.state.homebrain,
    configured: true,
    known: true,
    connected: true,
    aptName: '테스트단지',
    // 일부러 세 칸만 채운다 — 나머지 아홉 칸은 '미등록'으로 남아야 한다.
    lights: [{ room: 1, key: 'living', name: '거실', on: true, count: 1, units: [{ unit: 1, on: true }] }],
    sockets: [{ room: 2, key: 'bedroom1', name: '방1', on: false, count: 2, units: [{ unit: 1, on: false }, { unit: 2, on: false }] }],
    heating: [{ room: 3, key: 'bedroom2', name: '방2', unit: 1, on: false, mode: 0, modeName: 'off', modeLabel: '난방 OFF', target: 21, current: 20 }],
  };
  HH.renderHomebrain();

  const markup = byId.get('homebrain-list').innerHTML;
  // 방 4개가 이 순서로, 방마다 세 칸씩.
  const order = ['거실', '방1', '방2', '방3'].map((name) => markup.indexOf(`aria-label="${name}"`));
  assert.deepEqual(order.every((at) => at >= 0), true, '네 방이 모두 있어야 합니다.');
  assert.deepEqual([...order].sort((a, b) => a - b), order, '거실·방1·방2·방3 순서로 그려야 합니다.');
  assert.equal((markup.match(/class="hb-room"/g) || []).length, 4, '방 묶음이 4개여야 합니다.');

  // 12칸 = 등록 3 + 미등록 9
  assert.equal((markup.match(/data-present="true"/g) || []).length, 3);
  assert.equal((markup.match(/data-present="false"/g) || []).length, 9);
  assert.match(markup, /홈브레인에 등록되지 않음/);
  assert.equal((markup.match(/class="thinq-card hb-card hb-slot"/g) || []).length, 12, '12칸이어야 합니다.');
  for (const kind of ['light', 'socket', 'heating']) {
    const cards = markup.match(new RegExp(`hb-slot" role="listitem" data-kind="${kind}"`, 'g')) || [];
    assert.equal(cards.length, 4, `${kind} 칸이 방마다 하나여야 합니다.`);
  }
  assert.match(byId.get('homebrain-status').textContent, /12칸 중 3칸 등록/);
});

test('화면 — 12칸 스위치는 지금 상태와 누르면 갈 상태를 담는다', () => {
  const { HH, byId } = boardSandbox();
  HH.state.homebrain = {
    ...HH.state.homebrain,
    configured: true,
    known: true,
    connected: true,
    lights: [{ room: 1, key: 'living', name: '거실', on: true, count: 2, units: [{ unit: 1, on: true }, { unit: 2, on: false }] }],
    sockets: [{ room: 2, key: 'bedroom1', name: '방1', on: false, count: 2, units: [{ unit: 1, on: false }, { unit: 2, on: true }] }],
    heating: [{ room: 3, key: 'bedroom2', name: '방2', unit: 1, on: true, mode: 1, modeName: 'heating', modeLabel: '난방중', target: 23, current: 22 }],
  };
  HH.renderHomebrain();
  const markup = byId.get('homebrain-list').innerHTML;

  // 켜진 거실 조명: 스위치는 켜짐(aria-checked=true)이고, 누르면 꺼짐(data-on=false)을 보낸다.
  assert.match(markup, /class="hb-switch"[^>]*aria-checked="true"[^>]*data-act="hb:power" data-kind="light" data-room="living"[^>]*data-on="false"/);
  // 꺼진 방1 콘센트 1번: 누르면 켜짐(data-on=true), 유닛 번호가 함께 간다.
  assert.match(markup, /aria-checked="false"[^>]*data-kind="socket" data-room="bedroom1" data-unit="1" data-on="true"/);
  // 난방은 온도·모드까지 같은 카드에서 바꾼다.
  assert.match(markup, /data-act="hb:temp" data-room="bedroom2" data-unit="1"/);
  assert.match(markup, /data-act="hb:mode" data-room="bedroom2" data-unit="1" data-mode="away"/);
  assert.match(markup, /23℃/);
  assert.match(markup, /난방중/);
});

test('화면 — 미등록 칸에는 누를 스위치가 없고, 12칸 밖 기기는 따로 모인다', () => {
  const { HH, byId } = boardSandbox();
  HH.state.homebrain = {
    ...HH.state.homebrain,
    configured: true,
    known: true,
    connected: true,
    lights: [
      { room: 1, key: 'living', name: '거실', on: false, count: 1, units: [{ unit: 1, on: false }] },
      { room: 9, key: 'room9', name: '서재', on: true, count: 1, units: [{ unit: 1, on: true }] },
    ],
    sockets: [],
    heating: [],
  };
  HH.renderHomebrain();
  const markup = byId.get('homebrain-list').innerHTML;

  assert.match(markup, /hb-room-extra/);
  assert.match(markup, /서재 조명/);
  const missing = markup.slice(markup.indexOf('data-present="false"'), markup.indexOf('data-present="false"') + 400);
  assert.ok(!missing.includes('hb:power'), '미등록 칸에는 스위치가 없어야 합니다.');
});

/* ---------------------------------------------------------------- 키 헤더 */

test('화면 — 홈브레인 제어는 X-Homehub-Key를 붙여 /api/command로 보낸다', async () => {
  const html = read('index.html');
  const sent = [];
  const { sandbox } = createHarness(html, {
    globals: {
      localStorage: { getItem: () => 'test-homehub-key', setItem() {}, removeItem() {} },
    },
    fetch: async (url, init = {}) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      sent.push({ url: String(url), method: String(init.method || 'GET'), headers: init.headers || {}, body });
      return { ok: true, status: 200, json: async () => ({ ok: true, devices: {} }) };
    },
  });
  const HH = sandbox.HomeHub;
  HH.state.backend = 'live';

  const ok = await HH.homebrainControl(
    { kind: 'socket', room: 'bedroom1', unit: 1, action: 'turn_on' },
    '방1 콘센트 켜기',
  );
  assert.equal(ok, true);

  const command = sent.find((item) => item.url.endsWith('/api/command'));
  assert.ok(command, 'POST /api/command를 보내야 합니다.');
  assert.equal(command.headers['X-Homehub-Key'], 'test-homehub-key');
  assert.equal(command.body.route, 'homebrain');
  assert.equal(command.body.target, 'homebrain.socket.bedroom1');
  assert.equal(command.body.action, 'turn_on');
  assert.equal(command.body.params.unit, 1);
  // 제어 뒤에는 읽은 상태로 카드를 다시 그린다.
  assert.ok(sent.some((item) => item.method === 'GET' && item.url.includes('/api/homebrain?refresh=1')));
});

/* ---------------------------------------------------------------- 음성 */

test('음성 — "거실 불 켜줘"·"방1 콘센트 꺼줘"·"안방 난방 켜줘"가 그 기기 제어로 이어진다', () => {
  const light = parseVoice('거실 불 켜줘', { homebrain: true });
  assert.equal(light.commands[0].route, 'homebrain');
  assert.equal(light.commands[0].target, 'homebrain.light.living');
  assert.equal(light.commands[0].action, 'turn_on');

  const socket = parseVoice('방1 콘센트 꺼줘');
  assert.equal(socket.commands[0].route, 'homebrain');
  assert.equal(socket.commands[0].target, 'homebrain.socket.bedroom1');
  assert.equal(socket.commands[0].action, 'turn_off');

  const heat = parseVoice('안방 난방 켜줘', { homebrain: true });
  assert.equal(heat.commands[0].route, 'homebrain');
  assert.equal(heat.commands[0].target, 'homebrain.heating.bedroom2');
  assert.equal(heat.commands[0].action, 'turn_on');
});

test('음성 — 방 이름은 방1·방 2·3번 방·침실3을 모두 읽는다', () => {
  const cases = [
    ['방2 조명 꺼줘', 'homebrain.light.bedroom2'],
    ['방 3 조명 켜줘', 'homebrain.light.bedroom3'],
    ['3번 방 조명 켜줘', 'homebrain.light.bedroom3'],
    ['침실3 콘센트 꺼줘', 'homebrain.socket.bedroom3'],
    ['방1 난방 꺼줘', 'homebrain.heating.bedroom1'],
  ];
  for (const [text, target] of cases) {
    const parsed = parseVoice(text, { homebrain: true });
    assert.equal(parsed.ok, true, `${text}를 읽지 못했습니다.`);
    assert.equal(parsed.commands[0].target, target, `${text} → ${target}`);
  }
});

test('음성 — 홈브레인이 없으면 조명·난방 켜기·끄기는 예전 ThinQ 앱(링콩) 길로 간다', () => {
  const light = parseVoice('방2 조명 켜줘');
  assert.equal(light.commands[0].route, 'thinqapp');
  assert.equal(light.commands[0].target, 'light.bedroom2');

  const heat = parseVoice('방2 난방 켜줘');
  assert.equal(heat.commands[0].route, 'thinqapp');
  assert.equal(heat.commands[0].target, 'heat.bedroom2');

  // 콘센트는 홈브레인에만 있는 기기다.
  assert.equal(parseVoice('방2 콘센트 꺼줘').commands[0].route, 'homebrain');
});

test('음성 — 밝기를 말하면 홈브레인에 없는 기능이라 ThinQ 앱 길로 남긴다', () => {
  const parsed = parseVoice('거실 불 30%로 해줘', { homebrain: true });
  assert.equal(parsed.commands[0].route, 'thinqapp');
  assert.equal(parsed.commands[0].params.brightness_pct, 30);
});

test('음성 — 한 문장에 두 기기를 말하면 명령 두 개로 나눈다', () => {
  const parsed = parseVoice('거실 불 켜고 방1 콘센트 꺼줘', { homebrain: true });
  assert.equal(parsed.commands.length, 2);
  assert.deepEqual(parsed.commands.map((item) => item.target), ['homebrain.light.living', 'homebrain.socket.bedroom1']);
});

/* ---------------------------------------------------------------- 서버 끝단 */

test('API — "거실 불 켜줘"가 홈브레인 PUT까지 이어지고 12개 기기를 읽는다', async (t) => {
  const cloud = fakeCloud();
  const s = await startTestServer({ env: ENV, fetchImpl: cloud.fetchImpl });
  t.after(() => s.close());

  const snap = await s.get('/api/homebrain');
  assert.equal(snap.status, 200);
  assert.equal(snap.body.ok, true);
  assert.equal(snap.body.lights.length, 4);
  assert.equal(snap.body.sockets.length, 4);
  assert.equal(snap.body.heating.length, 4);
  assert.equal(snap.body.deviceCount, 12);
  assert.deepEqual(snap.body.lights.map((item) => item.key), ['living', 'bedroom1', 'bedroom2', 'bedroom3']);

  const light = await s.post('/api/voice', { text: '거실 불 켜줘' });
  assert.equal(light.body.ok, true);
  assert.match(String(light.body.speech), /거실 조명을 켰어요/);
  const lightPut = cloud.calls.filter((call) => call.method === 'PUT').at(-1);
  assert.equal(lightPut.pathname, '/remote/light/1');
  assert.equal(lightPut.form.onoff, '1');

  const socket = await s.post('/api/voice', { text: '방1 콘센트 꺼줘' });
  assert.equal(socket.body.ok, true);
  const socketPut = cloud.calls.filter((call) => call.method === 'PUT').at(-1);
  assert.equal(socketPut.pathname, '/remote/wall_socket/2/1');
  assert.equal(socketPut.form.onoff, '0');

  const heat = await s.post('/api/voice', { text: '안방 난방 켜줘' });
  assert.equal(heat.body.ok, true);
  const heatPut = cloud.calls.filter((call) => call.method === 'PUT').at(-1);
  assert.equal(heatPut.pathname, '/remote/heating/3/1');
  assert.equal(heatPut.form.mode, '1');

  const off = await s.post('/api/voice', { text: '방3 조명 꺼줘' });
  assert.equal(off.body.ok, true);
  const offPut = cloud.calls.filter((call) => call.method === 'PUT').at(-1);
  assert.equal(offPut.pathname, '/remote/light/4');
  assert.equal(offPut.form.onoff, '0');
});

test('API — 홈브레인 음성 예시는 계정이 설정된 서버에서만 보인다', async (t) => {
  const cloud = fakeCloud();
  const withAccount = await startTestServer({ env: ENV, fetchImpl: cloud.fetchImpl });
  const without = await startTestServer({ env: {}, fetchImpl: cloud.fetchImpl });
  t.after(() => withAccount.close());
  t.after(() => without.close());

  const configured = await withAccount.get('/api/config');
  assert.ok(configured.body.voice.chips.includes('거실 불 켜줘'));
  assert.ok(configured.body.voice.chips.includes('방1 콘센트 꺼줘'));

  const plain = await without.get('/api/config');
  assert.equal(plain.body.voice.chips.some((chip) => chip.includes('콘센트')), false);
});
