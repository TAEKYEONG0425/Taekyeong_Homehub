/**
 * LG ThinQ Connect(공식 API) 어댑터.
 *
 *   GET  {base}/devices                    등록 기기 목록
 *   GET  {base}/devices/{id}/state         기기 상태
 *   GET  {base}/devices/{id}/profile       기기 프로필(제어 가능한 속성)
 *   POST {base}/devices/{id}/control       제어 { "operation": { ... } }
 *
 * 헤더: Authorization: Bearer <PAT>, x-country, x-client-id, x-api-key(공개 키),
 *       x-message-id(요청마다 새 값), x-service-phase: OP.
 * THINQ_TOKEN이 없으면 configured=false 이고 호출하지 않는다(호출부가 시뮬레이션을 쓴다).
 * 토큰·원본 응답은 로그·에러 메시지·HTTP 응답에 담지 않는다.
 */
import { randomBytes } from 'node:crypto';
import { iso } from './util.mjs';

export const THINQ_API_BASE = 'https://api-kic.lgthinq.com';
/** LG가 공개한 ThinQ Connect 클라이언트 키(비밀값 아님). */
export const THINQ_PUBLIC_API_KEY = 'v6GFvkweNo7DK7yD3ylIZ9w52aKBU0eJ7wLXkSR3';

const DEVICE_TYPE = {
  DEVICE_AIR_CONDITIONER: { kind: 'aircon', label: '에어컨', icon: 'snow' },
  DEVICE_WASHER: { kind: 'washer', label: '세탁기', icon: 'washer' },
  DEVICE_DRYER: { kind: 'dryer', label: '건조기', icon: 'dryer' },
  DEVICE_DISH_WASHER: { kind: 'dishwasher', label: '식기세척기', icon: 'dish' },
  DEVICE_REFRIGERATOR: { kind: 'refrigerator', label: '냉장고', icon: 'fridge' },
  DEVICE_STYLER: { kind: 'styler', label: '스타일러', icon: 'styler' },
};

/**
 * 전원 제어 값. 실제 프로필(2026-12-10 실계정 10대)에서 확인한 값만 넣는다.
 * - 세탁기·건조기는 끄기(POWER_OFF)만 있고 켜기는 코스 시작(START)뿐이라 켜기를 열지 않는다.
 * - 식기세척기·냉장고는 전원 속성이 없어 조회만 한다.
 */
const POWER = {
  DEVICE_AIR_CONDITIONER: { group: 'operation', key: 'airConOperationMode', on: 'POWER_ON', off: 'POWER_OFF' },
  DEVICE_STYLER: { group: 'operation', key: 'stylerOperationMode', on: 'POWER_ON', off: 'POWER_OFF' },
  DEVICE_WASHER: { group: 'operation', key: 'washerOperationMode', on: null, off: 'POWER_OFF' },
  DEVICE_DRYER: { group: 'operation', key: 'dryerOperationMode', on: null, off: 'POWER_OFF' },
  DEVICE_DISH_WASHER: null,
  DEVICE_REFRIGERATOR: null,
};

/**
 * 제어 본문으로 받아도 되는 속성 그룹(기기 프로필 확인 범위).
 * 코스 그룹은 기기 프로필에서 쓰기 가능한 enum으로 확인된 값만 `setCourse`가 보낸다.
 */
export const CONTROL_GROUPS = new Set([
  'operation',
  'airConJobMode',
  'temperature',
  'airFlow',
  'windDirection',
  'powerSave',
  'sleepTimer',
  'timer',
  'refrigeration',
  'course',
  'washerCourse',
  'dryerCourse',
  'dishwasherCourse',
  'stylerCourse',
  'jobMode',
]);

/** 코스·모드 드롭다운을 다는 기기 종류 — 스타일러·세탁기·건조기. */
export const COURSE_KINDS = new Set(['washer', 'dryer', 'styler']);

/** 프로필에서 코스로 볼 속성 이름(그룹·키 모두 본다). */
const COURSE_NAME_RE = /course|jobmode/i;

/** 코스 후보에서 빼는 값 — 실제 코스가 아니라 빈 값 표시다. */
const COURSE_SKIP = new Set(['UNKNOWN', 'INVALID', 'NOT_DEFINED', 'UNDEFINED', 'NA']);

/** 코스 실행 값 — 프로필 operation enum에 이 값이 있을 때만 함께 보낸다. */
export const COURSE_START_VALUE = 'START';

const AC_JOB_MODES = { 냉방: 'COOL', 제습: 'AIR_DRY', 송풍: 'FAN', 자동: 'AUTO', 난방: 'HEAT' };

/** 에어컨 바람 세기 — ThinQ `airFlow.windStrength` 값. */
export const AC_WIND_MODES = { 약: 'LOW', 중: 'MID', 강: 'HIGH', 자동: 'AUTO' };
export const AC_WIND_LABELS = { LOW: '약', MID: '중', HIGH: '강', AUTO: '자동' };

/** 에어컨 온도 조절 범위(화면·음성 공통). */
export const AC_TEMP_MIN = 18;
export const AC_TEMP_MAX = 30;

/** 냉장고 칸별 목표 온도 범위 — ThinQ 프로필(냉장 1~7℃, 냉동 -23~-15℃) 기준. */
export const FRIDGE_RANGE = { FRIDGE: { min: 1, max: 7 }, FREEZER: { min: -23, max: -15 } };

/** 운전이 끝난 상태 — 이전 폴링이 '작동 중'이었다면 완료 알림을 만든다. */
export const FINISHED_STATES = new Set(['END', 'COMPLETE', 'COMPLETED', 'ENDED', 'FINISHED']);

/** 기기 종류 → 완료 알림 문구. */
const FINISH_MESSAGE = {
  washer: { text: '세탁기가 끝났어요!', speech: '세탁기가 끝났어요. 빨래를 꺼내 주세요.' },
  dryer: { text: '건조기가 끝났어요!', speech: '건조기가 끝났어요. 빨래를 꺼내 주세요.' },
  dishwasher: { text: '식기세척기가 끝났어요!', speech: '식기세척기가 끝났어요. 그릇을 꺼내 주세요.' },
  styler: { text: '스타일러가 끝났어요!', speech: '스타일러가 끝났어요. 옷을 꺼내 주세요.' },
};

/** 코스 값 → 한국어 이름(아는 것만). 모르는 값은 그대로 보여 준다. */
const COURSE_LABELS = {
  NORMAL: '표준', STANDARD: '표준', HEAVY_SOIL: '강력', LIGHT_SOIL: '약한 세탁',
  QUICK_30: '30분 고속', QUICK_60: '1시간 고속', SPEED_WASH: '고속', SPEED_WASH_30: '30분 고속',
  RINSE_SPIN: '헹굼+탈수', SPIN_ONLY: '탈수만', TUB_CLEAN: '통 세척', TUB_CLEANING: '통 세척',
  SANITARY: '살균', BABY_CARE: '아기옷', WOOL: '울', DELICATE: '섬세', BLANKET: '이불',
  ECO: '절전', SILENT: '야간', TOWEL: '수건', SHIRT: '셔츠', SUIT: '정장', UNIFORM: '교복',
  AIR_DRY: '에어 드라이', HOT_AIR: '열풍 건조', WARM_DRY: '온풍 건조',
  COLD_DRY: '송풍 건조', DRY_ONLY: '건조만', WASH_DRY: '세탁+건조', DRY: '건조',
  AUTO: '자동', INTENSIVE: '집중 세척', EXPRESS: '고속', DELICATE_WARE: '섬세',
  ALLERGY_CARE: '알레르기 케어', STEAM_SOFTEN: '스팀 케어',
  REFRESH: '리프레시', REFRESHING: '리프레시', DOWN_JACKET: '다운재킷', PADDING: '패딩',
  KNIT: '니트', JEANS: '청바지', SCHOOL_UNIFORM: '교복', SEASONAL: '계절옷',
  CLOTHING_CARE: '의류 케어', STERILIZATION: '살균', LIVING: '생활용품',
};

/** ThinQ 상태의 코스 값 — 기기 종류마다 속성 이름이 달라 후보를 차례로 본다. */
export function courseOf(s) {
  if (!s || typeof s !== 'object') return null;
  const candidates = [
    s.jobMode && s.jobMode.currentJobMode,
    s.course && s.course.currentCourse,
    typeof s.course === 'string' ? s.course : null,
    s.washerCourse && s.washerCourse.currentCourse,
    s.dryerCourse && s.dryerCourse.currentCourse,
    s.dishwasherCourse && s.dishwasherCourse.currentCourse,
    s.stylerCourse && s.stylerCourse.currentCourse,
    typeof s.currentCourse === 'string' ? s.currentCourse : null,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/** 코스 값 → 화면용 한국어(모르면 원래 값). */
export function courseLabel(value) {
  if (typeof value !== 'string' || !value) return null;
  return COURSE_LABELS[value.toUpperCase()] || value;
}

/**
 * 프로필 응답(`response.property`)에서 enum 속성을 평평하게 펼친다.
 *
 * LG ThinQ Connect는 세 가지 모양을 쓴다 — 전부 같은 목록으로 만든다.
 *   1) 기본        { group: { key: { type:'enum', mode:['r','w'], value:{ r:[…], w:[…] } } } }
 *   2) 칸별 리스트  { temperatureInUnits: [ { … }, { … } ] }
 *   3) 기기별 리스트 { washer: [ { … }, { … } ] }  (워시타워)
 *
 * @returns {{group:string,key:string,values:string[],writable:boolean}[]}
 *          values는 쓰기 가능한(`mode`에 'w', `value.w` 있음) 값만 담는다.
 */
export function profileEnums(payload) {
  const root = payload && typeof payload === 'object' && payload.response && typeof payload.response === 'object'
    ? payload.response
    : payload;
  const property = root && typeof root === 'object' ? root.property : null;
  if (!property || typeof property !== 'object') return [];
  const out = [];

  function walkEnums(node, group, depthLeft) {
    if (!node || typeof node !== 'object' || depthLeft <= 0) return;
    for (const [key, spec] of Object.entries(node)) {
      if (!spec || typeof spec !== 'object') continue;
      if (Array.isArray(spec)) {
        // 칸·기기별 리스트 — 각 항목 안의 그룹 이름이 진짜 그룹이다(washer: [{ washerCourse: … }]).
        for (const item of spec) walkEnums(item, group, depthLeft - 1);
        continue;
      }
      const mode = Array.isArray(spec.mode) ? spec.mode.map((m) => String(m).toLowerCase()) : null;
      const values = spec.value && typeof spec.value === 'object' && !Array.isArray(spec.value) ? spec.value : null;
      const writableValues = values && Array.isArray(values.w)
        ? values.w.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim())
        : [];
      const looksEnum = mode !== null || (values && (Array.isArray(values.r) || Array.isArray(values.w)));
      if (looksEnum) {
        out.push({
          group: group || key,
          key,
          values: mode && !mode.includes('w') ? [] : writableValues,
          writable: Boolean(mode && mode.includes('w') && writableValues.length),
          readable: Boolean(!mode || mode.includes('r')),
        });
        continue;
      }
      // type·mode·value가 아닌 하위 묶음이면 한 단계 더 들어간다.
      if (!('type' in spec) && !('mode' in spec) && !('value' in spec)) {
        walkEnums(spec, group || key, depthLeft - 1);
      }
    }
  }

  walkEnums(property, '', 4);
  return out;
}

/**
 * 프로필 → 화면 드롭다운에 쓸 코스 목록 `[{ key, group, value, label }]`.
 * 쓰기 가능한 enum 중 코스·모드 성격(그룹이나 키에 course/jobMode)만 고른다.
 * 프로필이 비었거나 모양이 달라도 오류 없이 빈 배열을 돌려준다.
 */
export function coursesFromProfile(payload) {
  const courses = [];
  for (const item of profileEnums(payload)) {
    if (!item.writable) continue;
    if (!COURSE_NAME_RE.test(item.group) && !COURSE_NAME_RE.test(item.key)) continue;
    for (const value of item.values) {
      if (COURSE_SKIP.has(value.toUpperCase())) continue;
      if (courses.some((c) => c.group === item.group && c.key === item.key && c.value === value)) continue;
      courses.push({ key: item.key, group: item.group, value, label: courseLabel(value) || value });
    }
  }
  return courses;
}

/**
 * 프로필에서 '코스 실행(START)' 속성을 찾는다 — 세탁기·건조기의 시작은 코스와 함께
 * operation.washerOperationMode 같은 enum에 START를 보내야 한다. 없으면 null.
 */
export function startOperationFromProfile(payload) {
  for (const item of profileEnums(payload)) {
    if (!item.writable) continue;
    if (item.group !== 'operation' && item.key !== 'OPERATION') continue;
    if (!item.values.includes(COURSE_START_VALUE)) continue;
    return { group: 'operation', key: item.key, value: COURSE_START_VALUE };
  }
  return null;
}

/** 문 열림 상태 — 객체·배열·문자열 어느 모양이어도 첫 값을 꺼낸다. */
export function doorStates(s) {
  if (!s || typeof s !== 'object') return [];
  const raw = Array.isArray(s.doorStatus) ? s.doorStatus : s.doorStatus ? [s.doorStatus] : [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const state = typeof item.doorState === 'string' ? item.doorState.toUpperCase() : null;
    if (!state) continue;
    out.push({ location: typeof item.locationName === 'string' ? item.locationName : null, state });
  }
  if (!out.length && typeof s.doorState === 'string') out.push({ location: null, state: s.doorState.toUpperCase() });
  return out;
}

const ERROR_TEXT = {
  not_configured: 'LG ThinQ 토큰이 설정되지 않았어요.',
  auth: 'LG ThinQ 인증이 만료됐어요. PAT 토큰을 다시 넣어 주세요.',
  offline: '기기가 LG 서버에 연결되어 있지 않아요.',
  rate_limited: 'LG ThinQ 요청이 잠시 몰렸어요. 잠시 뒤 다시 시도해 주세요.',
  timeout: 'LG ThinQ 응답이 늦어요.',
  network: 'LG ThinQ에 연결하지 못했어요.',
  unsupported_power: '이 기기는 전원 제어를 지원하지 않아요.',
  unsupported_feature: '이 기기는 그 기능을 지원하지 않아요.',
  invalid_payload: '제어 값이 올바르지 않아요.',
  device_not_found: '그 기기를 찾지 못했어요.',
};

export function thinqErrorText(code) {
  return ERROR_TEXT[code] || 'LG ThinQ 요청을 처리하지 못했어요.';
}

/** 요청마다 새 x-message-id — base64url 22자. */
export function newMessageId() {
  return randomBytes(16).toString('base64url').slice(0, 22);
}

export function deviceTypeMeta(deviceType) {
  return DEVICE_TYPE[deviceType] || { kind: 'etc', label: 'LG 가전', icon: 'plug' };
}

export function powerCapability(deviceType) {
  const spec = POWER[deviceType];
  if (!spec) return { supported: false, canOn: false, canOff: false, group: null, key: null };
  return {
    supported: true,
    canOn: Boolean(spec.on),
    canOff: Boolean(spec.off),
    group: spec.group,
    key: spec.key,
  };
}

/** 응답의 response가 배열이면 첫 항목, 객체면 그대로. (세탁기 state만 배열로 온다) */
export function unwrapResponse(payload) {
  const value = payload && typeof payload === 'object' ? payload.response : null;
  if (Array.isArray(value)) return value[0] ?? null;
  return value && typeof value === 'object' ? value : null;
}

export function normalizeDeviceList(payload) {
  const value = payload && typeof payload === 'object' ? payload.response : null;
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const devices = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || typeof item.deviceId !== 'string') continue;
    const info = item.deviceInfo && typeof item.deviceInfo === 'object' ? item.deviceInfo : {};
    const meta = deviceTypeMeta(info.deviceType);
    devices.push({
      deviceId: item.deviceId,
      deviceType: typeof info.deviceType === 'string' ? info.deviceType : '',
      alias: typeof info.alias === 'string' && info.alias.trim() ? info.alias.trim() : meta.label,
      modelName: typeof info.modelName === 'string' ? info.modelName : '',
      reportable: info.reportable !== false,
      kind: meta.kind,
      typeLabel: meta.label,
    });
  }
  return devices;
}

function minutes(hour, minute) {
  const h = Number(hour);
  const m = Number(minute);
  if (!Number.isFinite(h) && !Number.isFinite(m)) return null;
  return Math.max(0, (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0));
}

const RUNNING_STATES = new Set([
  'RUNNING',
  'SPINNING',
  'DRYING',
  'WASHING',
  'RINSING',
  'PREWASH',
  'REFRESHING',
  'DETECTING',
  'INITIAL',
  'FROZEN_PREVENT_RUNNING',
  'FROZEN_PREVENT_INITIAL',
  'DETERGENT_AMOUNT',
  'ADD_DRAIN',
  'RESERVED',
  'RINSE_HOLD',
]);

/**
 * 기기 상태 → 화면·음성이 쓰는 짧은 요약. 없는 속성은 null로 둔다.
 * @param {string} deviceType
 * @param {object} state 응답의 response 한 덩어리
 */
export function summarizeState(deviceType, state) {
  const s = Array.isArray(state) ? state[0] : state;
  if (!s || typeof s !== 'object') return null;
  const currentState = typeof s.runState?.currentState === 'string' ? s.runState.currentState : null;
  const summary = {
    currentState,
    powered: null,
    running: false,
    finished: false,
    remoteEnabled: typeof s.remoteControlEnable?.remoteControlEnabled === 'boolean'
      ? s.remoteControlEnable.remoteControlEnabled
      : null,
    remainMinutes: null,
    totalMinutes: null,
    course: null,
    courseLabel: null,
    mode: null,
    targetTemp: null,
    currentTemp: null,
    unit: null,
    humidity: null,
    pm10: null,
    wind: null,
    windLabel: null,
    door: null,
    doors: [],
    doorOpen: false,
    fridgeTemp: null,
    freezerTemp: null,
    fridgeCurrent: null,
    freezerCurrent: null,
  };

  if (currentState) {
    summary.running = RUNNING_STATES.has(currentState);
    summary.finished = FINISHED_STATES.has(currentState);
    if (currentState === 'POWER_OFF') summary.powered = false;
  }

  if (deviceType === 'DEVICE_AIR_CONDITIONER') {
    const op = s.operation?.airConOperationMode;
    if (op === 'POWER_ON') summary.powered = true;
    else if (op === 'POWER_OFF') summary.powered = false;
    if (typeof s.airConJobMode?.currentJobMode === 'string') summary.mode = s.airConJobMode.currentJobMode;
    if (Number.isFinite(s.temperature?.targetTemperature)) summary.targetTemp = s.temperature.targetTemperature;
    if (Number.isFinite(s.temperature?.currentTemperature)) summary.currentTemp = s.temperature.currentTemperature;
    if (typeof s.temperature?.unit === 'string') summary.unit = s.temperature.unit;
    if (Number.isFinite(s.airQualitySensor?.humidity)) summary.humidity = s.airQualitySensor.humidity;
    if (Number.isFinite(s.airQualitySensor?.PM10)) summary.pm10 = s.airQualitySensor.PM10;
    if (typeof s.airFlow?.windStrength === 'string') {
      summary.wind = s.airFlow.windStrength.toUpperCase();
      summary.windLabel = AC_WIND_LABELS[summary.wind] || summary.wind;
    }
    return summary;
  }

  if (deviceType === 'DEVICE_REFRIGERATOR') {
    const temps = Array.isArray(s.temperature) ? s.temperature : [];
    for (const item of temps) {
      if (!item || typeof item !== 'object') continue;
      const where = String(item.locationName || '').toUpperCase();
      const target = Number.isFinite(item.targetTemperature) ? item.targetTemperature : null;
      const current = Number.isFinite(item.currentTemperature) ? item.currentTemperature : null;
      if (where === 'FREEZER') {
        if (target !== null) summary.freezerTemp = target;
        if (current !== null) summary.freezerCurrent = current;
      } else if (where === 'FRIDGE') {
        if (target !== null) summary.fridgeTemp = target;
        if (current !== null) summary.fridgeCurrent = current;
      }
    }
    // 일부 모델은 현재 온도를 temperatureInUnits에 따로 준다.
    const units = Array.isArray(s.temperatureInUnits) ? s.temperatureInUnits : [];
    for (const item of units) {
      if (!item || typeof item !== 'object') continue;
      const where = String(item.locationName || '').toUpperCase();
      const current = Number.isFinite(item.currentTemperatureC) ? item.currentTemperatureC
        : Number.isFinite(item.currentTemperature) ? item.currentTemperature : null;
      if (current === null) continue;
      if (where === 'FREEZER' && summary.freezerCurrent === null) summary.freezerCurrent = current;
      else if (where === 'FRIDGE' && summary.fridgeCurrent === null) summary.fridgeCurrent = current;
    }
    summary.doors = doorStates(s);
    summary.doorOpen = summary.doors.some((d) => d.state === 'OPEN');
    summary.door = summary.doors.length ? (summary.doorOpen ? 'OPEN' : 'CLOSE') : null;
    return summary;
  }

  // 세탁기·건조기·식기세척기·스타일러 — 운전 상태·코스·남은 시간.
  summary.course = courseOf(s);
  summary.courseLabel = courseLabel(summary.course);
  summary.remainMinutes = minutes(s.timer?.remainHour, s.timer?.remainMinute);
  const total = minutes(s.timer?.totalHour, s.timer?.totalMinute);
  if (total !== null && total > 0) summary.totalMinutes = total;
  summary.doors = doorStates(s);
  summary.doorOpen = summary.doors.some((d) => d.state === 'OPEN');
  summary.door = summary.doors.length ? (summary.doorOpen ? 'OPEN' : 'CLOSE') : null;
  return summary;
}

/** 상태 요약 → 한 줄 설명(화면·음성 공용). */
export function describeState(deviceType, summary) {
  if (!summary) return '상태를 읽지 못했어요';
  const remain = (m) => (Number.isFinite(m) && m > 0 ? ` · ${Math.floor(m / 60) ? `${Math.floor(m / 60)}시간 ` : ''}${m % 60}분 남음` : '');
  if (deviceType === 'DEVICE_AIR_CONDITIONER') {
    if (summary.powered === false) return '꺼짐';
    const temp = Number.isFinite(summary.targetTemp) ? `${summary.targetTemp}°C` : '';
    const cur = Number.isFinite(summary.currentTemp) ? ` · 현재 ${summary.currentTemp}°C` : '';
    return `${summary.powered ? '켜짐' : '상태 확인'} ${temp}${cur}`.trim();
  }
  if (deviceType === 'DEVICE_REFRIGERATOR') {
    const parts = [];
    if (Number.isFinite(summary.fridgeTemp)) parts.push(`냉장 ${summary.fridgeTemp}°`);
    if (Number.isFinite(summary.freezerTemp)) parts.push(`냉동 ${summary.freezerTemp}°`);
    const text = parts.length ? parts.join(' · ') : '상태 확인';
    return summary.doorOpen ? `${text} · 문 열림` : text;
  }
  if (deviceType === 'DEVICE_DISH_WASHER') {
    if (summary.running) return `작동 중${remain(summary.remainMinutes)}`;
    if (summary.powered === false) return summary.door === 'OPEN' ? '꺼짐 · 문 열림' : '꺼짐';
    return '대기 중';
  }
  if (summary.running) return `작동 중${remain(summary.remainMinutes)}`;
  if (summary.finished || summary.currentState === 'END') return '완료';
  if (summary.powered === false) return '꺼짐';
  return summary.currentState ? '대기 중' : '상태 확인';
}

/** AC 모드 이름(한국어) → ThinQ 값. */
export function acJobMode(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (AC_JOB_MODES[key]) return AC_JOB_MODES[key];
  const upper = key.toUpperCase();
  if (upper === 'DRY') return 'AIR_DRY';
  return ['AUTO', 'COOL', 'FAN', 'AIR_DRY', 'HEAT'].includes(upper) ? upper : null;
}

/** AC 바람 세기(한국어·영문) → ThinQ 값. */
export function acWindMode(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (AC_WIND_MODES[key]) return AC_WIND_MODES[key];
  const upper = key.toUpperCase();
  return ['LOW', 'MID', 'HIGH', 'AUTO'].includes(upper) ? upper : null;
}

/** 모드 값 → 한국어 이름(화면·음성 공용). */
export function acJobModeLabel(value) {
  if (typeof value !== 'string') return null;
  const upper = value.toUpperCase();
  for (const [ko, en] of Object.entries(AC_JOB_MODES)) {
    if (en === upper) return ko;
  }
  return upper;
}

/** 냉장고 칸 이름(한국어·영문) → ThinQ `locationName`. */
export function fridgeLocation(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (/냉동|freezer/i.test(key)) return 'FREEZER';
  if (/냉장|fridge/i.test(key)) return 'FRIDGE';
  return null;
}

/** 배열로 보내는 속성 그룹 — 냉장고 온도처럼 칸별 값을 담는다. */
const ARRAY_GROUPS = new Set(['temperature']);

function plainObject(props) {
  if (!props || typeof props !== 'object' || Array.isArray(props)) return null;
  const values = {};
  for (const [key, value] of Object.entries(props)) {
    if (!/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(key)) return null;
    if (value === undefined || value === null) continue;
    if (!['string', 'number', 'boolean'].includes(typeof value)) return null;
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    values[key] = value;
  }
  return Object.keys(values).length ? values : null;
}

function plainPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const out = {};
  for (const [group, props] of Object.entries(payload)) {
    if (!CONTROL_GROUPS.has(group)) return null;
    if (Array.isArray(props)) {
      if (!ARRAY_GROUPS.has(group)) return null;
      const items = [];
      for (const item of props) {
        const clean = plainObject(item);
        if (!clean) return null;
        items.push(clean);
      }
      if (!items.length) return null;
      out[group] = items;
      continue;
    }
    const values = plainObject(props);
    if (!values) return null;
    out[group] = values;
  }
  return Object.keys(out).length ? out : null;
}

export function createThinq({ config, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const cfg = config?.thinq || {};
  const base = String(cfg.url || THINQ_API_BASE).replace(/\/+$/, '');
  const token = String(cfg.token || '').trim();
  const country = String(cfg.country || 'KR').toUpperCase();
  const clientId = String(cfg.clientId || 'taekyeong-homehub').slice(0, 64);
  const apiKey = String(cfg.apiKey || THINQ_PUBLIC_API_KEY);
  const timeoutMs = Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 8000;
  const configured = Boolean(token);
  const deviceTtlMs = Number(cfg.deviceTtlMs) > 0 ? Number(cfg.deviceTtlMs) : 120_000;
  const snapshotTtlMs = Number(cfg.snapshotTtlMs) > 0 ? Number(cfg.snapshotTtlMs) : 20_000;
  /** 전력 사용량은 LG도 하루 한 번 갱신하므로 길게 캐시한다(기본 6시간). */
  const energyTtlMs = Number(cfg.energyTtlMs) > 0 ? Number(cfg.energyTtlMs) : 6 * 60 * 60_000;
  /** 완료 알림을 화면이 가져갈 수 있게 남겨 두는 시간. */
  const eventTtlMs = Number(cfg.eventTtlMs) > 0 ? Number(cfg.eventTtlMs) : 30 * 60_000;
  /** 기기 프로필(지원 코스)은 잘 바뀌지 않으므로 길게 캐시한다(기본 30분). */
  const profileTtlMs = Number(cfg.profileTtlMs) > 0 ? Number(cfg.profileTtlMs) : 30 * 60_000;

  let deviceCache = { at: 0, devices: [] };
  let snapshotCache = { at: 0, value: null };
  let inflightSnapshot = null;
  /** 기기별 지난 폴링의 운전 여부 — 완료로 바뀌는 순간을 잡기 위해 둔다. */
  const lastRun = new Map();
  /** 화면이 아직 가져가지 않은 완료 이벤트(최근 것부터). */
  let eventLog = [];
  let eventSeq = 0;
  /** 기기별 전력 지원 여부·사용량 캐시. */
  const energyCache = new Map();
  const energyProfileCache = new Map();
  /** 기기별 프로필(지원 코스·START 가능 여부) 캐시 — 실패는 짧게만 기억한다. */
  const courseCache = new Map();
  const PROFILE_FAIL_TTL_MS = 60_000;

  function headers(extra = {}) {
    return {
      Authorization: `Bearer ${token}`,
      'x-country': country,
      'x-client-id': clientId,
      'x-api-key': apiKey,
      'x-message-id': newMessageId(),
      'x-service-phase': 'OP',
      Accept: 'application/json',
      ...extra,
    };
  }

  function failure(code, extra = {}) {
    return { ok: false, code, error: code, message: thinqErrorText(code), ...extra };
  }

  async function request(pathname, { method = 'GET', body = null } = {}) {
    if (!configured) return failure('not_configured', { status: 0 });
    let res;
    try {
      res = await fetchImpl(`${base}${pathname}`, {
        method,
        headers: headers(body ? { 'Content-Type': 'application/json', ...(method === 'POST' ? { 'x-conditional-control': 'true' } : {}) } : {}),
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = String(error?.name || '');
      return failure(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', { status: 0 });
    }

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (res.ok) return { ok: true, status: res.status, data };

    const apiCode = String(data?.error?.code ?? '');
    const apiMessage = String(data?.error?.message ?? '').slice(0, 120);
    if (res.status === 401 || res.status === 403) return failure('auth', { status: res.status });
    if (res.status === 429) return failure('rate_limited', { status: res.status });
    // 416 + 1222 = "Not connected device" (전원이 빠졌거나 Wi-Fi가 끊긴 기기)
    if (apiCode === '1222' || /not connected/i.test(apiMessage)) return failure('offline', { status: res.status });
    if (res.status === 404) return failure('device_not_found', { status: res.status });
    if (res.status === 400 || res.status === 409 || res.status === 416) {
      return failure('invalid_payload', { status: res.status, apiMessage });
    }
    return failure('network', { status: res.status, apiMessage });
  }

  async function listDevices({ refresh = false } = {}) {
    if (!configured) return { ok: false, code: 'not_configured', message: thinqErrorText('not_configured'), devices: [] };
    if (!refresh && deviceCache.devices.length && now() - deviceCache.at < deviceTtlMs) {
      return { ok: true, devices: deviceCache.devices, cached: true };
    }
    const res = await request('/devices');
    if (!res.ok) return { ...res, devices: [] };
    const devices = normalizeDeviceList(res.data);
    deviceCache = { at: now(), devices };
    return { ok: true, devices };
  }

  async function getState(deviceId) {
    const res = await request(`/devices/${encodeURIComponent(deviceId)}/state`);
    if (!res.ok) return res;
    const state = unwrapResponse(res.data);
    if (!state) return failure('network', { status: res.status });
    return { ok: true, status: res.status, state };
  }

  async function getProfile(deviceId) {
    return request(`/devices/${encodeURIComponent(deviceId)}/profile`);
  }

  /**
   * 기기 프로필에서 지원 코스를 읽는다(기기별 캐시).
   * 프로필 조회가 실패해도 오류를 던지지 않고 빈 목록으로 돌려준다 —
   * 실계정에서 일부 모델이 프로필을 안 주더라도 나머지 화면은 그대로 보여야 한다.
   * @returns {Promise<{courses:Array,start:object|null,ok:boolean}>}
   */
  async function profileCourses(deviceId, { refresh = false } = {}) {
    const id = String(deviceId || '').trim();
    const cached = courseCache.get(id);
    const ttl = cached && cached.ok ? profileTtlMs : PROFILE_FAIL_TTL_MS;
    if (!refresh && cached && now() - cached.at < ttl) return cached.value;
    const empty = { courses: [], start: null, ok: false };
    if (!configured || !id) return empty;
    const res = await getProfile(id);
    let value = empty;
    if (res && res.ok) {
      try {
        value = {
          courses: coursesFromProfile(res.data),
          start: startOperationFromProfile(res.data),
          ok: true,
        };
      } catch (_) {
        value = { courses: [], start: null, ok: true };
      }
    }
    courseCache.set(id, { at: now(), ok: value.ok, value });
    return value;
  }

  /** 본문이 { group: { key: value } } 형태인지만 확인하고 그대로 보낸다. */
  async function control(deviceId, payload) {
    const clean = plainPayload(payload);
    if (!clean) return failure('invalid_payload');
    const res = await request(`/devices/${encodeURIComponent(deviceId)}/control`, { method: 'POST', body: clean });
    return { ...res, payload: clean };
  }

  /**
   * 스타일러·세탁기·건조기 코스 실행.
   * 프로필에서 쓰기 가능한 코스로 확인된 (group, key, value)만 보낸다 —
   * 화면·음성이 보낸 값을 그대로 LG에 넘기지 않으므로 임의 속성을 쓸 수 없다.
   * 코스 없이 호출하면 기기의 지금 코스로 START만 보낸다(프로필이 START를 광고할 때).
   */
  async function setCourse(deviceId, input = {}) {
    const found = await findDevice(deviceId);
    if (!found.ok) return found;
    const device = found.device;
    const want = input && typeof input === 'object' ? input : {};
    const group = typeof want.group === 'string' ? want.group.trim() : '';
    const key = typeof want.key === 'string' ? want.key.trim() : '';
    const raw = typeof want.value === 'string' ? want.value.trim() : '';
    const label = typeof want.label === 'string' ? want.label.trim() : '';
    const info = await profileCourses(deviceId, { refresh: Boolean(want.refresh) });
    const norm = (v) => String(v || '').toUpperCase().replace(/[\s_-]+/g, '');

    let course = null;
    if (raw || label) {
      const needle = raw || label;
      course = info.courses.find((c) => {
        if (group && c.group !== group) return false;
        if (key && c.key !== key) return false;
        return norm(c.value) === norm(needle) || norm(c.label) === norm(needle);
      }) || null;
      if (!course) {
        return failure('unsupported_feature', { device, courses: info.courses });
      }
    }

    const payload = {};
    if (course) payload[course.group] = { [course.key]: course.value };
    const start = info.start;
    if (start && (!course || course.group !== start.group)) payload.operation = { [start.key]: start.value };
    if (!Object.keys(payload).length) return failure('unsupported_feature', { device, courses: info.courses });

    const res = await control(deviceId, payload);
    if (!res.ok) return { ...res, device };
    return {
      ok: true,
      status: res.status,
      device,
      course: course ? { key: course.key, group: course.group, value: course.value, label: course.label } : null,
      started: Boolean(start),
      sent: res.payload,
    };
  }

  /**
   * 기기 상태 전환을 살펴 완료 알림을 만든다.
   * 같은 기기에서 '작동 중' → '완료/꺼짐/대기'로 바뀔 때 한 번만 남긴다.
   */
  function trackCompletion(device, summary) {
    if (!device || !summary) return;
    const before = lastRun.get(device.deviceId);
    lastRun.set(device.deviceId, { running: summary.running, currentState: summary.currentState });
    if (!before || !before.running || summary.running) return;
    // 일시정지·대기로 돌아간 것은 완료가 아니다 — 완료 상태나 전원 꺼짐만 알린다.
    if (!summary.finished && summary.currentState !== 'POWER_OFF') return;
    const copy = FINISH_MESSAGE[device.kind];
    eventSeq += 1;
    eventLog.unshift({
      id: `${device.deviceId}:${eventSeq}`,
      deviceId: device.deviceId,
      alias: device.alias,
      kind: device.kind,
      typeLabel: device.typeLabel,
      state: summary.currentState,
      at: iso(now()),
      message: copy ? `${copy.text}` : `${device.alias} 운전이 끝났어요!`,
      speech: copy ? copy.speech : `${device.alias} 운전이 끝났어요.`,
    });
    if (eventLog.length > 20) eventLog = eventLog.slice(0, 20);
  }

  /** 최근 완료 이벤트(오래된 것은 버린다). */
  function recentEvents() {
    const cutoff = now() - eventTtlMs;
    eventLog = eventLog.filter((event) => Date.parse(event.at) >= cutoff);
    return eventLog.slice();
  }

  async function setPower(deviceId, on) {
    if (typeof on !== 'boolean') return failure('invalid_payload');
    const list = await listDevices();
    if (!list.ok) return list;
    const device = list.devices.find((d) => d.deviceId === deviceId);
    if (!device) return failure('device_not_found');
    const spec = POWER[device.deviceType];
    const value = spec ? (on ? spec.on : spec.off) : null;
    if (!value) return failure('unsupported_power', { device });
    const res = await control(deviceId, { [spec.group]: { [spec.key]: value } });
    if (!res.ok) return { ...res, device };
    return { ok: true, status: res.status, device, powered: on };
  }

  /** 기기 종류 확인 — 제어 전에 종류를 맞춰 본다. */
  async function findDevice(deviceId) {
    const list = await listDevices();
    if (!list.ok) return list;
    const device = list.devices.find((d) => d.deviceId === deviceId);
    if (!device) return failure('device_not_found');
    return { ok: true, device };
  }

  /** 에어컨 목표 온도. 18~30℃ 밖이면 보내지 않는다. */
  async function setTemperature(deviceId, temperature) {
    const temp = Number(temperature);
    if (!Number.isFinite(temp) || temp < AC_TEMP_MIN || temp > AC_TEMP_MAX) return failure('invalid_payload');
    const found = await findDevice(deviceId);
    if (!found.ok) return found;
    if (found.device.deviceType !== 'DEVICE_AIR_CONDITIONER') return failure('unsupported_feature', { device: found.device });
    const value = Math.round(temp * 2) / 2;
    const res = await control(deviceId, { temperature: { targetTemperature: value } });
    if (!res.ok) return { ...res, device: found.device };
    return { ok: true, status: res.status, device: found.device, targetTemp: value };
  }

  /** 에어컨 운전 모드(냉방·제습·송풍·자동·난방). */
  async function setJobMode(deviceId, mode) {
    const jobMode = acJobMode(mode);
    if (!jobMode) return failure('invalid_payload');
    const found = await findDevice(deviceId);
    if (!found.ok) return found;
    if (found.device.deviceType !== 'DEVICE_AIR_CONDITIONER') return failure('unsupported_feature', { device: found.device });
    const res = await control(deviceId, {
      airConJobMode: { currentJobMode: jobMode },
      operation: { airConOperationMode: 'POWER_ON' },
    });
    if (!res.ok) return { ...res, device: found.device };
    return { ok: true, status: res.status, device: found.device, mode: jobMode };
  }

  /** 에어컨 바람 세기(약·중·강·자동). */
  async function setWindStrength(deviceId, wind) {
    const strength = acWindMode(wind);
    if (!strength) return failure('invalid_payload');
    const found = await findDevice(deviceId);
    if (!found.ok) return found;
    if (found.device.deviceType !== 'DEVICE_AIR_CONDITIONER') return failure('unsupported_feature', { device: found.device });
    const res = await control(deviceId, { airFlow: { windStrength: strength } });
    if (!res.ok) return { ...res, device: found.device };
    return { ok: true, status: res.status, device: found.device, wind: strength };
  }

  /** 냉장고 냉장·냉동 칸 목표 온도. */
  async function setRefrigerationTemperature(deviceId, location, temperature) {
    const where = fridgeLocation(location);
    const temp = Number(temperature);
    if (!where || !Number.isFinite(temp)) return failure('invalid_payload');
    const range = FRIDGE_RANGE[where];
    if (temp < range.min || temp > range.max) return failure('invalid_payload');
    const found = await findDevice(deviceId);
    if (!found.ok) return found;
    if (found.device.deviceType !== 'DEVICE_REFRIGERATOR') return failure('unsupported_feature', { device: found.device });
    const res = await control(deviceId, { temperature: [{ locationName: where, targetTemperature: Math.round(temp) }] });
    if (!res.ok) return { ...res, device: found.device };
    return { ok: true, status: res.status, device: found.device, location: where, targetTemp: Math.round(temp) };
  }

  /**
   * LG 에너지 응답의 껍데기를 벗긴다.
   * 실제 응답은 `{ response: { resultCode, result: { property } } }`처럼 한 겹 더 들어가 있고,
   * 예전 모양(`{ result: {...} }`)도 함께 받는다 — 벗기지 못하면 지원 기기를 미지원으로 잘못 본다.
   */
  function unwrapApiResult(data) {
    if (!data || typeof data !== 'object') return null;
    const outer = data.response && typeof data.response === 'object' ? data.response : data;
    return outer && typeof outer === 'object' ? (outer.result && typeof outer.result === 'object' ? outer.result : outer) : null;
  }

  /** 오늘 기준 날짜(YYYYMMDD, 한국 시간) — 전력 사용량 조회용. */
  function kstDay(offsetDays = 0) {
    const stamp = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(now() + offsetDays * 86_400_000));
    return stamp.replace(/-/g, '');
  }

  /** 기기별 전력 지원 여부(프로필). 실패하면 unsupported로 조용히 둔다. */
  async function energySupported(deviceId) {
    const cached = energyProfileCache.get(deviceId);
    if (cached && now() - cached.at < energyTtlMs) return cached;
    const res = await request(`/devices/energy/${encodeURIComponent(deviceId)}/profile`);
    let ok = false;
    let property = 'energyUsage';
    if (res.ok && res.data && typeof res.data === 'object') {
      const result = unwrapApiResult(res.data);
      const list = result && Array.isArray(result.property) ? result.property : [];
      const first = list[0];
      const name = typeof first === 'string' ? first.trim()
        : first && typeof first === 'object' && typeof first.property === 'string' ? first.property.trim() : '';
      if (name) {
        ok = true;
        property = name;
      }
    }
    const value = { at: now(), ok, property, status: res.status || 0 };
    energyProfileCache.set(deviceId, value);
    return value;
  }

  /** dataList의 사용량 합(Wh). 응답 모양이 달라도 숫자만 더한다. */
  function sumUsage(data, property) {
    const result = unwrapApiResult(data);
    const list = result && Array.isArray(result.dataList) ? result.dataList : [];
    let total = 0;
    let found = false;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const value = Number(item[property]);
      if (Number.isFinite(value)) {
        total += value;
        found = true;
      }
    }
    return found ? Math.round(total * 10) / 10 : null;
  }

  /**
   * 기기 전력 사용량 — 어제(일)·이번 달(월). 지원하지 않는 모델은
   * 오류를 던지지 않고 ok:false, code:unsupported_feature로 돌려준다(화면은 숨긴다).
   */
  async function energy(deviceId, { refresh = false } = {}) {
    if (!configured) return failure('not_configured');
    const cached = energyCache.get(deviceId);
    if (!refresh && cached && now() - cached.at < energyTtlMs) return { ...cached.value, cached: true };
    const support = await energySupported(deviceId);
    if (!support.ok) {
      const value = failure('unsupported_feature', { status: support.status });
      energyCache.set(deviceId, { at: now(), value });
      return value;
    }
    const yesterday = kstDay(-1);
    const thisMonth = kstDay(0).slice(0, 6);
    const daily = await request(`/devices/energy/${encodeURIComponent(deviceId)}/usage?property=${encodeURIComponent(support.property)}&period=DAILY&startDate=${yesterday}&endDate=${yesterday}`);
    const monthly = await request(`/devices/energy/${encodeURIComponent(deviceId)}/usage?property=${encodeURIComponent(support.property)}&period=MONTHLY&startDate=${thisMonth}&endDate=${thisMonth}`);
    const yesterdayWh = daily.ok ? sumUsage(daily.data, support.property) : null;
    const thisMonthWh = monthly.ok ? sumUsage(monthly.data, support.property) : null;
    if (yesterdayWh === null && thisMonthWh === null) {
      const value = failure('unsupported_feature', { status: (daily.status || monthly.status) ?? 0 });
      energyCache.set(deviceId, { at: now(), value });
      return value;
    }
    const value = {
      ok: true,
      status: daily.status || monthly.status,
      property: support.property,
      yesterdayWh,
      thisMonthWh,
      yesterdayKwh: yesterdayWh === null ? null : Math.round((yesterdayWh / 1000) * 100) / 100,
      thisMonthKwh: thisMonthWh === null ? null : Math.round((thisMonthWh / 1000) * 100) / 100,
      syncedAt: iso(now()),
    };
    energyCache.set(deviceId, { at: now(), value });
    return value;
  }

  /** 기기 목록 + 각 기기 상태 요약. 기기 하나가 실패해도 나머지는 보여 준다. */
  async function collect() {
    const list = await listDevices({ refresh: true });
    if (!list.ok) {
      return {
        ok: false,
        configured,
        connected: false,
        error: list.code || 'network',
        message: list.message || thinqErrorText(list.code),
        count: 0,
        onlineCount: 0,
        devices: [],
        events: recentEvents(),
        syncedAt: iso(now()),
      };
    }
    const devices = [];
    let onlineCount = 0;
    for (const device of list.devices) {
      const state = await getState(device.deviceId);
      const capability = powerCapability(device.deviceType);
      const summary = state.ok ? summarizeState(device.deviceType, state.state) : null;
      if (state.ok) onlineCount += 1;
      if (state.ok) trackCompletion(device, summary);
      devices.push({
        ...device,
        online: state.ok,
        error: state.ok ? null : state.code || 'network',
        stateText: state.ok ? describeState(device.deviceType, summary) : state.code === 'offline' ? '연결 끊김' : '상태를 읽지 못했어요',
        power: { supported: capability.supported, canOn: capability.canOn, canOff: capability.canOff },
        summary,
        /** 코스 드롭다운 — 프로필에서 확인한 쓰기 가능 코스(스타일러·세탁기·건조기만). */
        courses: [],
        courseStart: false,
      });
    }
    // 코스 목록은 프로필에서만 읽는다 — 연결된 세탁기·건조기·스타일러끼리 한 번에,
    // 기기별 캐시(30분)라 매 폴링마다 LG를 부르지 않는다.
    const courseTargets = devices.filter((d) => d.online && COURSE_KINDS.has(d.kind));
    if (courseTargets.length) {
      const infos = await Promise.all(courseTargets.map((d) => profileCourses(d.deviceId)));
      courseTargets.forEach((device, index) => {
        const info = infos[index] || { courses: [], start: null };
        device.courses = info.courses;
        device.courseStart = Boolean(info.start);
      });
    }
    const connected = onlineCount > 0;
    return {
      ok: true,
      configured: true,
      connected,
      error: connected ? null : 'offline',
      count: devices.length,
      onlineCount,
      devices,
      events: recentEvents(),
      syncedAt: iso(now()),
    };
  }

  async function snapshot({ refresh = false } = {}) {
    if (!configured) {
      return {
        ok: false,
        configured: false,
        connected: false,
        mode: 'simulation',
        error: 'not_configured',
        message: thinqErrorText('not_configured'),
        count: 0,
        onlineCount: 0,
        devices: [],
        events: [],
        syncedAt: null,
      };
    }
    if (!refresh && snapshotCache.value && now() - snapshotCache.at < snapshotTtlMs) {
      return { ...snapshotCache.value, cached: true };
    }
    if (inflightSnapshot) return inflightSnapshot;
    inflightSnapshot = collect()
      .then((value) => {
        snapshotCache = { at: now(), value };
        return value;
      })
      .finally(() => {
        inflightSnapshot = null;
      });
    return inflightSnapshot;
  }

  /** /api/status용 — 캐시만 돌려주고, 오래됐으면 뒤에서 새로 읽는다. */
  function status() {
    if (!configured) {
      return { configured: false, mode: 'simulation', connected: false, count: 0, onlineCount: 0, error: 'not_configured', syncedAt: null };
    }
    const cached = snapshotCache.value;
    const stale = !cached || now() - snapshotCache.at >= snapshotTtlMs;
    if (stale && !inflightSnapshot) {
      snapshot({ refresh: true }).catch(() => {});
    }
    if (!cached) {
      return { configured: true, mode: 'live', connected: false, count: 0, onlineCount: 0, error: inflightSnapshot ? 'syncing' : null, syncedAt: null };
    }
    return {
      configured: true,
      mode: 'live',
      connected: cached.connected,
      count: cached.count,
      onlineCount: cached.onlineCount,
      error: cached.error,
      syncedAt: cached.syncedAt,
    };
  }

  /** 이름(별칭·종류)이나 deviceId로 기기를 찾는다 — 음성·명령 라우팅용. */
  async function resolveDevice(target) {
    const list = await listDevices();
    if (!list.ok) return list;
    const raw = String(target || '').trim();
    if (!raw) return { ok: false, code: 'device_not_found', message: thinqErrorText('device_not_found') };
    const byId = raw.replace(/^thinq[.:]/i, '');
    const exact = list.devices.find((d) => d.deviceId === byId);
    if (exact) return { ok: true, device: exact };
    const needle = byId.replace(/\s+/g, '');
    const named = list.devices.find((d) => d.alias.replace(/\s+/g, '') === needle)
      || list.devices.find((d) => d.alias.replace(/\s+/g, '').includes(needle) && needle.length >= 2);
    if (named) return { ok: true, device: named };
    return { ok: false, code: 'device_not_found', message: thinqErrorText('device_not_found') };
  }

  return {
    configured,
    mode: configured ? 'live' : 'simulation',
    base,
    listDevices,
    getState,
    getProfile,
    control,
    setPower,
    setTemperature,
    setJobMode,
    setWindStrength,
    setRefrigerationTemperature,
    setCourse,
    profileCourses,
    energy,
    events: recentEvents,
    snapshot,
    status,
    resolveDevice,
  };
}
