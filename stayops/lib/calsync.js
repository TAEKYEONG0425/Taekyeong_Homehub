// StayOps — 구글 캘린더 예약 동기화(증분 반영).
//
// POST /api/import/calendar 는 "처음 한 번 가져오기"만 한다(이벤트 ID 중복 무시).
// 이 모듈은 주기 동기화용으로, 같은 이벤트를 다시 받아도
//   새 예약 → 추가 / 바뀐 예약(날짜·이름·채널·타입·방) → 갱신
//   캘린더에서 사라진 예약 → 취소 로 맞춘다.
//
// 안전 규칙:
//  - 손대는 대상은 source='calendar' 이고 calendarEventId 가 있는 예약뿐이다.
//    수기 예약(source='manual')·샘플(mock)은 건드리지 않는다.
//  - 취소는 "가져온 구간(window)" 안에 날짜가 걸친 예약에만 적용한다.
//    구간 밖(예: 3개월 뒤) 예약은 목록에 안 나왔을 뿐일 수 있어 그대로 둔다.
//  - 이벤트를 하나도 못 읽었으면(빈 배열) 아무것도 취소하지 않는다.
//  - dryRun: true 면 무엇이 바뀔지 계산만 하고 저장하지 않는다.
//  - protectRoomIds: 이 예약들은 호실(roomId)만 덮어쓰지 않는다. 1분 지연 큐에
//    아직 반영 대기 중인 호실 변경(delayed/pending/sending)을 구버전 캘린더 목록이
//    되돌리지 못하게 하는 안전장치다.
//  - cancelMissing: false 면 목록에 없는 예약을 취소하지 않는다(변경분만 받는 모드).
//
// 이벤트 ID는 Calendar API id와 CalendarApp id가 '@google.com' 접미사만 다를 수
// 있어 접미사를 떼고 비교한다(같은 일정을 다른 id로 두 번 만들지 않게).
const { parseCalendarTitle, isExtensionTitle } = require('./calendar');
const D = require('./dates');

// gog Calendar API 결과는 start/end 가 {date} 또는 {dateTime} 객체다.
// 예전 import 페이로드는 문자열이었다. 둘 다 받는다.
function isoDate(v) {
  if (v == null) return null;
  if (typeof v === 'object') v = v.date || v.dateTime || null;
  const s = String(v || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}
function startDate(ev) { return isoDate(ev && (ev.start != null ? ev.start : ev.startDate)); }
function endDate(ev) { return isoDate(ev && (ev.end != null ? ev.end : ev.endDate)); }
function titleOf(ev) { return String((ev && (ev.summary != null ? ev.summary : ev.title)) || '').trim(); }
// Calendar API는 'abc123', CalendarApp은 'abc123@google.com' 처럼 줄 수 있다.
function normEventId(id) {
  return String(id == null ? '' : id).trim()
    .replace(/@google\.com$/i, '')
    .replace(/@import\.calendar\.google\.com$/i, '');
}

function normalizeEvent(ev, roomTypes, rooms) {
  const title = titleOf(ev);
  // StayOps가 쓴 연장 표시 일정("301호 연장 1시간 30분 결제필요")은 예약이 아니다.
  // 캘린더→StayOps 동기화가 이걸 새 예약으로 만들면 없는 손님이 생긴다.
  if (isExtensionTitle(title)) return { skip: true, reason: '연장 표시 일정(예약 아님)', ev };
  const parsed = parseCalendarTitle(title);
  if (!parsed) return { skip: true, reason: '예약 제목 형식이 아님 (객실 예약이 아닌 일정)', ev };
  if (parsed.roomNumber && !parsed.validRoom) {
    return { skip: true, reason: `우리 호실이 아님: ${parsed.roomNumber}호`, ev };
  }
  const start = startDate(ev);
  const end = endDate(ev);
  if (!start) return { skip: true, reason: '날짜 없음', ev };
  const isDayuse = parsed.kind === 'dayuse';
  const checkIn = start;
  const checkOut = isDayuse ? start : (end && end > start ? end : D.addDays(start, 1));
  const roomId = parsed.roomNumber ? `R${parsed.roomNumber}` : null;
  const roomType = roomId ? (rooms.find(r => r.id === roomId) || null) : null;
  const type = roomTypes.find(t => t.id === parsed.typeId)
    || (roomType ? roomTypes.find(t => t.id === roomType.typeId) : null)
    || roomTypes[0];
  return {
    skip: false,
    eventId: normEventId(ev.id || ev.uid) || null,
    title,
    checkIn,
    checkOut,
    kind: parsed.kind,
    roomId,
    roomNumber: parsed.roomNumber || null,
    typeId: type.id,
    channel: parsed.channel,
    guestName: parsed.guestName,
    transport: parsed.transport,
    timeRange: parsed.timeRange,
  };
}

const DATE_FIELDS = ['checkIn', 'checkOut', 'kind', 'roomId', 'typeId', 'channel', 'guestName', 'transport'];
function changedFields(booking, next) {
  const out = [];
  for (const f of DATE_FIELDS) {
    const a = booking[f] == null ? null : booking[f];
    const b = next[f] == null ? null : next[f];
    if (String(a) !== String(b)) out.push(f);
  }
  const ta = booking.timeRange ? `${booking.timeRange.startHour}:${booking.timeRange.startMin || 0}-${booking.timeRange.endHour}:${booking.timeRange.endMin || 0}` : null;
  const tb = next.timeRange ? `${next.timeRange.startHour}:${next.timeRange.startMin || 0}-${next.timeRange.endHour}:${next.timeRange.endMin || 0}` : null;
  if (ta !== tb) out.push('timeRange');
  return out;
}

// state.bookings 를 events 에 맞춘다. state/nextBooking 을 직접 고치지 않고
// 결과 객체를 돌려준다(호출 측이 persist).
function reconcile(state, { events = [], window: win = null, dryRun = false, roomTypes: typeList = null, rooms: roomList = null, now = new Date(), protectRoomIds = null, cancelMissing = true } = {}) {
  const bookings = state.bookings;
  const protected_ = new Set([...(protectRoomIds || [])].map(String));
  const report = {
    dryRun: Boolean(dryRun),
    fetched: events.length,
    created: [], updated: [], cancelled: [], unchanged: 0,
    excluded: [], duplicates: [], cancelledOutsideWindow: 0, roomProtected: [],
    // 휴지통으로 지운 예약(deleted) — 캘린더 일정이 아직 남아 있어도 되살리지 않는다.
    suppressed: [],
    at: new Date(now).toISOString(),
  };
  const roomTypes = typeList || state.roomTypes || [];
  const rooms = roomList || state.rooms || [];
  const start = win && win.from ? isoDate(win.from) : null;
  const end = win && win.to ? isoDate(win.to) : null;

  const byEvent = new Map();
  for (const b of bookings) if (b.calendarEventId) byEvent.set(normEventId(b.calendarEventId), b);

  const seen = new Set();
  let nextId = state.nextBooking || 1;
  for (const ev of events) {
    const n = normalizeEvent(ev, roomTypes, rooms);
    if (n.skip) { report.excluded.push({ title: titleOf(ev), reason: n.reason }); continue; }
    if (!n.eventId) { report.excluded.push({ title: n.title, reason: '이벤트 ID 없음' }); continue; }
    if (seen.has(n.eventId)) { report.duplicates.push({ title: n.title, reason: '같은 이벤트가 목록에 두 번' }); continue; }
    seen.add(n.eventId);

    const existing = byEvent.get(normEventId(n.eventId));
    if (existing && existing.deleted) {
      // 휴지통으로 지운 예약 — 구글 일정 삭제가 아직 반영되지 않았어도 다시 만들지 않는다.
      report.suppressed.push({ id: existing.id, title: existing.calendarTitle || n.title, eventId: n.eventId });
      continue;
    }
    if (!existing) {
      const price = n.kind === 'dayuse' ? null : (roomTypes.find(t => t.id === n.typeId) || {}).basePrice;
      const nb = {
        id: 'B' + String(nextId++).padStart(4, '0'),
        roomId: n.roomId, typeId: n.typeId, channel: n.channel, guestName: n.guestName,
        checkIn: n.checkIn, checkOut: n.checkOut,
        pricePerNight: price == null ? null : price,
        totalPrice: price == null ? 0 : price * D.nights(n.checkIn, n.checkOut),
        status: 'confirmed', source: 'calendar',
        kind: n.kind, assignment: n.roomId ? 'assigned' : 'unassigned',
        transport: n.transport, timeRange: n.timeRange,
        calendarEventId: n.eventId, calendarTitle: n.title, calendarSyncedAt: report.at,
      };
      if (!dryRun) bookings.push(nb);
      report.created.push(nb);
      continue;
    }

    let changes = changedFields(existing, n);
    // 호실 변경이 아직 구글에 반영되지 않은 예약은 호실만 건너뛴다(다른 필드는 반영).
    if (changes.includes('roomId') && protected_.has(String(existing.id))) {
      changes = changes.filter(f => f !== 'roomId');
      report.roomProtected.push({
        id: existing.id, guestName: existing.guestName, keptRoomId: existing.roomId || null,
        calendarRoomId: n.roomId || null, reason: '호실 변경이 반영 대기 중(지연 큐) — 구버전 캘린더로 덮어쓰지 않음',
      });
    }
    if (changes.length === 0 && existing.status === 'confirmed') {
      // 바뀐 게 없어도 '이 예약은 이번 동기화에서 확인됨'을 남긴다(마지막 동기화 시각).
      if (!dryRun) existing.calendarSyncedAt = report.at;
      report.unchanged += 1;
      continue;
    }
    const before = {};
    for (const f of changes) before[f] = existing[f] == null ? null : existing[f];
    if (!dryRun) {
      for (const f of changes) existing[f] = n[f];
      if (changes.includes('roomId')) existing['assignment'] = n.roomId ? 'assigned' : 'unassigned';
      // 호실을 지켜 준 예약은 로컬 제목(반영 예정 제목)도 그대로 둔다.
      if (!protected_.has(String(existing.id))) existing.calendarTitle = n.title; 
      else existing.calendarTitleObserved = n.title;
      existing.status = 'confirmed'; // 취소였던 예약이 다시 나타나면 되살린다.
      existing.calendarSyncedAt = report.at;
    }
    report.updated.push({ id: existing.id, title: n.title, changes, before });
  }

  // 캘린더에서 사라진 예약 → 구간 안에 걸친 것만 취소.
  const removable = events.length > 0 && cancelMissing !== false;
  for (const b of bookings) {
    if (b.source !== 'calendar' || !b.calendarEventId) continue;
    if (b.status === 'cancelled') continue;
    if (seen.has(normEventId(b.calendarEventId))) continue;
    if (!removable) { report.cancelledOutsideWindow += 1; continue; }
    const overlaps = start && end
      ? (b.kind === 'dayuse' ? (b.checkIn >= start && b.checkIn < end) : (b.checkIn < end && b.checkOut > start))
      : false;
    if (!overlaps) { report.cancelledOutsideWindow += 1; continue; }
    if (!dryRun) { b.status = 'cancelled'; b.cancelledReason = 'calendar-sync: 캘린더에서 사라짐'; b.calendarSyncedAt = report.at; }
    report.cancelled.push({ id: b.id, title: b.calendarTitle, checkIn: b.checkIn, checkOut: b.checkOut });
  }

  if (!dryRun) state.nextBooking = nextId;
  report.counts = {
    created: report.created.length, updated: report.updated.length,
    cancelled: report.cancelled.length, unchanged: report.unchanged,
    excluded: report.excluded.length, duplicates: report.duplicates.length,
    roomProtected: report.roomProtected.length, suppressed: report.suppressed.length,
  };
  return report;
}

module.exports = { reconcile, normalizeEvent, isoDate, changedFields, normEventId };
