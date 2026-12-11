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
const crypto = require('crypto');
const { loadState, saveState } = require('./lib/store');
const { parseIcs, SAMPLE_ICS } = require('./lib/ics');
const { createAdapters, syncAll, CHANNEL_SPECS } = require('./lib/adapters');
const { createChannelAdapters, PARTNER_CHANNEL_IDS } = require('./lib/channels');
const { ChannelJobQueue } = require('./lib/channels/queue');
const { parseCalendarTitle, buildCalendarTitle, isOurRoomNumber } = require('./lib/calendar');

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const PUBLIC = path.join(__dirname, 'public');
const STATE_FILE = process.env.STATE_FILE
  ? path.resolve(process.env.STATE_FILE)
  : path.join(__dirname, 'data', 'state.json');

// ---- Config (editable: motel name, rooms, base prices) --------------------
// 해밀스테이 실제 호실: 3층 301,302,303,305,306,307,308,309 /
// 5층 501,502,503,505,506,507,508,509 — 총 16실. 304호·504호는 없다.
// 호실별 고정 타입은 일부만 확인됨: 301·509 = 미니, 306 = 디럭스.
// 나머지는 미확인(null) — 타입이 확정되면 아래 KNOWN_ROOM_TYPES에 채우면 된다.
// 캘린더 제목의 타입(디럭스/미니/대실)은 예약 속성으로 저장한다 (lib/calendar.js).
// 대실은 객실 타입이 아니라 예약 종류(kind='dayuse')다.
// 기본가는 임시값: 디럭스 85,000원 / 미니룸 45,000원 (사장 확정 전), 대실 요금 미확정.
const KNOWN_ROOM_TYPES = { '301': 'MINI', '306': 'DLX', '509': 'MINI' };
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
  rooms: VALID_ROOM_NUMBERS.map((n) => ({ id: `R${n}`, number: n, typeId: KNOWN_ROOM_TYPES[n] || null })),
  channels: [
    { id: 'naver', name: '네이버', color: '#03C75A' },
    { id: 'yeogi', name: '여기어때', color: '#FF5A5F' },
    { id: 'nol', name: '놀 (NOL)', color: '#7B61FF' },
    { id: 'kkulstay', name: '꿀스테이', color: '#FFB300' },
    { id: 'agoda', name: '아고다', color: '#FF6B35' },
    { id: 'google', name: 'Google Calendar', color: '#4285F4' },
    { id: 'manual', name: '직접/전화', color: '#607D8B' },
  ],
};

// ---- Persistent state ------------------------------------------------------
const { state, seeded } = loadState(STATE_FILE);
let bookings = state.bookings;
let pricingRules = state.pricingRules;
let competitors = state.competitors;
let nextBooking = state.nextBooking;
let settings = state.settings;
let roomControlLog = state.roomControlLog;
let channelControlLog = state.channelControlLog || [];
let channelBlocks = state.channelBlocks || [];
function persist() {
  state.bookings = bookings; state.pricingRules = pricingRules;
  state.competitors = competitors; state.nextBooking = nextBooking;
  state.settings = settings; state.roomControlLog = roomControlLog;
  state.channelControlLog = channelControlLog;
  state.channelBlocks = channelBlocks;
  saveState(STATE_FILE, state);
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
const adapters = createAdapters();
// 채널 어댑터(OTA 5사, lib/channels/) + 채널 작업 큐.
// 큐 완료 기록은 channelControlLog에 남겨 state.json에 영속 저장한다
// (비밀번호·세션·쿠키 값은 절대 기록하지 않는다 — loginId까지만).
const channelAdapters = createChannelAdapters();
const channelQueue = new ChannelJobQueue({
  adapters: channelAdapters,
  onJobDone: (done) => {
    channelControlLog.push({
      at: done.at, channel: done.channel, action: done.type === 'sync' ? 'sync' : done.type,
      executor: 'channel-queue', dryRun: done.dryRun, applied: done.applied,
      note: `${done.reason || ''} [job ${done.jobId}, ${done.status}, 시도 ${done.attempts}회]${done.error ? ' 오류: ' + done.error : ''}`,
    });
    persist();
  },
});
// 15개 자동 차단 신호를 채널 작업 큐로 보낸다 (같은 날짜·채널·동작은 한 번만).
function enqueueAutoBlockJobs(dateStr, action) {
  const jobs = [];
  for (const ch of PARTNER_CHANNEL_IDS) {
    const { job, created } = channelQueue.enqueueIfAbsent(`auto-${action}:${dateStr}:${ch}`, {
      type: action, channel: ch, date: dateStr,
      reason: action === 'close'
        ? `자동 차단: ${dateStr} 예약 15개 이상 — 남은 채널 자동 닫기`
        : `자동 재오픈: ${dateStr} 예약 15개 미만 — 닫혔던 채널 다시 열기`,
      dryRun: true, record: false,
    });
    if (created) jobs.push(job);
  }
  return jobs;
}

// ---- 브리지 인증·presence (외부 실행기: 모텔 PC / haemil 서버) ----
// 브리지 토큰은 서버 실행 환경의 환경변수 STAYOPS_BRIDGE_TOKEN으로만
// 받는다. 토큰 값을 코드·파일·응답·로그에 만들거나 넣지 않는다.
// 토큰이 없으면 브리지 계약 API는 전부 거부한다 (fail closed).
const BRIDGE_TOKEN_ENV = 'STAYOPS_BRIDGE_TOKEN';
const bridgePresence = { lastSeenAt: null, lastWorker: null, heartbeats: 0 };
function bridgeAuth(req, res) {
  const expected = process.env[BRIDGE_TOKEN_ENV];
  if (!expected) {
    send(res, 503, { error: '브리지 토큰이 서버에 설정되지 않았습니다. 서버 실행 환경에 STAYOPS_BRIDGE_TOKEN을 설정해 주세요.' });
    return false;
  }
  const got = req.headers['x-stayops-bridge'];
  if (typeof got !== 'string' || !got) {
    send(res, 401, { error: '브리지 토큰이 필요합니다 (헤더 x-stayops-bridge).' });
    return false;
  }
  const a = Buffer.from(got), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    send(res, 401, { error: '브리지 토큰이 맞지 않습니다.' });
    return false;
  }
  return true;
}
function touchBridge(worker) {
  bridgePresence.lastSeenAt = new Date().toISOString();
  if (worker) bridgePresence.lastWorker = worker;
}

// 오늘 날짜의 채널 열기/닫기·동기화 일괄 작업 (프론트 별칭 API용).
// 열기/닫기는 계정이 있는 채널만 작업으로 넣고, 없는 채널은 skipped로
// 돌려준다. 동기화는 계정 없이도 큐에 넣는다 (개별 /sync와 동일).
// 작업이 하나도 안 만들어지면 409 (계정 입력 안내).
function enqueueBulkChannelAction(action, body) {
  const today = todayKst();
  const dryRun = body.dryRun !== false;
  const jobs = [], skipped = [];
  for (const ch of PARTNER_CHANNEL_IDS) {
    if (action !== 'sync') {
      const acct = (settings.partnerAccounts || {})[ch];
      if (!acct || !acct.loginId || !acct.password) {
        skipped.push({ channel: ch, reason: `${channelAdapters[ch].name} 파트너 계정이 설정되지 않았습니다. 설정 탭에서 계정을 먼저 입력해 주세요.` });
        continue;
      }
    }
    const job = channelQueue.enqueue({
      type: action, channel: ch, date: action === 'sync' ? null : today, dryRun,
      reason: body.reason || (action === 'sync'
        ? `동기화 (${channelAdapters[ch].name})`
        : `수동 ${action === 'open' ? '열기' : '닫기'} — 오늘 ${today} (${channelAdapters[ch].name})`),
      payload: action === 'sync' ? {} : { loginId: ((settings.partnerAccounts || {})[ch] || {}).loginId, executor: (settings.browserExecutor || {}).location || 'oracle' },
      record: true,
      requireApproval: Boolean(body.requireApproval),
    });
    jobs.push(job);
  }
  return { today, dryRun, jobs, skipped };
}

// ---- Helpers ---------------------------------------------------------------
// 날짜는 전부 KST(Asia/Seoul) 기준, 프로세스 TZ와 무관하게 계산한다.
// d()/fmt()는 UTC 자정 기준으로 동작한다. 로컬 자정 기준이면 서버 TZ가
// UTC일 때 KST 00~09시에 "오늘"이 하루 밀린다 (예: KST 12/11 01:00에
// fmt(new Date())가 12/10을 반환). 모든 날짜 연산은 이 헬퍼로만 한다.
const KST_OFFSET_MS = 9 * 3600 * 1000;
function d(s) { const [y, m, dd] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)); }
function fmt(date) { const y = date.getUTCFullYear(), m = String(date.getUTCMonth() + 1).padStart(2, '0'), dd = String(date.getUTCDate()).padStart(2, '0'); return `${y}-${m}-${dd}`; }
// KST 오늘 날짜 (서버 TZ가 UTC여도 KST 기준). now를 넘기면 그 시점의 KST 날짜.
function todayKst(now = new Date()) { return fmt(new Date(now.getTime() + KST_OFFSET_MS)); }
function nights(a, b) { return Math.round((d(b) - d(a)) / 86400000); }
function occupiedOn(roomId, dateStr) {
  return bookings.some(b => b.roomId === roomId && b.status === 'confirmed' &&
    (b.kind === 'dayuse' ? b.checkIn === dateStr : (b.checkIn <= dateStr && dateStr < b.checkOut)));
}
function remaining(typeId, dateStr) {
  const rooms = CONFIG.rooms.filter(r => !typeId || r.typeId === typeId);
  return rooms.filter(r => !occupiedOn(r.id, dateStr)).length;
}
function isWeekend(dateStr) { const w = d(dateStr).getUTCDay(); return w === 5 || w === 6; } // Fri/Sat
function isWeekday(dateStr) { return !isWeekend(dateStr); }
function findConflict(roomId, checkIn, checkOut, excludeId) {
  // 오버부킹 판정: 숙박(kind='stay')끼리만 충돌로 본다. 대실은 당일 시간대
  // 이용이라 숙박과 겹쳐도 409로 막지 않고, 별도로 overbooked 표시만 한다
  // (숙박끼리 겹치는 경우에만 해당).
  return bookings.find(b => b.roomId === roomId && b.status === 'confirmed' && b.id !== excludeId &&
    b.kind !== 'dayuse' && b.checkIn < checkOut && checkIn < b.checkOut);
}
// checkIn <= d < checkOut 구간의 날짜 목록 (숙박). 대실은 당일 1개.
function datesInRange(checkIn, checkOut) {
  const out = [];
  if (!checkIn || !checkOut) return out;
  for (let cur = d(checkIn); cur < d(checkOut); cur.setUTCDate(cur.getUTCDate() + 1)) out.push(fmt(cur));
  return out;
}
// 해당 날짜에 확정된 숙박 예약(미배정 포함, 대실 제외) — 수요 건수 기준.
function bookingsOnDate(dateStr) {
  return bookings.filter(b => b.status === 'confirmed' && b.kind !== 'dayuse' &&
    b.checkIn <= dateStr && dateStr < b.checkOut);
}
const PARTNER_CHANNELS = ['naver', 'yeogi', 'nol', 'kkulstay', 'agoda'];
// 자동 차단/재오픈: 날짜별 확정 숙박 예약이 15개 이상이면 남은 파트너
// 채널 5곳을 자동 차단하고, 15개 미만으로 줄면(취소·조기 퇴실) 다시 연다.
// state.channelBlocks에 기록해 영속 저장한다. 변경 사항이 있으면
// channelControlLog에도 auto-close/auto-reopen으로 남긴다.
function refreshAutoBlocks(dates) {
  const changes = [];
  for (const dateStr of [...new Set(dates)]) {
    const count = bookingsOnDate(dateStr).length;
    const active = channelBlocks.find(b => b.date === dateStr && b.active);
    if (count >= 15 && !active) {
      const block = { date: dateStr, channels: [...PARTNER_CHANNELS], reason: `예약 ${count}개 (16실 중 ${count}실 사용) — 남은 채널 자동 차단`, at: new Date().toISOString(), auto: true, active: true };
      channelBlocks.push(block);
      channelControlLog.push({ at: block.at, channel: 'all', action: 'auto-close', executor: 'rule-5', dryRun: false, applied: true, note: block.reason });
      // 15개 차면 채널 자동 차단 "신호"를 작업 큐로 보낸다.
      // 큐의 dry-run 작업은 실제 파트너센터에는 적용하지 않고,
      // live 실행기가 연결되면 같은 큐에서 claim해서 수행한다.
      enqueueAutoBlockJobs(dateStr, 'close');
      changes.push({ date: dateStr, action: 'auto-close', bookingsCount: count, channels: block.channels });
    } else if (count < 15 && active) {
      active.active = false;
      active.reopenedAt = new Date().toISOString();
      channelControlLog.push({ at: active.reopenedAt, channel: 'all', action: 'auto-reopen', executor: 'rule-5', dryRun: false, applied: true, note: `예약 ${count}개로 줄어서 닫혔던 채널 다시 열기` });
      enqueueAutoBlockJobs(dateStr, 'open');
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
  const stays = bookings.filter(b => b.status === 'confirmed' && b.kind !== 'dayuse' && b.roomId);
  for (let i = 0; i < stays.length; i++) {
    for (let j = i + 1; j < stays.length; j++) {
      const a = stays[i], b = stays[j];
      if (a.roomId === b.roomId && a.checkIn < b.checkOut && b.checkIn < a.checkOut) {
        over.add(a.id); over.add(b.id);
      }
    }
  }
  // 날짜별 정원 초과: 16실을 넘는 예약은 초과분만 오버부킹 표시.
  const allStays = bookings.filter(b => b.status === 'confirmed' && b.kind !== 'dayuse');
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
        const dayuse = todayBookings.find(b => b.kind === 'dayuse');
        const stay = todayBookings.find(b => b.kind !== 'dayuse');
        const status = overbooked ? 'overbooked' : stay ? 'occupied' : dayuse ? 'dayuse' : 'free';
        const main = stay || dayuse || null;
        return {
          id: r.id, number: r.number, typeId: r.typeId, status,
          booking: main ? { id: main.id, guestName: main.guestName, channel: main.channel, kind: main.kind, timeRange: main.timeRange, overbooked: over.has(main.id) } : null,
          bookingCount: todayBookings.length,
        };
      }),
    };
  });
  // 미배정 목록은 해당 날짜에 걸리는 예약만 보여준다 — 다른 날짜의
  // 미배정 예약을 이 날짜 호실판에서 끌어다 넣으면 날짜가 어긋나기 때문이다.
  const unassigned = bookings.filter(b => b.status === 'confirmed' && b.assignment === 'unassigned' &&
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
function addDaysStr(s, n) { const dt = d(s); dt.setUTCDate(dt.getUTCDate() + n); return fmt(dt); }

// Pricing simulation (dry-run only — never changes real prices/channels)
function simulate(dateStr, typeId) {
  const type = CONFIG.roomTypes.find(t => t.id === typeId) || CONFIG.roomTypes[0];
  const total = CONFIG.rooms.filter(r => r.typeId === type.id).length;
  const rem = remaining(type.id, dateStr);
  const remAll = remaining(null, dateStr);
  let price = type.basePrice;
  let closed = new Set();
  const log = [];
  log.push(`[${dateStr}] ${type.name} 기본가 ${price.toLocaleString()}원, 잔여 ${rem}/${total}실 (전체 잔여 ${remAll}실)`);
  for (const rule of pricingRules.filter(r => r.enabled)) {
    if (rule.autoBlock) continue; // 자동 차단(rule-5)은 예약 건수 기준으로 아래에서 따로 판정
    const scopeRem = rule.scope === 'all' ? remAll : rem;
    const cond = rule.compare === '<=' ? scopeRem <= rule.threshold : scopeRem >= rule.threshold;
    let dayOk = true;
    if (rule.weekendOnly && !isWeekend(dateStr)) dayOk = false;
    if (rule.weekdayOnly && !isWeekday(dateStr)) dayOk = false;
    if (rule.sameDayOnly && dateStr !== todayKst()) dayOk = false;
    if (!cond || !dayOk) { log.push(`- 규칙 "${rule.name}" 미적용 (조건 불일치)`); continue; }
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
  const channels = CONFIG.channels.map(c => ({ ...c, open: !closed.has(c.id) }));
  return { date: dateStr, typeId: type.id, typeName: type.name, basePrice: type.basePrice, price, remaining: rem, total, remainingAll: remAll, bookingsCount, autoBlock: { active: autoBlocked, bookingsCount, blockedChannels: autoBlocked ? [...PARTNER_CHANNELS] : [] }, channels, log, dryRun: true };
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    // --- APIs ---
    if (p === '/api/status') {
      const today = todayKst();
      const over = overbookedIds();
      const activeBlocks = channelBlocks.filter(b => b.active);
      return send(res, 200, { motelName: CONFIG.motelName, today, sampleData: true, persisted: true, stateFile: 'data/state.json', seeded, roomsTotal: CONFIG.rooms.length, remainingToday: remaining(null, today), bookingsTotal: bookings.filter(b => b.status === 'confirmed').length, bookingsToday: bookingsOnDate(today).length, channels: CONFIG.channels.length, radiusKmDefault: CONFIG.radiusKmDefault, overbookedCount: over.size, overbookedIds: [...over], unassignedCount: bookings.filter(b => b.status === 'confirmed' && b.assignment === 'unassigned').length, channelBlocks: activeBlocks });
    }
    if (p === '/api/rooms') return send(res, 200, { roomTypes: CONFIG.roomTypes, rooms: CONFIG.rooms });
    if (p === '/api/rooms/grid' && req.method === 'GET') {
      const date = url.searchParams.get('date') || todayKst();
      return send(res, 200, roomGrid(date));
    }
    if (p === '/api/channels') return send(res, 200, CONFIG.channels);
    // 날짜별 자동 차단 기록 (15개 이상 예약 시 자동 닫기, 취소·조기 퇴실 시 재오픈).
    if (p === '/api/channels/blocks' && req.method === 'GET') {
      const date = url.searchParams.get('date');
      const list = date ? channelBlocks.filter(b => b.date === date) : channelBlocks;
      return send(res, 200, { blocks: list, active: list.filter(b => b.active) });
    }
    // --- 채널 일괄 별칭 API (프론트가 부르는 엔드포인트) ---
    // POST /api/channels/close-today | /open-today — 오늘(KST) 날짜로
    //   파트너 5채널을 한 번에 닫기/열기 (계정 있는 채널만 작업 생성).
    // POST /api/channels/sync — 파트너 5채널 동기화 일괄 (계정 불필요,
    //   dry-run 기본). 프론트가 이미 이 경로를 부르고 있다.
    // GET /api/channels/jobs?status=pending_bridge&limit=20 — 브리지가
    //   가져갈 작업 목록 (bridgeStatus 기준 필터, 기본 20개).
    // 이 블록은 개별 채널 핸들러(/api/channels/:id/sync 등)보다 앞에
    // 있어야 한다 — /api/channels/sync도 그 패턴에 걸리기 때문이다.
    if (p === '/api/channels/close-today' && req.method === 'POST') {
      const body = await readJson(req);
      const { today, dryRun, jobs, skipped } = enqueueBulkChannelAction('close', body);
      if (!jobs.length) {
        return send(res, 409, { error: '닫을 채널이 없습니다. 파트너 계정이 설정된 채널이 없습니다.', date: today, dryRun, skipped });
      }
      return send(res, 200, {
        ok: true, action: 'close', date: today, dryRun, applied: false, jobs, skipped,
        note: dryRun
          ? 'dry-run: 채널 작업 큐에서 계획만 실행합니다. 실제 파트너센터에는 적용하지 않았습니다.'
          : 'live 작업이 큐에 들어갔습니다. 외부 실행기가 claim해서 수행합니다.',
      });
    }
    if (p === '/api/channels/open-today' && req.method === 'POST') {
      const body = await readJson(req);
      const { today, dryRun, jobs, skipped } = enqueueBulkChannelAction('open', body);
      if (!jobs.length) {
        return send(res, 409, { error: '열 채널이 없습니다. 파트너 계정이 설정된 채널이 없습니다.', date: today, dryRun, skipped });
      }
      return send(res, 200, {
        ok: true, action: 'open', date: today, dryRun, applied: false, jobs, skipped,
        note: dryRun
          ? 'dry-run: 채널 작업 큐에서 계획만 실행합니다. 실제 파트너센터에는 적용하지 않았습니다.'
          : 'live 작업이 큐에 들어갔습니다. 외부 실행기가 claim해서 수행합니다.',
      });
    }
    if (p === '/api/channels/sync' && req.method === 'POST') {
      const body = await readJson(req);
      const { dryRun, jobs } = enqueueBulkChannelAction('sync', body);
      return send(res, 200, {
        ok: true, action: 'sync', dryRun, applied: false, jobs,
        note: dryRun
          ? 'dry-run 동기화 작업을 큐에 넣었습니다. 실제 동기화는 하지 않습니다.'
          : 'live 동기화 작업이 큐에 들어갔습니다. 외부 실행기가 claim해서 수행합니다.',
      });
    }
    if (p === '/api/channels/jobs' && req.method === 'GET') {
      const status = url.searchParams.get('status');
      const limit = url.searchParams.get('limit');
      const jobs = channelQueue.listByBridgeStatus(status, limit);
      return send(res, 200, { jobs, total: channelQueue.stats().total, filtered: jobs.length, status: status || null, bridge: channelQueue.stats().bridge });
    }
    // --- 브리지 계약 (외부 실행기 전용) ---
    // 상태 전이: needs_approval → queued → pending_bridge → claimed
    //   → running → done|failed.
    // POST /api/channels/jobs/:id/claim — 브리지가 live 작업 가져가기.
    // POST /api/channels/jobs/:id/heartbeat — 수행 중 생존 신호
    //   (claimed → running). POST /api/channels/jobs/:id/complete —
    //   결과 보고 (done|failed).
    // POST /api/channels/jobs/:id/approve — 승인 대기 작업 승인
    //   (앱/사장용 동작이라 브리지 토큰이 아니라 앱 로그인으로 쓴다).
    // GET /api/channels/bridge/presence — 브리지 연결 상태.
    // claim/heartbeat/complete/presence는 헤더 x-stayops-bridge 토큰 필수.
    // 토큰 값은 절대 응답·로그에 나가지 않는다.
    if (p === '/api/channels/bridge/presence' && req.method === 'GET') {
      if (!bridgeAuth(req, res)) return;
      // 응답은 이 호출 "이전"의 연결 상태를 보고한다 — 이 호출 자체가
      // 신호라서, 먼저 touch하면 처음부터 present:true가 되어 버리기 때문이다.
      const stats = channelQueue.stats();
      const lastSeen = bridgePresence.lastSeenAt ? Date.parse(bridgePresence.lastSeenAt) : null;
      const body = {
        present: lastSeen !== null && Date.now() - lastSeen < 120000,
        lastSeenAt: bridgePresence.lastSeenAt,
        lastSeenSecondsAgo: lastSeen === null ? null : Math.floor((Date.now() - lastSeen) / 1000),
        lastWorker: bridgePresence.lastWorker,
        heartbeats: bridgePresence.heartbeats,
        jobs: stats.bridge,
        serverTime: new Date().toISOString(),
        kstToday: todayKst(),
        tokenConfigured: true,
      };
      touchBridge(null);
      return send(res, 200, body);
    }
    if (p.startsWith('/api/channels/jobs/') && req.method === 'POST') {
      const parts = p.split('/');
      const jobId = decodeURIComponent(parts[4] || '');
      const verb = parts[5];
      const body = await readJson(req);
      if (verb === 'approve') {
        try {
          return send(res, 200, { ok: true, job: channelQueue.approve(jobId) });
        } catch (err) { return send(res, 409, { error: err.message }); }
      }
      if (!bridgeAuth(req, res)) return;
      if (verb === 'claim') {
        try {
          const job = channelQueue.claim(jobId, body.worker || 'executor');
          touchBridge(body.worker);
          return send(res, 200, { ok: true, job });
        } catch (err) { return send(res, 409, { error: err.message }); }
      }
      if (verb === 'heartbeat') {
        try {
          const job = channelQueue.heartbeat(jobId, body.worker);
          touchBridge(body.worker);
          bridgePresence.heartbeats += 1;
          return send(res, 200, { ok: true, job });
        } catch (err) { return send(res, 409, { error: err.message }); }
      }
      if (verb === 'complete') {
        try {
          const job = channelQueue.complete(jobId, body);
          touchBridge(body.worker);
          return send(res, 200, { ok: true, job });
        } catch (err) { return send(res, 409, { error: err.message }); }
      }
      return send(res, 404, { error: `없는 작업 동작입니다: ${verb}` });
    }
    // --- 채널 어댑터 상태·presence·동기화·작업 큐 (lib/channels/) ---
    // 상태/presence는 세션 값 없이 "있는지"만 보고한다.
    if (p === '/api/channels/status' && req.method === 'GET') {
      return send(res, 200, { channels: PARTNER_CHANNEL_IDS.map((id) => channelAdapters[id].status()) });
    }
    if (p === '/api/channels/queue' && req.method === 'GET') {
      return send(res, 200, { stats: channelQueue.stats(), jobs: channelQueue.list() });
    }
    if (p === '/api/channels/queue/drain' && req.method === 'POST') {
      const results = await channelQueue.drain();
      return send(res, 200, { drained: results.length, jobs: results, stats: channelQueue.stats() });
    }
    if (p.startsWith('/api/channels/queue/') && req.method === 'POST') {
      const parts = p.split('/');
      const jobId = decodeURIComponent(parts[4] || '');
      const verb = parts[5];
      const body = await readJson(req);
      if (verb === 'claim') {
        try {
          return send(res, 200, { ok: true, job: channelQueue.claim(jobId, body.worker || 'executor') });
        } catch (err) { return send(res, 409, { error: err.message }); }
      }
      if (verb === 'complete') {
        try {
          return send(res, 200, { ok: true, job: channelQueue.complete(jobId, body) });
        } catch (err) { return send(res, 409, { error: err.message }); }
      }
      return send(res, 404, { error: `없는 큐 동작입니다: ${verb}` });
    }
    if (p.startsWith('/api/channels/') && p.endsWith('/sync') && req.method === 'POST') {
      const channelId = p.split('/')[3];
      const ad = channelAdapters[channelId];
      if (!ad) return send(res, 404, { error: `없는 채널입니다: ${channelId}` });
      const body = await readJson(req);
      const dryRun = body.dryRun !== false;
      const job = channelQueue.enqueue({
        type: 'sync', channel: channelId, dryRun,
        reason: body.reason || `동기화 (${ad.name})`,
        payload: {}, record: true,
      });
      return send(res, 200, {
        ok: true, dryRun, applied: false, channel: channelId, job,
        note: dryRun
          ? 'dry-run 동기화 작업을 큐에 넣었습니다. 실제 동기화는 하지 않습니다.'
          : 'live 동기화 작업이 큐에 들어갔습니다. 외부 실행기가 claim해서 수행합니다.',
      });
    }
    if (p.startsWith('/api/channels/') && req.method === 'GET') {
      const parts = p.split('/');
      const channelId = parts[3];
      const sub = parts[4];
      const ad = channelAdapters[channelId];
      if (!ad) return send(res, 404, { error: `없는 채널입니다: ${channelId}` });
      if (sub === 'status') return send(res, 200, ad.status());
      if (sub === 'presence') return send(res, 200, ad.checkPresence());
      return send(res, 404, { error: `없는 조회입니다: ${sub}` });
    }
    // --- 파트너 채널 열기/닫기 (예약 열기/닫기 버튼) ---
    // POST /api/channels/:id/open | /close — 작업을 채널 작업 큐
    // (lib/channels/queue.js)에 넣는다. dry-run 작업은 서버 워커가 계획만
    // 실행하고 실제 적용은 하지 않는다. live 작업은 외부 실행기가
    // claim → complete로 가져가서 수행한다. 계정이 없으면 409로 안내한다.
    // 실제 동작은 파트너센터를 자동 브라우저(Playwright)로 조작하는
    // 어댑터 진입점(lib/channels/* + BrowserExecutor)에서 수행한다.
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
      const acct = (settings.partnerAccounts || {})[channelId];
      if (!acct || !acct.loginId || !acct.password) {
        return send(res, 409, {
          error: `${channel.name} 파트너 계정이 설정되지 않았습니다. 설정 탭에서 계정(ID/비밀번호)을 먼저 입력해 주세요.`,
          channel: channelId, missing: 'partnerAccount',
          executor: settings.browserExecutor || { location: 'oracle', host: '' },
          dryRun: true, applied: false,
        });
      }
      const executor = settings.browserExecutor || { location: 'oracle', host: '' };
      const body = await readJson(req);
      const dryRun = body.dryRun !== false;
      // 열기/닫기는 채널 작업 큐에 넣는다. dry-run 작업은 서버 워커가
      // 계획만 실행하고 실제 적용은 하지 않는다. live 작업은 외부 실행기
      // (모텔 PC / haemil 서버)가 claim해서 수행한다.
      const job = channelQueue.enqueue({
        type: action, channel: channelId, dryRun,
        reason: body.reason || `수동 ${action === 'open' ? '열기' : '닫기'} (${channel.name})`,
        payload: { loginId: acct.loginId, executor: executor.location },
        record: true,
      });
      const log = { at: new Date().toISOString(), channel: channelId, action, executor: executor.location, host: executor.host || null, dryRun, applied: false, jobId: job.id, note: dryRun ? '채널 작업 큐에 dry-run 작업으로 넣었습니다 (실제 적용 없음)' : '채널 작업 큐에 live 작업으로 넣었습니다 — 외부 실행기가 claim해서 수행합니다' };
      return send(res, 200, {
        ok: true, dryRun, applied: false, channel: channelId, channelName: channel.name, action,
        executor, loginId: acct.loginId, job,
        note: dryRun
          ? 'dry-run: 채널 작업 큐에서 계획만 실행합니다. 실제 파트너센터에는 적용하지 않았습니다.'
          : 'live 작업이 큐에 들어갔습니다. 외부 실행기(모텔 PC / haemil 서버)가 claim해서 수행합니다. 세션이 없으면 실행기가 거부합니다.',
        log,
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
      if (kind === 'dayuse' && body.checkOut < body.checkIn) return send(res, 400, { error: '체크아웃은 체크인보다 빠를 수 없습니다.' });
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
        const alt = findFreeRoom(body.typeId || null, body.checkIn, body.checkOut, kind);
        if (alt) { roomId = alt.id; autoAssigned = true; }
        else { note = '빈 호실이 없어 미배정(unassigned)으로 저장했습니다.'; }
      }
      const type = CONFIG.roomTypes.find(t => t.id === body.typeId)
        || (roomId ? CONFIG.roomTypes.find(t => t.id === CONFIG.rooms.find(r => r.id === roomId).typeId) : null)
        || CONFIG.roomTypes[0];
      const n = kind === 'dayuse' ? 0 : nights(body.checkIn, body.checkOut);
      const price = body.pricePerNight || type.basePrice;
      const nb = { id: 'B' + String(nextBooking++).padStart(4, '0'), roomId, typeId: type.id, channel: body.channel || 'manual', guestName: body.guestName || '손님', checkIn: body.checkIn, checkOut: body.checkOut, pricePerNight: price, totalPrice: price * n, status: 'confirmed', source: body.source || 'manual', kind, assignment: roomId ? 'assigned' : 'unassigned', roomChanged, originalRoomId, transport: body.transport || null, timeRange: body.timeRange || null, calendarEventId: body.calendarEventId || null, calendarTitle: body.calendarTitle || null };
      bookings.push(nb);
      const blockChanges = refreshAutoBlocks(kind === 'dayuse' ? [body.checkIn] : datesInRange(body.checkIn, body.checkOut));
      persist();
      const over = overbookedIds();
      return send(res, 201, { ...nb, overbooked: over.has(nb.id), autoAssigned, note, autoBlockChanges: blockChanges });
    }
    if (p.startsWith('/api/bookings/') && p.endsWith('/assign-room') && req.method === 'POST') {
      const id = p.split('/')[3];
      const body = await readJson(req);
      const b = bookings.find(x => x.id === id);
      if (!b) return send(res, 404, { error: '예약이 없습니다.' });
      const room = CONFIG.rooms.find(r => r.id === body.roomId);
      if (!room) return send(res, 400, { error: `없는 객실입니다: ${body.roomId}` });
      const oldTitle = b.calendarTitle;
      b.roomId = room.id;
      b.assignment = 'assigned';
      if (room.typeId) b.typeId = room.typeId;
      // 캘린더 이벤트 제목 앞에 호실 붙이기: "미니-윤승주(때)차" → "301미니-윤승주(때)차"
      const newTitle = buildCalendarTitle({
        roomNumber: room.number, typeId: b.typeId, kind: b.kind,
        guestName: b.guestName, channel: b.channel, transport: b.transport, timeRange: b.timeRange,
      });
      b.calendarTitle = newTitle;
      persist();
      // 실제 구글 캘린더 제목 업데이트는 API 경로(스텁) — 토큰 없으면 not-configured.
      let calendarUpdate;
      if (!b.calendarEventId) {
        calendarUpdate = { status: 'skipped', reason: '캘린더 이벤트 연결 없음 (수기/샘플 예약)' };
      } else {
        try {
          const r = await adapters.google.updateEventTitle(b.calendarEventId, newTitle);
          calendarUpdate = { status: r.dryRun ? 'stub-dry-run' : 'ok', applied: r.applied, eventId: b.calendarEventId, oldTitle, newTitle, note: r.note };
        } catch (err) {
          calendarUpdate = { status: 'not-configured', eventId: b.calendarEventId, oldTitle, newTitle, reason: err.message };
        }
      }
      return send(res, 200, { booking: { ...b, overbooked: overbookedIds().has(b.id) }, calendarTitle: newTitle, calendarUpdate });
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
    if (p === '/api/pricing/rules' && req.method === 'GET') return send(res, 200, pricingRules);
    if (p === '/api/pricing/rules' && req.method === 'POST') {
      const body = await readJson(req);
      if (body.id) {
        const r = pricingRules.find(x => x.id === body.id);
        if (r) { Object.assign(r, body); persist(); return send(res, 200, r); }
        return send(res, 404, { error: '규칙이 없습니다.' });
      }
      const nr = { id: 'rule-' + Date.now(), enabled: true, threshold: 2, compare: '<=', scope: 'type', closeChannels: [], raisePct: 0, raiseKrw: 0, lowerPct: 0, ...body };
      pricingRules.push(nr);
      persist();
      return send(res, 201, nr);
    }
    if (p === '/api/pricing/simulate' && req.method === 'POST') {
      const body = await readJson(req);
      return send(res, 200, simulate(body.date || todayKst(), body.typeId || 'DLX'));
    }
    if (p === '/api/competitors' && req.method === 'GET') {
      const r = Number(url.searchParams.get('radiusKm') || CONFIG.radiusKmDefault);
      return send(res, 200, competitors.map(c => ({ ...c, inRadius: c.distanceKm <= r })));
    }
    if (p === '/api/competitors' && req.method === 'POST') {
      const body = await readJson(req);
      if (body.id) {
        const c = competitors.find(x => x.id === body.id);
        if (c) { Object.assign(c, body); persist(); return send(res, 200, c); }
        return send(res, 404, { error: '경쟁 모텔이 없습니다.' });
      }
      const nc = { id: 'C' + Date.now(), name: body.name || '새 모텔 (샘플)', distanceKm: Number(body.distanceKm || 1), prices: body.prices || { weekday: 50000, weekend: 65000, sameDay: 55000 } };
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
        const price = isDayuse ? null : type.basePrice; // 대실 요금 미확정 → null
        const nb = {
          id: 'B' + String(nextBooking++).padStart(4, '0'),
          roomId, typeId: type.id, channel: parsed.channel, guestName: parsed.guestName,
          checkIn, checkOut, pricePerNight: price, totalPrice: price == null ? 0 : price * nights(checkIn, checkOut),
          status: 'confirmed', source: 'calendar',
          kind: parsed.kind, assignment: roomId ? 'assigned' : 'unassigned',
          transport: parsed.transport, timeRange: parsed.timeRange,
          calendarEventId: ev.id || null, calendarTitle: parsed.raw,
        };
        bookings.push(nb);
        created.push(nb);
      }
      if (created.length) persist();
      const over = overbookedIds();
      const blockDates = [...new Set(created.flatMap(b => b.kind === 'dayuse' ? [b.checkIn] : datesInRange(b.checkIn, b.checkOut)))];
      const blockChanges = refreshAutoBlocks(blockDates);
      if (blockChanges.length) persist();
      return send(res, 200, {
        imported: created.length, excluded: excluded.length, duplicateCount: duplicates.length,
        bookings: withOverbooked(created), excluded, duplicates,
        overbooked: [...over], overbookedCount: over.size, autoBlockChanges: blockChanges,
      });
    }
    // --- 설정 (3단 메뉴 '설정' 탭) ---
    // 파트너 계정 비밀번호는 절대 평문으로 반환하지 않는다.
    // partnerAccounts는 전용 엔드포인트(/api/settings/partners)로만 바꾼다.
    if (p === '/api/settings' && req.method === 'GET') return send(res, 200, publicSettings());
    if (p === '/api/settings' && req.method === 'PATCH') {
      const body = await readJson(req);
      delete body.partnerAccounts; // 계정은 /api/settings/partners 전용
      if (body.browserExecutor) {
        const loc = body.browserExecutor.location;
        const allowed = ['oracle', 'motel-pc', 'haemil-server', 'custom'];
        if (loc && !allowed.includes(loc)) return send(res, 400, { error: `알 수 없는 실행기 위치: ${loc} (${allowed.join(' / ')})` });
        settings.browserExecutor = { ...settings.browserExecutor, ...body.browserExecutor };
        delete body.browserExecutor;
      }
      settings = { ...settings, ...body, externalUrls: { ...settings.externalUrls, ...(body.externalUrls || {}) } };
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
      const today = todayKst();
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
      const today = todayKst();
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
        const type = CONFIG.roomTypes.find(t => t.id === room.typeId);
        const n = nights(ev.checkIn, ev.checkOut);
        const nb = { id: 'B' + String(nextBooking++).padStart(4, '0'), roomId: room.id, typeId: type.id, channel: 'google', guestName: ev.summary || 'Google Calendar 예약', checkIn: ev.checkIn, checkOut: ev.checkOut, pricePerNight: type.basePrice, totalPrice: type.basePrice * n, status: 'confirmed', source: 'ics', icsUid: ev.uid || null, kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: ev.uid || null, calendarTitle: ev.summary || null };
        bookings.push(nb);
        created.push(nb);
      }
      if (created.length) persist();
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
      res.writeHead(200, { 'Content-Type': (MIME[path.extname(fp)] || 'text/plain') + '; charset=utf-8' });
      res.end(data);
    });
  } catch (err) {
    console.error('[stayops]', err);
    if (!res.headersSent) return send(res, 500, { error: err.message || '서버 오류' });
  }
});

if (require.main === module) {
  channelQueue.start();
  server.listen(PORT, () => console.log(`StayOps running at http://localhost:${PORT} (state: ${STATE_FILE}${seeded ? ', seeded sample data' : ''})`));
}

module.exports = { server, CONFIG, simulate, parseIcs, persist, STATE_FILE, parseCalendarTitle, buildCalendarTitle, isOurRoomNumber, channelAdapters, channelQueue, d, fmt, todayKst, addDaysStr };
