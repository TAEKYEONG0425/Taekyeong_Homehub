/**
 * 아이패드 충전 컷 테스트 — 배터리 보고 → 80% 이상 끄기 / 30% 이하 켜기 규칙,
 * 자동·수동 이력, 스마트 플러그 어댑터, 인증 가드, 영속화.
 * 실제 콘센트는 건드리지 않는다(홈브레인·릴레이 모두 가짜 객체).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer, tempDir } from './helpers.mjs';
import { loadConfig } from '../lib/config.mjs';
import { createCharge, decidePlug, normalizeLevel } from '../lib/charge.mjs';
import { createSmartPlug } from '../lib/smartplug.mjs';

const RELAY_KEY = 'relay-key-for-test';
const API_KEY = 'api-key-for-test';

/** 상태를 기억하는 가짜 플러그 — 실제 콘센트 대신. */
function fakePlug({ ok = true, pending = false, message = '' } = {}) {
  const calls = [];
  return {
    calls,
    on: null,
    status: () => ({ type: 'fake', name: '가짜 플러그', configured: true, mode: 'live', label: '가짜 플러그' }),
    async powerOn() {
      calls.push('on');
      if (ok) this.on = true;
      return { ok, pending, code: ok ? 'plug_switched' : 'plug_failed', message };
    },
    async powerOff() {
      calls.push('off');
      if (ok) this.on = false;
      return { ok, pending, code: ok ? 'plug_switched' : 'plug_failed', message };
    },
  };
}

function chargeFor({ plug = null, env = {}, state = {} } = {}) {
  const shared = { charge: undefined, ...state };
  const config = loadConfig(env);
  const charge = createCharge({ state: shared, config, plug, now: () => Date.parse('2026-12-15T05:00:00.000Z') });
  return { charge, state: shared, config };
}

test('규칙 — 80% 이상은 끄기, 30% 이하만 켜기, 사이는 그대로(히스테리시스)', () => {
  assert.equal(normalizeLevel(80), 80);
  assert.equal(normalizeLevel('82%'), 82);
  assert.equal(normalizeLevel(79.6), 80);
  assert.equal(normalizeLevel(120), null);
  assert.equal(normalizeLevel(-1), null);
  assert.equal(normalizeLevel('abc'), null);
  assert.equal(normalizeLevel(''), null);

  assert.equal(decidePlug({ level: 80, plugOn: true }), 'off');
  assert.equal(decidePlug({ level: 79, plugOn: true }), null);
  assert.equal(decidePlug({ level: 85, plugOn: false }), null, '이미 꺼져 있으면 또 끄지 않는다');
  assert.equal(decidePlug({ level: 30, plugOn: false }), 'on');
  assert.equal(decidePlug({ level: 31, plugOn: false }), null);
  assert.equal(decidePlug({ level: 20, plugOn: true }), null, '이미 켜져 있으면 또 켜지 않는다');
  assert.equal(decidePlug({ level: 90, plugOn: null }), 'off', '플러그 상태를 모르면 기준을 넘을 때 움직인다');
  assert.equal(decidePlug({ level: 50, plugOn: null }), null);
  assert.equal(decidePlug({ level: null, plugOn: true }), null);
});

test('createCharge — 성공하면 플러그 상태와 자동 이력이 남는다', async () => {
  const plug = fakePlug({ ok: true, message: '거실 콘센트를 껐어요.' });
  const { charge, state } = chargeFor({ plug });

  const high = await charge.report({ level: 86, charging: true, source: 'shortcut' });
  assert.equal(high.ok, true);
  assert.equal(high.level, 86);
  assert.equal(high.actions.length, 1);
  assert.equal(high.actions[0].desired, 'off');
  assert.equal(high.actions[0].ok, true);
  assert.equal(high.actions[0].action, 'auto');
  assert.equal(state.charge.plug.on, false);
  assert.equal(state.charge.plug.source, 'auto');
  assert.match(high.message, /껐어요/);

  // 경계 사이에서는 움직이지 않는다.
  const mid = await charge.report({ level: 62 });
  assert.equal(mid.actions.length, 0);
  assert.equal(mid.moved, false);
  assert.match(mid.message, /그대로 둬요/);

  const low = await charge.report({ level: 28 });
  assert.equal(low.actions[0].desired, 'on');
  assert.equal(state.charge.plug.on, true);
  assert.deepEqual(plug.calls, ['off', 'on']);
  assert.equal(state.charge.history.length, 2);
  assert.deepEqual(state.charge.history.map((entry) => entry.action), ['auto', 'auto']);
});

test('createCharge — 어댑터가 없으면 실패로 남기고, 같은 시도를 1분 안에 반복하지 않는다', async () => {
  const { charge, state } = chargeFor({ plug: null });
  const high = await charge.report({ level: 85 });
  assert.equal(high.actions[0].ok, false);
  assert.equal(high.actions[0].skipped, 'plug_not_configured');
  assert.match(high.message, /끄지 못했어요/);
  assert.equal(state.charge.plug.on, null, '조작하지 못했으면 켜짐/꺼짐을 확정하지 않는다');
  assert.equal(state.charge.history.length, 1);

  const again = await charge.report({ level: 84 });
  assert.equal(again.actions[0].skipped, 'cooldown');
  assert.equal(again.moved, false);
  assert.equal(state.charge.history.length, 1, '쿨다운 중에는 이력을 쌓지 않는다');
});

test('createCharge — 폰이 실행하기 전(pending)에는 플러그 상태를 확정하지 않는다', async () => {
  const plug = fakePlug({ ok: true, pending: true, message: '링콩에게 부탁했어요.' });
  const { charge, state } = chargeFor({ plug });
  const report = await charge.report({ level: 90 });
  assert.equal(report.actions[0].pending, true);
  assert.equal(state.charge.plug.on, null);
  assert.match(report.message, /폰이 실행하면/);
});

test('createCharge — 수동 조작·기준 변경은 manual로 남고, 잘못된 기준은 400', async () => {
  const plug = fakePlug({ ok: true });
  const { charge, state } = chargeFor({ plug });

  const manual = await charge.control({ action: 'off', reason: '손으로 끄기' });
  assert.equal(manual.action, 'off');
  assert.equal(manual.ok, true);
  assert.equal(state.charge.plug.on, false);
  assert.equal(state.charge.history[0].action, 'manual');
  assert.equal(state.charge.history[0].reason, '손으로 끄기');

  const settings = await charge.control({ offAt: 90, onAt: 40 });
  assert.equal(settings.offAt, 90);
  assert.equal(settings.onAt, 40);

  const bad = await charge.control({ offAt: 40, onAt: 60 });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
  assert.equal(bad.code, 'bad_threshold');

  const unknown = await charge.control({ action: 'dance' });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.code, 'unknown_action');

  const off = await charge.control({ enabled: false });
  assert.equal(off.enabled, false);
  const skipped = await charge.report({ level: 95 });
  assert.equal(skipped.actions.length, 0, '꺼 두면 규칙을 돌리지 않는다');
  assert.match(skipped.message, /꺼져 있어/);
});

test('createSmartPlug — 홈브레인 콘센트 어댑터', async () => {
  const calls = [];
  const homebrain = {
    configured: true,
    async control(input) {
      calls.push(input);
      return { ok: true, message: `거실 콘센트를 ${input.action === 'turn_on' ? '켰어요' : '껐어요'}.` };
    },
  };
  const config = loadConfig({ IPAD_CHARGE_PLUG: 'homebrain', IPAD_CHARGE_PLUG_ROOM: 'living', IPAD_CHARGE_PLUG_UNIT: '2' });
  const plug = createSmartPlug({ config, homebrain });

  assert.equal(plug.type, 'homebrain');
  assert.equal(plug.status().configured, true);
  const off = await plug.powerOff();
  assert.equal(off.ok, true);
  assert.deepEqual(calls[0], { kind: 'socket', room: 'living', unit: 2, action: 'turn_off' });
  assert.match(off.message, /껐어요/);

  const notConfigured = createSmartPlug({ config: loadConfig({ IPAD_CHARGE_PLUG: 'homebrain' }), homebrain: { configured: false } });
  const skipped = await notConfigured.powerOn();
  assert.equal(skipped.ok, false);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.code, 'plug_not_configured');

  // 어댑터 없음이 기본 — 규칙만 계산하고 조작하지 않는다.
  const none = createSmartPlug({ config: loadConfig({}) });
  assert.equal(none.type, 'none');
  assert.equal(none.status().configured, false);
  assert.equal((await none.powerOn()).code, 'plug_not_configured');
});

test('createSmartPlug — 릴레이 어댑터는 폰에 부탁하고 상태는 확정하지 않는다', async () => {
  const queued = [];
  const relay = {
    enqueue(command) {
      queued.push(command);
      return { ...command, id: 'cmd_010' };
    },
    async publish() {
      return { ok: true };
    },
  };
  const config = loadConfig({ IPAD_CHARGE_PLUG: 'relay', IPAD_CHARGE_PLUG_NAME: '아이패드 충전 콘센트' });
  const plug = createSmartPlug({ config, relay });

  const result = await plug.powerOff();
  assert.equal(result.ok, true);
  assert.equal(result.pending, true);
  assert.equal(result.commandId, 'cmd_010');
  assert.equal(queued[0].target, 'charge.plug');
  assert.equal(queued[0].action, 'turn_off');
  assert.match(queued[0].params.text, /아이패드 충전 콘센트/);
  assert.match(queued[0].params.text, /꺼 줘/);
  assert.equal(queued[0].source, 'charge');

  const { charge, state } = chargeFor({ plug, env: { IPAD_CHARGE_PLUG: 'relay' } });
  const report = await charge.report({ level: 88 });
  assert.equal(report.actions[0].pending, true);
  assert.equal(state.charge.plug.on, null);
});

test('API — 배터리 보고·상태·이력·수동 조작', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  const initial = await s.get('/api/ipad/charge');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.enabled, true);
  assert.equal(initial.body.offAt, 80);
  assert.equal(initial.body.onAt, 30);
  assert.equal(initial.body.level, null);
  assert.equal(initial.body.adapter.type, 'none');

  // 어댑터가 없어도 규칙은 돌고, 조작 실패는 숨기지 않는다.
  const high = await s.post('/api/ipad/battery', { level: 85, charging: true, source: 'shortcut' });
  assert.equal(high.status, 200);
  assert.equal(high.body.level, 85);
  assert.equal(high.body.charging, true);
  assert.equal(high.body.actions.length, 1);
  assert.equal(high.body.actions[0].desired, 'off');
  assert.equal(high.body.actions[0].ok, false);
  assert.match(high.body.message, /85%/);

  const after = await s.get('/api/ipad/charge');
  assert.equal(after.body.level, 85);
  assert.equal(after.body.batteryAt !== null, true);
  assert.equal(after.body.plug.on, null);
  assert.equal(after.body.adapter.configured, false);
  assert.match(after.body.rule, /80%.*30%/);

  const history = await s.get('/api/ipad/charge/history');
  assert.equal(history.body.count, 1);
  assert.equal(history.body.history[0].action, 'auto');
  const asc = await s.get('/api/ipad/charge/history?order=asc&limit=5');
  assert.equal(asc.body.history.length, 1);

  // 수동 조작 — 이력에 manual로 남는다.
  const manual = await s.post('/api/ipad/charge', { action: 'off', reason: '테스트' });
  assert.equal(manual.status, 200);
  assert.equal(manual.body.action, 'off');
  assert.equal(manual.body.result.action, 'manual');
  const manualHistory = await s.get('/api/ipad/charge/history');
  assert.equal(manualHistory.body.history[0].action, 'manual');

  // 설정 변경 + 잘못된 기준.
  const set = await s.post('/api/ipad/charge', { offAt: 90, onAt: 45 });
  assert.equal(set.body.offAt, 90);
  assert.equal(set.body.onAt, 45);
  const bad = await s.post('/api/ipad/charge', { offAt: 40, onAt: 60 });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'bad_threshold');

  // 잘못된 잔량.
  const badLevel = await s.post('/api/ipad/battery', { level: 140 });
  assert.equal(badLevel.status, 400);
  assert.equal(badLevel.body.code, 'bad_level');
  assert.equal((await s.post('/api/ipad/battery', { level: 'abc' })).status, 400);

  // 별칭 경로도 같은 곳으로 온다.
  const alias = await s.get('/api/charge');
  assert.equal(alias.status, 200);
  assert.equal(alias.body.offAt, 90);
});

test('API — /api/status·/api/config가 충전 컷 상태를 싣는다(비밀값 없음)', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_RELAY_KEY: RELAY_KEY, IPAD_CHARGE_PLUG: 'relay' } });
  t.after(() => s.close());

  await s.post('/api/ipad/battery', { level: 45 });
  const status = await s.get('/api/status');
  assert.equal(status.body.ipadCharge.level, 45);
  assert.equal(status.body.ipadCharge.offAt, 80);
  assert.equal(status.body.ipadCharge.plug.on, null);
  assert.equal(status.body.integrations.ipadCharge.plug.type, 'relay');

  const config = await s.get('/api/config');
  assert.equal(config.body.integrations.ipadCharge.enabled, true);
  assert.equal(config.body.integrations.tv.webos.configured, false);
  assert.ok(!JSON.stringify(config.body).includes('secret'), '설정 응답에 비밀값이 없어야 한다');
});

test('API 인증 — 충전 컷 경로도 X-Homehub-Key 가드를 받는다', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_API_KEY: API_KEY, HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  assert.equal((await s.get('/api/ipad/charge')).status, 401);
  assert.equal((await s.post('/api/ipad/battery', { level: 85 })).status, 401);
  assert.equal((await s.post('/api/ipad/charge', { action: 'off' })).status, 401);
  assert.equal((await s.get('/api/ipad/charge/history')).status, 401);
  assert.equal((await s.get('/api/ipad/charge', { 'X-Homehub-Key': RELAY_KEY })).status, 401, '릴레이 키로는 화면 API를 못 연다');

  const header = { 'X-Homehub-Key': API_KEY };
  assert.equal((await s.get('/api/ipad/charge', header)).status, 200);
  assert.equal((await s.post('/api/ipad/battery', { level: 85 }, header)).status, 200);
});

test('영속화 — 배터리·이력·바꾼 기준이 서버 재시작 뒤에도 남는다', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = await startTestServer({ dataDir: dir, env: { HOMEHUB_RELAY_KEY: RELAY_KEY } });
  await first.post('/api/ipad/battery', { level: 82 });
  await first.post('/api/ipad/charge', { offAt: 75 });
  await first.close({ cleanup: false });

  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(saved.charge.battery.level, 82);
  assert.equal(saved.charge.offAt, 75);
  assert.equal(saved.charge.history.length, 1);

  const second = await startTestServer({ dataDir: dir, env: { HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => second.close({ cleanup: true }));
  const charge = await second.get('/api/ipad/charge');
  assert.equal(charge.body.level, 82);
  assert.equal(charge.body.offAt, 75, '저장한 기준이 환경변수 기본값보다 우선한다');
  assert.equal(charge.body.history.length >= 1, true);
});
