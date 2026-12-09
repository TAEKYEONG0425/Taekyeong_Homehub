import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.mjs';

async function voice(s, text) {
  return s.post('/api/voice', { text });
}

const timerOf = (body, id) => body.timers.find((t) => t.id === id);

test('음성 — 육아 타이머 시작·기록', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const start = await voice(s, '분유 타이머 시작해');
  assert.equal(start.status, 200);
  assert.equal(start.body.ok, true);
  assert.equal(start.body.handled, true);
  assert.equal(start.body.commands[0].route, 'timer');
  assert.equal(start.body.commands[0].target, 'feeding');
  assert.equal(start.body.commands[0].action, 'start');
  assert.equal(timerOf(start.body, 'feeding').running, true);
  assert.ok(start.body.speech.includes('수유'));

  const nap = await voice(s, '방금 아기 낮잠 잤어');
  assert.equal(nap.body.ok, true);
  assert.equal(nap.body.commands[0].target, 'sleep');
  assert.equal(nap.body.commands[0].action, 'log');
  assert.ok(timerOf(nap.body, 'sleep').lastRecordedAt);
  assert.equal(timerOf(nap.body, 'sleep').running, false);
  assert.ok(!nap.body.speech.includes('0ml'));
  assert.equal(timerOf(nap.body, 'sleep').history.at(-1).amountMl, null);

  const diaper = await voice(s, '기저귀 갈았어');
  assert.equal(diaper.body.commands[0].target, 'diaper');
  assert.ok(timerOf(diaper.body, 'diaper').lastRecordedAt);
});

test('음성 — 수유량과 일시정지·리셋', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const fed = await voice(s, '수유 100ml 먹였어');
  assert.equal(fed.body.ok, true);
  const feeding = timerOf(fed.body, 'feeding');
  assert.equal(feeding.history.at(-1).amountMl, 100);
  assert.ok(feeding.lastRecordedAt);

  await voice(s, '수유 타이머 시작해');
  const pause = await voice(s, '수유 타이머 멈춰');
  assert.equal(pause.body.commands[0].action, 'pause');
  assert.equal(timerOf(pause.body, 'feeding').running, false);

  const reset = await voice(s, '수유 타이머 리셋');
  assert.equal(timerOf(reset.body, 'feeding').elapsedMs, 0);
});

test('음성 — 조명·TV·에어컨·PC', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const on = await voice(s, '거실 불 켜');
  assert.equal(on.body.devices.light.on, true);

  const off = await voice(s, '거실 불 꺼');
  assert.equal(off.body.devices.light.on, false);

  const dim = await voice(s, '거실 불 40퍼센트로 켜');
  assert.equal(dim.body.devices.light.on, true);
  assert.equal(dim.body.devices.light.brightness, 40);

  const temp = await voice(s, '에어컨 26도로 해 줘');
  assert.equal(temp.body.devices.ac.temp, 26);
  assert.equal(temp.body.commands[0].action, 'set_temperature');

  const acOff = await voice(s, '에어컨 꺼');
  assert.equal(acOff.body.devices.ac.on, false);

  const vol = await voice(s, 'TV 볼륨 20으로');
  assert.equal(vol.body.devices.tv.volume, 20);

  const netflix = await voice(s, '넷플릭스 틀어줘');
  assert.equal(netflix.body.devices.tv.on, true);
  assert.equal(netflix.body.devices.tv.input, 'Netflix');

  const pc = await voice(s, '컴퓨터 켜줘');
  assert.equal(pc.body.devices.pc.status, 'booting');

  const washer = await voice(s, '세탁기 돌려');
  assert.equal(washer.body.devices.washer.status, 'running');
});

test('음성 — 씬은 취침(불 끄기)·안방(조명 30%)을 구분한다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  await voice(s, '거실 불 켜');
  await voice(s, 'TV 켜');
  await voice(s, '에어컨 켜');

  const sleep = await voice(s, '취침 모드');
  assert.equal(sleep.body.commands[0].params.scene, 'sleep');
  assert.equal(sleep.body.devices.light.on, false);
  assert.equal(sleep.body.devices.tv.on, false);
  assert.equal(sleep.body.devices.ac.on, false);

  const bedroom = await voice(s, '안방 모드');
  assert.equal(bedroom.body.commands[0].params.scene, 'bedroom');
  assert.equal(bedroom.body.devices.light.on, true);
  assert.equal(bedroom.body.devices.light.brightness, 30);
});

test('음성 — 차량 명령은 링콩 릴레이로 간다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const res = await voice(s, '차 시동 걸어');
  assert.equal(res.body.ok, true);
  assert.equal(res.body.commands[0].route, 'agent');
  assert.equal(res.body.commands[0].target, 'vehicle.primary');
  assert.equal(res.body.commands[0].action, 'engine_start');
  assert.equal(res.body.results[0].pending, true);

  const pending = await s.get('/api/relay/pending');
  assert.equal(pending.body.commands.length, 1);
  assert.equal(pending.body.commands[0].action, 'engine_start');
});

test('음성 — 타이머 상태·날씨·노르 전달', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  await voice(s, '수유 타이머 시작해');
  const status = await voice(s, '타이머 상태 알려줘');
  assert.equal(status.body.ok, true);
  assert.ok(status.body.speech.includes('수유'));

  const weather = await voice(s, '오늘 날씨 어때');
  assert.equal(weather.body.commands[0].route, 'system');
  assert.ok(weather.body.speech.includes('대구'));
  assert.ok(weather.body.speech.includes('미세먼지'));

  const norr = await voice(s, '노르에 다녀왔어 알려줘');
  assert.equal(norr.body.commands[0].route, 'norr');
  assert.equal(norr.body.results[0].pending, false);
  assert.match(norr.body.speech, /노르/);
});

test('음성 — 여러 명령을 한 문장으로', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const res = await voice(s, '거실 불 켜고 티비도 켜');
  assert.equal(res.body.ok, true);
  assert.equal(res.body.commands.length, 2);
  assert.equal(res.body.devices.light.on, true);
  assert.equal(res.body.devices.tv.on, true);

  const off = await voice(s, '불 끄고 티비 꺼');
  assert.equal(off.body.commands.length, 2);
  assert.equal(off.body.devices.light.on, false);
  assert.equal(off.body.devices.tv.on, false);
});

test('음성 — 못 알아들으면 데모로 넘어가지 않고 안내 문구를 준다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const res = await voice(s, '아무말이나 하는 문장');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.handled, false);
  assert.match(res.body.speech, /못 알아들/);
  assert.ok(res.body.mascot.text);

  const empty = await s.post('/api/voice', { text: '   ' });
  assert.equal(empty.status, 400);
});
