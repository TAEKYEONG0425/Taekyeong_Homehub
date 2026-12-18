// StayOps server — 해밀스테이 통합 예약/가격/경쟁가 프로토타입.
// Node.js, no external dependencies.
// - Mutable data (bookings / pricingRules / competitors) persists in
//   data/state.json (lib/store.js). Server restart no longer wipes it.
// - Real OTA / Google Calendar integration is NOT wired (see lib/adapters.js
//   and README "실연동 연결 방법"). Adapters are interface + dry-run stubs;
//   no credentials are created or stored in this repo.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadState, saveState } = require('./lib/store');
const { parseIcs, SAMPLE_ICS } = require('./lib/ics');
const { createAdapters, syncAll, CHANNEL_SPECS } = require('./lib/adapters');
const { parseCalendarTitle, buildCalendarTitle, normalizeTimeRange, titleForRoom, isOurRoomNumber, removeRoomNumber, channelFromText } = require('./lib/calendar');
const boardMeta = require('./public/board-meta');
// 대실 기본 요금(30,000원) — 요금이 비어 있는 대실만 채운다(lib/dayuse-price.js).
const DAYUSE_PRICE = require('./lib/dayuse-price');
const { extensionUntil, extensionLabel, extensionText, EXTENSION_OPTIONS } = boardMeta;
// 메모 날짜·고정(📌) 규칙 — 화면(app.js)과 서버가 같은 파일을 본다.
const memoView = require('./public/memo-view');
// 미배정 판정(그 날짜에 걸리는가 · 이미 지난 건인가) — 화면(app.js)과 서버가 같은 파일을 본다.
const unassignedFilter = require('./public/unassigned-filter');
const calsync = require('./lib/calsync');
const calwebhook = require('./lib/calwebhook');
const calinbound = require('./lib/calinbound');
// 새 예약 푸시(FCM HTTP v1) — lib/fcm.js. 서비스 계정 JSON·기기 토큰은 서버 로컬에만 둔다.
const fcm = require('./lib/fcm');
const calevents = require('./lib/calevents');
// 대실 줄 방(태경님 2026-12-16) — 판단은 lib/dayuse-queue.js, 저장·캘린더·화면은 이 파일.
const dayuseQueueLib = require('./lib/dayuse-queue');
// 영업일(11시) 계산 — 줄 방의 새 날짜 일정·입실 시간 판정에 쓴다(public/business-day.js).
const businessDay = require('./public/business-day');
const { enrichCompetitors, competitorSummary, refreshCompetitors, collectCompetitors } = require('./lib/competitors');
// 경쟁가 하루 4회(11:00·16:00·19:00·22:00 KST) 자동 수집 스케줄(순수 계산) — lib/competitor-schedule.js
const competitorSchedule = require('./lib/competitor-schedule');
// 가격 규칙 엔진 — '경쟁사 만실 인상'(competitorSoldout) 계산·검증 — lib/rules.js
const ruleEngine = require('./lib/rules');

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const PUBLIC = path.join(__dirname, 'public');
const STATE_FILE = process.env.STATE_FILE
  ? path.resolve(process.env.STATE_FILE)
  : path.join(__dirname, 'data', 'state.json');
// 채널 파트너 계정 비밀번호는 state.json이 아니라 별도 로컬 파일에만 둔다.
// data/ 폴더는 배포 압축에서 제외되므로 재배포해도 덮어써지지 않고,
// 이 파일은 GitHub에도 절대 올라가지 않는다(.gitignore data/).
const SECRETS_FILE = process.env.CHANNEL_SECRETS_FILE
  ? path.resolve(process.env.CHANNEL_SECRETS_FILE)
  : path.join(path.dirname(STATE_FILE), 'channel-secrets.json');
function loadChannelSecrets() {
  try {
    const raw = JSON.parse(fs.readFileSync(SECRETS_FILE, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch (_) { return {}; }
}
function saveChannelSecrets(obj) {
  fs.mkdirSync(path.dirname(SECRETS_FILE), { recursive: true });
  const tmp = SECRETS_FILE + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, SECRETS_FILE);
  try { fs.chmodSync(SECRETS_FILE, 0o600); } catch (_) { /* ignore */ }
}
let channelSecrets = loadChannelSecrets();

// ---- 새 예약 푸시(FCM) -----------------------------------------------------
// '해밀' 안드로이드 앱(com.taekyeong.haemil)이 카톡처럼 새 예약 알림을 받는다.
//  · 기기 토큰: data/push-tokens.json (state.json 옆, gitignore 된 data/ 안, chmod 600)
//  · 서비스 계정: FIREBASE_SA_PATH (기본 /home/ubuntu/stayops/.secrets/firebase-sa.json) —
//    저장소·GitHub 에는 절대 올리지 않는다.
//  · FCM 설정이 없으면 조용히 꺼진 상태로 돈다(등록 API는 503, 예약 기능은 그대로).
const PUSH_TOKENS_FILE = process.env.PUSH_TOKENS_FILE
  ? path.resolve(process.env.PUSH_TOKENS_FILE)
  : path.join(path.dirname(STATE_FILE), 'push-tokens.json');
const pushTokens = fcm.createTokenStore(PUSH_TOKENS_FILE);
const FCM_CONFIG = fcm.loadConfig({ saPath: process.env.FIREBASE_SA_PATH });
const pushNotifier = fcm.createNotifier({
  config: FCM_CONFIG,
  store: pushTokens,
  deps: {
    // CONFIG 는 아래에서 정의되므로 값은 부를 때 읽는다.
    get motelName() { return CONFIG.motelName; },
    get rooms() { return CONFIG.rooms; },
    get channels() { return CONFIG.channels; },
    log: (...a) => { try { console.log('[stayops][push]', ...a); } catch (_) { /* 무시 */ } },
  },
});

// 새로 만들어진 예약만 알린다 — 응답을 막지 않고, 실패는 로그·상태에만 남긴다.
function queueBookingPush(list, reason) {
  const items = (list || []).filter(b => b && b.id);
  if (!items.length) return;
  pushNotifier.notify(items, reason).catch((err) => {
    pushNotifier.state.lastError = (err && err.message) || String(err);
    try { console.log('[stayops][push] 실패:', pushNotifier.state.lastError); } catch (_) { /* 무시 */ }
  });
}
function pushStatusView() {
  const st = pushNotifier.state;
  return {
    ...fcm.describe(FCM_CONFIG, { devices: pushTokens.count(), tokensFile: PUSH_TOKENS_FILE }),
    lastAt: st.lastAt, lastReason: st.lastReason, lastBookingIds: st.lastBookingIds,
    lastSent: st.lastSent, lastFailed: st.lastFailed, lastError: st.lastError, sentTotal: st.sentTotal,
  };
}

// ---- Config (editable: motel name, rooms, base prices) --------------------
// 해밀스테이 실제 호실: 3층 301,302,303,305,306,307,308,309 /
// 5층 501,502,503,505,506,507,508,509 — 총 16실. 304호·504호는 없다.
// 호실별 타입 확정(2026-12-11 사장 확정): 3층 301·302·303·305·306·307·308 = 디럭스,
// 309 = 미니룸 / 5층 501·502·503·505·506·507·508 = 디럭스, 509 = 미니룸.
// 디럭스 14실 + 미니룸 2실. 미확인(null) 객실은 없다.
// 캘린더 제목의 타입(디럭스/미니/대실)은 예약 속성으로 저장한다 (lib/calendar.js).
// 대실은 객실 타입이 아니라 예약 종류(kind='dayuse')다.
//
// 두 가지 타입을 구분한다:
//  - 객실 타입(rooms[].typeId) = 실제 호실의 크기. 309·509만 MINI.
//  - 상품/요금 타입(bookings[].typeId) = 손님이 결제한 상품. 캘린더 제목의
//    '미니/디럭스'를 그대로 따른다. '미니'로 결제한 손님을 디럭스 호실에
//    배정해도(사장 확정) 예약 타입·요금은 미니로 남는다.
// 잔여 객실(재고)은 배정된 호실 기준으로 센다 — remaining()이 rooms[].typeId로
// 방을 고르고, 점유는 bookings[].roomId로 판정한다. 그래서 미니 손님이 묵는
// 디럭스 호실은 디럭스 잔여에서 빠지고 미니 잔여는 줄지 않는다.
// 기본가는 임시값: 디럭스 85,000원 / 미니룸 45,000원 (사장 확정 전), 대실 요금 미확정.
const KNOWN_ROOM_TYPES = {
  '301': 'DLX', '302': 'DLX', '303': 'DLX', '305': 'DLX', '306': 'DLX', '307': 'DLX', '308': 'DLX', '309': 'MINI',
  '501': 'DLX', '502': 'DLX', '503': 'DLX', '505': 'DLX', '506': 'DLX', '507': 'DLX', '508': 'DLX', '509': 'MINI',
};
const VALID_ROOM_NUMBERS = [
  '301', '302', '303', '305', '306', '307', '308', '309',
  '501', '502', '503', '505', '506', '507', '508', '509',
];
const CONFIG = {
  motelName: '해밀스테이',
  radiusKmDefault: 3,
  roomTypes: [
    { id: 'DLX', name: '디럭스', basePrice: 85000, capacity: 2 },
    { id: 'MINI', name: '미니룸', basePrice: 45000, capacity: 2 },
  ],
  // 대실 기본 요금 (사장 확정 2026-12-13: "대실 요금은 30,000원") — lib/dayuse-price.js 와 같은 값.
  // 수기·캘린더·채널 어디서 들어온 대실이든 요금이 비어 있으면 이 값으로 채운다.
  // 실제 금액이 이미 들어 있는 대실(25,000·35,000 등)은 그 값을 그대로 둔다.
  dayuseBasePrice: DAYUSE_PRICE.DAYUSE_DEFAULT_PRICE,
  rooms: VALID_ROOM_NUMBERS.map((n) => ({ id: `R${n}`, number: n, floor: Number(n[0]), typeId: KNOWN_ROOM_TYPES[n] || null })),
  channels: [
    // 최종 채널 색상 6종 (태경님 2026-12-12 확정) — 채널 칩·범례·호실 카드 배지·일정 배지 모두 이 색.
    { id: 'naver', name: '네이버', color: '#03C75A' },
    { id: 'yeogi', name: '여기어때', color: '#E53935' },
    { id: 'nol', name: '놀 (NOL)', color: '#1E88E5' },
    { id: 'kkulstay', name: '꿀스테이', color: '#EAB308' },
    { id: 'agoda', name: '아고다', color: '#7E57C2' },
    { id: 'google', name: 'Google Calendar', color: '#4285F4' },
    // 현장 결제는 현금·카드 둘로 나눠 받는다. 둘 다 회색(#6B7280)으로 통일하고
    // 배지 글자('현금'·'카드')로 구분한다. '직접/전화'(manual) 채널은 폐지했다
    // (태경님 2026-12-12) — 기존 manual 예약은 로드할 때 card/cash로 정규화된다(lib/store.js).
    { id: 'cash', name: '현금', color: '#6B7280', offline: true },
    { id: 'card', name: '카드', color: '#6B7280', offline: true },
  ],
};

// ---- Persistent state ------------------------------------------------------
const { state, seeded } = loadState(STATE_FILE);
let bookings = state.bookings;
let pricingRules = state.pricingRules;
let competitors = state.competitors;
// 경쟁가 마지막 수집 정보(수집 시각·기준 날짜·우리 매물 가격). refresh가 갱신한다.
let competitorMeta = state.competitorMeta || null;
// 동시에 두 번 수집하지 않는다(새로고침 연타·자동 수집 겹침 방지).
let competitorRefreshing = false;
let nextBooking = state.nextBooking;
let settings = state.settings;
let roomControlLog = state.roomControlLog;
let channelControlLog = state.channelControlLog || [];
let channelBlocks = state.channelBlocks || [];
let calendarWrites = Array.isArray(state.calendarWrites) ? state.calendarWrites : [];
let nextCalendarWrite = Number(state.nextCalendarWrite) || 1;
// 방 배정·이동·맞바꾸기·연쇄이동 Undo 스냅샷 스택 (최근 것부터 되돌린다)
let undoHistory = Array.isArray(state.undoHistory) ? state.undoHistory : [];
let nextUndo = Number(state.nextUndo) || 1;
// 예약 목록 위 공용 메모 (가족이 함께 보는 인수인계 메모)
let memos = Array.isArray(state.memos) ? state.memos : [];
let nextMemo = Number(state.nextMemo) || 1;
// 대실 줄 방 (태경님 2026-12-16) — 예약이 아닌 '방 표시'라 bookings와 따로 둔다.
let dayuseQueue = Array.isArray(state.dayuseQueue) ? state.dayuseQueue : [];
// 예전 메모(날짜 없이 저장된 것)를 작성 시각의 영업일(KST)로 보정한다.
// 서버를 다시 켜도, 화면을 새로 그려도 예전 메모가 어느 날짜에도 안 뜨는 일이 없어야 한다.
// 보정이 실제로 있었을 때만 한 번 저장한다(그냥 GET만 해서는 rev가 오르지 않는다).
function normalizeMemos() {
  let changed = false;
  for (const m of memos) {
    if (!m || typeof m !== 'object') continue;
    if (!memoView.validDate(m.date)) {
      const d = memoView.memoDate(m);
      if (d) { m.date = d; changed = true; }
    }
    if (m.pinned !== true && m.pinned !== false) { m.pinned = m.pinned === 1 || m.pinned === 'true'; changed = true; }
  }
  return changed;
}
// 작업 큐·브리지 상태는 state에 직접 둔다(큐가 배열을 교체할 수 있어 참조를 따로 잡지 않는다).
if (!Array.isArray(state.channelJobs)) state.channelJobs = [];
if (!state.channelCalendar || typeof state.channelCalendar !== 'object' || Array.isArray(state.channelCalendar)) state.channelCalendar = {};
if (!state.bridge || typeof state.bridge !== 'object') state.bridge = { bridgeId: null, lastSeenAt: null, channels: {} };
if (!state.bridge.channels) state.bridge.channels = {};

// 경쟁가 기본 반경(km) — 설정 화면에서 저장한 settings.competitorRadiusKm을 먼저 쓴다.
// 2026-12-12 전수 점검에서 발견: 예전에는 설정 화면이 competitorRadiusKm을 저장만 하고
// 서버는 늘 CONFIG.radiusKmDefault(3)를 써서, 저장한 값이 어디에도 반영되지 않았다.
function defaultRadiusKm() {
  const n = Number(settings && settings.competitorRadiusKm);
  return Number.isFinite(n) && n > 0 ? n : CONFIG.radiusKmDefault;
}
// ---- 실시간 동기화(SSE) ----------------------------------------------------
// 태경님 요청(2026-12-12): 폰·아이패드·인터넷 창 어디서 바꿔도 1초 안에 다른 화면이 따라온다.
//  - GET /api/events : text/event-stream. 상태가 바뀔 때마다 'state-changed' 한 줄을 보낸다.
//  - persist() 끝에서 broadcastStateChanged()를 부르므로, 저장되는 모든 변경 지점
//    (배정·이동·맞바꾸기·입실취소·연장·삭제·실행취소·메모·캘린더 인바운드 동기화 등)이
//    자동으로 알림 대상이 된다. 알림은 저장을 막지 않는다(쓰기 실패는 무시).
//  - rev는 단조 증가 카운터 — 폰이 SSE를 놓쳤을 때 GET /api/version(rev)로 따라잡는다.
const sseClients = new Set();
let sseSeq = 0;
let stateRev = 0;
let lastStateChangeAt = new Date().toISOString();
let ssePingTimer = null;
// 25초마다 ': ping' — 중간 프록시·터널이 유휴 연결을 끊지 않게 한다(테스트에서 줄일 수 있다).
const SSE_PING_MS = (() => {
  const n = Number(process.env.STAYOPS_SSE_PING_MS);
  return Number.isFinite(n) && n > 0 ? n : 25000;
})();
function sseWrite(client, chunk) {
  try { client.res.write(chunk); return true; } catch (_) { sseDropClient(client); return false; }
}
function sseDropClient(client) {
  if (!client) return;
  sseClients.delete(client);
  try { client.res.end(); } catch (_) { /* 이미 닫힘 */ }
}
function ssePingAll() {
  const chunk = ': ping\n\n';
  for (const client of [...sseClients]) sseWrite(client, chunk);
}
function ensureSsePing() {
  if (ssePingTimer || !sseClients.size) return;
  ssePingTimer = setInterval(ssePingAll, SSE_PING_MS);
  if (ssePingTimer.unref) ssePingTimer.unref();
}
function sseFrame(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
// 모든 연결에 '상태가 바뀌었다'를 알린다. rev는 연결이 없어도 오른다(재접속한 폰이 차이를 안다).
function broadcastStateChanged(reason) {
  stateRev += 1;
  lastStateChangeAt = new Date().toISOString();
  const payload = sseFrame('state-changed', { type: 'state-changed', rev: stateRev, at: lastStateChangeAt, reason: reason || null });
  for (const client of [...sseClients]) sseWrite(client, payload);
  return stateRev;
}
function sseCloseAll() {
  if (ssePingTimer) { clearInterval(ssePingTimer); ssePingTimer = null; }
  for (const client of [...sseClients]) sseDropClient(client);
  sseClients.clear();
}
function persist() {
  state.bookings = bookings; state.pricingRules = pricingRules;
  state.competitors = competitors;
  state.competitorMeta = competitorMeta;
  // 예약 번호 카운터는 둘 중 큰 값을 쓴다.
  // lib/calsync.js reconcile 이 새 예약을 만들며 state.nextBooking 을 올리는데,
  // 예전엔 여기서 모듈 변수 값으로 덮어써 번호가 되돌아가고 서로 다른 예약이
  // 같은 B0013 같은 번호를 갖는 사고가 있었다(2026-12-12 실제 발생).
  state.nextBooking = Math.max(Number(nextBooking) || 1, Number(state.nextBooking) || 1);
  nextBooking = state.nextBooking;
  state.settings = settings; state.roomControlLog = roomControlLog;
  state.channelControlLog = channelControlLog;
  state.channelBlocks = channelBlocks;
  state.calendarWrites = calendarWrites;
  state.nextCalendarWrite = nextCalendarWrite;
  state.undoHistory = undoHistory;
  state.nextUndo = nextUndo;
  state.memos = memos;
  state.nextMemo = nextMemo;
  state.dayuseQueue = dayuseQueue;
  saveState(STATE_FILE, state);
  // 저장이 끝났으니 다른 화면에 알린다 — SSE가 없거나 실패해도 저장은 그대로 성공이다.
  try { broadcastStateChanged(); } catch (_) { /* 알림 실패는 무시 */ }
}

// ---- 구글 캘린더 일반 일정(예약이 아닌 일정) ---------------------------------
// lib/calevents.js 가 골라 담은 일정을 state.generalEvents 에 저장하고,
// 선택한 날짜에 걸리는 것만 API·화면에 돌려준다.
//  - 예약·연장 표시 일정은 여기에 들어오지 않는다(예약 쪽이 맡는다).
//  - 캘린더 동기화(/api/calendar/sync·/api/calendar/webhook-sync)가 올 때마다 갱신되고,
//    state.json 에 저장되므로 서버를 다시 켜도 마지막으로 읽은 일정이 남는다.
function generalEventStore() {
  const st = state.generalEvents;
  if (!st || typeof st !== 'object' || !Array.isArray(st.events)) return { at: null, window: null, events: [] };
  return st;
}
function generalEventsFor(date) {
  return calevents.eventsOn(generalEventStore().events, date);
}
function saveGeneralEvents(events, win) {
  const store = calevents.mergeStore(generalEventStore(), { events, window: win || null, now: new Date() });
  state.generalEvents = store;
  return store;
}
// 동기화 응답에 넣는 요약 — 저장을 했는지(dryRun)와 관계없이 같은 모양으로 돌려준다.
function generalEventsSummary(events, { dryRun = false, win = null, store = null } = {}) {
  if (dryRun) {
    const preview = calevents.collect(events);
    const kept = generalEventStore();
    return {
      dryRun: true, saved: 0, preview: preview.events.length,
      skipped: preview.skipped, total: kept.events.length, at: kept.at || null,
    };
  }
  const saved = store || saveGeneralEvents(events, win);
  const last = saved.lastSync || {};
  return {
    dryRun: false, saved: last.saved == null ? 0 : last.saved,
    skipped: last.skipped || {}, total: saved.events.length, at: saved.at || null,
  };
}
// 파트너 계정은 응답·로그에 절대 평문으로 나가지 않는다.
// settings를 외부에 줄 때는 비밀번호를 빼고 마스킹된 형태만 준다.
function maskPartnerAccount(acct) {
  if (!acct) return null;
  return { loginId: acct.loginId || '', passwordSet: Boolean(acct.password), passwordMasked: acct.password ? '********' : '', updatedAt: acct.updatedAt || null };
}
function publicSettings() {
  const masked = {};
  for (const [ch, acct] of Object.entries(settings.partnerAccounts || {})) masked[ch] = maskPartnerAccount(acct);
  return { ...settings, partnerAccounts: masked };
}
// 채널 실행 준비 여부 — 비밀번호를 평문으로 저장하지 않아도 실행 큐를 만들 수 있다.
// 준비 근거는 세 가지 중 하나면 충분하다:
//  1) 금콩 브라우저 브리지가 그 채널의 로그인 세션을 들고 있다(hasSession:true).
//     실제 사이트 조작은 브리지가 하므로 서버는 세션 유무만 알면 된다.
//  2) 설정 탭에 저장한 파트너 계정 아이디(loginId). 비밀번호 입력은 선택이다.
//  3) settings.channelAccounts / settings.channels 의 비밀번호가 아닌 식별자
//     (예: 아고다 파트너 ID 84905909, 네이버 bizes 878582, 여기어때 xorud8584).
function nonSecretChannelIdentifier(channelId) {
  for (const table of [settings.channelAccounts, settings.channels]) {
    const raw = table && table[channelId];
    if (!raw) continue;
    const value = typeof raw === 'string'
      ? raw
      : (raw.identifier || raw.partnerId || raw.loginId || raw.accountId || '');
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}
// 채널 로그인 세션의 '지금' 상태 — 오래된 브리지 보고를 사실처럼 쓰지 않는다.
//  ① 실행기가 마지막 sync 에서 확인한 값(live.session, 12시간 이내)을 먼저 본다.
//  ② 그다음 30분 이내 브리지 생존 보고.
//  ③ 둘 다 없으면 null(모름) — 화면은 '확인 필요'로 보여 준다.
const SESSION_FRESH_MS = 30 * 60 * 1000;
const SESSION_TRUST_MS = 12 * 60 * 60 * 1000;
function liveSession(state, channelId, now = Date.now()) {
  const live = (state.channelLive || {})[channelId] || null;
  if (live && live.session && live.session.at) {
    const at = Date.parse(live.session.at);
    if (Number.isFinite(at) && now - at < SESSION_TRUST_MS) {
      return {
        hasSession: live.session.ok === true,
        at: live.session.at,
        source: 'executor',
        // 실패 원인 코드 — 화면이 '비밀번호/2차 인증/봇 차단'을 구분해 보여 준다.
        code: live.session.code || null,
      };
    }
  }
  const b = (state.bridge && state.bridge.channels && state.bridge.channels[channelId]) || null;
  if (b && b.seenAt) {
    const at = Date.parse(b.seenAt);
    if (Number.isFinite(at) && now - at < SESSION_FRESH_MS) {
      return { hasSession: b.hasSession === true, at: b.seenAt, source: 'bridge' };
    }
  }
  return { hasSession: null, at: null, source: null };
}

function channelReadiness(channelId) {
  const acct = (settings.partnerAccounts || {})[channelId] || null;
  const bridgeChannel = (state.bridge && state.bridge.channels && state.bridge.channels[channelId]) || null;
  const bridgeSession = Boolean(bridgeChannel && bridgeChannel.hasSession === true);
  const identifier = (acct && acct.loginId) || nonSecretChannelIdentifier(channelId) || null;
  const source = bridgeSession ? 'bridge-session'
    : ((acct && acct.loginId) ? 'partner-account' : (identifier ? 'channel-identifier' : null));
  return {
    ready: Boolean(bridgeSession || identifier),
    source,
    identifier,
    bridgeSession,
    passwordSet: Boolean(acct && acct.password),
  };
}
const adapters = createAdapters();
// 자동 마감 토글 기본값: 꺼짐. 켜야 15실 도달 시 실제 마감 작업이 큐에 바로 들어간다.
if (settings.autoCloseChannels == null) settings.autoCloseChannels = false;

// 5개 파트너 채널(아고다·여기어때·놀·꿀스테이·네이버) 실행 계획 + 작업 큐.
const channels = require('./lib/channels');
const queue = require('./lib/channels/queue');
// 채널 관리 '한 달 캘린더' — 날짜별·채널별·객실 타입별 판매 설정 저장(lib/channels/calendar.js).
const channelCalendar = require('./lib/channels/calendar');
// 실행기(sync job)가 실제 파트너센터에서 읽어 온 현황 — 몇 개 열려 있는지·얼마인지.
const channelLive = require('./lib/channels/live');
// 채널별 실행 능력(무엇이 자동 반영되는지) — 화면이 '-'로 표시할 근거.
const channelSites = require('./lib/channels/executor/sites');
// 채널 카드 '지금 상태' 문구 — 실행기 코드(session_expired·bad_credentials·bot_challenge…)를
// 한글 원인·다음 행동으로 옮긴다(2026-12-12 태경 님: "무조건 세션 만료로만 뜨지 않게").
const channelStatusText = require('./lib/channels/status-text');
// 자동 세션 유지(keep-alive) — 정상 세션 채널만 주기적으로 sync 해 만료를 막는다.
const channelKeepAlive = require('./lib/channels/keepalive');
// 채널 파트너센터 '직접 로그인' 창(원격 화면 noVNC) — 브리지와 같은 크롬 프로필을 쓴다.
const manualLogin = require('./lib/channels/manual-login');
// 집 PC 원격 CDP 역터널 — 집 PC 에이전트가 아웃바운드 WSS 로 붙어 오면 그 크롬을 쓴다.
const homeAgent = require('./lib/home-agent/hub');
const homeAgentWs = require('./lib/home-agent/ws');
// 프런트 PC '객실 화면 보기' 역터널 — 1번 창(SMP, 보기+터치)·2번 창(CCTV, 읽기 전용).
const frontViewer = require('./lib/front-viewer/hub');
// SMP '일괄처리' 매크로 — 퇴실·공실 / 숙박입실 / 대실입실을 정해진 좌표로 순서대로 클릭한다.
const smpMacroLib = require('./lib/front-viewer/smp-macro');
const BRIDGE_TOKEN = process.env.STAYOPS_BRIDGE_TOKEN || '';

// ---- 직접 로그인(noVNC 원격 화면) ------------------------------------------
// 브리지와 '같은' 크롬 프로필(data/browser/<채널>)에 사장님이 직접 로그인하는 창을 띄운다.
// 창이 열려 있는 동안에는 state.bridgePaused 로 브리지가 새 작업을 claim하지 못하게 한다
// (같은 프로필을 두 크롬이 동시에 쓰면 Chromium 잠금 때문에 깨진다).
function newManualLoginState(extra = {}) {
  return {
    active: false, channelId: null, startedAt: null, pid: null, url: null, endedAt: null,
    // 저장 계정 자동 입력 결과 — 'filled' | 'no_credentials' | 'no_fields' | 'cdp_unavailable' | 'failed' | 'skipped'
    autofill: null, autofillNote: null,
    ...extra,
  };
}
if (!state.manualLogin || typeof state.manualLogin !== 'object') state.manualLogin = newManualLoginState();
if (typeof state.bridgePaused !== 'boolean') state.bridgePaused = state.manualLogin.active === true;
const manualLoginManager = manualLogin.createManager({
  dataDir: process.env.STAYOPS_DATA_DIR ? path.resolve(process.env.STAYOPS_DATA_DIR) : path.join(__dirname, 'data'),
  // 테스트·크롬 없는 환경: STAYOPS_MANUAL_LOGIN_FAKE=1 이면 가짜 프로세스로 API만 검증한다.
  //  _FAKE_AUTO_EXIT_MS 는 '창이 스스로 닫힌 경우'를 서버까지 통과시켜 보기 위한 테스트용 값이다.
  spawn: process.env.STAYOPS_MANUAL_LOGIN_FAKE === '1'
    ? manualLogin.createFakeSpawn({ autoExitMs: Number(process.env.STAYOPS_MANUAL_LOGIN_FAKE_AUTO_EXIT_MS || 0) })
    : undefined,
  // 저장 계정 자동 입력 — 기본 켜짐, STAYOPS_MANUAL_LOGIN_AUTOFILL=0 이면 끈다.
  autofill: process.env.STAYOPS_MANUAL_LOGIN_AUTOFILL !== '0',
  // 창이 스스로 닫히면(사장님이 X 를 누름·크롬 종료·pid 사망) 즉시 브리지 일시 중지를 푼다.
  onExit: (info) => onManualLoginExit(info),
  log: (m) => console.log(`[stayops][manual-login]${m}`),
});
// 창이 스스로 닫혔을 때(사장님이 noVNC 안 크롬의 X 를 눌렀거나 크롬이 죽었을 때) **즉시** 브리지를 재개한다.
//  예전에는 [로그인 완료 · 닫기]를 누르지 않으면 state.bridgePaused 가 선 채로 남아
//  채널 조회·새로고침이 영원히 '조회 중…'에 머물렀다(2026-12-12 긴급).
//  state.manualLogin 은 null 대신 '꺼진 객체'로 되돌린다 — 화면·API가 state.manualLogin.autofill 같은
//  필드를 그대로 읽기 때문이다(store.js 도 읽을 때 같은 모양으로 맞춘다).
function onManualLoginExit(info = {}) {
  const saved = state.manualLogin || {};
  const reason = info.reason || 'window_closed';
  const label = manualLogin.LABELS[info.channelId || saved.channelId] || '';
  const note = reason === 'pid_gone'
    ? `${label ? label + ' ' : ''}직접 로그인 창(프로세스)이 이미 종료되어 브리지를 다시 재개했습니다.`
    : `${label ? label + ' ' : ''}직접 로그인 창이 닫혀 브리지를 다시 재개했습니다.`;
  state.manualLogin = newManualLoginState({
    channelId: saved.channelId || info.channelId || null,
    endedAt: info.at || new Date().toISOString(),
    endedReason: reason,
    note,
  });
  state.bridgePaused = false;
  // persist() 가 상태 파일 저장 + SSE(state-changed)를 함께 한다 — 다른 화면이 바로 따라온다.
  persist();
  console.log(`[stayops][manual-login] 창이 스스로 닫혀 자동 해제 (${reason}${info.code != null ? `, code ${info.code}` : ''}) — 브리지 재개`);
}
// 서버를 다시 켰을 때: state.json 의 pid 가 아직 그 채널 프로필의 크롬이면 이어서 관리하고,
// 아니면(창이 이미 닫혔거나 pid 가 재사용됨) 상태를 내려 브리지를 다시 재개한다.
(function reconcileManualLoginAtBoot() {
  const saved = state.manualLogin || {};
  if (!saved.active) return;
  const adopted = manualLoginManager.adopt(saved);
  if (adopted.active) return;
  state.manualLogin = newManualLoginState({
    endedAt: new Date().toISOString(),
    endedReason: adopted.reason || 'gone',
    note: '서버를 다시 켰을 때 직접 로그인 창이 없어 정리했습니다.',
  });
  state.bridgePaused = false;
  persist();
})();
// 상태를 읽을 때 실제 프로세스와 state.json 을 맞춘다 — 창이 스스로 닫혔으면 1회 저장하고 브리지를 재개한다.
//  (브리지가 몇 초마다 이 API 를 읽으므로, 창이 사라지면 브리지도 곧 다시 움직인다.)
function syncManualLogin() {
  const run = manualLoginManager.status(); // status() 가 exit·pid 사망을 스스로 감지해 onExit 로 알린다
  if (run.active) return run;
  const saved = state.manualLogin || {};
  // 저장된 pid 가 이미 죽어 있으면(프로세스 핸들을 잃은 경우·서버 재기동) 그 자리에서 해제한다.
  const savedPidDead = saved.active && saved.pid && !manualLogin.isPidAlive(saved.pid);
  if (saved.active) {
    state.manualLogin = newManualLoginState({
      channelId: saved.channelId || null,
      endedAt: new Date().toISOString(),
      endedReason: savedPidDead ? 'pid_gone' : 'window_closed',
      note: savedPidDead
        ? '직접 로그인 창(프로세스)이 이미 종료되어 브리지를 다시 재개했습니다.'
        : '직접 로그인 창이 닫혀 브리지를 다시 재개했습니다.',
    });
    state.bridgePaused = false;
    persist();
  }
  return run;
}
function manualLoginView(run = null) {
  const r = run || syncManualLogin();
  const active = Boolean(r.active);
  return {
    active,
    channelId: active ? r.channelId : null,
    label: active ? r.label : null,
    url: active ? r.url : null,
    vncUrl: r.vncUrl || manualLogin.VNC_URL,
    startedAt: active ? r.startedAt : null,
    pid: active ? r.pid : null,
    display: r.display || null,
    // 크롬에 넘긴 X 인증 파일 — 화면이 검게 나올 때 원인을 찾는 데 쓴다.
    xauthority: active ? (r.xauthority || null) : null,
    profile: active ? r.profile : null,
    bridgePaused: Boolean(active || state.bridgePaused),
    // 창이 닫힌 이유 — 'user'(사장님이 닫기) | 'window_closed'(X 를 누름·크롬 종료) | 'pid_gone'(프로세스 사망)
    endedAt: active ? null : ((state.manualLogin || {}).endedAt || null),
    endedReason: active ? null : ((state.manualLogin || {}).endedReason || null),
    statusNote: active ? null : ((state.manualLogin || {}).note || null),
    // 저장 계정 자동 입력 결과 — 창이 열린 뒤에도 화면이 그대로 보여 줄 수 있게 state 에도 남긴다.
    autofill: active ? (r.autofill || null) : ((state.manualLogin || {}).autofill || null),
    // 2026-12-12: 화면·API 응답에는 한글 안내만 남긴다(영문 스택·ReferenceError 노출 금지).
    autofillNote: manualLogin.sanitizeNote(
      active ? (r.autofillNote || '') : ((state.manualLogin || {}).autofillNote || ''),
      manualLogin.AUTOFILL_NOTE.failed,
    ) || null,
    lastExit: r.lastExit || null,
  };
}

// ---- 집 PC 원격 CDP 역터널(아웃바운드 WSS) ---------------------------------
//  집 PC 에이전트(agent/home-pc-agent.mjs)가 붙어 있으면, 서버·브리지는 그 크롬의 CDP 를
//  /api/home-agent/json/* · /api/home-agent/devtools/* 로 중계받아 쓴다(집 PC 회선·실제 프로필).
//  토큰(STAYOPS_HOME_AGENT_TOKEN)이 없으면 터널을 열지 않는다 — 공개 중계가 되면 안 된다.
const homeAgentHub = homeAgent.createHub({
  token: process.env.STAYOPS_HOME_AGENT_TOKEN || '',
  // 유휴 연결 감시 주기(기본 25초) — 집 PC 가 절전·네트워크 끊김으로 죽은 연결을 빨리치운다.
  heartbeatMs: Number(process.env.STAYOPS_HOME_AGENT_HEARTBEAT_MS) > 0 ? Number(process.env.STAYOPS_HOME_AGENT_HEARTBEAT_MS) : 25000,
  log: (m) => console.log(`[stayops][home-agent]${m}`),
});
function homeAgentView() {
  const st = homeAgentHub.status();
  return {
    enabled: st.tokenConfigured,
    connected: st.connected,
    connectedAt: st.connectedAt,
    lastSeenAt: st.lastSeenAt,
    agent: st.agent,
    connections: st.connections,
    // 화면 배지 문구 — 설정 화면 채널 영역이 이 값을 그대로 그린다.
    label: st.connected ? '집 PC 연결됨' : '집 PC 끊김',
  };
}
function broadcastHomeAgent() {
  const payload = sseFrame('home-agent', { type: 'home-agent', at: new Date().toISOString(), ...homeAgentView() });
  for (const client of [...sseClients]) sseWrite(client, payload);
}
// 연결·끊김을 화면에 바로 알린다(SSE). 상태 조회 때마다 저장하지 않는다.
homeAgentHub.on('change', () => { try { broadcastHomeAgent(); } catch (_) { /* 알림 실패는 무시 */ } });
// 집 PC 가 돌려준 DevTools 주소를 이 서버의 중계 주소로 바꾼다.
//  ws://127.0.0.1:9222/devtools/browser/abc → /api/home-agent/devtools/browser/abc
function rewriteDevtoolsUrls(bodyText) {
  const text = String(bodyText == null ? '' : bodyText);
  const rewriteOne = (obj) => {
    if (!obj || typeof obj !== 'object') return obj;
    const u = String(obj.webSocketDebuggerUrl || '');
    if (u) {
      const i = u.indexOf('/devtools/');
      obj.webSocketDebuggerUrl = `/api/home-agent${i >= 0 ? u.slice(i) : '/devtools/browser'}`;
    }
    return obj;
  };
  try {
    const json = JSON.parse(text);
    return JSON.stringify(Array.isArray(json) ? json.map(rewriteOne) : rewriteOne(json));
  } catch (_) {
    return text;
  }
}

// ---- 프런트 PC 객실 화면(1번 창)·밝히는 CCTV(2번 창) 역터널 -------------------
//  프런트 PC 의 HaemilViewer.exe 가 붙어 있으면 두 창의 화면을 이 서버가 내보낸다.
//   · /front-viewer/  — 1번 창(SMP 객실 현황판): 보기 + 터치(클릭·더블클릭·스크롤)
//   · /cctv/bright/   — 2번 창(JWC CMS '6-3F' 밝히는 CCTV): 보기 전용(제어는 403)
//  토큰(STAYOPS_FRONT_VIEWER_TOKEN)이 없으면 터널을 열지 않는다 — 공개 중계가 되면 안 된다.
const frontViewerHub = frontViewer.createHub({
  token: process.env.STAYOPS_FRONT_VIEWER_TOKEN || '',
  // 유휴 연결 감시 주기(기본 20초) — 프런트 PC 가 절전·네트워크 끊김으로 죽은 연결을 빨리 치운다.
  heartbeatMs: Number(process.env.STAYOPS_FRONT_VIEWER_HEARTBEAT_MS) > 0 ? Number(process.env.STAYOPS_FRONT_VIEWER_HEARTBEAT_MS) : 20000,
  // 2번 창(밝히는 CCTV) 온디맨드 — 시청자가 0명이 된 뒤 이만큼 기다렸다가도 0명이면 송출을 멈춘다(기본 7초).
  watchGraceMs: Number(process.env.STAYOPS_CCTV_WATCH_GRACE_MS) > 0 ? Number(process.env.STAYOPS_CCTV_WATCH_GRACE_MS) : 7000,
  log: (m) => console.log(`[stayops][front-viewer]${m}`),
});
function frontViewerView() {
  const st = frontViewerHub.status();
  return {
    enabled: st.tokenConfigured,
    connected: st.connected,
    connectedAt: st.connectedAt,
    lastSeenAt: st.lastSeenAt,
    agent: st.agent,
    slots: st.slots,
    // 2번 창 온디맨드 시청 상태 — { slot:'cctv', active, watchers, graceMs }
    watch: st.watch,
    connections: st.connections,
    rejectedFrames: st.rejectedFrames,
    label: st.label,
    paths: { smp: '/front-viewer/', cctv: '/cctv/bright/' },
    note: '1번 창은 보기+터치, 2번 창(밝히는 CCTV)은 보기 전용이며 볼 때만 송출됩니다.',
  };
}
function broadcastFrontViewer() {
  const payload = sseFrame('front-viewer', { type: 'front-viewer', at: new Date().toISOString(), ...frontViewerView() });
  for (const client of [...sseClients]) sseWrite(client, payload);
}
// 연결·끊김·창 선택을 화면에 바로 알린다(SSE).
frontViewerHub.on('change', () => { try { broadcastFrontViewer(); } catch (_) { /* 알림 실패는 무시 */ } });

// 프런트 PC 1번 창에 순서대로 클릭을 넣는 매크로. 좌표는 lib/front-viewer/smp-macro.js 의
// SMP_MACRO_COORDS 한 곳에 모여 있고, 단계 간격은 STAYOPS_SMP_MACRO_STEP_MS 로 줄일 수 있다(테스트용).
const smpMacro = smpMacroLib.createMacro({
  hub: frontViewerHub,
  stepDelayMs: Number(process.env.STAYOPS_SMP_MACRO_STEP_MS) >= 0 ? Number(process.env.STAYOPS_SMP_MACRO_STEP_MS) : undefined,
  log: (m) => console.log(`[stayops][smp-macro]${m}`),
});

// 실시간 화면 — MJPEG(multipart/x-mixed-replace). 브라우저 <img> 가 그대로 그린다.
const frontViewerStreams = new Set();
const FRONT_VIEWER_BOUNDARY = 'stayopsframe';
function streamFrontViewer(req, res, slotId) {
  res.writeHead(200, {
    'Content-Type': `multipart/x-mixed-replace; boundary=${FRONT_VIEWER_BOUNDARY}`,
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    Pragma: 'no-cache',
    Connection: 'close',
    'X-Accel-Buffering': 'no',
  });
  // 헤더를 바로 내보낸다 — 첫 프레임(최대 유예 7초 뒤)을 기다리는 동안 브라우저가 빈 화면을
  //  '연결 실패'로 보지 않고, 시청 시작 즉시 스트림이 열린 것을 안다.
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const writeFrame = (jpeg) => {
    if (!jpeg || res.writableEnded || res.destroyed) return;
    try {
      res.write(`--${FRONT_VIEWER_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
      res.write(jpeg);
      res.write('\r\n');
    } catch (_) { /* 끊긴 연결 */ }
  };
  const onFrame = (f) => { if (f.slot === slotId) writeFrame(f.jpeg); };
  frontViewerHub.on('frame', onFrame);
  const entry = { res, onFrame, slot: slotId };
  frontViewerStreams.add(entry);
  // 2번 창은 이 스트림이 열려 있는 동안만 송출된다(시청자 수 = 열린 스트림 수).
  frontViewerHub.watchStreamOpen(slotId);
  const current = frontViewerHub.snapshot(slotId);
  if (current) writeFrame(current.jpeg);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    frontViewerHub.removeListener('frame', onFrame);
    frontViewerStreams.delete(entry);
    frontViewerHub.watchStreamClose(slotId);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

// ---- Helpers ---------------------------------------------------------------
// 날짜 계산은 lib/dates.js로 통일한다(로컬 성분 기반, KST 안전).
const D = require('./lib/dates');
const d = D.parseYmd;
const fmt = D.fmt;
// 영업일 기준일 — 자정이 아니라 매일 11:00 KST에 날짜가 넘어간다(public/business-day.js).
const businessToday = D.businessToday;
const nights = D.nights;
// 미배정 집계는 "아직 지나지 않은" 건만 센다 — 10/26 김하슬린·11/02 이성우처럼 이미 끝난
// 미배정이 건수·팝업·달력에 계속 남았다(태경님 2026-12-15). 판정은 public/unassigned-filter.js isPast.
function unassignedLive(today) {
  const t = today || businessToday();
  return bookings.filter(b => b.status === 'confirmed' && b.assignment === 'unassigned'
    && !unassignedFilter.isPast(b, t));
}

// ---- 자동 세션 유지(keep-alive) ---------------------------------------------
// 2026-12-12 태경 님 #7: 파트너센터 세션이 몇 시간 쓰지 않으면 만료된다. 정상 세션인 채널만
// 주기적으로 가벼운 sync(현황 읽기)를 넣어 세션을 따뜻하게 유지한다.
// 2026-12-19: 기본 주기 40분(30~45분 대역) · 쓰기 작업 대기 중이면 비켜 줌(write_queued) ·
//            채널별 건강 상태(health)를 POST/GET /api/channels/keepalive 로 내려준다.
//  · 이미 정상(hasSession:true 또는 status 'live')인 채널만 대상 — 모르는 채널을 깨우려 로그인하지 않는다.
//  · 인증·보안 차단(bad_credentials·bot_challenge·otp_required·captcha_required·account_locked 등)은
//    **절대 제외** — 비밀번호를 반복해 넣어 계정을 잠그는 일을 막는다(lib/channels/keepalive.js).
//  · 이미 대기 중인 작업이 있으면 건너뛰고, 최근에 읽은 채널도 건너뛴다.
const channelKeepAliveInfo = { enabled: false, intervalMs: channelKeepAlive.intervalMs(process.env), freshMs: channelKeepAlive.freshMs(process.env), lastRunAt: null, lastRun: null, created: 0, lastSkipped: [], health: null, homeAgentConnected: null };
let channelKeepAliveTimer = null;
const KEEPALIVE_PENDING_STATUSES = ['pending_bridge', 'claimed', 'running', 'needs_approval'];
function runChannelKeepAlive({ now = Date.now(), reason = 'timer', dryRun = false } = {}) {
  const date = businessToday();
  const fresh = channelKeepAlive.freshMs(process.env);
  const interval = channelKeepAlive.intervalMs(process.env);
  const decisions = [];
  const targets = [];
  for (const c of channels.LIST) {
    const entry = (state.channelLive || {})[c.id] || null;
    const view = channelLive.channelView(state, c.id, { date, now });
    const sess = liveSession(state, c.id, now);
    const st = queue.channelStatus(state, c.id, { today: date });
    // 쓰기(close/open·bulk-apply)가 대기 중이면 유지 작업은 비켜 준다(쓰기를 막지 않는다).
    const pendingWriteJobs = (state.channelJobs || []).filter((j) => j.channel === c.id && j.action !== 'sync' && KEEPALIVE_PENDING_STATUSES.includes(j.status)).length;
    // keepalive 가 방금 넣은 sync 작업은 '대기 중'으로 치지 않는다 — 그래야 다음 주기에 또 막히지 않는다.
    const pendingSyncJobs = (state.channelJobs || []).filter((j) => j.channel === c.id && j.action === 'sync' && j.requestedBy !== 'keepalive' && KEEPALIVE_PENDING_STATUSES.includes(j.status)).length;
    const decided = channelKeepAlive.decide({
      channel: c.id, now, entry, session: sess, status: view.status,
      pendingJobs: pendingSyncJobs, pendingWriteJobs,
      errorCode: (sess && sess.code) || channelKeepAlive.errorCodeOf(entry),
      error: view.error || (entry && entry.error) || null,
      intervalMs: interval, freshMs: fresh,
    });
    decisions.push(decided);
    if (decided.run) targets.push(c.id);
  }
  let created = [];
  let skipped = [];
  if (!dryRun && targets.length) {
    // queue.createJobs 는 채널 id 가 아니라 어댑터(lib/channels/<id>.js, plan() 보유)를 받는다.
    const queued = queue.createJobs(state, {
      channels: channels.resolve(targets), action: 'sync', date, approved: true,
      requestedBy: 'keepalive', note: '자동 세션 유지(가벼운 현황 읽기)',
    });
    created = queued.created || [];
    skipped = queued.skipped || [];
    if (created.length) persist();
  }
  const homeAgentConnected = (() => { try { return Boolean(homeAgentHub.status().connected); } catch (_) { return null; } })();
  channelKeepAliveInfo.lastRunAt = new Date(now).toISOString();
  channelKeepAliveInfo.lastRun = reason;
  channelKeepAliveInfo.created = created.length;
  channelKeepAliveInfo.lastSkipped = decisions.filter((x) => !x.run).map((x) => ({ channel: x.channel, reason: x.reason, state: x.state || x.reason, code: x.code || null }));
  channelKeepAliveInfo.homeAgentConnected = homeAgentConnected;
  channelKeepAliveInfo.health = channelKeepAlive.healthOf(decisions, { now, intervalMs: interval, freshMs: fresh, homeAgentConnected });
  return { date, reason, targets, created, skipped, decisions, dryRun, health: channelKeepAliveInfo.health };
}
// 자동 타이머 — 운영(기본 state.json)에서는 켜지고, 테스트처럼 임시 STATE_FILE 이면 꺼진다.
// STAYOPS_KEEPALIVE=1 강제 / =0 정지, 주기는 STAYOPS_KEEPALIVE_MS(기본 40분).
function startChannelKeepAlive() {
  channelKeepAliveInfo.enabled = channelKeepAlive.keepAliveEnabled(process.env);
  channelKeepAliveInfo.intervalMs = channelKeepAlive.intervalMs(process.env);
  channelKeepAliveInfo.freshMs = channelKeepAlive.freshMs(process.env);
  if (!channelKeepAliveInfo.enabled) {
    console.log('[keepalive] 자동 세션 유지 꺼짐(테스트/설정)');
    return null;
  }
  channelKeepAliveTimer = setInterval(() => {
    try {
      const r = runChannelKeepAlive({ reason: 'timer' });
      if (r.created.length) console.log(`[keepalive] 세션 유지 sync ${r.created.length}건: ${r.created.map((j) => j.channel).join(',')}`);
    } catch (err) {
      console.warn('[keepalive] 실패:', (err && err.message) || err);
    }
  }, channelKeepAliveInfo.intervalMs);
  if (channelKeepAliveTimer.unref) channelKeepAliveTimer.unref();
  return channelKeepAliveTimer;
}
// ---- 조기 퇴실([퇴실]) 상태 -------------------------------------------------
// 태경님 요청(2026-12-12): "손님이 오늘 먼저 나간 방은 [퇴실]로 남겨 흐리게 보여 주고,
//  그 방에 새 숙박을 바로 넣을 수 있게 해 줘(위칸 새 숙박 / 아래칸 흐린 퇴실 카드)."
//  - 예약은 status='confirmed' 그대로 두고 checkedOut 플래그만 세운다.
//    (카드·기록·캘린더가 남아 누가 언제 나갔는지 보인다)
//  - 방 점유·충돌·잔여·오버부킹·15실 계산에서는 '자리가 빈 예약'으로 뺀다 —
//    그래야 같은 방에 새 숙박을 바로 배정할 수 있다.
//  - checkIn/checkOut 날짜는 줄이지 않는다(남은 날짜 기록·구글 캘린더 일정은 그대로).
function isCheckedOut(b) { return Boolean(b && b.checkedOut); }
// 그 예약이 아직 방을 차지하고 있나 (확정 + 아직 퇴실하지 않음)
function holdsRoom(b) { return Boolean(b && b.status === 'confirmed' && !b.checkedOut); }
function occupiedOn(roomId, dateStr) {
  return bookings.some(b => b.roomId === roomId && holdsRoom(b) &&
    (b.kind === 'dayuse' ? b.checkIn === dateStr : (b.checkIn <= dateStr && dateStr < b.checkOut)));
}
function remaining(typeId, dateStr) {
  const rooms = CONFIG.rooms.filter(r => !typeId || r.typeId === typeId);
  return rooms.filter(r => !occupiedOn(r.id, dateStr)).length;
}
function isWeekend(dateStr) { const w = d(dateStr).getDay(); return w === 5 || w === 6; } // Fri/Sat
function isWeekday(dateStr) { return !isWeekend(dateStr); }
function findConflict(roomId, checkIn, checkOut, excludeId) {
  // 오버부킹 판정: 숙박(kind='stay')끼리만 충돌로 본다. 대실은 당일 시간대
  // 이용이라 숙박과 겹쳐도 409로 막지 않고, 별도로 overbooked 표시만 한다
  // (숙박끼리 겹치는 경우에만 해당).
  return bookings.find(b => b.roomId === roomId && holdsRoom(b) && b.id !== excludeId &&
    b.kind !== 'dayuse' && b.checkIn < checkOut && checkIn < b.checkOut);
}
// checkIn <= d < checkOut 구간의 날짜 목록 (숙박). 대실은 당일 1개.
const datesInRange = D.datesInRange;
// 지난 날짜의 자동 차단 기록은 active로 남기지 않는다(오늘 화면·배지가 과거 날짜에 물들지 않게).
(function retirePastBlocks() {
  const today = businessToday();
  let changed = false;
  for (const b of channelBlocks) {
    if (b.active && b.date < today) { b.active = false; b.retiredAt = new Date().toISOString(); changed = true; }
  }
  // 지난 날짜에 남은 승인 대기·브리지 대기 작업도 정리한다(오늘 화면에 과거 작업이 쌓이지 않게).
  for (const j of state.channelJobs || []) {
    if (['needs_approval', 'pending_bridge'].includes(j.status) && j.date && j.date < today) {
      j.status = 'expired'; j.note = '지난 날짜 작업 자동 정리'; j.updatedAt = new Date().toISOString(); changed = true;
    }
  }
  if (changed) persist();
})();
// 해당 날짜에 확정된 숙박 예약(미배정 포함, 대실 제외) — 수요 건수 기준.
function bookingsOnDate(dateStr) {
  return bookings.filter(b => holdsRoom(b) && b.kind !== 'dayuse' &&
    b.checkIn <= dateStr && dateStr < b.checkOut);
}
const PARTNER_CHANNELS = ['naver', 'yeogi', 'nol', 'kkulstay', 'agoda'];
// 자동 차단/재오픈: 날짜별 확정 숙박 예약이 15개 이상이면 남은 파트너
// 채널 5곳을 자동 차단하고, 15개 미만으로 줄면(취소·조기 퇴실) 다시 연다.
// state.channelBlocks에 기록해 영속 저장한다. 변경 사항이 있으면
// channelControlLog에도 auto-close/auto-reopen으로 남긴다.
function refreshAutoBlocks(dates) {
  const changes = [];
  const todayStr = businessToday();
  for (const dateStr of [...new Set(dates)]) {
    if (dateStr < todayStr) continue; // 지난 날짜는 채널을 닫을 필요가 없다
    const count = bookingsOnDate(dateStr).length;
    const active = channelBlocks.find(b => b.date === dateStr && b.active);
    if (count >= 15 && !active) {
      const block = { date: dateStr, channels: [...PARTNER_CHANNELS], reason: `예약 ${count}개 (16실 중 ${count}실 사용) — 남은 채널 자동 차단`, at: new Date().toISOString(), auto: true, active: true };
      channelBlocks.push(block);
      channelControlLog.push({ at: block.at, channel: 'all', action: 'auto-close', executor: 'rule-5', dryRun: false, applied: true, note: block.reason });
      // 15실 도달: 파트너 5개 채널 마감 작업을 만든다.
      // autoCloseChannels가 켜져 있으면 바로 pending_bridge(브리지가 실행),
      // 꺼져 있으면 needs_approval(사장 승인 대기)로만 남긴다.
      try {
        queue.createJobs(state, {
          channels: channels.LIST, action: 'close-today', date: dateStr,
          dryRun: false, approved: Boolean(settings.autoCloseChannels),
          requestedBy: 'rule-5', note: block.reason,
        });
      } catch (err) { console.warn('[stayops] 15실 자동 마감 작업 생성 실패:', err.message); }
      changes.push({ date: dateStr, action: 'auto-close', bookingsCount: count, channels: block.channels });
    } else if (count < 15 && active) {
      active.active = false;
      active.reopenedAt = new Date().toISOString();
      channelControlLog.push({ at: active.reopenedAt, channel: 'all', action: 'auto-reopen', executor: 'rule-5', dryRun: false, applied: true, note: `예약 ${count}개로 줄어서 닫혔던 채널 다시 열기` });
      // 태경님 2026-12-12: "1실 열기"를 자동으로 제안하던 작업은 없앴다(화면·작업 목록에 안 뜨게).
      // 채널 열기는 사장이 채널 관리에서 직접 누를 때만 한다.
      changes.push({ date: dateStr, action: 'auto-reopen', bookingsCount: count, channels: active.channels });
    }
  }
  return changes;
}
// 같은 날짜·같은 호실에 숙박이 2건 이상 겹치면 오버부킹.
// 대실과 숙박의 겹침은 오버부킹으로 세지 않는다.
// 추가로, 어떤 날짜의 확정 숙박 예약 건수(미배정 포함)가 16실을
// 넘어가면 그 날짜의 초과분 예약(16번째 이후, 생성 순서 기준)도
// 오버부킹으로 표시한다 — 방이 모자라서 배정할 수 없기 때문이다.
function overbookedIds() {
  const over = new Set();
  const stays = bookings.filter(b => holdsRoom(b) && b.kind !== 'dayuse' && b.roomId);
  for (let i = 0; i < stays.length; i++) {
    for (let j = i + 1; j < stays.length; j++) {
      const a = stays[i], b = stays[j];
      if (a.roomId === b.roomId && a.checkIn < b.checkOut && b.checkIn < a.checkOut) {
        over.add(a.id); over.add(b.id);
      }
    }
  }
  // 날짜별 정원 초과: 16실을 넘는 예약은 초과분만 오버부킹 표시.
  const allStays = bookings.filter(b => holdsRoom(b) && b.kind !== 'dayuse');
  const byDate = new Map();
  for (const b of allStays) {
    for (const dt of datesInRange(b.checkIn, b.checkOut)) {
      if (!byDate.has(dt)) byDate.set(dt, []);
      byDate.get(dt).push(b);
    }
  }
  for (const list of byDate.values()) {
    if (list.length > CONFIG.rooms.length) {
      const sorted = [...list].sort((a, b) => a.id.localeCompare(b.id));
      for (const extra of sorted.slice(CONFIG.rooms.length)) over.add(extra.id);
    }
  }
  return over;
}
function withOverbooked(list) {
  const over = overbookedIds();
  return list.map(b => ({ ...b, overbooked: over.has(b.id) }));
}

// ---- 호실 변경 → 구글 캘린더 제목 쓰기 큐 ----------------------------------
// haemil 서버에는 구글 OAuth가 없다. 여기서는 "어떤 일정(eventId)의 제목을
// 무엇으로 바꿀지"만 큐에 쌓는다. 실제 제목 쓰기는 두 갈래로 처리된다.
//
// 태경님 확정(2026-12-12): 예약 추가·방 배정·방 이동·맞바꾸기·입실 취소·연장·실행취소
// **모두 1분을 기다리지 않고 즉시** 구글 캘린더에 반영한다. 예전의 1분 지연 큐는 없어졌다.
//  - 요청을 처리하는 자리에서 바로 Apps Script 웹앱(lib/calwebhook.js)으로 보내고,
//    응답에 실제 결과(sent / local / pending)를 담아 돌려준다.
//  - 이미 반영된 변경을 실행취소하면 되돌림 쓰기를 새로 넣어 즉시 다시 보낸다.
//  - 웹훅이 없거나 실패한 쓰기는 pending으로 남겨 30분 백업(scripts/stayops)이 마무리한다.
//  - STAYOPS_CAL_DELAY_MS는 테스트 전용 스위치다(운영 기본 0 = 즉시, 값을 주면 그만큼 미룬다).
const CALENDAR_WRITE_KEEP = 300;
const CAL_WEBHOOK = calwebhook.loadConfig({ stateFile: STATE_FILE });
const CAL_WEBHOOK_TIMEOUT_MS = Number(process.env.STAYOPS_CAL_WEBHOOK_TIMEOUT_MS) || calwebhook.DEFAULT_TIMEOUT_MS;
const CAL_WEBHOOK_BUDGET_MS = process.env.STAYOPS_CAL_WEBHOOK_BUDGET_MS === '0'
  ? 0 : (Number(process.env.STAYOPS_CAL_WEBHOOK_BUDGET_MS) || 1200);
// 구글 캘린더 반영 — 기본 0ms(즉시). 테스트만 STAYOPS_CAL_DELAY_MS로 지연을 흉내 낸다.
const CAL_DELAY_MS = (() => {
  const raw = process.env.STAYOPS_CAL_DELAY_MS;
  if (raw == null || raw === '') return 0;
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 0) return n;
  return 0;
})();
// 즉시 모드 — 큐에 쌓지 않고 요청 안에서 바로 보낸다.
const CAL_IMMEDIATE = CAL_DELAY_MS === 0;
// 지연 큐를 훑는 주기 — 짧은 지연(테스트)에서는 그에 맞춰 더 자주 본다.
const CAL_FLUSH_TICK_MS = Math.max(25, Math.min(1000, Number(process.env.STAYOPS_CAL_FLUSH_TICK_MS) || (CAL_DELAY_MS > 0 ? Math.min(1000, Math.max(50, Math.floor(CAL_DELAY_MS / 4))) : 1000)));
// 대실 줄 방 확인 주기(기본 1분) — 영업일 넘김·오늘자 캘린더 일정 유지.
const QUEUE_REFRESH_MS = (() => {
  const n = Number(process.env.STAYOPS_QUEUE_REFRESH_MS);
  return Number.isFinite(n) && n > 0 ? n : 60 * 1000;
})();
const calWebhookInFlight = new Set();
function roomById(id) { return CONFIG.rooms.find(r => r.id === id) || null; }

// ---- 연박 우선 배정 (태경님 확정 스펙) ----------------------------------------
// 2박 이상(연박)은 302·303·305·306·307·308을 우선 쓰고, 그 방이 1박 손님으로
// 막혀 있으면 그 1박 손님을 501~508 빈 방으로 옮긴 뒤 연박을 넣는다.
// 더 길거나 같은 연박이 이미 앉아 있으면 "지정된 연박 배정으로 인해 변경 불가".
const LONG_STAY_PREFERRED = ['R302', 'R303', 'R305', 'R306', 'R307', 'R308'];
const LONG_STAY_FALLBACK = ['R501', 'R502', 'R503', 'R505', 'R506', 'R507', 'R508'];
function stayNights(b) { return b.kind === 'dayuse' ? 0 : nights(b.checkIn, b.checkOut); }
// 요금 입력 정리: 화면에서 "50,000" 처럼 콤마가 섞여 들어와도 숫자 50000으로 저장한다.
function parseWonInput(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : 0;
  const n = Number(String(v).replace(/[,\s원₩]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : 0;
}
// 'YYYY-MM-DD' 이면서 달력에 실제로 있는 날짜인가 (2027-02-31 같은 값을 막는다).
// + 예약 추가가 잘못된 날짜로 캘린더 일정을 만들려다 실패하는 것을 입구에서 막는다.
function isValidYmd(v) {
  const s = String(v == null ? '' : v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}
// 채널 정리 — '직접/전화'(manual)는 폐지(태경님 2026-12-12).
//  - manual·direct·빈 값 → 제목/이름에 '카드'가 있으면 card, 아니면 cash
//  - 그 외(야놀자·여기어때·아고다·꿀스테이·네이버 등)는 그대로 둔다.
function normalizeBookingChannel(channel, ...texts) {
  const c = String(channel == null ? '' : channel).trim();
  if (!c || c === 'manual' || c === 'direct') return channelFromText(texts.filter(Boolean).join(' '));
  return c;
}
// 방이 이 상품 타입을 받을 수 있나 (미니 손님은 디럭스 방에도 들어간다)
function roomAcceptsType(room, typeId) {
  if (!room) return false;
  if (!typeId || !room.typeId) return true;
  if (room.typeId === typeId) return true;
  return typeId === 'MINI' && room.typeId === 'DLX';
}
function overlapsIn(roomId, checkIn, checkOut, excludeId) {
  return bookings.filter(b => holdsRoom(b) && b.roomId === roomId && b.id !== excludeId &&
    b.kind !== 'dayuse' && b.checkIn < checkOut && checkIn < b.checkOut);
}
// targetRoomId부터(있으면) 우선 방 → 대체 방 순으로 살피고, 1박 손님 연쇄 이동 계획까지 만든다.
// 반환: { roomId, moves:[{bookingId, toRoomId}] } 또는 { error, code }
function planMoveInto(b, room, n) {
  if (!room || !roomAcceptsType(room, b.typeId)) return null;
  const hits = overlapsIn(room.id, b.checkIn, b.checkOut, b.id);
  if (!hits.length) return { roomId: room.id, moves: [] };
  if (!hits.every(x => stayNights(x) === 1)) return null; // 1박 손님만 연쇄 이동한다
  const moves = [];
  const used = new Set();
  for (const x of hits) {
    const alt = LONG_STAY_FALLBACK.map(roomById).find(r => r && !used.has(r.id) && r.id !== room.id &&
      roomAcceptsType(r, x.typeId) && !overlapsIn(r.id, x.checkIn, x.checkOut, x.id).length);
    if (!alt) return null;
    used.add(alt.id);
    moves.push({ bookingId: x.id, toRoomId: alt.id, reason: 'long-stay-shift' });
  }
  return { roomId: room.id, moves };
}
// 반환: { roomId, moves:[{bookingId, toRoomId}] } 또는 { error, code }
function planLongStayAssign(b, targetRoomId) {
  const n = stayNights(b);
  if (targetRoomId) {
    const room = roomById(targetRoomId);
    const plan = planMoveInto(b, room, n);
    if (plan) return plan;
    const hits = room ? overlapsIn(room.id, b.checkIn, b.checkOut, b.id) : [];
    if (hits.some(x => stayNights(x) >= n)) return { error: '지정된 연박 배정으로 인해 변경 불가', code: 'long_stay_blocked', blockedRoomId: room.id };
    if (hits.length) return { error: `이미 ${Math.max(...hits.map(stayNights))}박 예약이 있어 옮길 수 없습니다.`, code: 'blocked_by_stay', blockedRoomId: room.id };
    return { error: '이 방에는 배정할 수 없습니다.', code: 'cannot_assign' };
  }
  // 호실 지정 없음 = 자동: 우선 방(302·303·305·306·307·308) → 대체 방(501~508)
  for (const id of [...LONG_STAY_PREFERRED, ...LONG_STAY_FALLBACK]) {
    const plan = planMoveInto(b, roomById(id), n);
    if (plan) return plan;
  }
  return { error: '지정된 연박 배정으로 인해 변경 불가', code: 'long_stay_blocked', blockedRoomId: null };
}
// 호실이 바뀐 예약의 새 제목. 원본 제목의 앞 3자리 호실만 바꾸고
// 손님이 덧붙인 뒷부분("차 3257. 미리주차" 등)은 한 글자도 바꾸지 않는다.
function bookingTitleFor(b, room) {
  return titleForRoom(b, room ? room.number : null);
}
function enqueueCalendarWrite(b, oldSummary, newSummary, reason) {
  if (!b) return null;
  if (oldSummary && newSummary && oldSummary === newSummary) return null; // 바뀐 게 없음
  const scheduledAt = new Date(Date.now() + CAL_DELAY_MS).toISOString();
  const write = {
    id: 'W' + String(nextCalendarWrite++).padStart(4, '0'),
    eventId: b.calendarEventId || null,
    bookingId: b.id,
    roomId: b.roomId || null,
    date: b.checkIn || null,
    oldSummary: oldSummary || null,
    newSummary: newSummary || null,
    reason: reason || 'assign-room',
    // 즉시 반영이 기본 — scheduledAt은 기록용(테스트에서 지연을 흉내 낼 때만 미래가 된다).
    status: 'delayed',
    scheduledAt: scheduledAt,
    delayMs: CAL_DELAY_MS,
    attempts: 0,
    createdAt: new Date().toISOString(),
    completedAt: null,
    note: b.calendarEventId ? null : '캘린더 이벤트 연결 없음(수기 예약) — 제목만 로컬에 반영',
  };
  calendarWrites.push(write);
  if (calendarWrites.length > CALENDAR_WRITE_KEEP) calendarWrites.splice(0, calendarWrites.length - CALENDAR_WRITE_KEEP);
  // 아직 캘린더 일정이 없는 예약(수기 추가)이면, 대기 중인 '일정 만들기' 쓰기의 제목도
  // 지금 제목으로 맞춰 둔다 — 30분 백업이 옛 제목(옛 호실)으로 일정을 만들지 않게.
  if (!b.calendarEventId) {
    for (const cw of calendarWrites) {
      if (cw.kind !== 'create' || cw.bookingId !== b.id) continue;
      if (cw.status !== 'pending' && cw.status !== 'delayed') continue;
      cw.summary = newSummary;
      cw.newSummary = newSummary;
      cw.roomId = b.roomId || null;
      cw.titleUpdatedAt = new Date().toISOString();
    }
  }
  return write;
}
function pendingCalendarWrites() { return calendarWrites.filter(w => w.status === 'pending'); }

// ---- 미배정 예약 삭제 → 구글 캘린더 일정 지우기 (태경님 2026-12-12) ----------
// 휴지통으로 미배정 예약을 지울 때, 그 예약이 연결된 구글 캘린더 일정(eventId)도 지운다.
//  - 일정을 그대로 두면 캘린더 → StayOps 동기화(lib/calsync)가 그 일정을 보고
//    지운 예약을 다시 만들어 버린다(실제로 취소했는데 캘린더에 살아 있으면 되살아남).
//  - 요청은 Apps Script의 deleteExtension(action)을 그대로 쓴다 — 이미 배포된 웹앱도
//    eventId만 주면 그 일정을 지우기 때문에 새 배포 없이 바로 동작한다.
function enqueueBookingDeleteWrite(b, reason) {
  if (!b || !b.calendarEventId) return null;
  const scheduledAt = new Date(Date.now() + CAL_DELAY_MS).toISOString();
  const write = {
    id: 'W' + String(nextCalendarWrite++).padStart(4, '0'),
    kind: 'delete',
    action: 'delete',
    eventId: String(b.calendarEventId),
    bookingId: b.id,
    roomId: b.roomId || null,
    date: b.checkIn || null,
    oldSummary: b.calendarTitle || null,
    newSummary: null,
    reason: reason || 'unassigned-delete',
    status: 'delayed',
    scheduledAt: scheduledAt,
    delayMs: CAL_DELAY_MS,
    attempts: 0,
    createdAt: new Date().toISOString(),
    completedAt: null,
    note: null,
  };
  calendarWrites.push(write);
  if (calendarWrites.length > CALENDAR_WRITE_KEEP) calendarWrites.splice(0, calendarWrites.length - CALENDAR_WRITE_KEEP);
  return write;
}

// ---- '+ 예약 추가' 수기 예약 → 구글 캘린더에 새 일정 만들기 (태경님 2026-12-12) ----
// 예약을 저장하는 자리에서 Apps Script `create` 요청을 보내 해밀스테이 캘린더에
// 종일 일정을 만들고, 돌려받은 eventId를 예약의 calendarEventId에 바로 저장한다.
//  - 제목은 해밀스테이 제목 포맷 그대로(lib/calendar.js buildCalendarTitle) —
//    "306디럭스-황선민(현)도" / 호실이 없으면 "디럭스-김손님(카)".
//  - 날짜는 체크인~체크아웃(대실은 체크인 하루).
//  - 웹훅이 없거나 실패하면 pending으로 남아 30분 백업이 마무리한다.
function calendarWriteNeedsRemote(w) {
  if (!w) return false;
  return Boolean(w.eventId) || w.kind === 'extension' || w.kind === 'create';
}
// 큐 항목 하나의 실제 결과 — 응답의 status로 쓴다.
//   sent(보냄) / local(보낼 일정 없이 로컬만) / pending(백업 대기) / delayed(테스트 지연) / none
function calendarWriteStatus(w) {
  if (!w || w.status === 'cancelled') return 'none';
  const remote = calendarWriteNeedsRemote(w);
  if (w.status === 'done' || w.status === 'sending') {
    if (!remote) return 'local';
    return CAL_IMMEDIATE ? 'sent' : 'done';
  }
  if (w.status === 'pending' || w.status === 'failed') return 'pending';
  return remote ? 'delayed' : 'local';
}
// 즉시 모드에서 큐에 새로 넣은 쓰기를 지금 바로 내보낸다.
// 지연 모드(테스트)에서는 아무 일도 하지 않는다 — 서버 타이머가 due가 되면 보낸다.
async function flushWritesNow(writes) {
  if (!CAL_IMMEDIATE) return false;
  const ids = new Set((Array.isArray(writes) ? writes : [writes]).filter(Boolean).map(w => w && w.id).filter(Boolean));
  if (!ids.size) return false;
  const due = calendarWrites.filter(w => ids.has(w.id) && w.status === 'delayed');
  if (!due.length) return false;
  await flushDueCalendarWrites();
  return true;
}
// 응답에 붙이는 사람 말 문장.
function calendarNoteFor(w, what) {
  const st = calendarWriteStatus(w);
  if (st === 'none') return what ? `${what} 캘린더에 바뀐 것이 없습니다.` : '캘린더에 바뀐 것이 없습니다.';
  if (st === 'sent') return what
    ? `구글 캘린더에 즉시 반영했습니다(${what}). 실행취소하면 바로 되돌립니다.`
    : '구글 캘린더에 즉시 반영했습니다. 실행취소하면 바로 되돌립니다.';
  if (st === 'local') return what
    ? `${what} 캘린더 일정 연결이 없어 로컬 제목만 바꿨습니다.`
    : '캘린더 일정 연결이 없어 로컬 제목만 바꿨습니다.';
  if (st === 'pending') return '구글 캘린더 반영을 기다리는 중입니다 — 30분 백업이 마무리합니다.';
  return `${Math.round(CAL_DELAY_MS / 1000)}초 뒤 구글 캘린더에 반영합니다.`;
}
function enqueueCalendarCreate(b, summary) {
  if (!b || !summary) return null;
  const date = isoDay(b.checkIn);
  if (!date) return null;
  const endDate = b.kind === 'dayuse' ? addDaysStr(date, 1) : (isoDay(b.checkOut) || addDaysStr(date, 1));
  const write = {
    id: 'W' + String(nextCalendarWrite++).padStart(4, '0'),
    kind: 'create',
    action: 'create',
    eventId: null,
    bookingId: b.id,
    roomId: b.roomId || null,
    date,
    endDate,
    summary,
    // 기존 화면·백업이 쓰는 필드도 맞춰 둔다.
    oldSummary: null,
    newSummary: summary,
    marker: `[STAYOPS_BOOKING:${b.id}]`,
    description: `[STAYOPS_BOOKING:${b.id}]`,
    reason: 'booking-create',
    status: 'delayed',
    scheduledAt: new Date(Date.now() + CAL_DELAY_MS).toISOString(),
    delayMs: CAL_DELAY_MS,
    attempts: 0,
    createdAt: new Date().toISOString(),
    completedAt: null,
    note: null,
  };
  calendarWrites.push(write);
  if (calendarWrites.length > CALENDAR_WRITE_KEEP) calendarWrites.splice(0, calendarWrites.length - CALENDAR_WRITE_KEEP);
  return write;
}
// Apps Script(또는 백업)가 만든 일정의 eventId를 예약에 붙인다.
function applyCreateWriteResult(b, w, data, at) {
  if (!b || !w) return;
  const when = at || new Date().toISOString();
  const id = data && (data.eventId || (data.event && data.event.id));
  if (id) b.calendarEventId = String(id);
  b.calendarTitle = w.summary || b.calendarTitle || null;
  b.calendarCreatedAt = when;
  b.calendarCreatedBy = 'stayops';
  // 일정이 생겼으니 '캘린더에서 사라짐' 누락 카운터도 지운다.
  delete b.calendarMissCount;
  delete b.calendarMissAt;
  delete b.calendarHoldReason;
}

// ---- 호실 연장 → 구글 캘린더 '노란색' 일정 ----------------------------------
// 태경님 요구(2026-12-11, #39102): 호실 연장을 저장하면
//   "301호 연장 1시간 30분 결제필요" / "305호 연장 3시간 결제완료"
// 가 구글 캘린더에 **노란색**으로 적혀야 한다.
//  - 색: 실제 '해밀스테이' 캘린더의 기존 연장 일정(6/28 "306-1:30 연장",
//    8/16 "501연장-1시간 연장, 결제완료", 11/1 "508연장-1만 연장완료",
//    12/12 "306이다영(이른입실)14시 2만 결재요망")이 모두 colorId 5(Banana=노란색)라
//    같은 색으로 맞춘다.
//  - 날짜: 그 예약의 입실일(checkIn) 종일 일정. {date:'YYYY-MM-DD'}를 보내면 그 날로 적는다
//    (태경님 2026-12-12: 금요일 입실 1박 연장은 토요일이 아니라 금요일에 적힌다).
//  - 예약과 섞이지 않게 설명에 [STAYOPS_EXT:<bookingId>] 표식을 남긴다(Apps Script가 찾는 열쇠).
//  - 예약이 호실을 옮기면 연장 일정 제목도 새 호실로 다시 쓴다.
//  - 실행취소: 아직 안 보낸 쓰기는 취소(cancelled), 이미 반영된 쓰기는 되돌림 쓰기를 새로 넣는다.
const EXTENSION_COLOR_ID = '5';
const EXTENSION_COLOR_NAME = '노란색';
function extensionMarker(bookingId) { return `[STAYOPS_EXT:${bookingId}]`; }
function isoDay(v) {
  const s = String(v == null ? '' : v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}
// 연장 일정 날짜 = **체크아웃 당일(checkOut)** — 연장이 실제로 일어나는 다음 날 영업일.
// 태경님 정정(2026-12-13): "토요일에 숙박한 사람이 연장하면 토요일(입실일)이 아니라
//   다음 날(체크아웃 당일, 일요일)에 연장을 적어" — 2026-12-12에 입실일 기준으로 바꿌던 것을 되돌린다.
//  - ext.date로 화면이 보낸 날(화면은 체크아웃 당일을 보낸다)이 있으면 그 날짜가 가장 우선이다.
//  - 이미 만들어 둔 일정이 있으면 그 일정이 실제로 적힌 날(calendarDate)을 그대로 쓴다
//    — 예전 입실일 기준으로 만들어진 연장도 그 자리에서 고치고 지울 수 있다.
function extensionDateFor(b, ext) {
  const explicit = isoDay(ext && ext.date);
  if (explicit) return explicit;
  if (!b) return null;
  // 저장된 예전 날짜(calendarDate)는 새 날짜를 정하는 데 쓰지 않는다 — 예전 규칙(입실일)로
  // 적힌 연장도 다시 저장하면 체크아웃 당일로 바로잡힌다(태경님 2026-12-13, B0148).
  return isoDay(b.checkOut) || isoDay(b.checkIn) || null;
}
// 지금 구글 캘린더에 그 연장 일정이 **실제로 적혀 있는 날** — 취소·삭제할 때 그 자리를 찾는다.
//   (저장된 calendarDate 우선 · 없으면 체크아웃 당일)
function extensionEventDateFor(b, ext) {
  const explicit = isoDay(ext && ext.date);
  if (explicit) return explicit;
  const stored = isoDay(ext && ext.calendarDate);
  if (stored) return stored;
  if (!b) return null;
  return isoDay(b.checkOut) || isoDay(b.checkIn) || null;
}
function extensionPaymentText(payment) { return payment === 'paid' ? '결제완료' : '결제필요'; }
// "301호 연장 1시간 30분 결제필요"
function extensionCalendarTitle(b, room, ext) {
  if (!ext || !ext.minutes) return null;
  const number = (room && room.number) || String((b && b.roomId) || '').replace(/^R/, '');
  if (!number) return null;
  return `${number}호 연장 ${extensionLabel(ext.minutes)} ${extensionPaymentText(ext.payment)}`;
}
function enqueueExtensionWrite(b, { action = 'upsert', summary = null, date = null, oldSummary = null, prev = null, reason = 'extension', eventId = null } = {}) {
  if (!b) return null;
  if (action !== 'delete' && oldSummary && summary && oldSummary === summary && (!prev || !prev.date || prev.date === date)) return null;
  const scheduledAt = new Date(Date.now() + CAL_DELAY_MS).toISOString();
  const write = {
    id: 'W' + String(nextCalendarWrite++).padStart(4, '0'),
    kind: 'extension',
    action: action === 'delete' ? 'delete' : 'upsert',
    eventId: eventId || (b.extension && b.extension.calendarEventId) || null,
    bookingId: b.id,
    roomId: b.roomId || null,
    date: date || null,
    summary: summary || null,
    // 기존 큐 화면(/api/calendar/writes)과 30분 백업이 같은 필드를 쓰도록 맞춘다.
    oldSummary: oldSummary || null,
    newSummary: summary || null,
    colorId: EXTENSION_COLOR_ID,
    marker: extensionMarker(b.id),
    // 실행취소가 이미 반영된 쓰기를 되돌릴 때 필요한 이전 상태
    prev: prev || null,
    reason: reason || 'extension',
    status: 'delayed',
    scheduledAt: scheduledAt,
    delayMs: CAL_DELAY_MS,
    attempts: 0,
    createdAt: new Date().toISOString(),
    completedAt: null,
    note: null,
  };
  calendarWrites.push(write);
  if (calendarWrites.length > CALENDAR_WRITE_KEEP) calendarWrites.splice(0, calendarWrites.length - CALENDAR_WRITE_KEEP);
  return write;
}
// 호실 배정·이동·맞바꾸기로 호실이 바뀐 예약의 연장 일정 제목을 새 호실로 다시 쓴다.
// 바뀐 게 없으면 큐에 넣지 않는다(null).
function refreshExtensionWrite(b, reason) {
  if (!b || !b.extension || !b.extension.minutes) return null;
  const room = roomById(b.roomId);
  const title = extensionCalendarTitle(b, room, b.extension);
  const date = extensionEventDateFor(b, b.extension);
  const prevTitle = b.extension.calendarTitle || null;
  const prevDate = b.extension.calendarDate || null;
  if (title && prevTitle === title && date === prevDate) return null;
  const prev = { summary: prevTitle, date: prevDate, eventId: b.extension.calendarEventId || null };
  b.extension.calendarTitle = title || null;
  b.extension.calendarDate = date || null;
  return enqueueExtensionWrite(b, { action: 'upsert', summary: title, date, oldSummary: prevTitle, prev, reason: reason || 'assign-room' });
}
// Apps Script(또는 백업)가 돌려준 결과를 예약의 extension에 반영한다.
function applyExtensionWriteResult(b, w, data, at) {
  if (!b || !b.extension || !w) return;
  const when = at || new Date().toISOString();
  if (w.action === 'delete') {
    b.extension.calendarEventId = null;
    b.extension.calendarTitle = null;
    b.extension.calendarDate = null;
    b.extension.calendarDeletedAt = when;
    return;
  }
  const newId = data && (data.eventId || (data.event && data.event.id));
  if (newId) b.extension.calendarEventId = String(newId);
  b.extension.calendarTitle = w.summary || null;
  b.extension.calendarDate = w.date || null;
  b.extension.calendarColorId = w.colorId || EXTENSION_COLOR_ID;
  b.extension.calendarSyncedAt = when;
}
function delayedCalendarWrites() { return calendarWrites.filter(w => w.status === 'delayed'); }
// 호실 변경이 아직 구글 캘린더에 반영 중이거나 방금 반영된 예약.
// 인바운드(캘린더 → StayOps) 동기화가 구버전 제목을 읽어 로컬 호실을 되돌리는 것을 막는다.
//  - delayed / pending / sending : 1분 지연 큐에서 아직 보내지 않았거나 재시도 중
//  - done 인데 완료 후 유예 시간(기본 10분) 안 : 구글 쪽 읽기가 잠시 늦을 수 있음
const CAL_ROOM_GUARD_MS = (() => {
  const n = Number(process.env.STAYOPS_CAL_ROOM_GUARD_MS);
  return Number.isFinite(n) && n >= 0 ? n : 10 * 60 * 1000;
})();
function protectedRoomBookingIds(now = Date.now()) {
  const set = new Set();
  for (const w of calendarWrites) {
    if (!w || !w.bookingId) continue;
    if (w.status === 'delayed' || w.status === 'pending' || w.status === 'sending') { set.add(String(w.bookingId)); continue; }
    if (w.status === 'done' && w.completedAt) {
      const t = Date.parse(w.completedAt);
      if (Number.isFinite(t) && now - t < CAL_ROOM_GUARD_MS) set.add(String(w.bookingId));
    }
  }
  return set;
}
function dueCalendarWrites(now = Date.now()) {
  return calendarWrites.filter(w => w.status === 'delayed' && (!w.scheduledAt || Date.parse(w.scheduledAt) <= now));
}
// 지연 시간이 지난 쓰기를 실제로 내보낸다.
//  - eventId 없는 수기 예약: 로컬 제목만 바뀐 것이므로 done으로 닫는다.
//  - 웹훅 설정이 없음: pending으로 넘겨 30분 주기 백업(gog)이 처리하게 둔다.
//  - 나머지: Apps Script 웹앱에 POST → {ok:true}면 done, 실패면 pending.
async function flushDueCalendarWrites(now = Date.now()) {
  const due = dueCalendarWrites(now);
  if (!due.length) return [];
  const pushable = [];
  for (const w of due) {
    // 새 예약 일정 만들기·호실 연장 노란 일정: 처음 만들 때는 eventId가 없다. Apps Script가 만들어 준다.
    if (w.kind === 'extension' || w.kind === 'create') {
      if (!CAL_WEBHOOK.enabled) {
        w.status = 'pending';
        w.resultNote = '캘린더 웹훅 없음 — 30분 주기 백업이 반영합니다.';
        continue;
      }
      w.status = 'sending';
      pushable.push(w);
      continue;
    }
    if (!w.eventId) {
      w.status = 'done';
      w.completedAt = new Date().toISOString();
      w.resultNote = '로컬 제목만 반영(캘린더 이벤트 연결 없음)';
      continue;
    }
    if (!CAL_WEBHOOK.enabled) {
      w.status = 'pending';
      w.resultNote = '캘린더 웹훅 없음 — 30분 주기 백업이 반영합니다.';
      continue;
    }
    w.status = 'sending';
    pushable.push(w);
  }
  let results = [];
  if (pushable.length) results = await pushCalendarWrites(pushable);
  persist();
  return results;
}

async function pushCalendarWrites(writes) {
  const list = (Array.isArray(writes) ? writes : [writes])
    .filter(w => w && (w.status === 'pending' || w.status === 'delayed' || w.status === 'sending') && (w.eventId || w.kind === 'extension' || w.kind === 'create') && !calWebhookInFlight.has(w.id));
  if (!list.length || !CAL_WEBHOOK.enabled) return [];
  for (const w of list) calWebhookInFlight.add(w.id);
  try {
    const results = await Promise.all(list.map(async (w) => {
      const r = await calwebhook.pushWrite(CAL_WEBHOOK, w, { timeoutMs: CAL_WEBHOOK_TIMEOUT_MS });
      w.attempts = Number(w.attempts || 0) + 1;
      w.lastAttemptAt = new Date().toISOString();
      w.transport = 'apps-script';
      const newId = r.data && (r.data.eventId || (r.data.event && r.data.event.id));
      // 새 일정을 만들었다는데 eventId를 안 돌려주면(옛 Apps Script) 만들어진 것을 장담할 수 없다
      // → 성공으로 닫지 않고 pending으로 남겨 30분 백업이 마무리한다.
      if (r.ok && w.kind === 'create' && !newId) {
        w.lastError = 'no_event_id';
        if (w.status !== 'cancelled') w.status = 'pending';
        w.note = '새 일정 응답에 eventId가 없어 30분 백업이 마무리합니다.';
        return { writeId: w.id, ok: false, status: r.status == null ? null : r.status, error: 'no_event_id' };
      }
      if (r.ok) {
        w.status = 'done';
        w.completedAt = new Date().toISOString();
        w.resultNote = 'apps-script-realtime';
        const b = bookings.find(x => x.id === w.bookingId);
        if (r.data && r.data.eventId) w.eventId = String(r.data.eventId);
        if (w.kind === 'extension') {
          applyExtensionWriteResult(b, w, r.data, w.completedAt);
        } else if (w.kind === 'create') {
          applyCreateWriteResult(b, w, r.data, w.completedAt);
        } else if (b) { b.calendarTitleSyncedAt = w.completedAt; b.calendarTitleSynced = w.newSummary || null; }
      } else {
        w.lastError = String(r.error || 'unknown').slice(0, 300);
        if (w.status !== 'cancelled') w.status = 'pending';
        if (w.note == null) w.note = '지연 반영 실패 — 30분 백업이 처리합니다.';
      }
      return { writeId: w.id, ok: Boolean(r.ok), status: r.status == null ? null : r.status, error: r.ok ? null : (r.error || null) };
    }));
    persist();
    return results;
  } finally {
    for (const w of list) calWebhookInFlight.delete(w.id);
  }
}

// ---- 대실 줄 방 (태경님 2026-12-16) ------------------------------------------
// 지시(3-1·3-2·3-3):
//  ① 줄 방을 정해 두면 새로 들어오거나 미배정·아직 입실 전인 대실을 그 방으로 먼저 넣는다.
//     (판단 규칙은 lib/dayuse-queue.js 한 곳 — 서버·화면·테스트가 같은 규칙을 쓴다)
//  ② 방 안에 대실과 같은 색으로 '대실 줄 방'을 크게 보여 주고,
//     대실이 실제로 들어가거나 숙박이 배정된 채 영업일이 지나면 표시가 사라진다.
//     대실 없이 비어 있으면 하루가 지나도 유지된다.
//  ③ 해밀스테이 캘린더에도 그 영업일 날짜에 '302호 대실 줄 방' 종일 일정을 매일 적고,
//     표시가 사라지면 아직 지나지 않은(오늘자) 일정을 지운다.
//
// 캘린더 쓰기는 **연장 노란 일정과 같은 통로(kind:'extension')**를 쓴다 —
// Apps Script의 upsertExtension/deleteExtension이 표식(key)·날짜로 만들고 지우며,
// 30분 백업 스크립트도 이미 이 통로를 처리한다(새 배포 없이 바로 동작).
// 표식 열쇠는 예약ID가 아니라 줄 방 열쇠(DAYUSEQUEUE-R302)라 예약·연장 일정과 섞이지 않는다.
const QUEUE_COLOR_ID = '9';            // Google 색 9 = Blueberry(대실 블록 색과 맞춘 파랑)
function queueTitleOf(roomId) { return dayuseQueueLib.queueTitle(roomId, CONFIG.rooms); }
function queueOf(roomId) { return dayuseQueue.find(e => e && e.roomId === roomId) || null; }
// 그 줄 방이 '이 날짜'에 쓸 캘린더 일정 쓰기를 큐에 넣는다(upsert/delete).
function enqueueQueueCalendarWrite(entry, { action = 'upsert', date, eventId = null, reason = 'dayuse-queue' } = {}) {
  if (!entry || !entry.roomId || !isValidYmd(date)) return null;
  const summary = queueTitleOf(entry.roomId);
  const deleteMode = action === 'delete';
  const write = {
    id: 'W' + String(nextCalendarWrite++).padStart(4, '0'),
    kind: 'extension',
    action: deleteMode ? 'delete' : 'upsert',
    eventId: eventId || null,
    // 연장 통로의 'key' 자리 — 예약ID 대신 줄 방 열쇠를 쓴다(표식 [STAYOPS_EXT:DAYUSEQUEUE-R302])
    bookingId: dayuseQueueLib.queueKey(entry.roomId),
    roomId: entry.roomId,
    date,
    summary: deleteMode ? null : summary,
    oldSummary: deleteMode ? summary : null,
    newSummary: deleteMode ? null : summary,
    colorId: QUEUE_COLOR_ID,
    reason: reason || 'dayuse-queue',
    status: 'delayed',
    scheduledAt: new Date(Date.now() + CAL_DELAY_MS).toISOString(),
    delayMs: CAL_DELAY_MS,
    attempts: 0,
    createdAt: new Date().toISOString(),
    completedAt: null,
    note: '대실 줄 방 표시 일정',
  };
  calendarWrites.push(write);
  if (calendarWrites.length > CALENDAR_WRITE_KEEP) calendarWrites.splice(0, calendarWrites.length - CALENDAR_WRITE_KEEP);
  return write;
}
// 오늘(영업일) 날짜의 '000호 대실 줄 방' 일정이 아직 없으면 만든다.
// 이미 만들어 두었거나(발송 대기 포함) 보냈으면 다시 만들지 않는다.
async function ensureQueueCalendarEvent(entry, today, { flush = true } = {}) {
  if (!entry || !entry.roomId || !isValidYmd(today)) return null;
  if (!entry.calendar || typeof entry.calendar !== 'object') entry.calendar = {};
  const cur = entry.calendar[today];
  if (cur && !cur.deletedAt && (cur.eventId || cur.writeId)) return null;
  const write = enqueueQueueCalendarWrite(entry, { action: 'upsert', date: today });
  if (!write) return null;
  entry.calendar[today] = {
    writeId: write.id, eventId: null, summary: queueTitleOf(entry.roomId),
    at: new Date().toISOString(), status: write.status,
  };
  if (flush) await flushWritesNow([write]);
  entry.calendar[today].eventId = write.eventId || null;
  entry.calendar[today].status = write.status;
  dayuseQueueLib.pruneCalendar(entry, { today });
  return write;
}
// 그 줄 방의 오늘 이후(아직 지나지 않은) 일정을 지운다.
//  - 아직 안 보낸 '만들기' 쓰기는 취소만 한다(일정이 생기지 않게).
//  - 이미 반영된 것·결과를 모르는 것은 Apps Script에 지우기 요청을 보낸다.
async function deleteQueueCalendarEvents(entry, { today, flush = true } = {}) {
  if (!entry || !entry.calendar || typeof entry.calendar !== 'object') return [];
  const writes = [];
  for (const date of Object.keys(entry.calendar)) {
    if (today && date < today) continue;         // 지난 날짜 일정은 기록으로 남긴다
    const cur = entry.calendar[date];
    if (!cur || cur.deletedAt) continue;
    if (cur.writeId) {
      const pendingWrite = calendarWrites.find(w => w && w.id === cur.writeId);
      if (pendingWrite && pendingWrite.status === 'delayed') {
        pendingWrite.status = 'cancelled';
        pendingWrite.cancelledAt = new Date().toISOString();
        pendingWrite.resultNote = 'superseded(대실 줄 방 해제)';
        cur.deletedAt = new Date().toISOString();
        cur.status = 'deleted';
        continue;
      }
    }
    const w = enqueueQueueCalendarWrite(entry, {
      action: 'delete', date, eventId: cur.eventId || null, reason: 'dayuse-queue-release',
    });
    if (w) writes.push(w);
    cur.deletedAt = new Date().toISOString();
    cur.status = 'deleted';
  }
  if (flush && writes.length) await flushWritesNow(writes);
  return writes;
}
// 줄 방 상태를 지금 상태에 맞춘다 — 지정·해제·새 대실·캘린더 동기화·영업일 넘김 뒤에 부른다.
//   1) 살아 있지 않아야 하는 줄 방(대실이 들어감 / 숙박 채로 하루 지남)을 정리하고 일정을 지운다
//   2) 아직 입실 전인 대실을 줄 방으로 옮긴다(순서: lib/dayuse-queue.js)
//   3) 옮겨서 자리가 찬 줄 방은 실제 대실로 대체되어 사라진다
//   4) 남은 줄 방은 오늘 날짜 일정을 만든다(하루가 지나면 새 날짜 일정이 매일 생긴다)
async function refreshDayuseQueue({ now = new Date(), reason = 'refresh', forceIds = [] } = {}) {
  const today = businessToday(now);
  const nowMinutes = businessDay.nowMinutes(now);
  const out = { reason, today, removed: [], moves: [], calendar: [], open: [], changed: false };
  const rm = async (removed) => {
    for (const r of removed) {
      const entry = queueOf(r.roomId);
      if (!entry) continue;
      await deleteQueueCalendarEvents(entry, { today });
      dayuseQueue = dayuseQueue.filter(e => e !== entry);
      out.changed = true;
    }
    out.removed.push(...removed.map(r => ({ ...r, title: queueTitleOf(r.roomId) })));
  };
  // 1) 생명주기 — 없어져야 하는 줄 방 정리
  const ev = dayuseQueueLib.evaluate(dayuseQueue, { bookings, today });
  if (ev.removed.length) await rm(ev.removed);
  // 2) 대실 우선 배정/이동
  const plan = dayuseQueueLib.plan({ entries: dayuseQueue, bookings, rooms: CONFIG.rooms, today, nowMinutes, forceIds });
  if (plan.moves.length) {
    const undoBefore = newUndoCollector();
    const writeIds = [];
    for (const mv of plan.moves) {
      const b = bookings.find(x => x.id === mv.bookingId);
      const to = roomById(mv.toRoomId);
      if (!b || !to) continue;
      undoBefore.snap(b);
      const oldTitle = b.calendarTitle || null;
      b.roomId = to.id;
      b.assignment = 'assigned';
      // '줄 방이 옮겨 놓은 손님' 표시 — 다음에 다른 줄 방을 지정해도 이 방에 그대로 둔다.
      b.queuedRoomId = to.id;
      b.queuedAt = new Date().toISOString();
      b.calendarTitle = titleForRoom(b, to.number);
      const w = enqueueCalendarWrite(b, oldTitle, b.calendarTitle, 'dayuse-queue');
      if (w) writeIds.push(w.id);
      out.moves.push({
        bookingId: b.id, guestName: b.guestName || null, fromRoomId: mv.fromRoomId || null,
        toRoomId: to.id, roomNumber: to.number, calendarTitle: b.calendarTitle,
      });
    }
    if (out.moves.length) {
      const summary = out.moves.length === 1
        ? `${out.moves[0].roomNumber}호 대실 줄 방 배정(${out.moves[0].guestName || ''})`.trim()
        : `대실 줄 방 ${out.moves.length}건 배정(${out.moves.map(m => `${m.guestName || m.bookingId}→${m.roomNumber}호`).join(', ')})`;
      pushUndoEntry('dayuse-queue', summary, undoBefore.list, writeIds);
      out.changed = true;
      await flushWritesNow(writeIds.map(id => calendarWrites.find(w => w && w.id === id)));
    }
  }
  // 3) 방금 대실이 들어간 줄 방은 실제 대실로 대체 — 표시를 없앤다(3-1: 겹쳐 들어가지 않게)
  const ev2 = dayuseQueueLib.evaluate(dayuseQueue, { bookings, today });
  if (ev2.removed.length) await rm(ev2.removed);
  // 4) 남은 줄 방 — 오늘 날짜 일정이 없으면 만든다(매일 새 영업일마다 다시 적힌다)
  for (const entry of dayuseQueue) {
    const w = await ensureQueueCalendarEvent(entry, today);
    if (w) {
      out.changed = true;
      out.calendar.push({ roomId: entry.roomId, title: queueTitleOf(entry.roomId), date: today, writeId: w.id, eventId: w.eventId || null, status: w.status });
    }
  }
  out.open = dayuseQueue.map(e => e.roomId);
  out.queue = dayuseQueueLib.view(dayuseQueue, { rooms: CONFIG.rooms, today });
  if (out.changed) persist();
  return out;
}

// ---- 실행취소(Undo) 스냅샷 스택 -------------------------------------------
// 방 배정·이동·맞바꾸기·연쇄이동 직전 상태를 쌓아 두고, POST /api/bookings/undo로
// 가장 최근 것 하나를 즉시 되돌린다(여러 번 누르면 차례로 거슬러 올라간다).
//  - 1분 지연 큐에 아직 남아 있는 캘린더 쓰기는 cancelled로 닫아 구글에 안 보낸다.
//  - 이미 반영된 쓰기는 같은 scheduleat로 되돌림 쓰기를 새로 넣어 1분 뒤 원위치한다.
const UNDO_KEEP = 20;
function snapshotBooking(b) {
  return {
    id: b.id, roomId: b.roomId || null, assignment: b.assignment || null, calendarTitle: b.calendarTitle || null,
    extension: b.extension ? { ...b.extension } : null,
    // 대실 줄 방이 옮겨 놓은 표시도 함께 적어 둔다 — 실행취소로 원위치하면 표시도 사라져야 한다.
    queuedRoomId: b.queuedRoomId || null,
    // 조기 퇴실([퇴실]) 상태도 함께 적어 둔다 — 실행취소로 퇴실 전으로 돌아온다.
    checkedOut: Boolean(b.checkedOut), checkedOutAt: b.checkedOutAt || null, checkedOutDate: b.checkedOutDate || null,
  };
}
function newUndoCollector() {
  const map = new Map();
  return {
    snap(b) { if (b && !map.has(b.id)) map.set(b.id, snapshotBooking(b)); },
    get list() { return [...map.values()]; },
  };
}
function pushUndoEntry(action, summary, before, writeIds) {
  const entry = {
    id: 'U' + String(nextUndo++).padStart(4, '0'),
    action: action || 'assign-room',
    summary: summary || '호실 변경',
    at: new Date().toISOString(),
    bookings: Array.isArray(before) ? before : [],
    calendarWrites: (Array.isArray(writeIds) ? writeIds : []).filter(Boolean),
    // 되돌릴 때 함께 겹쳐 있어도 되는 상대(그때 그 방에 있던 손님) — 미리 적어 둔다.
    stackPartners: {},
  };
  for (const s of entry.bookings) entry.stackPartners[s.id] = stackPartnersOf(s);
  undoHistory.push(entry);
  if (undoHistory.length > UNDO_KEEP) undoHistory.splice(0, undoHistory.length - UNDO_KEEP);
  return entry;
}
// b를 roomId로 되돌릴 때 그 기간에 다른 예약이 이미 있다면 그 예약을 돌려준다.
// 겹침 판정은 overlapsBooking 한 곳(실행취소·쌓기 배정이 같은 기준을 쓴다).
function overlapsBooking(x, b) {
  if (!x || !b) return false;
  const myDay = b.kind === 'dayuse', otherDay = x.kind === 'dayuse';
  if (myDay && otherDay) return x.checkIn === b.checkIn;
  if (myDay) return x.checkIn <= b.checkIn && b.checkIn < x.checkOut;
  if (otherDay) return typeof x.checkIn === 'string' && b.checkIn <= x.checkIn && x.checkIn < b.checkOut;
  return x.checkIn < b.checkOut && b.checkIn < x.checkOut;
}
function occupancyClash(b, roomId, ignoreIds) {
  return bookings.find(x => !ignoreIds.has(x.id) && holdsRoom(x) && x.roomId === roomId && overlapsBooking(x, b));
}
// 실행취소할 때 '되돌리면 겹치는' 상대가 그때 이미 그 방에 있던 손님인지 적어 둔다.
//   겹쳐 넣기(2단·3단)를 허용한 뒤로는, 그때 함께 있던 손님과의 겹침으로 되돌리기를 막을 이유가 없다.
//   그 사이 새로 들어온 예약과 겹칠 때만 막는다.
function stackPartnersOf(snap) {
  if (!snap || !snap.roomId) return [];
  // 스냅샷에는 호실·제목만 있고 날짜·종류가 없다 — 지금 예약에서 그 값을 빌려 온다
  //   (되돌릴 예약은 아직 지워지지 않았고, 날짜·종류는 배정과 함께 바뀌지 않는다).
  const cur = bookings.find(v => v.id === snap.id) || {};
  const probe = { id: snap.id, roomId: snap.roomId, kind: cur.kind, checkIn: cur.checkIn, checkOut: cur.checkOut };
  return bookings.filter(x => x && x.id !== snap.id && holdsRoom(x)
    && x.roomId === snap.roomId && overlapsBooking(x, probe)).map(x => x.id);
}
// 직전 변경을 되돌린다. 반환: { ok, entry, restored, calendar } 또는 { error, code }
function undoLastChange() {
  const entry = undoHistory.length ? undoHistory[undoHistory.length - 1] : null;
  if (!entry) return { error: '되돌릴 변경이 없습니다.', code: 'no_undo' };
  const rows = (entry.bookings || []).map(snap => ({ snap, b: bookings.find(x => x.id === snap.id) || null }));
  const missing = rows.filter(r => !r.b || r.b.status !== 'confirmed').map(r => r.snap.id);
  if (missing.length) {
    return { error: `이미 취소되었거나 사라진 예약(${missing.join(', ')})이 있어 되돌릴 수 없습니다.`, code: 'undo_conflict', bookingIds: missing };
  }
  const ignore = new Set(rows.map(r => r.snap.id));
  for (const { snap, b } of rows) {
    if (!snap.roomId) continue;
    const clash = occupancyClash(b, snap.roomId, ignore);
    if (clash) {
      // 그때 함께 겹쳐 있던 손님이면(쌓기 2단·3단) 되돌리기를 막지 않는다.
      const partners = (entry.stackPartners && entry.stackPartners[snap.id]) || [];
      if (partners.includes(clash.id)) continue;
      const room = roomById(snap.roomId);
      return {
        error: `${room ? room.number : snap.roomId.replace(/^R/, '')}호에 ${clash.guestName} 예약이 있어 되돌릴 수 없습니다.`,
        code: 'undo_conflict', roomId: snap.roomId, clashBookingId: clash.id,
      };
    }
  }
  const restored = [];
  for (const { snap, b } of rows) {
    b.roomId = snap.roomId;
    // assignment는 호실에서 다시 정한다 — 미배정으로 돌아가면 반드시 unassigned다.
    b.assignment = snap.roomId ? (snap.assignment || 'assigned') : 'unassigned';
    b.calendarTitle = snap.calendarTitle;
    if ('queuedRoomId' in snap) {
      if (snap.queuedRoomId) b.queuedRoomId = snap.queuedRoomId; else delete b.queuedRoomId;
    }
    // 호실 연장도 스냅샷이 담고 있으면 함께 되돌린다(연장·연장취소 실행취소)
    if ('extension' in snap) b.extension = snap.extension ? { ...snap.extension } : null;
    // 조기 퇴실([퇴실]) 실행취소 — 퇴실 전 상태로 되돌린다.
    if ('checkedOut' in snap) {
      b.checkedOut = Boolean(snap.checkedOut);
      b.checkedOutAt = snap.checkedOut ? (snap.checkedOutAt || null) : null;
      b.checkedOutDate = snap.checkedOut ? (snap.checkedOutDate || null) : null;
    }
    restored.push({ id: b.id, guestName: b.guestName, roomId: b.roomId, assignment: b.assignment, calendarTitle: b.calendarTitle, extension: b.extension || null });
  }
  // 이 변경이 만든(또는 이 변경에 딸린) 캘린더 쓰기 정리
  const cancelled = [], reverts = [], settled = [];
  for (const wid of entry.calendarWrites || []) {
    const w = calendarWrites.find(x => x.id === wid);
    if (!w) continue;
    // 호실 연장 노란 일정: 아직 안 갔으면 취소, 이미 반영됐으면 '이전 상태로 되돌리는' 쓰기를 넣는다.
    if (w.kind === 'extension') {
      if (w.status === 'delayed' || w.status === 'pending') {
        w.status = 'cancelled';
        w.cancelledAt = new Date().toISOString();
        w.resultNote = 'undo-cancelled(구글 캘린더에 보내지 않음)';
        cancelled.push(w.id);
        continue;
      }
      if (w.status === 'done' || w.status === 'sending' || w.status === 'failed') {
        const b = bookings.find(x => x.id === w.bookingId) || null;
        const prev = w.prev || null;
        let rev = null;
        if (b) {
          if (w.action === 'delete') {
            // 연장 취소를 되돌림 → 연장 일정을 다시 만든다(그 사이 지워졌으면 Apps Script가 새로 만든다).
            if (prev && prev.summary) rev = enqueueExtensionWrite(b, { action: 'upsert', summary: prev.summary, date: prev.date, eventId: prev.eventId, reason: 'undo' });
          } else if (prev && prev.summary) {
            // 결제필요→결제완료 같은 수정을 되돌림
            rev = enqueueExtensionWrite(b, { action: 'upsert', summary: prev.summary, date: prev.date, eventId: prev.eventId, reason: 'undo' });
          } else {
            // 처음 만든 연장 일정을 되돌림 → 지운다
            rev = enqueueExtensionWrite(b, { action: 'delete', eventId: w.eventId, date: w.date, reason: 'undo' });
          }
        }
        if (rev) { rev.undoneWriteId = w.id; reverts.push(rev.id); } else settled.push(w.id);
        continue;
      }
      settled.push(w.id);
      continue;
    }
    if (w.status === 'delayed' || w.status === 'pending') {
      // 아직 구글에 가지 않았다 → 아예 취소(실제 요청 없음)
      w.status = 'cancelled';
      w.cancelledAt = new Date().toISOString();
      w.resultNote = 'undo-cancelled(구글 캘린더에 보내지 않음)';
      cancelled.push(w.id);
      continue;
    }
    if (w.status === 'done' || w.status === 'sending' || w.status === 'failed') {
      if (!w.oldSummary) { settled.push(w.id); continue; } // 되돌릴 제목이 없음(수기)
      const rev = enqueueCalendarWrite(
        { id: w.bookingId, calendarEventId: w.eventId, roomId: w.roomId, checkIn: w.date },
        w.newSummary, w.oldSummary, 'undo');
      if (rev) { rev.undoneWriteId = w.id; reverts.push(rev.id); } else settled.push(w.id);
      continue;
    }
    // cancelled 등 이미 끝난 항목은 건드리지 않는다
    settled.push(w.id);
  }
  undoHistory.pop();
  persist();
  return { ok: true, entry, restored, calendar: { cancelled, reverts, settled } };
}
// 두 예약을 room만 바꿔치기할 수 있는지 검사: 상품 타입(미니→디럭스는 가능,
// 디럭스→미니는 불가)과 바뀐 뒤 같은 방에 다른 예약이 겹치는지.
function swapBlockers(a, b) {
  const aRoom = roomById(a.roomId), bRoom = roomById(b.roomId);
  if (!aRoom || !bRoom) return '두 예약 모두 호실이 배정되어 있어야 맞바꿀 수 있습니다.';
  const rank = { MINI: 1, DLX: 2 };
  const fits = (typeId, roomTypeId) => {
    if (!typeId || !roomTypeId) return true;
    const t = rank[typeId], r = rank[roomTypeId];
    if (t === undefined || r === undefined) return typeId === roomTypeId;
    return r >= t;
  };
  if (!fits(a.typeId, bRoom.typeId)) return `${bRoom.number}호는 ${aRoom.number}호보다 좁은 미니룸이라 ${a.guestName} 예약을 옮길 수 없습니다.`;
  if (!fits(b.typeId, aRoom.typeId)) return `${aRoom.number}호는 ${bRoom.number}호보다 좁은 미니룸이라 ${b.guestName} 예약을 옮길 수 없습니다.`;
  const clash = (self, targetRoomId, otherId) => bookings.find(x => x.id !== self.id && x.id !== otherId &&
    holdsRoom(x) && x.roomId === targetRoomId && x.checkIn < self.checkOut && self.checkIn < x.checkOut);
  const clashA = clash(a, b.roomId, b.id);
  if (clashA) return `${bRoom.number}호에 ${a.checkIn}~${a.checkOut} 기간에 다른 예약(${clashA.id})이 있어 맞바꿀 수 없습니다.`;
  const clashB = clash(b, a.roomId, a.id);
  if (clashB) return `${aRoom.number}호에 ${b.checkIn}~${b.checkOut} 기간에 다른 예약(${clashB.id})이 있어 맞바꿀 수 없습니다.`;
  return null;
}
// 그 방이 이 상품 타입을 받을 수 있나 — 미니(작은 방)만 막는다.
//   미니로 결제한 손님은 디럭스 방에 들어간다(사장 확정 2026-12-11). 반대(디럭스 → 미니)만 불가.
//   맞바꾸기(swapBlockers)와 같은 규칙을 쌓기(2단·3단 겹침) 배정에서도 쓴다.
const ROOM_TYPE_RANK = { MINI: 1, DLX: 2 };
function stackTypeFits(bookingTypeId, roomTypeId) {
  if (!bookingTypeId || !roomTypeId) return true;
  const t = ROOM_TYPE_RANK[bookingTypeId], r = ROOM_TYPE_RANK[roomTypeId];
  if (t === undefined || r === undefined) return bookingTypeId === roomTypeId;
  return r >= t;
}
// 그 방에서 이 예약과 하루라도 겹치는 다른 확정 예약 수 — 쌓기(2단·3단) 배정 응답에 쓴다.
//   대실은 같은 날짜만 겹침으로 본다(occupiedOn과 같은 기준).
function stackedCountOn(roomId, booking) {
  const occupies = (x, d) => x.kind === 'dayuse'
    ? x.checkIn === d
    : (x.checkIn <= d && d < x.checkOut);
  const dates = booking.kind === 'dayuse' ? [booking.checkIn] : datesInRange(booking.checkIn, booking.checkOut);
  return bookings.filter(x => x && x.id !== booking.id && holdsRoom(x) && x.roomId === roomId
    && dates.some(d => occupies(x, d))).length;
}
// 호실판(4x4)용 층별 객실 상태. 폰은 층당 8실을 4칸씩 2줄,
// PC는 8칸 한 줄로 보여준다 (프론트에서 같은 데이터를 쓴다).
// 상태: free(공실) / occupied(숙박) / dayuse(대실) / overbooked(숙박 겹침).
function roomGrid(dateStr) {
  const over = overbookedIds();
  const floors = [3, 5].map((floor) => {
    const rooms = CONFIG.rooms.filter(r => r.number.startsWith(String(floor)));
    return {
      floor,
      rooms: rooms.map(r => {
        const todayBookings = bookings.filter(b => b.roomId === r.id && b.status !== 'cancelled' &&
          (b.kind === 'dayuse' ? b.checkIn === dateStr : (b.checkIn <= dateStr && dateStr < b.checkOut)));
        const overbooked = todayBookings.some(b => over.has(b.id));
        const dayuse = todayBookings.find(b => b.kind === 'dayuse' && !b.checkedOut);
        const stay = todayBookings.find(b => b.kind !== 'dayuse' && !b.checkedOut);
        // 대실 줄 방(태경님 2026-12-16) — 그 날짜에 줄 방이 지정되어 있으면 카드 한 칸 더.
        //   숙박이 함께 있는 방은 숙박 칸 + '대실 줄 방' 칸으로 2단이 된다.
        const queueEntry = dayuseQueue.find(e => e && e.roomId === r.id) || null;
        const queue = (dateStr === businessToday() && queueEntry)
          ? { title: dayuseQueueLib.queueTitle(r.id, CONFIG.rooms), roomId: r.id, fromDate: queueEntry.fromDate || null }
          : null;
        // 조기 퇴실로 흐려진 카드 — 새 숙박이 없으면 방은 빈 방(free)이고, 카드만 흐리게 남는다.
        const checkedOutBooking = todayBookings.find(b => b.checkedOut) || null;
        const status = overbooked ? 'overbooked' : stay ? 'occupied' : dayuse ? 'dayuse' : 'free';
        const main = stay || dayuse || null;
        return {
          id: r.id, number: r.number, typeId: r.typeId, status,
          booking: main ? { id: main.id, guestName: main.guestName, channel: main.channel, kind: main.kind, timeRange: main.timeRange, overbooked: over.has(main.id) } : null,
          bookingCount: todayBookings.length,
          // 대실 줄 방 칸 — 화면·테스트가 '몇 단으로 보이는지'를 같은 수로 센다.
          queue,
          cellCount: todayBookings.length + (queue ? 1 : 0),
          // 퇴실 카드(흐린 아래칸) — 화면·다른 기기가 같은 상태를 알 수 있게 함께 준다.
          checkedOut: checkedOutBooking ? {
            id: checkedOutBooking.id, guestName: checkedOutBooking.guestName, channel: checkedOutBooking.channel,
            kind: checkedOutBooking.kind, checkedOutAt: checkedOutBooking.checkedOutAt || null,
            checkedOutDate: checkedOutBooking.checkedOutDate || null,
          } : null,
        };
      }),
    };
  });
  // 미배정 목록은 해당 날짜에 걸리는 예약만 보여준다 — 다른 날짜의
  // 미배정 예약을 이 날짜 호실판에서 끌어다 넣으면 날짜가 어긋나기 때문이다.
  const unassigned = bookings.filter(b => b.status === 'confirmed' && b.assignment === 'unassigned' &&
    // 이미 지나간 미배정(과거 체크인·체크아웃)은 어떤 날짜의 호실판에도 내놓지 않는다.
    !unassignedFilter.isPast(b, businessToday()) &&
    (b.kind === 'dayuse' ? b.checkIn === dateStr : (b.checkIn <= dateStr && dateStr < b.checkOut)))
    .map(b => ({ id: b.id, typeId: b.typeId, kind: b.kind, guestName: b.guestName, channel: b.channel, checkIn: b.checkIn, checkOut: b.checkOut, transport: b.transport, timeRange: b.timeRange }));
  return { date: dateStr, layout: { mobile: '층당 4칸씩 2줄', pc: '층당 8칸 한 줄' }, floors, unassigned, unassignedCount: unassigned.length };
}
// 해당 기간에 빈 객실 찾기 (타입 단위 예약 자동 배정용).
// 타입이 확정된 객실을 우선하고, 없으면 타입 미확인 객실에서 찾는다.
// 타입이 다른 확정 객실(예: 디럭스 예약을 미니룸에)로는 배정하지 않는다 —
// 방이 없으면 미배정(unassigned)으로 저장하는 게 낫기 때문이다.
// 숙박은 구간 내 모든 날짜가 비어 있어야 하고, 대실은 당일만 비면 된다.
function findFreeRoom(typeId, checkIn, checkOut, kind, excludeRoomId) {
  const dates = kind === 'dayuse' ? [checkIn] : datesInRange(checkIn, checkOut);
  const isFree = (room) => dates.every(dt => !occupiedOn(room.id, dt));
  const candidates = [
    ...CONFIG.rooms.filter(r => typeId && r.typeId === typeId),
    ...CONFIG.rooms.filter(r => !r.typeId),
    ...(kind === 'dayuse' ? CONFIG.rooms.filter(r => r.typeId && r.typeId !== typeId) : []),
  ];
  return candidates.find(r => r.id !== excludeRoomId && isFree(r)) || null;
}
// Free room of a type for a date range (used by .ics confirm auto-assign).
function freeRoom(typeId, checkIn, checkOut) {
  return findFreeRoom(typeId, checkIn, checkOut, 'stay');
}
// 캘린더 이벤트의 날짜를 YYYY-MM-DD로 뽑는다 ('2026-12-26' 또는 ISO 일시).
function eventDate(v) {
  const s = String(v || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}
function addDaysStr(s, n) { return D.addDays(s, n); }

// ---- Pricing simulation (dry-run only — never changes real prices/channels)
// 특정 기간 조건: startDate/endDate(YYYY-MM-DD). 둘 다 없으면 상시.
function ruleDateOk(rule, dateStr) {
  if (rule.startDate && dateStr < rule.startDate) return false;
  if (rule.endDate && dateStr > rule.endDate) return false;
  return true;
}
function rulePeriodLabel(rule) {
  if (!rule.startDate && !rule.endDate) return '상시';
  if (rule.startDate && rule.endDate) return rule.startDate === rule.endDate ? rule.startDate + ' 하루' : rule.startDate + ' ~ ' + rule.endDate;
  if (rule.startDate) return rule.startDate + ' 부터';
  return rule.endDate + ' 까지';
}
// 기간이 정해진 규칙을 먼저 적용한다(날짜 지정 규칙이 일반 규칙보다 우선).
function orderedPricingRules() {
  const on = pricingRules.filter(r => r.enabled);
  return [...on.filter(r => r.startDate || r.endDate), ...on.filter(r => !r.startDate && !r.endDate)];
}
function simulate(dateStr, typeId) {
  const type = CONFIG.roomTypes.find(t => t.id === typeId) || CONFIG.roomTypes[0];
  const total = CONFIG.rooms.filter(r => r.typeId === type.id).length;
  const rem = remaining(type.id, dateStr);
  const remAll = remaining(null, dateStr);
  let price = type.basePrice;
  let closed = new Set();
  const log = [];
  const appliedRules = [];
  // 경쟁사 만실 규칙의 판정 결과(보류 포함) — 화면이 상태 칩으로 보여 준다.
  const ruleStatuses = [];
  const competitorRules = [];
  log.push(`[${dateStr}] ${type.name} 기본가 ${price.toLocaleString()}원, 잔여 ${rem}/${total}실 (전체 잔여 ${remAll}실)`);
  for (const rule of orderedPricingRules()) {
    if (rule.autoBlock) continue; // 자동 차단(rule-5)은 예약 건수 기준으로 아래에서 따로 판정
    // 경쟁사 만실 규칙은 잔여실 임계값이 아니라 경쟁가 스냅샷으로 판정한다.
    const competitorRule = ruleEngine.isCompetitorRule(rule);
    const scopeRem = rule.scope === 'all' ? remAll : rem;
    const cond = competitorRule ? true : (rule.compare === '<=' ? scopeRem <= rule.threshold : scopeRem >= rule.threshold);
    let dayOk = true;
    if (rule.weekendOnly && !isWeekend(dateStr)) dayOk = false;
    if (rule.weekdayOnly && !isWeekday(dateStr)) dayOk = false;
    if (rule.sameDayOnly && dateStr !== businessToday()) dayOk = false;
    if (!ruleDateOk(rule, dateStr)) { log.push(`- 규칙 "${rule.name}" 미적용 (기간 ${rulePeriodLabel(rule)} 밖)`); continue; }
    if (!cond || !dayOk) { log.push(`- 규칙 "${rule.name}" 미적용 (조건 불일치)`); continue; }
    if (competitorRule) {
      // 경쟁사 만실 인상 — 스냅샷 6시간 신선도 + 만실 여부 + 인상 상한.
      // 계산만 한다: 채널 실제 가격을 바꾸는 코드는 여기에도, 어디에도 없다.
      const ev = ruleEngine.evaluate(rule, { competitors, competitorMeta, price, now: new Date() });
      competitorRules.push(ev);
      ruleStatuses.push({
        id: rule.id, name: rule.name, type: 'competitorSoldout', status: ev.status,
        statusReason: ev.statusReason, raiseKrw: ev.raiseKrwApplied, priceBefore: ev.priceBefore,
        priceAfter: ev.priceAfter, capped: ev.capped, snapshotAt: ev.snapshotAt, ageHours: ev.ageHours,
        dryRun: true, appliedToChannels: false,
      });
      if (ev.status === ruleEngine.STATUS.PREVIEW && typeof ev.priceAfter === 'number') {
        price = ev.priceAfter;
        appliedRules.push({ id: rule.id, name: rule.name, period: rulePeriodLabel(rule), type: 'competitorSoldout', status: ev.status, raiseKrw: ev.raiseKrwApplied, capped: ev.capped });
        log.push(`- 규칙 "${rule.name}" ${ev.status}: ${ev.statusReason}`);
      } else {
        log.push(`- 규칙 "${rule.name}" ${ev.status} — ${ev.statusReason}`);
      }
      continue;
    }
    appliedRules.push({ id: rule.id, name: rule.name, period: rulePeriodLabel(rule) });
    if (rule.raisePct) { price = Math.round(price * (1 + rule.raisePct / 100)); log.push(`- 규칙 "${rule.name}" 적용: +${rule.raisePct}% → ${price.toLocaleString()}원`); }
    if (rule.raiseKrw) { price += rule.raiseKrw; log.push(`- 규칙 "${rule.name}" 적용: +${rule.raiseKrw.toLocaleString()}원 → ${price.toLocaleString()}원`); }
    if (rule.lowerPct) { price = Math.round(price * (1 - rule.lowerPct / 100)); log.push(`- 규칙 "${rule.name}" 적용: -${rule.lowerPct}% → ${price.toLocaleString()}원`); }
    for (const ch of rule.closeChannels || []) { closed.add(ch); log.push(`- 규칙 "${rule.name}" 적용: 채널 ${ch} 닫기`); }
  }
  // 자동 차단(rule-5): 해당 날짜 확정 숙박 예약이 15개 이상이면 남은
  // 파트너 채널 5곳을 전부 닫는다. 미배정 예약도 수요로 세기 때문에
  // 잔여 객실이 아니라 예약 건수로 판정한다.
  const rule5 = pricingRules.find(r => r.id === 'rule-5');
  const bookingsCount = bookingsOnDate(dateStr).length;
  const autoBlocked = Boolean(rule5 && rule5.enabled && bookingsCount >= 15);
  if (autoBlocked) {
    for (const ch of PARTNER_CHANNELS) closed.add(ch);
    log.push(`- 규칙 "예약 15개 이상: 남은 채널 자동 닫기" 적용: 예약 ${bookingsCount}개 → 파트너 채널 5곳 전부 닫기`);
  } else if (rule5 && rule5.enabled) {
    log.push(`- 규칙 "예약 15개 이상: 남은 채널 자동 닫기" 미적용 (예약 ${bookingsCount}개)`);
  }
  // 파트너 채널(마감·열기 대상)만 — 현금·카드·직접은 외부 채널이 아니므로 뺐다.
  const channels = CONFIG.channels.filter(c => !c.offline).map(c => ({ ...c, open: !closed.has(c.id) }));
  return { date: dateStr, typeId: type.id, typeName: type.name, basePrice: type.basePrice, price, remaining: rem, total, remainingAll: remAll, bookingsCount, autoBlock: { active: autoBlocked, bookingsCount, blockedChannels: autoBlocked ? [...PARTNER_CHANNELS] : [] }, channels, appliedRules, ruleStatuses, competitorRules, log, dryRun: true,
    // 미리보기 전용 — 이 서버에는 실제 채널 가격을 바꾸는 경로가 없다.
    previewOnly: true, appliedToChannels: false };
}

// 규칙 입력 정리: 기간 날짜는 YYYY-MM-DD만 받고, 빈 값은 상시(조건 없음)로 본다.
// 경쟁사 만실 규칙(competitorSoldout)의 필드도 여기서 검증한다(lib/rules.js).
function normalizeRuleInput(input) {
  const cleaned = ruleEngine.normalize(input);
  if (cleaned.error) return { error: cleaned.error };
  const body = { ...cleaned.body };
  for (const k of ['startDate', 'endDate']) {
    if (!(k in body)) continue;
    const s = String(body[k] == null ? '' : body[k]).slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) body[k] = s;
    else delete body[k];
  }
  if (body.startDate && body.endDate && body.endDate < body.startDate) {
    return { error: `기간 종료일(${body.endDate})이 시작일(${body.startDate})보다 빠릅니다.` };
  }
  return { body };
}

// 규칙 목록에 보여 줄 경쟁사 만실 규칙의 상태(보류 / 미리보기(실제 반영 대기) / 조건 미충족).
// 목록(GET)은 가격 없이 상태만 붙인다 — 금액은 시뮬레이션에서 계산한다.
function describeRule(rule) {
  const d = ruleEngine.describe(rule, { competitors, competitorMeta, now: new Date() });
  return d ? { ...rule, ...d } : rule;
}

// ---- HTTP ------------------------------------------------------------------
function send(res, code, obj, type = 'application/json') {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => { let t = ''; req.on('data', c => t += c); req.on('end', () => resolve(t)); });
}
function readJson(req) {
  return readBody(req).then(t => (t ? JSON.parse(t) : {}));
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ics': 'text/calendar' };

// ---- 경쟁가 실시간 수집 -----------------------------------------------------
// 여기어때 공개 검색 API를 실제로 호출해 경쟁 숙소 10곳의 오늘/평일/금·토 가격과
// 좌표를 받아 state.json에 저장한다(lib/competitors.js). 실패하면 기존 데이터 유지.
async function runCompetitorCollection(radiusKm) {
  if (competitorRefreshing) {
    return { ok: false, busy: true, refreshed: false, error: '이미 가격을 받아 오는 중입니다.', count: competitors.length, meta: competitorMeta };
  }
  competitorRefreshing = true;
  const startedAt = new Date().toISOString();
  try {
    const snap = await collectCompetitors({ radiusKm });
    competitors = refreshCompetitors(competitors, snap);
    competitorMeta = { ...snap.meta, ours: snap.ours };
    persist();
    console.log(`[competitors] 여기어때 실시간 ${competitors.length}곳 수집 (${snap.meta.durationMs}ms)`);
    return {
      ok: true, refreshed: true, count: competitors.length, collectedAt: snap.collectedAt,
      ...competitorSummary(competitors, radiusKm, { ours: snap.ours, meta: competitorMeta }),
    };
  } catch (err) {
    const msg = String((err && err.message) || err);
    competitorMeta = { ...(competitorMeta || {}), lastError: msg, lastAttemptAt: startedAt };
    persist();
    console.warn('[competitors] 수집 실패 — 저장된 이전 데이터를 유지합니다:', msg);
    return {
      ok: false, refreshed: false, keptPrevious: true, count: competitors.length,
      error: '여기어때 실시간 수집 실패: ' + msg,
      meta: competitorMeta,
    };
  } finally {
    competitorRefreshing = false;
  }
}
// 하루 4회(KST) 정기 자동 수집 — 태경 님 요청(2026-12-12):
// "경쟁사 가격을 하루 4번(11시·16시·19시·22시) 긁어오게 해줘".
//  - 피클·외부 cron 없이 Node 타이머만 쓴다. 기동할 때 다음 수집 시각(하루 4회 중 하나)까지의
//    밀리초를 계산해 첫 타이머를 걸고, 실행할 때마다 다음 시각을 다시 계산해 이어 건다.
//  - 시각은 `STAYOPS_COMPETITOR_TIMES`(기본 "11:00,16:00,19:00,22:00")로 바꾼다 —
//    형식이 틀린 값은 버리고 기본값으로 돌아간다(수집이 멈추지 않게, +기동 로그에 남긴다).
//  - 성공할 때마다 로그 '[competitors] 정기 자동 수집 완료'와 함께 competitorMeta를
//    갱신하고(persist) 연결된 화면에 broadcastStateChanged로 알린다.
//  - 언제든 [지금 가격 새로고침] → POST /api/competitors/refresh 로 즉시 다시 받는다.
//  - 테스트(임시 STATE_FILE)에서는 돌지 않는다. STAYOPS_COMPETITOR_AUTOCOLLECT=1 강제 / =0 정지.
//    (판정은 lib/competitor-schedule.js autoCollectEnabled — 운영 STATE_FILE 은 켜짐이다.)
const DAILY_SCHEDULE_LOG = '[competitors] 정기 자동 수집';
// /api/status·/api/competitors 로 화면·점검 스크립트가 스케줄을 확인할 수 있게 남긴다.
let competitorDailyTimer = null;

// 화면·API에 보여 줄 스케줄 — 하루 4회(기본 11:00·16:00·19:00·22:00 KST),
// `STAYOPS_COMPETITOR_TIMES`로 바꾼 시각이 그대로 반영된다.
function competitorScheduleView(now = new Date()) {
  const parsed = competitorTimesState();
  const times = parsed.times;
  const info = competitorSchedule.info || {};
  let next = info.nextRunAt ? new Date(info.nextRunAt) : null;
  if (!next || !Number.isFinite(next.getTime()) || next.getTime() <= now.getTime()) {
    next = competitorSchedule.nextRunAt(now, times);
  }
  return {
    timezone: 'Asia/Seoul',
    times: [...times],
    scheduleTimes: [...times],
    timesText: competitorSchedule.formatTimes(times),
    dailyAt: times.join(', '),
    runsPerDay: times.length,
    nextRunAt: next.toISOString(),
    nextRunAtKst: competitorSchedule.formatKst(next),
    lastRunAt: info.lastRunAt || null,
    lastRunReason: info.lastRunReason || null,
    lastRunOk: info.lastRunOk == null ? null : info.lastRunOk,
    autoCollect: competitorSchedule.autoCollectEnabled(process.env),
    source: parsed.source,
    envName: competitorSchedule.DEFAULT_TIMES_ENV,
    invalidTimes: parsed.invalid,
  };
}
function competitorTimesState() {
  const info = competitorSchedule.info;
  if (info && Array.isArray(info.times) && info.times.length) {
    return { times: info.times, source: info.timesSource || 'default', invalid: info.invalidTimes || [] };
  }
  return competitorSchedule.scheduleTimesFromEnv(process.env);
}

function startCompetitorAutoCollect() {
  if (!competitorSchedule.autoCollectEnabled(process.env)) return;

  const parsed = competitorSchedule.scheduleTimesFromEnv(process.env);
  const times = parsed.times;
  if (parsed.invalid.length) {
    console.warn(`${DAILY_SCHEDULE_LOG} — ${competitorSchedule.DEFAULT_TIMES_ENV}에서 읽지 못한 시각: ${parsed.invalid.join(', ')}` +
      ` (기본 ${competitorSchedule.formatTimes(competitorSchedule.DEFAULT_TIMES)} 사용)`);
  }

  const plan = competitorSchedule.planSchedule({
    now: new Date(),
    lastCollectedAt: competitorMeta && competitorMeta.collectedAt,
    hasData: competitors.length > 0,
    times,
  });
  competitorSchedule.info = {
    timezone: 'Asia/Seoul',
    times: [...times], timesSource: parsed.source, invalidTimes: parsed.invalid,
    timesText: competitorSchedule.formatTimes(times),
    dailyAt: times.join(', '), runsPerDay: times.length,
    nextRunAt: plan.nextRunAt.toISOString(),
    nextRunAtKst: plan.nextRunAtKst,
    lastRunAt: null, lastRunOk: null, lastRunReason: null,
    bootstrap: plan.bootstrap, catchUp: plan.catchUp,
  };

  // 한 번 실행하고(로그·메타·알림) 다음 수집 시각 타이머를 다시 건다.
  const runOnce = async (reason) => {
    const res = await runCompetitorCollection(defaultRadiusKm()).catch((err) => ({
      ok: false, refreshed: false, keptPrevious: true, error: String((err && err.message) || err),
    }));
    competitorSchedule.info.lastRunAt = new Date().toISOString();
    competitorSchedule.info.lastRunReason = reason;
    competitorSchedule.info.lastRunOk = !!(res && res.ok);
    if (res && res.ok) {
      console.log(`${DAILY_SCHEDULE_LOG} 완료 — 여기어때 ${res.count}곳 (${reason}, ${res.collectedAt})`);
      // persist()가 이미 알리지만, 화면이 경쟁가 탭을 확실히 다시 읽게 이유를 붙여 한 번 더 알린다.
      try { broadcastStateChanged('competitors-daily'); } catch (_) { /* 알림 실패는 무시 */ }
    } else {
      console.warn(`${DAILY_SCHEDULE_LOG} 실패 — 이전 수집분 유지: ${(res && res.error) || '알 수 없는 오류'}`);
    }
    return res;
  };
  const scheduleNext = () => {
    const now = new Date();
    const nextRunAt = competitorSchedule.nextRunAt(now, times);
    let delayMs = Math.max(0, nextRunAt.getTime() - now.getTime());
    // 시험용 닻: 첫 타이머만 짧게 당겨 실제 시각까지 기다리지 않고 타이머 발동을 검증한다.
    // (운영 /etc/stayops.env 에는 넣지 않는다 — test/competitor-schedule.test.js 에서만 쓴다)
    const testMs = Number(process.env.STAYOPS_COMPETITOR_DAILY_TEST_MS || process.env.STAYOPS_COMPETITOR_TEST_MS);
    const testOverride = !competitorSchedule.info.lastRunAt && Number.isFinite(testMs) && testMs > 0;
    if (testOverride) delayMs = testMs;
    competitorSchedule.info.nextRunAt = nextRunAt.toISOString();
    competitorSchedule.info.nextRunAtKst = competitorSchedule.formatKst(nextRunAt);
    if (competitorDailyTimer) clearTimeout(competitorDailyTimer);
    competitorDailyTimer = setTimeout(async () => {
      const kstLabel = competitorSchedule.formatKst(new Date()).slice(11);
      await runOnce(`정기 ${kstLabel}`);
      scheduleNext(); // 매 실행 뒤 다음 수집 시각으로 이어 건다
    }, delayMs);
    if (competitorDailyTimer.unref) competitorDailyTimer.unref();
    console.log(`${DAILY_SCHEDULE_LOG} 예약 — 다음 실행 ${competitorSchedule.formatKst(nextRunAt)}` +
      ` (하루 ${times.length}회 ${competitorSchedule.formatTimes(times)} KST, ${testOverride ? `${delayMs}ms 뒤 · 시험 모드` : competitorSchedule.humanizeDelay(delayMs)})`);
  };

  // 다음 수집 시각 타이머를 먼저 건다(부트스트랩/밀린 수집이 오래 걸려도 스케줄은 그대로).
  scheduleNext();
  if (plan.runNow) {
    const why = plan.bootstrap ? '저장된 경쟁가 없음 — 첫 수집' : `가장 최근 수집 시각(${competitorSchedule.formatKst(competitorSchedule.lastRunAt(new Date(), times)).slice(11)})을 놓침 — 따라잡기`;
    console.log(`${DAILY_SCHEDULE_LOG} — ${why}`);
    const t = setTimeout(() => { runOnce(plan.bootstrap ? '첫 수집' : '따라잡기'); }, 3000);
    if (t.unref) t.unref();
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    // --- APIs ---
    // 실시간 변경 알림(SSE). 다른 폰·인터넷 창이 새로고침 없이 따라오게 한다.
    // 형식: event: state-changed / data: { type, rev, at, reason }
    if (p === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        // 클라우드플레어 터널·nginx가 event-stream을 묶어 두지 않게
        'X-Accel-Buffering': 'no',
      });
      // 끊기면 2초 뒤 다시 붙으라고 알려 준다(EventSource 기본 동작).
      res.write('retry: 2000\n\n');
      res.write(sseFrame('hello', { type: 'hello', rev: stateRev, at: lastStateChangeAt }));
      const client = { id: ++sseSeq, res, connectedAt: Date.now() };
      sseClients.add(client);
      ensureSsePing();
      // 연결이 끊기면 목록에서 빼고 소켓을 닫는다(열린 소켓이 서버 종료를 막지 않는다).
      req.on('close', () => sseDropClient(client));
      res.on('close', () => sseClients.delete(client));
      res.on('error', () => { sseClients.delete(client); try { res.end(); } catch (_) { } });
      return; // 응답을 닫지 않고 계속 쓴다
    }
    // 가벼운 버전 체크 — 폰 WebView에서 SSE가 끊겨도 5초마다 rev만 받아 따라잡는다.
    if (p === '/api/version' && req.method === 'GET') {
      return send(res, 200, { ok: true, rev: stateRev, at: lastStateChangeAt, clients: sseClients.size });
    }
    // ---- 새 예약 푸시(FCM) 기기 등록 ------------------------------------------
    // POST /api/push/register { token, deviceName?, appVersion? }
    //   → 201(새 기기)/200(이미 있던 기기) { ok:true, registered:true, added, devices, token:'abcd1234…wxyz', fcm:{enabled,projectId} }
    //   앱(해밀)이 FirebaseMessaging.getToken() 으로 받은 FCM 등록 토큰을 보낸다.
    //   같은 토큰은 중복 저장하지 않는다(updatedAt 만 갱신).
    if (p === '/api/push/register' && req.method === 'POST') {
      let body;
      try { body = await readJson(req); } catch (_) { return send(res, 400, { ok: false, error: 'invalid_json' }); }
      const token = String((body && body.token) || '').trim();
      if (!fcm.isUsableToken(token)) {
        return send(res, 400, { ok: false, error: 'bad_token', hint: 'FCM 등록 토큰(token)이 필요합니다.' });
      }
      const out = pushTokens.add(token, {
        deviceName: body.deviceName, appVersion: body.appVersion, platform: 'android',
      });
      return send(res, out.added ? 201 : 200, {
        ok: true, registered: true, added: out.added, devices: out.count,
        token: fcm.maskToken(token),
        fcm: { enabled: Boolean(FCM_CONFIG.enabled), projectId: FCM_CONFIG.projectId || null },
        note: out.added ? '이 기기로 새 예약 알림을 보냅니다.' : '이미 등록된 기기입니다.',
      });
    }
    // DELETE /api/push/register { token } 또는 ?token=... → 이 기기로 더 보내지 않는다.
    if (p === '/api/push/register' && req.method === 'DELETE') {
      let body = {};
      try { body = await readJson(req); } catch (_) { body = {}; }
      const token = String((body && body.token) || url.searchParams.get('token') || '').trim();
      const out = pushTokens.remove(token);
      return send(res, 200, { ok: true, removed: out.removed, devices: out.count });
    }
    // GET /api/push/status → FCM 설정·기기 수·마지막 발송 요약(비밀값 없음).
    if (p === '/api/push/status' && req.method === 'GET') {
      return send(res, 200, { ok: true, ...pushStatusView() });
    }
    if (p === '/api/status') {
      const today = businessToday();
      // ?date=YYYY-MM-DD — 화면이 보고 있는 날짜(주간 달력 선택일)의 일반 일정을 함께 준다.
      const statusDate = calevents.isoDate(url.searchParams.get('date')) || today;
      const genStore = generalEventStore();
      const genEvents = generalEventsFor(statusDate);
      const over = overbookedIds();
      const activeBlocks = channelBlocks.filter(b => b.active);
      const sampleData = bookings.some(b => b.source === 'mock');
      // ?date= 로 받은 날짜의 일반 일정(예약이 아닌 구글 캘린더 일정 — 점검·청소·비품·메모성)도 함께 준다.
      return send(res, 200, { motelName: CONFIG.motelName, today, businessDayStartHour: 11, sampleData, persisted: true, stateFile: 'data/state.json', seeded, roomsTotal: CONFIG.rooms.length, remainingToday: remaining(null, today), bookingsTotal: bookings.filter(b => b.status === 'confirmed').length, bookingsToday: bookingsOnDate(today).length, channels: CONFIG.channels.length, radiusKmDefault: defaultRadiusKm(), competitorSchedule: competitorScheduleView(), overbookedCount: over.size, overbookedIds: [...over], unassignedCount: unassignedLive(today).length, channelBlocks: activeBlocks, calendarWritesPending: pendingCalendarWrites().length, calendarWritesDelayed: delayedCalendarWrites().length, calendarDelaySec: Math.round(CAL_DELAY_MS / 1000), calendarMode: CAL_IMMEDIATE ? 'instant' : 'delayed', undoCount: undoHistory.length, undoLast: undoHistory.length ? { id: undoHistory[undoHistory.length - 1].id, summary: undoHistory[undoHistory.length - 1].summary } : null, calendarWebhook: calwebhook.describe(CAL_WEBHOOK), calendarInbound: state.calendarInbound || null, generalEvents: genEvents, generalEventsDate: statusDate, generalEventsCount: genEvents.length, generalEventsTotal: genStore.events.length, generalEventsSyncedAt: genStore.at || null, memoCount: memos.length, dayuseQueue: dayuseQueueLib.view(dayuseQueue, { rooms: CONFIG.rooms, today }), rev: stateRev, sseClients: sseClients.size, push: pushStatusView() });
    }
    // ---- 일반 일정(예약이 아닌 캘린더 일정) 한 날짜치 ---------------------------
    // GET /api/calendar-events?date=YYYY-MM-DD
    //   → { ok, date, count, events:[{id,title,date,endDate,startTime,endTime,allDay,location,description}], syncedAt }
    // 날짜를 비우면 오늘(영업일 기준). 종일 일정이 먼저, 그 다음 시작 시각 순.
    if (p === '/api/calendar-events' && req.method === 'GET') {
      const day = calevents.isoDate(url.searchParams.get('date')) || businessToday();
      const store = generalEventStore();
      const events = calevents.eventsOn(store.events, day);
      return send(res, 200, {
        ok: true, date: day, count: events.length, events,
        syncedAt: store.at || null, total: store.events.length, window: store.window || null,
      });
    }
    // dayusePrice: 대실 기본 요금(30,000원) — 예약 추가 모달이 이 값으로 금액 칸을 채운다.
    if (p === '/api/rooms') return send(res, 200, { roomTypes: CONFIG.roomTypes, rooms: CONFIG.rooms, dayusePrice: CONFIG.dayuseBasePrice });
    if (p === '/api/rooms/grid' && req.method === 'GET') {
      const date = url.searchParams.get('date') || businessToday();
      return send(res, 200, roomGrid(date));
    }
    // ---- 대실 줄 방 (태경님 2026-12-16) --------------------------------------
    // GET /api/dayuse-queue[?date=YYYY-MM-DD] → 지금 지정된 줄 방 목록
    if (p === '/api/dayuse-queue' && req.method === 'GET') {
      const today = businessToday();
      return send(res, 200, {
        ok: true, today,
        queue: dayuseQueueLib.view(dayuseQueue, { rooms: CONFIG.rooms, today }),
        color: QUEUE_COLOR_ID,
        rule: '대실이 실제로 들어가면 사라지고, 숙박이 배정된 채 영업일이 지나도 사라집니다. 비어 있으면 하루가 지나도 유지됩니다.',
      });
    }
    // POST /api/rooms/:id/dayuse-queue   body { on?: true|false }  (없으면 토글)
    //   on:true  → 그 방을 대실 줄 방으로 지정 (오늘 영업일 기준)
    //   on:false → 해제(오늘자 '000호 대실 줄 방' 일정도 지운다)
    // 지정하자마자 lib/dayuse-queue.js 규칙대로 대실을 우선 배정/이동한다.
    if (p.startsWith('/api/rooms/') && p.endsWith('/dayuse-queue') && req.method === 'POST') {
      const roomId = p.split('/')[3];
      const room = roomById(roomId);
      if (!room) return send(res, 404, { ok: false, error: `없는 객실입니다: ${roomId}`, code: 'no_room' });
      let body = {};
      try { body = await readJson(req); } catch (_) { body = {}; }
      const today = businessToday();
      const exists = Boolean(queueOf(roomId));
      const on = body && body.on === true ? true : (body && body.on === false ? false : !exists);
      let calendar = null;
      if (on && !exists) {
        dayuseQueue.push(dayuseQueueLib.newEntry(roomId, { today }));
      } else if (!on && exists) {
        const entry = queueOf(roomId);
        await deleteQueueCalendarEvents(entry, { today });
        dayuseQueue = dayuseQueue.filter(e => e !== entry);
      }
      const r = await refreshDayuseQueue({ reason: on ? 'designate' : 'release' });
      persist();
      const still = queueOf(roomId);
      const made = (r.calendar || []).find(c => c.roomId === roomId) || null;
      if (made) calendar = { action: 'create', date: made.date, title: made.title, eventId: made.eventId, writeId: made.writeId, status: made.status }; else if (!on && exists) calendar = { action: 'delete', date: today, title: queueTitleOf(roomId) };
      // 지정하자마자 대실이 들어가 표시가 바로 사라지는 경우(그 방에 이미 대실이 있음)를 알려 준다.
      const replaced = (r.removed || []).find(x => x.roomId === roomId && x.reason === 'replaced-by-dayuse') || null;
      return send(res, 200, {
        ok: true, roomId, roomNumber: room.number, on: Boolean(still),
        title: queueTitleOf(roomId), today,
        queue: dayuseQueueLib.view(dayuseQueue, { rooms: CONFIG.rooms, today }),
        assignments: r.moves || [], removed: r.removed || [], calendar,
        note: still
          ? `${room.number}호를 대실 줄 방으로 지정했습니다. 구글 캘린더에도 '${queueTitleOf(roomId)}' 일정을 적었습니다.`
          : replaced
            ? `${room.number}호에는 이미 대실(${replaced.guestName || replaced.bookingId})이 배정되어 있어 대실 줄 방 표시는 실제 대실로 대체되었습니다.`
            : `${room.number}호 대실 줄 방을 해제했습니다. 오늘자 캘린더 일정도 정리했습니다.`,
      });
    }
    if (p === '/api/channels') return send(res, 200, CONFIG.channels);

    // ---- 5개 파트너 채널 연동 (실행 계획 + 작업 큐 + 브리지) -----------------
    // 서버는 작업만 만들고, 실제 사이트 조작은 세션을 가진 금콩 브라우저 브리지가 한다.
    // 쿠키·비밀번호는 서버 파일에 저장하지 않는다(브리지는 "세션 보유 여부"만 보고).
    const bridgeAuthed = () => BRIDGE_TOKEN !== '' && req.headers['x-stayops-bridge'] === BRIDGE_TOKEN;
    const needBridge = () => send(res, 401, {
      ok: false, error: '브리지 인증이 필요합니다.', code: 'bridge_auth_required',
      hint: '환경변수 STAYOPS_BRIDGE_TOKEN과 x-stayops-bridge 헤더를 확인하세요.',
    });
    if (p === '/api/channels/status' && req.method === 'GET') {
      const today = url.searchParams.get('date') || businessToday();
      // 직접 로그인 창이 열려 있으면 브리지는 쉬는 중이다 — 화면이 그 사실을 보여 줄 수 있게 함께 준다.
      const manual = manualLoginView();
      return send(res, 200, {
        ok: true,
        today,
        autoCloseChannels: Boolean(settings.autoCloseChannels),
        bridgePaused: manual.bridgePaused,
        manualLogin: manual,
        homeAgent: homeAgentView(),
        bridge: {
          bridgeId: state.bridge.bridgeId,
          lastSeenAt: state.bridge.lastSeenAt,
          connected: Boolean(state.bridge.lastSeenAt && (Date.now() - Date.parse(state.bridge.lastSeenAt)) < 10 * 60 * 1000),
        },
        channels: channels.LIST.map((c) => {
          const st = queue.channelStatus(state, c.id, { today });
          const readiness = channelReadiness(c.id);
          return {
            id: c.id, name: c.name, kind: c.kind, partnerUrl: c.partnerUrl, sessionHint: c.sessionHint,
            configured: readiness.ready,
            configuredSource: readiness.source,
            bridgeSession: readiness.bridgeSession,
            ...st,
          };
        }),
      });
    }
    // ---- 채널 파트너센터 '직접 로그인' (noVNC 원격 화면) -------------------------
    // 봇 검사·2차 인증 때문에 자동 로그인이 막힐 때, 사장님이 원격 화면을 보며 직접 로그인한다.
    // 창은 브리지와 같은 크롬 프로필(data/browser/<채널>)을 쓰므로, 로그인 뒤 쿠키를 브리지가 이어받는다.
    // 창이 열려 있는 동안 state.bridgePaused=true → 브리지(worker)는 새 작업을 claim하지 않는다.
    if (p === '/api/channels/manual-login/status' && req.method === 'GET') {
      return send(res, 200, {
        ok: true,
        ...manualLoginView(),
        channels: manualLogin.CHANNEL_IDS.map((id) => ({ id, name: manualLogin.LABELS[id], url: manualLogin.LOGIN_URLS[id] })),
        note: '직접 로그인 창이 열려 있는 동안 브리지는 새 작업을 가져가지 않습니다. [로그인 완료 · 닫기]를 누르면 창을 닫고 그 채널을 1회 동기화합니다.',
      });
    }
    if (p === '/api/channels/manual-login/start' && req.method === 'POST') {
      const body = await readJson(req);
      const channelId = String(body.channelId || '').trim();
      if (!manualLogin.CHANNEL_IDS.includes(channelId)) {
        return send(res, 400, {
          ok: false, code: 'bad_channel',
          error: `직접 로그인을 열 수 없는 채널입니다: ${channelId || '(없음)'}`,
          channels: manualLogin.CHANNEL_IDS.map((id) => ({ id, name: manualLogin.LABELS[id] })),
        });
      }
      // 1) 먼저 브리지를 세운다 — 실행 중인 작업이 프로필을 놓을 시간을 주려는 것.
      const wasActive = Boolean((state.manualLogin || {}).active);
      const prev = state.manualLogin || null;
      state.bridgePaused = true;
      state.manualLogin = newManualLoginState({ active: true, channelId, startedAt: new Date().toISOString(), url: manualLogin.LOGIN_URLS[channelId] });
      persist();
      let result;
      try {
        result = await manualLoginManager.start({ channelId, waitMs: body.waitMs });
      } catch (err) {
        // 내부 오류문은 서버 로그에만 — 화면에는 한글 안내.
        console.warn('[stayops][manual-login] 시작 실패:', (err && err.message) || err);
        result = { ok: false, code: 'start_failed', error: '직접 로그인 창을 열지 못했습니다. 서버 로그를 확인해 주세요.' };
      }
      if (!result.ok) {
        // 창을 못 열었으면 브리지를 다시 재개한다(멈춘 채로 두지 않는다).
        state.manualLogin = newManualLoginState({
          active: wasActive && prev ? true : false,
          channelId: wasActive && prev ? prev.channelId : null,
          startedAt: wasActive && prev ? prev.startedAt : null,
          pid: wasActive && prev ? prev.pid : null,
          endedAt: wasActive ? null : new Date().toISOString(),
          error: result.error || null,
        });
        state.bridgePaused = Boolean(state.manualLogin.active);
        persist();
        const code = result.code === 'profile_locked' ? 409 : (result.code === 'bad_channel' ? 400 : 500);
        return send(res, code, {
          ok: false, code: result.code || 'start_failed', error: result.error,
          hint: result.hint || (result.code === 'profile_locked' ? '브리지가 그 채널 프로필로 작업 중입니다. 20초쯤 뒤 다시 눌러 주세요.' : null),
          chromePath: manualLoginManager.chromePath, display: manualLoginManager.display,
          profile: result.profile || null, lock: result.lock || null, xauthority: result.xauthority || null,
          ...manualLoginView(),
        });
      }
      state.manualLogin = newManualLoginState({
        active: true, channelId, startedAt: result.startedAt, pid: result.pid, url: result.url,
        autofill: result.autofill || null, autofillNote: result.autofillNote || null,
      });
      state.bridgePaused = true;
      persist();
      // 자동 입력 결과를 안내 문구에 붙인다(비밀번호는 어디에도 쓰지 않는다).
      const autoNote = result.autofill === 'filled'
        ? ' 저장된 계정으로 아이디·비밀번호를 미리 채워 두었습니다 — 캡차·인증만 풀고 [로그인]을 눌러 주세요(자동으로 누르지 않았습니다).'
        : (result.autofill === 'no_credentials'
          ? ' 저장된 계정이 없어 입력칸을 비워 두었습니다 — 화면에서 직접 입력해 주세요.'
          : '');
      return send(res, 200, {
        ok: true, reused: Boolean(result.reused),
        ...manualLoginView(),
        note: result.reused
          ? `${manualLogin.LABELS[channelId]} 직접 로그인 창이 이미 열려 있습니다. 화면에서 로그인한 뒤 [로그인 완료 · 닫기]를 눌러 주세요.`
          : `${manualLogin.LABELS[channelId]} 직접 로그인 창을 열었습니다. 원격 화면에서 로그인한 뒤 [로그인 완료 · 닫기]를 누르면 쿠키가 브리지 프로필에 저장됩니다.${autoNote}`,
      });
    }
    if (p === '/api/channels/manual-login/stop' && req.method === 'POST') {
      const body = await readJson(req);
      // 기본은 '로그인 완료'로 본다 — 창을 닫고 그 채널을 1회 동기화해 새 세션을 확인한다.
      // body.sync === false 로 끄면 닫기만 한다.
      const wantSync = body.sync !== false;
      const before = state.manualLogin || {};
      let stopped;
      try {
        stopped = await manualLoginManager.stop({ waitMs: body.waitMs, reason: 'user' });
      } catch (err) {
        console.warn('[stayops][manual-login] 종료 실패:', (err && err.message) || err);
        stopped = { ok: false, error: '직접 로그인 창을 닫는 중 문제가 있었습니다. 서버 로그를 확인해 주세요.' };
      }
      const channelId = stopped.channelId || before.channelId || null;
      state.manualLogin = newManualLoginState({
        channelId,
        endedAt: new Date().toISOString(),
        endedReason: 'user',
        last: { pid: stopped.pid || null, flushed: stopped.flushed !== false, forced: stopped.forced === true },
      });
      state.bridgePaused = false;
      persist();
      // 창을 닫았으니 그 채널을 한 번 읽어 새 세션이 실제로 잡혔는지 확인한다.
      let syncOut = null;
      if (wantSync && channelId) {
        const adapter = channels.byId(channelId);
        if (adapter) {
          const r = queue.createJobs(state, {
            channels: [adapter], action: 'sync', date: businessToday(), approved: true,
            requestedBy: 'manual-login', note: '직접 로그인 완료 후 세션 확인',
          });
          persist();
          syncOut = { queued: r.created.length, jobs: r.created, skipped: r.skipped };
        }
      }
      return send(res, 200, {
        ok: stopped.ok !== false,
        error: stopped.error || null,
        ...manualLoginView(),
        stopped: { channelId, pid: stopped.pid || null, flushed: stopped.flushed !== false, forced: stopped.forced === true, alreadyStopped: Boolean(stopped.alreadyStopped) },
        sync: syncOut,
        note: stopped.alreadyStopped
          ? '직접 로그인 창이 이미 닫혀 있었습니다. 브리지를 다시 재개했습니다.'
          : `${channelId ? manualLogin.LABELS[channelId] + ' ' : ''}직접 로그인 창을 닫았습니다${syncOut && syncOut.queued ? ' · 세션 확인을 큐에 넣었습니다' : ''}. 브리지를 다시 재개합니다.`,
      });
    }
    // ---- 집 PC 원격 CDP 역터널 상태·중계 ---------------------------------------
    // GET /api/home-agent/status — 화면 배지(집 PC 연결됨/끊김이 이 값을 그린다.
    if (p === '/api/home-agent/status' && req.method === 'GET') {
      return send(res, 200, {
        ok: true,
        ...homeAgentView(),
        note: '집 PC 에이전트가 켜져 있으면 서버가 집 PC 크롬을 원격으로 씁니다(실제 회선·실제 프로필).',
      });
    }
    // GET /api/home-agent/json/version · /json/list — 집 PC 크롬의 DevTools 목록.
    // webSocketDebuggerUrl 은 이 서버의 중계 주소(/api/home-agent/devtools/…)로 바꾸어 준다.
    if ((p === '/api/home-agent/json/version' || p === '/api/home-agent/json/list' || p === '/api/home-agent/json') && req.method === 'GET') {
      const relayPath = p.replace('/api/home-agent', '');
      if (!homeAgentHub.status().connected) {
        return send(res, 409, {
          ok: false, code: 'home_agent_offline',
          error: '집 PC 가 연결되어 있지 않습니다. 집 PC 에서 StayOps 에이전트를 실행해 주세요.',
        });
      }
      try {
        const r = await homeAgentHub.requestHttp(relayPath);
        if (r.status >= 400) {
          return send(res, 502, { ok: false, code: 'home_agent_http', error: '집 PC 크롬이 응답하지 않습니다.' });
        }
        const body = rewriteDevtoolsUrls(r.body);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(body);
      } catch (err) {
        return send(res, 502, {
          ok: false, code: 'home_agent_error',
          error: '집 PC 크롬에 전달하지 못했습니다. 에이전트 창을 확인해 주세요.',
        });
      }
    }
    // ---- 프런트 PC 객실 화면(1번 창)·밝히는 CCTV(2번 창) ---------------------
    // GET /api/front-viewer/status — 연결 여부·두 창의 제목/해상도/프레임 시각.
    if (p === '/api/front-viewer/status' && req.method === 'GET') {
      return send(res, 200, { ok: true, ...frontViewerView() });
    }
    // 화면 두 개: 1번 창(보기+터치) / 2번 창(읽기 전용). 폴더 주소로도 열린다.
    if ((p === '/front-viewer' || p === '/front-viewer/' || p === '/cctv/bright' || p === '/cctv/bright/') && req.method === 'GET') {
      const page = p.indexOf('/cctv') === 0
        ? path.join(PUBLIC, 'cctv', 'bright', 'index.html')
        : path.join(PUBLIC, 'front-viewer', 'index.html');
      return fs.readFile(page, (err, data) => {
        if (err) return send(res, 404, { error: '화면 파일을 찾지 못했습니다.' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, must-revalidate' });
        res.end(data);
      });
    }
    // 실시간 화면(MJPEG) — 연결해 두면 계속 프레임이 흐른다.
    if ((p === '/api/front-viewer/stream/smp' || p === '/api/front-viewer/stream/cctv') && req.method === 'GET') {
      return streamFrontViewer(req, res, p.slice('/api/front-viewer/stream/'.length));
    }
    // 한 장 스냅숏(JPEG) — 점검·미리보기용.
    if (/^\/api\/front-viewer\/frame\/(smp|cctv)\.jpg$/.test(p) && req.method === 'GET') {
      const slotId = p.slice('/api/front-viewer/frame/'.length, -'.jpg'.length);
      const snap = frontViewerHub.snapshot(slotId);
      if (!snap) {
        return send(res, 409, {
          ok: false, code: 'no_frame',
          error: '아직 화면이 없습니다. 프런트 PC 뷰어가 창을 고르고 화면을 보내야 합니다.',
        });
      }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': snap.jpeg.length, 'Cache-Control': 'no-store' });
      return res.end(snap.jpeg);
    }
    // 2번 창(밝히는 CCTV) 온디맨드 송출 — 화면의 [▶ CCTV 보기]/[■ 그만 보기] 가 부른다.
    //  시청자가 없으면 프런트 PC 는 이 창을 찍지 않는다(평소 0fps). 끊긴 화면은 유예 뒤 자동 중단.
    if (p === '/api/front-viewer/watch' && req.method === 'POST') {
      let body = {};
      try { body = await readJson(req); } catch (_) {
        return send(res, 400, { ok: false, code: 'bad_json', error: '요청 형식이 올바르지 않습니다.' });
      }
      const slotId = String((body && body.slot) || 'cctv');
      const action = String((body && body.action) || 'start');
      if (!frontViewer.SLOTS[slotId]) {
        return send(res, 400, { ok: false, code: 'bad_slot', error: 'slot 은 cctv(2번 창) 입니다.' });
      }
      const out = action === 'start' ? frontViewerHub.watchStart(slotId)
        : action === 'stop' ? frontViewerHub.watchStop(slotId)
          : { ok: false, status: 400, code: 'bad_action', error: 'action 은 start 또는 stop 입니다.' };
      return send(res, out.status || 400, out);
    }
    // 1번 창 제어 — 터치·클릭·더블클릭·스크롤. 2번 창(cctv)은 403 으로 거부한다.
    if (p === '/api/front-viewer/control' && req.method === 'POST') {
      let body = {};
      try { body = await readJson(req); } catch (_) {
        return send(res, 400, { ok: false, code: 'bad_json', error: '요청 형식이 올바르지 않습니다.' });
      }
      const out = frontViewerHub.control(body && body.slot, body || {});
      return send(res, out.status || 400, out);
    }
    // SMP 객실 상태 일괄처리 매크로 — 퇴실·공실 / 숙박입실 / 대실입실.
    //  { action:'checkout_empty'|'checkin_stay'|'checkin_day',
    //    scope:'room'|'rooms'|'floor3'|'floor5'|'all', room:'302', rooms:['302','305','501'], dryRun?:true }
    //  · rooms 배열을 주면 여러 호실을 골라 팝업 행 순서대로 누른다(scope 생략·'rooms'·'room' 모두).
    //    중복은 한 번만, 없는 호실이 하나라도 섞이면 400(bad_rooms).
    //  · 잘못된 action/scope, scope:'room' 인데 16실 목록에 없는 room → 400
    //  · 프런트 뷰어(smp) 미연결 → 409  (dryRun 은 클릭을 보내지 않으므로 연결 없이도 된다)
    //  · 매크로 실행 중 또 들어오면 → 409(macro_busy)
    if (p === '/api/front-viewer/smp-macro' && req.method === 'POST') {
      let body = {};
      try { body = await readJson(req); } catch (_) {
        return send(res, 400, { ok: false, code: 'bad_json', error: '요청 형식이 올바르지 않습니다.' });
      }
      const bad = smpMacroLib.validateRequest(body || {});
      if (bad) return send(res, bad.status, { ok: false, ...bad });
      if (!(body && body.dryRun) && !frontViewerHub.status().connected) {
        return send(res, 409, {
          ok: false, code: 'front_viewer_offline',
          error: '프런트 PC 뷰어가 연결되어 있지 않습니다. 프런트 PC 에서 HaemilViewer.exe 를 실행해 주세요.',
        });
      }
      const out = await smpMacro.run(body || {});
      return send(res, out.status || 200, out);
    }
    // 창 다시 고르기 — 프런트 PC 화면에 선택 창을 띄운다(제어가 아니라 어느 창이든 허용).
    if (p === '/api/front-viewer/select' && req.method === 'POST') {
      let body = {};
      try { body = await readJson(req); } catch (_) {
        return send(res, 400, { ok: false, code: 'bad_json', error: '요청 형식이 올바르지 않습니다.' });
      }
      const slotId = String((body && body.slot) || '');
      if (!frontViewer.SLOTS[slotId]) {
        return send(res, 400, { ok: false, code: 'bad_slot', error: 'slot 은 smp(1번 창) 또는 cctv(2번 창) 입니다.' });
      }
      if (!frontViewerHub.status().connected) {
        return send(res, 409, { ok: false, code: 'front_viewer_offline', error: '프런트 PC 뷰어가 연결되어 있지 않습니다. 프런트 PC 에서 HaemilViewer.exe 를 실행해 주세요.' });
      }
      const sent = frontViewerHub.requestSelect(slotId);
      return send(res, sent ? 200 : 502, sent
        ? { ok: true, slot: slotId, note: '프런트 PC 화면에서 창을 골라 주세요.' }
        : { ok: false, code: 'select_failed', error: '프런트 PC 로 요청을 보내지 못했습니다.' });
    }
    // ---- 5개 예약처 실시간 현황(읽기 연동 결과) -------------------------------
    // 태경 님 요청(#41623·#41632): "각 예약처별 몇 개 열려있는지 얼마에 열려있는지",
    // "현황과 우리가 열고 닫을 것도". 실행기(sync 작업)가 파트너센터에서 읽어 저장한
    // state.channelLive 를 날짜(또는 한 달) 기준으로 돌려준다. 절대 추측으로 채우지 않고,
    // 읽은 값이 없으면 status:'unknown' 으로 돌려준다(화면은 '-' 표시).
    if (p === '/api/channels/live-status' && req.method === 'GET') {
      const date = url.searchParams.get('date') || businessToday();
      const month = url.searchParams.get('month') || date.slice(0, 7);
      const only = String(url.searchParams.get('channels') || '').split(',').map((s) => s.trim()).filter(Boolean);
      const now = Date.now();
      const list = channels.LIST.filter((c) => only.length === 0 || only.includes(c.id));
      const channelsOut = list.map((c) => {
        const view = channelLive.channelView(state, c.id, { date, now });
        const site = channelSites.byId(c.id);
        const st = queue.channelStatus(state, c.id, { today: date });
        const sess = liveSession(state, c.id, now);
        // 카드에 그릴 상태 문구 — 코드가 있으면 그 코드로, 없으면 상태·화면 글자로 원인을 가른다.
        const cardState = channelStatusText.stateOf({
          status: view.status,
          code: sess.code || (view.session && view.session.code) || null,
          error: view.error,
          hasSession: sess.hasSession,
        });
        return {
          id: c.id, name: c.name, kind: c.kind, partnerUrl: c.partnerUrl,
          capabilities: site ? site.capabilities : null,
          hasSession: sess.hasSession,
          sessionAt: sess.at,
          sessionSource: sess.source,
          sessionCode: sess.code || null,
          lastSyncAt: st.lastSyncAt,
          pendingJobs: st.pendingJobs,
          // 2026-12-12 태경 님 #5 — 원인 구분 문구·다음 행동·버튼 이름.
          stateCode: cardState.code,
          stateLabel: cardState.label,
          stateAction: cardState.action,
          stateTone: cardState.tone,
          retryLabel: cardState.retryLabel,
          ...view,
        };
      });
      // 한 달 캘린더용 — 읽어 둔 날짜별 값(최근 것만).
      const monthDays = {};
      for (const c of list) {
        const entry = (state.channelLive || {})[c.id];
        if (!entry || !entry.days) continue;
        for (const [d, day] of Object.entries(entry.days)) {
          if (!d.startsWith(month)) continue;
          monthDays[d] = monthDays[d] || {};
          const open = (day.products || []).filter((x) => x.open === true).length;
          const closed = (day.products || []).filter((x) => x.open === false).length;
          const remaining = (day.products || []).reduce((a, x) => a + (x.remaining || 0), 0);
          monthDays[d][c.id] = { open, closed, remaining, at: entry.at || null };
        }
      }
      const totals = { remaining: 0, openTypes: 0, closedTypes: 0, live: 0, stale: 0, unknown: 0, sessionExpired: 0 };
      for (const c of channelsOut) {
        totals.remaining += c.summary.remaining || 0;
        totals.openTypes += c.summary.openTypes || 0;
        totals.closedTypes += c.summary.closedTypes || 0;
        if (c.status === 'live') totals.live += 1;
        else if (c.status === 'stale') totals.stale += 1;
        else totals.unknown += 1;
        if (c.error && /세션|로그인/.test(c.error)) totals.sessionExpired += 1;
      }
      return send(res, 200, {
        ok: true, date, month, fetchedAt: new Date(now).toISOString(),
        staleAfterSec: Math.round(channelLive.STALE_MS / 1000),
        types: channelLive.TYPES.map((id) => ({ id, name: channelLive.TYPE_LABEL[id] })),
        channels: channelsOut, monthDays, totals,
        note: '파트너센터에서 실제로 읽어 온 값입니다. 읽은 값이 없으면 unknown("-")이고, 30분이 지나면 stale로 표시합니다.',
      });
    }
    // 현황 새로고침 — 채널별 sync 작업을 큐에 넣는다(실행기가 실제로 읽는다).
    //   body.channels 에 채널 1개만 넣으면 그 카드만 다시 로그인·조회한다(2026-12-12 #6).
    if (p === '/api/channels/live-status/refresh' && req.method === 'POST') {
      const body = await readJson(req);
      const date = body.date || businessToday();
      const targets = channels.resolve(body.channels);
      if (targets.length === 0) return send(res, 400, { ok: false, error: '대상 채널이 없습니다.' });
      const result = queue.createJobs(state, {
        channels: targets, action: 'sync', date, approved: true,
        requestedBy: body.requestedBy || 'ui', note: body.note || '실시간 현황 새로고침',
      });
      persist();
      // 직접 로그인 창이 열려 있거나 브리지가 멈춰 있으면 작업은 큐에만 남는다 —
      // 화면이 '조회 중…'만 보여 주며 기다리지 않도록 이유를 함께 돌려준다.
      const wait = manualLoginView();
      const waitReason = wait.bridgePaused
        ? `앞선 작업 대기 중 (${wait.label ? wait.label + ' ' : ''}수동 로그인이 열려 있음)`
        : null;
      return send(res, 200, {
        ok: true, date, jobs: result.created, skipped: result.skipped,
        bridgePaused: wait.bridgePaused, manualLogin: wait, waitReason,
        note: result.created.length
          ? `${result.created.length}곳 현황 조회를 큐에 넣었습니다.${waitReason ? ` ${waitReason} — 로그인 창을 닫으면 이어서 읽습니다.` : ' 실행기가 파트너센터를 읽으면 화면 값이 채워집니다.'}`
          : `이미 대기 중인 조회 작업이 있어 새로 만들지 않았습니다.${waitReason ? ` ${waitReason}.` : ''}`,
      });
    }
    // 자동 세션 유지(keep-alive)를 지금 한 번 돌린다 — 정상 세션 채널만 대상, 차단 채널은 제외.
    // 브리지 토큰이 있어야 부르므로 화면(공개)에는 열려 있지 않다.
    if (p === '/api/channels/keepalive' && req.method === 'POST') {
      if (!bridgeAuthed()) return needBridge();
      const body = await readJson(req);
      const dryRun = body.dryRun === true;
      const r = runChannelKeepAlive({ reason: body.reason || 'manual', dryRun });
      return send(res, 200, {
        ok: true, enabled: channelKeepAliveInfo.enabled, intervalMs: channelKeepAliveInfo.intervalMs, freshMs: channelKeepAliveInfo.freshMs,
        date: r.date, targets: r.targets, jobs: r.created, skipped: r.skipped, decisions: r.decisions, health: r.health, dryRun,
        note: '정상 세션이 확인된 채널만 가벼운 현황 읽기를 넣습니다. 인증·보안 차단 채널은 제외합니다.',
      });
    }
    // 자동 세션 유지 상태·채널별 건강(health) — 마지막 실행 결과와 주기.
    if (p === '/api/channels/keepalive' && req.method === 'GET') {
      if (!bridgeAuthed()) return needBridge();
      return send(res, 200, {
        ok: true,
        enabled: channelKeepAliveInfo.enabled, intervalMs: channelKeepAliveInfo.intervalMs, freshMs: channelKeepAliveInfo.freshMs,
        lastRunAt: channelKeepAliveInfo.lastRunAt, lastRun: channelKeepAliveInfo.lastRun, created: channelKeepAliveInfo.created,
        lastSkipped: channelKeepAliveInfo.lastSkipped, health: channelKeepAliveInfo.health,
        note: '정상 세션이 확인된 채널만 40분 안팎 주기로 가벼운 현황 읽기를 넣어 세션을 유지합니다.',
      });
    }
    // 채널별 로그인 세션 상태(화면 안내용).
    if (p === '/api/channels/sessions' && req.method === 'GET') {
      const dateParam = url.searchParams.get('date') || businessToday();
      return send(res, 200, {
        ok: true,
        bridge: { bridgeId: state.bridge.bridgeId, lastSeenAt: state.bridge.lastSeenAt },
        channels: channels.LIST.map((c) => {
          const b = (state.bridge.channels || {})[c.id] || {};
          const live = (state.channelLive || {})[c.id] || {};
          const readiness = channelReadiness(c.id);
          const sess = liveSession(state, c.id, Date.now());
          return {
            id: c.id, name: c.name,
            hasSession: sess.hasSession,
            sessionAt: sess.at,
            sessionSource: sess.source,
            seenAt: b.seenAt || null,
            lastSyncAt: b.lastSyncAt || null,
            lastError: b.lastError || live.error || null,
            // 카드와 같은 원인 구분 문구(2026-12-12 #5).
            stateLabel: channelStatusText.stateOf({ code: (live.session && live.session.code) || null, error: b.lastError || live.error || null, hasSession: sess.hasSession }).label,
            configured: readiness.ready,
            configuredSource: readiness.source,
            session: live.session || null,
            capabilities: (channelSites.byId(c.id) || {}).capabilities || null,
            date: dateParam,
          };
        }),
        note: '세션이 없으면 실행기는 session_expired 로 멈추고, 앱은 재로그인 안내를 띄웁니다.',
      });
    }
    // ---- 채널 관리 '한 달 캘린더' (2026-12-12 태경 님 요청) --------------------
    // 날짜별·채널별·객실 타입별로 저장된 판매 설정을 돌려준다. 읽기만 한다
    // (저장도 persist도 하지 않으므로 화면 새로고침만으로 rev가 오르지 않는다).
    if (p === '/api/channels/calendar' && req.method === 'GET') {
      const month = url.searchParams.get('month') || businessToday().slice(0, 7);
      try {
        const data = channelCalendar.monthFor(state, month);
        return send(res, 200, {
          ok: true,
          ...data,
          today: businessToday(),
          types: channelCalendar.TYPES.map((id) => ({ id, name: channelCalendar.TYPE_LABEL[id] })),
          channels: channels.LIST.map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
          maxDates: channelCalendar.MAX_DATES,
          note: '여기 저장된 값은 StayOps의 판매 계획입니다. 실제 파트너센터 반영은 실행 작업 큐 → 브리지가 합니다.',
        });
      } catch (err) {
        return send(res, 400, { ok: false, error: err.message });
      }
    }
    // 선택한 날짜들에 5개 예약처 × 객실 타입 3종 규칙을 한 번에 저장하고,
    // 브리지가 소비할 'bulk-apply' 실행 작업을 만든다.
    //  - 지정한 항목만 덮어쓴다(다른 항목·다른 날짜는 그대로 남는다).
    //  - confirm:true(화면의 [일괄 적용] 버튼)면 브리지 대기, 없으면 승인 대기.
    //  - 실제 파트너센터에 반영됐다고 꾸미지 않는다 — applied:false, evidence 없음.
    //    (파트너 계정·브리지가 연결되지 않아도 저장과 큐 등록까지만 정직하게 한다.)
    if (p === '/api/channels/calendar/apply' && req.method === 'POST') {
      const body = await readJson(req);
      let dates, rules;
      try {
        dates = channelCalendar.normalizeDates(body.dates);
        rules = channelCalendar.normalizeRules(body.rules);
      } catch (err) { return send(res, 400, { ok: false, error: err.message }); }
      const requested = Array.isArray(body.channels) ? body.channels.map((x) => String(x).trim()).filter(Boolean) : [];
      const unknown = requested.filter((id) => !channels.byId(id));
      if (unknown.length) return send(res, 400, { ok: false, error: `없는 채널입니다: ${unknown.join(', ')}` });
      const targets = channels.resolve(requested.length ? requested : channels.PARTNER_CHANNEL_IDS);
      if (targets.length === 0) return send(res, 400, { ok: false, error: '대상 예약처가 없습니다.' });
      const dryRun = body.dryRun === true;
      const confirm = body.confirm === true;
      const perDateFields = channelCalendar.changeCount(rules);
      if (dryRun) {
        return send(res, 200, {
          ok: true, dryRun: true, applied: false,
          preview: {
            dates: dates.length, from: dates[0], to: dates[dates.length - 1],
            channels: targets.map((c) => c.id), types: Object.keys(rules),
            // cells = 실제로 값이 바뀌는 (날짜 × 예약처 × 타입) 칸 수, fields = 그 안의 항목 수
            cells: dates.length * targets.length * Object.keys(rules).length,
            fields: dates.length * targets.length * perDateFields,
          },
          note: '모의 실행입니다. 저장도 큐 등록도 하지 않았습니다.',
        });
      }
      const saved = channelCalendar.apply(state, { dates, channels: targets.map((c) => c.id), rules });
      channelControlLog.push({
        at: saved.at, channel: 'all', action: 'bulk-apply', executor: 'queue',
        dryRun: false, applied: false,
        note: `${dates[0]}~${dates[dates.length - 1]} ${dates.length}일 × ${targets.length}곳 × ${Object.keys(rules).length}타입 (${saved.cells}칸)`,
      });
      const result = queue.createJobs(state, {
        channels: targets, action: 'bulk-apply', date: dates[0], dates, rules: saved.rules,
        dryRun: false, approved: confirm, requestedBy: body.requestedBy || 'ui',
        note: body.note || `${dates.length}일 일괄 적용`,
      });
      persist(); // 저장 + SSE state-changed — 다른 화면이 바로 따라온다
      const needsApproval = result.created.filter((j) => j.status === 'needs_approval').length;
      const pendingBridge = result.created.filter((j) => j.status === 'pending_bridge').length;
      const monthData = channelCalendar.monthFor(state, dates[0].slice(0, 7));
      return send(res, 200, {
        ok: true, dryRun: false, applied: false, confirmed: confirm,
        saved: {
          dates: dates.length, from: dates[0], to: dates[dates.length - 1],
          channels: targets.map((c) => c.id), rules: saved.rules, cells: saved.cells,
        },
        month: monthData.month, days: monthData.days, totals: monthData.totals,
        jobs: result.created, skipped: result.skipped,
        needsApproval, pendingBridge,
        note: `${dates.length}일 × ${targets.length}개 예약처 규칙을 저장했고, 실행 작업 ${result.created.length}건을 ${confirm ? '브리지 대기' : '승인 대기'}로 넣었습니다. 실제 파트너센터에는 아직 반영하지 않았습니다.`,
      });
    }
    // ---- 채널 파트너 계정(아이디·비밀번호) ----------------------------------
    // 비밀번호는 GitHub에 올리지 않고 haemil 서버의 data/channel-secrets.json
    // (권한 600)에만 저장한다. 목록은 마스킹만, 값은 명시적 reveal 요청에만 돌려준다.
    if (p === '/api/channels/credentials' && req.method === 'GET') {
      return send(res, 200, {
        ok: true,
        storage: 'data/channel-secrets.json (서버 로컬, GitHub 미포함)',
        channels: channels.LIST.map((c) => {
          const s = channelSecrets[c.id] || {};
          const acct = (settings.partnerAccounts || {})[c.id] || {};
          return {
            id: c.id, name: c.name,
            loginId: s.loginId || acct.loginId || null,
            passwordSet: Boolean(s.password || acct.password),
            updatedAt: s.updatedAt || acct.updatedAt || null,
          };
        }),
      });
    }
    if (p.startsWith('/api/channels/') && p.endsWith('/credentials')) {
      const channelId = p.split('/')[3];
      if (!channels.byId(channelId)) return send(res, 404, { ok: false, error: `없는 채널입니다: ${channelId}` });
      if (req.method === 'GET') {
        const s = channelSecrets[channelId] || {};
        const acct = (settings.partnerAccounts || {})[channelId] || {};
        const reveal = url.searchParams.get('reveal') === '1';
        return send(res, 200, {
          ok: true, id: channelId,
          loginId: s.loginId || acct.loginId || null,
          password: reveal ? (s.password || acct.password || '') : undefined,
          passwordSet: Boolean(s.password || acct.password),
          updatedAt: s.updatedAt || acct.updatedAt || null,
        });
      }
      if (req.method === 'POST') {
        const body = await readJson(req);
        const prev = channelSecrets[channelId] || {};
        const next = { ...prev };
        if (typeof body.loginId === 'string') next.loginId = body.loginId.trim();
        if (typeof body.password === 'string' && body.password !== '') next.password = body.password;
        if (body.clearPassword === true) delete next.password;
        next.updatedAt = new Date().toISOString();
        channelSecrets[channelId] = next;
        saveChannelSecrets(channelSecrets);
        // 아이디만 설정에 동기화(비밀번호는 state.json에 넣지 않는다).
        if (next.loginId) {
          settings.partnerAccounts = settings.partnerAccounts || {};
          settings.partnerAccounts[channelId] = {
            ...(settings.partnerAccounts[channelId] || {}),
            loginId: next.loginId,
            updatedAt: next.updatedAt,
          };
          persist();
        }
        return send(res, 200, {
          ok: true, id: channelId,
          loginId: next.loginId || null,
          passwordSet: Boolean(next.password),
          updatedAt: next.updatedAt,
          note: '서버 로컬 data/channel-secrets.json 에만 저장했습니다(GitHub 미포함).',
        });
      }
    }
    if (p === '/api/channels/queue' && req.method === 'GET') {
      if (!bridgeAuthed()) return needBridge();
      // 만료된 lease가 실제로 있을 때만 저장한다 — 없으면 저장도 SSE 알림도 없다
      // (화면이 1초마다 새로 불러도 rev가 계속 오르는 순환을 막는다).
      if (queue.expireLeases(state).length) persist();
      const limit = Number(url.searchParams.get('limit') || 20);
      return send(res, 200, { ok: true, jobs: queue.listJobs(state, { status: url.searchParams.get('status'), channel: url.searchParams.get('channel'), limit }) });
    }
    if (p === '/api/channels/jobs' && req.method === 'GET') {
      // 만료된 lease가 실제로 있을 때만 저장한다 — 없으면 저장도 SSE 알림도 없다
      // (화면이 1초마다 새로 불러도 rev가 계속 오르는 순환을 막는다).
      if (queue.expireLeases(state).length) persist();
      const limit = Number(url.searchParams.get('limit') || 20);
      return send(res, 200, { ok: true, jobs: queue.listJobs(state, { status: url.searchParams.get('status'), channel: url.searchParams.get('channel'), limit }) });
    }
    // 원클릭 3버튼의 공통 진입점. dryRun이면 모의 실행으로 기록만 하고 브리지로 넘기지 않는다.
    // 실제 실행은 confirm:true(사람이 버튼으로 승인) 또는 autoCloseChannels 토글이 켜진 경우에만 큐에 넣는다.
    if ((p === '/api/channels/close-today' || p === '/api/channels/open-today' || p === '/api/channels/sync') && req.method === 'POST') {
      const body = await readJson(req);
      const action = p.endsWith('close-today') ? 'close-today' : (p.endsWith('open-today') ? 'open-today' : 'sync');
      // date 하나가 원칙이다. 예전 화면이 보내던 dateFrom/dateTo(기간)는 기간별 작업을 만들지 않으므로
      // 날짜를 고를 때는 date를 쓴다. dateFrom만 온 경우(구버전 화면)에는 시작일로 처리해
      // '오늘'이 아닌 엉뚱한 날짜를 동기화하지 않게 한다.
      const date = body.date || body.dateFrom || businessToday();
      const dryRun = body.dryRun === true;
      const confirm = body.confirm === true;
      const targets = channels.resolve(body.channels);
      if (targets.length === 0) return send(res, 400, { ok: false, error: '대상 채널이 없습니다.' });
      const approved = confirm || (action === 'close-today' && Boolean(settings.autoCloseChannels));
      const result = queue.createJobs(state, {
        channels: targets, action, date, dryRun, approved, remaining: body.remaining == null ? null : body.remaining,
        requestedBy: body.requestedBy || 'ui',
        note: body.note || null,
      });
      persist();
      if (dryRun) {
        channelControlLog.push({ at: new Date().toISOString(), channel: 'all', action: `dry-${action}`, executor: 'queue', dryRun: true, applied: false, note: `${result.created.length}건 모의 실행` });
        persist();
      }
      // 입력이 잘못돼 작업을 하나도 못 만들었으면 성공으로 꾸미지 않는다.
      const invalid = result.skipped.filter((s) => s.reason === 'invalid');
      if (result.created.length === 0 && invalid.length === result.skipped.length && invalid.length > 0) {
        return send(res, 400, {
          ok: false, error: invalid.map((s) => s.error).filter(Boolean).join(' / ') || '입력이 올바르지 않아 작업을 만들지 않았습니다.',
          code: invalid[0].code || 'invalid', action, date, skipped: result.skipped,
        });
      }
      return send(res, 200, {
        ok: true, dryRun, approved, action, date,
        jobs: result.created,
        skipped: result.skipped,
        needsApproval: result.created.filter((j) => j.status === 'needs_approval').length,
        pendingBridge: result.created.filter((j) => j.status === 'pending_bridge').length,
        note: dryRun ? '모의 실행입니다. 실제 파트너센터에는 아무것도 적용하지 않았습니다.'
          : (approved ? '작업을 큐에 넣었습니다. 브리지가 가져가면 실제로 적용합니다.' : '승인이 필요합니다(confirm:true 또는 autoCloseChannels).'),
      });
    }
    // 채널별 동기화 단축 경로: POST /api/channels/:id/sync
    // (열기/닫기는 아래 기존 /api/channels/:id/open|close 가 파트너 계정 확인까지 담당한다.)
    if (p.startsWith('/api/channels/') && p.split('/')[4] === 'sync' && req.method === 'POST') {
      const parts = p.split('/');
      const adapter = channels.byId(parts[3]);
      if (!adapter) return send(res, 404, { ok: false, error: `없는 채널입니다: ${parts[3]}` });
      const body = await readJson(req);
      const action = 'sync';
      const date = body.date || businessToday();
      const dryRun = body.dryRun === true;
      const approved = body.confirm === true || (action === 'close-today' && Boolean(settings.autoCloseChannels));
      const result = queue.createJobs(state, { channels: [adapter], action, date, dryRun, approved, requestedBy: body.requestedBy || 'ui' });
      persist();
      return send(res, 200, { ok: true, action, date, dryRun, approved, jobs: result.created, skipped: result.skipped });
    }
    // 브리지: 작업 가져가기 → heartbeat → complete
    if (p.startsWith('/api/channels/jobs/') && p.endsWith('/claim') && req.method === 'POST') {
      if (!bridgeAuthed()) return needBridge();
      // 직접 로그인 창이 브리지와 같은 크롬 프로필을 쓰고 있다 — 창을 닫을 때까지 claim을 막는다.
      const pause = manualLoginView();
      if (pause.active) {
        return send(res, 409, {
          ok: false, code: 'bridge_paused',
          error: `${pause.label || pause.channelId} 직접 로그인 중입니다. 로그인 창을 닫은 뒤 다시 시도하세요.`,
          manualLogin: pause,
        });
      }
      const id = p.split('/')[4];
      const body = await readJson(req);
      try {
        const lease = queue.claimJob(state, id, { bridgeId: body.bridgeId || null, leaseMs: body.leaseMs });
        persist();
        return send(res, 200, { ok: true, ...lease });
      } catch (err) {
        return send(res, err.code === 'no_job' ? 404 : 409, { ok: false, error: err.message, code: err.code || 'claim_failed' });
      }
    }
    if (p.startsWith('/api/channels/jobs/') && p.endsWith('/heartbeat') && req.method === 'POST') {
      if (!bridgeAuthed()) return needBridge();
      const id = p.split('/')[4];
      const body = await readJson(req);
      try { const r = queue.heartbeatJob(state, id, { leaseToken: body.leaseToken, leaseMs: body.leaseMs }); persist(); return send(res, 200, r); }
      catch (err) { return send(res, err.code === 'no_job' ? 404 : 409, { ok: false, error: err.message, code: err.code || 'heartbeat_failed' }); }
    }
    if (p.startsWith('/api/channels/jobs/') && p.endsWith('/complete') && req.method === 'POST') {
      if (!bridgeAuthed()) return needBridge();
      const id = p.split('/')[4];
      const body = await readJson(req);
      try {
        const r = queue.completeJob(state, id, { leaseToken: body.leaseToken, ok: body.ok === true, applied: body.applied === true, evidence: body.evidence || null, error: body.error || null });
        // 실행기가 실제로 읽어 온 현황을 state.channelLive 에 반영한다(없으면 아무 것도 하지 않는다).
        const ev = body.evidence || null;
        if (ev && ev.live) {
          const ingested = channelLive.ingestEvidence(state, r.job.channel, ev);
          if (ingested) channelControlLog.push({ at: new Date().toISOString(), channel: r.job.channel, action: 'live-sync', executor: 'executor', dryRun: false, applied: false, note: `현황 ${Object.keys((ev.live && ev.live.days) || {}).length}일 읽음` });
        } else if (!body.ok && ev && ['session_expired', 'captcha_required', 'otp_required', 'account_locked', 'bad_credentials', 'login_timeout', 'bot_challenge', 'login_failed'].includes(ev.code)) {
          channelLive.setError(state, r.job.channel, ev.error || '로그인 세션이 만료되었습니다.', { session: { ok: false, at: new Date().toISOString(), code: ev.code } });
        }
        persist();
        return send(res, 200, { ok: true, job: r.job });
      } catch (err) { return send(res, err.code === 'no_job' ? 404 : 409, { ok: false, error: err.message, code: err.code || 'complete_failed' }); }
    }
    // 브리지 생존 보고(세션 보유 여부·마지막 동기화).
    if ((p === '/api/channels/bridge/heartbeat' || p === '/api/channels/bridge/presence') && req.method === 'POST') {
      if (!bridgeAuthed()) return needBridge();
      const body = await readJson(req);
      const r = queue.bridgeSeen(state, { bridgeId: body.bridgeId || null, channel: body.channel || null, hasSession: body.hasSession, lastSyncAt: body.lastSyncAt || null });
      persist();
      return send(res, 200, r);
    }
    // 날짜별 자동 차단 기록 (15개 이상 예약 시 자동 닫기, 취소·조기 퇴실 시 재오픈).
    if (p === '/api/channels/blocks' && req.method === 'GET') {
      const date = url.searchParams.get('date');
      const list = date ? channelBlocks.filter(b => b.date === date) : channelBlocks;
      return send(res, 200, { blocks: list, active: list.filter(b => b.active) });
    }
    // --- 파트너 채널 열기/닫기 (예약 열기/닫기 버튼) ---
    // POST /api/channels/:id/open | /close — 지금은 dry-run/스텁.
    // 실제 동작은 파트너센터를 자동 브라우저(Playwright)로 조작하는
    // 어댑터 진입점(lib/adapters.js BrowserExecutor)에서 수행한다.
    // 오라클 1GB 서버에서 브라우저를 돌리면 무거우니 실행기 위치는
    // 설정(browserExecutor.location: oracle | motel-pc | haemil-server | custom)으로
    // 바꿀 수 있다. 실제 브라우저 실행·로그인 전에는 applied:false를 반환한다.
    if (p.startsWith('/api/channels/') && (p.endsWith('/open') || p.endsWith('/close')) && req.method === 'POST') {
      const parts = p.split('/');
      const channelId = parts[3];
      const action = parts[4]; // 'open' | 'close'
      const channel = CONFIG.channels.find(c => c.id === channelId);
      if (!channel) return send(res, 404, { error: `없는 채널입니다: ${channelId}` });
      if (!['naver', 'yeogi', 'nol', 'kkulstay', 'agoda'].includes(channelId)) {
        return send(res, 400, { error: `채널 열기/닫기 대상이 아닙니다: ${channel.name} (파트너 채널만 가능)` });
      }
      const readiness = channelReadiness(channelId);
      const adapter = channels.byId(channelId);
      if (!readiness.ready || !adapter) {
        return send(res, 409, {
          error: `${channel.name} 실행 준비가 되지 않았습니다. 설정 탭에서 파트너 계정 아이디를 입력하거나, 브리지가 로그인 세션을 보고하면 실행할 수 있습니다.`,
          channel: channelId, missing: 'channelIdentity', readiness,
          executor: settings.browserExecutor || { location: 'oracle', host: '' },
          dryRun: true, applied: false,
        });
      }
      const body = await readJson(req);
      const date = body.date || businessToday();
      const dryRun = body.dryRun === true;
      const queueAction = action === 'open' ? 'open-today' : 'close-today';
      // 실행 큐에 바로 넣지 않고, 사람의 승인(confirm:true)이나 자동 마감 토글이 있을 때만 브리지로 넘긴다.
      const approved = body.confirm === true || (queueAction === 'close-today' && Boolean(settings.autoCloseChannels));
      const executor = settings.browserExecutor || { location: 'oracle', host: '' };
      const result = queue.createJobs(state, {
        channels: [adapter], action: queueAction, date, dryRun, approved, remaining: body.remaining == null ? null : body.remaining,
        requestedBy: body.requestedBy || 'ui', note: body.note || null,
      });
      const job = result.created[0] || null;
      channelControlLog.push({
        at: new Date().toISOString(), channel: channelId, action: queueAction,
        executor: executor.location, host: executor.host || null, dryRun, applied: false,
        note: job ? `작업 ${job.id} (${job.status})` : `중복 작업으로 생략(${(result.skipped[0] || {}).reason || 'duplicate'})`,
      });
      persist();
      return send(res, 200, {
        ok: true, channel: channelId, channelName: channel.name, action, queueAction, date,
        dryRun, approved, applied: false,
        executor, loginId: readiness.identifier, readiness,
        job, jobs: result.created, skipped: result.skipped,
        needsApproval: result.created.filter((j) => j.status === 'needs_approval').length,
        pendingBridge: result.created.filter((j) => j.status === 'pending_bridge').length,
        note: dryRun ? '모의 실행입니다. 실제 파트너센터에는 아무것도 적용하지 않았습니다.'
          : (approved ? '실행 작업을 큐에 넣었습니다. 브리지가 가져가면 실제로 적용합니다.'
            : '승인이 필요합니다(confirm:true 또는 autoCloseChannels).'),
      });
    }
    if (p === '/api/bookings' && req.method === 'GET') {
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      let list = bookings;
      if (from) list = list.filter(b => b.checkOut > from);
      if (to) list = list.filter(b => b.checkIn < to);
      return send(res, 200, withOverbooked(list));
    }
    if (p === '/api/bookings' && req.method === 'POST') {
      const body = await readJson(req);
      const kind = body.kind === 'dayuse' ? 'dayuse' : 'stay';
      if (!body.checkIn || !body.checkOut) return send(res, 400, { error: 'checkIn, checkOut가 필요합니다.' });
      if (!isValidYmd(body.checkIn) || !isValidYmd(body.checkOut)) {
        return send(res, 400, { error: `날짜는 YYYY-MM-DD 형식의 실제 날짜여야 합니다: ${body.checkIn} ~ ${body.checkOut}`, code: 'bad_date' });
      }
      // '2027-03-01T15:00:00' 처럼 시각이 붙어 와도 저장은 날짜만 한다
      // (그대로 저장하면 날짜 비교·캘린더 종일 일정이 어긋난다).
      body.checkIn = String(body.checkIn).slice(0, 10);
      body.checkOut = String(body.checkOut).slice(0, 10);
      if (kind === 'dayuse' && body.checkOut < body.checkIn) return send(res, 400, { error: '체크아웃은 체크인보다 빠를 수 없습니다.' });
      // 대실 시간(현장 5시간 대실)은 기존 예약과 같은 timeRange 형식으로만 저장한다.
      //   {startHour, startMin?, endHour, endMin?} · '14:00 ~ 19:00' → 정규화, 읽을 수 없으면 400.
      if (kind === 'dayuse') {
        if (body.timeRange == null || body.timeRange === '') {
          body.timeRange = null;
        } else {
          const tr = normalizeTimeRange(body.timeRange);
          if (!tr) return send(res, 400, { error: '대실 시간은 14:00~19:00 형식(또는 {startHour,endHour})이어야 합니다.', code: 'bad_time_range' });
          body.timeRange = tr;
        }
      }
      if (kind !== 'dayuse' && nights(body.checkIn, body.checkOut) < 1) return send(res, 400, { error: '체크아웃은 체크인보다 하루 이상 뒤여야 합니다.' });
      // 객실 지정(roomId)이 있으면 그 방으로, 없으면 타입 단위로 예약한다.
      // 타입 단위: typeId(디럭스/미니) 또는 kind(대실)로 예약하면 해당 날짜에
      // 빈 호실을 자동 배정하고, 빈 호실이 없으면 거부하지 않고
      // 미배정(unassigned)으로 저장한다.
      let roomId = body.roomId || null;
      let roomChanged = false;
      let originalRoomId = null;
      let autoAssigned = false;
      let note = null;
      if (roomId) {
        const room = CONFIG.rooms.find(r => r.id === roomId);
        if (!room) return send(res, 400, { error: `없는 객실입니다: ${roomId}` });
        if (kind === 'stay') {
          const clash = findConflict(roomId, body.checkIn, body.checkOut);
          if (clash) {
            // 겹치면 무조건 오버부킹이 아니라, 먼저 다른 빈 호실로 재배정 시도.
            const alt = findFreeRoom(body.typeId || room.typeId, body.checkIn, body.checkOut, 'stay', roomId);
            if (alt) {
              roomChanged = true; originalRoomId = roomId; roomId = alt.id;
              note = `${room.number}호에 겹치는 예약(${clash.id})이 있어 빈 ${alt.number}호로 재배정했습니다.`;
            } else {
              // 빈 호실이 하나도 없을 때만 오버부킹으로 저장 (409 거부 안 함).
              note = `${room.number}호에 겹치는 예약(${clash.id})이 있고 빈 호실이 없어 오버부킹으로 저장했습니다.`;
            }
          }
        }
      } else {
        if (kind !== 'dayuse' && !['DLX', 'MINI'].includes(body.typeId)) {
          return send(res, 400, { error: '객실 지정이 없으면 typeId(디럭스/미니)가 필요합니다.' });
        }
        // 화면에서 '미배정'을 골라 넣은 예약(noAutoAssign)은 빈 방을 임의로 잡지 않는다
        // — 태경님 요청(2026-12-13): + 예약 추가 기본은 미배정, 방은 골랐을 때만.
        if (body.noAutoAssign === true || body.autoAssign === false || body.assignment === 'unassigned') {
          roomId = null;
          note = '미배정으로 저장했습니다. 호실 카드·오늘 일정에서 배정할 수 있습니다.';
        } else {
          const alt = findFreeRoom(body.typeId || null, body.checkIn, body.checkOut, kind);
          if (alt) { roomId = alt.id; autoAssigned = true; }
          else { note = '빈 호실이 없어 미배정(unassigned)으로 저장했습니다.'; }
        }
      }
      const type = CONFIG.roomTypes.find(t => t.id === body.typeId)
        || (roomId ? CONFIG.roomTypes.find(t => t.id === CONFIG.rooms.find(r => r.id === roomId).typeId) : null)
        || CONFIG.roomTypes[0];
      const n = kind === 'dayuse' ? 0 : nights(body.checkIn, body.checkOut);
      // 대실 요금은 30,000원이 기본 — 손님이 다른 금액(25,000 등)을 넣었으면 그 값을 쓴다.
      // (태경님 2026-12-13: "대실 요금은 30,000원")
      const price = kind === 'dayuse'
        ? (parseWonInput(body.pricePerNight) || CONFIG.dayuseBasePrice)
        : (parseWonInput(body.pricePerNight) || type.basePrice);
      // 채널: '직접/전화'(manual)는 폐지 — 제목/이름에 '카드'가 있으면 카드, 아니면 현금.
      const channel = normalizeBookingChannel(body.channel, body.calendarTitle, body.guestName);
      const nb = { id: 'B' + String(nextBooking++).padStart(4, '0'), roomId, typeId: type.id, channel, guestName: body.guestName || '손님', checkIn: body.checkIn, checkOut: body.checkOut, pricePerNight: price, totalPrice: kind === 'dayuse' ? price : price * n, status: 'confirmed', source: body.source || 'manual', kind, assignment: roomId ? 'assigned' : 'unassigned', roomChanged, originalRoomId, transport: body.transport || null, timeRange: body.timeRange || null, calendarEventId: body.calendarEventId || null, calendarTitle: body.calendarTitle || null };
      bookings.push(nb);
      // + 예약 추가로 넣은 수기 예약은 구글 캘린더에도 종일 일정을 바로 만든다(태경님 2026-12-12).
      // 이미 캘린더 일정(eventId)을 가진 예약이면 만들지 않는다(중복 방지).
      let createWrite = null;
      if (!nb.calendarEventId) {
        nb.calendarTitle = nb.calendarTitle || buildCalendarTitle({
          roomNumber: roomId ? (roomById(roomId) || {}).number || null : null,
          typeId: nb.typeId, kind: nb.kind, guestName: nb.guestName,
          channel: nb.channel, transport: nb.transport, timeRange: nb.timeRange,
        });
        createWrite = enqueueCalendarCreate(nb, nb.calendarTitle);
      }
      const blockChanges = refreshAutoBlocks(kind === 'dayuse' ? [body.checkIn] : datesInRange(body.checkIn, body.checkOut));
      persist();
      // 대실 줄 방(태경님 2026-12-16) — 방금 들어온 대실은 '새로 들어온 대실'이라
      // 입실 시각이 아직 안 됐다면 줄 방으로 먼저 보낸다(forceIds).
      // 새 예약 일정(createWrite)보다 먼저 돌려야 캘린더가 옛 호실 제목으로 만들어지지 않는다
      // — enqueueCalendarWrite가 아직 안 나간 create 쓰기의 제목을 새 제목으로 고쳐 준다.
      if (kind === 'dayuse') {
        const qr = await refreshDayuseQueue({ reason: 'booking-create', forceIds: [nb.id] });
        if (qr.moves.length) persist();
      }
      // 즉시 반영: 웹훅이 있으면 이 요청안에서 바로 만들어 eventId를 받아 둔다.
      if (createWrite) { await flushWritesNow([createWrite]); persist(); }
      // 새 예약 알림 — 이 요청에서 실제로 만들어진 예약 1건만 보낸다(수정·재시작에는 울리지 않는다).
      queueBookingPush([nb], 'manual');
      const over = overbookedIds();
      const calendarCreate = createWrite ? {
        status: calendarWriteStatus(createWrite),
        writeId: createWrite.id,
        eventId: nb.calendarEventId || null,
        title: nb.calendarTitle || null,
        date: createWrite.date || null,
        endDate: createWrite.endDate || null,
        allDay: true,
        note: calendarNoteFor(createWrite, '새 예약 일정'),
      } : { status: 'none', writeId: null, eventId: nb.calendarEventId || null, title: nb.calendarTitle || null, note: nb.calendarEventId ? '이미 캘린더 일정과 연결된 예약이라 새 일정을 만들지 않았습니다.' : '캘린더 일정을 만들 날짜가 없어 로컬에만 저장했습니다.' };
      return send(res, 201, { ...nb, overbooked: over.has(nb.id), autoAssigned, note, autoBlockChanges: blockChanges, calendarCreate });
    }
    if (p.startsWith('/api/bookings/') && p.endsWith('/assign-room') && req.method === 'POST') {
      const id = p.split('/')[3];
      const body = await readJson(req);
      const b = bookings.find(x => x.id === id);
      if (!b) return send(res, 404, { error: '예약이 없습니다.' });
      // roomId 없이 {auto:true}면 연박을 우선 방(302~308)부터 자동 배정한다.
      const wantsAuto = !body.roomId || body.auto === true;
      let room = body.roomId ? CONFIG.rooms.find(r => r.id === body.roomId) : null;
      if (!wantsAuto && !room) return send(res, 400, { error: `없는 객실입니다: ${body.roomId}` });
      // 미배정 → 이미 손님이 있는 방: '쌓기'(2단·3단 겹침).
      //   {stack:true}로 오면 1박 손님 연쇄 이동·겹침 거절 대신 그 방에 그대로 겹쳐 넣는다
      //   (태경님 2026-12-12: "미배정이든 대실이든 유숙방에 끌어다 놓으면 같이 쌓이게").
      //   겹침은 막지 않되 객실 타입 제약은 그대로 지킨다 — 미니룸에 디럭스는 안 들어간다.
      const wantsStack = body.stack === true || body.overlap === 'stack';
      const oldTitle = b.calendarTitle;
      const fromRoomId = b.roomId || null;
      // 되돌리기(Undo)용: 바뀌기 전의 호실·제목을 먼저 적어 둔다.
      const undoBefore = newUndoCollector();
      undoBefore.snap(b);
      // 연박(2박 이상)은 우선 방(302·303·305·306·307·308) → 1박 손님을 501~508로
      // 연쇄 이동 → 그래도 막히면 "지정된 연박 배정으로 인해 변경 불가".
      const movedStays = [];
      const shiftWrites = [];
      const nNights = stayNights(b);
      if (wantsStack && !room) return send(res, 400, { error: '겹쳐 넣을 호실을 지정해 주세요.', code: 'room_required' });
      if (wantsStack && room && !stackTypeFits(b.typeId, room.typeId)) {
        return send(res, 409, {
          error: `${room.number}호는 ${room.typeId === 'MINI' ? '미니룸' : '좁은 방'}이라 ${b.guestName || '이 예약'}을 겹쳐 넣을 수 없습니다.`,
          code: 'type_mismatch',
          blockedRoomId: room.id,
        });
      }
      if (!wantsStack && nNights >= 2 && (wantsAuto || (room && room.id !== b.roomId))) {
        const plan = planLongStayAssign(b, wantsAuto ? null : room.id);
        if (plan.error) return send(res, 409, { error: plan.error, code: plan.code, blockedRoomId: plan.blockedRoomId || null });
        for (const mv of plan.moves) {
          const x = bookings.find(v => v.id === mv.bookingId);
          const to = roomById(mv.toRoomId);
          if (!x || !to) continue;
          undoBefore.snap(x); // 연쇄 이동하는 1박 손님도 되돌릴 수 있게
          const xOld = x.calendarTitle;
          const from = x.roomId;
          x.roomId = to.id;
          x.assignment = 'assigned';
          x.calendarTitle = titleForRoom(x, to.number);
          const shiftWrite = enqueueCalendarWrite(x, xOld, x.calendarTitle, 'long-stay-shift');
          if (shiftWrite) shiftWrites.push(shiftWrite);
          // 연장이 걸린 1박 손님이면 노란 연장 일정 제목의 호실도 따라 바꿔야 한다.
          const shiftExt = refreshExtensionWrite(x, 'long-stay-shift');
          if (shiftExt) shiftWrites.push(shiftExt);
          movedStays.push({ id: x.id, guestName: x.guestName, from, to: to.id, note: '1박 손님을 빈 방으로 옮김' });
        }
        room = roomById(plan.roomId);
      } else if (!room) {
        return send(res, 400, { error: '자동 배정은 연박(2박 이상)에만 됩니다. 호실을 지정해 주세요.' });
      }
      b.roomId = room.id;
      b.assignment = 'assigned';
      // 배정은 호실만 바꾼다. 상품/요금 타입(typeId)은 예약 제목이 정한 값을
      // 유지한다 — 미니로 결제한 예약을 디럭스 호실에 넣어도 요금은 미니.
      // (잔여 객실은 배정된 호실의 타입 기준으로 차감된다: remaining())
      // 상품 타입이 비어 있는 예약만 호실 타입으로 채운다.
      if (!b.typeId && room.typeId) b.typeId = room.typeId;
      // 캘린더 이벤트 제목 앞에 호실 붙이기: "미니-윤승주(때)차" → "301미니-윤승주(때)차"
      // 이미 호실이 붙은 제목은 앞 3자리만 새 호실로 바꾼다(뒷부분 원본 보존).
      const newTitle = titleForRoom(b, room.number);
      b.calendarTitle = newTitle;
      // 실제 구글 캘린더 제목 수정: 웹훅이 있으면 바로, 없으면 30분 백업이 큐를 처리한다.
      const write = enqueueCalendarWrite(b, oldTitle, newTitle, 'assign-room');
      // 연장이 걸린 예약이면 노란 연장 일정 제목도 새 호실로 다시 쓴다.
      const extWrite = refreshExtensionWrite(b, 'assign-room');
      const delaySec = Math.round(CAL_DELAY_MS / 1000);
      // 이번 변경을 실행취소할 수 있도록 스냅샷을 쌓는다(연쇄 이동 포함).
      const fromNo = fromRoomId ? String((roomById(fromRoomId) || {}).number || fromRoomId.replace(/^R/, '')) : '미배정';
      // 그 방에 이미 있던 다른 예약 수 — 쌓기(2단·3단)면 응답에 함께 알린다.
      const stackCount = stackedCountOn(room.id, b);
      const stacked = wantsStack && stackCount > 0;
      const undoSummary = stacked
        ? `${room.number}호에 겹쳐 배정(${b.guestName}) · ${stackCount + 1}단`
        : movedStays.length
          ? `${fromNo}→${room.number}호 배정 · 1박 손님 ${movedStays.length}명 이동`
          : (fromRoomId && fromRoomId !== room.id
            ? `${fromNo}→${room.number}호 방 이동(${b.guestName})`
            : `${fromNo === '미배정' ? '' : fromNo + '→'}${room.number}호 배정(${b.guestName})`);
      pushUndoEntry('assign-room', undoSummary, undoBefore.list, [write, extWrite, ...shiftWrites].map(w => w && w.id));
      persist();
      // 캘린더는 즉시 반영한다 — 이 요청 안에서 바로 보내고, 실행취소는 되돌림 쓰기를 즉시 보낸다.
      await flushWritesNow([write, extWrite, ...shiftWrites]);
      persist();
      const calendarUpdate = {
        status: calendarWriteStatus(write),
        writeId: write ? write.id : null, eventId: b.calendarEventId || null,
        oldTitle, newTitle,
        scheduledAt: write ? write.scheduledAt : null,
        sentAt: write && write.status === 'done' ? write.completedAt : null,
        delaySec: write ? delaySec : 0,
        note: !write
          ? '호실이 그대로라 캘린더 제목도 바뀌지 않았습니다.'
          : calendarNoteFor(write, '호실 제목'),
      };
      return send(res, 200, {
        booking: { ...b, overbooked: overbookedIds().has(b.id) },
        // 배정된 호실의 타입(재고 차감 기준)과 상품 타입(요금 기준)을 함께 돌려준다.
        roomTypeId: room.typeId || null, productTypeId: b.typeId || null,
        calendarTitle: newTitle, calendarUpdate,
        // 이번 변경으로 되돌릴 수 있는 내역(프론트 '실행취소' 버튼)
        undo: { count: undoHistory.length, summary: undoSummary },
        // 연박 배정으로 1박 손님을 옮겼으면 누가 어디로 갔는지 알려준다.
        movedStays,
        // 이미 손님이 있는 방에 겹쳐 넣었는가 — 2단·3단으로 쌓이고 각자 따로 뺄 수 있다.
        stacked,
        stackCount: stacked ? stackCount + 1 : 1,
        note: stacked
          ? `${room.number}호에 겹쳐 배정: ${stackCount + 1}단(기존 ${stackCount}건 + 이번 1건) — 각 카드를 따로 끌어 옮기거나 입실 취소할 수 있습니다.`
          : (movedStays.length
            ? `연박 배정: ${movedStays.map(m => `${m.guestName} ${roomById(m.from)?.number || m.from}→${roomById(m.to)?.number || m.to}`).join(', ')}`
            : null),
      });
    }
    // 입실 취소 — 그 예약의 호실을 비우고 미배정으로 되돌린다(방 초기화).
    //   POST /api/bookings/:id/unassign-room
    //   - roomId → null, assignment → 'unassigned' (미배정 목록에 다시 나타난다)
    //   - 걸려 있던 호실 연장(노란 일정)도 함께 정리한다
    //   - 캘린더 제목에서 앞 호실 번호를 뗀다: "306디럭스-황선민(때)도" → "디럭스-황선민(때)도"
    //     → 1분 지연 큐로 구글 캘린더에도 반영(그 사이 실행취소하면 보내지 않는다)
    //   - 실행취소(POST /api/bookings/undo)로 호실·제목·연장이 그대로 돌아온다
    if (p.startsWith('/api/bookings/') && p.endsWith('/unassign-room') && req.method === 'POST') {
      const id = p.split('/')[3];
      const b = bookings.find(x => x.id === id);
      if (!b) return send(res, 404, { error: '예약이 없습니다.' });
      if (b.status !== 'confirmed') return send(res, 409, { error: '취소된 예약은 입실 취소할 수 없습니다.', code: 'not_confirmed' });
      if (!b.roomId) return send(res, 409, { error: '이미 미배정인 예약입니다.', code: 'already_unassigned' });
      const room = roomById(b.roomId);
      const roomLabel = room ? room.number + '호' : String(b.roomId).replace(/^R/, '') + '호';
      const oldTitle = b.calendarTitle || null;
      const before = newUndoCollector();
      before.snap(b);
      // 걸려 있던 연장 — 노란 일정 제목·날짜를 먼저 적어 둔다(호실을 비우기 전에).
      const prevExt = b.extension ? { ...b.extension } : null;
      const prevExtTitle = prevExt ? (prevExt.calendarTitle || extensionCalendarTitle(b, room, prevExt)) : null;
      const prevExtDate = prevExt ? extensionEventDateFor(b, prevExt) : null;
      // 아직 구글에 안 나간 연장 쓰기는 이번 결정으로 대체한다.
      for (const w of calendarWrites) {
        if (w.kind === 'extension' && w.bookingId === b.id && (w.status === 'delayed' || w.status === 'pending')) {
          w.status = 'cancelled';
          w.cancelledAt = new Date().toISOString();
          w.resultNote = 'superseded(입실 취소)';
        }
      }
      // 아직 안 나간 배정·이동 쓰기도 같은 이유로 대체한다(입실 취소 제목이 최종 상태).
      for (const w of calendarWrites) {
        if (w.kind !== 'extension' && w.bookingId === b.id && (w.status === 'delayed' || w.status === 'pending')) {
          w.status = 'cancelled';
          w.cancelledAt = new Date().toISOString();
          w.resultNote = 'superseded(입실 취소)';
        }
      }
      // 미배정 제목: 원본 제목의 앞 호실 번호만 뗀다(뒷부분 원본 보존).
      const rawTitle = String(oldTitle || '');
      const newTitle = (rawTitle && (parseCalendarTitle(rawTitle) || /^(30[1-9]|50[1-9])\s*/.test(rawTitle)))
        ? removeRoomNumber(rawTitle)
        : buildCalendarTitle({ roomNumber: null, typeId: b.typeId, kind: b.kind, guestName: b.guestName, channel: b.channel, transport: b.transport, timeRange: b.timeRange });
      b.roomId = null;
      b.assignment = 'unassigned';
      b.extension = null;
      // 퇴실 표시도 함께 지운다 — 미배정 칸에 다시 올라온 예약이 '퇴실' 카드로 보이면 안 된다.
      b.checkedOut = false;
      b.checkedOutAt = null;
      b.checkedOutDate = null;
      b.calendarTitle = newTitle;
      // 연장 노란 일정 지우기(있었을 때만)
      const extWrite = prevExt
        ? enqueueExtensionWrite(b, {
          action: 'delete',
          eventId: prevExt.calendarEventId || null,
          date: prevExtDate,
          oldSummary: prevExtTitle,
          prev: { summary: prevExtTitle, date: prevExtDate, eventId: prevExt.calendarEventId || null },
          reason: 'unassign-room',
        })
        : null;
      const write = enqueueCalendarWrite(b, oldTitle, newTitle, 'unassign-room');
      const summary = `${roomLabel} ${b.guestName} 입실 취소 → 미배정${prevExt ? ' (연장 정리)' : ''}`;
      pushUndoEntry('unassign-room', summary, before.list, [write, extWrite].map(w => w && w.id));
      persist();
      // 캘린더 반영도 즉시 — 호실 번호 때기·연장 일정 지우기를 바로 보낸다.
      await flushWritesNow([write, extWrite]);
      persist();
      const delaySec = Math.round(CAL_DELAY_MS / 1000);
      return send(res, 200, {
        ok: true,
        booking: { ...b },
        fromRoomId: room ? room.id : null,
        calendarTitle: newTitle,
        extensionRemoved: Boolean(prevExt),
        extensionCalendar: extWrite
          ? { action: 'delete', writeId: extWrite.id, status: calendarWriteStatus(extWrite), title: prevExtTitle, date: prevExtDate, scheduledAt: extWrite.scheduledAt, delaySec }
          : null,
        calendarUpdate: {
          status: calendarWriteStatus(write),
          writeId: write ? write.id : null,
          eventId: b.calendarEventId || null,
          oldTitle, newTitle,
          scheduledAt: write ? write.scheduledAt : null,
          sentAt: write && write.status === 'done' ? write.completedAt : null,
          delaySec: write ? delaySec : 0,
          note: !write
            ? '캘린더 제목이 그대로라 바뀌지 않았습니다.'
            : calendarNoteFor(write, '미배정 제목'),
        },
        undo: { count: undoHistory.length, summary },
      });
    }
    // 미배정 예약 삭제(휴지통) — 미배정 칸 아래 휴지통에 끌어다 놓은 예약을 지운다.
    //   DELETE /api/bookings/:id
    //   - **미배정(roomId 없음) · 화정** 예약만 지울 수 있다.
    //     호실에 앉은 예약은 먼저 [입실 취소]로 미배정으로 빼야 한다(방·캘린더 제목이 엉키지 않게).
    //   - state에서 배열째 지우지 않고 status='cancelled' · deleted=true로 남긴다.
    //     캘린더 동기화가 살아 있는 일정을 보고 예약을 되살리지 못하게 하는 '묘비(tombstone)'다.
    //   - 연결된 구글 캘린더 일정(eventId)도 함께 지운다(웨훅 없으면 pending → 30분 백업).
    //   - 이 예약으로 아직 안 나간 캘린더 쓰기(제목·연장)는 삭제로 대체한다(cancelled).
    if (p.startsWith('/api/bookings/') && req.method === 'DELETE') {
      const id = p.split('/')[3];
      const b = bookings.find(x => x.id === id);
      if (!b || b.deleted) return send(res, 404, { error: '예약이 없습니다.' });
      if (b.status !== 'confirmed') return send(res, 409, { error: '이미 취소된 예약은 지울 수 없습니다.', code: 'not_confirmed' });
      if (b.roomId || b.assignment === 'assigned') {
        return send(res, 409, {
          error: '호실이 배정된 예약은 지울 수 없습니다. 먼저 [입실 취소]로 미배정으로 빼 주세요.',
          code: 'assigned', roomId: b.roomId || null,
        });
      }
      const oldTitle = b.calendarTitle || null;
      const prevExt = b.extension ? { ...b.extension } : null;
      // 이 예약으로 아직 안 나간 쓰기는 삭제가 대신한다.
      for (const w of calendarWrites) {
        if (w.bookingId === b.id && (w.status === 'delayed' || w.status === 'pending' || w.status === 'sending')) {
          w.status = 'cancelled';
          w.cancelledAt = new Date().toISOString();
          w.resultNote = 'superseded(미배정 삭제)';
        }
      }
      // 미배정에는 연장이 없어야 하지만, 남아 있으면 노란 일정도 함께 지운다.
      const extWrite = prevExt
        ? enqueueExtensionWrite(b, {
          action: 'delete',
          eventId: prevExt.calendarEventId || null,
          date: extensionEventDateFor(b, prevExt),
          oldSummary: prevExt.calendarTitle || null,
          prev: { summary: prevExt.calendarTitle || null, date: extensionEventDateFor(b, prevExt), eventId: prevExt.calendarEventId || null },
          reason: 'unassigned-delete',
        })
        : null;
      const deleteWrite = enqueueBookingDeleteWrite(b, 'unassigned-delete');
      b.status = 'cancelled';
      b.deleted = true;
      b.deletedAt = new Date().toISOString();
      b.deletedReason = 'unassigned-delete';
      b.deletedFrom = oldTitle;
      b.assignment = 'unassigned';
      b.roomId = null;
      b.extension = null;
      // 예약이 빠지면 자동 차단(rule-5)이 풀릴 수 있으니 다시 평가한다.
      const blockChanges = refreshAutoBlocks(b.kind === 'dayuse' ? [b.checkIn] : datesInRange(b.checkIn, b.checkOut));
      persist();
      await flushWritesNow([deleteWrite, extWrite]);
      persist();
      const delaySec = Math.round(CAL_DELAY_MS / 1000);
      return send(res, 200, {
        ok: true,
        deleted: true,
        bookingId: b.id,
        guestName: b.guestName || null,
        calendarTitle: oldTitle,
        extensionRemoved: Boolean(prevExt),
        calendarUpdate: {
          status: deleteWrite ? calendarWriteStatus(deleteWrite) : 'none',
          writeId: deleteWrite ? deleteWrite.id : null,
          eventId: b.calendarEventId || null,
          oldTitle,
          scheduledAt: deleteWrite ? deleteWrite.scheduledAt : null,
          delaySec,
          note: !deleteWrite
            ? '캘린더 일정 연결이 없는 예약이라 로컬에서만 지웠습니다.'
            : calendarNoteFor(deleteWrite, '캘린더 일정 삭제'),
        },
        autoBlockChanges: blockChanges,
        note: deleteWrite
          ? '미배정 예약을 지웠습니다. 연결된 구글 캘린더 일정도 함께 지웁니다.'
          : '미배정 예약을 지웠습니다(연결된 캘린더 일정 없음).',
      });
    }
    // 두 예약의 호실을 맞바꾸기(방 이동 대신 서로 교환).
    // body: { bookingIdA, bookingIdB } 또는 { bookingId, targetRoomId, date }
    if (p === '/api/bookings/swap-rooms' && req.method === 'POST') {
      const body = await readJson(req);
      const a = bookings.find(x => x.id === (body.bookingIdA || body.bookingId));
      if (!a) return send(res, 404, { error: '바꿀 예약을 찾을 수 없습니다.', code: 'booking_not_found' });
      let b = null;
      if (body.bookingIdB) {
        b = bookings.find(x => x.id === body.bookingIdB) || null;
      } else if (body.targetRoomId) {
        const date = body.date || a.checkIn;
        b = bookings.find(x => x.id !== a.id && holdsRoom(x) && x.roomId === body.targetRoomId &&
          (x.kind === 'dayuse' ? x.checkIn === date : (x.checkIn <= date && date < x.checkOut))) || null;
      }
      if (!b) return send(res, 404, { error: '상대 예약을 찾을 수 없습니다.', code: 'counterpart_not_found' });
      if (a.id === b.id) return send(res, 400, { error: '같은 예약끼리는 바꿀 수 없습니다.' });
      if (a.status !== 'confirmed' || b.status !== 'confirmed') {
        return send(res, 400, { error: '확정된 예약끼리만 맞바꿀 수 있습니다.' });
      }
      if (!a.roomId || !b.roomId) return send(res, 400, { error: '두 예약 모두 호실이 배정되어 있어야 맞바꿀 수 있습니다.' });
      if (a.roomId === b.roomId) return send(res, 400, { error: '같은 호실끼리는 바꿀 수 없습니다.' });
      const blocker = swapBlockers(a, b);
      if (blocker) return send(res, 409, { error: blocker, code: 'swap_blocked' });
      const aRoom = roomById(a.roomId), bRoom = roomById(b.roomId);
      const aOldTitle = a.calendarTitle, bOldTitle = b.calendarTitle;
      const undoBefore = newUndoCollector();
      undoBefore.snap(a); undoBefore.snap(b);
      // 호실만 교환한다. 상품·요금 타입(typeId)은 그대로 둔다.
      a.roomId = bRoom.id; b.roomId = aRoom.id;
      a.assignment = 'assigned'; b.assignment = 'assigned';
      a.calendarTitle = bookingTitleFor(a, bRoom);
      b.calendarTitle = bookingTitleFor(b, aRoom);
      const writes = [
        enqueueCalendarWrite(a, aOldTitle, a.calendarTitle, 'swap-rooms'),
        enqueueCalendarWrite(b, bOldTitle, b.calendarTitle, 'swap-rooms'),
        // 연장이 걸린 예약의 노란 연장 일정도 바뀐 호실로 다시 쓴다.
        refreshExtensionWrite(a, 'swap-rooms'),
        refreshExtensionWrite(b, 'swap-rooms'),
      ].filter(Boolean);
      pushUndoEntry('swap-rooms', `${aRoom.number}호 ↔ ${bRoom.number}호 맞바꾸기`, undoBefore.list, writes.map(w => w.id));
      persist();
      // 맞바꾸기도 즉시 — 두 일정의 새 제목을 이 요청안에서 바로 보낸다.
      await flushWritesNow(writes);
      persist();
      const over = overbookedIds();
      return send(res, 200, {
        ok: true,
        swapped: [
          { id: a.id, guestName: a.guestName, fromRoomId: bRoom.id, roomId: a.roomId, calendarTitle: a.calendarTitle },
          { id: b.id, guestName: b.guestName, fromRoomId: aRoom.id, roomId: b.roomId, calendarTitle: b.calendarTitle },
        ],
        // 캘린더 반영 결과 — sent(바로 반영) / local / pending(백업 대기) / delayed(테스트 지연)
        calendarWrites: writes.map(w => ({ id: w.id, bookingId: w.bookingId, eventId: w.eventId, oldSummary: w.oldSummary, newSummary: w.newSummary, status: w.status, calendarStatus: calendarWriteStatus(w), scheduledAt: w.scheduledAt })),
        calendarDelaySec: Math.round(CAL_DELAY_MS / 1000),
        undo: { count: undoHistory.length, summary: `${aRoom.number}호 ↔ ${bRoom.number}호 맞바꾸기` },
        overbooked: [a.id, b.id].filter(id => over.has(id)),
      });
    }
    // ---- 호실 연장 (태경님 2026-12-11) ------------------------------------
    // POST /api/bookings/:id/extension  {minutes:90|180|300, payment:'needed'|'paid', date?}
    //   → 그 예약에 연장 상태 저장(호실 바탕 머스타드, 카드에 '연장 1시간 30분 (12:30) · 결제필요')
    //   → 구글 캘린더에 노란색(colorId 5) 종일 일정 "301호 연장 1시간 30분 결제필요"를
    //     보고 있던 영업일(body.date, 없으면 체크아웃 당일)에 1분 지연 큐로 넣는다(그 사이 실행취소하면 보내지 않는다).
    // POST /api/bookings/:id/extension  {cancel:true} → 연장 해제 + 그 노란 일정 삭제
    // 둘 다 state.json에 남아 가족 모든 폰에서 같이 보이고, 실행취소 스택에도 쌓인다.
    if (p.startsWith('/api/bookings/') && p.endsWith('/extension') && req.method === 'POST') {
      const id = p.split('/')[3];
      const b = bookings.find(x => x.id === id);
      if (!b) return send(res, 404, { error: '예약이 없습니다.' });
      if (b.status !== 'confirmed') return send(res, 409, { error: '취소된 예약은 연장할 수 없습니다.', code: 'not_confirmed' });
      if (!b.roomId) return send(res, 400, { error: '미배정 예약은 연장할 수 없습니다. 먼저 호실을 배정해 주세요.', code: 'unassigned' });
      const body = await readJson(req);
      const before = newUndoCollector();
      before.snap(b);
      const room = roomById(b.roomId);
      const roomLabel = room ? room.number + '호' : b.roomId;
      const prevExt = b.extension ? { ...b.extension } : null;
      // 이전에 큐에 넣었지만 아직 안 나간 연장 쓰기는 새 결정으로 대체한다.
      for (const w of calendarWrites) {
        if (w.kind === 'extension' && w.bookingId === b.id && (w.status === 'delayed' || w.status === 'pending')) {
          w.status = 'cancelled';
          w.cancelledAt = new Date().toISOString();
          w.resultNote = 'superseded(같은 연장을 다시 저장함)';
        }
      }
      let summary;
      let extWrite = null;
      let extDeleteWrite = null; // 날짜가 바뀐 연장의 옛 노란 일정 삭제(있을 때만)
      if (body.cancel === true || body.cancel === 'true') {
        if (!b.extension) return send(res, 400, { error: '이 호실에는 걸린 연장이 없습니다.', code: 'no_extension' });
        summary = `${roomLabel} ${b.guestName} 연장 취소`;
        const prevTitle = prevExt && prevExt.calendarTitle ? prevExt.calendarTitle : extensionCalendarTitle(b, room, prevExt);
        const prevDate = extensionEventDateFor(b, prevExt);
        b.extension = null;
        if (prevExt && (prevExt.calendarEventId || prevTitle)) {
          extWrite = enqueueExtensionWrite(b, {
            action: 'delete',
            eventId: prevExt.calendarEventId || null,
            date: prevDate,
            oldSummary: prevTitle,
            prev: { summary: prevTitle, date: prevDate, eventId: prevExt.calendarEventId || null },
            reason: 'extension-cancel',
          });
        }
      } else {
        const minutes = Number(body.minutes);
        if (![90, 180, 300].includes(minutes)) {
          return send(res, 400, { error: '연장 시간은 90(1시간 30분) · 180(3시간) · 300(5시간)분만 됩니다.', code: 'bad_minutes' });
        }
        const payment = body.payment === 'paid' ? 'paid' : 'needed';
        const until = extensionUntil(minutes);
        const at = new Date().toISOString();
        const date = isoDay(body.date) || extensionDateFor(b, prevExt) || null;
        const oldDate = prevExt ? extensionEventDateFor(b, prevExt) : null;
        // 날짜가 바뀌었나 — 예전 규칙(입실일)로 다른 날에 만들어진 노란 일정은
        //   그 자리에 그대로 두면 체크아웃 당일에 연장이 안 보인다. Apps Script의 upsertExtension은
        //   종일 일정 날짜를 옮기지 못하므로 **옛 일정은 지우고 새 날짜에 새로 만든다**(태경님 2026-12-13).
        const movedDay = !!(prevExt && prevExt.calendarEventId && oldDate && date && oldDate !== date);
        b.extension = {
          minutes, until, payment, at,
          // 이미 만든 노란 일정이 같은 날에 있으면 그 id를 이어 쓴다(제목·결제상태만 고친다).
          ...(prevExt && prevExt.calendarEventId && !movedDay ? { calendarEventId: prevExt.calendarEventId } : {}),
        };
        const title = extensionCalendarTitle(b, room, b.extension);
        const oldTitle = prevExt ? (prevExt.calendarTitle || extensionCalendarTitle(b, room, prevExt)) : null;
        b.extension.calendarTitle = title;
        b.extension.calendarDate = date;
        summary = `${roomLabel} ${b.guestName} 연장 ${extensionLabel(minutes)} (${until}) · ${payment === 'paid' ? '결제완료' : '결제필요'}`;
        if (movedDay) {
          extDeleteWrite = enqueueExtensionWrite(b, {
            action: 'delete',
            eventId: prevExt.calendarEventId,
            date: oldDate,
            oldSummary: oldTitle,
            prev: { summary: oldTitle, date: oldDate, eventId: prevExt.calendarEventId },
            reason: 'extension-move',
          });
        }
        extWrite = enqueueExtensionWrite(b, {
          action: 'upsert',
          summary: title,
          date,
          oldSummary: movedDay ? null : oldTitle,
          prev: prevExt && !movedDay ? { summary: oldTitle, date: oldDate, eventId: prevExt.calendarEventId || null } : null,
          reason: 'extension',
        });
        if (extDeleteWrite && extWrite) extWrite.afterWriteId = extDeleteWrite.id;
      }
      const entry = pushUndoEntry('extension', summary, before.list, [extDeleteWrite && extDeleteWrite.id, extWrite && extWrite.id].filter(Boolean));
      persist();
      // 연장 노란 일정도 즉시 반영한다. 날짜가 바뀐 경우 옛 일정 삭제(delete)를 먼저 보낸다.
      await flushWritesNow([extDeleteWrite, extWrite]);
      persist();
      const delaySec = Math.round(CAL_DELAY_MS / 1000);
      return send(res, 200, {
        ok: true,
        booking: { id: b.id, roomId: b.roomId, guestName: b.guestName, extension: b.extension || null },
        extension: b.extension || null,
        extensionText: b.extension ? extensionText(b.extension) : '',
        // 구글 캘린더 노란색 일정 — 무엇을 언제 보냈는지 화면에서도 확인할 수 있게 돌려준다.
        calendar: {
          action: extWrite ? (extWrite.action === 'delete' ? 'delete' : 'upsert') : 'none',
          queued: Boolean(extWrite),
          status: calendarWriteStatus(extWrite),
          writeId: extWrite ? extWrite.id : null,
          title: extWrite ? extWrite.summary : (b.extension ? b.extension.calendarTitle : null),
          date: extWrite ? extWrite.date : (prevExt ? extensionEventDateFor(b, prevExt) : null),
          colorId: EXTENSION_COLOR_ID,
          color: EXTENSION_COLOR_NAME,
          eventId: b.extension ? (b.extension.calendarEventId || null) : null,
          scheduledAt: extWrite ? extWrite.scheduledAt : null,
          delaySec: extWrite ? delaySec : 0,
          note: !extWrite
            ? (b.extension ? '이미 같은 내용이라 캘린더를 다시 쓰지 않습니다.' : '지울 캘린더 연장 일정이 없습니다.')
            : extWrite.action === 'delete'
              ? calendarNoteFor(extWrite, '연장 일정 삭제')
              : calendarNoteFor(extWrite, '연장 일정'),
        },
        undo: { count: undoHistory.length, summary: entry.summary },
      });
    }
    // ---- 조기 [퇴실] (태경님 2026-12-12) --------------------------------------
    //   POST /api/bookings/:id/checkout                     → checkedOut: true
    //   POST /api/bookings/:id/checkout { checkedOut:false } → 퇴실 되돌리기
    //  - 예약은 status='confirmed' 그대로 두고 checkedOut 플래그만 세운다.
    //    → 호실 카드판에 카드가 흐리게(아래칸) 남아 누가 언제 나갔는지 보이고,
    //      방 점유·충돌·잔여·15실 계산에서는 빠져 새 숙박을 같은 방에 바로 넣을 수 있다.
    //  - 캘린더 제목·일정은 건드리지 않는다(퇴실은 화면·운영 상태다).
    //  - 조기 퇴실로 방이 비면 닫혔던 채널이 다시 열릴 수 있어 자동 차단을 다시 평가한다.
    //  - 실행취소(↶)로 checkedOut 이전 상태로 돌아온다.
    if (p.startsWith('/api/bookings/') && p.endsWith('/checkout') && req.method === 'POST') {
      const id = p.split('/')[3];
      const b = bookings.find(x => x.id === id);
      if (!b || b.deleted) return send(res, 404, { error: '예약이 없습니다.' });
      if (b.status !== 'confirmed') return send(res, 409, { error: '취소된 예약은 퇴실할 수 없습니다.', code: 'not_confirmed' });
      if (!b.roomId) return send(res, 409, { error: '미배정 예약은 퇴실할 수 없습니다. 먼저 호실을 배정해 주세요.', code: 'unassigned' });
      const body = await readJson(req);
      const wantOut = body.checkedOut === false ? false : true;
      const room = roomById(b.roomId);
      const roomLabel = room ? room.number + '호' : String(b.roomId).replace(/^R/, '') + '호';
      // 이미 그 상태면 아무 일도 하지 않는다(두 번 눌러도 실행취소가 쌓이지 않게).
      if (wantOut === isCheckedOut(b)) {
        return send(res, 200, {
          ok: true, unchanged: true, checkedOut: Boolean(b.checkedOut),
          booking: { ...b }, roomId: b.roomId,
          note: wantOut ? '이미 퇴실 상태입니다.' : '아직 퇴실 전입니다(묵는 중).',
        });
      }
      const before = newUndoCollector();
      before.snap(b);
      if (wantOut) {
        b.checkedOut = true;
        b.checkedOutAt = new Date().toISOString();
        b.checkedOutDate = businessToday();
      } else {
        b.checkedOut = false;
        b.checkedOutAt = null;
        b.checkedOutDate = null;
      }
      const summary = wantOut
        ? `${roomLabel} ${b.guestName || '손님'} 조기 퇴실 — 새 숙박을 같은 방에 넣을 수 있어요`
        : `${roomLabel} ${b.guestName || '손님'} 퇴실 취소 — 다시 묵는 중`;
      const entry = pushUndoEntry('checkout', summary, before.list, []);
      // 퇴실로 방이 비면 15실 자동 차단이 풀릴 수 있으니 다시 평가한다.
      const blockChanges = refreshAutoBlocks(b.kind === 'dayuse' ? [b.checkIn] : datesInRange(b.checkIn, b.checkOut));
      persist();
      return send(res, 200, {
        ok: true,
        booking: { ...b, overbooked: wantOut ? false : overbookedIds().has(b.id) },
        checkedOut: Boolean(b.checkedOut),
        checkedOutAt: b.checkedOutAt || null,
        checkedOutDate: b.checkedOutDate || null,
        roomId: b.roomId,
        roomNumber: room ? room.number : null,
        autoBlockChanges: blockChanges,
        undo: { count: undoHistory.length, summary: entry.summary },
        note: wantOut
          ? `${roomLabel} 퇴실로 처리했습니다. 카드는 흐린 아래칸에 남고, 이 방에 새 숙박·대실을 바로 넣을 수 있습니다. (↶ 실행취소로 되돌릴 수 있어요)`
          : `${roomLabel} 퇴실을 되돌렸습니다 — 다시 묵는 중인 방으로 돌아왔습니다.`,
      });
    }
    // ---- 실행취소 (직전 배정·이동·맞바꾸기·연쇄이동을 즉시 원상 복구) ----------
    if (p === '/api/bookings/undo' && req.method === 'GET') {
      const last = undoHistory.length ? undoHistory[undoHistory.length - 1] : null;
      return send(res, 200, {
        ok: true,
        count: undoHistory.length,
        last: last ? { id: last.id, action: last.action, summary: last.summary, at: last.at } : null,
        calendarDelayed: delayedCalendarWrites().length,
        calendarPending: pendingCalendarWrites().length,
        calendarDelaySec: Math.round(CAL_DELAY_MS / 1000),
        history: undoHistory.slice(-5).reverse().map(e => ({ id: e.id, action: e.action, summary: e.summary, at: e.at })),
      });
    }
    if (p === '/api/bookings/undo' && req.method === 'POST') {
      const r = undoLastChange();
      if (r.error) return send(res, 409, { error: r.error, code: r.code, ...(r.roomId ? { roomId: r.roomId } : {}), ...(r.bookingIds ? { bookingIds: r.bookingIds } : {}) });
      // 이미 반영된 변경의 되돌림 쓰기도 즉시 보낸다(지연하지 않는다).
      const revertWrites = (r.calendar.reverts || []).map(id => calendarWrites.find(w => w.id === id)).filter(Boolean);
      if (revertWrites.length) { await flushWritesNow(revertWrites); persist(); }
      const sentIds = revertWrites.filter(w => calendarWriteStatus(w) === 'sent').map(w => w.id);
      const pendingReverts = revertWrites.filter(w => calendarWriteStatus(w) === 'pending').length;
      return send(res, 200, {
        ok: true,
        undo: { id: r.entry.id, action: r.entry.action, summary: r.entry.summary, at: r.entry.at },
        summary: r.entry.summary,
        restored: r.restored,
        calendar: {
          ...r.calendar,
          sent: sentIds,
          note: r.calendar.cancelled.length
            ? `캘린더 반영 대기 ${r.calendar.cancelled.length}건을 취소해 구글 캘린더에는 보내지 않았습니다.`
            : r.calendar.reverts.length
              ? (CAL_IMMEDIATE
                ? `이미 반영된 ${r.calendar.reverts.length}건을 즉시 원래대로 되돌렸습니다${pendingReverts ? ` (${pendingReverts}건은 30분 백업이 마무리합니다)` : ''}.`
                : `이미 반영된 ${r.calendar.reverts.length}건은 ${Math.round(CAL_DELAY_MS / 1000)}초 뒤 원래대로 되돌립니다.`)
              : '되돌릴 캘린더 쓰기는 없었습니다.',
          sentReverts: sentIds.length,
        },
        remaining: undoHistory.length,
        undoCount: undoHistory.length,
      });
    }
    // ---- 구글 캘린더 제목 쓰기 큐 (OAuth를 가진 쪽이 읽어간다) ----------------
    if (p === '/api/calendar/writes/pending' && req.method === 'GET') {
      const limit = Math.min(Number(url.searchParams.get('limit')) || 100, CALENDAR_WRITE_KEEP);
      const pending = pendingCalendarWrites();
      return send(res, 200, {
        ok: true,
        count: pending.length,
        writes: pending.slice(0, limit).map(w => ({
          ...w,
          guestName: (bookings.find(b => b.id === w.bookingId) || {}).guestName || null,
          checkIn: (bookings.find(b => b.id === w.bookingId) || {}).checkIn || null,
          calendarLinked: Boolean(w.eventId),
        })),
      });
    }
    if (p === '/api/calendar/writes' && req.method === 'GET') {
      const limit = Math.min(Number(url.searchParams.get('limit')) || 50, CALENDAR_WRITE_KEEP);
      return send(res, 200, { ok: true, total: calendarWrites.length, writes: calendarWrites.slice(-limit).reverse() });
    }
    if (p.startsWith('/api/calendar/writes/') && p.endsWith('/complete') && req.method === 'POST') {
      const id = p.split('/')[4];
      const body = await readJson(req);
      const w = calendarWrites.find(x => x.id === id);
      if (!w) return send(res, 404, { error: '쓰기 작업이 없습니다.', code: 'write_not_found' });
      const status = body.status === 'failed' ? 'failed' : 'done';
      w.status = status;
      w.completedAt = new Date().toISOString();
      w.attempts = Number(w.attempts || 0) + 1;
      if (body.eventId) w.eventId = body.eventId;
      if (body.note || body.error) w.resultNote = String(body.note || body.error).slice(0, 500);
      const b = bookings.find(x => x.id === w.bookingId);
      if (b) {
        if (w.kind === 'extension') {
          if (status === 'done') applyExtensionWriteResult(b, w, body, w.completedAt);
          else b.extension && (b.extension.calendarSyncError = w.resultNote || 'write failed');
        } else if (w.kind === 'create') {
          if (status === 'done') applyCreateWriteResult(b, w, body, w.completedAt);
          else b.calendarCreateError = w.resultNote || 'create failed';
        } else if (status === 'done') { b.calendarTitleSyncedAt = w.completedAt; b.calendarTitleSynced = w.newSummary || null; }
        else b.calendarTitleSyncError = w.resultNote || 'write failed';
      }
      persist();
      return send(res, 200, { ok: true, write: w });
    }
    if (p.startsWith('/api/calendar/writes/') && p.endsWith('/retry') && req.method === 'POST') {
      const id = p.split('/')[4];
      const w = calendarWrites.find(x => x.id === id);
      if (!w) return send(res, 404, { error: '쓰기 작업이 없습니다.', code: 'write_not_found' });
      w.status = 'pending'; w.completedAt = null; w.resultNote = null;
      persist();
      return send(res, 200, { ok: true, write: w });
    }
    if (p.startsWith('/api/bookings/') && req.method === 'PATCH') {
      const id = p.split('/')[3];
      const body = await readJson(req);
      const b = bookings.find(x => x.id === id);
      if (!b) return send(res, 404, { error: '예약이 없습니다.' });
      const oldStatus = b.status;
      if (body.status) b.status = body.status;
      if (body.guestName) b.guestName = body.guestName;
      // 취소·조기 퇴실로 방이 비면 자동 차단이 풀릴 수 있으니 다시 평가한다.
      let blockChanges = [];
      if (body.status && body.status !== oldStatus) {
        blockChanges = refreshAutoBlocks(b.kind === 'dayuse' ? [b.checkIn] : datesInRange(b.checkIn, b.checkOut));
      }
      persist();
      return send(res, 200, { ...b, overbooked: overbookedIds().has(b.id), autoBlockChanges: blockChanges });
    }
    // 규칙 목록 — 경쟁사 만실 규칙은 지금 스냅샷 기준 상태(보류/미리보기(실제 반영 대기))를 함께 준다.
    if (p === '/api/pricing/rules' && req.method === 'GET') return send(res, 200, pricingRules.map(describeRule));
    if (p === '/api/pricing/rules' && req.method === 'POST') {
      const raw = await readJson(req);
      const { body, error } = normalizeRuleInput(raw);
      if (error) return send(res, 400, { error });
      if (body.id) {
        const r = pricingRules.find(x => x.id === body.id);
        if (!r) return send(res, 404, { error: '규칙이 없습니다.' });
        // 기간을 비워 보내면 상시로 되돌린다(기존 startDate/endDate 삭제).
        for (const k of ['startDate', 'endDate']) if (k in raw && !(k in body)) delete r[k];
        Object.assign(r, body);
        persist();
        return send(res, 200, r);
      }
      // 새 규칙 — type이 없으면 예전처럼 잔여실 기준(residual)이다.
      const nr = { id: 'rule-' + Date.now(), enabled: true, type: 'residual', threshold: 2, compare: '<=', scope: 'type', closeChannels: [], raisePct: 0, raiseKrw: 0, lowerPct: 0, ...body };
      pricingRules.push(nr);
      persist();
      return send(res, 201, nr);
    }
    // 규칙 삭제 — 화면의 각 규칙 행 '삭제' 버튼이 호출한다.
    if (p.startsWith('/api/pricing/rules/') && req.method === 'DELETE') {
      const id = decodeURIComponent(p.split('/')[4] || '');
      const idx = pricingRules.findIndex(r => r.id === id);
      if (idx < 0) return send(res, 404, { error: `규칙이 없습니다: ${id}` });
      const [removed] = pricingRules.splice(idx, 1);
      persist();
      return send(res, 200, { ok: true, deleted: true, id, rule: removed });
    }
    if (p === '/api/pricing/simulate' && req.method === 'POST') {
      const body = await readJson(req);
      const out = simulate(body.date || businessToday(), body.typeId || 'DLX');
      // 실제 반영(dryRun: false) 요청도 막는다 — 채널 가격은 사람이 채널 화면에서만 바꾼다.
      if (body.dryRun === false) out.liveApplyBlocked = true;
      return send(res, 200, out);
    }
    // 경쟁가 자동 수집 스케줄 — 하루 4회(기본 11:00·16:00·19:00·22:00 KST).
    if (p === '/api/competitors/schedule' && req.method === 'GET') {
      return send(res, 200, competitorScheduleView());
    }
    // 경쟁 숙소 목록: 저장된 최신 실데이터(여기어때 수집분)를 반환한다.
    // 반경 안/밖과 우리 가격 대비 차액을 붙인다.
    //  · 기본 응답 = { ok, competitors: [...], schedule } — 스케줄(nextRunAt·scheduleTimes)을 함께 준다.
    //  · ?format=array 는 예전처럼 배열만 돌려 준다(옛 화면·점검 스크립트 호환).
    if (p === '/api/competitors' && req.method === 'GET') {
      const r = Number(url.searchParams.get('radiusKm') || defaultRadiusKm());
      const list = enrichCompetitors(competitors, r, competitorMeta && competitorMeta.ours);
      if (url.searchParams.get('format') === 'array') return send(res, 200, list);
      const schedule = competitorScheduleView();
      return send(res, 200, {
        ok: true, competitors: list, count: list.length, radiusKm: r,
        schedule, scheduleTimes: schedule.times, nextRunAt: schedule.nextRunAt, nextRunAtKst: schedule.nextRunAtKst,
      });
    }
    if (p === '/api/competitors/summary' && req.method === 'GET') {
      const r = Number(url.searchParams.get('radiusKm') || defaultRadiusKm());
      return send(res, 200, {
        ...competitorSummary(competitors, r, {
          ours: competitorMeta && competitorMeta.ours, meta: competitorMeta,
        }),
        schedule: competitorScheduleView(),
      });
    }
    // [지금 가격 새로고침] — 여기어때에서 실제로 다시 받아 온다(수집 10초 안팎).
    // 실패하면 저장된 이전 수집분을 그대로 두고 502와 이유를 돌려준다.
    if (p === '/api/competitors/refresh' && req.method === 'POST') {
      const r = Number(url.searchParams.get('radiusKm') || defaultRadiusKm());
      const out = await runCompetitorCollection(r);
      return send(res, out.ok ? 200 : (out.busy ? 409 : 502), out);
    }
    if (p === '/api/competitors' && req.method === 'POST') {
      const body = await readJson(req);
      if (body.id) {
        const c = competitors.find(x => x.id === body.id);
        if (c) { Object.assign(c, body); persist(); return send(res, 200, c); }
        return send(res, 404, { error: '경쟁 모텔이 없습니다.' });
      }
      // 새 경쟁 숙소(손으로 추가): 가격을 모르면 null(확인 불가)로 둔다 — 지어내지 않는다.
      // 수집기 항목(live: true)과 구분해 새로고침에도 지워지지 않는다.
      const pos = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
      const inPrices = body.prices || {};
      const nc = {
        id: 'M' + Date.now(),
        name: body.name || '새 숙소',
        distanceKm: body.distanceKm == null || body.distanceKm === '' ? null : Number(body.distanceKm),
        distanceM: Number.isFinite(Number(body.distanceKm)) ? Math.round(Number(body.distanceKm) * 1000) : null,
        prices: { weekday: pos(inPrices.weekday), weekend: pos(inPrices.weekend), sameDay: pos(inPrices.sameDay), friday: null, saturday: null },
        collectedAt: new Date().toISOString(),
        sourceName: '직접 입력',
        verified: false,
        live: false,
      };
      competitors.push(nc);
      persist();
      return send(res, 201, nc);
    }
    // --- Google Calendar 이벤트 가져오기 (실무 제목 포맷) ---
    // POST /api/import/calendar { events: [{ id, title, start, end }] }
    // 제목 포맷: [호실][타입/대실]-[이름]([채널])([도/차]) [시간]
    // 301,302,303,305,306,307,308,309 / 501,502,503,505,506,507,508,509
    // (304호·504호는 없음)로 시작하는 이벤트만 객실 예약으로 가져오고,
    // 그 외(노르·해밀·개인 일정 등)는 제외한다. 숙박이 겹쳐도 저장하고
    // overbooked로 표시한다 (자동 거부하지 않음).
    if (p === '/api/import/calendar' && req.method === 'POST') {
      const body = await readJson(req);
      const events = Array.isArray(body.events) ? body.events : [];
      const created = [], excluded = [], duplicates = [];
      for (const ev of events) {
        const parsed = parseCalendarTitle(ev.title || '');
        if (!parsed) { excluded.push({ event: ev, reason: '예약 제목 형식이 아님 (객실 예약이 아닌 일정)' }); continue; }
        if (parsed.roomNumber && !parsed.validRoom) { excluded.push({ event: ev, reason: `우리 호실이 아님: ${parsed.roomNumber}호 (301,302,303,305,306,307,308,309 / 501,502,503,505,506,507,508,509만 해당 — 304호·504호 없음)` }); continue; }
        if (ev.id && bookings.some(b => b.calendarEventId === ev.id)) { duplicates.push({ event: ev, reason: '이미 가져온 이벤트' }); continue; }
        const startDate = eventDate(ev.start);
        const endDate = eventDate(ev.end);
        if (!startDate) { excluded.push({ event: ev, reason: '날짜 없음' }); continue; }
        const isDayuse = parsed.kind === 'dayuse';
        const checkIn = startDate;
        const checkOut = isDayuse ? startDate : (endDate && endDate > startDate ? endDate : addDaysStr(startDate, 1));
        const roomId = parsed.roomNumber ? `R${parsed.roomNumber}` : null;
        const type = CONFIG.roomTypes.find(t => t.id === parsed.typeId)
          || (roomId ? CONFIG.roomTypes.find(t => t.id === CONFIG.rooms.find(r => r.id === roomId)?.typeId) : null)
          || CONFIG.roomTypes[0];
        // 캘린더 가져오기도 금액을 지어내지 않는다 — 제목에 금액이 없으면 비워 둔다
        // (태경님 2026-12-16 "예약 문자에 가격없으면 가격 적지마" · "싹 빼").
        const nb = {
          id: 'B' + String(nextBooking++).padStart(4, '0'),
          roomId, typeId: type.id, channel: parsed.channel, guestName: parsed.guestName,
          checkIn, checkOut, pricePerNight: null, totalPrice: 0,
          status: 'confirmed', source: 'calendar',
          kind: parsed.kind, assignment: roomId ? 'assigned' : 'unassigned',
          transport: parsed.transport, timeRange: parsed.timeRange,
          calendarEventId: ev.id || null, calendarTitle: parsed.raw,
        };
        bookings.push(nb);
        created.push(nb);
      }
      if (created.length) persist();
      // 새 예약 알림 — 이번에 새로 만든 것만(이미 가져온 이벤트·중복은 위에서 걸러졌다).
      if (created.length) queueBookingPush(created, 'calendar-import');
      const over = overbookedIds();
      const blockDates = [...new Set(created.flatMap(b => b.kind === 'dayuse' ? [b.checkIn] : datesInRange(b.checkIn, b.checkOut)))];
      const blockChanges = refreshAutoBlocks(blockDates);
      if (blockChanges.length) persist();
      // 예약이 아닌 일정(일반 일정)도 함께 담아 둔다 — 화면 '캘린더 일정' 카드가 보여 준다.
      // 1회성 가져오기는 구간(window)이 없으므로 기존에 담아 둔 일정은 지우지 않는다.
      const genSaved = saveGeneralEvents(events, null);
      if (events.length) persist();
      return send(res, 200, {
        imported: created.length, excluded: excluded.length, duplicateCount: duplicates.length,
        bookings: withOverbooked(created), excluded, duplicates,
        overbooked: [...over], overbookedCount: over.size, autoBlockChanges: blockChanges,
        generalEvents: generalEventsSummary(events, { store: genSaved }),
      });
    }
    // --- 주기 캘린더 동기화: POST /api/calendar/sync ---
    // POST /api/import/calendar 는 1회성 가져오기(중복 무시)이고,
    // 이 엔드포인트는 같은 이벤트를 다시 받아 추가/갱신/취소를 맞춘다.
    // body: { events:[{id,summary,start,end}], window:{from,to}, dryRun?, removeMock?,
    //         missThreshold?, today? }
    // 인증: 브리지 토큰(x-stayops-bridge) — 예약 상태를 바꾸는 내부 쓰기 경로다.
    // removeMock:true 는 샘플 예약(source='mock')을 지운다(실데이터 전환용, 1회).
    // missThreshold: 연속 몇 회 누락에 취소할지(기본 2). 1회 누락은 유지한다.
    if (p === '/api/calendar/sync' && req.method === 'POST') {
      if (!bridgeAuthed()) return needBridge();
      const body = await readJson(req);
      const events = Array.isArray(body.events) ? body.events : null;
      if (!events) return send(res, 400, { ok: false, error: 'events 배열이 필요합니다.' });
      const dryRun = body.dryRun === true;
      let mockRemoved = 0;
      if (body.removeMock === true && !dryRun) {
        const before = bookings.length;
        bookings = bookings.filter(b => b.source !== 'mock');
        state.bookings = bookings;
        mockRemoved = before - bookings.length;
      }
      const report = calsync.reconcile(state, {
        events,
        window: body.window || null,
        dryRun,
        roomTypes: CONFIG.roomTypes,
        rooms: CONFIG.rooms,
        missThreshold: body.missThreshold,
        today: body.today || null,
      });
      // 예약이 아닌 일정(점검·청소·비품·메모성)도 같이 담아 둔다. 저장은 아래 persist()가 한다.
      const genSummary = generalEventsSummary(events, { dryRun, win: body.window || null });
      let autoBlockChanges = [];
      if (!dryRun) {
        persist();
        // 새 예약 알림 — 동기화로 '이번에 새로 생긴' 예약만 보낸다.
        // (서버 재시작·초기 전체 동기화에서 기존 예약이 다시 울리지 않도록 report.created 만 본다.)
        if (report.created.length) queueBookingPush(report.created, 'calendar-sync');
        const touched = [...report.created, ...report.updated.map(u => ({ id: u.id })), ...report.cancelled.map(c => ({ id: c.id }))];
        const dates = [...new Set(touched.flatMap(x => {
          const b = bookings.find(y => y.id === x.id);
          if (!b) return [];
          return b.kind === 'dayuse' ? [b.checkIn] : datesInRange(b.checkIn, b.checkOut);
        }))];
        autoBlockChanges = refreshAutoBlocks(dates);
        if (autoBlockChanges.length) persist();
        // 대실 줄 방 — 동기화로 새로 들어오거나 미배정으로 바뀐 대실을 줄 방으로 보낸다.
        await refreshDayuseQueue({ reason: 'calendar-sync' });
      }
      const over = overbookedIds();
      return send(res, 200, {
        ok: true, dryRun, mockRemoved,
        sampleData: bookings.some(b => b.source === 'mock'),
        ...report,
        overbookedCount: over.size, overbookedIds: [...over],
        unassignedCount: unassignedLive().length,
        autoBlockChanges,
        generalEvents: genSummary,
        note: dryRun ? '미리보기입니다. 저장하지 않았습니다.' : '캘린더 기준으로 예약을 맞췄습니다.',
      });
    }
    // --- 구글 캘린더 → StayOps 실시간 인버운드 (Apps Script 캘린더 트리거) ---
    // POST /api/calendar/webhook-sync
    //   body: { events:[{id,summary,start,end}], window:{from,to}, mode?:'full'|'changes',
    //           secret?, source?, trigger?, dryRun?, missThreshold? }
    //   인증: X-Stayops-Cal-Secret 헤더 / Basic Auth 비밀번호 / body.secret (모두 같은 secret)
    //   처리: /api/calendar/sync 와 같은 calsync.reconcile — 생성·갱신·취소 기준이 같다.
    //   안전: ① 호실 변경이 지연 큐에 대기 중인 예약은 호실을 덮어쓰지 않는다.
    //         ② 전체 목록에서 1회 누락은 유지하고 연속 2회(기본) 누락에만 취소한다.
    //         ③ 당일 체크인·체크아웃·투숙 중 예약은 자동 취소하지 않고 보류·경고한다.
    //   mode 'changes' 는 목록에 없는 예약을 취소하지 않는다(변경분만 받는 용도).
    if (p === '/api/calendar/webhook-sync' && req.method === 'POST') {
      const secret = calwebhook.inboundSecret(CAL_WEBHOOK);
      if (!secret) {
        return send(res, 503, {
          ok: false, error: 'not_configured',
          hint: 'data/.cal-webhook.json 의 secret 또는 환경변수 STAYOPS_CAL_WEBHOOK_SECRET 을 설정하세요.',
        });
      }
      let body;
      try { body = await readJson(req); } catch (_) { return send(res, 400, { ok: false, error: 'invalid_json' }); }
      const auth = calinbound.authorize({
        secret,
        authorization: req.headers.authorization,
        headerSecret: req.headers['x-stayops-cal-secret'],
        bodySecret: body && body.secret,
      });
      if (!auth.ok) return send(res, 401, { ok: false, error: 'unauthorized' });
      const events = calinbound.normalizeEvents(body);
      if (!events) return send(res, 400, { ok: false, error: 'events_array_required' });
      const mode = String(body && body.mode || 'full').toLowerCase() === 'changes' ? 'changes' : 'full';
      const dryRun = Boolean(body && body.dryRun === true);
      const protect = protectedRoomBookingIds();
      const report = calsync.reconcile(state, {
        events,
        window: calinbound.normalizeWindow(body),
        dryRun,
        roomTypes: CONFIG.roomTypes,
        rooms: CONFIG.rooms,
        protectRoomIds: protect,
        cancelMissing: mode !== 'changes',
        missThreshold: body && body.missThreshold,
      });
      const at = new Date().toISOString();
      // 일반 일정 저장 — 예약과 같은 기준(구간 안은 이번 목록이 진실)으로 맞춘다.
      // mode:'changes' 는 '바뀐 것만' 보내는 모드라 목록에 없다고 지우면 안 된다(예약 취소 판정과 같은 이유).
      const genSummary = generalEventsSummary(events, {
        dryRun, win: mode === 'changes' ? null : calinbound.normalizeWindow(body),
      });
      let autoBlockChanges = [];
      if (!dryRun) {
        // 새 예약 알림 — 웹훅 수신으로 이번에 새로 들어온 예약만.
        if (report.created.length) queueBookingPush(report.created, 'calendar-webhook');
        const touched = [...report.created, ...report.updated.map(u => ({ id: u.id })), ...report.cancelled.map(c => ({ id: c.id }))];
        const dates = [...new Set(touched.flatMap(x => {
          const b = bookings.find(y => y.id === x.id);
          if (!b) return [];
          return b.kind === 'dayuse' ? [b.checkIn] : datesInRange(b.checkIn, b.checkOut);
        }))];
        autoBlockChanges = refreshAutoBlocks(dates);
        state.calendarInbound = {
          at, ok: true, auth: auth.method, mode, dryRun,
          source: String((body && body.source) || 'apps-script').slice(0, 60),
          trigger: body && body.trigger ? String(body.trigger).slice(0, 80) : null,
          fetched: events.length,
          counts: report.counts,
          window: report.fetched ? calinbound.normalizeWindow(body) : null,
        };
        if (!Array.isArray(state.calendarInboundHistory)) state.calendarInboundHistory = [];
        state.calendarInboundHistory.push({
          at: report.at, mode, fetched: events.length, ...report.counts,
          trigger: state.calendarInbound.trigger,
        });
        // 보류·누락은 운영자가 바로 볼 수 있게 마지막 수신 요약에도 남긴다.
        state.calendarInbound.missThreshold = report.missThreshold;
        state.calendarInbound.today = report.today;
        state.calendarInbound.cancelHeld = report.cancelHeld.slice(0, 20);
        state.calendarInbound.missed = report.missed.slice(0, 20);
        if (state.calendarInboundHistory.length > 30) state.calendarInboundHistory = state.calendarInboundHistory.slice(-30);
        persist();
        // 대실 줄 방 — 인바운드 동기화로 새로 들어온/바뀐 대실도 같은 규칙으로 정리한다.
        await refreshDayuseQueue({ reason: 'calendar-inbound' });
      }
      const over = overbookedIds();
      return send(res, 200, {
        ok: true, dryRun, mode, auth: auth.method,
        window: calinbound.normalizeWindow(body),
        sampleData: bookings.some(b => b.source === 'mock'),
        ...report,
        overbookedCount: over.size, overbookedIds: [...over],
        unassignedCount: unassignedLive().length,
        autoBlockChanges,
        generalEvents: genSummary,
        cancelHeld: report.cancelHeld,
        missed: report.missed,
        missThreshold: report.missThreshold,
        today: report.today,
        note: dryRun ? '미리보기입니다. 저장하지 않았습니다.'
          : '캘린더 변경을 예약에 반영했습니다.',
      });
    }
    // 인버운드 웹훅 상태(마지막 수신 요약) — 브리지 토큰 필요
    if (p === '/api/calendar/webhook-sync/status' && req.method === 'GET') {
      if (!bridgeAuthed()) return needBridge();
      return send(res, 200, {
        ok: true,
        configured: Boolean(calwebhook.inboundSecret(CAL_WEBHOOK)),
        outbound: calwebhook.describe(CAL_WEBHOOK),
        roomGuardMs: CAL_ROOM_GUARD_MS,
        protectedBookings: [...protectedRoomBookingIds()],
        last: state.calendarInbound || null,
        history: Array.isArray(state.calendarInboundHistory) ? state.calendarInboundHistory.slice(-10) : [],
      });
    }
    // 캘린더 동기화 상태 요약(마지막 동기화 시각·건수).
    if (p === '/api/calendar/sync/status' && req.method === 'GET') {
      const cal = bookings.filter(b => b.source === 'calendar');
      const last = cal.map(b => b.calendarSyncedAt).filter(Boolean).sort().slice(-1)[0] || null;
      return send(res, 200, {
        ok: true,
        calendarBookings: cal.filter(b => b.status !== 'cancelled').length,
        cancelled: cal.filter(b => b.status === 'cancelled').length,
        sampleBookings: bookings.filter(b => b.source === 'mock').length,
        lastSyncedAt: last,
        bySource: bookings.reduce((m, b) => { m[b.source] = (m[b.source] || 0) + 1; return m; }, {}),
      });
    }
    // --- 공용 메모 (예약 목록 위 메모 카드) ---
    // 가족 모두 같은 state.json을 보므로 폰이 달라도 메모가 같이 보인다.
    // 태경님 요청(2026-12-12): 메모는 **적은 날짜(영업일)에만** 보이고,
    // 압정(📌)으로 고정한 메모만 날짜가 바뀌어도 목록 맨 위에 계속 보인다.
    //  · GET /api/memos?date=YYYY-MM-DD → 그 날짜 메모 + 고정 메모(고정 먼저, 최신순)
    //  · GET /api/memos (날짜 없이) → 전체(고정 먼저, 최신순) — 예전 화면·도구 호환
    if (p === '/api/memos' && req.method === 'GET') {
      const want = url.searchParams.get('date');
      let date = null;
      if (want != null && String(want).trim() !== '') {
        date = memoView.validDate(want);
        if (!date) return send(res, 400, { error: `날짜 형식이 잘못되었습니다: ${want} (YYYY-MM-DD)` });
      }
      const sorted = date ? memoView.visibleMemos(memos, date) : memoView.sortMemos(memos);
      return send(res, 200, { memos: sorted, count: sorted.length, date, pinnedCount: sorted.filter(memoView.isPinned).length });
    }
    if (p === '/api/memos' && req.method === 'POST') {
      const body = await readJson(req);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) return send(res, 400, { error: '메모 내용을 입력해 주세요.' });
      if (text.length > 1000) return send(res, 400, { error: '메모는 1000자까지 적을 수 있습니다.' });
      // 화면이 지금 보고 있는 영업일(baseDate)을 함께 보낸다. 못 받으면 서버가 영업일로 채운다.
      let date = null;
      if (typeof body.date === 'string' && body.date) {
        date = memoView.validDate(body.date);
        if (!date) return send(res, 400, { error: `날짜 형식이 잘못되었습니다: ${body.date} (YYYY-MM-DD)` });
      }
      if (!date) date = businessToday();
      const memo = { id: 'M' + String(nextMemo++).padStart(4, '0'), text, at: new Date().toISOString(), date, pinned: body.pinned === true };
      memos.push(memo);
      // 너무 오래 쌓이지 않게 최근 300건만 남긴다(오래된 것부터 정리, 고정 메모는 남긴다).
      memos = memoView.trimMemos(memos, 300);
      persist();
      return send(res, 201, memo);
    }
    if (p.startsWith('/api/memos/') && req.method === 'PATCH') {
      // 압정(📌) 고정/해제 — 고정이면 날짜가 바뀌어도 맨 위에 남고,
      // 해제하면 그 메모의 date 날짜에만 보인다. persist()가 SSE로 다른 폰에 알린다.
      const id = decodeURIComponent(p.split('/')[3] || '');
      const memo = memos.find(m => m.id === id);
      if (!memo) return send(res, 404, { error: `메모가 없습니다: ${id}` });
      const body = await readJson(req);
      if (!('pinned' in body) && !('text' in body)) {
        return send(res, 400, { error: '바꿀 값이 없습니다 (pinned 또는 text).' });
      }
      if ('pinned' in body) {
        if (typeof body.pinned !== 'boolean') return send(res, 400, { error: 'pinned는 true/false입니다.' });
        memo.pinned = body.pinned;
      }
      if ('text' in body) {
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) return send(res, 400, { error: '메모 내용을 입력해 주세요.' });
        if (text.length > 1000) return send(res, 400, { error: '메모는 1000자까지 적을 수 있습니다.' });
        memo.text = text;
      }
      persist();
      return send(res, 200, { ok: true, memo });
    }
    if (p.startsWith('/api/memos/') && req.method === 'DELETE') {
      const id = decodeURIComponent(p.split('/')[3] || '');
      const i = memos.findIndex(m => m.id === id);
      if (i < 0) return send(res, 404, { error: `메모가 없습니다: ${id}` });
      const removed = memos.splice(i, 1)[0];
      persist();
      return send(res, 200, { ok: true, deleted: true, memo: removed });
    }
    // --- 설정 (3단 메뉴 '설정' 탭) ---
    // 파트너 계정 비밀번호는 절대 평문으로 반환하지 않는다.
    // partnerAccounts는 전용 엔드포인트(/api/settings/partners)로만 바꾼다.
    if (p === '/api/settings' && req.method === 'GET') return send(res, 200, publicSettings());
    if (p === '/api/settings' && req.method === 'PATCH') {
      const body = await readJson(req);
      delete body.partnerAccounts; // 계정은 /api/settings/partners 전용
      // 경쟁가 반경은 대시보드·매일 17:00 수집의 기본값으로 실제 쓰인다(defaultRadiusKm).
      // 화면 입력과 같은 범위만 받고, 범위 밖·글자는 400으로 돌려준다.
      if ('competitorRadiusKm' in body) {
        const km = Number(body.competitorRadiusKm);
        if (!Number.isFinite(km) || km < 0.5 || km > 50) {
          return send(res, 400, { ok: false, error: `경쟁 모텔 반경은 0.5~50km 사이 숫자여야 합니다: ${body.competitorRadiusKm}`, code: 'bad_radius' });
        }
        body.competitorRadiusKm = km;
      }
      if (body.browserExecutor) {
        const loc = body.browserExecutor.location;
        const allowed = ['oracle', 'motel-pc', 'haemil-server', 'custom'];
        if (loc && !allowed.includes(loc)) return send(res, 400, { error: `알 수 없는 실행기 위치: ${loc} (${allowed.join(' / ')})` });
        settings.browserExecutor = { ...settings.browserExecutor, ...body.browserExecutor };
        delete body.browserExecutor;
      }
      const autoCloseWas = Boolean(settings.autoCloseChannels);
      settings = { ...settings, ...body, externalUrls: { ...settings.externalUrls, ...(body.externalUrls || {}) } };
      // 15실 자동 마감 토글을 켠 순간, 이미 쌓여 있던 '승인 대기' 자동 마감 작업도
      // 브리지 대기로 올린다 — 토글을 켜기 전에 15실이 된 날짜가 그대로 멈춰 있지 않게.
      if (!autoCloseWas && settings.autoCloseChannels === true) {
        queue.promoteAutoCloseJobs(state, { today: businessToday() });
      }
      persist();
      return send(res, 200, publicSettings());
    }
    // --- 파트너 계정 (설정 탭: 채널별 ID/비밀번호 입력·저장) ---
    // 비밀번호는 서버 로컬 state.json에만 저장되고, 응답·로그에는
    // passwordSet/masked 형태만 나간다. 값 자체는 어디에도 출력하지 않는다.
    if (p === '/api/settings/partners' && req.method === 'GET') {
      const masked = {};
      for (const [ch, acct] of Object.entries(settings.partnerAccounts || {})) masked[ch] = maskPartnerAccount(acct);
      return send(res, 200, { partners: masked });
    }
    if (p === '/api/settings/partners' && req.method === 'PATCH') {
      const body = await readJson(req);
      const channelId = body.channel;
      if (!['naver', 'yeogi', 'nol', 'kkulstay', 'agoda'].includes(channelId)) {
        return send(res, 400, { error: `파트너 계정 대상이 아닙니다: ${channelId} (네이버·여기어때·놀·꿀스테이·아고다만 가능)` });
      }
      if (typeof body.loginId !== 'string' || !body.loginId.trim()) {
        return send(res, 400, { error: 'loginId(파트너센터 아이디)가 필요합니다.' });
      }
      const prev = (settings.partnerAccounts || {})[channelId] || {};
      // password가 비어 있으면 기존 비밀번호 유지, 새 값이 오면 교체.
      const next = {
        loginId: body.loginId.trim(),
        password: typeof body.password === 'string' && body.password.length > 0 ? body.password : (prev.password || ''),
        updatedAt: new Date().toISOString(),
      };
      settings.partnerAccounts = { ...(settings.partnerAccounts || {}), [channelId]: next };
      persist();
      return send(res, 200, { channel: channelId, account: maskPartnerAccount(next) });
    }
    if (p.startsWith('/api/settings/partners/') && req.method === 'DELETE') {
      const channelId = decodeURIComponent(p.split('/')[4] || '');
      if (!settings.partnerAccounts || !settings.partnerAccounts[channelId]) {
        return send(res, 404, { error: `저장된 계정이 없습니다: ${channelId}` });
      }
      delete settings.partnerAccounts[channelId];
      persist();
      return send(res, 200, { ok: true, channel: channelId, deleted: true });
    }
    // --- 객실관리 (3단 메뉴 '객실관리' 탭): 입실/퇴실/청소 진입점 ---
    if (p === '/api/rooms-control' && req.method === 'GET') {
      const today = businessToday();
      const lastByRoom = {};
      for (const log of roomControlLog) lastByRoom[log.roomId] = log;
      return send(res, 200, CONFIG.rooms.map(r => {
        const todayBooking = bookings.find(b => b.roomId === r.id && b.status !== 'cancelled' && b.checkIn <= today && today < b.checkOut)
          || bookings.find(b => b.roomId === r.id && b.status !== 'cancelled' && b.kind === 'dayuse' && b.checkIn === today);
        const last = lastByRoom[r.id];
        const status = last && last.action === 'clean' ? 'cleaning'
          : todayBooking ? (todayBooking.status === 'checkedin' ? 'checkedin' : 'occupied') : 'free';
        return { id: r.id, number: r.number, typeId: r.typeId, status, booking: todayBooking ? { id: todayBooking.id, guestName: todayBooking.guestName, channel: todayBooking.channel, kind: todayBooking.kind, timeRange: todayBooking.timeRange } : null, lastAction: last || null };
      }));
    }
    if (p === '/api/rooms-control' && req.method === 'POST') {
      const body = await readJson(req);
      const room = CONFIG.rooms.find(r => r.id === body.roomId);
      if (!room) return send(res, 400, { error: `없는 객실입니다: ${body.roomId}` });
      const action = body.action;
      if (!['checkin', 'checkout', 'clean', 'available'].includes(action)) {
        return send(res, 400, { error: `알 수 없는 동작: ${action} (checkin/checkout/clean/available)` });
      }
      const today = businessToday();
      const todayBooking = bookings.find(b => b.roomId === room.id && b.status !== 'cancelled' && b.checkIn <= today && today < b.checkOut);
      let blockChanges = [];
      if (action === 'checkin' && todayBooking && todayBooking.status === 'confirmed') todayBooking.status = 'checkedin';
      if (action === 'checkout' && todayBooking && (todayBooking.status === 'checkedin' || todayBooking.status === 'confirmed')) {
        // 조기 퇴실: 오늘 날짜로 숙박을 끝내면 남은 날짜의 방이 비고,
        // 닫혔던 채널이 다시 열릴 수 있으니 자동 차단을 다시 평가한다.
        todayBooking.status = 'checkedout';
        if (today < todayBooking.checkOut) {
          todayBooking.originalCheckOut = todayBooking.checkOut;
          todayBooking.earlyCheckout = true;
          const freedDates = datesInRange(today, todayBooking.checkOut);
          todayBooking.checkOut = today;
          blockChanges = refreshAutoBlocks(freedDates);
        } else {
          blockChanges = refreshAutoBlocks(datesInRange(todayBooking.checkIn, todayBooking.checkOut));
        }
      }
      const log = { at: new Date().toISOString(), roomId: room.id, action, note: body.note || '' };
      roomControlLog.push(log);
      persist();
      return send(res, 200, { ok: true, room: { id: room.id, number: room.number }, action, booking: todayBooking ? { id: todayBooking.id, status: todayBooking.status, checkOut: todayBooking.checkOut, earlyCheckout: todayBooking.earlyCheckout || false } : null, autoBlockChanges: blockChanges, log });
    }
    // --- Sync / adapters ---
    if (p === '/api/sync/spec' && req.method === 'GET') {
      return send(res, 200, { channels: CHANNEL_SPECS, note: '각 채널 실연동에 필요한 값 스펙. 값 자체는 여기에 두지 않고 환경변수로만 주입한다.' });
    }
    // --- Sync / adapters ---
    if (p === '/api/sync/status' && req.method === 'GET') {
      return send(res, 200, { dryRun: true, adapters: Object.values(adapters).map(a => a.status()) });
    }
    if (p === '/api/sync/run' && req.method === 'POST') {
      // Dry-run only: never applies prices, never closes channels.
      return send(res, 200, await syncAll(adapters));
    }
    if (p === '/api/calendar/sample.ics') return send(res, 200, SAMPLE_ICS, 'text/calendar');
    if (p === '/api/calendar/ics' && req.method === 'POST') {
      const text = await readBody(req);
      const events = parseIcs(text);
      return send(res, 200, { dryRun: true, parsed: events.length, events, note: '파싱 스텁: 실제 예약으로 확정하지 않았습니다. 확정하려면 POST /api/calendar/ics/confirm을 호출하세요.' });
    }
    if (p === '/api/calendar/ics/confirm' && req.method === 'POST') {
      const body = await readJson(req);
      const events = Array.isArray(body.events) ? body.events : [];
      const created = [], conflicts = [];
      for (const ev of events) {
        if (!ev.checkIn || !ev.checkOut) { conflicts.push({ event: ev, reason: '날짜 없음' }); continue; }
        const typeId = ev.typeId || 'DLX';
        const room = ev.roomId
          ? CONFIG.rooms.find(r => r.id === ev.roomId)
          : freeRoom(typeId, ev.checkIn, ev.checkOut);
        if (!room) { conflicts.push({ event: ev, reason: '빈 방 없음' }); continue; }
        const clash = findConflict(room.id, ev.checkIn, ev.checkOut);
        if (clash) { conflicts.push({ event: ev, reason: `중복 예약 (${clash.id} ${clash.checkIn}~${clash.checkOut})` }); continue; }
        // 상품 타입은 이벤트(제목)가 정한 값을 먼저 쓰고, 없으면 호실 타입.
        const type = CONFIG.roomTypes.find(t => t.id === ev.typeId)
          || CONFIG.roomTypes.find(t => t.id === room.typeId)
          || CONFIG.roomTypes[0];
        // ICS로 들어온 예약도 금액을 지어내지 않는다(태경님 2026-12-16 "싹 빼").
        const nb = { id: 'B' + String(nextBooking++).padStart(4, '0'), roomId: room.id, typeId: type.id, channel: 'google', guestName: ev.summary || 'Google Calendar 예약', checkIn: ev.checkIn, checkOut: ev.checkOut, pricePerNight: null, totalPrice: 0, status: 'confirmed', source: 'ics', icsUid: ev.uid || null, kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: ev.uid || null, calendarTitle: ev.summary || null };
        bookings.push(nb);
        created.push(nb);
      }
      if (created.length) persist();
      // 새 예약 알림 — ICS로 새로 확정된 예약만.
      if (created.length) queueBookingPush(created, 'ics');
      const blockDates = [...new Set(created.flatMap(b => datesInRange(b.checkIn, b.checkOut)))];
      const blockChanges = refreshAutoBlocks(blockDates);
      if (blockChanges.length) persist();
      return send(res, 200, { created: created.length, conflictCount: conflicts.length, bookings: created, conflicts, autoBlockChanges: blockChanges });
    }

    // --- Static ---
    let file = p === '/' ? '/index.html' : p;
    const fp = path.join(PUBLIC, decodeURIComponent(file));
    if (!fp.startsWith(PUBLIC)) return send(res, 403, { error: 'forbidden' });
    fs.readFile(fp, (err, data) => {
      if (err) return send(res, 404, { error: 'not found: ' + file });
      // 폰(WebView)이 새 화면을 받아 가도록 — HTML은 캐시 금지, JS/CSS는 재확인.
      // (예전엔 헤더가 없어 안드로이드 WebView가 옛 index.html·CSS를 계속 보여 줬다 —
      //  연장 칩 3열·점선 안내가 폰에서만 안 보이던 원인. 태경님 2026-12-12)
      const ext = path.extname(fp);
      res.writeHead(200, {
        'Content-Type': (MIME[ext] || 'text/plain') + '; charset=utf-8',
        'Cache-Control': ext === '.html' ? 'no-store, must-revalidate' : 'no-cache',
      });
      res.end(data);
    });
  } catch (err) {
    console.error('[stayops]', err);
    if (!res.headersSent) return send(res, 500, { error: err.message || '서버 오류' });
  }
});

// 서버가 닿으면 열려 있는 SSE 소켓을 모두 닫는다 — 테스트·재시작에서 프로세스가 매달리지 않는다.
server.on('close', sseCloseAll);
// 프런트 화면 스트림도 함께 닫는다 — 남아 있으면 테스트·재시작이 매달린다.
server.on('close', () => {
  for (const entry of [...frontViewerStreams]) { try { entry.res.end(); } catch (_) { /* 무시 */ } }
  frontViewerStreams.clear();
  frontViewerHub.close();
});
// ---- WebSocket 업그레이드: 집 PC 터널 + 집 PC CDP 중계 ---------------------
//  · /api/home-agent/ws            : 집 PC 에이전트가 붙는 아웃바운드 터널(토큰 필수, Caddy Basic Auth 예외)
//  · /api/home-agent/devtools/...  : 실행기(cdp.attachRemote)가 집 PC 크롬의 탭을 쓰는 중계 통로
//  · 그 밖의 업그레이드(/vnc/websockify 등)는 Caddy·websockify 쪽 일이라 여기서는 닫는다.
async function proxyHomeAgentDevtools(req, socket, head, pathname) {
  const remotePath = String(pathname).replace('/api/home-agent', '');
  let proxy = null;
  try {
    proxy = await homeAgentHub.openProxy(remotePath);
  } catch (err) {
    homeAgentWs.reject(socket, 502, err && err.message ? err.message : 'home agent unavailable');
    return;
  }
  const conn = homeAgentWs.accept(req, socket, head);
  if (!conn) {
    try { proxy.close(); } catch (_) { /* 무시 */ }
    return;
  }
  proxy.onMessage((data) => conn.send(data));
  proxy.onClose((info) => conn.close((info && info.code) || 1000, (info && info.reason) || ''));
  conn.on('message', (msg) => { if (msg && msg.text != null) proxy.send(msg.text); });
  conn.on('close', () => { try { proxy.close(); } catch (_) { /* 무시 */ } });
}

server.on('upgrade', (req, socket, head) => {
  let pathname = '';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (_) { pathname = ''; }
  if (pathname === '/api/home-agent/ws') {
    homeAgentHub.handleUpgrade(req, socket, head);
    return;
  }
  if (pathname.startsWith('/api/home-agent/devtools/')) {
    proxyHomeAgentDevtools(req, socket, head, pathname).catch(() => {
      homeAgentWs.reject(socket, 502, 'home agent proxy error');
    });
    return;
  }
  // 프런트 PC 뷰어가 붙는 아웃바운드 터널(토큰 필수, Caddy Basic Auth 예외).
  if (pathname === '/api/front-viewer/ws') {
    frontViewerHub.handleUpgrade(req, socket, head);
    return;
  }
  try { socket.destroy(); } catch (_) { /* 무시 */ }
});

if (require.main === module) {
  // 예전 메모(날짜·고정 필드가 없던 것)를 보정하고 한 번만 저장한다.
  if (normalizeMemos()) persist();
  server.listen(PORT, () => console.log(`StayOps running at http://localhost:${PORT} (state: ${STATE_FILE}${seeded ? ', seeded sample data' : ''})`));
  startCompetitorAutoCollect();
  startChannelKeepAlive();
  // 1분 지연 캘린더 큐 — due가 된 쓰기를 실제로 내보낸다(서버가 살아 있는 동안 계속).
  const calFlushTimer = setInterval(() => {
    flushDueCalendarWrites().catch(err => console.warn('[stayops] calendar flush failed:', err && err.message));
  }, CAL_FLUSH_TICK_MS);
  if (calFlushTimer.unref) calFlushTimer.unref();
  // 재시작으로 남아 있던 지연 건은 곧바로 한 번 훑어 본다.
  flushDueCalendarWrites().catch(() => {});
  // 대실 줄 방 — 영업일(11:00)이 넘어가면 오늘 날짜 일정을 새로 적고,
  // 숙박이 배정된 채 하루가 지난 줄 방을 정리한다. 1분마다 한 번 확인한다.
  const queueTimer = setInterval(() => {
    refreshDayuseQueue({ reason: 'timer' }).catch(err => console.warn('[stayops] dayuse queue refresh failed:', err && err.message));
  }, QUEUE_REFRESH_MS);
  if (queueTimer.unref) queueTimer.unref();
  refreshDayuseQueue({ reason: 'boot' }).catch(() => {});
}

module.exports = { server, CONFIG, simulate, parseIcs, persist, STATE_FILE, parseCalendarTitle, buildCalendarTitle, isOurRoomNumber, broadcastStateChanged, sseClients, sseCloseAll, runChannelKeepAlive, startChannelKeepAlive, channelKeepAliveInfo, homeAgentHub, homeAgentView, frontViewerHub, frontViewerView };
