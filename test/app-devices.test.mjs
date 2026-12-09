import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, createHarness } from './helpers.mjs';
import {
  APP_DEVICES,
  TEXT_LIMIT,
  appActionLabel,
  buildAppRelayCommand,
  buildAppText,
  canonicalAction,
  deviceById,
  gasOpenError,
} from '../lib/thinq-app.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

/** 링콩 v4.4.4 폰이 거절하는 대상·동작(`HomeHubRelay.refusal`). */
const PHONE_SENSITIVE_TARGETS = new Set([
  'vehicle.primary', 'bluelink', '블루링크', 'vehicle', 'car', '차량', '자동차',
  'doorlock', 'door.lock', 'frontdoor', '도어락', '현관문',
]);
const PHONE_SENSITIVE_ACTIONS = new Set([
  'engine_start', 'engine_stop', 'engine_off', 'climate_on', 'climate_off',
  'lock', 'unlock', 'door_lock', 'door_unlock', 'open_door',
]);

async function voice(s, text) {
  return s.post('/api/voice', { text });
}

test('ThinQ 앱 기기 — 목록이 사용자가 앱에서 추가한 이름 그대로다', () => {
  const names = new Set(APP_DEVICES.flatMap((d) => d.names));
  for (const expected of [
    'TV',
    '거실1 일반조명', '거실2 일반조명', '거실3 일반조명', '거실4 일반조명',
    '침실1-1 일반조명', '침실1-2 일반조명', '침실2 일반조명', '침실3-1 일반조명', '침실3-2 일반조명',
    '거실 난방', '침실1 난방', '침실2 난방', '침실3 난방',
    '세대 환기시스템', '주방 가스밸브',
  ]) {
    assert.ok(names.has(expected), `${expected} 이름이 목록에 없습니다.`);
  }
  assert.equal(deviceById('light.bedroom1').names.length, 2);
  assert.equal(deviceById('gas').closeOnly, true);
});

test('ThinQ 앱 기기 — 릴레이 명령이 링콩 v4.4.4 계약을 지킨다', () => {
  for (const device of APP_DEVICES) {
    const action = device.closeOnly ? 'turn_off' : 'turn_on';
    const plan = buildAppRelayCommand(device, action);
    assert.ok(plan, `${device.id} 명령이 만들어지지 않았습니다.`);
    assert.equal(plan.route, 'agent');
    assert.equal(plan.target, device.id);
    assert.equal(plan.action, action);
    // 폰은 params.text를 그대로 AgentEngine 지시문으로 쓴다.
    assert.equal(typeof plan.params.text, 'string');
    assert.ok(plan.params.text.length > 0);
    assert.ok(plan.params.text.length <= TEXT_LIMIT, `${device.id} 지시문이 ${TEXT_LIMIT}자를 넘습니다.`);
    assert.ok(plan.params.text.includes('홈 화면'), '앱 여는 방법을 지시문에 적어야 합니다.');
    assert.ok(plan.params.text.includes('앱 목록'), '아이콘이 첫 화면에 없을 때의 길을 적어야 합니다.');
    assert.ok(plan.params.text.includes('go_home'), '링콩 앱이 떠 있으면 홈으로 나가야 합니다.');
    assert.match(plan.params.text, /LG ThinQ/);
    for (const name of device.names) {
      assert.ok(plan.params.text.includes(name), `${device.id} 지시문에 '${name}'이 없습니다.`);
    }
    assert.equal(plan.params.app, 'LG ThinQ');
    assert.equal(plan.params.packageName, 'com.lgeha.nuts');
    // 폰의 가드가 거절하는 대상·동작이면 실행되지 않는다.
    assert.ok(!PHONE_SENSITIVE_TARGETS.has(plan.target), `${plan.target}은 폰이 거절합니다.`);
    assert.ok(!PHONE_SENSITIVE_ACTIONS.has(plan.action), `${plan.action}은 폰이 거절합니다.`);
  }
});

test('ThinQ 앱 기기 — 이름·동작 표기', () => {
  assert.equal(appActionLabel('light.bedroom2', 'turn_on'), '침실2 조명 켜기');
  assert.equal(appActionLabel('gas', 'turn_off'), '주방 가스밸브 잠그기');
  assert.equal(canonicalAction('close'), 'turn_off');
  assert.equal(canonicalAction('open'), 'turn_on');
  assert.match(buildAppText('light.living', 'turn_on', { brightness_pct: 30 }), /밝기.*30/);
  assert.equal(buildAppText('gas', 'turn_on'), null);
  assert.equal(gasOpenError('gas', 'turn_on'), '주방 가스밸브는 닫기(잠그기)만 할 수 있어요. 열기는 안전 규칙으로 막혀 있어요.');
  assert.equal(gasOpenError('gas', 'turn_off'), null);
});

test('thinqapp — 방별 조명·난방·환기를 릴레이 큐에 넣고 결과로 상태를 바꾼다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const light = await s.post('/api/command', { route: 'thinqapp', target: 'light.bedroom1', action: 'turn_on' });
  assert.equal(light.status, 200);
  assert.equal(light.body.ok, true);
  assert.equal(light.body.pending, true);
  assert.match(light.body.message, /링콩 릴레이로 LG ThinQ 앱에 침실1 조명 제어 명령을 보냈어요/);
  // 아직 실제로 켜지지 않았다 — 결과가 와야 카드가 바뀐다.
  assert.equal(light.body.devices.app['light.bedroom1'].on, false);

  const pending = await s.get('/api/relay/pending');
  const queued = pending.body.commands.find((c) => c.id === light.body.commandId);
  assert.equal(queued.target, 'light.bedroom1');
  assert.match(queued.params.text, /침실1-1 일반조명/);
  assert.match(queued.params.text, /침실1-2 일반조명/);

  const done = await s.post('/api/relay/result', { id: light.body.commandId, ok: true, message: '침실1 조명을 켰어요.' });
  assert.equal(done.status, 200);
  const status = await s.get('/api/status');
  assert.equal(status.body.devices.app['light.bedroom1'].on, true);
  const card = status.body.appDevices.find((d) => d.id === 'light.bedroom1');
  assert.equal(card.state.on, true);
  assert.equal(card.label, '침실1 조명');

  const heat = await s.post('/api/command', { route: 'thinqapp', target: 'heat.bedroom2', action: 'turn_on' });
  assert.equal(heat.body.pending, true);
  await s.post('/api/relay/result', { id: heat.body.commandId, ok: true, message: '침실2 난방을 켰어요.' });
  const afterHeat = await s.get('/api/status');
  assert.equal(afterHeat.body.devices.app['heat.bedroom2'].on, true);

  const vent = await s.post('/api/command', { route: 'thinqapp', target: 'vent', action: 'turn_off' });
  assert.equal(vent.body.pending, true);
  assert.match(vent.body.message, /세대 환기시스템/);

  const unknown = await s.post('/api/command', { route: 'thinqapp', target: 'light.attic', action: 'turn_on' });
  assert.equal(unknown.status, 404);
});

test('thinqapp — 주방 가스밸브는 닫기만, 열기는 막는다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const close = await s.post('/api/command', { route: 'thinqapp', target: 'gas', action: 'turn_off' });
  assert.equal(close.status, 200);
  assert.equal(close.body.pending, true);
  assert.match(close.body.message, /주방 가스밸브 잠그기/);

  const pending = await s.get('/api/relay/pending');
  const queued = pending.body.commands.find((c) => c.id === close.body.commandId);
  assert.match(queued.params.text, /잠가/);
  assert.ok(!PHONE_SENSITIVE_ACTIONS.has(queued.action), 'lock 동작은 폰이 거절한다.');

  for (const action of ['turn_on', 'open', 'unlock']) {
    const open = await s.post('/api/command', { route: 'thinqapp', target: 'gas', action });
    assert.equal(open.status, 400, `${action} 은(는) 막혀야 합니다.`);
    assert.equal(open.body.ok, false);
    assert.match(open.body.message, /닫기\(잠그기\)만|안전 규칙/);
  }

  const still = await s.get('/api/relay/pending');
  assert.equal(still.body.commands.filter((c) => c.target === 'gas').length, 1);
});

test('음성 — 방별 조명·난방·환기·가스밸브가 릴레이로 간다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const bedroom = await voice(s, '침실2 불 켜');
  assert.equal(bedroom.body.commands[0].route, 'thinqapp');
  assert.equal(bedroom.body.commands[0].target, 'light.bedroom2');
  assert.equal(bedroom.body.results[0].pending, true);

  const livingOff = await voice(s, '거실 불 꺼');
  assert.equal(livingOff.body.commands[0].target, 'light.living');
  assert.equal(livingOff.body.commands[0].action, 'turn_off');

  const heat = await voice(s, '거실 난방 켜');
  assert.equal(heat.body.commands[0].route, 'thinqapp');
  assert.equal(heat.body.commands[0].target, 'heat.living');
  assert.equal(heat.body.commands[0].action, 'turn_on');

  const heatOff = await voice(s, '침실1 난방 꺼');
  assert.equal(heatOff.body.commands[0].target, 'heat.bedroom1');
  assert.equal(heatOff.body.commands[0].action, 'turn_off');

  const vent = await voice(s, '환기 켜');
  assert.equal(vent.body.commands[0].target, 'vent');
  assert.equal(vent.body.commands[0].action, 'turn_on');

  // "에어컨 난방"은 월패드 난방이 아니라 에어컨 모드다.
  const acHeat = await voice(s, '에어컨 난방으로 해');
  assert.equal(acHeat.body.commands[0].route, 'thinq');

  const gasClose = await voice(s, '주방 가스밸브 잠가');
  assert.equal(gasClose.body.commands[0].target, 'gas');
  assert.equal(gasClose.body.commands[0].action, 'turn_off');

  const gasOpen = await voice(s, '가스밸브 열어');
  assert.equal(gasOpen.body.ok, false);
  assert.equal(gasOpen.body.results[0].ok, false);
  assert.match(gasOpen.body.message, /닫기\(잠그기\)만/);

  const pending = await s.get('/api/relay/pending');
  const targets = pending.body.commands.map((c) => c.target);
  assert.ok(targets.includes('light.bedroom2'));
  assert.ok(targets.includes('heat.living'));
  assert.ok(targets.includes('heat.bedroom1'));
  assert.ok(targets.includes('vent'));
  // 가스 열기 명령은 큐에 들어가지 않았다(잠그기 1건만).
  assert.equal(targets.filter((x) => x === 'gas').length, 1);
});

test('상태 — appDevices 목록에 상태가 붙어 오고 TV·거실 조명도 포함된다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const status = await s.get('/api/status');
  assert.ok(Array.isArray(status.body.appDevices));
  assert.equal(status.body.appDevices.length, 11);
  const tv = status.body.appDevices.find((d) => d.id === 'tv');
  assert.deepEqual(tv.state, { on: false });
  const living = status.body.appDevices.find((d) => d.id === 'light.living');
  assert.equal(living.state.on, false);
  assert.ok(living.names.includes('거실1 일반조명'));

  const list = await s.get('/api/app-devices');
  assert.equal(list.status, 200);
  assert.equal(list.body.devices.length, 11);
});

test('프론트 — 릴레이 대기 표시가 TV·조명·앱 기기 카드에 붙는다', async () => {
  const { sandbox } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const HH = sandbox.HomeHub;
  assert.ok(HH, 'HomeHub 전역이 없습니다.');

  assert.equal(HH.pendingKeyForCommand({ route: 'ha', target: 'media_player.living_tv' }), 'tv');
  assert.equal(HH.pendingKeyForCommand({ route: 'agent', target: 'tv' }), 'tv');
  assert.equal(HH.pendingKeyForCommand({ route: 'ha', target: 'light.living_room' }), 'light');
  assert.equal(HH.pendingKeyForCommand({ route: 'agent', target: 'light.living' }), 'light');
  assert.equal(HH.pendingKeyForCommand({ route: 'thinqapp', target: 'light.bedroom2' }), 'light.bedroom2');
  assert.equal(HH.pendingKeyForCommand({ route: 'thinqapp', target: 'heat.bedroom1' }), 'heat.bedroom1');
  assert.equal(HH.pendingKeyForCommand({ route: 'thinqapp', target: 'gas' }), 'gas');
  assert.equal(HH.pendingKeyForCommand({ route: 'timer', target: 'feeding' }), null);

  HH.applyAppDevices([
    { id: 'gas', kind: 'gas', label: '주방 가스밸브', names: ['주방 가스밸브'], closeOnly: true, state: { on: false } },
  ]);
  assert.equal(HH.state.appDevices.length, 1);
  assert.equal(HH.state.appDevices[0].state.on, false);
});
