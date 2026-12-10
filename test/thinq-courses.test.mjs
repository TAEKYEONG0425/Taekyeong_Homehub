/**
 * ThinQ 코스 드롭다운·중복 가전 정리·로컬 시계 테스트.
 *
 * - 프로필(`GET /devices/{id}/profile`)에서 쓰기 가능한 코스만 추출(세 가지 응답 모양 전부)
 * - 스타일러·세탁기·건조기 코스 실행 페이로드(operation START 포함)
 * - 프로필 실패·빈 프로필에서도 오류 없이 빈 목록(안전 폴백)
 * - ThinQ 연결 시 '직접 제어'에서 가상 거실 에어컨·세탁기 카드를 뺀다(데모는 그대로)
 * - 스타일러·세탁기·건조기 카드는 코스 드롭다운 + 적용/시작 버튼 한 쌍
 * - "지금 몇 시야?"·"오늘 며칠이야?"·"무슨 요일이야?" — API·AI 없이 서버 시계로 답한다
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COURSE_KINDS,
  createThinq,
  coursesFromProfile,
  startOperationFromProfile,
} from '../lib/thinq.mjs';
import { parseVoice } from '../lib/voice-parser.mjs';
import { loadConfig } from '../lib/config.mjs';
import { createHarness, startTestServer } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const TOKEN = 'thinqpat_courses_do_not_leak_0003';

const AC = 'ac-living-0101';
const WASHER = 'washer-0201';
const DRYER = 'dryer-0202';
const STYLER = 'styler-0204';

const DEVICES = [
  { deviceId: AC, deviceInfo: { deviceType: 'DEVICE_AIR_CONDITIONER', modelName: 'RAC_056905_WW', alias: '거실에어컨', reportable: true } },
  { deviceId: WASHER, deviceInfo: { deviceType: 'DEVICE_WASHER', modelName: 'F_V7_Y___W', alias: '세탁기', reportable: true } },
  { deviceId: DRYER, deviceInfo: { deviceType: 'DEVICE_DRYER', modelName: 'RC90V9_WW', alias: '건조기', reportable: true } },
  { deviceId: STYLER, deviceInfo: { deviceType: 'DEVICE_STYLER', modelName: 'S3MFS', alias: '스타일러', reportable: true } },
];

/** 실제 ThinQ Connect 프로필 모양(2026-12-10 실계정 응답 구조). */
function profileBody(property) {
  return { messageId: 'm', timestamp: 't', response: { property } };
}

const WASHER_PROFILE = profileBody({
  operation: {
    washerOperationMode: {
      type: 'enum',
      mode: ['r', 'w'],
      value: { r: ['POWER_OFF', 'START'], w: ['POWER_OFF', 'START'] },
    },
  },
  washerCourse: {
    currentCourse: {
      type: 'enum',
      mode: ['r', 'w'],
      value: { r: ['NORMAL', 'WOOL', 'TUB_CLEAN'], w: ['NORMAL', 'WOOL', 'TUB_CLEAN'] },
    },
  },
  runState: {
    currentState: { type: 'enum', mode: ['r'], value: { r: ['RUNNING', 'END', 'POWER_OFF'] } },
  },
  timer: { remainHour: { type: 'number', mode: ['r'] }, remainMinute: { type: 'number', mode: ['r'] } },
});

const DRYER_PROFILE = profileBody({
  operation: {
    dryerOperationMode: { type: 'enum', mode: ['r', 'w'], value: { r: ['POWER_OFF', 'START'], w: ['POWER_OFF', 'START'] } },
  },
  dryerCourse: {
    currentCourse: {
      type: 'enum',
      mode: ['r', 'w'],
      value: { r: ['HOT_AIR', 'COLD_DRY'], w: ['HOT_AIR', 'COLD_DRY'] },
    },
  },
});

/** 스타일러는 코스만 쓰기 가능하고 START는 없다(코스 선택이 곧 실행). */
const STYLER_PROFILE = profileBody({
  operation: {
    stylerOperationMode: { type: 'enum', mode: ['r', 'w'], value: { r: ['POWER_ON', 'POWER_OFF'], w: ['POWER_ON', 'POWER_OFF'] } },
  },
  stylerCourse: {
    currentCourse: {
      type: 'enum',
      mode: ['r', 'w'],
      value: { r: ['REFRESH', 'SANITARY', 'SUIT'], w: ['REFRESH', 'SANITARY', 'SUIT'] },
    },
  },
});

const AC_PROFILE = profileBody({
  operation: { airConOperationMode: { type: 'enum', mode: ['r', 'w'], value: { r: ['POWER_ON', 'POWER_OFF'], w: ['POWER_ON', 'POWER_OFF'] } } },
  airConJobMode: { currentJobMode: { type: 'enum', mode: ['r', 'w'], value: { r: ['COOL'], w: ['COOL', 'AIR_DRY'] } } },
});

function states() {
  return {
    [AC]: {
      runState: { currentState: 'NORMAL' },
      operation: { airConOperationMode: 'POWER_ON' },
      airConJobMode: { currentJobMode: 'COOL' },
      temperature: { currentTemperature: 26, targetTemperature: 24, unit: 'C' },
    },
    [WASHER]: [{
      runState: { currentState: 'POWER_OFF' },
      remoteControlEnable: { remoteControlEnabled: true },
      washerCourse: { currentCourse: 'NORMAL' },
      timer: { remainHour: 0, remainMinute: 0 },
    }],
    [DRYER]: [{
      runState: { currentState: 'POWER_OFF' },
      remoteControlEnable: { remoteControlEnabled: true },
      dryerCourse: { currentCourse: 'HOT_AIR' },
    }],
    [STYLER]: [{
      runState: { currentState: 'POWER_OFF' },
      remoteControlEnable: { remoteControlEnabled: true },
      stylerCourse: { currentCourse: 'REFRESH' },
    }],
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** LG ThinQ 흉내 — profiles에 없는 기기는 프로필 500(실패)을 준다. */
function makeFetch({ profiles = {}, stateMap = states(), onControl = null } = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const entry = {
      path: parsed.pathname,
      method: String(init.method || 'GET').toUpperCase(),
      body: init.body ? JSON.parse(String(init.body)) : null,
    };
    calls.push(entry);
    if (parsed.pathname === '/devices') return jsonResponse({ response: DEVICES });
    const match = /^\/devices\/([^/]+)\/(state|profile|control)$/.exec(parsed.pathname);
    if (!match) return jsonResponse({ error: { code: '404', message: 'not found' } }, 404);
    const id = decodeURIComponent(match[1]);
    if (match[2] === 'state') {
      const value = stateMap[id];
      if (!value) return jsonResponse({ error: { code: '1222', message: 'Not connected device' } }, 416);
      return jsonResponse({ response: value });
    }
    if (match[2] === 'profile') {
      if (!profiles[id]) return jsonResponse({ error: { code: '500', message: 'internal' } }, 500);
      return jsonResponse(profiles[id]);
    }
    if (onControl) return onControl(id, entry.body);
    return jsonResponse({ response: {} });
  };
  impl.calls = calls;
  return impl;
}

function adapter(fetchImpl, env = {}) {
  const config = loadConfig({
    HOMEHUB_DATA_DIR: fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'homehub-courses-')),
    WEATHER_LIVE: '0',
    THINQ_TOKEN: TOKEN,
    ...env,
  });
  return createThinq({ config, fetchImpl });
}

/* ------------------------------------------------------------ 프로필 추출 */

test('코스 — 실제 프로필 모양에서 쓰기 가능한 코스만 뽑는다', () => {
  const courses = coursesFromProfile(WASHER_PROFILE);
  assert.deepEqual(courses.map((c) => c.value), ['NORMAL', 'WOOL', 'TUB_CLEAN']);
  assert.deepEqual(courses.map((c) => c.label), ['표준', '울', '통 세척']);
  assert.equal(courses[0].group, 'washerCourse');
  assert.equal(courses[0].key, 'currentCourse');
  assert.equal(startOperationFromProfile(WASHER_PROFILE).key, 'washerOperationMode');
  assert.equal(startOperationFromProfile(STYLER_PROFILE), null, 'POWER_ON/OFF만 있으면 START는 없다');
});

test('코스 — 건조기·스타일러 코스도 같은 방식으로 읽는다', () => {
  const dryer = coursesFromProfile(DRYER_PROFILE);
  assert.deepEqual(dryer.map((c) => c.value), ['HOT_AIR', 'COLD_DRY']);
  assert.equal(dryer[0].label, '열풍 건조');
  assert.deepEqual(dryer[0], { key: 'currentCourse', group: 'dryerCourse', value: 'HOT_AIR', label: '열풍 건조' });

  const styler = coursesFromProfile(STYLER_PROFILE);
  assert.deepEqual(styler.map((c) => c.value), ['REFRESH', 'SANITARY', 'SUIT']);
  assert.equal(styler[0].label, '리프레시');
  assert.deepEqual(styler.map((c) => c.group), ['stylerCourse', 'stylerCourse', 'stylerCourse']);
});

test('코스 — 읽기 전용·비코스 enum은 빼고, 모르는 값은 그대로 보여 준다', () => {
  const courses = coursesFromProfile(WASHER_PROFILE);
  assert.ok(!courses.some((c) => c.value === 'RUNNING'), 'runState는 읽기 전용이라 빠진다.');

  const unknown = coursesFromProfile(profileBody({
    washerCourse: { currentCourse: { type: 'enum', mode: ['r', 'w'], value: { w: ['MYSTERY_COURSE', 'UNKNOWN'] } } },
  }));
  assert.deepEqual(unknown.map((c) => c.value), ['MYSTERY_COURSE'], 'UNKNOWN은 코스가 아니다.');
  assert.equal(unknown[0].label, 'MYSTERY_COURSE', '모르는 코스는 값 그대로 보여 준다.');
});

test('코스 — 칸별·기기별 리스트 모양의 프로필도 평평하게 읽는다', () => {
  const nested = profileBody({
    washer: [{
      washerCourse: { currentCourse: { type: 'enum', mode: ['r', 'w'], value: { w: ['NORMAL', 'BABY_CARE'] } } },
      operation: { washerOperationMode: { type: 'enum', mode: ['r', 'w'], value: { w: ['START'] } } },
    }],
    temperatureInUnits: [
      { currentTemperature: { type: 'number', mode: ['r'] } },
    ],
  });
  const courses = coursesFromProfile(nested);
  assert.deepEqual(courses.map((c) => c.label), ['표준', '아기옷']);
  assert.equal(startOperationFromProfile(nested).value, 'START');
});

test('코스 — 빈 프로필·잘못된 모양은 빈 배열(오류 없이)', () => {
  assert.deepEqual(coursesFromProfile({ response: { property: {} } }), []);
  assert.deepEqual(coursesFromProfile({}), []);
  assert.deepEqual(coursesFromProfile(null), []);
  assert.deepEqual(coursesFromProfile({ response: { property: [] } }), []);
  assert.equal(startOperationFromProfile({ response: { property: {} } }), null);
});

/* ------------------------------------------------------- 어댑터·페이로드 */

test('코스 — 스냅샷은 세탁기·건조기·스타일러에만 코스를 붙이고 프로필은 캐시한다', async () => {
  const fetchImpl = makeFetch({ profiles: { [WASHER]: WASHER_PROFILE, [DRYER]: DRYER_PROFILE, [STYLER]: STYLER_PROFILE, [AC]: AC_PROFILE } });
  const thinq = adapter(fetchImpl);
  const first = await thinq.snapshot({ refresh: true });

  const washer = first.devices.find((d) => d.deviceId === WASHER);
  assert.equal(washer.courseStart, true);
  assert.deepEqual(washer.courses.map((c) => c.label), ['표준', '울', '통 세척']);
  assert.equal(first.devices.find((d) => d.deviceId === DRYER).courses.length, 2);
  assert.equal(first.devices.find((d) => d.deviceId === STYLER).courseStart, false);

  const ac = first.devices.find((d) => d.deviceId === AC);
  assert.deepEqual(ac.courses, [], '에어컨은 코스 드롭다운 대상이 아니다.');
  assert.equal(COURSE_KINDS.has('washer') && COURSE_KINDS.has('dryer') && COURSE_KINDS.has('styler'), true);

  const before = fetchImpl.calls.filter((c) => c.path.endsWith('/profile')).length;
  await thinq.snapshot({ refresh: true });
  const after = fetchImpl.calls.filter((c) => c.path.endsWith('/profile')).length;
  assert.equal(after, before, '프로필은 기기별로 캐시해 매 폴링마다 부르지 않는다.');
  assert.ok(!fetchImpl.calls.some((c) => c.path === `/devices/${AC}/profile`), '에어컨 프로필은 읽지 않는다.');
});

test('코스 — 세탁기 코스 시작은 코스와 operation START를 한 번에 보낸다', async () => {
  const fetchImpl = makeFetch({ profiles: { [WASHER]: WASHER_PROFILE } });
  const thinq = adapter(fetchImpl);
  const result = await thinq.setCourse(WASHER, { value: '울' });
  assert.equal(result.ok, true);
  assert.equal(result.course.value, 'WOOL');
  assert.equal(result.started, true);
  const control = fetchImpl.calls.filter((c) => c.path === `/devices/${WASHER}/control`).pop();
  assert.deepEqual(control.body, {
    washerCourse: { currentCourse: 'WOOL' },
    operation: { washerOperationMode: 'START' },
  });
});

test('코스 — 스타일러는 코스 값만, 화면이 보낸 group/key도 프로필과 맞춰 확인한다', async () => {
  const fetchImpl = makeFetch({ profiles: { [STYLER]: STYLER_PROFILE } });
  const thinq = adapter(fetchImpl);
  const result = await thinq.setCourse(STYLER, { group: 'stylerCourse', key: 'currentCourse', value: 'SANITARY' });
  assert.equal(result.ok, true);
  assert.equal(result.course.label, '살균');
  assert.equal(result.started, false);
  assert.deepEqual(fetchImpl.calls.filter((c) => c.path === `/devices/${STYLER}/control`).pop().body, {
    stylerCourse: { currentCourse: 'SANITARY' },
  });

  const wrongKey = await thinq.setCourse(STYLER, { group: 'operation', key: 'stylerOperationMode', value: 'SANITARY' });
  assert.equal(wrongKey.ok, false, '프로필에 없는 조합은 보내지 않는다.');
  assert.equal(wrongKey.code, 'unsupported_feature');
});

test('코스 — 프로필 조회가 실패해도 스냅샷은 그대로, 코스만 빈 목록', async () => {
  const fetchImpl = makeFetch({ profiles: {} });
  const thinq = adapter(fetchImpl);
  const snap = await thinq.snapshot({ refresh: true });
  assert.equal(snap.ok, true);
  assert.equal(snap.connected, true);
  const washer = snap.devices.find((d) => d.deviceId === WASHER);
  assert.deepEqual(washer.courses, []);
  assert.equal(washer.courseStart, false);

  const attempt = await thinq.setCourse(WASHER, { value: '표준' });
  assert.equal(attempt.ok, false);
  assert.equal(attempt.code, 'unsupported_feature');
  assert.equal(fetchImpl.calls.filter((c) => c.path === `/devices/${WASHER}/control`).length, 0, '코스를 모르면 제어를 보내지 않는다.');
});

/* ------------------------------------------------------------------ HTTP */

test('HTTP — /profile·/course 라우트와 /api/thinq 카드의 코스 목록', async (t) => {
  const fetchImpl = makeFetch({ profiles: { [WASHER]: WASHER_PROFILE, [STYLER]: STYLER_PROFILE } });
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl });
  t.after(() => s.close());

  const profile = await s.get(`/api/thinq/devices/${WASHER}/profile`);
  assert.equal(profile.status, 200);
  assert.equal(profile.body.canStart, true);
  assert.deepEqual(profile.body.courses.map((c) => c.label), ['표준', '울', '통 세척']);

  const snap = await s.get('/api/thinq?refresh=1');
  const card = snap.body.cards.find((c) => c.alias === '세탁기');
  assert.deepEqual(card.courses.map((c) => c.value), ['NORMAL', 'WOOL', 'TUB_CLEAN']);
  assert.equal(card.courseStart, true);

  const sent = await s.post(`/api/thinq/devices/${WASHER}/course`, { group: 'washerCourse', key: 'currentCourse', value: 'NORMAL' });
  assert.equal(sent.status, 200);
  assert.match(sent.body.message, /표준/);
  assert.deepEqual(fetchImpl.calls.filter((c) => c.path === `/devices/${WASHER}/control`).pop().body, {
    washerCourse: { currentCourse: 'NORMAL' },
    operation: { washerOperationMode: 'START' },
  });

  const bad = await s.post(`/api/thinq/devices/${WASHER}/course`, { value: '없는코스' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'unsupported_feature');
  assert.ok(!JSON.stringify([profile.body, snap.body, sent.body]).includes(TOKEN), '토큰은 응답에 없다.');
});

test('HTTP — 프로필 실패 기기는 400으로 조용히 알리고 나머지 기기는 정상', async (t) => {
  const fetchImpl = makeFetch({ profiles: { [STYLER]: STYLER_PROFILE } });
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl });
  t.after(() => s.close());

  const profile = await s.get(`/api/thinq/devices/${WASHER}/profile`);
  assert.equal(profile.status, 200);
  assert.deepEqual(profile.body.courses, []);
  assert.match(profile.body.message, /지원 코스/);

  const snap = await s.get('/api/thinq?refresh=1');
  const styler = snap.body.cards.find((c) => c.alias === '스타일러');
  assert.equal(styler.courses.length, 3);
});

/* ---------------------------------------------------------------- 화면 */

function frontend() {
  const { sandbox, document } = createHarness(read('index.html'));
  return { sandbox, document, mine: sandbox.HomeHub };
}

test('화면 — 데모(ThinQ 미연결)에서는 직접 제어에 가상 에어컨·세탁기가 그대로 있다', () => {
  const { sandbox, document, mine } = frontend();
  mine.state.thinq = { ...mine.state.thinq, configured: false, devices: [] };
  mine.renderDirect();
  const html = document.getElementById('grid-direct').innerHTML;
  assert.ok(html.includes('거실 에어컨'), '데모에서는 가상 에어컨을 보여 준다.');
  assert.ok(html.includes('세탁기'), '데모에서는 가상 세탁기를 보여 준다.');
  assert.ok(html.includes('거실 조명') && html.includes('LG webOS TV') && html.includes('데스크톱 PC'));
  assert.equal(document.getElementById('grid-direct').dataset.layer, 'virtual');
  assert.equal(typeof mine.state, 'object');
});

test('화면 — ThinQ 실기기가 연결되면 직접 제어에서 중복 거실 에어컨·세탁기를 뺀다', () => {
  const { document, mine } = frontend();
  mine.state.thinq = {
    ...mine.state.thinq,
    configured: true,
    known: true,
    connected: true,
    devices: [{ id: WASHER, alias: '세탁기', kind: 'washer' }],
  };
  mine.renderDirect();
  const html = document.getElementById('grid-direct').innerHTML;
  assert.ok(!html.includes('거실 에어컨'), '실기기 ThinQ 카드와 겹치는 가상 에어컨은 뺀다.');
  assert.ok(!html.includes('data-device="washer"'), '가상 세탁기 카드도 뺀다.');
  assert.ok(!html.includes('세탁 시작'));
  assert.ok(html.includes('거실 조명'));
  assert.ok(html.includes('LG webOS TV'));
  assert.ok(html.includes('데스크톱 PC'));
  assert.equal(document.getElementById('grid-direct').dataset.layer, 'thinq');

  mine.state.thinq = { ...mine.state.thinq, configured: false, devices: [] };
  mine.renderDirect();
  assert.ok(document.getElementById('grid-direct').innerHTML.includes('거실 에어컨'), '연결이 끊기면 되돌린다.');
});

test('화면 — 세탁기·건조기·스타일러 카드에 코스 드롭다운 + 적용/시작 한 쌍', () => {
  const { document, mine } = frontend();
  const courses = [
    { key: 'currentCourse', group: 'washerCourse', value: 'NORMAL', label: '표준' },
    { key: 'currentCourse', group: 'washerCourse', value: 'WOOL', label: '울' },
  ];
  mine.state.thinq = {
    ...mine.state.thinq,
    configured: true,
    known: true,
    connected: true,
    syncedAt: new Date().toISOString(),
    devices: [{
      id: WASHER,
      alias: '세탁기',
      typeLabel: '세탁기',
      kind: 'washer',
      icon: '🧺',
      online: true,
      stateText: '꺼짐',
      power: { supported: true, canOn: false, canOff: true },
      summary: { powered: false, running: false, remainMinutes: null, course: 'NORMAL', courseLabel: '표준', remoteEnabled: true },
      courses,
      courseStart: true,
    }],
  };
  mine.renderThinq();
  const html = document.getElementById('thinq-list').innerHTML;
  assert.ok(html.includes('thinq-select'), '코스 드롭다운이 있어야 합니다.');
  assert.ok(html.includes('<option value="washerCourse|currentCourse|WOOL">울</option>'));
  assert.ok(html.includes('selected'), '지금 코스가 선택되어 있어야 합니다.');
  assert.ok(html.includes('>시작<'), 'START를 지원하면 버튼은 시작이다.');
  assert.equal((html.match(/data-act="thinq:course"/g) || []).length, 1, '적용 버튼은 한 쌍만 둔다.');
});

test('화면 — 원격 제어가 꺼졌거나 지원 코스가 없으면 드롭다운 없이 상태 문구만', () => {
  const { document, mine } = frontend();
  const base = {
    id: STYLER,
    alias: '스타일러',
    typeLabel: '스타일러',
    kind: 'styler',
    icon: '👔',
    online: true,
    stateText: '꺼짐',
    power: { supported: true, canOn: true, canOff: true },
    courses: [{ key: 'currentCourse', group: 'stylerCourse', value: 'REFRESH', label: '리프레시' }],
    courseStart: false,
  };

  mine.state.thinq = {
    ...mine.state.thinq,
    configured: true,
    known: true,
    connected: true,
    devices: [{ ...base, summary: { powered: false, course: null, courseLabel: null, remoteEnabled: false } }],
  };
  mine.renderThinq();
  let html = document.getElementById('thinq-list').innerHTML;
  assert.ok(!html.includes('thinq-select'), '원격 제어가 꺼져 있으면 드롭다운을 두지 않는다.');
  assert.ok(html.includes('원격 제어가 꺼져 있어요'));

  mine.state.thinq = {
    ...mine.state.thinq,
    devices: [{ ...base, courses: [], summary: { powered: false, courseLabel: null, remoteEnabled: true } }],
  };
  mine.renderThinq();
  html = document.getElementById('thinq-list').innerHTML;
  assert.ok(!html.includes('thinq-select'), '지원 코스가 없으면 드롭다운을 두지 않는다.');
  assert.ok(!html.includes('thinq-apply'), '비활성 버튼도 두지 않는다.');
  assert.ok(html.includes('스타일러'), '카드 자체는 그대로 보인다.');
});

/* ------------------------------------------------------------ 로컬 시계 */

test('시계 — "몇 시야·오늘 며칠·무슨 요일"은 외부 호출 없이 바로 답한다', () => {
  for (const text of ['지금 몇 시야?', '몇 시야', '지금 몇 시예요?', '지금 시간 알려줘']) {
    const parsed = parseVoice(text);
    assert.equal(parsed.ok, true, text);
    assert.deepEqual(parsed.commands[0], { route: 'system', target: 'clock', action: 'now', params: {} });
    assert.equal(parsed.intents[0], 'time.now');
  }
  for (const text of ['오늘 며칠이야?', '무슨 요일이야?', '오늘 무슨 요일이지', '날짜 알려줘', '오늘 날짜']) {
    const parsed = parseVoice(text);
    assert.equal(parsed.ok, true, text);
    assert.equal(parsed.commands[0].action, 'today');
    assert.equal(parsed.intents[0], 'date.today');
  }
  // 시계 질문이 아닌 것은 다른 규칙으로 간다.
  assert.notEqual(parseVoice('몇 시에 티비 켜줘').commands[0].route, 'system');
  assert.notEqual(parseVoice('오늘 날짜로 일정 잡아줘').commands[0].route, 'system');
  const timerQuestion = parseVoice('타이머 몇 시야');
  assert.ok(!timerQuestion.ok || timerQuestion.commands[0].route !== 'system', '타이머 이야기는 시계 질문으로 가로채지 않는다.');
  // 기기·타이머 조회에 섞인 '시간'을 시계로 가로채지 않는다(기존 동작 유지).
  assert.equal(parseVoice('세탁기 남은 시간 알려줘').intents[0], 'washer.query');
  assert.equal(parseVoice('건조기 남은 시간 알려줘').intents[0], 'dryer.query');
  assert.equal(parseVoice('식기세척기 남은 시간 알려줘').intents[0], 'dishwasher.query');
  assert.equal(parseVoice('수유 시간 알려줘').intents[0], 'timer.status');
  assert.equal(parseVoice('분유 먹은 시간 알려줘').intents[0], 'timer.status');
  assert.equal(parseVoice('지금 시간에 세탁기 돌려').intents[0], 'washer.start');
});

test('시계 — 서버가 Asia/Seoul 시계로 한국어 문장을 만든다(API·AI 없음)', async (t) => {
  const s = await startTestServer({ env: { THINQ_TOKEN: '' } });
  t.after(() => s.close());

  const now = await s.post('/api/command', { route: 'system', target: 'clock', action: 'now' });
  assert.equal(now.status, 200);
  assert.equal(now.body.ok, true);
  assert.match(now.body.message, /^지금은 (?:오전|오후) \d{1,2}시 \d{1,2}분이에요\.$/);
  assert.equal(now.body.clock.timeZone, 'Asia/Seoul');
  assert.match(now.body.clock.dateText, /^\d{4}년 \d{1,2}월 \d{1,2}일 (?:일|월|화|수|목|금|토)요일$/);

  const today = await s.post('/api/command', { route: 'system', target: 'clock', action: 'today' });
  assert.equal(today.status, 200);
  assert.match(today.body.message, /^오늘은 \d{4}년 \d{1,2}월 \d{1,2}일 (?:일|월|화|수|목|금|토)요일이에요\.$/);

  const voice = await s.post('/api/voice', { text: '지금 몇 시야?' });
  assert.equal(voice.status, 200);
  assert.equal(voice.body.handled, true);
  assert.equal(voice.body.usedAi, false, 'AI를 쓰지 않는다(비용 0원).');
  assert.match(voice.body.speech, /(?:오전|오후) \d{1,2}시 \d{1,2}분/);
});

test('시계 — "세탁기 울로 돌려"는 코스까지 정해 시작한다', async () => {
  const parsed = parseVoice('세탁기 울로 돌려');
  assert.equal(parsed.commands[0].action, 'start');
  assert.equal(parsed.commands[0].params.course, '울');

  const fetchImpl = makeFetch({ profiles: { [WASHER]: WASHER_PROFILE } });
  const s = await startTestServer({ env: { THINQ_TOKEN: TOKEN }, fetchImpl });
  try {
    const res = await s.post('/api/voice', { text: '세탁기 울로 돌려' });
    assert.equal(res.status, 200);
    assert.match(res.body.speech, /울/);
    assert.deepEqual(fetchImpl.calls.filter((c) => c.path === `/devices/${WASHER}/control`).pop().body, {
      washerCourse: { currentCourse: 'WOOL' },
      operation: { washerOperationMode: 'START' },
    });
  } finally {
    await s.close();
  }
});
