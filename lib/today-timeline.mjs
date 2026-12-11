/**
 * 오늘의 실행 기록 — 홈허브 제어 화면의 타임라인 그래프·요약 표.
 *
 * 육아 타이머의 오늘 기록(수유·수면·기저귀·유축·목욕)과 오늘 실행된 예약(루틴)을
 * 0시~24시 축에 올릴 수 있는 숫자로만 내려준다. 픽셀 위치·색은 화면(style.css)이 정한다.
 * 저장은 하지 않고 조회할 때마다 state.timers / state.routines 에서 계산한다.
 * '오늘'은 다른 육아 요약과 마찬가지로 홈허브 시간대(기본 Asia/Seoul) 자정 기준이다.
 */
import { dayStamp } from './dday.mjs';
import { timeLabel } from './util.mjs';
import { TIMER_DEFS } from './timers.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const zoneOffsetCache = new Map();

/** 그 시각이 timeZone에서 몇 ms 앞서는지(로컬 - UTC). 자정 계산에만 쓴다. */
function zoneOffset(ms, timeZone) {
  const key = String(timeZone || 'Asia/Seoul');
  let dtf = zoneOffsetCache.get(key);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: key,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    zoneOffsetCache.set(key, dtf);
  }
  const parts = dtf.formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((part) => part.type === type)?.value || 0);
  const hour = get('hour') % 24;
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), hour, get('minute'), get('second'));
  return asUtc - ms;
}

/** 'YYYY-MM-DD'(홈허브 시간대) 자정의 epoch ms. */
export function dayStartOf(stamp, timeZone = 'Asia/Seoul') {
  const [year, month, day] = String(stamp).split('-').map(Number);
  if (!year || !month || !day) return null;
  const base = Date.UTC(year, month - 1, day);
  let guess = base;
  // 오프셋을 두 번 풀면 서머타임이 있는 시간대에서도 자정에 정확히 붙는다.
  for (let i = 0; i < 2; i += 1) guess = base - zoneOffset(guess, timeZone);
  return guess;
}

function spanText(ms) {
  const total = Math.floor(Math.max(0, ms) / MINUTE);
  if (total <= 0) return '';
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h}시간 ${m}분`;
  if (h) return `${h}시간`;
  return `${m}분`;
}

function entryText(def, entry) {
  const bits = [];
  if (entry.mode === 'formula') bits.push('분유');
  else if (entry.mode === 'pumped') bits.push('유축');
  else if (entry.mode === 'breast') bits.push(entry.side === 'left' ? '모유 왼쪽' : entry.side === 'right' ? '모유 오른쪽' : '모유');
  if (entry.amountMl != null && Number.isFinite(Number(entry.amountMl))) bits.push(`${Number(entry.amountMl)}ml`);
  if (entry.diaper === 'pee') bits.push('소변');
  else if (entry.diaper === 'poop') bits.push('대변');
  else if (entry.diaper === 'both') bits.push('소변·대변');
  if (entry.durationMs > 0) bits.push(spanText(entry.durationMs));
  if (!bits.length && entry.note) bits.push(String(entry.note).slice(0, 20));
  return bits.length ? `${def.short} ${bits.join(' ')}` : def.short;
}

/**
 * 타이머 하나의 오늘치 — 점(순간 기록)과 막대(길이 기록).
 * 수면·목욕처럼 durationMs가 있는 기록은 [기록시각 - 길이, 기록시각] 구간으로 그린다.
 */
function rowOfTimer(state, def, today, { startMs, endMs, at, timeZone }) {
  const timer = state?.timers?.[def.id] || null;
  const history = Array.isArray(timer?.history) ? timer.history : [];
  const points = [];
  const spans = [];
  let totalMs = 0;
  let totalMl = 0;
  let breastCount = 0;
  let pee = 0;
  let poop = 0;

  for (const entry of history) {
    if (!entry || (entry.kind !== 'log' && entry.kind !== 'record') || typeof entry.at !== 'string') continue;
    const ms = Date.parse(entry.at);
    if (!Number.isFinite(ms) || dayStamp(ms, timeZone) !== today) continue;
    const durationMs = Number.isFinite(Number(entry.durationMs)) ? Math.max(0, Number(entry.durationMs)) : 0;
    const text = entryText(def, entry);
    points.push({ at: entry.at, ms, label: timeLabel(ms, timeZone), text });
    if (durationMs > 0) {
      totalMs += durationMs;
      spans.push({
        startMs: Math.max(startMs, ms - durationMs),
        endMs: Math.min(ms, endMs),
        ongoing: false,
        text: `${spanText(durationMs)} · ${timeLabel(ms - durationMs, timeZone)}~${timeLabel(ms, timeZone)}`,
      });
    }
    if (entry.amountMl != null && Number.isFinite(Number(entry.amountMl))) totalMl += Number(entry.amountMl);
    if (entry.mode === 'breast') breastCount += 1;
    if (entry.diaper === 'pee' || entry.diaper === 'both') pee += 1;
    if (entry.diaper === 'poop' || entry.diaper === 'both') poop += 1;
  }

  // 돌아가는 타이머(수면 등)는 시작부터 지금까지를 진행 중 막대로.
  if (timer?.running && typeof timer.startedAt === 'string') {
    const startedMs = Date.parse(timer.startedAt);
    if (Number.isFinite(startedMs) && dayStamp(startedMs, timeZone) === today) {
      spans.push({
        startMs: Math.max(startMs, startedMs),
        endMs: Math.min(at, endMs),
        ongoing: true,
        text: `${spanText(at - startedMs)}째 진행 중`,
      });
    }
  }

  const count = points.length;
  const parts = [];
  if (count) parts.push(`${count}번`);
  if (totalMl) parts.push(`${totalMl}ml`);
  if (totalMs) parts.push(spanText(totalMs));
  if (def.id === 'feeding' && breastCount) parts.push(`모유 ${breastCount}`);
  if (def.id === 'diaper' && count) parts.push(`소변 ${pee} · 대변 ${poop}`);
  if (!parts.length && spans.length) parts.push('진행 중');

  return {
    id: def.id,
    label: def.label,
    short: def.short,
    icon: def.icon,
    count,
    totalMs,
    totalMl,
    breastCount,
    pee,
    poop,
    detail: parts.join(' · '),
    points,
    spans,
    lastMs: points.length ? points[points.length - 1].ms : null,
  };
}

/** 오늘 실행된 예약(루틴).각 예약의 마지막 실행 시각만 남으므로 점 하나씩만 찍는다. */
function rowOfRoutines(state, today, { timeZone }) {
  const routines = Array.isArray(state?.routines) ? state.routines : [];
  const points = [];
  for (const routine of routines) {
    if (!routine || typeof routine.lastRunAt !== 'string') continue;
    const ms = Date.parse(routine.lastRunAt);
    if (!Number.isFinite(ms) || dayStamp(ms, timeZone) !== today) continue;
    const ok = routine.lastResult ? Boolean(routine.lastResult.ok) : true;
    const name = typeof routine.name === 'string' && routine.name.trim() ? routine.name.trim() : '예약';
    points.push({
      at: routine.lastRunAt,
      ms,
      label: timeLabel(ms, timeZone),
      text: `${name}${ok ? '' : ' (실패)'}`,
    });
  }
  points.sort((a, b) => a.ms - b.ms);
  if (!points.length) return null;
  return {
    id: 'routine',
    label: '예약 실행',
    short: '예약',
    icon: '⏰',
    count: points.length,
    totalMs: 0,
    totalMl: 0,
    detail: `${points.length}번`,
    points,
    spans: [],
    lastMs: points[points.length - 1].ms,
  };
}

function summaryLine(rows) {
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  const parts = [];
  const feeding = byId.feeding;
  if (feeding?.count) parts.push(`수유 ${feeding.count}번${feeding.totalMl ? ` ${feeding.totalMl}ml` : ''}`);
  const sleep = byId.sleep;
  if (sleep?.count) parts.push(`수면 ${spanText(sleep.totalMs) || `${sleep.count}번`}`);
  const diaper = byId.diaper;
  if (diaper?.count) parts.push(`기저귀 ${diaper.count}번`);
  const solid = byId.solid;
  if (solid?.count) parts.push(`${solid.label} ${solid.count}번`);
  const bath = byId.bath;
  if (bath?.count) parts.push(`목욕 ${bath.count}번`);
  const routine = byId.routine;
  if (routine?.count) parts.push(`예약 실행 ${routine.count}번`);
  return parts.join(' · ');
}

/**
 * 오늘의 실행 기록.
 * @returns {{
 *   date:string, dayStartMs:number|null, dayEndMs:number|null, nowMs:number,
 *   rows:Array<Object>, summary:string, empty:boolean, recordedAt:string
 * }}
 */
export function buildTodayTimeline(state, { now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const today = dayStamp(at, timeZone);
  const startMs = dayStartOf(today, timeZone);
  const endMs = startMs === null ? null : startMs + DAY;
  const ctx = { startMs: startMs ?? at - (at % DAY) - 9 * HOUR, endMs: endMs ?? at + DAY, at, timeZone };

  const rows = TIMER_DEFS.map((def) => rowOfTimer(state, def, today, ctx))
    .filter((row) => row.count > 0 || row.spans.length > 0);
  const routineRow = rowOfRoutines(state, today, ctx);
  if (routineRow) rows.push(routineRow);

  return {
    date: today,
    dayStartMs: startMs,
    dayEndMs: endMs,
    nowMs: at,
    rows,
    summary: summaryLine(rows),
    empty: rows.length === 0,
    recordedAt: new Date(at).toISOString(),
  };
}
