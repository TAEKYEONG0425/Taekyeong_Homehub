// StayOps — 구글 캘린더의 '일반 일정'(예약이 아닌 일정) 표시.
//
// 해밀스테이 캘린더에는 예약 일정만 있는 게 아니다. 점검·청소·비품·메모성 일정처럼
// 사장님이 그냥 적어 두는 일정도 있다. 지금까지 lib/calsync.js `reconcile` 은
// 그런 일정을 `excluded`(예약 제목 형식이 아님)로 세기만 하고 버렸다.
// 이 모듈은 그 일정들을 화면(예약관리 메모 위 '캘린더 일정' 카드)에 보여 주려고
// 골라 담고, 선택한 날짜에 걸리는 것만 골라 준다.
//
// 지키는 선:
//  - **예약 일정은 절대 일반 일정으로 잡지 않는다.** 제목이 예약 형식
//    (lib/calendar.js `parseCalendarTitle`)이면 예약이다(예약 쪽 로직이 맡는다).
//  - **연장 표시 일정도 아니다.** "301호 연장 1시간 30분 결제필요" 같은 노란 일정은
//    예약도 일반 일정도 아니다(lib/calendar.js `isExtensionTitle`).
//  - **StayOps가 만든 일정**은 설명의 표식(`[STAYOPS_BOOKING:`·`[STAYOPS_EXT:`)으로
//    걸러 낸다. 예약을 만들 때 쓴 일정이 '일반 일정'으로 겹쳐 보이지 않게.
//  - 구글 종일 일정의 end.date 는 **끝나는 날(제외)** 이다. 12/11~12/13 종일 일정은
//    11·12일에 걸리고 13일에는 안 걸린다. 이 모듈은 그 규칙 그대로 비교한다
//    (startDate <= 선택일 < endDate).
//
// 시간대: 구글은 dateTime 을 '+09:00' 또는 'Z' 로 준다. 화면은 KST 기준이어야 하므로
// 다른 오프셋은 Asia/Seoul 로 바꿔 읽는다(서버 TZ 와 무관하게 같은 결과).
const D = require('./dates');
const { parseCalendarTitle, isExtensionTitle, isDayuseQueueTitle } = require('./calendar');

const KST = 'Asia/Seoul';
const STAYOPS_MARKER_RE = /\[STAYOPS_(?:BOOKING|EXT):/i;
// 지난 일정은 state 파일이 무한정 커지지 않게 정리한다(기본 120일 전까지 보관).
const PRUNE_PAST_DAYS = Number(process.env.STAYOPS_GEN_EVENTS_KEEP_DAYS) > 0
  ? Number(process.env.STAYOPS_GEN_EVENTS_KEEP_DAYS)
  : 120;
const MAX_EVENTS = 2000;

function isoDate(v) {
  const s = String(v == null ? '' : v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

// KST 기준 날짜·시각으로 바꾼다. 반환: { date:'YYYY-MM-DD', time:'HH:MM'|null }
//  - {date:'2026-12-12'} → 종일
//  - '2026-12-12'        → 종일
//  - {dateTime:'2026-12-12T14:00:00+09:00'} / '...T14:00:00' → date + '14:00'
//  - '...T05:00:00Z'     → KST 로 바꿔 '14:00' (Z 는 UTC)
function moment(v) {
  if (v == null) return null;
  if (typeof v === 'object') {
    if (v.date != null) { const d = isoDate(v.date); return d ? { date: d, time: null } : null; }
    if (v.dateTime != null) return moment(v.dateTime);
    return null;
  }
  const s = String(v).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { date: s, time: null };
  const local = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/.exec(s);
  if (!local) { const d = isoDate(s); return d ? { date: d, time: null } : null; }
  const fallback = { date: local[1], time: `${local[2]}:${local[3]}` };
  const offset = /(Z|[+-]\d{2}:?\d{2})$/.exec(s);
  // 오프셋이 없거나 이미 KST(+09:00)면 글자 그대로 쓴다.
  if (!offset || /^[+-]09:?00$/.test(offset[1])) return fallback;
  const d = new Date(s);
  if (isNaN(d.getTime())) return fallback;
  try {
    const parts = {};
    for (const p of new Intl.DateTimeFormat('en-CA', {
      timeZone: KST, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(d)) parts[p.type] = p.value;
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    const hour = String(parts.hour === '24' ? '00' : parts.hour).padStart(2, '0');
    return { date, time: `${hour}:${parts.minute}` };
  } catch (_) { return fallback; }
}

function titleOf(ev) {
  return String((ev && (ev.summary != null ? ev.summary : ev.title)) || '').trim();
}
function idOf(ev) {
  const raw = ev && (ev.id || ev.eventId || ev.icalUID || ev.iCalUID);
  return String(raw == null ? '' : raw).trim().replace(/@google\.com$/i, '').replace(/@import\.calendar\.google\.com$/i, '');
}
function startOf(ev) { return (ev && (ev.start != null ? ev.start : ev.startDate)) ?? null; }
function endOf(ev) { return (ev && (ev.end != null ? ev.end : ev.endDate)) ?? null; }

// 제목이 예약 일정인가 — 연장 표시 일정과 StayOps 예약·연장 표식 일정을 포함한다.
// (일반 일정 카드에서는 이 셋을 모두 뺀다.)
function isBookingEvent(ev) {
  const title = titleOf(ev);
  if (isExtensionTitle(title)) return true;
  // 대실 줄 방 표시 일정도 예약 취급이다(일반 일정 카드에 올리지 않는다 — StayOps가 직접 그린다).
  if (isDayuseQueueTitle(title)) return true;
  if (parseCalendarTitle(title)) return true;
  return STAYOPS_MARKER_RE.test(String((ev && ev.description) || ''));
}

// 이벤트 한 건 → 일반 일정 { id, title, date, endDate, startTime, endTime, allDay, location, description }
// 예약·연장 일정이거나 날짜가 없으면 { skip, reason } 을 돌려준다.
function normalizeEvent(ev) {
  if (!ev || typeof ev !== 'object') return { skip: true, reason: '이벤트 형식이 아님' };
  if (String(ev.status || '').toLowerCase() === 'cancelled') return { skip: true, reason: '취소된 일정' };
  const title = titleOf(ev);
  if (!title) return { skip: true, reason: '제목 없음' };
  if (isExtensionTitle(title)) return { skip: true, reason: '연장 표시 일정(일반 일정 아님)' };
  // 대실 줄 방 표시 일정("302호 대실 줄 방") — StayOps가 호실 카드에 직접 그리므로 일반 일정에서 뺀다.
  if (isDayuseQueueTitle(title)) return { skip: true, reason: '대실 줄 방 표시 일정(일반 일정 아님)' };
  if (parseCalendarTitle(title)) return { skip: true, reason: '예약 일정' };
  const description = String(ev.description == null ? '' : ev.description);
  if (STAYOPS_MARKER_RE.test(description)) return { skip: true, reason: 'StayOps가 만든 일정' };
  const s = moment(startOf(ev));
  if (!s || !s.date) return { skip: true, reason: '날짜 없음' };
  const e = moment(endOf(ev));
  const allDay = s.time == null;
  // 종일 일정: end.date 는 '끝나는 날(제외)'. 없거나 같으면 하루짜리로 본다.
  // 시간 일정: 끝 시각이 다른 날이면 endDate 를 그 날로 두되, 화면·매칭에는 시작한 날만 쓴다.
  let endDate = e && e.date ? e.date : D.addDays(s.date, 1);
  if (endDate <= s.date) endDate = D.addDays(s.date, 1);
  return {
    skip: false,
    event: {
      id: idOf(ev),
      title,
      date: s.date,
      endDate,
      startTime: s.time || null,
      endTime: e && e.time ? e.time : null,
      allDay,
      location: String(ev.location == null ? '' : ev.location).trim(),
      description: description.trim(),
    },
  };
}

// 이벤트 목록 → 일반 일정 목록(중복 id 는 한 번만). 건너뛴 이유별 개수도 함께.
function collect(events) {
  const list = Array.isArray(events) ? events : [];
  const out = [];
  const skipped = {};
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const n = normalizeEvent(list[i]);
    if (n.skip) { skipped[n.reason] = (skipped[n.reason] || 0) + 1; continue; }
    const ev = n.event;
    // id 가 없는 일정(Apps Script 가 id 를 안 보낸 경우)도 화면에는 보여야 한다.
    // 같은 일정이 두 번 들어오는 것만 막으려고 제목·날짜로 만든 열쇠를 쓴다.
    const key = ev.id || `~${ev.title}|${ev.date}|${ev.startTime || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ev);
  }
  return { events: out.sort(compare), skipped, skippedCount: Object.values(skipped).reduce((a, b) => a + b, 0) };
}

// 화면·응답 정렬: 종일 일정 먼저, 그 다음 시작 시각 순, 같으면 제목 순.
function compare(a, b) {
  if (!!a.allDay !== !!b.allDay) return a.allDay ? -1 : 1;
  const ad = String(a.date || ''), bd = String(b.date || '');
  if (ad !== bd) return ad < bd ? -1 : 1;
  const at = a.allDay ? '' : String(a.startTime || '');
  const bt = b.allDay ? '' : String(b.startTime || '');
  if (at !== bt) return at < bt ? -1 : 1;
  return String(a.title || '').localeCompare(String(b.title || ''), 'ko');
}

function covers(e, date) {
  if (!e || !e.date) return false;
  if (e.allDay) return e.date <= date && date < (e.endDate || D.addDays(e.date, 1));
  return e.date === date; // 시간 일정은 시작한 날에만 세운다
}

// 선택한 날짜(YYYY-MM-DD)에 걸리는 일반 일정만 골라 정렬해 돌려준다.
function eventsOn(list, date) {
  const d = isoDate(date);
  if (!d) return [];
  const arr = Array.isArray(list) ? list : (list && Array.isArray(list.events) ? list.events : []);
  return arr.filter(e => covers(e, d)).sort(compare);
}

// 오늘(KST) 날짜 — 서버 TZ 가 달라도 하루가 밀리지 않게 KST 성분으로 만든다.
function todayKst(now) {
  const d = now == null ? new Date() : (now instanceof Date ? now : new Date(now));
  try {
    const p = {};
    for (const x of new Intl.DateTimeFormat('en-CA', {
      timeZone: KST, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(d)) p[x.type] = x.value;
    return `${p.year}-${p.month}-${p.day}`;
  } catch (_) { return D.todayStr(d); }
}

// 동기화 결과를 state.generalEvents 에 반영할 새 저장값을 만든다.
//  - 이번 목록(window) 안의 날짜는 **이번 목록이 진실**이다. 이전에 담아 둔 그 구간 일정은
//    목록에 없으면 지운다(캘린더에서 지운 일정이 화면에 남지 않게).
//  - window 밖은 그대로 둔다(이번에 안 왔다고 지운 게 아니다 — 예약 취소 판정과 같은 규칙).
//  - 오래된 일정은 정리하고, 최근 날짜부터 MAX_EVENTS 까지만 남긴다.
function mergeStore(prev, { events = [], window: win = null, now = new Date() } = {}) {
  const at = new Date(now instanceof Date ? now : Date.parse(now) || Date.now()).toISOString();
  const w = win && isoDate(win.from) && isoDate(win.to) ? { from: isoDate(win.from), to: isoDate(win.to) } : null;
  const collected = collect(events);
  const prevList = Array.isArray(prev) ? prev : (prev && Array.isArray(prev.events) ? prev.events : []);
  const kept = prevList.filter(e => {
    if (!e || !e.date) return false;
    if (!w) return true;
    return !(e.date >= w.from && e.date < w.to);
  });
  const byKey = new Map();
  for (const e of kept) byKey.set(e.id || `~${e.title}|${e.date}|${e.startTime || ''}`, e);
  for (const e of collected.events) byKey.set(e.id || `~${e.title}|${e.date}|${e.startTime || ''}`, e);
  const cutoff = D.addDays(todayKst(now), -PRUNE_PAST_DAYS);
  let out = [...byKey.values()].filter(e => (e.endDate || D.addDays(e.date, 1)) >= cutoff);
  out.sort(compare);
  if (out.length > MAX_EVENTS) out = out.slice(0, MAX_EVENTS);
  return {
    at,
    window: w,
    events: out,
    lastSync: {
      at, fetched: collected.events.length + collected.skippedCount,
      saved: collected.events.length, skipped: collected.skipped,
    },
  };
}

module.exports = {
  moment, normalizeEvent, collect, eventsOn, mergeStore, compare, covers,
  isBookingEvent, isoDate, todayKst, PRUNE_PAST_DAYS, MAX_EVENTS,
};
