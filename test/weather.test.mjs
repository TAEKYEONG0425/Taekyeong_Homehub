/**
 * 날씨 — 대구 실시간(Open-Meteo) 기온·하늘·최저/최고·미세먼지.
 * 외부 통신은 fetchImpl로 바꿔 끼워 인터넷 없이 확인한다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer } from './helpers.mjs';
import { conditionForCode, gradeForDust } from '../lib/weather.mjs';

function forecastBody({ temp = 7.4, code = 3, high = 9.6, low = 1.2 } = {}) {
  return {
    current: { temperature_2m: temp, weather_code: code, time: '2026-12-10T02:00' },
    daily: { temperature_2m_max: [high], temperature_2m_min: [low] },
  };
}

function airBody({ pm10 = 42, pm25 = 18 } = {}) {
  return { current: { pm10, pm2_5: pm25, time: '2026-12-10T02:00' } };
}

/** 주소에 따라 예보/대기질 응답을 갈라 주는 가짜 fetch. calls에 요청 주소가 쌓인다. */
function fakeFetch({ forecast = () => forecastBody(), air = () => airBody() } = {}) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    const body = String(url).includes('air-quality') ? air() : forecast();
    if (body instanceof Error) throw body;
    return { ok: true, async json() { return body; } };
  };
  impl.calls = calls;
  return impl;
}

test('날씨 — WMO 코드와 미세먼지 등급 계산', () => {
  assert.deepEqual(conditionForCode(0), { cond: '맑음', icon: 'clear' });
  assert.deepEqual(conditionForCode(2), { cond: '구름 조금', icon: 'partly' });
  assert.deepEqual(conditionForCode(3), { cond: '흐림', icon: 'cloudy' });
  assert.deepEqual(conditionForCode(63), { cond: '비', icon: 'rain' });
  assert.deepEqual(conditionForCode(73), { cond: '눈', icon: 'snow' });
  assert.deepEqual(conditionForCode(999), { cond: '맑음', icon: 'clear' });

  assert.deepEqual(gradeForDust(20, 10), { dust: '좋음', pm10Grade: '좋음', pm25Grade: '좋음' });
  // 둘 중 더 나쁜 쪽이 오늘의 등급.
  assert.deepEqual(gradeForDust(25, 20), { dust: '보통', pm10Grade: '좋음', pm25Grade: '보통' });
  assert.deepEqual(gradeForDust(100, 18), { dust: '나쁨', pm10Grade: '나쁨', pm25Grade: '보통' });
  assert.deepEqual(gradeForDust(160, 90), { dust: '매우나쁨', pm10Grade: '매우나쁨', pm25Grade: '매우나쁨' });
  assert.equal(gradeForDust(null, null).dust, null);
});

test('GET /api/weather — 실시간 예보·대기질을 받아 대기 화면 모양으로 준다', async (t) => {
  const fetchImpl = fakeFetch();
  const s = await startTestServer({ env: { WEATHER_LIVE: '1' }, fetchImpl });
  t.after(() => s.close());

  const res = await s.get('/api/weather');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.place, '대구');
  assert.equal(res.body.temp, 7.4);
  assert.equal(res.body.cond, '흐림');
  assert.equal(res.body.icon, 'cloudy');
  assert.equal(res.body.high, 9.6);
  assert.equal(res.body.low, 1.2);
  assert.equal(res.body.pm10, 42);
  assert.equal(res.body.pm25, 18);
  assert.equal(res.body.dust, '보통');
  assert.equal(res.body.pm10Grade, '보통');
  assert.equal(res.body.pm25Grade, '보통');
  assert.equal(res.body.source, 'live');
  assert.equal(res.body.stale, false);

  // 기본 좌표는 대구 신암동(35.887, 128.626).
  assert.equal(fetchImpl.calls.length, 2);
  assert.ok(fetchImpl.calls.some((u) => u.includes('latitude=35.887') && u.includes('longitude=128.626')));
  assert.ok(fetchImpl.calls.some((u) => u.includes('air-quality')));
  assert.ok(fetchImpl.calls.some((u) => u.includes('pm10')));
});

test('GET /api/weather — 15~30분 캐시로 외부 호출을 아낀다', async (t) => {
  const fetchImpl = fakeFetch();
  const s = await startTestServer({ env: { WEATHER_LIVE: '1', WEATHER_CACHE_TTL_MINUTES: '20' }, fetchImpl });
  t.after(() => s.close());

  await s.get('/api/weather');
  await s.get('/api/weather');
  await s.get('/api/weather');
  assert.equal(fetchImpl.calls.length, 2, '캐시가 살아 있으면 다시 부르지 않는다');

  // refresh=1은 캐시를 건너뛰고 새로 받는다.
  const refreshed = await s.get('/api/weather?refresh=1');
  assert.equal(refreshed.status, 200);
  assert.equal(fetchImpl.calls.length, 4);
});

test('GET /api/weather — 통신이 실패해도 마지막 값을 그대로 보여 준다', async (t) => {
  let fail = false;
  const fetchImpl = fakeFetch({
    forecast: () => (fail ? new Error('offline') : forecastBody({ temp: 3.3, code: 61 })),
    air: () => (fail ? new Error('offline') : airBody({ pm10: 90, pm25: 40 })),
  });
  const s = await startTestServer({ env: { WEATHER_LIVE: '1' }, fetchImpl });
  t.after(() => s.close());

  const first = await s.get('/api/weather');
  assert.equal(first.body.temp, 3.3);
  assert.equal(first.body.cond, '비');
  assert.equal(first.body.dust, '나쁨');

  fail = true;
  const second = await s.get('/api/weather?refresh=1');
  assert.equal(second.status, 200, '통신 실패로 화면이 깨지면 안 된다');
  assert.equal(second.body.ok, true);
  assert.equal(second.body.temp, 3.3);
  assert.equal(second.body.cond, '비');
  assert.equal(second.body.dust, '나쁨');
  assert.equal(second.body.stale, true);
});

test('GET /api/weather — 대기질만 실패하면 기온은 새 값, 미세먼지는 이전 값', async (t) => {
  let airFails = false;
  const fetchImpl = fakeFetch({
    forecast: () => forecastBody({ temp: 5 }),
    air: () => (airFails ? new Error('air down') : airBody({ pm10: 20, pm25: 8 })),
  });
  const s = await startTestServer({ env: { WEATHER_LIVE: '1' }, fetchImpl });
  t.after(() => s.close());

  await s.get('/api/weather');
  airFails = true;
  const res = await s.get('/api/weather?refresh=1');
  assert.equal(res.body.temp, 5);
  assert.equal(res.body.dust, '좋음');
});

test('GET /api/weather — 값을 직접 지정하면 외부 통신을 하지 않는다', async (t) => {
  const fetchImpl = fakeFetch();
  const s = await startTestServer({
    env: { WEATHER_LIVE: '1', WEATHER_TEMP: '7', WEATHER_COND: '흐림', WEATHER_DUST: '나쁨' },
    fetchImpl,
  });
  t.after(() => s.close());

  const res = await s.get('/api/weather');
  assert.equal(res.body.temp, 7);
  assert.equal(res.body.cond, '흐림');
  assert.equal(res.body.dust, '나쁨');
  assert.equal(res.body.source, 'env');
  assert.equal(fetchImpl.calls.length, 0);
});

test('GET /api/standby — 대기 화면 응답에 날씨가 함께 온다', async (t) => {
  const fetchImpl = fakeFetch();
  const s = await startTestServer({ env: { WEATHER_LIVE: '1' }, fetchImpl });
  t.after(() => s.close());

  const standby = await s.get('/api/standby');
  assert.equal(standby.status, 200);
  assert.equal(standby.body.weather.temp, 7.4);
  assert.equal(standby.body.weather.dust, '보통');

  const status = await s.get('/api/status');
  assert.equal(status.body.weather.temp, 7.4);
  assert.equal(status.body.standby.weather.icon, 'cloudy');
});

test('날씨 — 받아 온 값을 data/weather.json(0600)에 남겨 재시작 뒤에도 보여 준다', async (t) => {
  const fetchImpl = fakeFetch({ forecast: () => forecastBody({ temp: -1.5, code: 71 }) });
  const s = await startTestServer({ env: { WEATHER_LIVE: '1' }, fetchImpl });
  t.after(() => s.close());

  const first = await s.get('/api/weather');
  assert.equal(first.body.cond, '눈');

  const file = path.join(s.dataDir, 'weather.json');
  assert.equal(fs.existsSync(file), true);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }

  // 같은 폴더로 서버를 다시 띄우면(통신 없이) 캐시 파일 값을 그대로 쓴다.
  await s.close({ cleanup: false });
  const again = await startTestServer({ env: { WEATHER_LIVE: '0' }, dataDir: s.dataDir });
  t.after(() => again.close());
  const res = await again.get('/api/weather');
  assert.equal(res.body.temp, -1.5);
  assert.equal(res.body.cond, '눈');
  assert.equal(res.body.source, 'live', '파일에 남은 실시간 값을 그대로 쓴다');
  fs.rmSync(s.dataDir, { recursive: true, force: true });
});
