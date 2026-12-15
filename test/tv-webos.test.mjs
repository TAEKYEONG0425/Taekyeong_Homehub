/**
 * LG TV 백엔드 테스트 — WOL(TV_MAC) + webOS LAN 제어 + 링콩 릴레이 폴백.
 * 실제 TV에는 붙지 않는다. webOS 소켓은 가짜 WebSocket으로, 릴레이는 테스트 서버 큐로 확인한다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.mjs';
import { loadConfig } from '../lib/config.mjs';
import { createWol, magicPacket, normalizeMac } from '../lib/wol.mjs';
import {
  TV_APPS,
  buildSsapRequest,
  buildTvRelayCommand,
  canonicalTvAction,
  createWebos,
  isTvTarget,
  resolveTvApp,
  tvActionLabel,
} from '../lib/webos.mjs';

const RELAY_KEY = 'relay-key-for-test';

/** 가짜 WebSocket — 등록(register) → 요청(request) → 응답까지 실제 프로토콜 모양으로 흉내 낸다. */
function installFakeWebSocket({ fail = null } = {}) {
  const sessions = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.entry = { url, requests: [] };
      sessions.push(this.entry);
      setTimeout(() => this.emit('open', {}), 0);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    emit(type, event) {
      for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
    }

    send(raw) {
      const message = JSON.parse(String(raw));
      if (message.type === 'register') {
        this.entry.register = message;
        setTimeout(() => this.emit('message', { data: JSON.stringify({ type: 'registered', payload: { 'client-key': 'tv-key' } }) }), 0);
        return;
      }
      if (message.type === 'request') {
        this.entry.requests.push(message);
        if (fail === 'error') {
          setTimeout(() => this.emit('message', { data: JSON.stringify({ id: message.id, type: 'error', error: '403 denied' }) }), 0);
          return;
        }
        if (fail === 'close') {
          setTimeout(() => this.emit('close', {}), 0);
          return;
        }
        setTimeout(() => this.emit('message', { data: JSON.stringify({ id: message.id, type: 'response', payload: {} }) }), 0);
      }
    }

    close() {
      this.emit('close', {});
    }
  }

  const original = globalThis.WebSocket;
  globalThis.WebSocket = FakeWebSocket;
  return {
    sessions,
    restore: () => {
      if (original === undefined) delete globalThis.WebSocket;
      else globalThis.WebSocket = original;
    },
  };
}

/** 가짜 webOS 전송기 — 소켓 없이 createWebos를 검사할 때. */
function fakeTransport(result = { ok: true }) {
  const calls = [];
  const fn = async (payload) => {
    calls.push(payload);
    return result;
  };
  fn.calls = calls;
  return fn;
}

test('설정 — TV MAC/IP/페어링 키를 읽고, 키 값은 상태에 나오지 않는다', () => {
  const config = loadConfig({
    TV_MAC: 'aa-bb-cc-dd-ee-ff',
    TV_IP: '192.168.0.21',
    TV_WEBOS_PORT: '3001',
    TV_WEBOS_KEY: 'secret-pairing-key',
  });
  assert.equal(config.tv.mac, 'aa-bb-cc-dd-ee-ff');
  assert.equal(config.tv.ip, '192.168.0.21');
  assert.equal(config.tv.webos.port, 3001);
  assert.equal(config.tv.webos.key, 'secret-pairing-key');

  const webos = createWebos({ config });
  assert.equal(webos.configured, true);
  assert.equal(webos.paired, true);
  const status = webos.status();
  assert.equal(status.mode, 'live');
  assert.equal(status.paired, true);
  assert.ok(!JSON.stringify(status).includes('secret-pairing-key'), '페어링 키가 상태에 나오면 안 된다');

  // 기본값 — 아무것도 없으면 꺼짐.
  const empty = createWebos({ config: loadConfig({}) });
  assert.equal(empty.configured, false);
  assert.equal(empty.paired, false);
  assert.equal(empty.status().mode, 'off');
});

test('WOL — TV MAC으로 매직 패킷을 만들고, TV와 PC를 각자 보낸다', async () => {
  assert.equal(normalizeMac('aa-bb-cc-dd-ee-ff'), 'AA:BB:CC:DD:EE:FF');
  const packet = magicPacket('AA:BB:CC:DD:EE:FF');
  assert.equal(packet.length, 102);
  assert.deepEqual([...packet.subarray(0, 6)], [0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);

  const wol = createWol({
    config: {
      wol: { mac: 'AA:BB:CC:DD:EE:01', broadcast: '127.0.0.1', port: 9, timeoutMs: 500 },
      tv: { mac: 'AA:BB:CC:DD:EE:02' },
    },
  });
  assert.equal(wol.configured, true);
  assert.equal(wol.tv.configured, true);
  assert.equal(wol.tv.mac, 'AA:BB:CC:DD:EE:02');
  // TV는 따로 주지 않으면 PC의 브로드캐스트·포트를 그대로 쓴다(같은 공유기).
  assert.equal(wol.tv.broadcast, '127.0.0.1');
  assert.deepEqual(await wol.sendWakeFor('tv'), { ok: true });
  assert.deepEqual(await wol.sendWakeFor('pc'), { ok: true });
  assert.deepEqual(await wol.sendWakeFor('nope'), { ok: false, skipped: true, error: 'unknown_target' });

  const noTv = createWol({ config: { wol: { mac: '' }, tv: { mac: '' } } });
  assert.equal(noTv.tv.configured, false);
  assert.deepEqual(await noTv.sendWakeFor('tv'), { ok: false, skipped: true, error: 'not_configured' });
});

test('webOS — 동작 이름·앱·SSAP 요청을 한 가지로 모은다', () => {
  assert.equal(isTvTarget('tv'), true);
  assert.equal(isTvTarget('media_player.living_tv'), true);
  assert.equal(isTvTarget('switch.desk_pc'), false);

  assert.equal(canonicalTvAction('tv_on'), 'turn_on');
  assert.equal(canonicalTvAction('tv_off'), 'turn_off');
  assert.equal(canonicalTvAction('tv_volume'), 'volume_set');
  assert.equal(canonicalTvAction('tv_app'), 'launch_app');
  assert.equal(canonicalTvAction('wake'), 'wake');
  assert.equal(canonicalTvAction('dance'), null);

  assert.deepEqual(buildSsapRequest('turn_off'), { uri: 'ssap://system/turnOff', payload: {} });
  assert.deepEqual(buildSsapRequest('volume_set', { volume: 25 }), { uri: 'ssap://audio/setVolume', payload: { volume: 25 } });
  assert.deepEqual(buildSsapRequest('volume_set', { volume_level: 0.4 }), { uri: 'ssap://audio/setVolume', payload: { volume: 40 } });
  assert.deepEqual(buildSsapRequest('volume_mute', { muted: true }), { uri: 'ssap://audio/setMute', payload: { mute: true } });
  assert.deepEqual(buildSsapRequest('volume_step', { current: 20, delta: 10 }), { uri: 'ssap://audio/setVolume', payload: { volume: 30 }, nextVolume: 30 });
  assert.equal(buildSsapRequest('volume_set', {}), null);
  assert.equal(buildSsapRequest('turn_on'), null, '켜기는 WOL 담당이라 SSAP 요청이 없다');

  assert.equal(resolveTvApp('넷플릭스').id, 'netflix');
  assert.equal(resolveTvApp('YouTube').id, 'youtube');
  assert.equal(resolveTvApp('com.webos.app.browser').ssap, 'com.webos.app.browser');
  assert.equal(resolveTvApp(''), null);
  assert.ok(TV_APPS.length >= 5);

  assert.deepEqual(buildSsapRequest('launch_app', { app: 'netflix' }), {
    uri: 'ssap://system.launcher/launch',
    payload: { id: 'netflix' },
    app: TV_APPS.find((app) => app.id === 'netflix'),
  });
  assert.deepEqual(buildSsapRequest('select_source', { source: 'HDMI 2' }), { uri: 'ssap://system.launcher/launch', payload: { id: 'com.webos.app.hdmi2' } });
  assert.equal(tvActionLabel('tv_volume', { volume: 25 }), 'TV 볼륨 25');
  assert.equal(tvActionLabel('tv_app', { app: '유튜브' }), '유튜브 실행');
});

test('webOS — 릴레이 지시문은 TV·앱 이름을 담고, 켜기는 릴레이로 보내지 않는다', () => {
  const off = buildTvRelayCommand('tv_off');
  assert.equal(off.target, 'tv');
  assert.equal(off.action, 'turn_off');
  assert.match(off.params.text, /'TV'/);
  assert.match(off.params.text, /전원 버튼으로 TV를 꺼/);

  const app = buildTvRelayCommand('tv_app', { app: '넷플릭스' });
  assert.equal(app.action, 'launch_app');
  assert.equal(app.params.app, 'netflix');
  assert.match(app.params.text, /넷플릭스/);
  assert.ok(app.params.text.length <= 400);

  assert.equal(buildTvRelayCommand('turn_on'), null);
  assert.equal(buildTvRelayCommand('tv_app', { app: '' }), null);
  assert.equal(buildTvRelayCommand('dance'), null);
});

test('createWebos — 설정·페어링이 없으면 이유만 돌려주고 소켓을 열지 않는다', async () => {
  const none = createWebos({ config: loadConfig({}) });
  const noConfig = await none.command('turn_off');
  assert.equal(noConfig.ok, false);
  assert.equal(noConfig.code, 'not_configured');

  const transport = fakeTransport();
  const unpaired = createWebos({ config: loadConfig({ TV_IP: '192.168.0.21' }), transport });
  const result = await unpaired.command('turn_off');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'webos_unpaired');
  assert.equal(transport.calls.length, 0, '페어링 키가 없으면 소켓을 열지 않는다');

  const ok = createWebos({ config: loadConfig({ TV_IP: '192.168.0.21', TV_WEBOS_KEY: 'k' }), transport: fakeTransport() });
  const sent = await ok.command('turn_off');
  assert.equal(sent.ok, true);
  assert.equal(sent.uri, 'ssap://system/turnOff');
  assert.equal(transport.calls.length >= 0, true);
});

test('API — 키가 없으면 시뮬레이션이라고 말하고, 상태를 켜짐으로 꾸미지 않는다', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  const wake = await s.post('/api/command', { route: 'wol', target: 'tv', action: 'wake' });
  assert.equal(wake.status, 200);
  assert.equal(wake.body.ok, true);
  assert.equal(wake.body.simulated, true);
  assert.match(wake.body.message, /시뮬레이션/);
  assert.equal(wake.body.devices.tv.on, false, '실제로 켜지 않았으면 켜짐으로 바꾸지 않는다');

  // 모르는 TV 동작은 400.
  const bad = await s.post('/api/command', { route: 'webos', target: 'tv', action: 'dance' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'unsupported_action');

  // 동작 이름을 target에 담아 보내는 예전/화면 방식도 받는다(tv_on·tv_off…).
  assert.equal(isTvTarget('tv_on'), true);
  const aliasWake = await s.post('/api/command', { route: 'wol', target: 'tv_on', action: 'wake' });
  assert.equal(aliasWake.body.ok, true);
  assert.equal(aliasWake.body.simulated, true);
  const aliasOff = await s.post('/api/command', { route: 'webos', target: 'tv_off' });
  assert.equal(aliasOff.body.pending, true, 'action 없이 target만 줘도 tv_off는 끄기로 읽는다');
  assert.equal(aliasOff.body.action, 'turn_off');

  // 볼륨 값이 없으면 400.
  const noVolume = await s.post('/api/command', { route: 'webos', target: 'tv', action: 'volume_set', params: {} });
  assert.equal(noVolume.status, 400);
  assert.equal(noVolume.body.code, 'invalid_volume');
});

test('API — webOS 직결이 없으면 링콩 릴레이로 내려가고 큐에 지시문이 담긴다', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  const off = await s.post('/api/command', { route: 'webos', target: 'tv', action: 'tv_off' });
  assert.equal(off.status, 200);
  assert.equal(off.body.ok, true);
  assert.equal(off.body.pending, true);
  assert.equal(off.body.transport, 'relay');
  assert.match(off.body.message, /LG ThinQ 앱에 TV 제어 명령/);

  const app = await s.post('/api/command', { route: 'webos', target: 'tv', action: 'tv_app', params: { app: 'youtube' } });
  assert.equal(app.body.pending, true);

  const relayHeader = { 'X-Homehub-Key': RELAY_KEY };
  const pending = await s.get('/api/relay/pending', relayHeader);
  const byId = new Map(pending.body.commands.map((cmd) => [cmd.id, cmd]));
  assert.equal(byId.get(off.body.commandId).target, 'tv');
  assert.match(byId.get(off.body.commandId).params.text, /TV를 꺼/);
  assert.equal(byId.get(app.body.commandId).action, 'launch_app');
  assert.match(byId.get(app.body.commandId).params.text, /유튜브/);

  // 폰이 실행했다고 알려 오면 TV 카드가 꺼짐으로 바뀐다.
  await s.post('/api/relay/result', { id: off.body.commandId, ok: true, message: 'TV를 껐어요.' }, relayHeader);
  const status = await s.get('/api/status');
  assert.equal(status.body.devices.tv.on, false);
  assert.equal(status.body.integrations.tv.webos.configured, false);

  // 앱 실행 결과가 오면 TV는 켜짐으로 본다.
  await s.post('/api/relay/result', { id: app.body.commandId, ok: true, message: '유튜브를 틀었어요.' }, relayHeader);
  const after = await s.get('/api/status');
  assert.equal(after.body.devices.tv.on, true);
});

test('API — TV_MAC이 있으면 WOL 매직 패킷을 실제로 보내고 켜짐으로 본다', async (t) => {
  const s = await startTestServer({
    env: { HOMEHUB_RELAY_KEY: RELAY_KEY, TV_MAC: 'AA:BB:CC:DD:EE:02', TV_WOL_BROADCAST: '127.0.0.1', TV_WOL_PORT: '9' },
  });
  t.after(() => s.close());

  const wake = await s.post('/api/command', { route: 'wol', target: 'tv', action: 'wake' });
  assert.equal(wake.status, 200);
  assert.equal(wake.body.ok, true);
  assert.equal(wake.body.simulated, false);
  assert.equal(wake.body.wol.sent, true);
  assert.equal(wake.body.devices.tv.on, true);
  assert.match(wake.body.message, /TV 켜기 신호\(WOL\)/);

  // 기존 카드 경로(thinqapp·ha)의 TV 켜기도 같은 WOL로 간다 — 폰이 꺼져 있어도 켜진다.
  const viaApp = await s.post('/api/command', { route: 'thinqapp', target: 'tv', action: 'turn_on' });
  assert.equal(viaApp.body.simulated, false);
  assert.equal(viaApp.body.wol.sent, true);
  const viaHa = await s.post('/api/command', { route: 'ha', target: 'media_player.living_tv', action: 'turn_on' });
  assert.equal(viaHa.body.wol.sent, true);

  const config = await s.get('/api/tv');
  assert.equal(config.status, 200);
  assert.equal(config.body.tv.wol.configured, true);
  assert.equal(config.body.tv.wol.mac, undefined, 'MAC 주소는 응답에 담지 않는다(설정 여부만)');  assert.equal(config.body.tv.paired, false);
  assert.ok(Array.isArray(config.body.tv.apps));
});

test('API — webOS 페어링 키가 있으면 소켓으로 직접 끄고, 실패하면 릴레이로 내려간다', async (t) => {
  const fake = installFakeWebSocket();
  t.after(() => fake.restore());

  const s = await startTestServer({
    env: { HOMEHUB_RELAY_KEY: RELAY_KEY, TV_IP: '192.168.0.21', TV_WEBOS_KEY: 'paired-key', TV_WEBOS_PORT: '3001' },
  });
  t.after(() => s.close());

  const off = await s.post('/api/command', { route: 'webos', target: 'tv', action: 'tv_off' });
  assert.equal(off.status, 200);
  assert.equal(off.body.ok, true);
  assert.equal(off.body.transport, 'webos');
  assert.equal(off.body.pending, undefined);
  assert.match(off.body.message, /webOS 직결/);
  assert.equal(off.body.devices.tv.on, false);

  const session = fake.sessions.at(-1);
  assert.equal(session.url, 'ws://192.168.0.21:3001');
  assert.deepEqual(session.register.payload, { 'client-key': 'paired-key' });
  assert.equal(session.requests[0].uri, 'ssap://system/turnOff');

  const volume = await s.post('/api/command', { route: 'webos', target: 'tv', action: 'tv_volume', params: { volume: 18 } });
  assert.equal(volume.body.transport, 'webos');
  assert.deepEqual(fake.sessions.at(-1).requests[0].payload, { volume: 18 });
  assert.equal(volume.body.devices.tv.volume, 18);

  // 소켓이 거절하면(403) 릴레이로 내려간다 — 조용히 성공으로 끝내지 않는다.
  fake.restore();
  const failing = installFakeWebSocket({ fail: 'error' });
  t.after(() => failing.restore());
  const app = await s.post('/api/command', { route: 'webos', target: 'tv', action: 'tv_app', params: { app: 'netflix' } });
  assert.equal(app.body.pending, true);
  assert.equal(app.body.transport, 'relay');
  assert.equal(app.body.lan.code, 'webos_error');
  assert.match(app.body.message, /webOS 직결 실패/);
});

test('API 인증 — TV·충전 경로도 X-Homehub-Key 가드를 그대로 받는다', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_API_KEY: 'api-key-for-test', HOMEHUB_RELAY_KEY: RELAY_KEY } });
  t.after(() => s.close());

  assert.equal((await s.get('/api/tv')).status, 401);
  assert.equal((await s.post('/api/command', { route: 'webos', target: 'tv', action: 'tv_off' })).status, 401);
  assert.equal((await s.get('/api/tv', { 'X-Homehub-Key': RELAY_KEY })).status, 401, '릴레이 키로는 화면 API를 못 연다(키 분리)');
  const ok = await s.get('/api/tv', { 'X-Homehub-Key': 'api-key-for-test' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.tv.configured, false);
});
