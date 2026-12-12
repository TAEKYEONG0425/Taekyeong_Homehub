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
 *      · summary에는 대실 시간까지 들어 있다 — 예: '301대실-홍길동(현) 14:30-19:30'.
 *        (해밀스테이는 5시간 대실만 운영 · 현장 수기 예약도 같은 형식으로 적는다)
 *   5) 예약 일정 지우기        { secret, action:'delete', eventId }  (= deleteExtension과 같음)
 *
 * 반대 방향(캘린더 → StayOps, lib/calinbound.js 계약) — 이 파일의 onCalendarChange
 *   · 설치형 트리거 onCalendarChange(e)가 캘린더 변경을 받으면, 그 캘린더의 일정 목록을
 *     읽어 아래 JSON을 StayOps의 POST /api/calendar/webhook-sync 로 보낸다.
 *   { events:[{ id, summary, start:'YYYY-MM-DD', end:'YYYY-MM-DD', allDay, description, location }],
 *     window:{ from:'YYYY-MM-DD', to:'YYYY-MM-DD' }, mode:'full', source:'apps-script', trigger:'onCalendarChange' }
 *   · 인증은 요청 헤더 X-Stayops-Cal-Secret: <SECRET>.
 *   · 트리거는 [편집기에서 installInboundTrigger() 를 한 번 실행]해 달면 된다(아래).
 *   . 이 방향이 없으면 사장님이 구글 캘린더에 직접 넣은 수기 예약이 StayOps에 바로 뜨지 않는다.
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
  BOOKING_MARKER_PREFIX: '[STAYOPS_BOOKING:',
  // ---- 캘린더 → StayOps (수기 예약·변경을 몇 초 안에 반영) ----
  // StayOps 주소(끝에 / 없이). 예: 'https://stayops.example.com'
  // 비워 두면 onCalendarChange는 아무 것도 보내지 않는다(트리거를 달아도 안전).
  STAYOPS_URL: '',
  // 전체 목록으로 보낼 구간 — 지난 60일 ~ 앞 550일(README의 인버운드 구간과 같다).
  INBOUND_BACK_DAYS: 60,
  INBOUND_FORWARD_DAYS: 550,
  // 'full' = 이번 목록에 없는 예약은 취소 후보로 본다(StayOps가 연속 누락·당일 보호를 한다).
  // 'changes' = 목록에 없는 예약을 절대 취소하지 않는다.
  INBOUND_MODE: 'full'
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

// ---- 인버운드: 캘린더 변경 → StayOps (lib/calinbound.js 계약) ---------------------
// 설치형 트리거(캘린더 이벤트 업데이트)가 부르는 함수.
//  - 트리거로 불릴 때는 e 가 오고(값은 안 쓴다 — 시간 범위로 다시 읽는다),
//  - 편집기에서 직접 실행해도 되는 빈칸 보수를 위해 e 는 선택이다.
//  - STAYOPS_URL·SECRET 이 비어 있으면 아무 것도 보내지 않는다(트리거를 잘못 달아도 안전).
//  - 전체 목록을 보내므로, StayOps 쪽 연속 누락 가드·당일 보호·구간(window) 규칙이 취소를 결정한다.
function onCalendarChange(e) {
  var base = stayopsBase();
  if (!base) return { ok: false, error: 'stayops_url_not_set' };
  if (!isSecretSet()) return { ok: false, error: 'secret_not_set' };
  var cal = CalendarApp.getCalendarById(SETUP.CALENDAR_ID);
  if (!cal) return { ok: false, error: 'calendar_not_found' };

  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var from = addDaysToDate(today, -Math.abs(Number(SETUP.INBOUND_BACK_DAYS) || 0));
  var to = addDaysToDate(today, Math.abs(Number(SETUP.INBOUND_FORWARD_DAYS) || 0));
  var events = readEventsInChunks(cal, from, to);

  var out = pushInbound(events, { from: ymdOfDate(from), to: ymdOfDate(to) });
  // 트리거 실행 기록에 남겨 두면 [실행 기록]에서 성공·실패를 바로 본다.
  console.log('[stayops] inbound ' + (out.ok ? 'ok' : 'fail') +
    ' events=' + events.length + ' status=' + (out.status == null ? '-' : out.status) +
    (out.ok ? '' : ' error=' + (out.error || out.body)));
  return out;
}

// 설치형 트리거를 단다. Apps Script 편집기에서 이 함수를 한 번 실행하면 된다.
//  - 기존 같은 핸들러 트리거는 지우고 새로 단다(중복 발동 방지).
function installInboundTrigger() {
  var cal = CalendarApp.getCalendarById(SETUP.CALENDAR_ID);
  if (!cal) throw new Error('calendar_not_found');
  var old = ScriptApp.getProjectTriggers();
  for (var i = 0; i < old.length; i++) {
    if (old[i].getHandlerFunction() === 'onCalendarChange') ScriptApp.deleteTrigger(old[i]);
  }
  ScriptApp.newTrigger('onCalendarChange')
    .forUserCalendar(SETUP.CALENDAR_ID)
    .onEventUpdated()
    .create();
  return { ok: true, trigger: 'onCalendarChange', calendarId: SETUP.CALENDAR_ID };
}

// 트리거를 뺄 때(점검·중지용).
function removeInboundTrigger() {
  var removed = 0;
  var all = ScriptApp.getProjectTriggers();
  for (var i = 0; i < all.length; i++) {
    if (all[i].getHandlerFunction() === 'onCalendarChange') { ScriptApp.deleteTrigger(all[i]); removed += 1; }
  }
  return { ok: true, removed: removed };
}

// 설정이 채였는지 확인하는 상태 함수 — 편집기에서 실행해 보면 된다.
function inboundStatus() {
  return {
    ok: Boolean(stayopsBase()) && isSecretSet(),
    stayopsUrlSet: Boolean(stayopsBase()),
    secretSet: isSecretSet(),
    calendarSet: Boolean(SETUP.CALENDAR_ID) && !/^YOUR_/.test(String(SETUP.CALENDAR_ID)),
    mode: SETUP.INBOUND_MODE || 'full',
    windowDays: { back: Number(SETUP.INBOUND_BACK_DAYS) || 0, forward: Number(SETUP.INBOUND_FORWARD_DAYS) || 0 },
    triggers: (function () {
      var out = [];
      var all = ScriptApp.getProjectTriggers();
      for (var i = 0; i < all.length; i++) if (all[i].getHandlerFunction() === 'onCalendarChange') out.push(all[i].getUniqueId());
      return out;
    })()
  };
}

function stayopsBase() {
  var url = String(SETUP.STAYOPS_URL || '').trim().replace(/\/+$/, '');
  if (!url || /^YOUR_/.test(url)) return '';
  if (!/^https?:\/\//i.test(url)) return '';
  return url;
}
function isSecretSet() {
  return Boolean(SETUP.SECRET) && String(SETUP.SECRET) !== 'CHANGE_ME';
}

// 캘린더의 일정을 StayOps가 읽는 모양으로 바꿔 목록으로 만든다.
//  - start/end 는 'YYYY-MM-DD' — StayOps는 날짜(영업일) 기준으로만 맞춘다.
//  - 종일 일정의 end(CalendarApp getAllDayEndDate)는 '제외' 날짜라 그대로 체크아웃이 된다.
//  - 취소된 일정은 CalendarApp.getEvents 가 주지 않으므로 목록에 없음 = 취소 후보가 된다.
function readEventsInChunks(cal, from, to) {
  // 610일을 한 번에 읽으면 느리거나 잘릴 수 있어 60일씩 끊어 읽는다.
  var out = [];
  var cur = new Date(from.getTime());
  var guard = 0;
  while (cur < to && guard < 24) {
    var chunkEnd = addDaysToDate(cur, 60);
    if (chunkEnd > to) chunkEnd = to;
    var list = cal.getEvents(cur, chunkEnd) || [];
    for (var i = 0; i < list.length; i++) {
      var ev = inboundEvent(list[i]);
      if (ev) out.push(ev);
    }
    cur = chunkEnd;
    guard += 1;
  }
  return out;
}

function inboundEvent(ev) {
  if (!ev) return null;
  var id = cleanId(ev.getId());
  if (!id) return null;
  var allDay = false;
  try { allDay = Boolean(ev.isAllDayEvent && ev.isAllDayEvent()); } catch (err) { allDay = false; }
  var start = '';
  var end = '';
  try {
    if (allDay) {
      start = ymdOfDate(ev.getAllDayStartDate());
      end = ymdOfDate(ev.getAllDayEndDate());
    } else {
      start = ymdOfDate(ev.getStartTime());
      end = ymdOfDate(ev.getEndTime());
    }
  } catch (err) { return null; }
  if (!isYmd(start)) return null;
  return {
    id: id,
    summary: String(ev.getTitle() || ''),
    start: start,
    end: isYmd(end) ? end : start,
    allDay: allDay,
    description: String(ev.getDescription() || '').slice(0, 500),
    location: String(ev.getLocation() || '').slice(0, 200)
  };
}

function pushInbound(events, win) {
  var payload = {
    events: events,
    window: win || null,
    mode: String(SETUP.INBOUND_MODE || 'full').toLowerCase() === 'changes' ? 'changes' : 'full',
    source: 'apps-script',
    trigger: 'onCalendarChange'
  };
  var res = UrlFetchApp.fetch(stayopsBase() + '/api/calendar/webhook-sync', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'X-Stayops-Cal-Secret': String(SETUP.SECRET) },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  var status = res.getResponseCode();
  var text = res.getContentText() || '';
  var body = null;
  try { body = JSON.parse(text); } catch (err) { body = null; }
  var ok = status >= 200 && status < 300 && body && body.ok === true;
  return {
    ok: Boolean(ok),
    status: status,
    sent: events.length,
    counts: body && body.counts ? body.counts : null,
    error: ok ? null : ((body && body.error) || ('http_' + status + (text ? ': ' + text.slice(0, 200) : '')))
  };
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
  // summary는 StayOps가 만든 제목 그대로 쓴다 — 대실이면 '301대실-홍길동(현) 14:30-19:30'처럼
  // 호실·대실·손님·채널·시간이 한 줄에 다 들어 있어, 종일 일정 칸에서도 시간을 바로 읽을 수 있다.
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

// Date 를 'YYYY-MM-DD' 로 (로컬 성분 기준 — 시간대 흘들림 없음).
function ymdOfDate(dateObj) {
  if (!dateObj) return '';
  var d = new Date(dateObj.getTime());
  var m = String(d.getMonth() + 1);
  var day = String(d.getDate());
  return d.getFullYear() + '-' + (m.length < 2 ? '0' + m : m) + '-' + (day.length < 2 ? '0' + day : day);
}

function addDaysToDate(dateObj, n) {
  var d = new Date(dateObj.getTime());
  d.setDate(d.getDate() + Number(n || 0));
  d.setHours(0, 0, 0, 0);
  return d;
}
