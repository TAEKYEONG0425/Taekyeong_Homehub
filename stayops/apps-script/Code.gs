/**
 * 해밀스테이 StayOps ↔ 구글 캘린더 Apps Script 웹앱 (참고 구현)
 * =====================================================================
 * 사장님 계정의 Apps Script 프로젝트에 이 파일을 붙여 넣고, 아래 SETUP 값을 채운 뒤
 * [배포] → [새 배포] → 유형 '웹 앱' → 실행: 나 / 액세스: 모든 사용자 로 배포한다.
 * 배포 주소(.../exec)와 SECRET을 haemil 서버 설정에 넣으면 StayOps가 이 주소로 POST한다.
 *
 *   data/.cal-webhook.json   { "url": "https://script.google.com/macros/s/.../exec", "secret": "<같은 값>" }
 *   (또는 환경변수 STAYOPS_CAL_WEBHOOK_URL / STAYOPS_CAL_WEBHOOK_SECRET)
 *
 * StayOps가 보내는 요청 (모두 POST, JSON 본문) — lib/calwebhook.js
 *   1) 제목 수정      { secret, eventId, newSummary }
 *   2) 연장 일정 만들기/고치기 { secret, action:'upsertExtension', eventId?, key:<예약ID>, date:'YYYY-MM-DD', summary, colorId:'5' }
 *   3) 연장 일정 지우기        { secret, action:'deleteExtension', eventId?, key:<예약ID>, date:'YYYY-MM-DD' }
 *   4) 새 예약 일정 만들기     { secret, action:'create', summary, date:'YYYY-MM-DD', endDate:'YYYY-MM-DD', allDay:true, description? }
 *   5) 예약 일정 지우기        { secret, action:'delete', eventId }  (= deleteExtension과 같음)
 *
 * 응답은 항상 JSON 하나 — { ok:true, ... } 또는 { ok:false, error:'...' }.
 * Apps Script는 POST에 302를 돌려주고 결과가 리다이렉트 주소에 있으므로,
 * StayOps는 redirect:'follow'로 최종 JSON을 읽는다.
 */

// ---- SETUP -----------------------------------------------------------------
var SETUP = {
  // 해밀스테이 캘린더 ID (캘린더 설정 → 캘린더 통합 → 캘린더 ID)
  CALENDAR_ID: 'YOUR_CALENDAR_ID@group.calendar.google.com',
  // StayOps와 같은 값이어야 한다 (data/.cal-webhook.json 의 secret)
  SECRET: 'CHANGE_ME',
  // 연장 표시 일정 색 — 5 = Banana(노란색). 실제 해밀스테이 연장 일정과 같은 색.
  EXTENSION_COLOR_ID: '5',
  // StayOps가 만든 일정을 찾는 설명(description) 표식
  EXT_MARKER_PREFIX: '[STAYOPS_EXT:',
  BOOKING_MARKER_PREFIX: '[STAYOPS_BOOKING:'
};

function doPost(e) {
  var out;
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = handle(body);
  } catch (err) {
    out = { ok: false, error: 'bad_request: ' + (err && err.message ? err.message : String(err)) };
  }
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}

// GET은 상태 확인용(주소·secret이 살아 있는지만 본다).
function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, service: 'haemil-stayops', time: new Date().toISOString() }))
    .setMimeType(ContentService.MimeType.JSON);
}

function handle(body) {
  if (!body || body.secret !== SETUP.SECRET) return { ok: false, error: 'unauthorized' };
  var cal = CalendarApp.getCalendarById(SETUP.CALENDAR_ID);
  if (!cal) return { ok: false, error: 'calendar_not_found' };
  switch (body.action || '') {
    case '':
      return updateTitle(cal, body);
    case 'upsertExtension':
      return upsertExtension(cal, body);
    case 'deleteExtension':
      return deleteExtension(cal, body);
    case 'delete':
      // 예약 일정 삭제(미배정 휴지통) — eventId로 바로 지운다.
      return deleteExtension(cal, body);
    case 'create':
      return createAllDay(cal, body);
    default:
      return { ok: false, error: 'unknown_action: ' + body.action };
  }
}

// ---- 1) 예약 일정 제목만 바꾸기 ----------------------------------------------
function updateTitle(cal, body) {
  var eventId = cleanId(body.eventId);
  var newSummary = String(body.newSummary || body.title || '');
  if (!eventId) return { ok: false, error: 'no_event_id' };
  if (!newSummary) return { ok: false, error: 'no_new_summary' };
  var ev = getEvent(cal, eventId);
  if (!ev) return { ok: false, error: 'event_not_found' };
  ev.setTitle(newSummary); // 색·날짜는 건드리지 않는다
  return { ok: true, eventId: String(ev.getId()).replace('@google.com', ''), title: newSummary };
}

// ---- 2) 연장 노란 일정 만들기/고치기 ----------------------------------------
// 처음에는 eventId가 없다 — 그 날짜에서 표식(설명)으로 찾고, 없으면 새로 만든다.
function upsertExtension(cal, body) {
  var summary = String(body.summary || body.title || '');
  var date = String(body.startDate || body.date || '').slice(0, 10);
  if (!summary) return { ok: false, error: 'no_new_summary' };
  if (!isRealYmd(date)) return { ok: false, error: 'bad_date' };
  var colorId = String(body.colorId || SETUP.EXTENSION_COLOR_ID);
  var marker = SETUP.EXT_MARKER_PREFIX + cleanId(body.key || '') + ']';

  var ev = body.eventId ? getEvent(cal, cleanId(body.eventId)) : null;
  var created = false;
  if (!ev) ev = findByMarker(cal, marker, date);
  if (!ev) {
    // 종일 일정: 그 날 00:00 ~ 다음 날 00:00
    ev = cal.createAllDayEvent(summary, parseYmd(date), parseYmd(addDays(date, 1)), { description: marker });
    created = true;
  }
  ev.setTitle(summary);
  ev.setColor(colorId);
  if (String(ev.getDescription() || '').indexOf(marker) < 0) ev.setDescription(marker);
  return { ok: true, eventId: String(ev.getId()).replace('@google.com', ''), title: summary, colorId: colorId, created: created };
}

// ---- 3) 연장 노란 일정 지우기 ------------------------------------------------
function deleteExtension(cal, body) {
  var date = String(body.date || '').slice(0, 10);
  var key = cleanId(body.key || body.bookingId || '');
  var marker = SETUP.EXT_MARKER_PREFIX + key + ']';
  var ev = body.eventId ? getEvent(cal, cleanId(body.eventId)) : null;
  if (!ev && isRealYmd(date) && key) ev = findByMarker(cal, marker, date);
  if (!ev) return { ok: true, deleted: false, note: 'already_gone' };
  var deletedId = String(ev.getId()).replace('@google.com', '');
  ev.deleteEvent();
  return { ok: true, deleted: true, eventId: deletedId };
}

// ---- 4) + 예약 추가 → 새 종일 일정 ------------------------------------------
// endDate는 종일 일정의 '끝(제외)', 즉 체크아웃 날이다. 없으면 체크인 다음 날.
//  - 서버(lib/calwebhook.js)는 { action:'create', summary, date, endDate, allDay, description }
//    을 보낸다. 예전 요청과의 호환을 위해 title/startDate 별칭도 받는다.
//  - 설명의 [STAYOPS_BOOKING:<예약ID>] 표식으로 이미 만든 일정이 있는지 먼저 찾는다.
//    응답이 유실되어 서버가 같은 create를 다시 보내도 일정을 두 개 만들지 않는다.
function createAllDay(cal, body) {
  var summary = String(body.summary || body.title || '');
  var date = String(body.startDate || body.date || '').slice(0, 10);
  var endDate = String(body.endDate || '').slice(0, 10);
  if (!summary) return { ok: false, error: 'no_new_summary' };
  if (!isRealYmd(date)) return { ok: false, error: 'bad_date' };
  if (!isRealYmd(endDate) || endDate <= date) endDate = addDays(date, 1);

  var key = cleanId(body.key || body.bookingId || '');
  var marker = key ? SETUP.BOOKING_MARKER_PREFIX + key + ']' : '';
  var description = String(body.description || '');
  if (marker && description.indexOf(marker) < 0) description = description ? description + ' ' + marker : marker;

  if (marker) {
    var found = findByMarkerRange(cal, marker, date, endDate);
    if (found) {
      // 이미 있는 일정 — 제목·설명만 최신으로 맞추고 새로 만들지 않는다.
      found.setTitle(summary);
      if (String(found.getDescription() || '').indexOf(marker) < 0) found.setDescription(description);
      return {
        ok: true, action: 'create',
        eventId: String(found.getId()).replace('@google.com', ''),
        title: summary, date: date, endDate: endDate, allDay: true,
        created: false, existed: true
      };
    }
  }

  var ev = cal.createAllDayEvent(summary, parseYmd(date), parseYmd(endDate), description ? { description: description } : {});
  return {
    ok: true,
    action: 'create',
    eventId: String(ev.getId()).replace('@google.com', ''),
    title: summary,
    date: date,
    endDate: endDate,
    allDay: true,
    created: true
  };
}

// ---- 도우미 -----------------------------------------------------------------
// Calendar API id('abc123')와 CalendarApp id('abc123@google.com')의 접미사를 떼고 비교한다.
function cleanId(id) { return String(id || '').trim().replace(/@google\.com$/i, ''); }

function getEvent(cal, eventId) {
  if (!eventId) return null;
  try {
    var ev = cal.getEventById(eventId);
    if (ev) return ev;
  } catch (err) { /* 못 찾으면 아래에서 한 번 더 */ }
  try { return cal.getEventById(eventId + '@google.com') || null; } catch (err) { return null; }
}

function findByMarker(cal, marker, date) {
  if (!isRealYmd(date)) return null;
  var events = cal.getEventsForDay(parseYmd(date));
  for (var i = 0; i < events.length; i++) {
    if (String(events[i].getDescription() || '').indexOf(marker) >= 0) return events[i];
  }
  return null;
}

// 종일 일정 구간(date ~ endDate 제외)에서 표식이 같은 일정을 찾는다 — create 중복 방지.
// 하루 단위 조회를 최대 60일까지만 돈다(잘못된 긴 구간으로 느려지지 않게).
function findByMarkerRange(cal, marker, date, endDate) {
  var cur = date;
  for (var i = 0; i < 60 && cur < endDate; i++) {
    var ev = findByMarker(cal, marker, cur);
    if (ev) return ev;
    cur = addDays(cur, 1);
  }
  return null;
}

function isYmd(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')); }
// 형식 뿐 아니라 달력에 실제로 있는 날짜인지(2027-02-31 같은 값 거부).
function isRealYmd(s) {
  if (!isYmd(s)) return false;
  var p = String(s).split('-');
  var y = Number(p[0]), m = Number(p[1]), d = Number(p[2]);
  var dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

// 시간대 흔들림 없이 '그 날'을 만든다 (setHours로 로컬 자정 고정).
function parseYmd(s) {
  var p = String(s).split('-');
  var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  d.setHours(0, 0, 0, 0);
  return d;
}

function addDays(s, n) {
  var d = parseYmd(s);
  d.setDate(d.getDate() + n);
  var m = String(d.getMonth() + 1);
  var day = String(d.getDate());
  return d.getFullYear() + '-' + (m.length < 2 ? '0' + m : m) + '-' + (day.length < 2 ? '0' + day : day);
}
