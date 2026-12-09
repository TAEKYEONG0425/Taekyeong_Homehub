/**
 * ThinQ 세부 제어·남은 시간·완료 알림·전력량 테스트.
 *
 * - 에어컨: 현재/목표 온도, ±1도·직접 설정, 운전 모드(냉방·제습·송풍·자동), 바람 세기
 * - 세탁기·건조기·식기세척기·스타일러: 운전 상태·코스·남은 시간, '작동 중 → 끝' 완료 이벤트
 * - 냉장고: 냉장·냉동 현재/목표 온도, 칸별 온도 조절, 문 열림
 * - 전력 사용량: 지원 기기만 표시, 미지원 모델은 조용히 숨김
 * - 음성: "거실 에어컨 24도로", "안방 에어컨 제습으로", "세탁기 얼마나 남았어?",
 *   "건조기 끝났어?", "냉장고 몇 도야?" 등이 실제 기기 제어·조회로 이어진다
 * - 화면: 완료 배너 + 알림음 + 한국어 TTS 연결
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestServer } from './helpers.mjs';
import { loadConfig } from '../lib/config.mjs';
import {
  AC_WIND_LABELS,
  acJobMode,
  acWindMode,
  courseLabel,
  createThinq,
  describeState,
  doorStates,
  fridgeLocation,
  summarizeState,
} from '../lib/thinq.mjs';
import { parseVoice } from '../lib/voice-parser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const TOKEN = 'thinqpat_detail_do_not_leak_0002';

const AC_LIVING = 'ac-living-0101';
const AC_BED = 'ac-bed-0102';
const WASHER = 'washer-0201';
const DRYER = 'dryer-0202';
const DISH = 'dish-0203';
const STYLER = 'styler-0204';
const FRIDGE = 'fridge-0301';

const DEVICES = [
  { deviceId: AC_LIVING, deviceInfo: { deviceType: 'DEVICE_AIR_CONDITIONER', modelName: 'RAC_056905_WW', alias: '거실에어컨', reportable: true } },
  { deviceId: AC_BED, deviceInfo: { deviceType: 'DEVICE_AIR_CONDITIONER', modelName: 'RAC_056905_WW', alias: '안방에어컨', reportable: true } },
  { deviceId: WASHER, deviceInfo: { deviceType: 'DEVICE_WASHER', modelName: 'F_V7_Y___W', alias: '세탁기', reportable: true } },
  { deviceId: DRYER, deviceInfo: { deviceType: 'DEVICE_DRYER', modelName: 'RC90V9_WW', alias: '건조기', reportable: true } },
  { deviceId: DISH, deviceInfo: { deviceType: 'DEVICE_DISH_WASHER', modelName: 'D141110', alias: '식기세척기', reportable: true } },
  { deviceId: STYLER, deviceInfo: { deviceType: 'DEVICE_STYLER', modelName: 'S3MFS', alias: '스타일러', reportable: true } },
  { deviceId: FRIDGE, deviceInfo: { deviceType: 'DEVICE_REFRIGERATOR', modelName: '2BUS2SO43PFWC', alias: '냉장고', reportable: true } },
];

function baseStates() {
  return {
    [AC_LIVING]: {
      runState: { currentState: 'NORMAL' },
      operation: { airConOperationMode: 'POWER_ON' },
      airConJobMode: { currentJobMode: 'COOL' },
      temperature: { currentTemperature: 26.5, targetTemperature: 24, unit: 'C' },
      airFlow: { windStrength: 'MID' },
      airQualitySensor: { humidity: 48, PM10: 12 },
    },
    [AC_BED]: {
      runState: { currentState: 'NORMAL' },
      operation: { airConOperationMode: 'POWER_OFF' },
      airConJobMode: { currentJobMode: 'AIR_DRY' },
      temperature: { currentTemperature: 25, targetTemperature: 23, unit: 'C' },
      airFlow: { windStrength: 'LOW' },
    },
    [WASHER]: [{
      runState: { currentState: 'RUNNING' },
      remoteControlEnable: { remoteControlEnabled: true },
      jobMode: { currentJobMode: 'NORMAL' },
      timer: { remainHour: 1, remainMinute: 12, totalHour: 1, totalMinute: 30 },
      doorStatus: { doorState: 'CLOSE' },
    }],
    [DRYER]: [{
      runState: { currentState: 'RUNNING' },
      course: { currentCourse: 'HOT_AIR' },
      timer: { remainHour: 0, remainMinute: 28 },
    }],
    [DISH]: {
      runState: { currentState: 'POWER_OFF' },
      doorStatus: { doorState: 'OPEN' },
      timer: { remainHour: 0, remainMinute: 0 },
    },
    [STYLER]: [{
      runState: { currentState: 'REFRESHING' },
      timer: { remainHour: 0, remainMinute: 45 },
    }],
    [FRIDGE]: {
      temperature: [
        { locationName: 'FRIDGE', currentTemperature: 2.5, targetTemperature: 3, unit: 'C' },
        { locationName: 'FREEZER', currentTemperature: -18.5, targetTemperature: -18, unit: 'C' },
      ],
      doorStatus: [{ locationName: 'MAIN', doorState: 'CLOSE' }],
    },
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/**
 * LG ThinQ API 흉내. `states`는 값 또는 함수(호출 횟수)일 수 있어
 * 두 번째 폴링에서 운전이 끝난 상황을 만들 수 있다.
 */
function makeFetch({ devices = DEVICES, states = baseStates(), energy = {}, onControl = null } = {}) {
  const calls = [];
  const stateCalls = new Map();
  const impl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const headers = {};
    for (const [k, v] of Object.entries(init.headers || {})) headers[String(k).toLowerCase()] = v;
    calls.push({
      url: parsed.pathname + parsed.search,
      path: parsed.pathname,
      search: parsed.searchParams,
      method: String(init.method || 'GET').toUpperCase(),
      headers,
      body: init.body ? JSON.parse(String(init.body)) : null,
    });

    if (parsed.pathname === '/devices') return jsonResponse({ response: devices });

    const energyMatch = /^\/devices\/energy\/([^/]+)\/(profile|usage)$/.exec(parsed.pathname);
    if (energyMatch) {
      const id = decodeURIComponent(energyMatch[1]);
      const config = energy[id];
      if (!config) return jsonResponse({ resultCode: '1221', result: { message: 'Not supported product' } });
      if (energyMatch[2] === 'profile') return jsonResponse({ resultCode: '0000', result: { property: ['energyUsage'] } });
      const period = parsed.searchParams.get('period');
      const value = period === 'MONTHLY' ? config.monthly : config.daily;
      if (!Number.isFinite(value)) return jsonResponse({ resultCode: '0000', result: { dataList: [] } });
      return jsonResponse({ resultCode: '0000', result: { dataList: [{ energyUsage: value }] } });
    }

    const match = /^\/devices\/([^/]+)\/(state|profile|control)$/.exec(parsed.pathname);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (match[2] === 'state') {
        const index = (stateCalls.get(id) || 0) + 1;
        stateCalls.set(id, index);
        let state = states[id];
        if (typeof state === 'function') state = state(index);
        if (!state) return jsonResponse({ error: { code: '1222', message: 'Not connected device' } }, 416);
        return jsonResponse({ response: state });
      }
      if (match[2] === 'profile') return jsonResponse({ response: { property: {} } });
      if (onControl) return onControl(id, init.body ? JSON.parse(String(init.body)) : null);
      return jsonResponse({ response: {} });
    }
    return jsonResponse({ error: { code: '404', message: 'not found' } }, 404);
  };
  impl.calls = calls;
  return impl;
}

function adapter(fetchImpl, env = {}) {
  const config = loadConfig({
    HOMEHUB_DATA_DIR: fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'homehub-detail-')),
    WEATHER_LIVE: '0',
    THINQ_TOKEN: TOKEN,
    ...env,
  });
  return createThinq({ config, fetchImpl });
}

/* ------------------------------------------------------------------ 단위 */

test('세부 — 에어컨 요약: 현재·목표 온도, 모드, 바람 세기', () => {
  const summary = summarizeState('DEVICE_AIR_CONDITIONER', baseStates()[AC_LIVING]);
  assert.equal(summary.powered, true);
  assert.equal(summary.mode, 'COOL');
  assert.equal(summary.currentTemp, 26.5);
  assert.equal(summary.targetTemp, 24);
  assert.equal(summary.wind, 'MID');
  assert.equal(summary.windLabel, '중');
  assert.equal(summary.humidity, 48);
  assert.equal(describeState('DEVICE_AIR_CONDITIONER', summary), '켜짐 24°C · 현재 26.5°C');
});

test('세부 — 모드·바람 값 변환과 범위', () => {
  assert.equal(acJobMode('냉방'), 'COOL');
  assert.equal(acJobMode('제습'), 'AIR_DRY');
  assert.equal(acJobMode('DRY'), 'AIR_DRY');
  assert.equal(acJobMode('송풍'), 'FAN');
  assert.equal(acJobMode('자동'), 'AUTO');
  assert.equal(acJobMode('없는모드'), null);
  assert.equal(acWindMode('약'), 'LOW');
  assert.equal(acWindMode('중간'), null);
  assert.equal(acWindMode('강'), 'HIGH');
  assert.equal(acWindMode('HIGH'), 'HIGH');
  assert.equal(AC_WIND_LABELS.HIGH, '강');
  assert.equal(fridgeLocation('냉동실'), 'FREEZER');
  assert.equal(fridgeLocation('냉장실'), 'FRIDGE');
  assert.equal(fridgeLocation('김치칸'), null);
});

test('세부 — 세탁기·건조기·식기세척기·스타일러 요약(코스·남은 시간·문)', () => {
  const states = baseStates();
  const washer = summarizeState('DEVICE_WASHER', states[WASHER]);
  assert.equal(washer.running, true);
  assert.equal(washer.remainMinutes, 72);
  assert.equal(washer.totalMinutes, 90);
  assert.equal(washer.course, 'NORMAL');
  assert.equal(washer.courseLabel, '표준');
  assert.equal(washer.door, 'CLOSE');
  assert.match(describeState('DEVICE_WASHER', washer), /작동 중 · 1시간 12분 남음/);

  const dryer = summarizeState('DEVICE_DRYER', states[DRYER]);
  assert.equal(dryer.courseLabel, '열풍 건조');
  assert.equal(dryer.remainMinutes, 28);
  assert.equal(describeState('DEVICE_DRYER', dryer), '작동 중 · 28분 남음');

  const dish = summarizeState('DEVICE_DISH_WASHER', states[DISH]);
  assert.equal(dish.doorOpen, true);
  assert.equal(describeState('DEVICE_DISH_WASHER', dish), '꺼짐 · 문 열림');

  const styler = summarizeState('DEVICE_STYLER', states[STYLER]);
  assert.equal(styler.running, true);
  assert.equal(styler.remainMinutes, 45);

  assert.equal(courseLabel('UNKNOWN_COURSE'), 'UNKNOWN_COURSE');
  assert.deepEqual(doorStates({ doorStatus: 'OPEN' }), []);
  assert.deepEqual(doorStates({ doorState: 'OPEN' })[0], { location: null, state: 'OPEN' });
});

test('세부 — 냉장고 요약: 냉장·냉동 현재/목표 온도와 문 열림', () => {
  const fridge = summarizeState('DEVICE_REFRIGERATOR', baseStates()[FRIDGE]);
  assert.equal(fridge.fridgeTemp, 3);
  assert.equal(fridge.freezerTemp, -18);
  assert.equal(fridge.fridgeCurrent, 2.5);
  assert.equal(fridge.freezerCurrent, -18.5);
  assert.equal(fridge.doorOpen, false);
  assert.equal(describeState('DEVICE_REFRIGERATOR', fridge), '냉장 3° · 냉동 -18°');

  const open = summarizeState('DEVICE_REFRIGERATOR', {
    temperature: baseStates()[FRIDGE].temperature,
    doorStatus: [{ locationName: 'MAIN', doorState: 'OPEN' }],
  });
  assert.equal(open.doorOpen, true);
  assert.match(describeState('DEVICE_REFRIGERATOR', open), /문 열림/);

  // 현재 온도가 temperatureInUnits로만 오는 모델도 읽는다.
  const unitsOnly = summarizeState('DEVICE_REFRIGERATOR', {
    temperature: [
      { locationName: 'FRIDGE', targetTemperature: 3 },
      { locationName: 'FREEZER', targetTemperature: -18 },
    ],
    temperatureInUnits: [
      { locationName: 'FRIDGE', currentTemperatureC: 2 },
      { locationName: 'FREEZER', currentTemperatureC: -19 },
    ],
  });
  assert.equal(unitsOnly.fridgeCurrent, 2);
  assert.equal(unitsOnly.freezerCurrent, -19);
});

test('세부 — 에어컨 온도·모드·바람 제어 본문', async () => {
  const fetchImpl = makeFetch();
  const thinq = adapter(fetchImpl);

  const temp = await thinq.setTemperature(AC_LIVING, 23);
  assert.equal(temp.ok, true);
  assert.equal(temp.targetTemp, 23);
  const tempCall = fetchImpl.calls.filter((c) => c.path === `/devices/${AC_LIVING}/control`).pop();
  assert.deepEqual(tempCall.body, { temperature: { targetTemperature: 23 } });

  assert.equal((await thinq.setTemperature(AC_LIVING, 17)).code, 'invalid_payload');
  assert.equal((await thinq.setTemperature(AC_LIVING, 31)).code, 'invalid_payload');
  assert.equal((await thinq.setTemperature(WASHER, 24)).code, 'unsupported_feature');

  const mode = await thinq.setJobMode(AC_LIVING, '제습');
  assert.equal(mode.ok, true);
  assert.equal(mode.mode, 'AIR_DRY');
  const modeCall = fetchImpl.calls.filter((c) => c.path === `/devices/${AC_LIVING}/control`).pop();
  assert.deepEqual(modeCall.body, {
    airConJobMode: { currentJobMode: 'AIR_DRY' },
    operation: { airConOperationMode: 'POWER_ON' },
  });

  const wind = await thinq.setWindStrength(AC_LIVING, '강');
  assert.equal(wind.ok, true);
  assert.equal(wind.wind, 'HIGH');
  const windCall = fetchImpl.calls.filter((c) => c.path === `/devices/${AC_LIVING}/control`).pop();
  assert.deepEqual(windCall.body, { airFlow: { windStrength: 'HIGH' } });
  assert.equal((await thinq.setWindStrength(AC_LIVING, '터보')).code, 'invalid_payload');
});

test('세부 — 냉장고 칸별 온도는 배열 본문으로, 범위를 지킨다', async () => {
  const fetchImpl = makeFetch();
  const thinq = adapter(fetchImpl);

  const fridge = await thinq.setRefrigerationTemperature(FRIDGE, '냉장실', 4);
  assert.equal(fridge.ok, true);
  assert.equal(fridge.location, 'FRIDGE');
  const fridgeCall = fetchImpl.calls.filter((c) => c.path === `/devices/${FRIDGE}/control`).pop();
  assert.deepEqual(fridgeCall.body, { temperature: [{ locationName: 'FRIDGE', targetTemperature: 4 }] });

  const freezer = await thinq.setRefrigerationTemperature(FRIDGE, '냉동실', -20);
  assert.equal(freezer.ok, true);
  assert.deepEqual(
    fetchImpl.calls.filter((c) => c.path === `/devices/${FRIDGE}/control`).pop().body,
    { temperature: [{ locationName: 'FREEZER', targetTemperature: -20 }] },
  );

  assert.equal((await thinq.setRefrigerationTemperature(FRIDGE, '냉장실', 9)).code, 'invalid_payload');
  assert.equal((await thinq.setRefrigerationTemperature(FRIDGE, '냉동실', -5)).code, 'invalid_payload');
  assert.equal((await thinq.setRefrigerationTemperature(FRIDGE, '김치칸', 3)).code, 'invalid_payload');
  assert.equal((await thinq.setRefrigerationTemperature(AC_LIVING, '냉장실', 3)).code, 'unsupported_feature');
});

test('세부 — 제어 본문 검증은 배열도 허용 그룹만 통과시킨다', async () => {
  const fetchImpl = makeFetch();
  const thinq = adapter(fetchImpl);
  const bad = await thinq.control(FRIDGE, { hack: [{ a: 1 }] });
  assert.equal(bad.code, 'invalid_payload');
  const badArray = await thinq.control(FRIDGE, { temperature: [[1, 2]] });
  assert.equal(badArray.code, 'invalid_payload');
  const ok = await thinq.control(FRIDGE, { temperature: [{ locationName: 'FRIDGE', targetTemperature: 3 }] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.payload, { temperature: [{ locationName: 'FRIDGE', targetTemperature: 3 }] });
});

/* ---------------------------------------------------------------- 완료 알림 */

test('완료 — 작동 중이던 세탁기가 끝나면 한 번만 완료 이벤트를 남긴다', async () => {
  const states = baseStates();
  states[WASHER] = (index) => (index === 1
    ? [{ runState: { currentState: 'RUNNING' }, jobMode: { currentJobMode: 'NORMAL' }, timer: { remainHour: 0, remainMinute: 1 } }]
    : [{ runState: { currentState: 'END' }, jobMode: { currentJobMode: 'NORMAL' }, timer: { remainHour: 0, remainMinute: 0 } }]);
  const fetchImpl = makeFetch({ states });
  const thinq = adapter(fetchImpl);

  const first = await thinq.snapshot({ refresh: true });
  assert.equal(first.events.length, 0, '처음 폴링은 기준만 잡는다.');

  const second = await thinq.snapshot({ refresh: true });
  assert.equal(second.events.length, 1);
  const event = second.events[0];
  assert.equal(event.deviceId, WASHER);
  assert.equal(event.alias, '세탁기');
  assert.equal(event.kind, 'washer');
  assert.equal(event.message, '세탁기가 끝났어요!');
  assert.match(event.speech, /빨래를 꺼내/);
  assert.equal(second.devices.find((d) => d.deviceId === WASHER).summary.finished, true);

  const third = await thinq.snapshot({ refresh: true });
  assert.equal(third.events.length, 1, '같은 전환을 두 번 알리지 않는다.');
});

test('완료 — 건조기·식기세척기·스타일러 문구가 기기별로 다르다', async () => {
  const states = baseStates();
  states[DRYER] = (i) => [{ runState: { currentState: i === 1 ? 'DRYING' : 'END' } }];
  states[DISH] = { runState: { currentState: 'POWER_OFF' } };
  states[STYLER] = (i) => [{ runState: { currentState: i === 1 ? 'REFRESHING' : 'COMPLETE' } }];
  const thinq = adapter(makeFetch({ states }));
  await thinq.snapshot({ refresh: true });
  const snap = await thinq.snapshot({ refresh: true });
  const messages = snap.events.map((e) => e.message);
  assert.ok(messages.includes('건조기가 끝났어요!'));
  assert.ok(messages.includes('스타일러가 끝났어요!'));
  assert.ok(!messages.some((m) => m.includes('식기세척기')), '처음부터 꺼져 있던 기기는 알리지 않는다.');
});

test('완료 — 일시정지(PAUSED)로 돌아간 것은 완료로 알리지 않는다', async () => {
  const states = baseStates();
  states[WASHER] = (i) => [{ runState: { currentState: i === 1 ? 'RUNNING' : 'PAUSED' }, timer: { remainHour: 0, remainMinute: 20 } }];
  const thinq = adapter(makeFetch({ states }));
  await thinq.snapshot({ refresh: true });
  const snap = await thinq.snapshot({ refresh: true });
  assert.equal(snap.events.length, 0);
});

test('완료 — 연결이 끊긴 기기는 완료로 오인하지 않는다', async () => {
  const states = baseStates();
  states[WASHER] = (i) => (i === 1 ? [{ runState: { currentState: 'RUNNING' } }] : null);
  const thinq = adapter(makeFetch({ states }));
  await thinq.snapshot({ refresh: true });
  const snap = await thinq.snapshot({ refresh: true });
  assert.equal(snap.events.length, 0);
  assert.equal(snap.devices.find((d) => d.deviceId === WASHER).online, false);
});

/* ------------------------------------------------------------------ 전력량 */

test('전력 — 지원 기기는 어제·이번 달 사용량을 kWh로 준다', async () => {
  const fetchImpl = makeFetch({ energy: { [WASHER]: { daily: 812.4, monthly: 12000 } } });
  const thinq = adapter(fetchImpl);
  const usage = await thinq.energy(WASHER);
  assert.equal(usage.ok, true);
  assert.equal(usage.yesterdayWh, 812.4);
  assert.equal(usage.yesterdayKwh, 0.81);
  assert.equal(usage.thisMonthKwh, 12);

  const usageCall = fetchImpl.calls.find((c) => c.path === `/devices/energy/${WASHER}/usage`);
  assert.equal(usageCall.search.get('property'), 'energyUsage');
  assert.match(usageCall.search.get('startDate'), /^\d{8}$/);
});

test('전력 — LG 실제 응답 모양(response.result)에서도 사용량을 읽는다', async () => {
  // 실제 LG 응답은 { messageId, timestamp, response: { resultCode, result: {...} } } 처럼 한 겹 더 들어간다.
  // 이 모양을 못 벗기면 지원하는 기기도 '미지원'으로 잘못 나온다(2026-12-10 실서버 확인).
  const fetchImpl = async (url) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === '/devices') return jsonResponse({ messageId: 'm', timestamp: 't', response: DEVICES });
    if (parsed.pathname === `/devices/energy/${WASHER}/profile`) {
      return jsonResponse({ messageId: 'm', timestamp: 't', response: { resultCode: '0000', result: { property: ['energyUsage'] } } });
    }
    if (parsed.pathname === `/devices/energy/${WASHER}/usage`) {
      const value = parsed.searchParams.get('period') === 'MONTHLY' ? 15000 : 900;
      return jsonResponse({ messageId: 'm', timestamp: 't', response: { resultCode: '0000', result: { dataList: [{ energyUsage: value }] } } });
    }
    return jsonResponse({}, 404);
  };
  const thinq = adapter(fetchImpl);
  const usage = await thinq.energy(WASHER);
  assert.equal(usage.ok, true);
  assert.equal(usage.yesterdayWh, 900);
  assert.equal(usage.yesterdayKwh, 0.9);
  assert.equal(usage.thisMonthKwh, 15);
});

test('전력 — 미지원 모델은 오류 없이 unsupported로 돌려준다', async () => {
  const thinq = adapter(makeFetch({ energy: {} }));
  const usage = await thinq.energy(DRYER);
  assert.equal(usage.ok, false);
  assert.equal(usage.code, 'unsupported_feature');
});

test('전력 — 토큰이 없으면 조회하지 않는다', async () => {
  let calls = 0;
  const thinq = adapter(async () => { calls += 1; return jsonResponse({}); }, { THINQ_TOKEN: '' });
  const usage = await thinq.energy(WASHER);
  assert.equal(usage.code, 'not_configured');
  assert.equal(calls, 0);
});

/* -------------------------------------------------------------------- HTTP */

test('HTTP — 온도·모드·바람·냉장고 온도 라우트가 LG로 나간다', async (t) => {
  const fetchImpl = makeFetch();
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl });
  t.after(() => s.close());

  const temp = await s.post(`/api/thinq/devices/${AC_LIVING}/temperature`, { temperature: 22 });
  assert.equal(temp.status, 200);
  assert.equal(temp.body.targetTemp, 22);
  assert.match(temp.body.message, /22도/);

  const badTemp = await s.post(`/api/thinq/devices/${AC_LIVING}/temperature`, { temperature: 40 });
  assert.equal(badTemp.status, 400);
  assert.equal(badTemp.body.code, 'invalid_payload');

  const mode = await s.post(`/api/thinq/devices/${AC_LIVING}/mode`, { mode: 'AIR_DRY' });
  assert.equal(mode.status, 200);
  assert.equal(mode.body.mode, 'AIR_DRY');
  assert.match(mode.body.message, /제습/);

  const wind = await s.post(`/api/thinq/devices/${AC_LIVING}/wind`, { wind: 'LOW' });
  assert.equal(wind.status, 200);
  assert.equal(wind.body.wind, 'LOW');

  const fridge = await s.post(`/api/thinq/devices/${FRIDGE}/refrigeration`, { location: '냉동실', temperature: -19 });
  assert.equal(fridge.status, 200);
  assert.equal(fridge.body.location, 'FREEZER');
  assert.deepEqual(
    fetchImpl.calls.filter((c) => c.path === `/devices/${FRIDGE}/control`).pop().body,
    { temperature: [{ locationName: 'FREEZER', targetTemperature: -19 }] },
  );

  const wrong = await s.post(`/api/thinq/devices/${WASHER}/mode`, { mode: 'COOL' });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.code, 'unsupported_feature');

  assert.ok(!JSON.stringify([temp.body, mode.body, wind.body, fridge.body]).includes(TOKEN));
});

test('HTTP — /api/thinq 응답에 상세 요약과 완료 이벤트가 함께 온다', async (t) => {
  const states = baseStates();
  states[WASHER] = (i) => [{ runState: { currentState: i <= 2 ? 'RUNNING' : 'END' }, jobMode: { currentJobMode: 'NORMAL' }, timer: { remainHour: 0, remainMinute: 3 } }];
  const fetchImpl = makeFetch({ states });
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl });
  t.after(() => s.close());

  const first = await s.get('/api/thinq?refresh=1');
  assert.equal(first.body.events.length, 0);
  const washerCard = first.body.cards.find((c) => c.alias === '세탁기');
  assert.equal(washerCard.summary.remainMinutes, 3);
  assert.equal(washerCard.summary.courseLabel, '표준');
  const acCard = first.body.cards.find((c) => c.alias === '거실에어컨');
  assert.equal(acCard.summary.wind, 'MID');
  assert.equal(acCard.summary.humidity, 48);
  const fridgeCard = first.body.cards.find((c) => c.alias === '냉장고');
  assert.equal(fridgeCard.summary.fridgeCurrent, 2.5);

  await s.get('/api/thinq?refresh=1');
  const third = await s.get('/api/thinq?refresh=1');
  const events = third.body.events;
  assert.equal(events.length, 1);
  assert.equal(events[0].message, '세탁기가 끝났어요!');

  const list = await s.get('/api/thinq/events');
  assert.equal(list.status, 200);
  assert.equal(list.body.events.length, 1);

  const after = await s.get('/api/thinq?refresh=1');
  assert.equal(after.body.events.length, 1, '이벤트는 계속 같은 id로 남는다.');
});

test('HTTP — /api/thinq/energy는 지원 기기만 주고 미지원은 숨긴다', async (t) => {
  const fetchImpl = makeFetch({ energy: { [WASHER]: { daily: 640, monthly: 4200 } } });
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl });
  t.after(() => s.close());

  const res = await s.get('/api/thinq/energy');
  assert.equal(res.status, 200);
  assert.equal(res.body.configured, true);
  assert.equal(res.body.devices.length, 1);
  assert.equal(res.body.devices[0].deviceId, WASHER);
  assert.equal(res.body.devices[0].yesterdayKwh, 0.64);
  assert.ok(res.body.unsupported.length >= 1);
  assert.ok(!res.body.unsupported.some((d) => d.deviceId === WASHER));
  assert.ok(!JSON.stringify(res.body).includes(TOKEN));

  const single = await s.get(`/api/thinq/devices/${WASHER}/energy`);
  assert.equal(single.status, 200);
  assert.equal(single.body.supported, true);

  const none = await s.get(`/api/thinq/devices/${DRYER}/energy`);
  assert.equal(none.status, 200);
  assert.equal(none.body.supported, false);
});

test('HTTP — 토큰이 없어도 에너지·이벤트 라우트는 조용히 빈 목록', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());
  const energy = await s.get('/api/thinq/energy');
  assert.equal(energy.status, 200);
  assert.equal(energy.body.configured, false);
  assert.deepEqual(energy.body.devices, []);
  const events = await s.get('/api/thinq/events');
  assert.equal(events.status, 200);
  assert.deepEqual(events.body.events, []);
});

/* ------------------------------------------------------------------ 음성 */

test('음성 — 에어컨 방·온도·모드·바람을 알아듣는다', () => {
  const cases = [
    ['거실 에어컨 24도로 맞춰 줘', 'climate.living_aircon', 'set_temperature', { temperature: 24 }],
    ['안방 에어컨 제습으로 틀어 줘', 'thinq.안방에어컨', 'turn_on', { mode: '제습' }],
    ['침실2 에어컨 송풍으로 해 줘', 'thinq.침실2에어컨', 'set_hvac_mode', { mode: '송풍' }],
  ];
  for (const [text, target, action, params] of cases) {
    const parsed = parseVoice(text);
    assert.equal(parsed.ok, true, text);
    assert.equal(parsed.commands[0].route, 'thinq', text);
    assert.equal(parsed.commands[0].target, target, text);
    assert.equal(parsed.commands[0].action, action, text);
    assert.deepEqual(parsed.commands[0].params, params, text);
  }

  const wind = parseVoice('거실 에어컨 바람 세게 해 줘');
  assert.equal(wind.commands[0].action, 'set_fan_mode');
  assert.equal(wind.commands[0].params.wind, '강');

  const step = parseVoice('에어컨 한 도 올려');
  assert.equal(step.commands[0].action, 'temperature_step');
  assert.equal(step.commands[0].params.delta, 1);
});

test('음성 — 세탁기·건조기·식기세척기·스타일러·냉장고를 알아듣는다', () => {
  const washer = parseVoice('세탁기 얼마나 남았어?');
  assert.equal(washer.commands[0].route, 'thinq');
  assert.equal(washer.commands[0].target, 'sensor.living_washer');
  assert.equal(washer.commands[0].action, 'query');

  const dryer = parseVoice('건조기 끝났어?');
  assert.equal(dryer.commands[0].target, 'sensor.living_dryer');
  assert.equal(dryer.commands[0].action, 'query');

  const dishwasher = parseVoice('식기세척기 상태 알려 줘');
  assert.equal(dishwasher.commands[0].target, 'sensor.living_dishwasher');

  const styler = parseVoice('스타일러 얼마나 남았어');
  assert.equal(styler.commands[0].target, 'sensor.living_styler');

  const fridge = parseVoice('냉장고 몇 도야?');
  assert.equal(fridge.commands[0].target, 'sensor.living_refrigerator');
  assert.equal(fridge.commands[0].action, 'query');

  const fridgeTemp = parseVoice('냉장실 3도로 해 줘');
  assert.equal(fridgeTemp.commands[0].action, 'set_fridge_temperature');
  assert.deepEqual(fridgeTemp.commands[0].params, { location: '냉장실', temperature: 3 });

  const freezer = parseVoice('냉동실 영하 19도로');
  assert.deepEqual(freezer.commands[0].params, { location: '냉동실', temperature: -19 });

  const energy = parseVoice('세탁기 전기 얼마나 썼어?');
  assert.equal(energy.commands[0].action, 'energy');
});

test('음성 — 말한 기기로 실제 제어·조회가 나간다(실기기 모드)', async (t) => {
  const fetchImpl = makeFetch({ energy: { [WASHER]: { daily: 500, monthly: 9000 } } });
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl });
  t.after(() => s.close());

  const voice = (text) => s.post('/api/voice', { text });

  const bed = await voice('안방 에어컨 제습으로 틀어 줘');
  assert.equal(bed.body.ok, true);
  const bedControl = fetchImpl.calls.filter((c) => c.path === `/devices/${AC_BED}/control`).pop();
  assert.deepEqual(bedControl.body, {
    airConJobMode: { currentJobMode: 'AIR_DRY' },
    operation: { airConOperationMode: 'POWER_ON' },
  });

  const temp = await voice('거실 에어컨 22도로 맞춰 줘');
  assert.equal(temp.body.ok, true);
  const tempControl = fetchImpl.calls.filter((c) => c.path === `/devices/${AC_LIVING}/control`).pop();
  assert.deepEqual(tempControl.body, { temperature: { targetTemperature: 22 } });

  const wind = await voice('거실 에어컨 바람 약하게');
  assert.equal(wind.body.ok, true);
  assert.deepEqual(
    fetchImpl.calls.filter((c) => c.path === `/devices/${AC_LIVING}/control`).pop().body,
    { airFlow: { windStrength: 'LOW' } },
  );

  const step = await voice('거실 에어컨 한 도 내려');
  assert.equal(step.body.ok, true);
  assert.match(step.body.results[0].message, /23도/);
  assert.deepEqual(
    fetchImpl.calls.filter((c) => c.path === `/devices/${AC_LIVING}/control`).pop().body,
    { temperature: { targetTemperature: 23 } },
  );

  const washer = await voice('세탁기 얼마나 남았어?');
  assert.equal(washer.body.ok, true);
  assert.match(washer.body.results[0].message, /작동 중/);
  assert.match(washer.body.results[0].message, /남음/);

  const dryer = await voice('건조기 끝났어?');
  assert.equal(dryer.body.ok, true);
  assert.match(dryer.body.results[0].message, /건조기/);

  const fridge = await voice('냉장실 4도로 해 줘');
  assert.equal(fridge.body.ok, true);
  assert.deepEqual(
    fetchImpl.calls.filter((c) => c.path === `/devices/${FRIDGE}/control`).pop().body,
    { temperature: [{ locationName: 'FRIDGE', targetTemperature: 4 }] },
  );

  const fridgeQuery = await voice('냉장고 몇 도야?');
  assert.match(fridgeQuery.body.results[0].message, /냉장 3°/);

  const energy = await voice('세탁기 전기 얼마나 썼어?');
  assert.equal(energy.body.ok, true);
  assert.match(energy.body.results[0].message, /0\.5kWh/);
});

test('음성 — 지원하지 않는 기기·값은 솔직하게 알린다', async (t) => {
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl: makeFetch() });
  t.after(() => s.close());

  const washerMode = await s.post('/api/command', {
    route: 'thinq', target: 'sensor.living_washer', action: 'set_hvac_mode', params: { mode: '냉방' },
  });
  assert.equal(washerMode.body.ok, false);
  assert.match(washerMode.body.message, /에어컨/);
});

/* ------------------------------------------------------------------ 화면 */

test('화면 — 완료 배너·알림음·TTS가 연결되어 있다', () => {
  const html = read('index.html');
  const appjs = read('app.js');
  const css = read('style.css');
  for (const id of ['thinq-banner', 'thinq-banner-title', 'thinq-banner-text', 'thinq-banner-close']) {
    assert.ok(html.includes(`id="${id}"`), `index.html에 #${id}가 없습니다.`);
  }
  assert.ok(html.includes('role="alert"'), '배너는 스크린리더 알림(role=alert)이어야 합니다.');
  assert.ok(html.includes('thinq-banner-icon'));
  assert.ok(appjs.includes('handleThinqEvents'));
  assert.ok(appjs.includes("case 'thinq:banner-close':"));
  assert.ok(appjs.includes('THINQ_SOUND.chime()'), '완료 알림음이 연결되어야 합니다.');
  assert.ok(appjs.includes('TTS.speak(event.speech'), '완료 음성 안내가 연결되어야 합니다.');
  assert.ok(appjs.includes('showThinqBanner'), '완료 배너 표시가 필요합니다.');
  assert.ok(appjs.includes("data-act=\"thinq:mode\""), '운전 모드 버튼이 필요합니다.');
  assert.ok(appjs.includes("data-act=\"thinq:wind\""), '바람 세기 버튼이 필요합니다.');
  assert.ok(appjs.includes("data-act=\"thinq:temp\""), '온도 ±1 버튼이 필요합니다.');
  assert.ok(appjs.includes("data-act=\"thinq:temp-set\""), '온도 직접 설정이 필요합니다.');
  assert.ok(appjs.includes("data-act=\"thinq:fridge\""), '냉장고 온도 조절이 필요합니다.');
  assert.ok(appjs.includes('data-remain-at'), '남은 시간 카운트다운이 필요합니다.');
  assert.ok(appjs.includes('renderThinqCountdowns'), '카운트다운 갱신이 필요합니다.');
  assert.ok(appjs.includes('loadThinqEnergy'), '전력 사용량 표시가 필요합니다.');
  assert.ok(appjs.includes("thinq: '/api/thinq'"));
  assert.ok(appjs.includes("thinqEnergy: '/api/thinq/energy'"));
  assert.ok(css.includes('.thinq-banner'), '배너 스타일이 필요합니다.');
  assert.ok(css.includes('.thinq-remain'), '남은 시간 스타일이 필요합니다.');
  assert.ok(css.includes('.thinq-step'), '온도 조절 스타일이 필요합니다.');
  assert.ok(css.includes('.thinq-chip[aria-pressed="true"]'), '선택된 모드·바람 표시가 필요합니다.');
});

test('화면 — 완료 이벤트는 10분 안 것만 처음 화면에서 울리고 두 번 울리지 않는다', async () => {
  const { createHarness } = await import('./helpers.mjs');
  const html = read('index.html');
  const { sandbox } = createHarness(html);
  const now = Date.now();
  const mine = sandbox.HomeHub;
  const events = [
    { id: 'w:1', deviceId: WASHER, alias: '세탁기', kind: 'washer', at: new Date(now - 60000).toISOString(), message: '세탁기가 끝났어요!', speech: '세탁기가 끝났어요.' },
    { id: 'w:0', deviceId: WASHER, alias: '세탁기', kind: 'washer', at: new Date(now - 3 * 3600000).toISOString(), message: '세탁기가 끝났어요!', speech: '세탁기가 끝났어요.' },
  ];
  const announced = mine.handleThinqEvents(events, { first: true });
  assert.equal(announced, 1, '처음 화면에서는 10분 안 알림만 울린다.');
  const banner = sandbox.document.getElementById('thinq-banner');
  assert.equal(banner.hidden, false);
  assert.equal(sandbox.document.getElementById('thinq-banner-title').textContent, '세탁기가 끝났어요!');
  assert.equal(mine.handleThinqEvents(events, { first: false }), 0, '같은 이벤트는 다시 울리지 않는다.');
});
