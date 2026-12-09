import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer, tempDir } from './helpers.mjs';

test('영속화 — 서버를 다시 띄워도 타이머와 기기 상태가 남는다', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = await startTestServer({ dataDir: dir });
  const started = await first.post('/api/timers/feeding/start');
  assert.equal(started.body.timer.running, true);
  await first.post('/api/command', {
    route: 'thinq',
    target: 'climate.living_aircon',
    action: 'set_temperature',
    params: { temperature: 27 },
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  await first.close({ cleanup: false });

  const statePath = path.join(dir, 'state.json');
  assert.ok(fs.existsSync(statePath));
  const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.equal(saved.timers.feeding.running, true);
  assert.equal(saved.devices.ac.temp, 27);

  const second = await startTestServer({ dataDir: dir });
  t.after(() => second.close({ cleanup: true }));

  const timers = await second.get('/api/timers');
  const feeding = timers.body.timers.find((timer) => timer.id === 'feeding');
  assert.equal(feeding.running, true);
  assert.ok(feeding.elapsedMs >= 30);

  const status = await second.get('/api/status');
  assert.equal(status.body.devices.ac.temp, 27);
});

test('영속화 — 릴레이 큐도 서버 재시작 뒤에 남는다', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = await startTestServer({ dataDir: dir });
  const sent = await first.post('/api/command', {
    route: 'agent',
    target: 'nocktown',
    action: 'call',
    params: { text: '엘리베이터 불러줘' },
  });
  assert.equal(sent.body.pending, true);
  await first.close({ cleanup: false });

  const second = await startTestServer({ dataDir: dir });
  t.after(() => second.close({ cleanup: true }));
  const pending = await second.get('/api/relay/pending');
  assert.equal(pending.body.commands.length, 1);
  assert.equal(pending.body.commands[0].id, sent.body.commandId);
  assert.equal(pending.body.commands[0].params.text, '엘리베이터 불러줘');
});

test('영속화 — 깨진 상태 파일이면 기본값으로 시작한다', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'state.json'), '{broken json');

  const s = await startTestServer({ dataDir: dir });
  t.after(() => s.close({ cleanup: false }));

  const status = await s.get('/api/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.timers.length, 5);
  assert.ok(s.app.store.loadError);
});
