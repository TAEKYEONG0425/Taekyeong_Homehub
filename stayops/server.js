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
const { parseCalendarTitle, buildCalendarTitle, isOurRoomNumber } = require('./lib/calendar');

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const PUBLIC = path.join(__dirname, 'public');
const STATE_FILE = process.env.STATE_FILE
  ? path.resolve(process.env.STATE_FILE)
  : path.join(__dirname, 'data', 'state.json');

// ---- Config (editable: motel name, rooms, base prices) --------------------
// 해밀스테이 실제 호실 — 3층 디럭스 7실(301·302·303·305·306·307·308) + 3층 미니룸 1실(309)
// + 5층 디럭스 7실(501·502·503·505·506·507·508) + 5층 미니룸 1실(509) = 디럭스 14실 · 미니룸 2실 · 총 16실.
// 4호(304·504)는 없는 호실이다.
// 캘린더 제목의 타입(디럭스/미니/대실)은 예약 속성으로 저장한다 (lib/calendar.js).
// 대실은 객실 타입이 아니라 예약 종류(kind='dayuse')다.
// 기본가는 임시값: 디럭스 85,000원 / 미니룸 45,000원 (사장 확정 전), 대실 요금 미확정.
const ROOMS_3F_DLX = ['301', '302', '303', '305', '306', '307', '308'];
const ROOMS_5F_DLX = ['501', '502', '503', '505', '506', '507', '508'];
const room = (number, typeId, floor) => ({ id: `R${number}`, number, typeId, floor });
const CONFIG = {
  motelName: '해밀스테이',
  radiusKmDefault: 3,
  roomTypes: [
    { id: 'DLX', name: '디럭스', basePrice: 85000, capacity: 2 },
    { id: 'MINI', name: '미니룸', basePrice: 45000, capacity: 2 },
  ],
  rooms: [
    ...ROOMS_3F_DLX.map(n => room(n, 'DLX', 3)),
    room('309', 'MINI', 3),
    ...ROOMS_5F_DLX.map(n => room(n, 'DLX', 5)),
    room('509', 'MINI', 5),
  ],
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
function persist() {
  state.bookings = bookings; state.pricingRules = pricingRules;
  state.competitors = competitors; state.nextBooking = nextBooking;
  state.settings = settings; state.roomControlLog = roomControlLog;
  saveState(STATE_FILE, state);
}
const adapters = createAdapters();

// ---- Helpers ---------------------------------------------------------------
function d(s) { return new Date(s + 'T00:00:00'); }
function fmt(date) { return date.toISOString().slice(0, 10); }
function nights(a, b) { return Math.round((d(b) - d(a)) / 86400000); }
function occupiedOn(roomId, dateStr) {
  return bookings.some(b => b.roomId === roomId && b.status === 'confirmed' &&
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
  return bookings.find(b => b.roomId === roomId && b.status === 'confirmed' && b.id !== excludeId &&
    b.kind !== 'dayuse' && b.checkIn < checkOut && checkIn < b.checkOut);
}
// 같은 날짜·같은 호실에 숙박이 2건 이상 겹치면 오버부킹.
// 대실과 숙박의 겹침은 오버부킹으로 세지 않는다.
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
  return over;
}
function withOverbooked(list) {
  const over = overbookedIds();
  return list.map(b => ({ ...b, overbooked: over.has(b.id) }));
}
// Free room of a type for a date range (used by .ics confirm auto-assign).
// 타입이 확정된 객실을 우선하고, 없으면 타입 미확인 객실에서 찾는다.
function freeRoom(typeId, checkIn, checkOut) {
  return CONFIG.rooms.find(r => r.typeId === typeId && !findConflict(r.id, checkIn, checkOut))
    || CONFIG.rooms.find(r => !r.typeId && !findConflict(r.id, checkIn, checkOut));
}
// 캘린더 이벤트의 날짜를 YYYY-MM-DD로 뽑는다 ('2026-12-26' 또는 ISO 일시).
function eventDate(v) {
  const s = String(v || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}
function addDaysStr(s, n) { const dt = d(s); dt.setDate(dt.getDate() + n); return fmt(dt); }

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
    const scopeRem = rule.scope === 'all' ? remAll : rem;
    const cond = rule.compare === '<=' ? scopeRem <= rule.threshold : scopeRem >= rule.threshold;
    let dayOk = true;
    if (rule.weekendOnly && !isWeekend(dateStr)) dayOk = false;
    if (rule.weekdayOnly && !isWeekday(dateStr)) dayOk = false;
    if (rule.sameDayOnly && dateStr !== fmt(new Date())) dayOk = false;
    if (!cond || !dayOk) { log.push(`- 규칙 "${rule.name}" 미적용 (조건 불일치)`); continue; }
    if (rule.raisePct) { price = Math.round(price * (1 + rule.raisePct / 100)); log.push(`- 규칙 "${rule.name}" 적용: +${rule.raisePct}% → ${price.toLocaleString()}원`); }
    if (rule.raiseKrw) { price += rule.raiseKrw; log.push(`- 규칙 "${rule.name}" 적용: +${rule.raiseKrw.toLocaleString()}원 → ${price.toLocaleString()}원`); }
    if (rule.lowerPct) { price = Math.round(price * (1 - rule.lowerPct / 100)); log.push(`- 규칙 "${rule.name}" 적용: -${rule.lowerPct}% → ${price.toLocaleString()}원`); }
    for (const ch of rule.closeChannels || []) { closed.add(ch); log.push(`- 규칙 "${rule.name}" 적용: 채널 ${ch} 닫기`); }
  }
  const channels = CONFIG.channels.map(c => ({ ...c, open: !closed.has(c.id) }));
  return { date: dateStr, typeId: type.id, typeName: type.name, basePrice: type.basePrice, price, remaining: rem, total, remainingAll: remAll, channels, log, dryRun: true };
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
      const today = fmt(new Date());
      const over = overbookedIds();
      return send(res, 200, { motelName: CONFIG.motelName, today, sampleData: bookings.some(b => b.source === 'mock'), persisted: true, stateFile: 'data/state.json', seeded, roomsTotal: CONFIG.rooms.length, remainingToday: remaining(null, today), bookingsTotal: bookings.filter(b => b.status === 'confirmed').length, channels: CONFIG.channels.length, radiusKmDefault: CONFIG.radiusKmDefault, overbookedCount: over.size, overbookedIds: [...over], unassignedCount: bookings.filter(b => b.status === 'confirmed' && b.assignment === 'unassigned').length });
    }
    if (p === '/api/rooms') return send(res, 200, { roomTypes: CONFIG.roomTypes, rooms: CONFIG.rooms });
    if (p === '/api/channels') return send(res, 200, CONFIG.channels);
    if (p === '/api/bookings' && req.method === 'GET') {
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      let list = bookings;
      if (from) list = list.filter(b => b.checkOut > from);
      if (to) list = list.filter(b => b.checkIn < to);
      return send(res, 200, withOverbooked(list));
    }
    if (p === '/api/bookings' && req.method === 'POST') {
      const body = await readJson(req);
      if (!body.roomId || !body.checkIn || !body.checkOut) return send(res, 400, { error: 'roomId, checkIn, checkOut가 필요합니다.' });
      if (body.kind !== 'dayuse' && nights(body.checkIn, body.checkOut) < 1) return send(res, 400, { error: '체크아웃은 체크인보다 하루 이상 뒤여야 합니다.' });
      if (!CONFIG.rooms.some(r => r.id === body.roomId)) return send(res, 400, { error: `없는 객실입니다: ${body.roomId}` });
      const clash = body.kind === 'dayuse' ? null : findConflict(body.roomId, body.checkIn, body.checkOut);
      if (clash) return send(res, 409, { error: `중복 예약: ${body.roomId}호에 ${clash.checkIn}~${clash.checkOut} 예약(${clash.id})이 이미 있습니다.`, conflict: clash });
      const type = CONFIG.roomTypes.find(t => t.id === body.typeId) || CONFIG.roomTypes.find(t => t.id === CONFIG.rooms.find(r => r.id === body.roomId).typeId) || CONFIG.roomTypes[0];
      const n = nights(body.checkIn, body.checkOut);
      const price = body.pricePerNight || type.basePrice;
      const nb = { id: 'B' + String(nextBooking++).padStart(4, '0'), roomId: body.roomId, typeId: type.id, channel: body.channel || 'manual', guestName: body.guestName || '손님', checkIn: body.checkIn, checkOut: body.checkOut, pricePerNight: price, totalPrice: price * n, status: 'confirmed', source: body.source || 'manual', kind: body.kind === 'dayuse' ? 'dayuse' : 'stay', assignment: 'assigned', transport: body.transport || null, timeRange: body.timeRange || null, calendarEventId: body.calendarEventId || null, calendarTitle: body.calendarTitle || null };
      bookings.push(nb);
      persist();
      return send(res, 201, nb);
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
      if (body.status) b.status = body.status;
      if (body.guestName) b.guestName = body.guestName;
      persist();
      return send(res, 200, b);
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
      return send(res, 200, simulate(body.date || fmt(new Date()), body.typeId || 'DLX'));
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
    // 301~309/501~509로 시작하는 이벤트만 객실 예약으로 가져오고,
    // 그 외(노르·해밀·개인 일정 등)는 제외한다. 숙박이 겹쳐도 저장하고
    // overbooked로 표시한다 (자동 거부하지 않음).
    if (p === '/api/import/calendar' && req.method === 'POST') {
      const body = await readJson(req);
      const events = Array.isArray(body.events) ? body.events : [];
      const created = [], excluded = [], duplicates = [];
      for (const ev of events) {
        const parsed = parseCalendarTitle(ev.title || '');
        if (!parsed) { excluded.push({ event: ev, reason: '예약 제목 형식이 아님 (객실 예약이 아닌 일정)' }); continue; }
        if (parsed.roomNumber && !parsed.validRoom) { excluded.push({ event: ev, reason: `우리 호실이 아님: ${parsed.roomNumber}호 (301~309, 501~509만 해당)` }); continue; }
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
      return send(res, 200, {
        imported: created.length, excluded: excluded.length, duplicateCount: duplicates.length,
        bookings: withOverbooked(created), excluded, duplicates,
        overbooked: [...over], overbookedCount: over.size,
      });
    }
    // --- 설정 (3단 메뉴 '설정' 탭) ---
    if (p === '/api/settings' && req.method === 'GET') return send(res, 200, settings);
    if (p === '/api/settings' && req.method === 'PATCH') {
      const body = await readJson(req);
      settings = { ...settings, ...body, externalUrls: { ...settings.externalUrls, ...(body.externalUrls || {}) } };
      persist();
      return send(res, 200, settings);
    }
    // --- 객실관리 (3단 메뉴 '객실관리' 탭): 입실/퇴실/청소 진입점 ---
    if (p === '/api/rooms-control' && req.method === 'GET') {
      const today = fmt(new Date());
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
      const today = fmt(new Date());
      const todayBooking = bookings.find(b => b.roomId === room.id && b.status !== 'cancelled' && b.checkIn <= today && today < b.checkOut);
      if (action === 'checkin' && todayBooking && todayBooking.status === 'confirmed') todayBooking.status = 'checkedin';
      if (action === 'checkout' && todayBooking && todayBooking.status === 'checkedin') todayBooking.status = 'checkedout';
      const log = { at: new Date().toISOString(), roomId: room.id, action, note: body.note || '' };
      roomControlLog.push(log);
      persist();
      return send(res, 200, { ok: true, room: { id: room.id, number: room.number }, action, booking: todayBooking ? { id: todayBooking.id, status: todayBooking.status } : null, log });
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
      return send(res, 200, { created: created.length, conflictCount: conflicts.length, bookings: created, conflicts });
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
  server.listen(PORT, () => console.log(`StayOps running at http://localhost:${PORT} (state: ${STATE_FILE}${seeded ? ', seeded sample data' : ''})`));
}

module.exports = { server, CONFIG, simulate, parseIcs, persist, STATE_FILE, parseCalendarTitle, buildCalendarTitle, isOurRoomNumber };
