// StayOps — persistent state store (data/state.json).
// Mutable data only: bookings, pricingRules, competitors, nextBooking.
// Room config (CONFIG in server.js) stays in code, not in state.json.
// No credentials are ever stored here.
const fs = require('fs');
const path = require('path');
// 경쟁 숙소는 고정 스냅샷을 넣지 않는다 — 서버가 여기어때에서 실시간으로 받아
// state.json에 저장하고, refresh 때마다 갱신한다(lib/competitors.js).
// 채널 표기가 없는 예약(현장·전화)의 분류는 lib/calendar.js 한 곳에서만 한다.
const { channelFromText, normalizeTimeRange, parseCalendarTitle } = require('./calendar');
// 대실 기본 요금(30,000원) — 예전에 '요금 미정(null)'으로 저장된 대실을 불러올 때 채운다.
const DAYUSE_PRICE = require('./dayuse-price');

// Seed = the previous in-memory sample data (해밀스테이, 2026-12-11 기준).
// 실제 호실: 3층 301,302,303,305,306,307,308,309 / 5층 501,502,503,505,506,507,508,509,
// 총 16실. 304호·504호는 없다. 호실별 타입은 일부만 확인됨:
//   301·509 = 미니, 306 = 디럭스. 나머지는 미확인(null) — 확정되면 채울 것.
// 샘플 예약은 새 호실로 재배정했다 (날짜·채널·가격은 그대로).
function defaultState() {
  return {
    version: 10,
    updatedAt: new Date().toISOString(),
    nextBooking: 13,
    nextCalendarWrite: 1,
    calendarWrites: [],
    bookings: [
      { id: 'B0001', roomId: 'R302', typeId: 'DLX', channel: 'naver', guestName: '홍*동', checkIn: '2026-12-11', checkOut: '2026-12-13', pricePerNight: 85000, status: 'confirmed', source: 'mock', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
      { id: 'B0002', roomId: 'R303', typeId: 'DLX', channel: 'yeogi', guestName: '김*수', checkIn: '2026-12-11', checkOut: '2026-12-12', pricePerNight: 85000, status: 'confirmed', source: 'mock', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
      { id: 'B0003', roomId: 'R308', typeId: 'DLX', channel: 'nol', guestName: '이*영', checkIn: '2026-12-12', checkOut: '2026-12-14', pricePerNight: 85000, status: 'confirmed', source: 'mock', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
      { id: 'B0004', roomId: 'R309', typeId: 'MINI', channel: 'agoda', guestName: '박*민', checkIn: '2026-12-12', checkOut: '2026-12-15', pricePerNight: 45000, status: 'confirmed', source: 'mock', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
      { id: 'B0005', roomId: 'R305', typeId: 'DLX', channel: 'kkulstay', guestName: '최*아', checkIn: '2026-12-13', checkOut: '2026-12-14', pricePerNight: 85000, status: 'confirmed', source: 'mock', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
      { id: 'B0006', roomId: 'R306', typeId: 'DLX', channel: 'google', guestName: '정*훈', checkIn: '2026-12-13', checkOut: '2026-12-16', pricePerNight: 85000, status: 'confirmed', source: 'ics', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
      { id: 'B0007', roomId: 'R307', typeId: 'DLX', channel: 'cash', guestName: '강*호', checkIn: '2026-12-14', checkOut: '2026-12-15', pricePerNight: 85000, status: 'confirmed', source: 'mock', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
      { id: 'B0008', roomId: 'R509', typeId: 'MINI', channel: 'naver', guestName: '윤*지', checkIn: '2026-12-15', checkOut: '2026-12-17', pricePerNight: 45000, status: 'confirmed', source: 'mock', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
      { id: 'B0009', roomId: 'R301', typeId: 'DLX', channel: 'yeogi', guestName: '신*범', checkIn: '2026-12-15', checkOut: '2026-12-16', pricePerNight: 85000, status: 'cancelled', source: 'mock', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
      { id: 'B0010', roomId: 'R503', typeId: 'DLX', channel: 'nol', guestName: '문*희', checkIn: '2026-12-18', checkOut: '2026-12-20', pricePerNight: 85000, status: 'confirmed', source: 'mock', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
      { id: 'B0011', roomId: 'R505', typeId: 'DLX', channel: 'agoda', guestName: '오*석', checkIn: '2026-12-19', checkOut: '2026-12-21', pricePerNight: 85000, status: 'confirmed', source: 'mock', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
      { id: 'B0012', roomId: 'R509', typeId: 'MINI', channel: 'kkulstay', guestName: '한*별', checkIn: '2026-12-19', checkOut: '2026-12-22', pricePerNight: 45000, status: 'confirmed', source: 'mock', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
    ],
    pricingRules: [
      { id: 'rule-1', enabled: true, name: '잔여 2실 이하: 아고다·꿀스테이 닫기 + 15% 인상', threshold: 2, compare: '<=', scope: 'type', closeChannels: ['agoda', 'kkulstay'], raisePct: 15, raiseKrw: 0, lowerPct: 0 },
      { id: 'rule-2', enabled: true, name: '금·토, 잔여 3실 이하: +10% 인상', threshold: 3, compare: '<=', scope: 'type', closeChannels: [], raisePct: 10, raiseKrw: 0, lowerPct: 0, weekendOnly: true },
      { id: 'rule-3', enabled: true, name: '평일, 잔여 5실 이상: -10% 할인, 전 채널 열기', threshold: 5, compare: '>=', scope: 'all', closeChannels: [], raisePct: 0, raiseKrw: 0, lowerPct: 10, weekdayOnly: true },
      { id: 'rule-4', enabled: false, name: '당일, 잔여 4실 이상: -15% 당일 특가', threshold: 4, compare: '>=', scope: 'all', closeChannels: [], raisePct: 0, raiseKrw: 0, lowerPct: 15, sameDayOnly: true },
      // rule-5: 자동 차단 — 해당 날짜 예약이 15개 이상(잔여 1실 이하)이면
      // 남은 채널 5곳을 전부 닫는다. 시뮬레이션에서는 예약 건수 기준으로
      // 직접 판정한다 (미배정 예약도 수요로 세기 때문). autoBlock: true라
      // 일반 규칙 루프에서는 건너뛰고 simulate()의 전용 처리에서 적용한다.
      { id: 'rule-5', enabled: true, name: '예약 15개 이상(잔여 1실 이하): 남은 채널 자동 닫기', threshold: 1, compare: '<=', scope: 'all', closeChannels: ['naver', 'yeogi', 'nol', 'kkulstay', 'agoda'], raisePct: 0, raiseKrw: 0, lowerPct: 0, autoBlock: true },
    ],
    // 경쟁 숙소: 첫 실행 때 서버가 여기어때에서 실시간 수집해 채운다(빈 배열로 시작).
    // 고정 가격·거리를 코드에 박아 두지 않는다. competitorMeta에 수집 시각·기준 날짜.
    competitors: [],
    competitorMeta: null,
    // 3단 메뉴(예약관리/객실관리/설정)용 설정 + 객실관리 로그.
    // externalUrls: 객실 화면 등 외부 URL을 설정에서 바꿀 수 있게 둔다.
    // partnerAccounts: 파트너센터 계정 (채널별 {loginId, password, updatedAt}).
    //   비밀번호는 서버 로컬 state.json에만 저장되고, API 응답·로그에는
    //   절대 평문으로 나가지 않는다 (마스킹된 형태로만 반환).
    // browserExecutor: 채널 열기/닫기용 Playwright 실행기 위치.
    //   'oracle' = 오라클 1GB 서버 (무거워서 비권장), 'motel-pc' = 모텔 PC,
    //   'haemil-server' = haemil 전용 서버, 'custom' = 직접 입력한 호스트.
    settings: {
      externalUrls: { roomsScreen: '', dashboard: '' },
      competitorRadiusKm: 3,
      partnerAccounts: {},
      browserExecutor: { location: 'oracle', host: '' },
      // 15실 도달 시 채널 자동 마감 여부(기본 꺼짐). 켜면 브리지 작업이 바로 큐에 들어간다.
      autoCloseChannels: false,
    },
    roomControlLog: [], // { at, roomId, action: checkin|checkout|clean|available, note }
    channelControlLog: [], // { at, channel, action: open|close, executor, dryRun, applied, note }
    // channelBlocks: 날짜별 자동 차단 기록.
    // { date, channels: [파트너 채널 5곳], reason, at, auto: true, active: bool }
    // 해당 날짜 확정 숙박 예약이 15개 이상이면 자동 생성되고, 15개 미만으로
    // 줄면(취소·조기 퇴실) active=false로 다시 열린다.
    channelBlocks: [],
    // 5개 파트너 채널 실행 작업 큐와 브리지 상태(세션 보유 여부만; 쿠키는 저장하지 않음).
    channelJobs: [],
    // 채널 관리 '한 달 캘린더' — 날짜별·채널별·객실 타입별 판매 설정(lib/channels/calendar.js).
    // { 'YYYY-MM-DD': { yeogi: { deluxe: { open, price, allotment, updatedAt } } } }
    channelCalendar: {},
    bridge: { bridgeId: null, lastSeenAt: null, channels: {} },
    // 방 배정·이동·맞바꾸기·연쇄이동 Undo 스냅샷 스택(최근 것부터 되돌린다).
    // 항목: { id, action, summary, at, bookings:[{id,roomId,assignment,calendarTitle}], calendarWrites:[id] }
    undoHistory: [],
    nextUndo: 1,
    // 예약 목록 위 '메모' 카드 — 가족이 함께 보는 공용 메모.
    // 항목: { id, text, at(ISO), date(선택: YYYY-MM-DD) }
    memos: [],
    nextMemo: 1,
    // 대실 줄 방 (태경님 2026-12-16) — lib/dayuse-queue.js
    // 항목: { roomId:'R302', fromDate:'YYYY-MM-DD'(지정한 영업일), createdAt:ISO,
    //        calendar: { 'YYYY-MM-DD': { eventId, summary, writeId, at, deletedAt? } } }
    // 대실이 실제로 들어가거나 숙박이 배정된 채로 영업일이 지나면 서버가 지운다.
    dayuseQueue: [],
  };
}

// 구버전 state를 읽으면 새 필드를 채우고 구 호실 예약은 새 호실로 재배정한다.
// v1: 구 호실 R201/R101 등, settings 없음.
// v2: 301~309/501~509 18실 체계 — 304호·504호는 없는 호실이라 R308/R508로 옮긴다
//   (없는 호실을 그대로 두면 캘린더 가져오기·오버부킹 판정이 어긋난다).
// v7: '직접/전화'(manual) 채널 폐지 — 카드·현금 둘로 나눈다(아래 normalize).
// v8: 대실 기본 요금 30,000원 — 요금이 비어 있는 대실만 채운다(lib/dayuse-price.js).
// v9: 캘린더 제목의 괄호 채널 코드를 우선 — 코드 뒤에 시간·메모가 붙은 제목이
//   '현금'으로 저장된 예약을 제목 기준으로 바로잡는다(2026-12-15).
// v10: 대실 줄 방(dayuseQueue) — 예약이 아닌 '방 표시'라 bookings와 따로 둔다(2026-12-16).
const ROOM_REMAP = { R201: 'R302', R202: 'R303', R203: 'R305', R204: 'R307', R205: 'R309', R206: 'R306', R207: 'R308', R101: 'R301', R102: 'R509', R304: 'R308', R504: 'R508' };
function normalize(state) {
  if (!state.settings) state.settings = defaultState().settings;
  // v6: 구버전 샘플 경쟁 모텔('(샘플)' 이름)은 2026-12-11 수집한 실제 10곳으로
  // 교체한다. 사용자가 직접 추가한 경쟁 모텔은 유지한다.
  // 구버전 '(샘플)' 항목은 버린다(고정 스냅샷으로 되돌리지 않는다 — 실시간 수집이 채운다).
  if (Array.isArray(state.competitors) && state.competitors.some((c) => /\(샘플\)/.test(c.name || ''))) {
    state.competitors = state.competitors.filter((c) => !/\(샘플\)/.test(c.name || ''));
  }
  if (!('competitorMeta' in state)) state.competitorMeta = null;
  // 경쟁 모텔 필드 보강 (구버전·수동 추가분): 없는 필드는 null로 채운다.
  if (Array.isArray(state.competitors)) {
    for (const c of state.competitors) {
      if (!c.prices) c.prices = { weekday: null, weekend: null, sameDay: null };
      for (const k of ['weekday', 'weekend', 'sameDay']) if (!(k in c.prices)) c.prices[k] = null;
      if (!('distanceKm' in c)) c.distanceKm = null;
      if (!('distanceM' in c)) c.distanceM = c.distanceKm == null ? null : Math.round(c.distanceKm * 1000);
      if (!('collectedAt' in c)) c.collectedAt = null;
      if (!('sourceUrl' in c)) c.sourceUrl = null;
    }
  }
  if (!state.settings.partnerAccounts) state.settings.partnerAccounts = {};
  if (!state.settings.browserExecutor) state.settings.browserExecutor = defaultState().settings.browserExecutor;
  if (!Array.isArray(state.roomControlLog)) state.roomControlLog = [];
  if (!Array.isArray(state.channelControlLog)) state.channelControlLog = [];
  if (!Array.isArray(state.channelBlocks)) state.channelBlocks = [];
  if (!Array.isArray(state.channelJobs)) state.channelJobs = [];
  // 채널 관리 한 달 캘린더 규칙(2026-12-12 추가) — 없으면 빈 객체로 시작한다.
  if (!state.channelCalendar || typeof state.channelCalendar !== 'object' || Array.isArray(state.channelCalendar)) state.channelCalendar = {};
  // 호실 변경 → 구글 캘린더 제목 쓰기 큐 (OAuth를 가진 쪽이 읽어 처리)
  if (!Array.isArray(state.calendarWrites)) state.calendarWrites = [];
  if (typeof state.nextCalendarWrite !== 'number') state.nextCalendarWrite = 1;
  // 실행취소 스택 (v6에서 추가) — 없으면 빈 배열로 시작한다.
  if (!Array.isArray(state.undoHistory)) state.undoHistory = [];
  if (typeof state.nextUndo !== 'number') state.nextUndo = 1;
  // 공용 메모(v7에서 추가)
  if (!Array.isArray(state.memos)) state.memos = [];
  if (typeof state.nextMemo !== 'number') state.nextMemo = 1;
  // 대실 줄 방(v10에서 추가) — 없으면 빈 배열. 항목은 roomId·fromDate만 있으면 쓸 수 있다.
  if (!Array.isArray(state.dayuseQueue)) state.dayuseQueue = [];
  state.dayuseQueue = state.dayuseQueue.filter(e => e && typeof e === 'object' && e.roomId);
  if (!state.bridge || typeof state.bridge !== 'object') state.bridge = { bridgeId: null, lastSeenAt: null, channels: {} };
  if (!state.bridge.channels) state.bridge.channels = {};
  // 채널 파트너센터 '직접 로그인'(noVNC 원격 화면) 상태 — 창이 열려 있는 동안 브리지는 쉰다.
  if (!state.manualLogin || typeof state.manualLogin !== 'object' || Array.isArray(state.manualLogin)) {
    state.manualLogin = { active: false, channelId: null, startedAt: null, pid: null, url: null, endedAt: null };
  }
  if (typeof state.bridgePaused !== 'boolean') state.bridgePaused = state.manualLogin.active === true;
  if (state.settings.autoCloseChannels == null) state.settings.autoCloseChannels = false;
  if (typeof state.version !== 'number' || state.version < 10) state.version = 10;
  for (const b of state.bookings) {
    if (ROOM_REMAP[b.roomId]) b.roomId = ROOM_REMAP[b.roomId];
    if (!b.kind) b.kind = 'stay';
    if (!b.assignment) b.assignment = b.roomId ? 'assigned' : 'unassigned';
    if (!('transport' in b)) b.transport = null;
    if (!('timeRange' in b)) b.timeRange = null;
    // 대실 시간은 한 형식({startHour, startMin?, endHour, endMin?})으로 맞춰 둔다.
    //   예전에 문자열('15:00–20:00')로 저장된 예약도 화면·캘린더 제목이 같게 보이도록.
    if (b.timeRange) {
      const tr = normalizeTimeRange(b.timeRange);
      if (tr) b.timeRange = tr;
    }
    if (!('calendarEventId' in b)) b.calendarEventId = null;
    if (!('calendarTitle' in b)) b.calendarTitle = null;
    // v8: 대실 요금은 30,000원이 기본(태경님 2026-12-13) — 예전에 null·0으로 저장된
    // 대실만 채운다. 실제 금액이 들어 있는 대실(25,000·35,000 등)은 그대로 둔다.
    DAYUSE_PRICE.fillDayusePrice(b);
    // v7: 옛 '직접/전화'(manual)·'direct' 채널 폐지 — 제목·이름에 '카드'가 있으면 카드,
    // 아니면 현금으로 바로잡는다(예: '최우혁(3809-7252)카드5.5만' → card).
    // 저장된 값을 고쳐 두므로 화면·집계에서 다시 매길 필요가 없다.
    if (!b.channel || b.channel === 'manual' || b.channel === 'direct') {
      b.channel = channelFromText(`${b.calendarTitle || ''} ${b.guestName || ''}`);
    }
    // v9(2026-12-15): 캘린더 제목의 괄호 채널 코드를 우선한다.
    //   예전 파서는 '(야)도 21시'·'(때)차21시'처럼 코드 뒤에 시간·메모가 붙은 제목을
    //   이름 하나로 통째로 삼켜 채널을 '현금'으로 저장했다(301디럭스-심지윤(야)도 21시 → cash).
    //   제목에 채널 코드가 있는데 저장값이 현금·카드면 제목 쪽을 정답으로 바로잡는다.
    //   · 제목이 없는 예약(수기로 채널을 고른 건)·이미 파트너 채널인 예약은 건드리지 않는다.
    //   · (현)/(카)처럼 제목도 현금·카드면 그대로 둔다(현장 결제 예약).
    if (b.calendarTitle && (b.channel === 'cash' || b.channel === 'card')) {
      const parsedTitle = parseCalendarTitle(b.calendarTitle);
      const fromTitle = parsedTitle ? parsedTitle.channel : null;
      if (fromTitle && fromTitle !== b.channel && fromTitle !== 'cash' && fromTitle !== 'card') {
        b.channelFixedFrom = b.channel;
        b.channelFixedAt = new Date().toISOString();
        b.channel = fromTitle;
      }
    }
  }
  return state;
}

function validate(state) {
  if (!state || typeof state !== 'object') throw new Error('state is not an object');
  for (const k of ['bookings', 'pricingRules', 'competitors']) {
    if (!Array.isArray(state[k])) throw new Error(`state.${k} is not an array`);
  }
  if (typeof state.nextBooking !== 'number') throw new Error('state.nextBooking is not a number');
  return normalize(state);
}

// Atomic save: write temp file in same dir, then rename (no half-written file).
function saveState(statePath, state) {
  state.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tmp = statePath + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, statePath);
  return state;
}

// Load existing state, or seed from sample data when the file is missing.
// Corrupt file: back it up (state.json.corrupt-<ts>) and reseed, never crash.
function loadState(statePath) {
  if (!fs.existsSync(statePath)) {
    const seed = defaultState();
    saveState(statePath, seed);
    return { state: seed, seeded: true, corrupt: false };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const before = JSON.stringify(raw);
    const state = validate(raw);
    // 마이그레이션(버전 상향·구 호실 재배정·새 설정 필드)이 있으면
    // 디스크 파일에도 바로 반영해 둔다 (다음 기동 때 다시 마이그레이션하지 않게).
    if (JSON.stringify(state) !== before) saveState(statePath, state);
    return { state, seeded: false, corrupt: false };
  } catch (err) {
    const backup = statePath + '.corrupt-' + Date.now();
    try { fs.copyFileSync(statePath, backup); } catch (_) { /* ignore */ }
    const seed = defaultState();
    saveState(statePath, seed);
    console.warn(`[stayops] state file corrupt, backed up to ${backup} and reseeded: ${err.message}`);
    return { state: seed, seeded: true, corrupt: true, backup };
  }
}

module.exports = { defaultState, loadState, saveState, validate };
