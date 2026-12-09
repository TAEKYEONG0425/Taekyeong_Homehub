/**
 * 시간 예약(루틴) — 정해진 시각에 가전을 켜고 끈다.
 *
 * 왜 서버가 들고 있어야 하나: 아이패드 화면은 60초 조작이 없으면 액자로 돌아가고,
 * 브라우저(Safari)는 탭을 오래 두면 setInterval을 멈춘다. 그래서 "매일 아침 7시 40분에
 * 티비 켜기"는 화면이 아니라 서버가 시계를 보고 실행해야 한다.
 *
 * 두 갈래로 실행한다(둘 다 `commands.mjs`의 executor를 그대로 거친다).
 *   - 공식 ThinQ API 기기: 서버가 직접 ThinQ로 보낸다(에어컨·세탁기·건조기 …).
 *   - ThinQ 앱에만 있는 기기(TV·조명·난방·환기·가스밸브): 링콩 릴레이 큐에 넣는다.
 *
 * 안전: 주방 가스밸브는 **닫기(잠그기)만**. 예약을 만들 때도, 실행할 때도 막는다.
 * 예약은 `data/state.json`의 `state.routines`에 남고, 같은 분에 두 번 실행되지 않도록
 * `lastRunKey`('YYYY-MM-DD HH:MM')를 함께 저장한다(서버를 다시 켜도 유지).
 */
import { clampNumber, iso, newId } from './util.mjs';
import { dayStamp, parseDateOnly } from './dday.mjs';
import { AC_MODES } from './devices.mjs';
import { APP_DEVICES, appActionLabel, actionSupported, canonicalAction, deviceById, gasOpenError } from './thinq-app.mjs';
import { AC_WIND_LABELS, acWindMode } from './thinq.mjs';

export const ROUTINE_TYPES = ['once', 'daily', 'weekdays'];
export const ROUTINE_LIMIT = 60;
export const DAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'];
/** 서버가 예약을 확인하는 주기(30초). 1분 안에 두 번은 확인하므로 예약 시각을 놓치지 않는다. */
export const DEFAULT_TICK_MS = 30_000;
/** 예약 시각이 지난 뒤 이만큼까지는 '도래'로 본다(서버가 잠깐 멈췄다 와도 한 번은 실행). */
export const DEFAULT_GRACE_MS = 120_000;

const NAME_MAX = 40;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const OPTION_KEYS = ['temperature', 'mode', 'wind', 'brightness_pct', 'volume', 'muted', 'delta', 'source'];

const WEEKDAY_BY_NAME = {
  일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6,
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

/* ------------------------------------------------------------------ 기기 목록 */

const AC_ACTIONS = [
  { action: 'turn_on', label: '켜기', options: ['temperature', 'mode', 'wind'] },
  { action: 'turn_off', label: '끄기' },
  { action: 'set_temperature', label: '온도 맞추기', options: ['temperature'] },
  { action: 'set_hvac_mode', label: '모드 바꾸기', options: ['mode'] },
  { action: 'set_fan_mode', label: '바람 세기', options: ['wind'] },
];

const OFFICIAL_TARGETS = [
  {
    route: 'thinq',
    target: 'climate.living_aircon',
    label: '거실 에어컨',
    icon: '❄️',
    kind: 'aircon',
    actions: AC_ACTIONS,
  },
  {
    route: 'thinq',
    target: 'sensor.living_washer',
    label: '세탁기',
    icon: '🧺',
    kind: 'washer',
    actions: [
      { action: 'start', label: '시작' },
      { action: 'pause', label: '일시정지' },
      { action: 'turn_off', label: '끄기' },
    ],
  },
  { route: 'thinq', target: 'sensor.living_dryer', label: '건조기', icon: '🌀', kind: 'dryer', actions: [{ action: 'turn_off', label: '끄기' }] },
  { route: 'thinq', target: 'sensor.living_dishwasher', label: '식기세척기', icon: '🍽️', kind: 'dishwasher', actions: [{ action: 'turn_off', label: '끄기' }] },
  { route: 'thinq', target: 'sensor.living_styler', label: '스타일러', icon: '👔', kind: 'styler', actions: [{ action: 'turn_off', label: '끄기' }] },
  { route: 'thinq', target: 'sensor.living_refrigerator', label: '냉장고', icon: '🧊', kind: 'refrigerator', actions: [{ action: 'turn_off', label: '끄기' }] },
  /** `thinq.<기기 별칭>` — "안방 에어컨"처럼 말해 만든 예약(집에 에어컨이 여러 대). */
  { route: 'thinq', target: 'thinq.안방에어컨', label: '안방 에어컨', icon: '❄️', kind: 'aircon', actions: AC_ACTIONS },
];

function appActionText(device, action) {
  if (action === 'turn_on') return '켜기';
  if (action === 'turn_off') return device.closeOnly ? '잠그기' : '끄기';
  if (action === 'toggle') return '전원 전환';
  return appActionLabel(device, action);
}

function appTargets() {
  return APP_DEVICES.map((device) => {
    const actions = [];
    for (const raw of device.actions) {
      const action = canonicalAction(raw);
      if (actions.some((item) => item.action === action)) continue;
      actions.push({ action, label: appActionText(device, action) });
    }
    return {
      route: 'thinqapp',
      target: device.id,
      label: device.label,
      icon: device.icon,
      kind: device.kind,
      closeOnly: Boolean(device.closeOnly),
      actions,
    };
  });
}

/** 화면·음성이 함께 쓰는 예약 대상 목록(공식 ThinQ + ThinQ 앱 기기). */
export const ROUTINE_TARGETS = [...OFFICIAL_TARGETS, ...appTargets()];

const TARGET_BY_KEY = new Map(ROUTINE_TARGETS.map((item) => [`${item.route}|${item.target}`, item]));

export function routineTarget(route, target) {
  return TARGET_BY_KEY.get(`${route}|${target}`) ?? null;
}

/** `thinq.<별칭>`처럼 목록에 없는 공식 기기 이름도 허용한다(실행할 때 별칭으로 찾는다). */
function looksLikeThinqAlias(route, target) {
  return route === 'thinq' && /^thinq[.:][^\s]{1,30}$/.test(target);
}

/** 그 기기에서 할 수 있는 동작 이름 목록. */
function allowedActions(route, target) {
  const known = routineTarget(route, target);
  if (known) return known.actions;
  if (looksLikeThinqAlias(route, target)) {
    return [
      { action: 'turn_on', label: '켜기', options: ['temperature', 'mode', 'wind'] },
      { action: 'turn_off', label: '끄기' },
      { action: 'set_temperature', label: '온도 맞추기', options: ['temperature'] },
      { action: 'set_hvac_mode', label: '모드 바꾸기', options: ['mode'] },
      { action: 'set_fan_mode', label: '바람 세기', options: ['wind'] },
    ];
  }
  return null;
}

/* ------------------------------------------------------------------ 값 다듬기 */

export function normalizeTime(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const match = TIME_RE.exec(raw);
  return match ? `${match[1]}:${match[2]}` : null;
}

export function normalizeDays(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/) : [];
  const out = [];
  for (const raw of list) {
    let day = null;
    if (typeof raw === 'number' || /^\d$/.test(String(raw))) {
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 0 && n <= 6) day = n;
    } else if (typeof raw === 'string') {
      const key = raw.trim().toLowerCase().replace(/요일$/, '');
      if (key in WEEKDAY_BY_NAME) day = WEEKDAY_BY_NAME[key];
    }
    if (day !== null && !out.includes(day)) out.push(day);
  }
  return out.sort((a, b) => a - b);
}

/** 동작에 딸린 값(온도·모드·바람·밝기)만 골라 정리한다. */
function cleanParams(params = {}) {
  const src = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  const out = {};
  if (src.temperature !== undefined && src.temperature !== null && src.temperature !== '') {
    const temp = clampNumber(src.temperature, 16, 30);
    if (temp !== null) out.temperature = temp;
  }
  if (typeof src.mode === 'string' && AC_MODES.includes(src.mode.trim())) out.mode = src.mode.trim();
  if (src.wind !== undefined && src.wind !== null) {
    const wind = acWindMode(src.wind);
    if (wind) out.wind = AC_WIND_LABELS[wind] || wind;
  }
  if (src.brightness_pct !== undefined && src.brightness_pct !== null && src.brightness_pct !== '') {
    const pct = clampNumber(src.brightness_pct, 0, 100);
    if (pct !== null) out.brightness_pct = Math.round(pct);
  }
  for (const key of ['volume', 'muted', 'delta', 'source']) {
    if (src[key] !== undefined && src[key] !== null) out[key] = src[key];
  }
  return out;
}

/** 목록에 있는 값만 남긴다(잘못 들어온 키가 상태 파일에 쌓이지 않게). */
function pickParams(params) {
  const out = {};
  for (const key of OPTION_KEYS) {
    if (params && params[key] !== undefined) out[key] = params[key];
  }
  return out;
}

/* ------------------------------------------------------------------ 달력 계산 */

const zoneFormatters = new Map();

function partsFormatter(timeZone, withWeekday) {
  const key = `${timeZone}|${withWeekday ? 'w' : 'n'}`;
  if (!zoneFormatters.has(key)) {
    zoneFormatters.set(key, new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      ...(withWeekday ? { weekday: 'short' } : {}),
    }));
  }
  return zoneFormatters.get(key);
}

const WEEKDAY_SHORT = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** 그 시각의 홈허브 시간대 달력 값 — 날짜·시각·요일·그날의 초. */
export function clockInfo(at = Date.now(), timeZone = 'Asia/Seoul') {
  const date = new Date(at);
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  const parts = partsFormatter(timeZone, true).formatToParts(safe);
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  const year = Number(get('year')) || 0;
  const month = Number(get('month')) || 1;
  const day = Number(get('day')) || 1;
  const hour = Number(get('hour')) % 24 || 0;
  const minute = Number(get('minute')) || 0;
  const second = Number(get('second')) || 0;
  const weekdayRaw = get('weekday');
  const weekday = weekdayRaw in WEEKDAY_SHORT
    ? WEEKDAY_SHORT[weekdayRaw]
    : new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return {
    stamp: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday,
    secondOfDay: hour * 3600 + minute * 60 + second,
  };
}

const DAY_MS = 86_400_000;

function shiftDate(stamp, days) {
  const base = Date.parse(`${stamp}T00:00:00Z`);
  if (Number.isNaN(base)) return stamp;
  return new Date(base + days * DAY_MS).toISOString().slice(0, 10);
}

/** 그 시간대에서 'YYYY-MM-DD HH:MM'이 가리키는 순간(ms). 서머타임이 있어도 한 번 더 맞춘다. */
export function zonedEpoch(dateStamp, time, timeZone = 'Asia/Seoul') {
  const d = parseDateOnly(dateStamp);
  const t = normalizeTime(time);
  if (!d || !t) return null;
  const [year, month, day] = d.split('-').map(Number);
  const [hour, minute] = t.split(':').map(Number);
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offsetAt = (at) => {
    const info = clockInfo(at, timeZone);
    const asUtc = Date.UTC(info.year, info.month - 1, info.day, info.hour, info.minute, info.second);
    return asUtc - Math.floor(at / 1000) * 1000;
  };
  const first = offsetAt(guess);
  let at = guess - first;
  const second = offsetAt(at);
  if (second !== first) at = guess - second;
  return at;
}

/* ------------------------------------------------------------------ 도래 판정 */

/**
 * 지금 이 예약이 도래했는가. 도래했으면 실행에 쓸 열쇠(`'YYYY-MM-DD HH:MM'`)를 돌려준다.
 * 같은 분에 두 번 실행되지 않도록 `lastRunKey`와 비교한다.
 */
export function dueOccurrence(routine, at = Date.now(), { timeZone = 'Asia/Seoul', graceMs = DEFAULT_GRACE_MS } = {}) {
  if (!routine || routine.enabled === false) return null;
  const time = normalizeTime(routine.time);
  if (!time) return null;
  const info = clockInfo(at, timeZone);
  const [hour, minute] = time.split(':').map(Number);
  const dueSecond = hour * 3600 + minute * 60;

  const matches = (stamp, weekday) => {
    if (routine.type === 'once') return routine.date === stamp;
    if (routine.type === 'weekdays') return Array.isArray(routine.days) && routine.days.includes(weekday);
    return routine.type === 'daily';
  };

  const check = (stamp, weekday, endOfDayBonus) => {
    if (!matches(stamp, weekday)) return null;
    const delta = info.secondOfDay + endOfDayBonus - dueSecond;
    if (delta < 0 || delta * 1000 > graceMs) return null;
    const key = `${stamp} ${time}`;
    if (routine.lastRunKey === key) return null;
    return { date: stamp, time, key, delayedSec: delta };
  };

  return check(info.stamp, info.weekday, 0)
    || check(shiftDate(info.stamp, -1), (info.weekday + 6) % 7, 86_400);
}

/** 다음에 울릴 시각(ms). 앞으로 8일 안에 없으면 null. */
export function nextRunAt(routine, at = Date.now(), { timeZone = 'Asia/Seoul' } = {}) {
  if (!routine || routine.enabled === false) return null;
  const time = normalizeTime(routine.time);
  if (!time) return null;
  const info = clockInfo(at, timeZone);
  for (let offset = 0; offset <= 8; offset += 1) {
    const stamp = shiftDate(info.stamp, offset);
    const weekday = (info.weekday + offset) % 7;
    if (routine.type === 'once' && routine.date !== stamp) continue;
    if (routine.type === 'weekdays' && !(Array.isArray(routine.days) && routine.days.includes(weekday))) continue;
    const epoch = zonedEpoch(stamp, time, timeZone);
    if (epoch === null) continue;
    // 이미 실행한 그 분은 다음 실행으로 치지 않는다(실행 직후 '다음'은 내일).
    if (routine.lastRunKey === `${stamp} ${time}`) continue;
    if (epoch > at) return epoch;
    // 지금 이 분이 예약 시각이면(아직 실행 전) 지금을 다음 시각으로 본다.
    if (offset === 0 && epoch <= at && epoch > at - 60_000) return epoch;
  }
  return null;
}

/* ------------------------------------------------------------------ 예약 만들기 */

function dayListText(days) {
  const list = normalizeDays(days);
  if (!list.length) return '';
  if (list.length === 7) return '매일';
  if (list.join(',') === '1,2,3,4,5') return '평일';
  if (list.join(',') === '0,6') return '주말';
  return list.map((day) => DAY_LABELS[day]).join('·');
}

/** 화면에 그대로 쓰는 반복 설명 — '매일 07:40', '평일 07:00', '2026-12-11 08:00 한 번'. */
export function repeatText(routine) {
  const time = normalizeTime(routine.time) || '--:--';
  if (routine.type === 'once') return `${routine.date || '날짜 없음'} ${time} 한 번`;
  if (routine.type === 'weekdays') {
    const days = dayListText(routine.days);
    return `${days || '요일 없음'} ${time}`;
  }
  return `매일 ${time}`;
}

function labelOf(route, target, action) {
  const known = routineTarget(route, target);
  const label = known ? known.label : target;
  const actions = allowedActions(route, target) || [];
  const found = actions.find((item) => item.action === action);
  return { targetLabel: label, actionLabel: found ? found.label : action };
}

/**
 * 예약 하나를 검사해 저장할 모양으로 만든다. 잘못됐으면 `{ ok:false, code, status, message }`.
 * 가스밸브 열기는 여기서 먼저 막는다(실행 단계에서도 한 번 더 막는다).
 */
export function buildRoutine(body = {}, { now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  const src = body && typeof body === 'object' ? body : {};
  const route = String(src.route || '').trim().toLowerCase();
  const target = String(src.target || '').trim();
  if (route !== 'thinq' && route !== 'thinqapp') {
    return { ok: false, code: 'invalid_route', status: 400, message: '예약은 공식 ThinQ 기기(thinq)나 ThinQ 앱 기기(thinqapp)만 할 수 있어요.' };
  }
  if (!target) return { ok: false, code: 'missing_target', status: 400, message: '예약할 기기를 골라 주세요.' };
  const actions = allowedActions(route, target);
  if (!actions) return { ok: false, code: 'unknown_target', status: 404, message: '그 기기는 예약 목록에 없어요.' };

  const action = canonicalAction(src.action);
  if (!action) return { ok: false, code: 'missing_action', status: 400, message: '예약할 동작(켜기·끄기 등)을 골라 주세요.' };
  if (route === 'thinqapp') {
    const device = deviceById(target);
    const unsafe = gasOpenError(device, action);
    if (unsafe) return { ok: false, code: 'unsafe_action', status: 400, message: unsafe };
    if (!actionSupported(device, action)) {
      const names = actions.map((item) => item.label).join('·');
      return { ok: false, code: 'unsupported_action', status: 400, message: `${device.label}는 ${names}만 예약할 수 있어요.` };
    }
  } else if (looksLikeThinqAlias(route, target)) {
    if (!['turn_on', 'turn_off', 'set_temperature', 'set_hvac_mode', 'set_fan_mode'].includes(action)) {
      return { ok: false, code: 'unsupported_action', status: 400, message: '그 에어컨 동작은 예약할 수 없어요.' };
    }
  } else if (!actions.some((item) => item.action === action)) {
    const names = actions.map((item) => item.label).join('·');
    return { ok: false, code: 'unsupported_action', status: 400, message: `${labelOf(route, target, action).targetLabel}는 ${names}만 예약할 수 있어요.` };
  }

  const type = String(src.type || 'daily').trim().toLowerCase();
  if (!ROUTINE_TYPES.includes(type)) {
    return { ok: false, code: 'invalid_type', status: 400, message: '반복은 한 번만(once)·매일(daily)·요일별(weekdays) 중 하나예요.' };
  }
  const time = normalizeTime(src.time);
  if (!time) return { ok: false, code: 'invalid_time', status: 400, message: '시각을 07:40처럼 HH:MM으로 보내 주세요.' };

  let date = null;
  let days = [];
  if (type === 'once') {
    date = parseDateOnly(src.date);
    if (!date) return { ok: false, code: 'invalid_date', status: 400, message: '한 번만 하는 예약은 날짜(YYYY-MM-DD)가 필요해요.' };
    const at = zonedEpoch(date, time, timeZone);
    if (at === null) return { ok: false, code: 'invalid_date', status: 400, message: '날짜를 읽지 못했어요.' };
    if (at + DEFAULT_GRACE_MS < now) {
      return { ok: false, code: 'past_time', status: 400, message: '이미 지난 시각이에요. 앞으로의 날짜·시각으로 잡아 주세요.' };
    }
  }
  if (type === 'weekdays') {
    days = normalizeDays(src.days);
    if (!days.length) return { ok: false, code: 'invalid_days', status: 400, message: '요일별 예약은 요일을 하나 이상 골라 주세요.' };
  }

  const params = cleanParams(src.params);

  // 동작에 꼭 필요한 값이 빠졌는지 — "온도 맞추기"인데 온도가 없으면 실행할 수 없다.
  if (action === 'set_temperature' && params.temperature === undefined) {
    return { ok: false, code: 'missing_temperature', status: 400, message: '온도를 16~30도 사이로 함께 보내 주세요.' };
  }
  if (action === 'set_hvac_mode' && !params.mode) {
    return { ok: false, code: 'missing_mode', status: 400, message: `모드는 ${AC_MODES.join('·')} 중 하나로 보내 주세요.` };
  }
  if (action === 'set_fan_mode' && !params.wind) {
    return { ok: false, code: 'missing_wind', status: 400, message: '바람은 약·중·강·자동 중 하나로 보내 주세요.' };
  }

  const { targetLabel, actionLabel } = labelOf(route, target, action);
  const name = typeof src.name === 'string' && src.name.trim()
    ? src.name.trim().slice(0, NAME_MAX)
    : `${targetLabel} ${actionLabel}`.slice(0, NAME_MAX);

  return {
    ok: true,
    item: {
      name,
      route,
      target,
      action,
      params,
      type,
      date,
      time,
      days,
      enabled: src.enabled === undefined ? true : Boolean(src.enabled),
    },
  };
}

/* ------------------------------------------------------------------ 저장·조회 */

function sanitizeCommandTarget(item) {
  // 저장 파일이 손으로 바뀌어도 실행 대상이 기기 경로를 벗어나지 않게 한다.
  const route = item.route === 'thinqapp' ? 'thinqapp' : item.route === 'thinq' ? 'thinq' : null;
  if (!route) return null;
  const target = typeof item.target === 'string' ? item.target.trim().slice(0, 60) : '';
  if (!target) return null;
  return { route, target };
}

export function sanitizeRoutine(item) {
  if (!item || typeof item !== 'object') return null;
  const id = typeof item.id === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(item.id) ? item.id : newId('rt');
  const target = sanitizeCommandTarget(item);
  if (!target) return null;
  const type = ROUTINE_TYPES.includes(item.type) ? item.type : 'daily';
  const time = normalizeTime(item.time);
  if (!time) return null;
  const action = canonicalAction(item.action);
  if (!action) return null;
  const days = normalizeDays(item.days);
  if (type === 'weekdays' && !days.length) return null;
  const date = type === 'once' ? parseDateOnly(item.date) : null;
  if (type === 'once' && !date) return null;
  // 저장된 예약도 가스밸브 열기는 살리지 않는다.
  if (target.route === 'thinqapp' && gasOpenError(deviceById(target.target), action)) return null;
  const lastResultRaw = item.lastResult && typeof item.lastResult === 'object' ? item.lastResult : null;
  return {
    id,
    name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, NAME_MAX) : '예약',
    route: target.route,
    target: target.target,
    action,
    params: pickParams(cleanParams(item.params)),
    type,
    date,
    time,
    days,
    enabled: item.enabled === false ? false : true,
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : iso(),
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : iso(),
    lastRunKey: typeof item.lastRunKey === 'string' ? item.lastRunKey : null,
    lastRunAt: typeof item.lastRunAt === 'string' ? item.lastRunAt : null,
    lastResult: lastResultRaw
      ? {
        ok: Boolean(lastResultRaw.ok),
        message: typeof lastResultRaw.message === 'string' ? lastResultRaw.message.slice(0, 200) : '',
      }
      : null,
    runCount: Number.isFinite(Number(item.runCount)) ? Math.max(0, Math.floor(Number(item.runCount))) : 0,
  };
}

export function normalizeRoutines(saved) {
  if (!Array.isArray(saved)) return [];
  return saved.map(sanitizeRoutine).filter(Boolean).slice(0, ROUTINE_LIMIT);
}

export function findRoutine(state, id) {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key) return null;
  return (state.routines || []).find((item) => item.id === key) || null;
}

export function addRoutine(state, body = {}, { now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  if (!Array.isArray(state.routines)) state.routines = [];
  if (state.routines.length >= ROUTINE_LIMIT) {
    return { ok: false, code: 'too_many', status: 409, message: `예약은 ${ROUTINE_LIMIT}개까지 만들 수 있어요.` };
  }
  const built = buildRoutine(body, { now, timeZone });
  if (!built.ok) return built;
  const t = new Date(now);
  const item = {
    id: newId('rt'),
    ...built.item,
    createdAt: iso(t.getTime()),
    updatedAt: iso(t.getTime()),
    lastRunKey: null,
    lastRunAt: null,
    lastResult: null,
    runCount: 0,
  };
  state.routines.push(item);
  return { ok: true, item };
}

export function updateRoutine(state, id, body = {}, { now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  const current = findRoutine(state, id);
  if (!current) return { ok: false, code: 'unknown_routine', status: 404, message: '그 예약을 찾지 못했어요.' };
  const src = body && typeof body === 'object' ? body : {};
  // 이름·시각만 바꾸는 요청도 있으므로 지금 값 위에 덮어 다시 검사한다.
  const merged = {
    name: src.name !== undefined ? src.name : current.name,
    route: src.route !== undefined ? src.route : current.route,
    target: src.target !== undefined ? src.target : current.target,
    action: src.action !== undefined ? src.action : current.action,
    params: src.params !== undefined ? src.params : current.params,
    type: src.type !== undefined ? src.type : current.type,
    date: src.date !== undefined ? src.date : current.date,
    time: src.time !== undefined ? src.time : current.time,
    days: src.days !== undefined ? src.days : current.days,
    enabled: src.enabled !== undefined ? src.enabled : current.enabled,
  };
  // 이미 실행한 '한 번' 예약의 시각을 그대로 두고 켜기만 하면 다시 울리지 않는다 — 그게 맞다.
  const built = buildRoutine(merged, { now, timeZone });
  if (!built.ok) return built;
  Object.assign(current, built.item, { updatedAt: iso(now) });
  return { ok: true, item: current };
}

export function removeRoutine(state, id) {
  const current = findRoutine(state, id);
  if (!current) return { ok: false, code: 'unknown_routine', status: 404, message: '그 예약을 찾지 못했어요.' };
  state.routines = state.routines.filter((item) => item.id !== current.id);
  return { ok: true, id: current.id };
}

/** 화면이 그릴 목록. 시간 순으로 정렬하고 다음 실행 시각·마지막 실행 결과를 함께 준다. */
export function snapshotRoutines(state, { now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  const list = Array.isArray(state.routines) ? state.routines : [];
  return list
    .map((item) => {
      const { targetLabel, actionLabel } = labelOf(item.route, item.target, item.action);
      const next = nextRunAt(item, now, { timeZone });
      return {
        ...item,
        targetLabel,
        actionLabel,
        repeatText: repeatText(item),
        daysText: dayListText(item.days),
        nextRunAt: next === null ? null : iso(next),
      };
    })
    .sort((a, b) => {
      if (a.time !== b.time) return a.time < b.time ? -1 : 1;
      return String(a.createdAt).localeCompare(String(b.createdAt));
    });
}

/* ------------------------------------------------------------------ 스케줄러 */

/**
 * 예약 실행기. `execute`는 `commands.mjs`의 executor.execute이고, 서버가 만든 뒤
 * 넘겨준다(순환 참조를 피하려고 함수로 받는다).
 */
export function createRoutines({ state, config = {}, now = Date.now, execute, save = () => {} } = {}) {
  const timeZone = config.timezone || 'Asia/Seoul';
  const tickMs = Number.isFinite(config.routineTickMs) ? config.routineTickMs : DEFAULT_TICK_MS;
  const graceMs = Number.isFinite(config.routineGraceMs) ? config.routineGraceMs : DEFAULT_GRACE_MS;
  if (!Array.isArray(state.routines)) state.routines = [];
  let timer = null;
  let ticking = false;

  async function runOne(item, occurrence) {
    const at = iso(now());
    item.lastRunKey = occurrence.key;
    item.lastRunAt = at;
    item.runCount = (Number(item.runCount) || 0) + 1;
    if (item.type === 'once') item.enabled = false;

    // 실행 단계에서도 가스밸브 열기는 막는다(저장 파일이 바뀌었더라도).
    const unsafe = item.route === 'thinqapp' ? gasOpenError(deviceById(item.target), item.action) : null;
    if (unsafe) {
      item.lastResult = { ok: false, message: unsafe };
      save();
      return { ok: false, code: 'unsafe_action', message: unsafe };
    }

    let result;
    try {
      result = await execute({ route: item.route, target: item.target, action: item.action, params: { ...item.params } });
    } catch (error) {
      result = { ok: false, message: `예약을 실행하다 문제가 생겼어요. (${error?.message || 'unknown'})` };
    }
    const message = typeof result?.message === 'string' && result.message ? result.message : result?.ok ? '예약을 실행했어요.' : '예약을 실행하지 못했어요.';
    item.lastResult = { ok: Boolean(result?.ok), message: message.slice(0, 200) };
    save();
    return { ok: Boolean(result?.ok), message };
  }

  /** 지금 도래한 예약을 차례로 실행한다. 테스트는 이걸 직접 부른다. */
  async function tick(at = now()) {
    if (ticking) return { ok: true, ran: 0, skipped: true };
    ticking = true;
    const ran = [];
    try {
      const due = [];
      for (const item of state.routines) {
        const occurrence = dueOccurrence(item, at, { timeZone, graceMs });
        if (occurrence) due.push({ item, occurrence });
      }
      for (const { item, occurrence } of due) {
        const result = await runOne(item, occurrence);
        ran.push({ id: item.id, name: item.name, key: occurrence.key, ok: result.ok, message: result.message || null });
      }
    } finally {
      ticking = false;
    }
    return { ok: true, ran: ran.length, runs: ran };
  }

  /** 30초마다 도래한 예약을 확인한다. 서버 종료 시 stop()으로 정리한다. */
  function start({ intervalMs = tickMs } = {}) {
    if (timer) return { ok: true, already: true, intervalMs };
    timer = setInterval(() => {
      tick().catch(() => {});
    }, Math.max(5000, Number(intervalMs) || tickMs));
    if (typeof timer.unref === 'function') timer.unref();
    return { ok: true, intervalMs: Math.max(5000, Number(intervalMs) || tickMs) };
  }

  function stop() {
    if (!timer) return { ok: true, already: true };
    clearInterval(timer);
    timer = null;
    return { ok: true, stopped: true };
  }

  /** 예약을 만들고·고치고·지운 뒤에는 바로 저장한다(서버를 다시 켜도 남아 있게). */
  function persist(result) {
    if (result && result.ok) save();
    return result;
  }

  return {
    tick,
    start,
    stop,
    get running() { return Boolean(timer); },
    targets: ROUTINE_TARGETS,
    list: (at = now()) => snapshotRoutines(state, { now: at, timeZone }),
    add: (body) => persist(addRoutine(state, body, { now: now(), timeZone })),
    update: (id, body) => persist(updateRoutine(state, id, body, { now: now(), timeZone })),
    remove: (id) => persist(removeRoutine(state, id)),
  };
}
