// StayOps — 구글 캘린더 → StayOps 실시간 인바운드(Apps Script 캘린더 트리거).
//
// 방향:
//   구글 캘린더 일정이 추가·수정·삭제됨
//     → Apps Script 설치형 트리거(onCalendarChange)가 캘린더를 읽어
//     → POST https://<stayops>/api/calendar/webhook-sync 로 이벤트 목록 전송
//     → StayOps가 /api/calendar/sync 와 같은 파서·기준(lib/calsync.js)으로 예약 생성·갱신·취소
//
// 이 파일은 그 요청의 인증과 본문 정규화만 한다(캘린더 로직 없음).
//
// 인증(셋 중 하나면 통과, 값은 모두 같은 secret):
//   1) 헤더 X-Stayops-Cal-Secret: <secret>          ← Apps Script 기본 경로
//   2) Authorization: Basic base64(user:secret)     ← Basic Auth 요청 형식
//   3) 본문 { secret: "<secret>" }
// secret은 서버에 설정된 값(data/.cal-webhook.json 의 secret 또는
// STAYOPS_CAL_WEBHOOK_SECRET)이고, 설정이 없으면 어떤 요청도 통과시키지 않는다.
const crypto = require('crypto');

// 길이가 달라도 타이밍 차이를 최소화해 비교한다.
function safeEqual(a, b) {
  const A = Buffer.from(String(a == null ? '' : a), 'utf8');
  const B = Buffer.from(String(b == null ? '' : b), 'utf8');
  if (!A.length || A.length !== B.length) return false;
  return crypto.timingSafeEqual(A, B);
}

function parseBasic(header) {
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(String(header || '').trim());
  if (!m) return null;
  let raw = '';
  try { raw = Buffer.from(m[1], 'base64').toString('utf8'); } catch (_) { return null; }
  const i = raw.indexOf(':');
  if (i < 0) return { user: raw, pass: '' };
  return { user: raw.slice(0, i), pass: raw.slice(i + 1) };
}

// 반환: { ok, method: 'header'|'basic'|'body'|null, reason }
function authorize({ secret, authorization, headerSecret, bodySecret } = {}) {
  if (!secret) return { ok: false, method: null, reason: 'not_configured' };
  if (headerSecret != null && String(headerSecret).length && safeEqual(headerSecret, secret)) {
    return { ok: true, method: 'header', reason: null };
  }
  const basic = parseBasic(authorization);
  if (basic) {
    // 비밀번호 자리에 secret을 넣는 형식(권장)과, 아이디 자리에 넣는 형식 둘 다 받는다.
    if (safeEqual(basic.pass, secret)) return { ok: true, method: 'basic', reason: null };
    if (safeEqual(basic.user, secret) && !basic.pass) return { ok: true, method: 'basic', reason: null };
  }
  if (bodySecret != null && String(bodySecret).length && safeEqual(bodySecret, secret)) {
    return { ok: true, method: 'body', reason: null };
  }
  return { ok: false, method: null, reason: 'unauthorized' };
}

// Apps Script가 보내는 이벤트 한 건.
//   { id, summary|title, start, end, allDay?, location?, description? }
// start/end 는 'YYYY-MM-DD' 문자열 또는 {date}/{dateTime} 객체, 또는 ISO 문자열.
// gog(Calendar API) 결과 모양도 그대로 받는다.
function normalizeEvent(ev) {
  if (!ev || typeof ev !== 'object') return null;
  // 취소된 일정은 목록에 없는 것과 같다 — 예약은 취소로 처리된다.
  if (String(ev.status || '').toLowerCase() === 'cancelled') return null;
  const id = String(ev.id || ev.eventId || ev.icalUID || ev.iCalUID || '').trim();
  if (!id) return null;
  const out = {
    id,
    summary: String(ev.summary != null ? ev.summary : (ev.title != null ? ev.title : '')).trim(),
  };
  if (ev.start != null) out.start = ev.start;
  else if (ev.startDate != null) out.start = ev.startDate;
  if (ev.end != null) out.end = ev.end;
  else if (ev.endDate != null) out.end = ev.endDate;
  if (ev.status != null) out.status = ev.status;
  if (ev.allDay != null) out.allDay = Boolean(ev.allDay);
  if (ev.location != null) out.location = ev.location;
  // 일반 일정(예약이 아닌 일정)은 설명·장소를 화면에 그대로 보여 준다.
  // StayOps 표식([STAYOPS_BOOKING:…])도 여기로 와서 일반 일정에서 걸러진다.
  if (ev.description != null) out.description = ev.description;
  return out;
}

// 본문에서 이벤트 목록을 꺼낸다. 배열이 아니면 null(400).
function normalizeEvents(body) {
  const raw = body && (Array.isArray(body.events) ? body.events : (Array.isArray(body.items) ? body.items : null));
  if (!raw) return null;
  return raw.map(normalizeEvent).filter(Boolean);
}

// {from,to} 또는 {from:...,to:...} 문자열만 통과시킨다.
function normalizeWindow(body) {
  const w = (body && (body.window || body.range)) || null;
  if (!w || typeof w !== 'object') return null;
  const from = String(w.from || w.start || '').slice(0, 10);
  const to = String(w.to || w.end || '').slice(0, 10);
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (!ok(from) && !ok(to)) return null;
  return { from: ok(from) ? from : null, to: ok(to) ? to : null };
}

module.exports = { authorize, parseBasic, safeEqual, normalizeEvent, normalizeEvents, normalizeWindow };
