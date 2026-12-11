/**
 * 오늘 일정 — 대기 화면 왼쪽의 캘린더 카드.
 *
 * 일정은 state.events에 날짜(YYYY-MM-DD)와 시각(HH:MM)으로 저장한다.
 * '오늘'은 홈허브 시간대 기준이며, 화면은 오늘 것만 시각 순으로 받는다.
 * 구글 캘린더 같은 바깥 연동은 나중에 이 목록을 채우는 쪽으로 붙이면 되고,
 * 여기서는 홈허브가 직접 들고 있는 일정을 다룬다.
 */
import { newId, iso, isSafeId } from './util.mjs';
import { dayStamp, parseDateOnly } from './dday.mjs';

export const EVENT_LIMIT = 200;
const KEEP_DAYS = 180;
const TITLE_MAX = 60;
const NOTE_MAX = 120;
const ICON_MAX = 8;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** 일정 출처 — 손으로 넣은 일정(manual)과 타임트리에서 읽어 온 일정(timetree). */
export const EVENT_SOURCES = ['manual', 'timetree'];
const SOURCE_REF_RE = /^[A-Za-z0-9_-]{1,64}$/;
const EXTERNAL_ID_RE = /^[A-Za-z0-9_:.#@=+-]{1,160}$/;

/** 'HH:MM' 24시간 표기만 받는다. */
export function parseTimeOnly(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const match = TIME_RE.exec(raw);
  return match ? `${match[1]}:${match[2]}` : null;
}

function textOf(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function noteOf(value) {
  const note = textOf(value, NOTE_MAX);
  return note || null;
}

function iconOf(value) {
  const icon = textOf(value, ICON_MAX);
  return icon || null;
}

function bad(code, message) {
  return { ok: false, status: 400, code, message };
}

function sourceRefOf(value) {
  const ref = textOf(value, 64);
  return SOURCE_REF_RE.test(ref) ? ref : null;
}

function externalIdOf(value) {
  const id = textOf(value, 160);
  return EXTERNAL_ID_RE.test(id) ? id : null;
}

/**
 * 일정 한 건을 저장 가능한 모양으로 다듬는다.
 * 손으로 넣은 일정은 source: 'manual'로, 타임트리에서 온 일정은 source: 'timetree'와
 * sourceRef(캘린더 id 또는 'ics')·externalId를 함께 남겨 동기화 때 안전하게 갱신한다.
 */
export function sanitizeEvent(item) {
  if (!item || typeof item !== 'object') return null;
  const title = textOf(item.title, TITLE_MAX);
  const date = parseDateOnly(item.date);
  if (!title || !date) return null;
  const time = parseTimeOnly(item.time);
  const source = item.source === 'timetree' ? 'timetree' : 'manual';
  const endDate = parseDateOnly(item.endDate);
  const endTime = parseTimeOnly(item.endTime);
  const base = {
    id: isSafeId(item.id) ? item.id : newId('evt'),
    title,
    date,
    time,
    note: noteOf(item.note),
    icon: iconOf(item.icon),
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : iso(),
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : iso(),
    source,
  };
  if (source === 'timetree') {
    base.sourceRef = sourceRefOf(item.sourceRef) || sourceRefOf(item.calendarId) || 'ics';
    base.externalId = externalIdOf(item.externalId);
    base.allDay = Boolean(item.allDay) || !time;
    base.endDate = endDate && endDate >= date ? endDate : null;
    base.endTime = endTime && endTime !== time ? endTime : null;
  }
  return base;
}

export function normalizeEvents(saved) {
  if (!Array.isArray(saved)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of saved) {
    const item = sanitizeEvent(raw);
    if (!item) continue;
    if (seen.has(item.id)) item.id = newId('evt');
    seen.add(item.id);
    out.push(item);
    if (out.length >= EVENT_LIMIT) break;
  }
  return out;
}

/** 오래된 일정은 저장 파일이 무한정 커지지 않게 정리한다. */
export function pruneEvents(state, { now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  const list = Array.isArray(state.events) ? state.events : [];
  const cutoff = Date.parse(`${dayStamp(now - KEEP_DAYS * 86_400_000, timeZone)}T00:00:00Z`);
  const kept = list.filter((item) => {
    const stamp = Date.parse(`${item.date}T00:00:00Z`);
    return Number.isFinite(stamp) && stamp >= cutoff;
  });
  state.events = kept.slice(-EVENT_LIMIT);
  return state.events;
}

/** 손으로 넣는 일정은 언제나 source: 'manual'이다(타임트리 병합이 건드리지 않는다). */
export function addEvent(state, body = {}, { now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  if (!Array.isArray(state.events)) state.events = [];
  const title = textOf(body.title, TITLE_MAX);
  if (!title) return bad('invalid_title', '일정 이름을 넣어 주세요.');
  const date = parseDateOnly(body.date) || dayStamp(now, timeZone);
  const time = body.time === undefined || body.time === null || body.time === '' ? null : parseTimeOnly(body.time);
  if (body.time !== undefined && body.time !== null && body.time !== '' && !time) {
    return bad('invalid_time', '시각은 24시간 HH:MM 형식으로 넣어 주세요. (예: 16:00)');
  }
  const item = {
    id: newId('evt'),
    title,
    date,
    time,
    note: noteOf(body.note),
    icon: iconOf(body.icon),
    source: 'manual',
    createdAt: iso(now),
    updatedAt: iso(now),
  };
  state.events.push(item);
  pruneEvents(state, { now, timeZone });
  return { ok: true, item };
}

export function updateEvent(state, id, body = {}, { now = Date.now() } = {}) {
  const list = Array.isArray(state.events) ? state.events : [];
  const item = list.find((entry) => entry.id === id);
  if (!item) return { ok: false, status: 404, code: 'not_found', message: '그 일정을 찾지 못했어요.' };
  if (item.source === 'timetree') {
    return { ok: false, status: 409, code: 'timetree_readonly', message: '타임트리에서 가져온 일정이에요. 타임트리 앱에서 고쳐 주세요.' };
  }
  if (body.title !== undefined) {
    const title = textOf(body.title, TITLE_MAX);
    if (!title) return bad('invalid_title', '일정 이름을 넣어 주세요.');
    item.title = title;
  }
  if (body.date !== undefined) {
    const date = parseDateOnly(body.date);
    if (!date) return bad('invalid_date', '날짜는 YYYY-MM-DD 형식으로 넣어 주세요.');
    item.date = date;
  }
  if (body.time !== undefined) {
    if (body.time === null || body.time === '') item.time = null;
    else {
      const time = parseTimeOnly(body.time);
      if (!time) return bad('invalid_time', '시각은 24시간 HH:MM 형식으로 넣어 주세요. (예: 16:00)');
      item.time = time;
    }
  }
  if (body.note !== undefined) item.note = noteOf(body.note);
  if (body.icon !== undefined) item.icon = iconOf(body.icon);
  item.updatedAt = iso(now);
  return { ok: true, item };
}

export function removeEvent(state, id) {
  const list = Array.isArray(state.events) ? state.events : [];
  const found = list.find((entry) => entry.id === id);
  if (!found) return { ok: false, status: 404, code: 'not_found', message: '그 일정을 찾지 못했어요.' };
  if (found.source === 'timetree') {
    return { ok: false, status: 409, code: 'timetree_readonly', message: '타임트리에서 가져온 일정이라 여기서는 지울 수 없어요. 타임트리 앱에서 지워 주세요.' };
  }
  state.events = list.filter((entry) => entry.id !== id);
  return { ok: true, id };
}

/** 시각이 있는 일정이 먼저, 시각 순으로. */
export function sortEvents(list) {
  return list.slice().sort((a, b) => {
    if (a.time && b.time) return a.time.localeCompare(b.time) || a.title.localeCompare(b.title, 'ko');
    if (a.time) return -1;
    if (b.time) return 1;
    return a.title.localeCompare(b.title, 'ko');
  });
}

/**
 * 타임트리 일정 한 건을 저장 모양으로 다듬는다(병합·단건 반영이 같이 쓴다).
 * @returns {object|null} 저장할 수 없는 값이면 null
 */
function shapeTimetreeEvent(raw, ref) {
  const title = textOf(raw?.title, TITLE_MAX) || '일정';
  const date = parseDateOnly(raw?.date);
  if (!date) return null;
  const externalId = externalIdOf(raw?.externalId);
  if (!externalId) return null;
  const time = parseTimeOnly(raw?.time);
  const endDate = parseDateOnly(raw?.endDate);
  const endTime = parseTimeOnly(raw?.endTime);
  return {
    title,
    date,
    time,
    note: noteOf(raw?.note),
    icon: iconOf(raw?.icon),
    source: 'timetree',
    sourceRef: ref,
    externalId,
    allDay: Boolean(raw?.allDay) || !time,
    endDate: endDate && endDate >= date ? endDate : null,
    endTime: endTime && endTime !== time ? endTime : null,
  };
}

/**
 * 타임트리에서 받은 일정을 state.events에 병합한다.
 * - scope(캘린더 id 또는 'ics')에 속한 source: 'timetree' 일정만 추가·수정·삭제한다.
 * - 손으로 넣은 일정(source: 'manual')과 다른 캘린더의 일정은 그대로 둔다.
 * - 받아 오기에 실패한 캘린더는 이 함수를 부르지 않으므로 지난 캐시가 남는다.
 */
export function mergeTimetreeEvents(state, incoming, { scope, now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  if (!Array.isArray(state.events)) state.events = [];
  const ref = sourceRefOf(scope) || 'ics';
  const list = state.events;
  const existing = new Map();
  for (const item of list) {
    if (item.source !== 'timetree' || item.sourceRef !== ref) continue;
    if (item.externalId) existing.set(item.externalId, item);
  }

  const seen = new Set();
  let added = 0;
  let updated = 0;
  // 보관 기간(180일)보다 오래된 일정은 저장해 봐야 pruneEvents가 바로 지운다 — 처음부터 받지 않는다.
  // (그냥 받으면 매 동기화가 "새로 400건"처럼 잘못 세고, 상태 파일을 쓸데없이 다시 쓴다.)
  const cutoff = Date.parse(`${dayStamp(now - KEEP_DAYS * 86_400_000, timeZone)}T00:00:00Z`);
  for (const raw of Array.isArray(incoming) ? incoming : []) {
    const next = shapeTimetreeEvent(raw, ref);
    if (!next || seen.has(next.externalId)) continue;
    const stamp = Date.parse(`${next.date}T00:00:00Z`);
    if (Number.isFinite(stamp) && stamp < cutoff) continue;
    seen.add(next.externalId);
    const current = existing.get(next.externalId);
    if (!current) {
      list.push({ id: newId('evt'), ...next, createdAt: iso(now), updatedAt: iso(now) });
      added += 1;
      continue;
    }
    const changed = Object.keys(next).some((key) => current[key] !== next[key]);
    // 위에서 만든 next는 새 일정과 같은 모양이다. 변경 여부만 비교하고 그대로 덮어쓴다.
    if (changed) {
      Object.assign(current, next, { updatedAt: iso(now) });
      updated += 1;
    }
  }

  const before = list.length;
  state.events = list.filter((item) => !(item.source === 'timetree' && item.sourceRef === ref && (!item.externalId || !seen.has(item.externalId))));
  const removed = before - state.events.length;
  pruneEvents(state, { now, timeZone });
  return { added, updated, removed, total: seen.size };
}

/**
 * 타임트리 일정 한 건만 즉시 반영한다(전체 동기화를 기다리지 않고 화면에 바로 보이게).
 * mergeTimetreeEvents와 달리 다른 캘린더·다른 일정은 건드리지 않는다(지우지 않는다).
 * 홈허브에서 만든 일정을 타임트리에 올린 직후 그 응답으로 부른다.
 * @returns {{ ok: boolean, added: boolean, item: object|null }}
 */
export function upsertTimetreeEvent(state, raw, { scope, now = Date.now() } = {}) {
  if (!Array.isArray(state.events)) state.events = [];
  const ref = sourceRefOf(scope) || 'ics';
  const next = shapeTimetreeEvent(raw, ref);
  if (!next) return { ok: false, added: false, item: null };
  const current = state.events.find((item) => item.source === 'timetree' && item.sourceRef === ref && item.externalId === next.externalId);
  if (current) {
    Object.assign(current, next, { updatedAt: iso(now) });
    return { ok: true, added: false, item: current };
  }
  const item = { id: newId('evt'), ...next, createdAt: iso(now), updatedAt: iso(now) };
  state.events.push(item);
  return { ok: true, added: true, item };
}

/** scope(캘린더 id 또는 'ics')에 속한 캐시된 타임트리 일정 수. */
export function countTimetreeEvents(state, scope) {
  const ref = sourceRefOf(scope) || 'ics';
  return (Array.isArray(state.events) ? state.events : []).filter((item) => item.source === 'timetree' && item.sourceRef === ref).length;
}

/**
 * 더 이상 관리하지 않는 캘린더(sourceRef)의 타임트리 일정을 즉시 지운다.
 * - keepRefs: 남길 sourceRef 목록. null이면 '아직 목록을 모른다'는 뜻이라 아무것도 지우지 않는다.
 * - 빈 배열이면 모두 지운다(연동 끔·off).
 * - 손으로 넣은 일정(source: 'manual')은 어떤 경우에도 건드리지 않는다.
 * @returns {{ removed: number, refs: string[] }} 지운 일정 수와 지워진 sourceRef 목록
 */
export function pruneTimetreeEvents(state, { keepRefs = null } = {}) {
  if (!Array.isArray(state.events) || keepRefs === null || keepRefs === undefined) return { removed: 0, refs: [] };
  const keep = new Set();
  for (const ref of Array.isArray(keepRefs) ? keepRefs : []) {
    const normalized = sourceRefOf(ref);
    if (normalized) keep.add(normalized);
  }
  const dropped = new Set();
  const kept = state.events.filter((item) => {
    if (!item || item.source !== 'timetree') return true;
    const ref = sourceRefOf(item.sourceRef) || 'ics';
    if (keep.has(ref)) return true;
    dropped.add(ref);
    return false;
  });
  const removed = state.events.length - kept.length;
  state.events = kept;
  return { removed, refs: [...dropped].sort() };
}

/** 하루치 일정. date를 비우면 오늘. 여러 날에 걸친 일정은 그 날에도 들어간다. */
export function snapshotDay(state, { date = null, now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  const day = parseDateOnly(date) || dayStamp(now, timeZone);
  const list = (Array.isArray(state.events) ? state.events : []).filter((item) => {
    if (item.date === day) return true;
    return Boolean(item.endDate) && item.date <= day && day <= item.endDate;
  });
  return { date: day, events: sortEvents(list).map((item) => ({ ...item })) };
}

/* --------------------------------------------------- 앞으로 7일(이번 주) 일정 */

/** 대기 화면이 함께 보여 주는 기간 — 오늘(D+0)부터 7일(D+6)까지. */
export const WEEK_DAYS = 7;
const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];
const DAY_MS = 86_400_000;

/** 'YYYY-MM-DD'에 일수를 더한다(달력 날짜 계산이라 시간대·서머타임에 흔들리지 않는다). */
export function addDays(date, days = 0) {
  const base = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(base)) return null;
  const n = Number.isFinite(Number(days)) ? Math.round(Number(days)) : 0;
  return new Date(base + n * DAY_MS).toISOString().slice(0, 10);
}

/** 두 날짜(YYYY-MM-DD)의 차이 — a - b (일). */
export function daysBetween(a, b) {
  const left = Date.parse(`${a}T00:00:00Z`);
  const right = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
  return Math.round((left - right) / DAY_MS);
}

/** 날짜 배지 — '오늘' · '내일' · '12/13(일)'. */
export function weekDayLabel(date, today) {
  const offset = daysBetween(date, today);
  if (offset === null) return '';
  if (offset === 0) return '오늘';
  if (offset === 1) return '내일';
  const [year, month, day] = String(date).split('-').map(Number);
  const weekday = WEEKDAY_KO[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] || '';
  return `${month}/${day}(${weekday})`;
}

/** 오늘 포함 앞으로 days일(기본 7일)의 날짜 범위 — from(D+0) ~ to(D+6), next는 범위 밖 첫날(D+7). */
export function weekWindow({ now = Date.now(), timeZone = 'Asia/Seoul', days = WEEK_DAYS } = {}) {
  const count = Math.max(1, Math.min(31, Math.round(Number(days) || WEEK_DAYS)));
  const from = dayStamp(now, timeZone);
  return { from, to: addDays(from, count - 1), next: addDays(from, count), days: count };
}

/**
 * 오늘 포함 앞으로 7일(D+0~D+6) 일정 — 날짜순, 같은 날은 시각순(종일은 뒤).
 * - 기존 snapshotDay(오늘치)는 그대로 두고, 대기 화면이 이번 주를 함께 보여 줄 때 쓴다.
 * - 여러 날에 걸친 일정은 한 번만 넣고, 이번 주에 이미 시작돼 있으면 '오늘'로 묶는다.
 * - 각 항목에 dayDate(묶인 날) · dayOffset(0~6) · dayLabel('오늘'/'내일'/'12/13(일)') · weekday를 붙인다.
 */
export function snapshotUpcoming(state, { now = Date.now(), timeZone = 'Asia/Seoul', days = WEEK_DAYS } = {}) {
  const window = weekWindow({ now, timeZone, days });
  const list = (Array.isArray(state.events) ? state.events : []).filter((item) => {
    if (!item || !item.date) return false;
    const end = item.endDate && item.endDate > item.date ? item.endDate : item.date;
    // 창(D+0~D+6)과 하루라도 겹치면 넣는다. D+7부터·지난 일정은 뺀다(D+0은 오늘 자정 기준).
    return end >= window.from && item.date <= window.to;
  });
  const events = list.map((item) => {
    const dayDate = item.date < window.from ? window.from : item.date;
    const dayOffset = daysBetween(dayDate, window.from) ?? 0;
    const [year, month, day] = dayDate.split('-').map(Number);
    return {
      ...item,
      dayDate,
      dayOffset,
      dayLabel: weekDayLabel(dayDate, window.from),
      weekday: WEEKDAY_KO[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] || '',
      ongoing: item.date < window.from,
    };
  });
  // 같은 날 안에서는 시각순, 종일 일정은 그 날 맨 뒤 — sortEvents와 같은 규칙.
  const timeKey = (event) => event.time || '99:99';
  events.sort((a, b) => a.dayOffset - b.dayOffset
    || timeKey(a).localeCompare(timeKey(b))
    || String(a.title).localeCompare(String(b.title), 'ko'));
  return { from: window.from, to: window.to, days: window.days, events };
}
