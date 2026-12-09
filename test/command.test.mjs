import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.mjs';

async function cmd(s, payload) {
  return s.post('/api/command', payload);
}

test('ha — 조명 켜기·밝기·끄기 (시뮬레이션)', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const on = await cmd(s, { route: 'ha', target: 'light.living_room', action: 'turn_on', params: { brightness_pct: 40 } });
  assert.equal(on.status, 200);
  assert.equal(on.body.ok, true);
  assert.equal(on.body.simulated, true);
  assert.equal(on.body.devices.light.on, true);
  assert.equal(on.body.devices.light.brightness, 40);
  assert.ok(on.body.message.length > 0);
  assert.ok(on.body.speech.length > 0);

  const off = await cmd(s, { route: 'ha', target: 'light.living_room', action: 'turn_off' });
  assert.equal(off.body.devices.light.on, false);
});

test('ha — TV 볼륨·입력·음소거', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const vol = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'volume_set', params: { volume_level: 0.25 } });
  assert.equal(vol.body.ok, true);
  assert.equal(vol.body.devices.tv.volume, 25);

  const source = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'select_source', params: { source: 'YouTube' } });
  assert.equal(source.body.ok, true);
  assert.equal(source.body.devices.tv.input, 'YouTube');
  assert.equal(source.body.devices.tv.on, true);

  const mute = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'volume_mute', params: { muted: true } });
  assert.equal(mute.body.devices.tv.muted, true);

  const badSource = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'select_source', params: { source: 'VGX' } });
  assert.equal(badSource.status, 400);
  assert.equal(badSource.body.ok, false);

  const step = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'volume_step', params: { delta: 10 } });
  assert.equal(step.body.devices.tv.volume, 35);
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
  assert.equal(away.body.devices.light.on, false);
  assert.equal(away.body.devices.tv.on, false);
  assert.equal(away.body.devices.ac.on, false);
  assert.equal(away.body.pending.length, 1);

  const pending = await s.get('/api/relay/pending');
  assert.equal(pending.body.commands.length, 1);
  assert.equal(pending.body.commands[0].target, 'vehicle.primary');
  assert.equal(pending.body.commands[0].action, 'lock');

  const living = await cmd(s, { route: 'scene', target: 'scene', action: 'apply', params: { scene: 'living' } });
  assert.equal(living.body.devices.light.brightness, 70);
  assert.equal(living.body.devices.tv.input, 'HDMI 1');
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

  // app.js는 씬을 target 없이 최상위 scene으로 보낸다.
  const living = await cmd(s, { route: 'scene', scene: 'living', params: {} });
  assert.equal(living.status, 200);
  assert.equal(living.body.ok, true);
  assert.equal(living.body.devices.light.on, true);
  assert.equal(living.body.devices.light.brightness, 70);
  assert.equal(living.body.devices.tv.on, true);

  const bedroom = await cmd(s, { route: 'scene', scene: 'bedroom', params: {} });
  assert.equal(bedroom.body.devices.light.on, true);
  assert.equal(bedroom.body.devices.light.brightness, 30);
  assert.equal(bedroom.body.devices.tv.on, false);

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

  // TV 토글(toggle)도 받는다.
  const toggle = await cmd(s, { route: 'ha', target: 'media_player.living_tv', action: 'toggle' });
  assert.equal(toggle.body.ok, true);
  assert.equal(typeof toggle.body.devices.tv.on, 'boolean');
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
