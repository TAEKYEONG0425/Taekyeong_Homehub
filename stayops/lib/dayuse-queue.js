// StayOps — '대실 줄 방' (태경님 2026-12-16).
//
// 태경님 지시(3-1 · 3-2 · 3-3):
//   "대실 줄 방을 하나 정해 두면, 새로 들어오거나 아직 방이 없는 대실 손님을
//    그 방으로 먼저 넣어 줘. 이미 다른 방에 있더라도 아직 입실 시간이 안 됐으면
//    줄 방으로 옮기고, 이미 들어간 손님은 건드리지 마.
//    방 안에는 대실과 같은 색으로 '대실 줄 방'이라고 크게 써 붙이고,
//    대실이 실제로 들어가면 그 표시는 없어져. 숙박이 배정된 채로 하루가 지나도 없어지고,
//    비어 있으면 하루가 지나도 그대로 남아 있어."
//
// 이 파일은 판단(계산)만 한다 — state 저장·구글 캘린더 호출·화면은 server.js/app.js 몫이다.
// (브라우저·서버·테스트가 같은 규칙을 쓰도록 순수 함수로 둔다.)
//
// ── 생명주기 (3-2) ──────────────────────────────────────────────────────────
//  ① 그 방에 **대실이 배정되어 있으면** 표시는 사라진다(실제 대실 예약으로 대체).
//     · 이미 입실했든, 아직 입실 시간 전이든 '그 방의 대실 자리가 찼다'로 본다.
//       (그래야 대실 줄 방 하나에 대실 두 팀이 겹쳐 들어가지 않는다 — 3-1)
//  ② 그 방에 **숙박이 배정된 채로 영업일(11시)이 지나면** 사라진다.
//     · 지정한 날(fromDate)에는 숙박과 함께 2단으로 보이고(태경님 추가 조건),
//       다음 영업일이 되면 정리된다.
//  ③ 대실이 안 들어오고 방이 비어 있으면 **하루가 지나도 유지**된다.
//
// ── 우선 배정 순서 (3-1) ────────────────────────────────────────────────────
//  1) 입실 예정 시각이 빠른 손님 먼저
//  2) 같은 시각이면 앞쪽 호실에 이미 배정된 손님 먼저 (301 < 302 < … < 509)
//     · 방이 없는(미배정) 손님은 맨 뒤 — 이미 방을 받은 손님을 먼저 옮긴다.
//  대상: 새로 들어온 대실 · 미배정 대실 · 다른 방에 있지만 아직 입실 시간이 안 된 대실.
//  이미 입실했거나 입실 시간이 지난 대실은 절대 건드리지 않는다.
const D = require('./dates');

const QUEUE_SUFFIX = '대실 줄 방';       // 화면·캘린더에 쓰는 글자 그대로
const KEY_PREFIX = 'DAYUSEQUEUE-';       // 캘린더 표식([STAYOPS_EXT:DAYUSEQUEUE-R302]) 열쇠

function ymd(v) {
  const s = String(v == null ? '' : v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}
// 'R302' → '302' (호실 번호). rooms 목록이 있으면 그쪽 값을 먼저 쓴다.
function roomNumberOf(roomId, rooms) {
  const id = String(roomId == null ? '' : roomId);
  if (!id) return '';
  const hit = (Array.isArray(rooms) ? rooms : []).find(r => r && r.id === id);
  if (hit && hit.number) return String(hit.number);
  const m = id.match(/(\d{3})$/);
  return m ? m[1] : id.replace(/^R/, '');
}
// '302호 대실 줄 방' — 캘린더 일정 제목·화면 문구
function queueTitle(roomId, rooms) {
  const n = roomNumberOf(roomId, rooms);
  return n ? `${n}호 ${QUEUE_SUFFIX}` : QUEUE_SUFFIX;
}
// 캘린더 표식 열쇠 — 방마다 하나. 날짜는 일정 날짜로 구분한다(하루에 하나씩 쌓인다).
function queueKey(roomId) {
  return KEY_PREFIX + String(roomId == null ? '' : roomId).replace(/[^A-Za-z0-9_-]/g, '').toUpperCase();
}
// 대실 입실 예정 시각(자정부터의 분). 시간이 없으면 null.
function startMinutes(b) {
  const tr = b && b.timeRange;
  if (!tr || tr.startHour == null) return null;
  const h = Number(tr.startHour);
  if (!Number.isFinite(h)) return null;
  return h * 60 + Number(tr.startMin || 0);
}
function isDayuse(b) { return !!b && b.kind === 'dayuse'; }
function holds(b) {
  return !!b && b.status === 'confirmed' && !b.checkedOut && !b.deleted;
}

// 그 방·그 날짜에 있는 '진짜' 대실 예약 (대실 줄 방 표시를 대체한 예약)
function dayuseInRoom(bookings, roomId, date) {
  const day = ymd(date);
  if (!roomId || !day) return null;
  return (Array.isArray(bookings) ? bookings : []).find(b =>
    isDayuse(b) && holds(b) && b.roomId === roomId && ymd(b.checkIn) === day) || null;
}
// 그 방·그 날짜에 숙박이 있나 (숙박이 들어간 방은 하루가 지나면 줄 방이 사라진다)
function stayInRoom(bookings, roomId, date) {
  const day = ymd(date);
  if (!roomId || !day) return null;
  return (Array.isArray(bookings) ? bookings : []).find(b =>
    !isDayuse(b) && holds(b) && b.roomId === roomId
    && ymd(b.checkIn) && ymd(b.checkOut) && b.checkIn <= day && day < b.checkOut) || null;
}

// 지금 살아 있어야 하는 줄 방 목록과, 없애야 하는 목록.
//   removed 항목: { roomId, reason:'replaced-by-dayuse' | 'stay-passed-day', ... }
function evaluate(entries, { bookings = [], today } = {}) {
  const day = ymd(today);
  const kept = [];
  const removed = [];
  for (const e of (Array.isArray(entries) ? entries : [])) {
    if (!e || !e.roomId) { removed.push({ roomId: null, reason: 'invalid' }); continue; }
    const taken = dayuseInRoom(bookings, e.roomId, day);
    if (taken) {
      removed.push({
        roomId: e.roomId, reason: 'replaced-by-dayuse',
        bookingId: taken.id, guestName: taken.guestName || null,
        fromDate: e.fromDate || null, sinceDate: e.fromDate || null,
      });
      continue;
    }
    // 숙박이 배정된 채로 영업일이 지났으면 정리 (지정한 날에는 숙박과 함께 2단으로 보인다)
    const from = ymd(e.fromDate);
    if (from && day && from < day && stayInRoom(bookings, e.roomId, day)) {
      removed.push({ roomId: e.roomId, reason: 'stay-passed-day', fromDate: from });
      continue;
    }
    kept.push(e);
  }
  return { kept, removed };
}

// 줄 방으로 옮길 수 있는 대실 손님 (아직 입실 시간이 되지 않은 사람)
//   · 오늘(checkIn === today) 대실 · 확정 · 퇴실/삭제 아님
//   · 미배정 → 언제든 대상
//   · 이미 방이 있으면: 방금 새로 들어온 예약(forceIds)이거나,
//     입실 예정 시각이 아직 지나지 않은 사람만
//   · 입실 예정 시각이 아예 없는 예약은 입실 여부를 알 수 없으니 건드리지 않는다.
function candidates(bookings, { today, nowMinutes = null, forceIds = [] } = {}) {
  const day = ymd(today);
  const force = new Set((Array.isArray(forceIds) ? forceIds : []).map(String));
  return (Array.isArray(bookings) ? bookings : []).filter(b => {
    if (!isDayuse(b) || !holds(b)) return false;
    if (!day || ymd(b.checkIn) !== day) return false;
    if (!b.roomId) return true;
    // 이미 줄 방이 옮겨 놓은 손님은 그 방에 그대로 둔다 — 줄 방을 하나 더 지정할 때마다
    // 이 손님이 방마다 옮겨 다니면 안 된다(태경님 2026-12-16 확인: 303 → 301 → 305 로 따라갔다).
    if (b.queuedRoomId && b.queuedRoomId === b.roomId) return false;
    if (force.has(String(b.id))) return true;
    const sm = startMinutes(b);
    if (sm == null) return false;
    if (nowMinutes == null) return true;
    return sm > Number(nowMinutes);
  });
}

// 1) 입실 예정 시각 빠른 순 2) 같은 시각이면 앞쪽 호실 순 3) 미배정은 맨 뒤
function sortCandidates(list) {
  const roomKey = (b) => {
    const n = roomNumberOf(b.roomId);
    return n ? n : '9999';
  };
  return (Array.isArray(list) ? list : []).slice().sort((a, b) => {
    const sa = startMinutes(a), sb = startMinutes(b);
    const ka = sa == null ? Number.MAX_SAFE_INTEGER : sa;
    const kb = sb == null ? Number.MAX_SAFE_INTEGER : sb;
    if (ka !== kb) return ka - kb;
    const ra = roomKey(a), rb = roomKey(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    return String(a.id) < String(b.id) ? -1 : (String(a.id) > String(b.id) ? 1 : 0);
  });
}

// 배정 계획 — 줄 방(호실 순)과 손님(입실 시각 순)을 1:1로 맞춘다.
// 반환: { kept, removed, moves:[{bookingId, guestName, fromRoomId, toRoomId, startMinutes}], open }
//   open = 아직 손님을 못 받은 줄 방 roomId 목록(그대로 남는다)
function plan({ entries = [], bookings = [], rooms = [], today, nowMinutes = null, forceIds = [] } = {}) {
  const day = ymd(today);
  const ev = evaluate(entries, { bookings, today: day });
  const open = ev.kept
    .slice()
    .sort((a, b) => {
      const na = roomNumberOf(a.roomId, rooms), nb = roomNumberOf(b.roomId, rooms);
      return na < nb ? -1 : (na > nb ? 1 : 0);
    });
  const list = sortCandidates(candidates(bookings, { today: day, nowMinutes, forceIds }));
  const moves = [];
  const targets = [];
  for (const entry of open) {
    // 그 방에 이미 오늘 대실이 있으면(evaluate가 걸러 냈어야 하지만) 대상에서 뺀다
    if (dayuseInRoom(bookings, entry.roomId, day)) continue;
    targets.push(entry.roomId);
  }
  for (const b of list) {
    if (!targets.length) break;
    const toRoomId = targets[0];
    if (b.roomId === toRoomId) { targets.shift(); continue; } // 이미 그 방에 있다 = 자리 참
    moves.push({
      bookingId: b.id, guestName: b.guestName || null,
      fromRoomId: b.roomId || null, toRoomId,
      startMinutes: startMinutes(b),
    });
    targets.shift();
  }
  return { kept: ev.kept, removed: ev.removed, moves, open: targets };
}

// 화면·API 에 주는 모양 — 방 번호·제목·지정일·오늘자 캘린더 일정 유무
function view(entries, { rooms = [], today } = {}) {
  const day = ymd(today);
  return (Array.isArray(entries) ? entries : []).map(e => {
    const room = (Array.isArray(rooms) ? rooms : []).find(r => r && r.id === e.roomId) || null;
    const cal = (e.calendar && day && e.calendar[day]) || null;
    return {
      roomId: e.roomId,
      roomNumber: room ? room.number : roomNumberOf(e.roomId, rooms),
      title: queueTitle(e.roomId, rooms),
      fromDate: e.fromDate || null,
      createdAt: e.createdAt || null,
      calendarDate: day || null,
      calendarEventId: (cal && cal.eventId) || null,
      calendarState: cal ? (cal.deletedAt ? 'deleted' : (cal.eventId ? 'written' : (cal.status || 'pending'))) : 'none',
    };
  });
}

// 새 줄 방 항목
function newEntry(roomId, { today, now = new Date() } = {}) {
  return { roomId, fromDate: ymd(today) || null, createdAt: new Date(now).toISOString(), calendar: {} };
}

// 오래된 날짜의 캘린더 기록은 정리한다(무한정 쌓이지 않게) — 최근 40일만 남긴다.
function pruneCalendar(entry, { today, keep = 40 } = {}) {
  if (!entry || !entry.calendar || typeof entry.calendar !== 'object') return entry;
  const day = ymd(today) || D.todayStr();
  const cutoff = D.addDays(day, -Number(keep || 40));
  for (const d of Object.keys(entry.calendar)) {
    if (d < cutoff) delete entry.calendar[d];
  }
  return entry;
}

module.exports = {
  QUEUE_SUFFIX, KEY_PREFIX,
  queueTitle, queueKey, roomNumberOf, startMinutes,
  isDayuse, dayuseInRoom, stayInRoom,
  evaluate, candidates, sortCandidates, plan, view, newEntry, pruneCalendar,
};
