/**
 * 시간 예약(루틴) — 도래 판정·중복 실행 방지·안전 규칙·REST CRUD·음성 파싱.
 *
 * 시각에 기대는 시험은 서버의 `now`를 직접 바꿔서 본다(createApp({ now })).
 * helpers.startTestServer는 진짜 시계를 쓰므로 CRUD·영속화에만 쓴다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { createApp } from '../lib/app.mjs';
import {
  addRoutine,
  buildRoutine,
  clockInfo,
  dueOccurrence,
  normalizeRoutines,
  nextRunAt,
  normalizeDays,
  normalizeTime,
  repeatText,
} from '../lib/routines.mjs';
import { parseVoice, parseRoutine, routineTimeOf } from '../lib/voice-parser.mjs';
import { startTestServer, tempDir } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

const TZ = 'Asia/Seoul';
const at = (stamp) => Date.parse(`${stamp}+09:00`);

/** 시계를 마음대로 돌리는 앱. 시각에 기대는 시험은 이걸 쓴다. */
function clockedApp(startStamp, { env = {} } = {}) {
  const dir = tempDir();
  const clock = { value: at(startStamp) };
  const config = loadConfig({
    ...env,
    HOMEHUB_DATA_DIR: dir,
    HOMEHUB_STATE_FILE: path.join(dir, 'state.json'),
    WEATHER_LIVE: '0',
  });
  const app = createApp({ config, now: () => clock.value });
  return { app, clock, dir, config };
}

/* ------------------------------------------------------------ 도래 판정 */

test('예약 — 매일 예약은 그 분에 한 번만 실행되고 다음 날 다시 실행된다', async (t) => {
  const { app, clock, dir } = clockedApp('2026-12-10T07:39:30');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const added = app.routines.add({ route: 'thinqapp', target: 'tv', action: 'turn_on', type: 'daily', time: '07:40' });
  assert.equal(added.ok, true, added.message);
  assert.equal(added.item.name, 'TV 켜기');

  // 아직 7:39 — 실행하지 않는다.
  assert.equal((await app.routines.tick(clock.value)).ran, 0);
  assert.equal(app.state.relay.pending.length, 0);

  // 7:40 — 한 번 실행: ThinQ 앱 기기라 링콩 릴레이 큐에 들어간다.
  clock.value = at('2026-12-10T07:40:05');
  const first = await app.routines.tick(clock.value);
  assert.equal(first.ran, 1);
  assert.equal(first.runs[0].ok, true);
  assert.equal(app.state.relay.pending.length, 1);
  assert.equal(app.state.relay.pending[0].target, 'tv');
  assert.equal(app.state.relay.pending[0].action, 'turn_on');
  assert.equal(app.state.relay.pending[0].source, 'homehub');
  assert.match(app.state.relay.pending[0].params.text, /LG ThinQ/);

  const routine = app.state.routines[0];
  assert.equal(routine.lastRunKey, '2026-12-10 07:40');
  assert.equal(routine.runCount, 1);
  assert.equal(routine.lastResult.ok, true);
  assert.ok(routine.lastRunAt);

  // 같은 분에 한 번 더 확인해도 두 번 실행하지 않는다(중복 실행 방지).
  clock.value = at('2026-12-10T07:40:40');
  assert.equal((await app.routines.tick(clock.value)).ran, 0);
  assert.equal(app.state.relay.pending.length, 1);
  assert.equal(app.state.routines[0].runCount, 1);

  // 다음 날 같은 시각 — 다시 실행된다.
  clock.value = at('2026-12-11T07:40:10');
  assert.equal((await app.routines.tick(clock.value)).ran, 1);
  assert.equal(app.state.routines[0].lastRunKey, '2026-12-11 07:40');
  assert.equal(app.state.routines[0].runCount, 2);
});

test('예약 — 예약 시각을 놓친 채 한참 지나면 실행하지 않는다(오래된 예약이 몰려오지 않게)', async () => {
  const { app, clock, dir } = clockedApp('2026-12-10T06:00:00');
  try {
    app.routines.add({ route: 'thinqapp', target: 'vent', action: 'turn_off', type: 'daily', time: '07:00' });
    clock.value = at('2026-12-10T09:30:00');
    assert.equal((await app.routines.tick(clock.value)).ran, 0);
    assert.equal(app.state.relay.pending.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('예약 — 한 번만(once)은 실행 뒤 스스로 꺼진다', async () => {
  const { app, clock, dir } = clockedApp('2026-12-10T07:39:00');
  try {
    const added = app.routines.add({
      route: 'thinq',
      target: 'climate.living_aircon',
      action: 'turn_on',
      type: 'once',
      date: '2026-12-10',
      time: '07:40',
      params: { temperature: 24, mode: '냉방' },
    });
    assert.equal(added.ok, true, added.message);

    clock.value = at('2026-12-10T07:40:02');
    const run = await app.routines.tick(clock.value);
    assert.equal(run.ran, 1);
    assert.equal(run.runs[0].ok, true);
    // 공식 ThinQ 기기는 서버가 직접 실행한다(THINQ_TOKEN이 없으면 시뮬레이션 상태).
    assert.equal(app.state.devices.ac.on, true);
    assert.equal(app.state.devices.ac.temp, 24);
    assert.equal(app.state.routines[0].enabled, false);
    assert.match(app.state.routines[0].lastResult.message, /에어컨/);

    // 다음 날에는 실행하지 않는다.
    clock.value = at('2026-12-11T07:40:02');
    assert.equal((await app.routines.tick(clock.value)).ran, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('예약 — 요일별(weekdays)은 고른 요일에만 실행된다', async () => {
  const { app, clock, dir } = clockedApp('2026-12-10T06:00:00');
  try {
    const added = app.routines.add({
      route: 'thinqapp',
      target: 'heat.living',
      action: 'turn_on',
      type: 'weekdays',
      days: [1, 3, 5],
      time: '07:00',
    });
    assert.equal(added.ok, true, added.message);
    assert.deepEqual(added.item.days, [1, 3, 5]);

    // 2026-12-10은 목요일 — 실행하지 않는다.
    clock.value = at('2026-12-10T07:00:05');
    assert.equal((await app.routines.tick(clock.value)).ran, 0);
    // 2026-12-11 금요일 — 실행한다.
    clock.value = at('2026-12-11T07:00:05');
    assert.equal((await app.routines.tick(clock.value)).ran, 1);
    assert.equal(app.state.relay.pending[0].target, 'heat.living');
    // 2026-12-12 토요일 — 실행하지 않는다.
    clock.value = at('2026-12-12T07:00:05');
    assert.equal((await app.routines.tick(clock.value)).ran, 0);
    // 2026-12-14 월요일 — 실행한다.
    clock.value = at('2026-12-14T07:00:05');
    assert.equal((await app.routines.tick(clock.value)).ran, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('예약 — 자정을 넘긴 직후에도 어제의 예약 시각을 한 번 실행한다', async () => {
  const { app, clock, dir } = clockedApp('2026-12-10T23:58:00');
  try {
    app.routines.add({ route: 'thinqapp', target: 'light.living', action: 'turn_off', type: 'daily', time: '23:59' });
    clock.value = at('2026-12-11T00:00:20');
    const run = await app.routines.tick(clock.value);
    assert.equal(run.ran, 1);
    assert.equal(app.state.routines[0].lastRunKey, '2026-12-10 23:59');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('예약 — 시각·요일·다음 실행 계산이 홈허브 시간대(Asia/Seoul)를 따른다', () => {
  const info = clockInfo(at('2026-12-10T07:40:00'), TZ);
  assert.equal(info.stamp, '2026-12-10');
  assert.equal(info.weekday, 4); // 목요일
  assert.equal(info.secondOfDay, 7 * 3600 + 40 * 60);

  assert.equal(normalizeTime('7:4'), null);
  assert.equal(normalizeTime('07:04'), '07:04');
  assert.equal(normalizeTime('24:00'), null);
  assert.deepEqual(normalizeDays(['월', '수', 'mon', 3, '일']), [0, 1, 3]);
  assert.deepEqual(normalizeDays('1,2,3,4,5'), [1, 2, 3, 4, 5]);

  const daily = { type: 'daily', time: '07:40', enabled: true };
  assert.equal(nextRunAt(daily, at('2026-12-10T07:00:00'), { timeZone: TZ }), at('2026-12-10T07:40:00'));
  assert.equal(nextRunAt(daily, at('2026-12-10T08:00:00'), { timeZone: TZ }), at('2026-12-11T07:40:00'));
  assert.equal(nextRunAt({ ...daily, enabled: false }, at('2026-12-10T08:00:00'), { timeZone: TZ }), null);

  const weekend = { type: 'weekdays', days: [0, 6], time: '10:00', enabled: true };
  assert.equal(nextRunAt(weekend, at('2026-12-10T12:00:00'), { timeZone: TZ }), at('2026-12-12T10:00:00'));

  assert.equal(repeatText({ type: 'daily', time: '07:40' }), '매일 07:40');
  assert.equal(repeatText({ type: 'weekdays', days: [1, 2, 3, 4, 5], time: '07:00' }), '평일 07:00');
  assert.equal(repeatText({ type: 'weekdays', days: [0, 6], time: '10:00' }), '주말 10:00');
  assert.equal(repeatText({ type: 'weekdays', days: [1, 3, 5], time: '20:00' }), '월·수·금 20:00');
  assert.equal(repeatText({ type: 'once', date: '2026-12-11', time: '08:00' }), '2026-12-11 08:00 한 번');

  // 도래 판정은 lastRunKey가 같으면 다시 도래하지 않는다.
  const once = { type: 'once', date: '2026-12-11', time: '08:00', enabled: true, lastRunKey: '2026-12-11 08:00' };
  assert.equal(dueOccurrence(once, at('2026-12-11T08:00:10'), { timeZone: TZ }), null);

  // 이미 실행한 그 분은 '다음 실행'으로 치지 않는다 — 실행 직후 다음은 내일이다.
  const ranNow = { ...daily, lastRunKey: '2026-12-10 07:40' };
  assert.equal(nextRunAt(ranNow, at('2026-12-10T07:40:30'), { timeZone: TZ }), at('2026-12-11T07:40:00'));
});

/* ------------------------------------------------------------ 안전 규칙 */

test('예약 — 주방 가스밸브 열기는 만들 때도, 실행할 때도 막는다', async () => {
  const { app, clock, dir } = clockedApp('2026-12-10T07:00:00');
  try {
    const bad = app.routines.add({ route: 'thinqapp', target: 'gas', action: 'turn_on', type: 'daily', time: '07:30' });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'unsafe_action');
    assert.match(bad.message, /가스밸브/);
    assert.equal(app.state.routines.length, 0);

    // 닫기(잠그기)는 예약할 수 있다.
    const ok = app.routines.add({ route: 'thinqapp', target: 'gas', action: 'turn_off', type: 'daily', time: '23:00' });
    assert.equal(ok.ok, true, ok.message);

    // 저장 파일이 손으로 바뀌어도(검사 없이 들어온 예약) 실행 단계에서 다시 막는다.
    app.state.routines.push({
      id: 'rt_handmade',
      name: '가스 열기(손으로 넣음)',
      route: 'thinqapp',
      target: 'gas',
      action: 'turn_on',
      params: {},
      type: 'daily',
      date: null,
      time: '07:30',
      days: [],
      enabled: true,
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
      lastRunKey: null,
      lastRunAt: null,
      lastResult: null,
      runCount: 0,
    });
    clock.value = at('2026-12-10T07:30:05');
    const run = await app.routines.tick(clock.value);
    const blocked = run.runs.find((item) => item.id === 'rt_handmade');
    assert.equal(blocked.ok, false);
    assert.match(blocked.message, /가스밸브/);
    // 폰으로 가는 릴레이 큐에는 아무것도 들어가지 않는다.
    assert.equal(app.state.relay.pending.length, 0);
    assert.equal(app.state.routines.find((item) => item.id === 'rt_handmade').lastResult.ok, false);

    // 저장 파일을 다시 읽을 때도 가스밸브 열기 예약은 살아나지 않는다.
    const restored = normalizeRoutines([
      { id: 'rt_gas', name: '가스', route: 'thinqapp', target: 'gas', action: 'turn_on', type: 'daily', time: '07:30' },
    ]);
    assert.deepEqual(restored, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('예약 — 잘못된 입력은 이유와 함께 거부한다', () => {
  const now = at('2026-12-10T09:00:00');
  const opts = { now, timeZone: TZ };
  const base = { route: 'thinqapp', target: 'tv', action: 'turn_on', type: 'daily', time: '07:40' };

  assert.equal(buildRoutine({ ...base, time: '' }, opts).code, 'invalid_time');
  assert.equal(buildRoutine({ ...base, time: '25:00' }, opts).code, 'invalid_time');
  assert.equal(buildRoutine({ ...base, type: 'monthly' }, opts).code, 'invalid_type');
  assert.equal(buildRoutine({ ...base, type: 'once' }, opts).code, 'invalid_date');
  assert.equal(buildRoutine({ ...base, type: 'once', date: '2026-12-09' }, opts).code, 'past_time');
  assert.equal(buildRoutine({ ...base, type: 'weekdays', days: [] }, opts).code, 'invalid_days');
  assert.equal(buildRoutine({ ...base, route: 'ha' }, opts).code, 'invalid_route');
  assert.equal(buildRoutine({ ...base, target: '없는기기' }, opts).code, 'unknown_target');
  // 세탁기는 끄기만 — 켜기는 예약할 수 없다.
  assert.equal(buildRoutine({ route: 'thinq', target: 'sensor.living_washer', action: 'turn_on', type: 'daily', time: '07:00' }, opts).code, 'unsupported_action');
  // 에어컨 온도 맞추기인데 온도가 없다.
  assert.equal(buildRoutine({ route: 'thinq', target: 'climate.living_aircon', action: 'set_temperature', type: 'daily', time: '07:00' }, opts).code, 'missing_temperature');

  // 이름을 비우면 기기·동작 이름으로 채운다.
  assert.equal(buildRoutine({ ...base, target: 'light.living', action: 'turn_off' }, opts).item.name, '거실 조명 끄기');
  assert.equal(buildRoutine({ ...base, name: '  아침 티비  ' }, opts).item.name, '아침 티비');
});

test('예약 — 저장된 예약을 다시 읽어도 모양이 유지된다', () => {
  const saved = [
    { id: 'rt_1', name: '아침 티비', route: 'thinqapp', target: 'tv', action: 'turn_on', type: 'daily', time: '07:40', enabled: true, lastRunKey: '2026-12-10 07:40', runCount: 2 },
    { id: 'rt_2', name: '깨진 시각', route: 'thinqapp', target: 'tv', action: 'turn_on', type: 'daily', time: '7:40' },
    { id: 'rt_3', name: '이상한 경로', route: '../etc', target: 'tv', action: 'turn_on', type: 'daily', time: '07:40' },
    { id: 'rt_4', name: '주말 난방', route: 'thinqapp', target: 'heat.living', action: 'turn_on', type: 'weekdays', time: '09:00', days: [0, 6] },
  ];
  const list = normalizeRoutines(saved);
  assert.deepEqual(list.map((item) => item.id), ['rt_1', 'rt_4']);
  assert.equal(list[0].lastRunKey, '2026-12-10 07:40');
  assert.equal(list[1].days.length, 2);
});

test('예약 — 스케줄러는 start/stop으로 켜고 끈다', () => {
  const { app, dir } = clockedApp('2026-12-10T07:00:00');
  try {
    assert.equal(app.routines.running, false);
    const started = app.routines.start({ intervalMs: 5000 });
    assert.equal(started.ok, true);
    assert.equal(app.routines.running, true);
    app.routines.stop();
    assert.equal(app.routines.running, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------ REST */

test('REST — 예약 목록·추가·일시정지·삭제가 동작한다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const empty = await s.get('/api/routines');
  assert.equal(empty.status, 200);
  assert.equal(empty.body.ok, true);
  assert.deepEqual(empty.body.routines, []);
  assert.ok(Array.isArray(empty.body.targets) && empty.body.targets.length >= 17, '예약 대상 기기 목록이 비었다');
  assert.equal(empty.body.timezone, 'Asia/Seoul');
  const routes = new Set(empty.body.targets.map((item) => item.route));
  assert.ok(routes.has('thinq') && routes.has('thinqapp'));

  const created = await s.post('/api/routines', {
    route: 'thinqapp',
    target: 'light.living',
    action: 'turn_off',
    type: 'daily',
    time: '23:00',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.item.name, '거실 조명 끄기');
  assert.equal(created.body.item.repeatText, '매일 23:00');
  assert.equal(created.body.item.targetLabel, '거실 조명');
  assert.ok(created.body.item.nextRunAt);
  assert.equal(created.body.routines.length, 1);
  const id = created.body.item.id;

  const list = await s.get('/api/routines');
  assert.equal(list.body.routines.length, 1);
  assert.equal(list.body.routines[0].id, id);

  const paused = await s.post(`/api/routines/${id}`, { enabled: false });
  assert.equal(paused.status, 200);
  assert.equal(paused.body.item.enabled, false);

  const resumed = await s.patch(`/api/routines/${id}`, { enabled: true });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.item.enabled, true);

  const removed = await s.delete(`/api/routines/${id}`);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.routines, []);

  assert.equal((await s.patch('/api/routines/rt_nope', { enabled: false })).status, 404);
  assert.equal((await s.delete('/api/routines/rt_nope')).status, 404);

  // 가스밸브 열기는 REST에서도 400.
  const gas = await s.post('/api/routines', { route: 'thinqapp', target: 'gas', action: 'turn_on', type: 'daily', time: '07:00' });
  assert.equal(gas.status, 400);
  assert.equal(gas.body.code, 'unsafe_action');

  const badTime = await s.post('/api/routines', { route: 'thinqapp', target: 'tv', action: 'turn_on', type: 'daily', time: '7시' });
  assert.equal(badTime.status, 400);
  assert.equal(badTime.body.code, 'invalid_time');
});

test('REST — 예약 API도 다른 쓰기 API와 같은 보안 규칙(403·415·413)을 지킨다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const url = new URL(`${s.base}/api/routines`);
  const send = ({ method = 'POST', headers = {}, body = null }) => new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method,
      headers: {
        ...(payload ? { 'content-length': payload.length } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          parsed = null;
        }
        resolve({ status: res.statusCode, body: parsed, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (!payload) req.end();
    else req.end(payload);
  });

  const routine = { route: 'thinqapp', target: 'tv', action: 'turn_on', type: 'daily', time: '07:40' };

  const cross = await send({ headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: routine });
  assert.equal(cross.status, 403);
  assert.equal(cross.body.ok, false);

  const crossSite = await send({ headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, body: routine });
  assert.equal(crossSite.status, 403);

  const wrongType = await send({ headers: { 'content-type': 'text/plain' }, body: routine });
  assert.equal(wrongType.status, 415);

  const huge = await send({ headers: { 'content-type': 'application/json' }, body: { ...routine, name: 'x'.repeat(300 * 1024) } });
  assert.equal(huge.status, 413);

  const same = await send({ headers: { 'content-type': 'application/json', origin: s.base, 'sec-fetch-site': 'same-origin' }, body: routine });
  assert.equal(same.status, 201, JSON.stringify(same.body));
  assert.equal(same.headers['access-control-allow-origin'], s.base);

  // PATCH도 출처 검사를 받는다.
  const id = same.body.item.id;
  const patchCross = await send({ method: 'PATCH', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: { enabled: false } });
  assert.equal(patchCross.status, 403);
  const patched = await new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify({ enabled: false }));
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: `/api/routines/${id}`,
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'content-length': payload.length, 'sec-fetch-site': 'same-origin' },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(payload);
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.item.enabled, false);
});

test('REST — GET /api/status에도 예약 목록이 함께 온다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());
  await s.post('/api/routines', { route: 'thinq', target: 'sensor.living_washer', action: 'turn_off', type: 'daily', time: '22:00' });
  const status = await s.get('/api/status');
  assert.equal(status.status, 200);
  assert.ok(Array.isArray(status.body.routines));
  assert.equal(status.body.routines.length, 1);
  assert.equal(status.body.routines[0].targetLabel, '세탁기');
});

test('예약 — 서버를 다시 켜도 예약과 마지막 실행 열쇠가 남는다', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = await startTestServer({ dataDir: dir });
  const created = await first.post('/api/routines', { route: 'thinqapp', target: 'heat.bedroom1', action: 'turn_on', type: 'daily', time: '06:30' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.item.id;
  await first.patch(`/api/routines/${id}`, { enabled: false });
  await first.close();

  const second = await startTestServer({ dataDir: dir });
  t.after(() => second.close());
  const list = await second.get('/api/routines');
  assert.equal(list.body.routines.length, 1);
  assert.equal(list.body.routines[0].id, id);
  assert.equal(list.body.routines[0].enabled, false);
  assert.equal(list.body.routines[0].targetLabel, '침실1 난방');
});

test('스케줄러 — 같은 분에 두 번 실행된 기록이 저장 파일에 남아 재시작 뒤에도 반복되지 않는다', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { HOMEHUB_DATA_DIR: dir, HOMEHUB_STATE_FILE: path.join(dir, 'state.json'), WEATHER_LIVE: '0', HOMEHUB_ROUTINE_TICK_MS: '30000' };

  const clockA = at('2026-12-10T07:40:10');
  const a = createApp({ config: loadConfig(env), now: () => clockA });
  a.routines.add({ route: 'thinqapp', target: 'tv', action: 'turn_off', type: 'daily', time: '07:40' });
  assert.equal((await a.routines.tick(clockA)).ran, 1);

  // 서버를 다시 켠 셈 — 같은 상태 파일로 새 앱을 만들고 같은 분에 한 번 더 확인한다.
  const b = createApp({ config: loadConfig(env), now: () => clockA });
  assert.equal(b.state.routines.length, 1);
  assert.equal(b.state.routines[0].lastRunKey, '2026-12-10 07:40');
  assert.equal((await b.routines.tick(clockA)).ran, 0);
});

/* ------------------------------------------------------------ 음성 */

test('음성 — 시간·반복·기기·동작을 한 문장에서 읽어 예약으로 만든다', () => {
  const now = at('2026-12-10T09:00:00');
  const opts = { nowMs: now, timeZone: TZ };

  const daily = parseVoice('매일 아침 7시 40분에 티비 켜줘 예약', opts);
  assert.equal(daily.ok, true);
  assert.deepEqual(daily.intents, ['routine.add']);
  assert.deepEqual(daily.commands[0].params, {
    route: 'thinqapp',
    target: 'tv',
    action: 'turn_on',
    params: {},
    type: 'daily',
    time: '07:40',
  });

  const night = parseVoice('밤 11시에 거실 불 꺼줘 예약', opts);
  assert.equal(night.commands[0].params.time, '23:00');
  assert.equal(night.commands[0].params.target, 'light.living');
  assert.equal(night.commands[0].params.action, 'turn_off');
  assert.equal(night.commands[0].params.type, 'daily');

  const tomorrow = parseVoice('내일 오전 8시에 거실 에어컨 켜줘 예약', opts);
  assert.equal(tomorrow.commands[0].params.type, 'once');
  assert.equal(tomorrow.commands[0].params.date, '2026-12-11');
  assert.equal(tomorrow.commands[0].params.time, '08:00');
  assert.equal(tomorrow.commands[0].params.route, 'thinq');
  assert.equal(tomorrow.commands[0].params.target, 'climate.living_aircon');

  const weekday = parseVoice('평일 아침 7시에 난방 켜줘 예약', opts);
  assert.equal(weekday.commands[0].params.type, 'weekdays');
  assert.deepEqual(weekday.commands[0].params.days, [1, 2, 3, 4, 5]);
  assert.equal(weekday.commands[0].params.target, 'heat.living');

  const weekly = parseVoice('매주 월수금 저녁 8시에 세대 환기시스템 꺼줘 예약', opts);
  assert.deepEqual(weekly.commands[0].params.days, [1, 3, 5]);
  assert.equal(weekly.commands[0].params.time, '20:00');

  const gas = parseVoice('매일 7시 30분에 주방 가스밸브 잠가줘 예약', opts);
  assert.equal(gas.commands[0].params.target, 'gas');
  assert.equal(gas.commands[0].params.action, 'turn_off');

  // 예약이 아닌 말은 그대로 다른 명령으로 간다.
  assert.equal(parseVoice('거실 불 꺼', opts).commands[0].route, 'thinqapp');
  assert.equal(parseVoice('분유 120ml 먹였어', opts).commands[0].route, 'timer');
  assert.equal(parseRoutine('거실 불 꺼', opts), null);

  // 시각 읽기 — 오전/오후/밤/자정.
  assert.equal(routineTimeOf('오전 12시에 불 꺼줘'), '00:00');
  assert.equal(routineTimeOf('오후 12시에 불 꺼줘'), '12:00');
  assert.equal(routineTimeOf('밤 12시에 불 꺼줘'), '00:00');
  assert.equal(routineTimeOf('오후 8시 30분에 불 꺼줘'), '20:30');
  assert.equal(routineTimeOf('07:05에 불 꺼줘'), '07:05');
});

test('음성 — 말로 만든 예약이 /api/voice로 실제 등록된다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const light = await s.post('/api/voice', { text: '밤 11시에 거실 불 꺼줘 예약' });
  assert.equal(light.status, 200);
  assert.equal(light.body.ok, true, JSON.stringify(light.body));
  assert.equal(light.body.handled, true);
  assert.match(light.body.speech || light.body.message, /예약/);
  assert.equal(light.body.routines.length, 1);

  const items = (await s.get('/api/routines')).body.routines;
  assert.equal(items.length, 1);
  assert.equal(items[0].route, 'thinqapp');
  assert.equal(items[0].target, 'light.living');
  assert.equal(items[0].action, 'turn_off');
  assert.equal(items[0].time, '23:00');
  assert.equal(items[0].type, 'daily');
  assert.equal(items[0].repeatText, '매일 23:00');

  const heat = await s.post('/api/voice', { text: '평일 아침 7시에 난방 켜줘 예약' });
  assert.equal(heat.body.ok, true, JSON.stringify(heat.body));
  const list = (await s.get('/api/routines')).body.routines;
  assert.equal(list.length, 2);
  const weekday = list.find((item) => item.target === 'heat.living');
  assert.equal(weekday.type, 'weekdays');
  assert.deepEqual(weekday.days, [1, 2, 3, 4, 5]);

  // 가스밸브 열기 예약은 말로 해도 만들어지지 않는다.
  const gas = await s.post('/api/voice', { text: '매일 7시에 주방 가스밸브 열어줘 예약' });
  assert.equal(gas.body.ok, false);
  assert.match(gas.body.message || gas.body.speech, /가스밸브/);
  assert.equal((await s.get('/api/routines')).body.routines.length, 2);
});

/* ------------------------------------------------------------ 화면 */

test('화면 — 제어판에 시간 예약 섹션이 있고 앱이 그 목록을 그린다', () => {
  const html = read('index.html');
  const appjs = read('app.js');
  for (const id of ['routines', 'routines-status', 'routines-badge', 'routine-form', 'routine-device', 'routine-action', 'routine-time', 'routine-repeat', 'routine-days', 'routine-list', 'routine-save']) {
    assert.ok(html.includes(`id="${id}"`), `index.html에 #${id}가 없습니다.`);
  }
  assert.ok(html.includes('⏰ 시간 예약(루틴)'));
  assert.ok(html.includes('data-act="routine:add"'));
  assert.ok(appjs.includes("routines: '/api/routines'"));
  assert.ok(appjs.includes('function renderRoutines'));
  assert.ok(appjs.includes('function loadRoutines'));
});
