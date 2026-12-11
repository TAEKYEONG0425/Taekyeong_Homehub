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
  var newSummary = String(body.newSummary || '');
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
  var summary = String(body.summary || '');
  var date = String(body.date || '').slice(0, 10);
  if (!summary) return { ok: false, error: 'no_new_summary' };
  if (!isYmd(date)) return { ok: false, error: 'no_date' };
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
  var marker = SETUP.EXT_MARKER_PREFIX + cleanId(body.key || '') + ']';
  var ev = body.eventId ? getEvent(cal, cleanId(body.eventId)) : null;
  if (!ev && isYmd(date)) ev = findByMarker(cal, marker, date);
  if (!ev) return { ok: true, deleted: false, note: 'already_gone' };
  ev.deleteEvent();
  return { ok: true, deleted: true, eventId: String(body.eventId || '') };
}

// ---- 4) + 예약 추가 → 새 종일 일정 ------------------------------------------
// endDate는 종일 일정의 '끝(제외)', 즉 체크아웃 날이다. 없으면 체크인 다음 날.
function createAllDay(cal, body) {
  var summary = String(body.summary || '');
  var date = String(body.date || '').slice(0, 10);
  var endDate = String(body.endDate || '').slice(0, 10);
  if (!summary) return { ok: false, error: 'no_new_summary' };
  if (!isYmd(date)) return { ok: false, error: 'no_date' };
  if (!isYmd(endDate) || endDate <= date) endDate = addDays(date, 1);
  var description = String(body.description || '');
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
  if (!isYmd(date)) return null;
  var events = cal.getEventsForDay(parseYmd(date));
  for (var i = 0; i < events.length; i++) {
    if (String(events[i].getDescription() || '').indexOf(marker) >= 0) return events[i];
  }
  return null;
}

function isYmd(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')); }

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
