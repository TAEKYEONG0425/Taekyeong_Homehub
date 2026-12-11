/**
 * D-day — 대기 화면 왼쪽의 디데이 위젯.
 *
 * 목록은 state.dday에 두고, 'D-12' 같은 라벨과 남은 날짜는 조회할 때 홈허브 시간대
 * (기본 Asia/Seoul) 기준으로 계산한다. 그래서 서버·태블릿 시계가 달라도 하루가 밀리지 않는다.
 */
import { newId, iso, isSafeId } from './util.mjs';

export const DDAY_LIMIT = 24;
const TITLE_MAX = 60;
const NOTE_MAX = 120;
const ICON_MAX = 8;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 처음 켤 때 담아 두는 D-day — 금콩이 만나는 날.
 * 사용자가 이미 D-day를 저장해 두었다면 절대 덮어쓰지 않고, 비어 있을 때만 채운다(store.mjs).
 */
export const DEFAULT_DDAY = {
  id: 'dday_geumkong',
  title: '금콩이 만나는 날',
  date: '2027-05-31',
  note: '2027년 5월 31일',
  icon: '👶',
};

/** 기본 D-day 한 건(저장 모양). */
export function createDefaultDday(now = Date.now()) {
  return [{ ...DEFAULT_DDAY, createdAt: iso(now), updatedAt: iso(now) }];
}

/** 목록이 비어 있을 때만 기본 D-day를 채운다. 이미 담긴 D-day는 건드리지 않는다. */
export function ensureDefaultDday(state, { now = Date.now() } = {}) {
  if (!Array.isArray(state.dday)) state.dday = [];
  if (state.dday.length) return false;
  state.dday = createDefaultDday(now);
  return true;
}

/** 'YYYY-MM-DD'로 읽히고 실제 달력에 있는 날짜일 때만 그 문자열을 돌려준다. */
export function parseDateOnly(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const match = DATE_RE.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2200) return null;
  const stamp = new Date(Date.UTC(year, month - 1, day));
  if (stamp.getUTCFullYear() !== year || stamp.getUTCMonth() !== month - 1 || stamp.getUTCDate() !== day) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

const zoneFormatters = new Map();

function formatterFor(timeZone) {
  const key = String(timeZone || 'Asia/Seoul');
  if (!zoneFormatters.has(key)) {
    zoneFormatters.set(key, new Intl.DateTimeFormat('en-US', {
      timeZone: key,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }));
  }
  return zoneFormatters.get(key);
}

/** 그 시각이 홈허브 시간대에서 며칠인지 'YYYY-MM-DD'로. */
export function dayStamp(at = Date.now(), timeZone = 'Asia/Seoul') {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return dayStamp(Date.now(), timeZone);
  try {
    const parts = formatterFor(timeZone).formatToParts(date);
    const get = (type) => parts.find((part) => part.type === type)?.value || '';
    const stamp = `${get('year')}-${get('month')}-${get('day')}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(stamp)) return stamp;
  } catch {
    /* 시간대를 읽지 못하면 UTC로 대신한다. */
  }
  return date.toISOString().slice(0, 10);
}

/** 오늘(홈허브 시간대)부터 목표 날짜까지의 일수. 지난 날짜는 음수. */
export function diffDaysFromToday(dateOnly, at = Date.now(), timeZone = 'Asia/Seoul') {
  const target = parseDateOnly(dateOnly);
  if (!target) return null;
  const today = dayStamp(at, timeZone);
  const targetMs = Date.parse(`${target}T00:00:00Z`);
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(targetMs) || !Number.isFinite(todayMs)) return null;
  return Math.round((targetMs - todayMs) / 86_400_000);
}

/** D-51 / D-DAY / D+3 */
export function ddayLabel(diff) {
  if (!Number.isFinite(diff)) return '';
  if (diff === 0) return 'D-DAY';
  return diff > 0 ? `D-${diff}` : `D+${-diff}`;
}

/** '51일 남음' / '오늘' / '3일 지남' */
export function ddayText(diff) {
  if (!Number.isFinite(diff)) return '';
  if (diff === 0) return '오늘';
  return diff > 0 ? `${diff}일 남음` : `${-diff}일 지남`;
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

/** 저장 파일에서 읽은 항목 하나를 현재 규칙에 맞춘다(깨진 항목은 버린다). */
export function sanitizeDdayItem(item) {
  if (!item || typeof item !== 'object') return null;
  const title = textOf(item.title, TITLE_MAX);
  const date = parseDateOnly(item.date);
  if (!title || !date) return null;
  return {
    id: isSafeId(item.id) ? item.id : newId('dday'),
    title,
    date,
    note: noteOf(item.note),
    icon: iconOf(item.icon),
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : iso(),
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : iso(),
  };
}

export function normalizeDday(saved) {
  if (!Array.isArray(saved)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of saved) {
    const item = sanitizeDdayItem(raw);
    if (!item) continue;
    if (seen.has(item.id)) item.id = newId('dday');
    seen.add(item.id);
    out.push(item);
    if (out.length >= DDAY_LIMIT) break;
  }
  return out;
}

function bad(code, message) {
  return { ok: false, status: 400, code, message };
}

export function addDday(state, body = {}, { now = Date.now() } = {}) {
  if (!Array.isArray(state.dday)) state.dday = [];
  if (state.dday.length >= DDAY_LIMIT) {
    return bad('too_many', `D-day는 ${DDAY_LIMIT}개까지 저장할 수 있어요. 하나 지우고 다시 넣어 주세요.`);
  }
  const title = textOf(body.title, TITLE_MAX);
  if (!title) return bad('invalid_title', 'D-day 이름을 넣어 주세요.');
  const date = parseDateOnly(body.date);
  if (!date) return bad('invalid_date', '날짜는 YYYY-MM-DD 형식으로 넣어 주세요.');
  const item = {
    id: newId('dday'),
    title,
    date,
    note: noteOf(body.note),
    icon: iconOf(body.icon),
    createdAt: iso(now),
    updatedAt: iso(now),
  };
  state.dday.push(item);
  return { ok: true, item };
}

export function updateDday(state, id, body = {}, { now = Date.now() } = {}) {
  const list = Array.isArray(state.dday) ? state.dday : [];
  const item = list.find((entry) => entry.id === id);
  if (!item) return { ok: false, status: 404, code: 'not_found', message: '그 D-day를 찾지 못했어요.' };
  if (body.title !== undefined) {
    const title = textOf(body.title, TITLE_MAX);
    if (!title) return bad('invalid_title', 'D-day 이름을 넣어 주세요.');
    item.title = title;
  }
  if (body.date !== undefined) {
    const date = parseDateOnly(body.date);
    if (!date) return bad('invalid_date', '날짜는 YYYY-MM-DD 형식으로 넣어 주세요.');
    item.date = date;
  }
  if (body.note !== undefined) item.note = noteOf(body.note);
  if (body.icon !== undefined) item.icon = iconOf(body.icon);
  item.updatedAt = iso(now);
  return { ok: true, item };
}

export function removeDday(state, id) {
  const list = Array.isArray(state.dday) ? state.dday : [];
  const next = list.filter((entry) => entry.id !== id);
  if (next.length === list.length) return { ok: false, status: 404, code: 'not_found', message: '그 D-day를 찾지 못했어요.' };
  state.dday = next;
  return { ok: true, id };
}

/** 화면용 목록. 다가오는 날이 먼저, 지난 날은 최근 것부터. */
export function snapshotDday(state, { now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  const list = (Array.isArray(state.dday) ? state.dday : []).map((item) => {
    const diffDays = diffDaysFromToday(item.date, now, timeZone);
    return {
      ...item,
      diffDays,
      label: ddayLabel(diffDays),
      daysText: ddayText(diffDays),
      isDday: diffDays === 0,
    };
  });
  list.sort((a, b) => {
    const aPast = !(a.diffDays >= 0);
    const bPast = !(b.diffDays >= 0);
    if (aPast !== bPast) return aPast ? 1 : -1;
    if (a.diffDays !== b.diffDays) return aPast ? b.diffDays - a.diffDays : a.diffDays - b.diffDays;
    return a.title.localeCompare(b.title, 'ko');
  });
  return list;
}
