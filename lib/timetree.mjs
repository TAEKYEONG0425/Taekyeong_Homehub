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
import net from 'node:net';
import dns from 'node:dns';
import { dayStamp, diffDaysFromToday } from './dday.mjs';
import { mergeTimetreeEvents, pruneTimetreeEvents } from './schedule.mjs';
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
/** ICS 주소가 넘어갈 수 있는 리다이렉트 홉 수(매 홉을 똑같이 검사한다). */
const MAX_ICS_REDIRECTS = 3;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const SESSION_ID_RE = /^[^\s;"']{6,2048}$/;
const CALENDAR_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TT_HEADERS = { 'X-TimeTreeA': 'web/2.1.0/ko', accept: 'application/json' };
/** 쓰기(POST)는 타임트리 웹 브라우저와 같은 모양으로 보낸다 — 웹이 스스로 보내는 헤더·UA를 맞춘다. */
const WRITE_UA = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const CSRF_META_RE = /<meta name="csrf-token" content="([^"]+)"/;
/** CSRF 토큰과 내 사용자 id는 자주 바뀌지 않는다 — 매번 다시 받지 않고 잠깐 캐시한다. */
const CSRF_TTL_MS = 10 * 60_000;
const USER_TTL_MS = 60 * 60_000;
const AUTH_MESSAGE = '타임트리 로그인이 만료됐어요. 타임트리 웹에서 다시 로그인한 뒤 쿠키를 새로 넣어 주세요.';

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
    writeCalendar: '', // 홈허브에서 만든 일정을 올릴 캘린더 id. 비우면 고른 캘린더 중 첫 번째(1번 공유 달력)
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
    writeCalendar: CALENDAR_ID_RE.test(String(saved.writeCalendar || '')) ? String(saved.writeCalendar) : '',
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

/** 'YYYY-MM-DD' → 그 날의 UTC 자정(ms). 타임트리 종일 일정은 이 값을 start_at=end_at으로 쓴다. */
export function allDayTimestamp(dateOnly) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateOnly || '').trim());
  if (!match) return null;
  const stamp = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(stamp) ? stamp : null;
}

/** 설정·API가 받은 캘린더 id에서 쓰기 대상 후보를 정한다. */
function pickWriteCalendar(details, cfg) {
  if (!Array.isArray(details) || !details.length) return null;
  const byId = new Map(details.map((item) => [item.id, item]));
  if (cfg.writeCalendar && byId.has(cfg.writeCalendar)) return byId.get(cfg.writeCalendar);
  // 기본은 사용자가 이미 고른 캘린더 중 첫 번째 — 태경 님 기준 1번(규리 님과 공유하는 달력).
  const selected = cfg.calendars.map((id) => byId.get(id)).filter(Boolean);
  return selected[0] || details[0] || null;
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

/* ------------------------------------------------------- ICS 주소 안전 검사 */
/*
 * ICS 주소는 사용자가 넣는 값이라, 그대로 fetch하면 서버가 닿는 안쪽 주소
 * (127.0.0.1 관리 포트, 169.254.169.254 메타데이터, 사설망)로 요청을 보내는 통로가 된다(SSRF).
 * 그래서 세 겹으로 막는다.
 *   1) http:/https:만 — 파일·gopher 같은 다른 프로토콜 금지
 *   2) 호스트 이름·IP 리터럴 검사 — localhost, *.local, 사설·루프백·링크로컬 대역
 *   3) 실제 IP 확인(dns.lookup all) — 공개 이름이 사설 IP로 풀리는 DNS 리바인딩까지
 * 리다이렉트는 직접 따라가며 매 홉을 같은 검사에 통과시킨다(최대 MAX_ICS_REDIRECTS홉).
 *
 * allowHosts는 테스트에서 로컬 가짜 ICS 서버(127.0.0.1)를 쓰기 위한 구멍이고,
 * 프로덕션 기본값은 언제나 빈 배열(= 전부 차단)이다. 환경변수로는 열리지 않는다.
 */

const BLOCKED_HOST_NAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
]);
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.localdomain', '.internal', '.home.arpa', '.lan'];

const BLOCKED_IP = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], // '이 호스트'·0 대역
  ['10.0.0.0', 8], // 사설
  ['100.64.0.0', 10], // 통신사 NAT
  ['127.0.0.0', 8], // 루프백
  ['169.254.0.0', 16], // 링크로컬·클라우드 메타데이터
  ['172.16.0.0', 12], // 사설
  ['192.0.0.0', 24], // IETF 예약
  ['192.0.2.0', 24], // 문서용
  ['192.88.99.0', 24], // 6to4 릴레이
  ['192.168.0.0', 16], // 사설
  ['198.18.0.0', 15], // 벤치마크
  ['198.51.100.0', 24], // 문서용
  ['203.0.113.0', 24], // 문서용
  ['224.0.0.0', 4], // 멀티캐스트
  ['240.0.0.0', 4], // 예약·브로드캐스트
]) {
  BLOCKED_IP.addSubnet(address, prefix, 'ipv4');
}
BLOCKED_IP.addAddress('::', 'ipv6'); // 지정 안 됨
BLOCKED_IP.addAddress('::1', 'ipv6'); // 루프백
BLOCKED_IP.addSubnet('fc00::', 7, 'ipv6'); // 유니크 로컬
BLOCKED_IP.addSubnet('fe80::', 10, 'ipv6'); // 링크로컬
BLOCKED_IP.addSubnet('fec0::', 10, 'ipv6'); // 사이트 로컬(폐지)
BLOCKED_IP.addSubnet('ff00::', 8, 'ipv6'); // 멀티캐스트
BLOCKED_IP.addSubnet('2001:db8::', 32, 'ipv6'); // 문서용

/** 대괄호·포트·zone(eth0)을 떼고 소문자 호스트만 남긴다. */
function bareHost(value) {
  let host = String(value ?? '').trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  const zone = host.indexOf('%');
  if (zone !== -1) host = host.slice(0, zone);
  if (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

/** IPv6 안에 박힌 IPv4(::ffff:127.0.0.1 / ::ffff:7f00:1)를 꺼낸다. */
function embeddedIpv4(host) {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host);
  if (dotted) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (!hex) return null;
  const hi = parseInt(hex[1], 16);
  const lo = parseInt(hex[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * IP 하나가 안쪽(루프백·사설·링크로컬·멀티캐스트) 주소인지 본다.
 * @returns {boolean|null} true=막을 주소, false=바깥 주소, null=IP가 아님
 */
export function isBlockedIp(address) {
  const host = bareHost(address);
  if (!host) return null;
  const family = net.isIP(host);
  if (family === 0) return null;
  const inner = embeddedIpv4(host);
  if (inner) return BLOCKED_IP.check(inner, 'ipv4');
  return BLOCKED_IP.check(host, family === 6 ? 'ipv6' : 'ipv4');
}

/** localhost·*.local 처럼 이름 자체로 안쪽인 호스트. */
export function isBlockedHostName(host) {
  const value = bareHost(host);
  if (!value) return true;
  if (BLOCKED_HOST_NAMES.has(value)) return true;
  return BLOCKED_HOST_SUFFIXES.some((suffix) => value.endsWith(suffix));
}

function isAllowlistedHost(host, allowHosts) {
  if (!Array.isArray(allowHosts) || !allowHosts.length) return false;
  const value = bareHost(host);
  return allowHosts.some((entry) => bareHost(entry) === value);
}

function blockedMessage() {
  return '집이나 회사 안쪽 주소(로컬·사설 IP)로는 ICS를 받아 올 수 없어요. 타임트리가 준 구독 주소를 그대로 넣어 주세요.';
}

/**
 * 이름을 풀지 않고 볼 수 있는 만큼만 본다(저장 시점 검사).
 * @returns {{ ok: true, url: string, host: string, needsLookup: boolean } | { ok: false, code: string, message: string }}
 */
export function inspectIcsUrl(raw, { allowHosts = [] } = {}) {
  const value = text(raw);
  if (!value) return { ok: false, code: 'invalid_ics_url', message: 'ICS 주소가 비어 있어요.' };
  if (value.length > 1000) return { ok: false, code: 'invalid_ics_url', message: 'ICS 주소가 너무 길어요.' };
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, code: 'invalid_ics_url', message: 'ICS 주소 형식이 올바르지 않아요.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, code: 'invalid_ics_url', message: 'ICS 주소는 http:// 또는 https://로 시작해야 해요.' };
  }
  const host = bareHost(url.hostname);
  if (!host) return { ok: false, code: 'invalid_ics_url', message: 'ICS 주소에 호스트가 없어요.' };
  if (isAllowlistedHost(host, allowHosts)) return { ok: true, url: url.toString(), host, needsLookup: false };
  if (isBlockedHostName(host)) return { ok: false, code: 'blocked_ics_url', message: blockedMessage() };
  const literal = isBlockedIp(host);
  if (literal === true) return { ok: false, code: 'blocked_ics_url', message: blockedMessage() };
  if (literal === false) return { ok: true, url: url.toString(), host, needsLookup: false };
  // IP가 아닌 이름 — 실제 IP 확인은 부르는 쪽에서(동기화 때).
  return { ok: true, url: url.toString(), host, needsLookup: true };
}

/**
 * 실제로 요청하기 직전 검사. 이름이면 dns.lookup(all)으로 모든 IP를 받아 하나라도 안쪽이면 막는다.
 * @param {object} [options]
 * @param {(host: string, opts: object) => Promise<any>} [options.lookup]
 * @param {string[]} [options.allowHosts] 테스트 전용 — 프로덕션은 넘기지 않는다
 */
export async function assertSafeIcsUrl(raw, { lookup = dns.promises.lookup, allowHosts = [] } = {}) {
  const inspected = inspectIcsUrl(raw, { allowHosts });
  if (!inspected.ok) return inspected;
  if (!inspected.needsLookup) return { ok: true, url: inspected.url, host: inspected.host };
  let found;
  try {
    found = await lookup(inspected.host, { all: true, verbatim: true });
  } catch {
    return { ok: false, code: 'ics_dns', message: 'ICS 주소의 호스트를 찾지 못했어요. 주소를 다시 확인해 주세요.' };
  }
  const list = Array.isArray(found) ? found : found ? [found] : [];
  const addresses = list
    .map((entry) => (typeof entry === 'string' ? entry : entry?.address))
    .filter(Boolean);
  if (!addresses.length) {
    return { ok: false, code: 'ics_dns', message: 'ICS 주소의 호스트를 찾지 못했어요. 주소를 다시 확인해 주세요.' };
  }
  for (const address of addresses) {
    if (isBlockedIp(address) !== false) return { ok: false, code: 'blocked_ics_url', message: blockedMessage() };
  }
  return { ok: true, url: inspected.url, host: inspected.host };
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
 * @param {Function} [options.lookupImpl] 테스트에서 DNS 조회를 바꿔 끼운다
 * @param {string[]} [options.icsHostAllowlist] 테스트 전용 — 로컬 가짜 ICS 서버 호스트만 허용. 프로덕션은 비운다
 */
export function createTimeTree({
  state,
  config,
  now = Date.now,
  save = () => {},
  fetchImpl = globalThis.fetch,
  lookupImpl = dns.promises.lookup,
  icsHostAllowlist = [],
} = {}) {
  const timeZone = config?.timezone || 'Asia/Seoul';
  const configFile = config?.timetreeConfigFile || null;
  const sessionFile = config?.timetreeSessionFile || null;
  const uploadFile = config?.timetreeUploadFile || null;
  const apiBase = String(config?.timetree?.apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
  const timeoutMs = Number(config?.timetree?.timeoutMs) || 12_000;
  /** 허용 목록은 테스트만 쓰는 구멍이다 — 환경변수로는 열리지 않게 여기서만 받는다. */
  const allowHosts = Array.isArray(icsHostAllowlist) ? icsHostAllowlist.filter((host) => typeof host === 'string' && host) : [];
  const ctx = { apiBase, timeZone, timeoutMs, maxPages: MAX_PAGES, maxEvents: MAX_EVENTS, fetchImpl };

  let timer = null;
  let syncing = false;
  let started = false;
  /** 진행 중인 동기화 약속 — 일정을 올리기 전에 끝나기를 기다려, 방금 만든 일정이 곧바로 지워지지 않게 한다. */
  let syncPromise = null;
  let csrfCache = { token: null, at: 0 };
  let userCache = { id: null, at: 0 };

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

  /** 타임트리 웹 API 한 번 호출 — 상태·본문을 그대로 돌려준다(쓰기는 4xx를 직접 본다). */
  async function send(pathname, session, { method = 'GET', body = null, headers = {}, base = apiBase } = {}) {
    let res;
    try {
      const controller = new AbortController();
      const timerHandle = setTimeout(() => controller.abort(), timeoutMs);
      timerHandle.unref?.();
      try {
        res = await ctx.fetchImpl(`${base}${pathname}`, {
          method,
          headers: { ...TT_HEADERS, cookie: `${session.cookieName}=${session.sessionId}`, ...headers },
          ...(body === null ? {} : { body: JSON.stringify(body) }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timerHandle);
      }
    } catch (error) {
      const reason = error?.name === 'AbortError' ? '응답이 너무 늦어요' : '네트워크 오류';
      throw new TimeTreeError('network', `타임트리 서버에 연결하지 못했어요. (${reason})`);
    }
    let rawText = '';
    try {
      rawText = await res.text();
    } catch {
      rawText = '';
    }
    let json = null;
    if (rawText) {
      try {
        json = JSON.parse(rawText);
      } catch {
        json = null;
      }
    }
    return { ok: res.ok, status: res.status, json, text: rawText };
  }

  async function request(pathname, session) {
    const res = await send(pathname, session);
    if (res.status === 401 || res.status === 403) throw new TimeTreeError('auth', AUTH_MESSAGE);
    if (res.json?.error?.code === -403) throw new TimeTreeError('auth', AUTH_MESSAGE);
    if (!res.ok) throw new TimeTreeError('http', `타임트리 응답이 이상해요. (HTTP ${res.status})`);
    if (!res.json || typeof res.json !== 'object') throw new TimeTreeError('parse', '타임트리 응답을 읽지 못했어요.');
    return res.json;
  }

  async function listCalendars(session) {
    const json = await request('/v1/calendars', session);
    const list = Array.isArray(json.calendars) ? json.calendars : [];
    return list
      .filter((item) => item && item.id !== undefined && item.id !== null && !item.deactivated_at)
      .map((item) => ({ id: String(item.id), name: text(item.name).slice(0, 60) || '이름 없는 캘린더' }))
      .slice(0, 50);
  }

  /** 캘린더 목록을 쓰기에 필요한 정보(주인·라벨)까지 같이 읽는다. */
  async function listCalendarDetails(session) {
    const json = await request('/v1/calendars', session);
    const list = Array.isArray(json.calendars) ? json.calendars : [];
    return list
      .filter((item) => item && item.id !== undefined && item.id !== null && !item.deactivated_at)
      .slice(0, MAX_CALENDARS)
      .map((item) => ({
        id: String(item.id),
        name: text(item.name).slice(0, 60) || '이름 없는 캘린더',
        authorId: item.author_id === undefined || item.author_id === null ? null : String(item.author_id),
        purpose: text(item.purpose).slice(0, 40),
        labelIds: Array.isArray(item.calendar_labels)
          ? item.calendar_labels.map((label) => Number(label?.id)).filter((id) => Number.isInteger(id) && id > 0).slice(0, 30)
          : [],
      }));
  }

  /** 타임트리 계정의 내 사용자 id — 일정 작성자(attendees)로 넣어야 한다. */
  async function currentUserId(session) {
    if (userCache.id && now() - userCache.at < USER_TTL_MS) return userCache.id;
    const json = await request('/v1/user', session);
    const id = json?.user?.id;
    if (id === undefined || id === null || id === '') return null;
    userCache = { id: String(id), at: now() };
    return userCache.id;
  }

  /**
   * 일정 쓰기에 딸린 CSRF 토큰.
   * 타임트리 웹은 새 일정 화면의 meta 태그 값을 x-csrf-token으로 보낸다. 토큰을 못 받으면
   * 그냥 보내고, 422가 오면 토큰을 새로 받아 한 번 더 시도한다.
   */
  async function csrfToken(session, calendarId) {
    if (csrfCache.token && now() - csrfCache.at < CSRF_TTL_MS) return csrfCache.token;
    const origin = apiBase.replace(/\/api$/, '');
    let res = null;
    try {
      res = await send(`/calendars/${encodeURIComponent(calendarId)}/events/new`, session, {
        base: origin,
        headers: { accept: 'text/html,application/xhtml+xml' },
      });
    } catch {
      return null;
    }
    const token = CSRF_META_RE.exec(res.text || '')?.[1] || null;
    csrfCache = { token, at: token ? now() : 0 };
    return token;
  }

  /** 새 일정 하나를 보낸다. 422면 CSRF 토큰을 새로 받아 한 번 더. */
  async function postEvent(session, calendarId, payload) {
    const origin = apiBase.replace(/\/api$/, '');
    let lastStatus = 0;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) csrfCache = { token: null, at: 0 };
      const token = await csrfToken(session, calendarId);
      const res = await send(`/v1/calendar/${encodeURIComponent(calendarId)}/event`, session, {
        method: 'POST',
        body: payload,
        headers: {
          'content-type': 'application/json',
          'user-agent': WRITE_UA,
          origin,
          referer: `${origin}/calendars/${encodeURIComponent(calendarId)}/events/new`,
          ...(token ? { 'x-csrf-token': token } : {}),
        },
      });
      if (res.status === 401 || res.status === 403 || res.json?.error?.code === -403) throw new TimeTreeError('auth', AUTH_MESSAGE);
      if (res.ok && res.json?.event) return res.json.event;
      lastStatus = res.status;
    }
    throw new TimeTreeError('write_rejected', `타임트리가 일정을 받아 주지 않았어요. (HTTP ${lastStatus || 422})`);
  }

  /** 쓰기(POST)가 가능한 상태인지 — 설정·세션만 본다(시간이 걸리는 확인은 하지 않는다). */
  function canWrite() {
    const cfg = readConfig();
    if (!cfg.enabled || cfg.mode !== 'session') return { ready: false, reason: 'mode' };
    if (!readSession()) return { ready: false, reason: 'no_session' };
    return { ready: true, reason: null };
  }

  /** 동기화 중이면 끝날 때까지 기다린다(방금 올린 일정이 지워지는 것을 막는다). */
  async function waitForSync() {
    if (syncPromise) {
      try {
        await syncPromise;
      } catch {
        /* 동기화 실패는 여기서 상관하지 않는다. */
      }
    }
  }

  /**
   * 홈허브에서 만든 일정을 타임트리에 **종일** 일정으로 하나 올린다.
   * 시간대는 넣지 않는다 — start_at=end_at=그 날 UTC 자정, all_day: true.
   * @param {{ title: string, date: string, note?: string }} event
   * @param {{ calendarId?: string }} [options]
   * @returns {Promise<{ ok: true, calendarId: string, calendarName: string, externalId: string, date: string, title: string, auto: boolean } | { ok: false, code: string, message: string }>}
   */
  async function createAllDayEvent(event = {}, { calendarId = '' } = {}) {
    const cfg = readConfig();
    if (!cfg.enabled || cfg.mode !== 'session') {
      return { ok: false, code: 'disabled', message: '타임트리 로그인 연동이 켜져 있을 때만 일정을 올릴 수 있어요.' };
    }
    const session = readSession();
    if (!session) {
      return { ok: false, code: 'no_session', message: '타임트리 세션이 없어 일정을 올리지 못했어요. 제어판에서 로그인 쿠키를 넣어 주세요.' };
    }
    const title = text(event?.title).slice(0, 60);
    if (!title) return { ok: false, code: 'invalid_title', message: '일정 이름이 비어 있어요.' };
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(event?.date || '')) ? String(event.date) : dayStamp(now(), timeZone);
    const startMs = allDayTimestamp(day);
    if (startMs === null) return { ok: false, code: 'invalid_date', message: '날짜는 YYYY-MM-DD 형식으로 정해 주세요.' };

    await waitForSync();
    const before = iso(now());
    try {
      const details = await listCalendarDetails(session);
      const wanted = CALENDAR_ID_RE.test(String(calendarId || '')) ? String(calendarId) : '';
      const target = pickWriteCalendar(details, { calendars: cfg.calendars, writeCalendar: wanted || cfg.writeCalendar });
      if (!target) return { ok: false, code: 'no_calendar', message: '타임트리에서 일정을 올릴 달력을 찾지 못했어요.' };
      const userId = await currentUserId(session);
      const payload = {
        title,
        all_day: true,
        start_at: startMs,
        start_timezone: 'UTC',
        end_at: startMs,
        end_timezone: 'UTC',
        category: 1,
        type: 0,
        label_id: target.labelIds[0] || 1,
        attendees: userId ? [userId] : [],
        alerts: [],
        recurrences: [],
        location: '',
        location_lat: null,
        location_lon: null,
        url: null,
        note: text(event?.note).slice(0, 120) || null,
        attachment: { virtual_user_attendees: [] },
        files: [],
      };
      const created = await postEvent(session, target.id, payload);
      const mapped = mapTimetreeEvent(created, { calendarId: target.id, timeZone });
      if (!mapped) {
        return { ok: false, code: 'parse', message: '타임트리가 보낸 일정을 읽지 못했어요.' };
      }
      cfg.lastError = null;
      cfg.needsReconnect = false;
      writeConfig(cfg);
      return {
        ok: true,
        calendarId: target.id,
        calendarName: target.name,
        externalId: mapped.externalId,
        date: mapped.date,
        title: mapped.title,
        auto: !(wanted || cfg.writeCalendar),
      };
    } catch (error) {
      const code = error?.code || 'error';
      if (code === 'auth') {
        cfg.needsReconnect = true;
        cfg.lastError = { code, message: error?.message || AUTH_MESSAGE, at: before };
        writeConfig(cfg);
        save();
      }
      return { ok: false, code, message: error?.message || '타임트리에 일정을 올리지 못했어요.' };
    }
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

  /**
   * ICS 주소 실제로 가져온다. 매 홉(리다이렉트 포함)마다 assertSafeIcsUrl을 통과해야 한다.
   * redirect: 'manual'로 두고 직접 따라가므로, 안쪽 주소로 넘기는 리다이렉트도 여기서 막힌다.
   */
  async function fetchIcsResponse(rawUrl) {
    let current = rawUrl;
    for (let hop = 0; hop <= MAX_ICS_REDIRECTS; hop += 1) {
      const safe = await assertSafeIcsUrl(current, { lookup: lookupImpl, allowHosts });
      if (!safe.ok) throw new TimeTreeError(safe.code, safe.message);
      let res;
      try {
        const controller = new AbortController();
        const timerHandle = setTimeout(() => controller.abort(), timeoutMs);
        timerHandle.unref?.();
        try {
          res = await ctx.fetchImpl(safe.url, {
            method: 'GET',
            headers: { accept: 'text/calendar,text/plain,*/*' },
            signal: controller.signal,
            redirect: 'manual',
          });
        } finally {
          clearTimeout(timerHandle);
        }
      } catch (error) {
        const reason = error?.name === 'AbortError' ? '응답이 너무 늦어요' : '네트워크 오류';
        throw new TimeTreeError('network', `ICS 주소에 연결하지 못했어요. (${reason})`);
      }
      const location = res.headers?.get?.('location');
      if (REDIRECT_STATUS.has(res.status) && location) {
        let next;
        try {
          next = new URL(location, safe.url).toString();
        } catch {
          throw new TimeTreeError('blocked_ics_url', 'ICS 주소가 엉뚱한 곳으로 넘어가요.');
        }
        current = next;
        continue;
      }
      return res;
    }
    throw new TimeTreeError('blocked_ics_url', 'ICS 주소가 너무 여러 번 넘어가서 읽지 못했어요.');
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
    const res = await fetchIcsResponse(cfg.icsUrl);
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

  /** 동기화 한 번. 진행 중인 동기화는 약속으로 남겨, 일정을 올리기 전에 기다릴 수 있게 한다. */
  function sync(options = {}) {
    if (syncing) return runSync(options);
    const run = runSync(options);
    syncPromise = run.then(
      () => {},
      () => {},
    ).finally(() => {
      syncPromise = null;
    });
    return run;
  }

  async function runSync({ reason = 'manual' } = {}) {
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
      write: {
        ready: canWrite().ready,
        auto: !cfg.writeCalendar,
        calendarId: cfg.writeCalendar || (cfg.calendars[0] || null),
        calendarName: (cfg.calendarList.find((item) => item.id === (cfg.writeCalendar || cfg.calendars[0])) || {}).name || null,
      },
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
      write: full.write,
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

  /**
   * 지금 설정으로 '관리 중'인 sourceRef 목록.
   * - 연동 끔·off: 한 캘린더도 관리하지 않는다(빈 배열).
   * - ics: 'ics' 하나뿐이다.
   * - session: 고른 캘린더. 비어 있으면 '전체'라는 뜻이라 마지막으로 읽은 목록을 쓴다.
   * - 목록을 아직 한 번도 못 읽었으면 null — 모르는 상태에서 지우지 않는다.
   */
  function selectedSourceRefs(cfg) {
    if (!cfg.enabled || cfg.mode === 'off') return [];
    if (cfg.mode === 'ics') return ['ics'];
    if (cfg.calendars.length) return cfg.calendars.slice();
    if (cfg.calendarList.length) return cfg.calendarList.map((item) => item.id);
    return null;
  }

  function validateIcsUrl(value) {
    const raw = text(value);
    if (!raw) return { ok: true, value: '' };
    // 저장 시점에는 이름을 풀어 보지 않고, 형식·호스트 이름·IP 리터럴만 본다(실제 IP 확인은 동기화 때).
    const inspected = inspectIcsUrl(raw, { allowHosts });
    if (!inspected.ok) return { ok: false, code: inspected.code, message: inspected.message };
    return { ok: true, value: inspected.url };
  }

  /**
   * 설정 저장. 세션 쿠키는 응답에 다시 싣지 않는다.
   * 저장하면서 '더 이상 고르지 않은 캘린더'의 일정은 바로 정리한다(수동 일정은 그대로).
   * @returns {{ ok: boolean, status?: number, code?: string, message?: string, timetree?: object, calendars?: object[], removedEvents?: number }}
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

    if (body.writeCalendar !== undefined) {
      const raw = body.writeCalendar === null ? '' : String(body.writeCalendar).trim();
      if (raw && !CALENDAR_ID_RE.test(raw)) {
        return { ok: false, status: 400, code: 'invalid_write_calendar', message: '일정을 올릴 달력 id 형식이 올바르지 않아요.' };
      }
      if (raw && cfg.calendarList.length && !cfg.calendarList.some((item) => item.id === raw)) {
        return { ok: false, status: 400, code: 'unknown_write_calendar', message: '그 달력을 찾지 못했어요. 달력 목록을 다시 불러와 주세요.' };
      }
      cfg.writeCalendar = raw;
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
      if (!checked.ok) return { ok: false, status: 400, code: checked.code || 'invalid_ics_url', message: checked.message };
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
      // 올린 .ics에는 가족 일정이 들어 있다. 다른 사용자에게 열리지 않게 0600으로 만든다.
      fs.writeFileSync(uploadFile, rawText, { encoding: 'utf8', mode: 0o600 });
      try {
        fs.chmodSync(uploadFile, 0o600);
      } catch {
        /* 이미 있던 파일의 권한을 못 바꿔도 저장은 끝난 것으로 본다. */
      }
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

    // 선택에서 빠졌거나(연동 끔·방식 전환 포함) 더 이상 관리하지 않는 타임트리 일정은 바로 지운다.
    // 손으로 넣은 일정(source: 'manual')은 이 함수가 절대 건드리지 않는다.
    const pruned = pruneTimetreeEvents(state, { keepRefs: selectedSourceRefs(cfg) });

    writeConfig(cfg);
    if (pruned.removed) save();
    schedule();
    return {
      ok: true,
      message: cfg.mode === 'off'
        ? '타임트리 연동을 껐어요.'
        : pruned.removed
          ? `타임트리 설정을 저장했어요. (고르지 않은 캘린더 일정 ${pruned.removed}개 정리)`
          : '타임트리 설정을 저장했어요.',
      removedEvents: pruned.removed,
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
    createAllDayEvent,
    canWrite,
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
