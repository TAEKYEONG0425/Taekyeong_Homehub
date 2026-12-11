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
const { createAdapters, syncAll } = require('./lib/adapters');

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const PUBLIC = path.join(__dirname, 'public');
const STATE_FILE = process.env.STATE_FILE
  ? path.resolve(process.env.STATE_FILE)
  : path.join(__dirname, 'data', 'state.json');

// ---- Config (editable: motel name, rooms, base prices) --------------------
// 해밀스테이 실제 호실 — 3층 디럭스 7실(301·302·303·305·306·307·308) + 3층 미니룸 1실(309)
// + 5층 디럭스 7실(501·502·503·505·506·507·508) + 5층 미니룸 1실(509) = 디럭스 14실 · 미니룸 2실 · 총 16실.
// 4호(304·504)는 없는 호실이다.
// 기본가는 임시값: 디럭스 85,000원 / 미니룸 45,000원 (사장 확정 전).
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
function persist() {
  state.bookings = bookings; state.pricingRules = pricingRules;
  state.competitors = competitors; state.nextBooking = nextBooking;
  saveState(STATE_FILE, state);
}
const adapters = createAdapters();

// ---- Helpers ---------------------------------------------------------------
function d(s) { return new Date(s + 'T00:00:00'); }
function fmt(date) { return date.toISOString().slice(0, 10); }
function nights(a, b) { return Math.round((d(b) - d(a)) / 86400000); }
function occupiedOn(roomId, dateStr) {
  return bookings.some(b => b.roomId === roomId && b.status === 'confirmed' &&
    b.checkIn <= dateStr && dateStr < b.checkOut);
}
function remaining(typeId, dateStr) {
  const rooms = CONFIG.rooms.filter(r => !typeId || r.typeId === typeId);
  return rooms.filter(r => !occupiedOn(r.id, dateStr)).length;
}
function isWeekend(dateStr) { const w = d(dateStr).getDay(); return w === 5 || w === 6; } // Fri/Sat
function isWeekday(dateStr) { return !isWeekend(dateStr); }
function findConflict(roomId, checkIn, checkOut, excludeId) {
  return bookings.find(b => b.roomId === roomId && b.status === 'confirmed' && b.id !== excludeId &&
    b.checkIn < checkOut && checkIn < b.checkOut);
}
// Free room of a type for a date range (used by .ics confirm auto-assign).
function freeRoom(typeId, checkIn, checkOut) {
  return CONFIG.rooms.find(r => r.typeId === typeId && !findConflict(r.id, checkIn, checkOut));
}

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
      return send(res, 200, { motelName: CONFIG.motelName, today, sampleData: true, persisted: true, stateFile: 'data/state.json', seeded, roomsTotal: CONFIG.rooms.length, remainingToday: remaining(null, today), bookingsTotal: bookings.filter(b => b.status === 'confirmed').length, channels: CONFIG.channels.length, radiusKmDefault: CONFIG.radiusKmDefault });
    }
    if (p === '/api/rooms') return send(res, 200, { roomTypes: CONFIG.roomTypes, rooms: CONFIG.rooms });
    if (p === '/api/channels') return send(res, 200, CONFIG.channels);
    if (p === '/api/bookings' && req.method === 'GET') {
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      let list = bookings;
      if (from) list = list.filter(b => b.checkOut > from);
      if (to) list = list.filter(b => b.checkIn < to);
      return send(res, 200, list);
    }
    if (p === '/api/bookings' && req.method === 'POST') {
      const body = await readJson(req);
      if (!body.roomId || !body.checkIn || !body.checkOut) return send(res, 400, { error: 'roomId, checkIn, checkOut가 필요합니다.' });
      if (nights(body.checkIn, body.checkOut) < 1) return send(res, 400, { error: '체크아웃은 체크인보다 하루 이상 뒤여야 합니다.' });
      if (!CONFIG.rooms.some(r => r.id === body.roomId)) return send(res, 400, { error: `없는 객실입니다: ${body.roomId}` });
      const clash = findConflict(body.roomId, body.checkIn, body.checkOut);
      if (clash) return send(res, 409, { error: `중복 예약: ${body.roomId}호에 ${clash.checkIn}~${clash.checkOut} 예약(${clash.id})이 이미 있습니다.`, conflict: clash });
      const type = CONFIG.roomTypes.find(t => t.id === body.typeId) || CONFIG.roomTypes.find(t => t.id === CONFIG.rooms.find(r => r.id === body.roomId).typeId) || CONFIG.roomTypes[0];
      const n = nights(body.checkIn, body.checkOut);
      const price = body.pricePerNight || type.basePrice;
      const nb = { id: 'B' + String(nextBooking++).padStart(4, '0'), roomId: body.roomId, typeId: type.id, channel: body.channel || 'manual', guestName: body.guestName || '손님', checkIn: body.checkIn, checkOut: body.checkOut, pricePerNight: price, totalPrice: price * n, status: 'confirmed', source: body.source || 'manual' };
      bookings.push(nb);
      persist();
      return send(res, 201, nb);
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
        const nb = { id: 'B' + String(nextBooking++).padStart(4, '0'), roomId: room.id, typeId: type.id, channel: 'google', guestName: ev.summary || 'Google Calendar 예약', checkIn: ev.checkIn, checkOut: ev.checkOut, pricePerNight: type.basePrice, totalPrice: type.basePrice * n, status: 'confirmed', source: 'ics', icsUid: ev.uid || null };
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

module.exports = { server, CONFIG, simulate, parseIcs, persist, STATE_FILE };
