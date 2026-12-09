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

export function sanitizeEvent(item) {
  if (!item || typeof item !== 'object') return null;
  const title = textOf(item.title, TITLE_MAX);
  const date = parseDateOnly(item.date);
  if (!title || !date) return null;
  const time = parseTimeOnly(item.time);
  return {
    id: isSafeId(item.id) ? item.id : newId('evt'),
    title,
    date,
    time,
    note: noteOf(item.note),
    icon: iconOf(item.icon),
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : iso(),
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : iso(),
  };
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
  const next = list.filter((entry) => entry.id !== id);
  if (next.length === list.length) return { ok: false, status: 404, code: 'not_found', message: '그 일정을 찾지 못했어요.' };
  state.events = next;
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

/** 하루치 일정. date를 비우면 오늘. */
export function snapshotDay(state, { date = null, now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  const day = parseDateOnly(date) || dayStamp(now, timeZone);
  const list = (Array.isArray(state.events) ? state.events : []).filter((item) => item.date === day);
  return { date: day, events: sortEvents(list).map((item) => ({ ...item })) };
}
