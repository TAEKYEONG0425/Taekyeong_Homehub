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
//  - 연속 누락 가드(2026-12-12, 505호 오탐 재발 방지): Apps Script 전체 목록에서
//    한 번만 빠진 것은 일시적 누락(트리거 타이밍·목록 잘림)일 수 있으므로 바로 취소하지
//    않고, **연속 missThreshold회(기본 2회) 이상** 빠졌을 때만 취소한다. 다시 목록에
//    나타나면 calendarMissCount를 0으로 되돌린다.
//  - 당일 보호: 오늘 체크인·체크아웃·투숙 중(오늘 묵고 호실 배정됨) 예약은 몇 번을
//    빠져도 인바운드 동기화로 자동 취소하지 않고 경고만 남긴다(멀쩡한 방이 빈방이
//    되는 것을 막는다). 보류한 예약은 report.cancelHeld에 남는다.
//
// 이벤트 ID는 Calendar API id와 CalendarApp id가 '@google.com' 접미사만 다를 수
// 있어 접미사를 떼고 비교한다(같은 일정을 다른 id로 두 번 만들지 않게).
const { parseCalendarTitle, isExtensionTitle, isDayuseQueueTitle } = require('./calendar');
const D = require('./dates');
// 대실 기본 요금(30,000원) — 캘린더에서 온 대실도 요금을 남긴다(lib/dayuse-price.js).
const DAYUSE_PRICE = require('./dayuse-price');

// 연속 누락 몇 번째에 취소할지. 운영에서 조정할 수 있게 환경변수도 받는다(1~10).
const MISS_THRESHOLD_DEFAULT = (() => {
  const n = Number(process.env.STAYOPS_CAL_MISS_THRESHOLD);
  if (!Number.isFinite(n) || n < 1) return 2;
  return Math.min(10, Math.floor(n));
})();
// '오늘'의 예약인가 — 당일 체크인·체크아웃·투숙 중이면 보호 대상.
// 영업일 기준(11시 넘어가면 다음 날)으로 판단한다.
function staysToday(b, today) {
  if (!b || !today) return false;
  if (b.kind === 'dayuse') return b.checkIn === today;
  if (!b.checkIn || !b.checkOut) return false;
  return (b.checkIn <= today && today < b.checkOut) || b.checkOut === today;
}
// 지금 그 호실에 묵고 있는 중인가(호실 배정 + 오늘 밤 투숙).
function inHouseToday(b, today) {
  if (!b || !b.roomId || !today) return false;
  if (b.kind === 'dayuse') return b.checkIn === today;
  return b.checkIn <= today && today < b.checkOut;
}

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
  // 대실 줄 방 표시 일정("302호 대실 줄 방")은 예약이 아니다 — 새 예약·미배정으로 만들지 않는다.
  if (isDayuseQueueTitle(title)) return { skip: true, reason: '대실 줄 방 표시 일정(예약 아님)', ev };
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
function reconcile(state, { events = [], window: win = null, dryRun = false, roomTypes: typeList = null, rooms: roomList = null, now = new Date(), protectRoomIds = null, cancelMissing = true, missThreshold = MISS_THRESHOLD_DEFAULT, today = null } = {}) {
  const bookings = state.bookings;
  const protected_ = new Set([...(protectRoomIds || [])].map(String));
  const threshold = (() => {
    const n = Number(missThreshold);
    if (!Number.isFinite(n) || n < 1) return MISS_THRESHOLD_DEFAULT;
    return Math.min(10, Math.floor(n));
  })();
  const todayStr = isoDate(today) || D.businessToday(now);
  const report = {
    dryRun: Boolean(dryRun),
    fetched: events.length,
    created: [], updated: [], cancelled: [], unchanged: 0,
    excluded: [], duplicates: [], cancelledOutsideWindow: 0, roomProtected: [],
    // 휴지통으로 지운 예약(deleted) — 캘린더 일정이 아직 남아 있어도 되살리지 않는다.
    suppressed: [],
    // 연속 누락 가드 — 아직 취소하지 않고 기다리는 예약(missed)과 당일/투숙 중이라
    // 자동 취소를 보류한 예약(cancelHeld), 다시 나타나 카운터가 리셋된 수(missReset).
    missed: [], cancelHeld: [], missReset: 0, missThreshold: threshold, today: todayStr,
    // StayOps 표식([STAYOPS_BOOKING:id])으로 이미 있는 수기 예약에 일정을 연결한 건수.
    linked: [],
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

    let existing = byEvent.get(normEventId(n.eventId));
    // + 예약 추가(수기)가 만든 일정은 설명에 [STAYOPS_BOOKING:<예약ID>] 표식을 남긴다.
    // 생성 응답이 늦어 eventId를 아직 저장하지 못한 사이 인바운드 동기화가 먼저 보면,
    // 같은 예약을 하나 더 만들지 않고 표식으로 찾아 일정만 연결한다(중복 생성 방지).
    if (!existing) {
      const markerId = bookingMarkerId(ev);
      const byMarker = markerId ? bookings.find(b => b.id === markerId) : null;
      if (byMarker && !byMarker.deleted) {
        existing = byMarker;
        if (!byMarker.calendarEventId) {
          if (!dryRun) byMarker.calendarEventId = n.eventId;
          report.linked.push({ id: byMarker.id, title: n.title, eventId: n.eventId, reason: '설명 표식([STAYOPS_BOOKING])으로 수기 예약에 일정 연결' });
        }
        byEvent.set(normEventId(n.eventId), byMarker);
      }
    }
    if (existing && existing.deleted) {
      // 휴지통으로 지운 예약 — 구글 일정 삭제가 아직 반영되지 않았어도 다시 만들지 않는다.
      report.suppressed.push({ id: existing.id, title: existing.calendarTitle || n.title, eventId: n.eventId });
      continue;
    }
    if (!existing) {
      // 대실도 요금을 남긴다 — 비어 있으면 기본 30,000원(태경님 2026-12-13).
      // 이름에 금액을 적어 둔 채널 대실('카드5만')은 이름 쪽 금액이 정답이라 여기서는 기본값만 둔다.
      const price = n.kind === 'dayuse'
        ? DAYUSE_PRICE.DAYUSE_DEFAULT_PRICE
        : (roomTypes.find(t => t.id === n.typeId) || {}).basePrice;
      const nb = {
        id: 'B' + String(nextId++).padStart(4, '0'),
        roomId: n.roomId, typeId: n.typeId, channel: n.channel, guestName: n.guestName,
        checkIn: n.checkIn, checkOut: n.checkOut,
        pricePerNight: price == null ? null : price,
        totalPrice: price == null ? 0 : (n.kind === 'dayuse' ? price : price * D.nights(n.checkIn, n.checkOut)),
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
      if (!dryRun) {
        existing.calendarSyncedAt = report.at;
        resetMissCount(existing, report);
      }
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
      resetMissCount(existing, report);
    }
    report.updated.push({ id: existing.id, title: n.title, changes, before });
  }

  // 캘린더에서 사라진 예약 → 구간 안에 걸친 것만, 연속 누락 가드를 거쳐 취소.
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
    const missCount = Number(b.calendarMissCount || 0) + 1;
    // 당일 체크인·체크아웃·투숙 중 예약은 몇 번 빠져도 자동 취소하지 않는다.
    // (505호처럼 당일 손님이 있는 방이 목록 누락 한 번으로 빈방이 되던 문제 방지)
    if (staysToday(b, todayStr) || inHouseToday(b, todayStr)) {
      if (!dryRun) {
        b.calendarMissCount = missCount;
        b.calendarMissAt = report.at;
        b.calendarHoldReason = `당일/투숙 중 예약이라 자동 취소를 보류했습니다(캘린더 연속 누락 ${missCount}회).`;
      }
      report.cancelHeld.push({
        id: b.id, title: b.calendarTitle, checkIn: b.checkIn, checkOut: b.checkOut,
        roomId: b.roomId || null, missCount,
        reason: '당일 체크인·체크아웃·투숙 중(호실 배정) 예약은 인바운드 동기화로 자동 취소하지 않습니다.',
      });
      continue;
    }
    if (missCount < threshold) {
      // 1회 누락은 일시적일 수 있다 — 유지하고 다음 동기화에서 다시 본다.
      if (!dryRun) {
        b.calendarMissCount = missCount;
        b.calendarMissAt = report.at;
      }
      report.missed.push({
        id: b.id, title: b.calendarTitle, checkIn: b.checkIn, checkOut: b.checkOut,
        missCount, threshold,
      });
      continue;
    }
    if (!dryRun) {
      b.status = 'cancelled';
      b.cancelledReason = `calendar-sync: 캘린더에서 사라짐(연속 ${missCount}회 누락)`;
      b.calendarMissCount = missCount;
      b.calendarSyncedAt = report.at;
    }
    report.cancelled.push({ id: b.id, title: b.calendarTitle, checkIn: b.checkIn, checkOut: b.checkOut, missCount });
  }

  if (!dryRun) state.nextBooking = nextId;
  report.counts = {
    created: report.created.length, updated: report.updated.length,
    cancelled: report.cancelled.length, unchanged: report.unchanged,
    excluded: report.excluded.length, duplicates: report.duplicates.length,
    roomProtected: report.roomProtected.length, suppressed: report.suppressed.length,
    missed: report.missed.length, cancelHeld: report.cancelHeld.length,
    missReset: report.missReset, linked: report.linked.length,
  };
  return report;
}

// 일정 설명의 [STAYOPS_BOOKING:B0001] 표식 → 예약 ID.
function bookingMarkerId(ev) {
  const text = String((ev && (ev.description || ev.notes)) || '');
  const m = /\[STAYOPS_BOOKING:([A-Za-z0-9_-]+)\]/.exec(text);
  return m ? m[1] : null;
}
// 다시 목록에 나타난 예약 — 연속 누락 카운터와 보류 메모를 지운다.
function resetMissCount(b, report) {
  if (!b) return;
  const had = Number(b.calendarMissCount || 0);
  if (had > 0) report.missReset += 1;
  delete b.calendarMissCount;
  delete b.calendarMissAt;
  delete b.calendarHoldReason;
}

module.exports = { reconcile, normalizeEvent, isoDate, changedFields, normEventId, staysToday, inHouseToday, bookingMarkerId, MISS_THRESHOLD_DEFAULT };
