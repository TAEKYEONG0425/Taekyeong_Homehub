import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.mjs';

async function cmd(s, payload) {
  return s.post('/api/command', payload);
}

test('ha — 조명은 HA가 없으면 링콩 릴레이(LG ThinQ 앱)로 넘어간다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const on = await cmd(s, { route: 'ha', target: 'light.living_room', action: 'turn_on', params: { brightness_pct: 40 } });
  assert.equal(on.status, 200);
  assert.equal(on.body.ok, true);
  assert.equal(on.body.pending, true);
  assert.match(on.body.message, /링콩 릴레이로 LG ThinQ 앱에 거실 조명 제어 명령을 보냈어요/);
  assert.ok(on.body.speech.length > 0);
  // 가상 상태를 먼저 바꾸지 않는다 — 폰이 실행했다는 결과가 와야 바뀐다.
  assert.equal(on.body.devices.light.on, false);

  const pending = await s.get('/api/relay/pending');
  const queued = pending.body.commands.find((c) => c.id === on.body.commandId);
  assert.equal(queued.target, 'light.living');
  assert.equal(queued.action, 'turn_on');
  assert.match(queued.params.text, /거실1 일반조명/);
  assert.match(queued.params.text, /거실4 일반조명/);
  assert.match(queued.params.text, /밝기.*40/);

  const done = await s.post('/api/relay/result', { id: on.body.commandId, ok: true, message: '거실 조명을 켰어요.' });
  assert.equal(done.status, 200);
  const status = await s.get('/api/status');
  assert.equal(status.body.devices.light.on, true);

  // 결과가 실패면 상태는 그대로다.
  const off = await cmd(s, { route: 'ha', target: 'light.living_room', action: 'turn_off' });
  assert.equal(off.body.pending, true);
  await s.post('/api/relay/result', { id: off.body.commandId, ok: false, message: 'ThinQ 앱을 열지 못했어요.' });
  const after = await s.get('/api/status');
  assert.equal(after.body.devices.light.on, true);
});

test('ha — TV 볼륨·입력·음소거도 LG ThinQ 앱 릴레이로 간다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const vol = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'volume_set', params: { volume_level: 0.25 } });
  assert.equal(vol.body.ok, true);
  assert.equal(vol.body.pending, true);
  assert.match(vol.body.message, /LG ThinQ 앱에 TV 제어 명령/);
  assert.equal(vol.body.devices.tv.volume, 12);

  const source = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'select_source', params: { source: 'YouTube' } });
  assert.equal(source.body.ok, true);
  assert.equal(source.body.pending, true);

  const mute = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'volume_mute', params: { muted: true } });
  assert.equal(mute.body.pending, true);

  const badSource = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'select_source', params: { source: 'VGX' } });
  assert.equal(badSource.status, 400);
  assert.equal(badSource.body.ok, false);

  const step = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'volume_step', params: { delta: 10 } });
  assert.equal(step.body.pending, true);

  const pending = await s.get('/api/relay/pending');
  const byId = new Map(pending.body.commands.map((c) => [c.id, c]));
  assert.match(byId.get(vol.body.commandId).params.text, /볼륨을 25으로/);
  assert.match(byId.get(source.body.commandId).params.text, /유튜브/);
  assert.match(byId.get(step.body.commandId).params.text, /10만큼 올려/);
  assert.equal(byId.get(vol.body.commandId).params.device, 'TV');

  // 볼륨 결과가 오면 카드 숫자가 바뀐다.
  await s.post('/api/relay/result', { id: vol.body.commandId, ok: true, message: '볼륨 25로 맞췄어요.' });
  const status = await s.get('/api/status');
  assert.equal(status.body.devices.tv.volume, 25);
});

test('thinq — 에어컨 온도·모드·전원, 세탁기 시작·일시정지', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const temp = await cmd(s, { route: 'thinq', target: 'climate.living_aircon', action: 'set_temperature', params: { temperature: 24 } });
  assert.equal(temp.body.ok, true);
  assert.equal(temp.body.devices.ac.temp, 24);

  const clamped = await cmd(s, { route: 'thinq', target: 'climate.living_aircon', action: 'set_temperature', params: { temperature: 40 } });
  assert.equal(clamped.body.devices.ac.temp, 30);

  const mode = await cmd(s, { route: 'thinq', target: 'climate.living_aircon', action: 'set_hvac_mode', params: { mode: '제습' } });
  assert.equal(mode.body.devices.ac.mode, '제습');
  assert.equal(mode.body.devices.ac.on, true);

  const on = await cmd(s, { route: 'thinq', target: 'climate.living_aircon', action: 'turn_on', params: { temperature: 22, mode: '냉방' } });
  assert.equal(on.body.devices.ac.on, true);
  assert.equal(on.body.devices.ac.temp, 22);

  const start = await cmd(s, { route: 'thinq', target: 'sensor.living_washer', action: 'start' });
  assert.equal(start.body.devices.washer.status, 'running');

  const pause = await cmd(s, { route: 'thinq', target: 'sensor.living_washer', action: 'pause' });
  assert.equal(pause.body.devices.washer.status, 'paused');

  const pauseAgain = await cmd(s, { route: 'thinq', target: 'sensor.living_washer', action: 'pause' });
  assert.equal(pauseAgain.status, 200);
  assert.equal(pauseAgain.body.ok, true);
});

test('wol — PC 깨우기', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const wake = await cmd(s, { route: 'wol', target: 'switch.desk_pc', action: 'wake' });
  assert.equal(wake.status, 200);
  assert.equal(wake.body.ok, true);
  assert.equal(wake.body.devices.pc.status, 'booting');
  assert.equal(wake.body.simulated, true);
});

test('scene — 외출 모드는 기기를 정리하고 차 잠금을 링콩에게 부탁한다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  await cmd(s, { route: 'ha', target: 'light.living_room', action: 'turn_on' });
  await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'turn_on' });
  await cmd(s, { route: 'thinq', target: 'climate.living_aircon', action: 'turn_on' });

  const away = await cmd(s, { route: 'scene', target: 'scene', action: 'apply', params: { scene: 'away' } });
  assert.equal(away.status, 200);
  assert.equal(away.body.ok, true);
  assert.equal(away.body.scene, 'away');
  assert.equal(away.body.devices.ac.on, false);
  // HA가 없으니 불·TV도 링콩에게 부탁한다 → 차 잠금까지 3건.
  assert.equal(away.body.pending.length, 3);
  assert.match(away.body.message, /LG ThinQ 앱/);

  const pending = await s.get('/api/relay/pending');
  const mine = pending.body.commands.filter((c) => away.body.pending.includes(c.id));
  const targets = mine.map((c) => c.target).sort();
  assert.deepEqual(targets, ['light.living', 'tv', 'vehicle.primary']);
  assert.equal(mine.find((c) => c.target === 'vehicle.primary').action, 'lock');

  const living = await cmd(s, { route: 'scene', target: 'scene', action: 'apply', params: { scene: 'living' } });
  assert.equal(living.body.pending.length, 2);
  assert.equal(living.body.devices.tv.input, 'HDMI 1');
  assert.match(living.body.message, /조명과 TV는 링콩 릴레이로 LG ThinQ 앱에/);
});

test('agent — 상태 조회와 잘못된 요청', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const status = await cmd(s, { route: 'agent', target: 'homebrain', action: 'status' });
  assert.equal(status.body.ok, true);
  assert.match(status.body.message, /오프라인|온라인/);

  const carStatus = await cmd(s, { route: 'agent', target: 'vehicle.primary', action: 'status' });
  assert.equal(carStatus.body.ok, true);
  assert.match(carStatus.body.message, /시동/);

  const badTarget = await cmd(s, { route: 'ha', target: 'light.bedroom', action: 'turn_on' });
  assert.equal(badTarget.status, 404);

  const badAction = await cmd(s, { route: 'ha', target: 'light.living_room', action: 'dim' });
  assert.equal(badAction.status, 400);

  const badRoute = await cmd(s, { route: 'teleport', target: 'light.living_room', action: 'turn_on' });
  assert.equal(badRoute.status, 400);

  const noTarget = await cmd(s, { route: 'ha', action: 'turn_on' });
  assert.equal(noTarget.status, 400);
});

test('PR #1 프론트엔드가 보내는 형태 그대로 동작한다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  // app.js는 씬을 target 없이 최상위 scene으로 보낸다. HA가 없으니 조명·TV는
  // 링콩 릴레이(LG ThinQ 앱)로 가고, 카드 상태는 결과가 올 때까지 그대로다.
  const living = await cmd(s, { route: 'scene', scene: 'living', params: {} });
  assert.equal(living.status, 200);
  assert.equal(living.body.ok, true);
  assert.equal(living.body.pending.length, 2);
  assert.match(living.body.message, /링콩 릴레이로 LG ThinQ 앱/);

  const bedroom = await cmd(s, { route: 'scene', scene: 'bedroom', params: {} });
  // 조명·TV가 릴레이(2건), 에어컨은 ThinQ 가상 적용 — 카드 상태는 결과가 와야 바뀐다.
  assert.equal(bedroom.body.pending.length, 2);
  assert.equal(bedroom.body.devices.ac.on, false);

  // app.js는 홈브레인 호출을 target 없이 agent 필드로 보낸다.
  const call = await cmd(s, { route: 'agent', agent: 'homebrain', action: 'call' });
  assert.equal(call.status, 200);
  assert.equal(call.body.ok, true);
  assert.equal(call.body.pending, true);

  // 현대차 카드는 agent:'hyundai'와 target을 함께 보낸다.
  const car = await cmd(s, { route: 'agent', agent: 'hyundai', target: 'vehicle.primary', action: 'engine_start' });
  assert.equal(car.body.pending, true);

  // 에어컨 모드 변경은 temperature를 함께 보낸다.
  const mode = await cmd(s, { route: 'thinq', target: 'climate.living_aircon', action: 'set_hvac_mode', params: { mode: '제습', temperature: 25 } });
  assert.equal(mode.body.ok, true);
  assert.equal(mode.body.devices.ac.mode, '제습');
  assert.equal(mode.body.devices.ac.temp, 25);

  // TV 토글(toggle)도 받는다 — HA가 없으면 릴레이로 간다.
  const toggle = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'toggle' });
  assert.equal(toggle.body.ok, true);
  assert.equal(toggle.body.pending, true);
});

test('모든 실패 응답은 ok:false와 사람이 읽을 message를 준다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const res = await cmd(s, { route: 'scene', target: 'scene', action: 'apply', params: { scene: 'space' } });
  assert.equal(res.status, 404);
  assert.equal(res.body.ok, false);
  assert.equal(typeof res.body.message, 'string');
  assert.ok(res.body.message.length > 0);
});
