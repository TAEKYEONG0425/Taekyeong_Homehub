import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.mjs';

test('GET /api/status — docs/API.md 계약 필드를 모두 준다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const { status, body } = await s.get('/api/status');
  assert.equal(status, 200);
  assert.equal(body.ok, true);

  for (const key of ['light', 'tv', 'ac', 'washer', 'pc', 'car']) {
    assert.ok(body.devices[key], `devices.${key} 없음`);
  }
  assert.equal(typeof body.devices.light.on, 'boolean');
  assert.equal(typeof body.devices.light.brightness, 'number');
  assert.equal(typeof body.devices.tv.volume, 'number');
  assert.ok(['idle', 'running', 'paused', 'done'].includes(body.devices.washer.status));
  assert.ok(['off', 'booting', 'online'].includes(body.devices.pc.status));
  assert.equal(typeof body.devices.car.locked, 'boolean');

  for (const agent of ['homebrain', 'imaju', 'nocktown']) {
    assert.equal(typeof body.agents[agent].online, 'boolean');
  }

  assert.equal(typeof body.weather.place, 'string');
  assert.equal(typeof body.weather.temp, 'number');
  assert.ok(['clear', 'partly', 'cloudy', 'rain', 'snow'].includes(body.weather.icon));

  assert.ok(Array.isArray(body.office.messages));
  assert.equal(body.timers.length, 5);
  assert.ok(body.timersById.feeding);
  assert.equal(typeof body.mascot.text, 'string');
  assert.ok(body.mascot.text.length > 0);
  assert.ok(body.integrations);
  assert.equal(body.integrations.ha.mode, 'simulation');
});

test('GET /api/weather — 환경변수·기본값·캐시', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const plain = await s.get('/api/weather');
  assert.equal(plain.status, 200);
  assert.equal(plain.body.ok, true);
  assert.equal(plain.body.place, '대구');
  assert.equal(plain.body.icon, 'clear');

  const custom = await startTestServer({
    env: {
      WEATHER_PLACE: '부산',
      WEATHER_TEMP: '7',
      WEATHER_COND: '흐림',
      WEATHER_ICON: 'cloudy',
      WEATHER_DUST: '나쁨',
      WEATHER_HIGH: '10',
      WEATHER_LOW: '1',
    },
  });
  t.after(() => custom.close());
  const res = await custom.get('/api/weather');
  assert.deepEqual(
    { place: res.body.place, temp: res.body.temp, cond: res.body.cond, icon: res.body.icon, dust: res.body.dust, high: res.body.high, low: res.body.low },
    { place: '부산', temp: 7, cond: '흐림', icon: 'cloudy', dust: '나쁨', high: 10, low: 1 },
  );
});

test('GET /api/office, GET /api/mascot', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const office = await s.get('/api/office');
  assert.equal(office.status, 200);
  assert.ok(Array.isArray(office.body.messages));
  assert.equal(office.body.source, 'local');

  const mascot = await s.get('/api/mascot');
  assert.equal(mascot.status, 200);
  assert.ok(mascot.body.mascot.text);
  assert.ok(Array.isArray(mascot.body.alerts));
  assert.equal(typeof mascot.body.pendingRelayCount, 'number');
});

test('GET /api/config — 비밀값 없이 연동 상태만 알려 준다', async (t) => {
  const s = await startTestServer({
    env: { HA_URL: 'http://ha.local:8123', HA_TOKEN: 'secret-token', NORR_ROOM: 'secret-room', NORR_KEY: 'secret-key' },
  });
  t.after(() => s.close());

  const { status, body } = await s.get('/api/config');
  assert.equal(status, 200);
  assert.equal(body.integrations.ha.configured, true);
  assert.equal(body.timers.length, 5);
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes('secret-token'));
  assert.ok(!raw.includes('secret-key'));
  assert.ok(!raw.includes('secret-room'));
});

test('정적 파일·CORS·모르는 경로', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const page = await fetch(`${s.base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') || '', /text\/html/);
  const html = await page.text();
  assert.match(html, /홈허브/);
  assert.match(html, /app\.js/);

  const css = await fetch(`${s.base}/style.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') || '', /text\/css/);

  const js = await fetch(`${s.base}/app.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type') || '', /javascript/);
  assert.match(await js.text(), /\/api\/status/);

  const mascot = await fetch(`${s.base}/assets/monchhichi.png`);
  assert.equal(mascot.status, 200);
  assert.match(mascot.headers.get('content-type') || '', /image\/png/);

  const options = await fetch(`${s.base}/api/status`, { method: 'OPTIONS' });
  assert.equal(options.status, 204);
  // 와일드카드는 더 이상 내보내지 않는다. Origin이 없으면 CORS 헤더도 없다.
  assert.equal(options.headers.get('access-control-allow-origin'), null);

  const sameOrigin = await fetch(`${s.base}/api/status`, {
    method: 'OPTIONS',
    headers: { origin: s.base, 'access-control-request-method': 'POST' },
  });
  assert.equal(sameOrigin.status, 204);
  assert.equal(sameOrigin.headers.get('access-control-allow-origin'), s.base);

  const missing = await s.get('/api/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.ok, false);

  const traversal = await fetch(`${s.base}/..%2F..%2Fpackage.json`);
  assert.equal(traversal.status, 404);

  // 서버 코드·상태 파일은 정적으로 노출하지 않는다.
  for (const pathname of ['/server.mjs', '/lib/app.mjs', '/package.json', '/data/state.json', '/docs/API.md']) {
    const res = await fetch(`${s.base}${pathname}`);
    assert.equal(res.status, 404, `${pathname}가 노출됨`);
  }

  const invalid = await fetch(`${s.base}/api/command`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not json',
  });
  assert.equal(invalid.status, 400);
});
