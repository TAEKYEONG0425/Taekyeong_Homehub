/**
 * 타임트리(TimeTree) 일정 자동 동기화.
 *
 * 두 가지 방식으로 타임트리의 일정을 홈허브 '오늘의 일정'에 채운다.
 *   1) session — 타임트리 웹(timetreeapp.com)에 로그인한 브라우저의 `_session_id` 쿠키를
 *      오라클 서버에 한 번 저장해 두고, 웹 API(`/api/v1/calendars`, `/api/v1/calendar/{id}/events/sync`)로
 *      캘린더 목록과 일정을 읽는다. (TimeTree 공식 API가 아니라 웹 내부 API라 바뀔 수 있다.)
 *   2) ics — ICS/iCal 주소(비공개 구독 주소) 또는 올린 .ics 파일을 읽는다. 세션이 만료될 걱정이 없다.
 *
 * 지키는 것
 * - 외부 패키지 0. Node 18+ 내장 fetch만 쓴다.
 * - 세션 쿠키는 `data/timetree-session.json`(권한 0600, git 제외)에만 저장하고,
 *   어떤 API 응답에도 원문을 싣지 않는다(항상 마스킹).
 * - 동기화는 `source: "timetree"` 일정만 추가·수정·삭제한다. 손으로 넣은 일정은 건드리지 않는다.
 * - 세션이 만료(401/403)되면 상태만 `재연결 필요`로 바뀌고, 마지막으로 읽어 둔 캐시 일정은 그대로 남는다.
 *
 * 오라클(1GB RAM)에서도 부담이 없도록 한 번에 읽는 캘린더·일정·페이지 수에 상한을 둔다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { dayStamp, diffDaysFromToday } from './dday.mjs';
import { mergeTimetreeEvents } from './schedule.mjs';
import { iso, text, timeLabel } from './util.mjs';

export const TIMETREE_MODES = ['session', 'ics', 'off'];
export const DEFAULT_INTERVAL_MINUTES = 15;
export const MIN_INTERVAL_MINUTES = 5;
export const MAX_INTERVAL_MINUTES = 720;

const DAY = 86_400_000;
const DEFAULT_API_BASE = 'https://timetreeapp.com/api';
const WINDOW_PAST_DAYS = 7;
const WINDOW_FUTURE_DAYS = 120;
const MAX_CALENDARS = 20;
const MAX_PAGES = 8;
const MAX_EVENTS = 400;
const MAX_ICS_BYTES = 2 * 1024 * 1024;
const MAX_ICS_TEXT = 200 * 1024;
const MAX_STEPS = 2000;
const SESSION_ID_RE = /^[^\s;"']{6,2048}$/;
const CALENDAR_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TT_HEADERS = { 'X-TimeTreeA': 'web/2.1.0/ko', accept: 'application/json' };

class TimeTreeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TimeTreeError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------ 설정 파일 */

export function defaultTimetreeConfig() {
  return {
    version: 1,
    mode: 'off', // session | ics | off
    enabled: false,
    intervalMinutes: DEFAULT_INTERVAL_MINUTES,
    calendars: [], // 선택한 캘린더 id (문자열). 비우면 전체
    calendarList: [], // [{ id, name }] 마지막으로 읽은 목록(캐시)
    icsUrl: '',
    icsSource: 'url', // url | upload
    icsSavedAt: null,
    lastSyncAt: null,
    lastAttemptAt: null,
    lastResult: null, // { ok, added, updated, removed, total, at, reason }
    lastError: null, // { code, message, at }
    needsReconnect: false,
    sessionSavedAt: null,
  };
}

function readJsonFile(file, fallback) {
  if (!file) return fallback;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonFile(file, value, { mode = 0o600 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, mode);
  } catch {
    /* 파일 시스템이 권한을 지원하지 않으면 그냥 둔다. */
  }
}

function sanitizeConfig(saved) {
  const base = defaultTimetreeConfig();
  if (!saved || typeof saved !== 'object') return base;
  const mode = TIMETREE_MODES.includes(saved.mode) ? saved.mode : 'off';
  const interval = Math.round(Number(saved.intervalMinutes));
  const calendars = Array.isArray(saved.calendars)
    ? [...new Set(saved.calendars.map((id) => String(id)).filter((id) => CALENDAR_ID_RE.test(id)))].slice(0, MAX_CALENDARS)
    : [];
  const calendarList = Array.isArray(saved.calendarList)
    ? saved.calendarList
        .filter((item) => item && CALENDAR_ID_RE.test(String(item.id)))
        .map((item) => ({ id: String(item.id), name: text(item.name).slice(0, 60) || '이름 없는 캘린더' }))
        .slice(0, 50)
    : [];
  const lastResult = saved.lastResult && typeof saved.lastResult === 'object'
    ? {
        ok: Boolean(saved.lastResult.ok),
        added: Number(saved.lastResult.added) || 0,
        updated: Number(saved.lastResult.updated) || 0,
        removed: Number(saved.lastResult.removed) || 0,
        total: Number(saved.lastResult.total) || 0,
        at: typeof saved.lastResult.at === 'string' ? saved.lastResult.at : null,
        reason: typeof saved.lastResult.reason === 'string' ? saved.lastResult.reason : null,
      }
    : null;
  const lastError = saved.lastError && typeof saved.lastError === 'object' && typeof saved.lastError.message === 'string'
    ? {
        code: typeof saved.lastError.code === 'string' ? saved.lastError.code : 'error',
        message: saved.lastError.message.slice(0, 300),
        at: typeof saved.lastError.at === 'string' ? saved.lastError.at : null,
      }
    : null;
  return {
    ...base,
    mode,
    enabled: mode === 'off' ? false : saved.enabled === undefined ? true : Boolean(saved.enabled),
    intervalMinutes: interval >= MIN_INTERVAL_MINUTES && interval <= MAX_INTERVAL_MINUTES ? interval : DEFAULT_INTERVAL_MINUTES,
    calendars,
    calendarList,
    icsUrl: typeof saved.icsUrl === 'string' ? saved.icsUrl.slice(0, 1000) : '',
    icsSource: saved.icsSource === 'upload' ? 'upload' : 'url',
    icsSavedAt: typeof saved.icsSavedAt === 'string' ? saved.icsSavedAt : null,
    lastSyncAt: typeof saved.lastSyncAt === 'string' ? saved.lastSyncAt : null,
    lastAttemptAt: typeof saved.lastAttemptAt === 'string' ? saved.lastAttemptAt : null,
    lastResult,
    lastError,
    needsReconnect: Boolean(saved.needsReconnect),
    sessionSavedAt: typeof saved.sessionSavedAt === 'string' ? saved.sessionSavedAt : null,
  };
}

/* --------------------------------------------------------------- 시간 도우미 */

const partsFormatters = new Map();

function partsFormatter(timeZone) {
  const key = String(timeZone || 'Asia/Seoul');
  if (!partsFormatters.has(key)) {
    partsFormatters.set(key, new Intl.DateTimeFormat('en-US', {
      timeZone: key,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }));
  }
  return partsFormatters.get(key);
}

function partsInZone(ms, timeZone) {
  const parts = partsFormatter(timeZone).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((part) => part.type === type)?.value);
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour') % 24, mi: get('minute'), s: get('second') };
}

function zoneOffsetMs(epochMs, timeZone) {
  const p = partsInZone(epochMs, timeZone);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - epochMs;
}

/** 시간대 벽시계(y-m-d h:mi:s)를 실제 시각(ms)으로. 시간대를 모르면 홈허브 시간대로. */
function wallClockToEpoch(y, mo, d, h, mi, s, timeZone) {
  const wanted = Date.UTC(y, mo - 1, d, h, mi, s);
  let guess = wanted;
  for (let i = 0; i < 3; i += 1) {
    let offset;
    try {
      offset = zoneOffsetMs(guess, timeZone);
    } catch {
      return wanted;
    }
    const next = wanted - offset;
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function pad(n, size = 2) {
  return String(n).padStart(size, '0');
}

function dateFromDayNumber(dayNumber) {
  const date = new Date(dayNumber * DAY);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function dayNumber(dateOnly) {
  const stamp = Date.parse(`${dateOnly}T00:00:00Z`);
  return Number.isFinite(stamp) ? Math.round(stamp / DAY) : null;
}

/** ISO 시각을 '12월 10일 09:30'처럼. */
export function humanSyncTime(at, timeZone = 'Asia/Seoul') {
  const ms = Date.parse(at || '');
  if (!Number.isFinite(ms)) return null;
  try {
    const p = partsInZone(ms, timeZone);
    return `${p.m}월 ${p.d}일 ${pad(p.h)}:${pad(p.mi)}`;
  } catch {
    return null;
  }
}

function windowFor(nowMs, timeZone) {
  return {
    startDay: dayStamp(nowMs - WINDOW_PAST_DAYS * DAY, timeZone),
    endDay: dayStamp(nowMs + WINDOW_FUTURE_DAYS * DAY, timeZone),
  };
}

/* ------------------------------------------------------------- ICS 파싱 */

/** ICS 줄바꿈·접기(folding)를 편다. */
function unfoldIcs(raw) {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '\n')
    .split('\n');
}

function parseIcsProperty(line) {
  const idx = line.indexOf(':');
  if (idx <= 0) return null;
  const header = line.slice(0, idx);
  const value = line.slice(idx + 1);
  const segments = header.split(';');
  const name = segments.shift().trim().toUpperCase();
  const params = {};
  for (const segment of segments) {
    const eq = segment.indexOf('=');
    if (eq < 0) continue;
    params[segment.slice(0, eq).trim().toUpperCase()] = segment.slice(eq + 1).trim().replace(/^"|"$/g, '');
  }
  return { name, params, value };
}

function unescapeIcsText(value) {
  return String(value || '')
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

const BYDAY_INDEX = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

function parseRRule(value) {
  const rule = {};
  for (const chunk of String(value || '').split(';')) {
    const eq = chunk.indexOf('=');
    if (eq <= 0) continue;
    rule[chunk.slice(0, eq).trim().toUpperCase()] = chunk.slice(eq + 1).trim();
  }
  return rule;
}

/** ICS 날짜/시각 값 → { date, time, allDay, at } (표시·비교용) */
function parseIcsDate(value, params = {}, timeZone = 'Asia/Seoul') {
  const raw = String(value || '').trim();
  let match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(raw);
  if (match) {
    return { date: `${match[1]}-${match[2]}-${match[3]}`, time: null, allDay: true, at: Date.UTC(+match[1], +match[2] - 1, +match[3]) };
  }
  match = /^(\d{4})-?(\d{2})-?(\d{2})T(\d{2}):?(\d{2})(?::?(\d{2}))?(Z)?$/.exec(raw);
  if (!match) return null;
  const [, y, mo, d, h, mi, s = '00', z] = match;
  const yNum = Number(y);
  const moNum = Number(mo);
  const dNum = Number(d);
  const hNum = Number(h);
  const miNum = Number(mi);
  const sNum = Number(s);
  if (z) {
    const at = Date.UTC(yNum, moNum - 1, dNum, hNum, miNum, sNum);
    return { date: dayStamp(at, timeZone), time: timeLabel(at, timeZone), allDay: false, at };
  }
  const zone = params.TZID || timeZone;
  const at = wallClockToEpoch(yNum, moNum, dNum, hNum, miNum, sNum, zone);
  if (params.TZID) {
    return { date: dayStamp(at, timeZone), time: timeLabel(at, timeZone), allDay: false, at };
  }
  // 시간대 표기가 없는 값은 홈허브 시간대의 벽시계 시각으로 읽는다.
  return {
    date: `${y}-${pad(mo)}-${pad(d)}`,
    time: `${pad(hNum)}:${pad(miNum)}`,
    allDay: false,
    at,
    floating: true,
  };
}

function addDays(dateOnly, days) {
  const n = dayNumber(dateOnly);
  return n === null ? dateOnly : dateFromDayNumber(n + days);
}

/**
 * RRULE 하나를 펼쳐 창(window) 안의 발생일을 만든다.
 * DAILY·WEEKLY·MONTHLY·YEARLY와 INTERVAL·COUNT·UNTIL·BYDAY를 지원한다.
 * (지원하지 않는 규칙은 시작일 하루만 남긴다.)
 */
function expandRecurrence(base, rule, { timeZone, windowStart, windowEnd, maxEvents, exdates }) {
  const freq = String(rule.FREQ || '').toUpperCase();
  const interval = Math.max(1, Math.floor(Number(rule.INTERVAL) || 1));
  const count = Number(rule.COUNT) > 0 ? Math.floor(Number(rule.COUNT)) : null;
  const until = rule.UNTIL ? parseIcsDate(rule.UNTIL, {}, timeZone) : null;
  const baseDay = dayNumber(base.date);
  if (baseDay === null) return [];
  const byday = rule.BYDAY
    ? rule.BYDAY.split(',').map((code) => BYDAY_INDEX[code.trim().slice(-2).toUpperCase()]).filter((n) => n !== undefined)
    : null;
  const baseWeekday = (baseDay + 4) % 7; // 1970-01-01 = 목요일
  const timeOf = base.time;
  const out = [];
  const seen = new Set();

  const emit = (y, m, d) => {
    const date = `${y}-${pad(m)}-${pad(d)}`;
    if (seen.has(date)) return;
    seen.add(date);
    const key = timeOf ? `${date}T${timeOf}` : date;
    if (exdates && (exdates.has(key) || exdates.has(date))) return;
    if (date < windowStart || date > windowEnd) return;
    const at = timeOf
      ? wallClockToEpoch(y, m, d, Number(timeOf.slice(0, 2)), Number(timeOf.slice(3, 5)), 0, timeZone)
      : Date.UTC(y, m - 1, d);
    out.push({ date, time: timeOf, allDay: base.allDay, at });
  };

  let produced = 0;
  const reachedLimit = () => out.length >= maxEvents || produced >= 4000;

  if (freq === 'DAILY') {
    for (let i = 0; i < MAX_STEPS && !reachedLimit(); i += 1) {
      const day = baseDay + i * interval;
      const date = dateFromDayNumber(day);
      if (date > windowEnd) break;
      produced += 1;
      if (count !== null && produced > count) break;
      if (until && date > until.date) break;
      emit(Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10)));
    }
    return out;
  }

  if (freq === 'WEEKLY') {
    const days = byday && byday.length ? byday : [baseWeekday];
    for (let day = baseDay, step = 0; step < MAX_STEPS && !reachedLimit(); step += 1, day += 1) {
      const date = dateFromDayNumber(day);
      if (date > windowEnd) break;
      const weekday = (day + 4) % 7;
      const weekIndex = Math.floor((day - baseDay) / 7);
      if (!days.includes(weekday) || weekIndex % interval !== 0) continue;
      produced += 1;
      if (count !== null && produced > count) break;
      if (until && date > until.date) break;
      emit(Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10)));
    }
    return out;
  }

  if (freq === 'MONTHLY' || freq === 'YEARLY') {
    const baseY = Number(base.date.slice(0, 4));
    const baseM = Number(base.date.slice(5, 7));
    const baseD = Number(base.date.slice(8, 10));
    const monthDays = Array.isArray(rule.BYMONTHDAY) ? rule.BYMONTHDAY.split(',').map(Number).filter(Boolean) : [baseD];
    for (let step = 0; step < MAX_STEPS && !reachedLimit(); step += 1) {
      const offset = freq === 'MONTHLY' ? step * interval : step * interval * 12;
      const totalMonth = baseY * 12 + (baseM - 1) + offset;
      const y = Math.floor(totalMonth / 12);
      const m = (totalMonth % 12) + 1;
      for (const d of monthDays) {
        const probeDate = `${y}-${pad(m)}-${pad(d)}`;
        if (addDays(probeDate, 0) !== probeDate) continue; // 그 달에 없는 날(31일 등)
        if (probeDate > windowEnd) return out;
        produced += 1;
        if (count !== null && produced > count) return out;
        if (until && probeDate > until.date) return out;
        emit(y, m, d);
      }
    }
    return out;
  }

  // 지원하지 않는 규칙 — 시작일 한 번만.
  produced = 1;
  if (!until || base.date <= until.date) emit(Number(base.date.slice(0, 4)), Number(base.date.slice(5, 7)), Number(base.date.slice(8, 10)));
  return out;
}

function safeExternalId(raw) {
  return String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9_:.#@=+-]/g, '-')
    .slice(0, 150) || null;
}

/**
 * ICS 본문을 홈허브 일정 모양으로 파싱한다.
 * @returns {{ externalId, title, date, time, allDay, endDate, endTime, note }[]}
 */
export function parseIcs(rawText, { timeZone = 'Asia/Seoul', now = Date.now(), pastDays = WINDOW_PAST_DAYS, futureDays = WINDOW_FUTURE_DAYS, maxEvents = MAX_EVENTS } = {}) {
  const content = String(rawText || '');
  if (!content.includes('BEGIN:VEVENT')) return [];
  const win = {
    startDay: dayStamp(now - pastDays * DAY, timeZone),
    endDay: dayStamp(now + futureDays * DAY, timeZone),
  };
  const lines = unfoldIcs(content);
  const blocks = [];
  let current = null;
  for (const line of lines) {
    const upper = line.trim().toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      current = [];
      continue;
    }
    if (upper === 'END:VEVENT') {
      if (current) blocks.push(current);
      current = null;
      continue;
    }
    if (current) current.push(line);
  }

  const out = [];
  const seenIds = new Set();
  let index = 0;
  for (const block of blocks) {
    if (out.length >= maxEvents) break;
    index += 1;
    const props = new Map();
    for (const line of block) {
      const property = parseIcsProperty(line);
      if (!property) continue;
      if (property.name === 'EXDATE') {
        const list = props.get('EXDATE') || [];
        list.push(property);
        props.set('EXDATE', list);
        continue;
      }
      if (!props.has(property.name)) props.set(property.name, property);
    }
    const status = text(props.get('STATUS')?.value).toUpperCase();
    if (status === 'CANCELLED') continue;
    const startProp = props.get('DTSTART');
    if (!startProp) continue;
    const base = parseIcsDate(startProp.value, startProp.params, timeZone);
    if (!base) continue;
    const title = unescapeIcsText(props.get('SUMMARY')?.value).slice(0, 60) || '일정';
    const noteParts = [unescapeIcsText(props.get('LOCATION')?.value), unescapeIcsText(props.get('DESCRIPTION')?.value)].filter(Boolean);
    const note = noteParts.join(' · ').slice(0, 120) || null;
    const uid = safeExternalId(props.get('UID')?.value) || `ics-${base.date}-${title.replace(/[^A-Za-z0-9가-힣]+/g, '-').slice(0, 24)}-${index}`;

    // 여러 날 일정의 끝(종일 일정의 DTEND는 다음 날 00:00, 즉 배타적)
    let endDate = null;
    let endTime = null;
    let durationMs = null;
    const endProp = props.get('DTEND');
    if (endProp) {
      const end = parseIcsDate(endProp.value, endProp.params, timeZone);
      if (end) {
        if (base.at !== undefined && end.at !== undefined && end.at > base.at) durationMs = end.at - base.at;
        if (end.allDay) {
          const lastDay = addDays(end.date, -1);
          if (lastDay > base.date) endDate = lastDay;
        } else if (end.date > base.date) {
          endDate = end.date;
          endTime = end.time;
        }
      }
    }

    const exdates = new Set();
    for (const prop of props.get('EXDATE') || []) {
      for (const piece of String(prop.value).split(',')) {
        const parsed = parseIcsDate(piece, prop.params, timeZone);
        if (parsed) {
          exdates.add(parsed.date);
          if (parsed.time) exdates.add(`${parsed.date}T${parsed.time}`);
        }
      }
    }

    const rruleProp = props.get('RRULE');
    const rule = rruleProp ? parseRRule(rruleProp.value) : null;
    const occurrences = rule
      ? expandRecurrence(base, rule, { timeZone, windowStart: win.startDay, windowEnd: win.endDay, maxEvents: Math.max(1, maxEvents - out.length), exdates })
      : base.date >= win.startDay && base.date <= win.endDay
        ? [{ date: base.date, time: base.time, allDay: base.allDay, at: base.at }]
        : [];

    for (const occurrence of occurrences) {
      if (out.length >= maxEvents) break;
      const externalId = occurrences.length > 1 || rule
        ? safeExternalId(`${uid}#${occurrence.date}${occurrence.time ? `T${occurrence.time}` : ''}`)
        : uid;
      if (!externalId || seenIds.has(externalId)) continue;
      seenIds.add(externalId);
      const dayShift = occurrence.date !== base.date ? Math.round((dayNumber(occurrence.date) - dayNumber(base.date)) / 1) : 0;
      // 반복 일정도 처음 일정의 길이(예: 1시간)를 그대로 이어 간다.
      let occEndDate = endDate && dayShift ? addDays(endDate, dayShift) : endDate;
      let occEndTime = endTime;
      if (!base.allDay && occurrence.time && durationMs && occurrence.at !== undefined) {
        const endAt = occurrence.at + durationMs;
        const derivedDate = dayStamp(endAt, timeZone);
        const derivedTime = timeLabel(endAt, timeZone);
        if (derivedDate === occurrence.date) {
          occEndDate = null;
          occEndTime = derivedTime === occurrence.time ? null : derivedTime;
        } else {
          occEndDate = derivedDate;
          occEndTime = derivedTime;
        }
      }
      out.push({
        externalId,
        title,
        date: occurrence.date,
        time: occurrence.time,
        allDay: Boolean(occurrence.allDay),
        endDate: occEndDate,
        endTime: occEndTime,
        note,
      });
    }
  }
  return out;
}

/* ---------------------------------------------------------- 타임트리 웹 API */

function parseCookieInput(raw) {
  const value = text(raw);
  if (!value) return null;
  if (value.includes('=')) {
    const pairs = value.split(';').map((chunk) => chunk.trim()).filter(Boolean);
    const map = new Map();
    for (const pair of pairs) {
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      map.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    if (map.has('_session_id')) return { cookieName: '_session_id', sessionId: map.get('_session_id') };
    if (map.size === 1) {
      const [name, id] = [...map.entries()][0];
      return { cookieName: name, sessionId: id };
    }
    const sessionId = map.get('_session_id') || [...map.values()].pop();
    return sessionId ? { cookieName: '_session_id', sessionId } : null;
  }
  return { cookieName: '_session_id', sessionId: value };
}

function maskUrl(raw) {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}${url.pathname && url.pathname !== '/' ? '/…' : ''}${url.search ? '?…' : ''}`;
  } catch {
    return '(주소 저장됨)';
  }
}

function mapTimetreeEvent(raw, { calendarId, timeZone }) {
  if (!raw || typeof raw !== 'object' || raw.deactivated_at) return null;
  const title = text(raw.title).slice(0, 60) || '일정';
  const startMs = Number(raw.start_at);
  if (!Number.isFinite(startMs)) return null;
  const endMs = Number(raw.end_at);
  const allDay = Boolean(raw.all_day);
  let date;
  let time = null;
  let endDate = null;
  let endTime = null;
  if (allDay) {
    date = utcDay(startMs);
    if (Number.isFinite(endMs) && endMs > startMs) {
      const end = utcDay(endMs);
      if (end > date) endDate = end;
    }
  } else {
    date = dayStamp(startMs, timeZone);
    time = timeLabel(startMs, timeZone);
    if (Number.isFinite(endMs) && endMs > startMs) {
      endDate = dayStamp(endMs, timeZone);
      endTime = timeLabel(endMs, timeZone);
      if (endDate === date) {
        endDate = null;
        endTime = null;
      }
    }
  }
  const note = text(raw.note).slice(0, 120) || text(raw.location).slice(0, 120) || null;
  return {
    externalId: safeExternalId(`tt:${calendarId}:${raw.id ?? raw.uuid ?? startMs}`),
    title,
    date,
    time,
    allDay,
    endDate,
    endTime,
    note,
  };
}

/* ------------------------------------------------------------------ 본체 */

/**
 * @param {object} options
 * @param {object} options.state 홈허브 상태(state.events에 일정이 산다)
 * @param {object} options.config loadConfig() 결과
 * @param {() => number} [options.now]
 * @param {() => void} [options.save] 상태 저장 함수(store.save)
 * @param {typeof fetch} [options.fetchImpl] 테스트에서 목업 fetch를 넣는다
 */
export function createTimeTree({ state, config, now = Date.now, save = () => {}, fetchImpl = globalThis.fetch } = {}) {
  const timeZone = config?.timezone || 'Asia/Seoul';
  const configFile = config?.timetreeConfigFile || null;
  const sessionFile = config?.timetreeSessionFile || null;
  const uploadFile = config?.timetreeUploadFile || null;
  const apiBase = String(config?.timetree?.apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
  const timeoutMs = Number(config?.timetree?.timeoutMs) || 12_000;
  const ctx = { apiBase, timeZone, timeoutMs, maxPages: MAX_PAGES, maxEvents: MAX_EVENTS, fetchImpl };

  let timer = null;
  let syncing = false;
  let started = false;

  function readConfig() {
    return sanitizeConfig(readJsonFile(configFile, defaultTimetreeConfig()));
  }

  function writeConfig(cfg) {
    if (!configFile) return;
    writeJsonFile(configFile, cfg, { mode: 0o600 });
  }

  function readSession() {
    const saved = readJsonFile(sessionFile, null);
    if (!saved || typeof saved !== 'object') return null;
    const sessionId = text(saved.sessionId);
    if (!SESSION_ID_RE.test(sessionId)) return null;
    return {
      cookieName: text(saved.cookieName) || '_session_id',
      sessionId,
      savedAt: typeof saved.savedAt === 'string' ? saved.savedAt : null,
    };
  }

  function writeSession(session) {
    if (!sessionFile) return;
    writeJsonFile(sessionFile, { version: 1, ...session }, { mode: 0o600 });
  }

  function clearSession() {
    if (!sessionFile) return;
    try {
      fs.rmSync(sessionFile, { force: true });
    } catch {
      /* 이미 없으면 그만. */
    }
  }

  async function request(pathname, session) {
    let res;
    try {
      const controller = new AbortController();
      const timerHandle = setTimeout(() => controller.abort(), timeoutMs);
      timerHandle.unref?.();
      try {
        res = await ctx.fetchImpl(`${apiBase}${pathname}`, {
          method: 'GET',
          headers: { ...TT_HEADERS, cookie: `${session.cookieName}=${session.sessionId}` },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timerHandle);
      }
    } catch (error) {
      const reason = error?.name === 'AbortError' ? '응답이 너무 늦어요' : '네트워크 오류';
      throw new TimeTreeError('network', `타임트리 서버에 연결하지 못했어요. (${reason})`);
    }
    if (res.status === 401 || res.status === 403) {
      throw new TimeTreeError('auth', '타임트리 로그인이 만료됐어요. 타임트리 웹에서 다시 로그인한 뒤 쿠키를 새로 넣어 주세요.');
    }
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (json?.error?.code === -403) {
      throw new TimeTreeError('auth', '타임트리 로그인이 만료됐어요. 타임트리 웹에서 다시 로그인한 뒤 쿠키를 새로 넣어 주세요.');
    }
    if (!res.ok) throw new TimeTreeError('http', `타임트리 응답이 이상해요. (HTTP ${res.status})`);
    if (!json || typeof json !== 'object') throw new TimeTreeError('parse', '타임트리 응답을 읽지 못했어요.');
    return json;
  }

  async function listCalendars(session) {
    const json = await request('/v1/calendars', session);
    const list = Array.isArray(json.calendars) ? json.calendars : [];
    return list
      .filter((item) => item && item.id !== undefined && item.id !== null && !item.deactivated_at)
      .map((item) => ({ id: String(item.id), name: text(item.name).slice(0, 60) || '이름 없는 캘린더' }))
      .slice(0, 50);
  }

  async function fetchCalendarEvents(session, calendarId) {
    const events = [];
    let since = 0;
    for (let page = 0; page < ctx.maxPages; page += 1) {
      const query = since ? `?since=${encodeURIComponent(since)}` : '';
      const json = await request(`/v1/calendar/${encodeURIComponent(calendarId)}/events/sync${query}`, session);
      const chunk = Array.isArray(json.events) ? json.events : [];
      for (const raw of chunk) {
        const mapped = mapTimetreeEvent(raw, { calendarId, timeZone });
        if (mapped) events.push(mapped);
        if (events.length >= ctx.maxEvents) return events;
      }
      if (!json.chunk || !json.since || !chunk.length) break;
      since = Number(json.since) || 0;
    }
    return events;
  }

  async function readIcsSource(cfg) {
    if (cfg.icsSource === 'upload') {
      if (!uploadFile) throw new TimeTreeError('ics_missing', '올린 ICS 파일이 없어요. .ics 파일을 다시 올려 주세요.');
      let stat;
      try {
        stat = fs.statSync(uploadFile);
      } catch {
        throw new TimeTreeError('ics_missing', '올린 ICS 파일을 찾지 못했어요. .ics 파일을 다시 올려 주세요.');
      }
      if (!stat.isFile() || stat.size === 0) throw new TimeTreeError('ics_missing', '올린 ICS 파일이 비어 있어요.');
      if (stat.size > MAX_ICS_BYTES) throw new TimeTreeError('ics_too_large', 'ICS 파일이 너무 커요. (최대 2MB)');
      return fs.readFileSync(uploadFile, 'utf8');
    }
    if (!cfg.icsUrl) throw new TimeTreeError('ics_missing', 'ICS 주소가 아직 없어요. 타임트리의 ICS 주소를 넣어 주세요.');
    let res;
    try {
      const controller = new AbortController();
      const timerHandle = setTimeout(() => controller.abort(), timeoutMs);
      timerHandle.unref?.();
      try {
        res = await ctx.fetchImpl(cfg.icsUrl, {
          method: 'GET',
          headers: { accept: 'text/calendar,text/plain,*/*' },
          signal: controller.signal,
          redirect: 'follow',
        });
      } finally {
        clearTimeout(timerHandle);
      }
    } catch (error) {
      const reason = error?.name === 'AbortError' ? '응답이 너무 늦어요' : '네트워크 오류';
      throw new TimeTreeError('network', `ICS 주소에 연결하지 못했어요. (${reason})`);
    }
    if (res.status === 401 || res.status === 403) {
      throw new TimeTreeError('auth', 'ICS 주소가 만료됐거나 열람 권한이 없어요. 타임트리에서 새 ICS 주소를 복사해 주세요.');
    }
    if (!res.ok) throw new TimeTreeError('http', `ICS 응답이 이상해요. (HTTP ${res.status})`);
    const length = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(length) && length > MAX_ICS_BYTES) throw new TimeTreeError('ics_too_large', 'ICS 파일이 너무 커요. (최대 2MB)');
    let rawText = '';
    try {
      rawText = await res.text();
    } catch {
      throw new TimeTreeError('parse', 'ICS 내용을 읽지 못했어요.');
    }
    if (Buffer.byteLength(rawText, 'utf8') > MAX_ICS_BYTES) throw new TimeTreeError('ics_too_large', 'ICS 파일이 너무 커요. (최대 2MB)');
    return rawText;
  }

  function finishSuccess(cfg, counts, reason) {
    const at = iso(now());
    cfg.lastSyncAt = at;
    cfg.lastResult = { ok: true, ...counts, at, reason };
    cfg.lastError = null;
    cfg.needsReconnect = false;
    cfg.sessionSavedAt = readSession()?.savedAt || cfg.sessionSavedAt || null;
    writeConfig(cfg);
    save();
  }

  function finishFailure(cfg, error, reason) {
    const at = iso(now());
    const code = error?.code || 'error';
    cfg.lastError = { code, message: error?.message || '타임트리 연동 중 문제가 생겼어요.', at };
    if (code === 'auth') cfg.needsReconnect = true;
    cfg.lastResult = { ok: false, added: 0, updated: 0, removed: 0, total: 0, at, reason };
    writeConfig(cfg);
    save();
    return { ok: false, code, message: cfg.lastError.message, needsReconnect: cfg.needsReconnect, timetree: status() };
  }

  async function runSessionSync(cfg, reason) {
    const session = readSession();
    if (!session) throw new TimeTreeError('no_session', '타임트리 세션이 아직 없어요. 타임트리 웹 로그인 쿠키를 붙여 넣고 저장해 주세요.');
    const calendars = await listCalendars(session);
    if (calendars.length) {
      cfg.calendarList = calendars;
      const known = new Set(calendars.map((item) => item.id));
      cfg.calendars = cfg.calendars.filter((id) => known.has(id));
    }
    const selected = cfg.calendars.length ? cfg.calendars : calendars.map((item) => item.id);
    if (!selected.length) throw new TimeTreeError('no_calendar', '타임트리에서 읽을 캘린더를 찾지 못했어요.');
    cfg.calendars = selected;

    let added = 0;
    let updated = 0;
    let removed = 0;
    let total = 0;
    const failures = [];
    for (const calendarId of selected.slice(0, MAX_CALENDARS)) {
      try {
        const events = await fetchCalendarEvents(session, calendarId);
        const counts = mergeTimetreeEvents(state, events, { scope: calendarId, now: now(), timeZone });
        added += counts.added;
        updated += counts.updated;
        removed += counts.removed;
        total += counts.total;
      } catch (error) {
        if (error?.code === 'auth') throw error;
        failures.push(error);
      }
    }
    if (failures.length === selected.length) throw failures[0];
    finishSuccess(cfg, { added, updated, removed, total }, reason);
    if (failures.length) {
      return {
        ok: true,
        warning: `일부 캘린더는 읽지 못했어요. (${failures[0].message})`,
        counts: { added, updated, removed, total },
        timetree: status(),
      };
    }
    return { ok: true, counts: { added, updated, removed, total }, timetree: status() };
  }

  async function runIcsSync(cfg, reason) {
    const rawText = await readIcsSource(cfg);
    const events = parseIcs(rawText, { timeZone, now: now(), maxEvents: MAX_EVENTS });
    if (!events.length && !rawText.includes('BEGIN:VEVENT')) {
      throw new TimeTreeError('parse', 'ICS 내용에서 일정을 찾지 못했어요. 주소가 ICS 구독 주소인지 확인해 주세요.');
    }
    const counts = mergeTimetreeEvents(state, events, { scope: 'ics', now: now(), timeZone });
    cfg.icsSavedAt = cfg.icsSavedAt || iso(now());
    finishSuccess(cfg, counts, reason);
    return { ok: true, counts, timetree: status() };
  }

  async function sync({ reason = 'manual' } = {}) {
    if (syncing) return { ok: false, code: 'busy', message: '지금 동기화 중이에요. 잠시 뒤 다시 확인해 주세요.', timetree: status() };
    syncing = true;
    let cfg = null;
    try {
      cfg = readConfig();
      const at = iso(now());
      cfg.lastAttemptAt = at;
      if (!cfg.enabled || cfg.mode === 'off') {
        writeConfig(cfg);
        return { ok: false, code: 'disabled', message: '타임트리 연동이 꺼져 있어요. 제어판에서 연동 방식을 먼저 골라 주세요.', timetree: status() };
      }
      if (cfg.mode === 'session') return await runSessionSync(cfg, reason);
      return await runIcsSync(cfg, reason);
    } catch (error) {
      return finishFailure(cfg || readConfig(), error, reason);
    } finally {
      syncing = false;
    }
  }

  /** 상태를 마스킹해서 돌려준다. 세션 쿠키·ICS 원문 주소는 절대 나가지 않는다. */
  function status() {
    const cfg = readConfig();
    const session = readSession();
    const cachedCount = (Array.isArray(state.events) ? state.events : []).filter((item) => item && item.source === 'timetree').length;
    const selectedSet = new Set(cfg.calendars);
    const calendars = (cfg.calendarList || []).map((item) => ({ id: item.id, name: item.name, selected: !selectedSet.size || selectedSet.has(item.id) }));
    const label = !cfg.enabled || cfg.mode === 'off'
      ? '연동 안 함'
      : cfg.needsReconnect
        ? '재연결 필요'
        : cfg.lastError
          ? '연결 문제'
          : cfg.lastSyncAt
            ? '연동됨'
            : '동기화 전';
    return {
      mode: cfg.mode,
      enabled: cfg.enabled && cfg.mode !== 'off',
      intervalMinutes: cfg.intervalMinutes,
      label,
      needsReconnect: cfg.needsReconnect,
      session: {
        saved: Boolean(session),
        savedAt: session?.savedAt || cfg.sessionSavedAt || null,
        cookieName: session?.cookieName || '_session_id',
        masked: session ? `${session.cookieName}=••••` : null,
      },
      ics: {
        kind: cfg.icsSource,
        configured: cfg.icsSource === 'upload' ? Boolean(uploadFile && fs.existsSync(uploadFile)) : Boolean(cfg.icsUrl),
        urlMasked: cfg.icsUrl ? maskUrl(cfg.icsUrl) : null,
        savedAt: cfg.icsSavedAt,
      },
      calendars,
      selectedCalendars: cfg.calendars,
      lastSyncAt: cfg.lastSyncAt,
      lastSyncText: humanSyncTime(cfg.lastSyncAt, timeZone),
      lastAttemptAt: cfg.lastAttemptAt,
      lastResult: cfg.lastResult,
      lastError: cfg.lastError,
      count: cachedCount,
      next: nextEvents(),
    };
  }

  /** 대기 화면·/api/status에 싣는 짧은 요약. */
  function summary() {
    const full = status();
    return {
      mode: full.mode,
      enabled: full.enabled,
      label: full.label,
      needsReconnect: full.needsReconnect,
      lastSyncAt: full.lastSyncAt,
      lastSyncText: full.lastSyncText,
      lastError: full.lastError ? { code: full.lastError.code, message: full.lastError.message, at: full.lastError.at } : null,
      count: full.count,
      next: full.next,
    };
  }

  /** 다가오는 일정(오늘 포함) 몇 개 — D-day 후보 미리보기. */
  function nextEvents(limit = 3) {
    const today = dayStamp(now(), timeZone);
    const until = dayStamp(now() + 60 * DAY, timeZone);
    return (Array.isArray(state.events) ? state.events : [])
      .filter((item) => item && item.date >= today && item.date <= until)
      .sort((a, b) => a.date.localeCompare(b.date) || String(a.time || '99:99').localeCompare(String(b.time || '99:99')))
      .slice(0, limit)
      .map((item) => ({
        id: item.id,
        title: item.title,
        date: item.date,
        time: item.time || null,
        allDay: !item.time,
        source: item.source || 'manual',
        diffDays: diffDaysFromToday(item.date, now(), timeZone),
      }));
  }

  function validateIcsUrl(value) {
    const raw = text(value);
    if (!raw) return { ok: true, value: '' };
    if (raw.length > 1000) return { ok: false, message: 'ICS 주소가 너무 길어요.' };
    try {
      const url = new URL(raw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return { ok: false, message: 'ICS 주소는 http:// 또는 https://로 시작해야 해요.' };
      }
    } catch {
      return { ok: false, message: 'ICS 주소 형식이 올바르지 않아요.' };
    }
    return { ok: true, value: raw };
  }

  /**
   * 설정 저장. 세션 쿠키는 응답에 다시 싣지 않는다.
   * @returns {{ ok: boolean, status?: number, code?: string, message?: string, timetree?: object, calendars?: object[] }}
   */
  function saveConfig(body = {}) {
    if (!body || typeof body !== 'object') return { ok: false, status: 400, code: 'invalid_body', message: '설정 내용을 확인해 주세요.' };
    const cfg = readConfig();

    if (body.clearSession === true) {
      clearSession();
      cfg.sessionSavedAt = null;
      cfg.needsReconnect = false;
    }

    if (body.mode !== undefined) {
      const mode = text(body.mode);
      if (!TIMETREE_MODES.includes(mode)) {
        return { ok: false, status: 400, code: 'invalid_mode', message: '연동 방식은 session(타임트리 로그인), ics(주소·파일), off(끔) 중 하나여야 해요.' };
      }
      cfg.mode = mode;
      cfg.enabled = mode !== 'off';
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return { ok: false, status: 400, code: 'invalid_enabled', message: '켜기·끄기는 true/false로 보내 주세요.' };
      cfg.enabled = Boolean(body.enabled);
      if (!cfg.enabled) cfg.mode = 'off';
    }
    if (body.intervalMinutes !== undefined) {
      const minutes = Math.round(Number(body.intervalMinutes));
      if (!Number.isFinite(minutes) || minutes < MIN_INTERVAL_MINUTES || minutes > MAX_INTERVAL_MINUTES) {
        return { ok: false, status: 400, code: 'invalid_interval', message: `동기화 주기는 ${MIN_INTERVAL_MINUTES}분에서 ${MAX_INTERVAL_MINUTES}분 사이로 정해 주세요.` };
      }
      cfg.intervalMinutes = minutes;
    }

    if (body.calendars !== undefined) {
      if (!Array.isArray(body.calendars)) return { ok: false, status: 400, code: 'invalid_calendars', message: '캘린더는 배열로 보내 주세요.' };
      const ids = [];
      for (const entry of body.calendars) {
        const id = typeof entry === 'object' && entry ? String(entry.id ?? '') : String(entry ?? '');
        if (!id) continue;
        if (!CALENDAR_ID_RE.test(id)) return { ok: false, status: 400, code: 'invalid_calendar_id', message: '캘린더 id 형식이 올바르지 않아요.' };
        if (!ids.includes(id)) ids.push(id);
      }
      if (ids.length > MAX_CALENDARS) return { ok: false, status: 400, code: 'too_many_calendars', message: `캘린더는 최대 ${MAX_CALENDARS}개까지 고를 수 있어요.` };
      cfg.calendars = ids;
    }

    if (body.icsUrl !== undefined) {
      const checked = validateIcsUrl(body.icsUrl);
      if (!checked.ok) return { ok: false, status: 400, code: 'invalid_ics_url', message: checked.message };
      cfg.icsUrl = checked.value;
      if (checked.value && (body.icsSource === undefined)) cfg.icsSource = 'url';
    }
    if (body.icsSource !== undefined) {
      const source = text(body.icsSource);
      if (source !== 'url' && source !== 'upload') return { ok: false, status: 400, code: 'invalid_ics_source', message: 'ICS 방식은 url(주소) 또는 upload(올린 파일) 중 하나예요.' };
      cfg.icsSource = source;
    }
    if (body.icsText !== undefined) {
      const rawText = typeof body.icsText === 'string' ? body.icsText : '';
      if (!rawText.includes('BEGIN:VCALENDAR') || !rawText.includes('BEGIN:VEVENT')) {
        return { ok: false, status: 400, code: 'invalid_ics', message: '.ics 파일 내용이 아니에요. 타임트리에서 받은 ICS 파일을 올려 주세요.' };
      }
      if (Buffer.byteLength(rawText, 'utf8') > MAX_ICS_TEXT) {
        return { ok: false, status: 413, code: 'ics_too_large', message: 'ICS 내용이 너무 커요. (최대 200KB)' };
      }
      if (!uploadFile) return { ok: false, status: 500, code: 'no_storage', message: 'ICS 파일을 저장할 곳이 없어요.' };
      fs.mkdirSync(path.dirname(uploadFile), { recursive: true });
      fs.writeFileSync(uploadFile, rawText, 'utf8');
      cfg.icsSource = 'upload';
      cfg.icsSavedAt = iso(now());
      if (body.mode === undefined) {
        cfg.mode = 'ics';
        cfg.enabled = true;
      }
    }

    const wantsSession = body.sessionCookie !== undefined || body.session !== undefined || body.sessionId !== undefined;
    if (wantsSession) {
      const raw = body.sessionCookie ?? body.session ?? body.sessionId;
      const parsed = parseCookieInput(raw);
      if (!parsed || !SESSION_ID_RE.test(parsed.sessionId)) {
        return { ok: false, status: 400, code: 'invalid_session', message: '쿠키 값이 올바르지 않아요. `_session_id=...` 형태 그대로 붙여 넣어 주세요.' };
      }
      const savedAt = iso(now());
      writeSession({ cookieName: parsed.cookieName, sessionId: parsed.sessionId, savedAt });
      cfg.sessionSavedAt = savedAt;
      cfg.needsReconnect = false;
      if (body.mode === undefined && (!cfg.mode || cfg.mode === 'off')) {
        cfg.mode = 'session';
        cfg.enabled = true;
      }
    }

    if (cfg.mode === 'session' && !readSession()) {
      cfg.lastError = { code: 'no_session', message: '타임트리 세션 쿠키가 아직 없어요. `_session_id` 쿠키를 넣어 주세요.', at: iso(now()) };
    }
    if (cfg.mode === 'ics') {
      const hasSource = cfg.icsSource === 'upload' ? Boolean(uploadFile && fs.existsSync(uploadFile)) : Boolean(cfg.icsUrl);
      if (!hasSource) {
        return { ok: false, status: 400, code: 'ics_missing', message: 'ICS 방식을 고르려면 ICS 주소를 넣거나 .ics 파일을 올려 주세요.' };
      }
    }

    writeConfig(cfg);
    schedule();
    return {
      ok: true,
      message: cfg.mode === 'off' ? '타임트리 연동을 껐어요.' : '타임트리 설정을 저장했어요.',
      timetree: status(),
      calendars: status().calendars,
      syncNow: body.syncNow === true,
    };
  }

  /** 세션 쿠키만으로 캘린더 목록을 다시 읽는다(저장 직후 화면 채우기용). */
  async function refreshCalendars() {
    const cfg = readConfig();
    const session = readSession();
    if (!session) return { ok: false, code: 'no_session', message: '타임트리 세션이 아직 없어요.' };
    try {
      const calendars = await listCalendars(session);
      if (calendars.length) {
        cfg.calendarList = calendars;
        cfg.lastError = null;
        cfg.needsReconnect = false;
        writeConfig(cfg);
      }
      return { ok: true, calendars: status().calendars };
    } catch (error) {
      const code = error?.code || 'error';
      cfg.lastError = { code, message: error?.message || '캘린더 목록을 읽지 못했어요.', at: iso(now()) };
      if (code === 'auth') cfg.needsReconnect = true;
      writeConfig(cfg);
      return { ok: false, code, message: cfg.lastError.message, needsReconnect: cfg.needsReconnect };
    }
  }

  function schedule() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (!started) return;
    const cfg = readConfig();
    if (!cfg.enabled || cfg.mode === 'off') return;
    const minutes = Math.max(MIN_INTERVAL_MINUTES, cfg.intervalMinutes || DEFAULT_INTERVAL_MINUTES);
    timer = setInterval(() => {
      sync({ reason: 'auto' }).catch(() => {});
    }, minutes * 60_000);
    timer.unref?.();
  }

  function start({ syncOnStart = true, delayMs = 2000 } = {}) {
    started = true;
    schedule();
    const cfg = readConfig();
    if (!syncOnStart || !cfg.enabled || cfg.mode === 'off') return;
    const boot = setTimeout(() => {
      sync({ reason: 'boot' }).catch(() => {});
    }, delayMs);
    boot.unref?.();
  }

  function stop() {
    started = false;
    if (timer) clearInterval(timer);
    timer = null;
  }

  return {
    sync,
    saveConfig,
    status,
    summary,
    refreshCalendars,
    nextEvents,
    start,
    stop,
    /** 테스트용 — 현재 예약된 자동 동기화 간격(분). */
    get intervalMinutes() {
      return readConfig().intervalMinutes;
    },
    get syncing() {
      return syncing;
    },
  };
}
