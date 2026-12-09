import test from 'node:test';
import assert from 'node:assert/strict';
import { startFakeNorr, startTestServer } from './helpers.mjs';

test('릴레이 — agent 명령을 큐에 넣고 결과를 반영한다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const sent = await s.post('/api/command', {
    route: 'agent',
    target: 'homebrain',
    action: 'call',
    params: { text: '거실 에어컨 켜줘' },
  });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.ok, true);
  assert.equal(sent.body.pending, true);
  assert.match(sent.body.commandId, /^cmd_\d+$/);

  const pending = await s.get('/api/relay/pending');
  assert.equal(pending.status, 200);
  assert.equal(pending.body.ok, true);
  assert.equal(pending.body.commands.length, 1);
  assert.equal(pending.body.commands[0].id, sent.body.commandId);
  assert.equal(pending.body.commands[0].route, 'agent');
  assert.equal(pending.body.commands[0].target, 'homebrain');
  assert.ok(pending.body.commands[0].created_at);

  // 링콩이 가져간 뒤에도 잠시 다시 보여 준다(응답 유실 대비).
  const second = await s.get('/api/relay/pending');
  assert.equal(second.body.commands.length, 1);

  const result = await s.post('/api/relay/result', {
    id: sent.body.commandId,
    ok: true,
    message: '거실 에어컨을 켰습니다.',
    state: { online: true, last: '2026-12-09T11:05:12+09:00' },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);

  const after = await s.get('/api/relay/pending');
  assert.equal(after.body.commands.length, 0);

  const status = await s.get('/api/status');
  assert.equal(status.body.agents.homebrain.online, true);
  assert.equal(status.body.agents.homebrain.last, '2026-12-09T11:05:12+09:00');

  const office = await s.get('/api/office');
  assert.ok(office.body.messages.some((m) => m.text.includes('거실 에어컨을 켰습니다')));

  const unknown = await s.post('/api/relay/result', { id: 'cmd_999', ok: true });
  assert.equal(unknown.status, 404);
});

test('릴레이 — 차량 결과는 devices.car에 반영된다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const sent = await s.post('/api/command', {
    route: 'agent',
    target: 'vehicle.primary',
    action: 'engine_start',
    params: { temperature: 24 },
  });
  assert.equal(sent.body.pending, true);

  await s.post('/api/relay/result', {
    id: sent.body.commandId,
    ok: true,
    message: '시동을 켰습니다.',
    state: { engine: true, locked: true, climate: false, temp: 24 },
  });

  const status = await s.get('/api/status');
  assert.equal(status.body.devices.car.engine, true);
  assert.equal(status.body.devices.car.temp, 24);
});

test('릴레이 — HOMEHUB_RELAY_KEY가 있으면 키 없이는 막는다', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_RELAY_KEY: 'relay-secret' } });
  t.after(() => s.close());

  const denied = await s.get('/api/relay/pending');
  assert.equal(denied.status, 401);

  const header = await s.get('/api/relay/pending', { 'X-Homehub-Key': 'relay-secret' });
  assert.equal(header.status, 200);

  const bearer = await s.get('/api/relay/pending', { Authorization: 'Bearer relay-secret' });
  assert.equal(bearer.status, 200);

  const wrong = await s.get('/api/relay/pending', { 'X-Homehub-Key': 'nope' });
  assert.equal(wrong.status, 401);
});

test('NORR — 명령을 방에 올리고 [HOMEHUB_RES]로 결과를 받는다', async (t) => {
  const norr = await startFakeNorr({ room: 'room1' });
  const s = await startTestServer({
    env: {
      NORR_URL: norr.base,
      NORR_ROOM: 'room1',
      NORR_KEY: 'room-key',
      HOMEHUB_RELAY_KEY: 'relay-secret',
    },
  });
  t.after(async () => {
    await s.close();
    await norr.close();
  });

  const sent = await s.post('/api/command', {
    route: 'agent',
    target: 'vehicle.primary',
    action: 'engine_start',
    params: { temperature: 24 },
  });
  assert.equal(sent.body.pending, true);
  assert.equal(sent.body.relay.posted, true);

  const posted = norr.received.find((r) => String(r.body.text || '').includes('[HOMEHUB_CMD]'));
  assert.ok(posted, 'NORR 방에 명령이 올라가지 않음');
  assert.equal(posted.headers['x-mailbox-key'], 'room-key');
  assert.match(posted.body.text, /^@링콩 \[HOMEHUB_CMD\] \{/);

  const payload = JSON.parse(posted.body.text.split('[HOMEHUB_CMD] ')[1]);
  assert.equal(payload.id, sent.body.commandId);
  assert.equal(payload.route, 'agent');
  assert.equal(payload.target, 'vehicle.primary');
  assert.equal(payload.action, 'engine_start');

  const incoming = await s.post(
    '/api/norr/incoming',
    {
      text: `[HOMEHUB_RES] ${JSON.stringify({
        id: sent.body.commandId,
        ok: true,
        message: '시동을 켰습니다.',
        state: { engine: true, locked: true, climate: false, temp: 24 },
      })}`,
    },
    { 'X-Mailbox-Key': 'room-key' },
  );
  assert.equal(incoming.status, 200);
  assert.equal(incoming.body.applied, 1);

  const status = await s.get('/api/status');
  assert.equal(status.body.devices.car.engine, true);

  const queue = await s.get('/api/relay/pending', { 'X-Homehub-Key': 'relay-secret' });
  assert.equal(queue.body.commands.length, 0);
});

test('NORR — 방 열쇠가 없으면 들어오는 결과를 거절한다', async (t) => {
  const s = await startTestServer({
    env: { NORR_ROOM: 'room1', NORR_KEY: 'room-key', NORR_URL: 'http://127.0.0.1:9' },
  });
  t.after(() => s.close());

  const res = await s.post('/api/norr/incoming', { text: '[HOMEHUB_RES] {"id":"cmd_001","ok":true}' });
  assert.equal(res.status, 401);
});

test('릴레이 — 아직 건네지 않은 같은 명령은 마지막 하나만 남긴다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  // 폰이 꺼져 있을 때 버튼을 여러 번 누르면 큐가 같은 일로 쌓이지 않는다.
  const first = await s.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'turn_on' });
  const second = await s.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'turn_on' });
  const third = await s.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'turn_on' });
  assert.notEqual(first.body.commandId, second.body.commandId);

  let pending = await s.get('/api/relay/pending');
  assert.deepEqual(pending.body.commands.map((c) => c.id), [third.body.commandId]);

  // 뜻이 달라지는 동작(볼륨 올리기)은 합치지 않는다.
  await s.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'volume_step', params: { delta: 10 } });
  await s.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'volume_step', params: { delta: 10 } });
  pending = await s.get('/api/relay/pending');
  assert.equal(pending.body.commands.filter((c) => c.action === 'volume_step').length, 2);

  // 이미 폰이 가져간 명령은 합치지 않는다(결과를 기다리는 중).
  const delivered = await s.get('/api/relay/pending');
  assert.ok(delivered.body.commands.length >= 3);
  const again = await s.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'turn_on' });
  const after = await s.get('/api/relay/pending');
  const turnOns = after.body.commands.filter((c) => c.action === 'turn_on');
  assert.equal(turnOns.length, 2);
  assert.ok(turnOns.some((c) => c.id === again.body.commandId));
  assert.ok(turnOns.some((c) => c.id === third.body.commandId));
});
