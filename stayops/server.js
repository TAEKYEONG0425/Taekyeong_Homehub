// StayOps prototype server — Node.js, no external dependencies.
// Serves static front-end + mock JSON APIs. ALL data is SAMPLE/DEMO data.
// Real OTA / Google Calendar integration is NOT wired here (see DESIGN.md §5).
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const PUBLIC = path.join(__dirname, 'public');

// ---- Config (editable: motel name, rooms, base prices) --------------------
const CONFIG = {
  motelName: '해밀스테이',
  radiusKmDefault: 3,
  roomTypes: [
    { id: 'DLX', name: '디럭스', basePrice: 85000, capacity: 2 },
    { id: 'MINI', name: '미니룸', basePrice: 45000, capacity: 2 },
  ],
  rooms: [
    { id: 'R201', number: '201', typeId: 'DLX' },
    { id: 'R202', number: '202', typeId: 'DLX' },
    { id: 'R203', number: '203', typeId: 'DLX' },
    { id: 'R204', number: '204', typeId: 'DLX' },
    { id: 'R205', number: '205', typeId: 'DLX' },
    { id: 'R206', number: '206', typeId: 'DLX' },
    { id: 'R207', number: '207', typeId: 'DLX' },
    { id: 'R208', number: '208', typeId: 'DLX' },
    { id: 'R209', number: '209', typeId: 'DLX' },
    { id: 'R210', number: '210', typeId: 'DLX' },
    { id: 'R211', number: '211', typeId: 'DLX' },
    { id: 'R212', number: '212', typeId: 'DLX' },
    { id: 'R213', number: '213', typeId: 'DLX' },
    { id: 'R214', number: '214', typeId: 'DLX' },
    { id: 'R101', number: '101', typeId: 'MINI' }, { id: 'R102', number: '102', typeId: 'MINI' },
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

// ---- Mock data -------------------------------------------------------------
let bookings = [
  { id: 'B0001', roomId: 'R201', typeId: 'DLX', channel: 'naver', guestName: '홍*동', checkIn: '2026-12-11', checkOut: '2026-12-13', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
  { id: 'B0002', roomId: 'R202', typeId: 'DLX', channel: 'yeogi', guestName: '김*수', checkIn: '2026-12-11', checkOut: '2026-12-12', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
  { id: 'B0003', roomId: 'R205', typeId: 'DLX', channel: 'nol', guestName: '이*영', checkIn: '2026-12-12', checkOut: '2026-12-14', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
  { id: 'B0004', roomId: 'R101', typeId: 'MINI', channel: 'agoda', guestName: '박*민', checkIn: '2026-12-12', checkOut: '2026-12-15', pricePerNight: 45000, status: 'confirmed', source: 'mock' },
  { id: 'B0005', roomId: 'R203', typeId: 'DLX', channel: 'kkulstay', guestName: '최*아', checkIn: '2026-12-13', checkOut: '2026-12-14', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
  { id: 'B0006', roomId: 'R206', typeId: 'DLX', channel: 'google', guestName: '정*훈', checkIn: '2026-12-13', checkOut: '2026-12-16', pricePerNight: 85000, status: 'confirmed', source: 'ics' },
  { id: 'B0007', roomId: 'R204', typeId: 'DLX', channel: 'manual', guestName: '강*호', checkIn: '2026-12-14', checkOut: '2026-12-15', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
  { id: 'B0008', roomId: 'R102', typeId: 'MINI', channel: 'naver', guestName: '윤*지', checkIn: '2026-12-15', checkOut: '2026-12-17', pricePerNight: 45000, status: 'confirmed', source: 'mock' },
  { id: 'B0009', roomId: 'R201', typeId: 'DLX', channel: 'yeogi', guestName: '신*범', checkIn: '2026-12-15', checkOut: '2026-12-16', pricePerNight: 85000, status: 'cancelled', source: 'mock' },
  { id: 'B0010', roomId: 'R207', typeId: 'DLX', channel: 'nol', guestName: '문*희', checkIn: '2026-12-18', checkOut: '2026-12-20', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
  { id: 'B0011', roomId: 'R202', typeId: 'DLX', channel: 'agoda', guestName: '오*석', checkIn: '2026-12-19', checkOut: '2026-12-21', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
  { id: 'B0012', roomId: 'R102', typeId: 'MINI', channel: 'kkulstay', guestName: '한*별', checkIn: '2026-12-19', checkOut: '2026-12-22', pricePerNight: 45000, status: 'confirmed', source: 'mock' },
];
let nextBooking = 13;

let pricingRules = [
  { id: 'rule-1', enabled: true, name: '잔여 2실 이하: 아고다·꿀스테이 닫기 + 15% 인상', threshold: 2, compare: '<=', scope: 'type', closeChannels: ['agoda', 'kkulstay'], raisePct: 15, raiseKrw: 0, lowerPct: 0 },
  { id: 'rule-2', enabled: true, name: '금·토, 잔여 3실 이하: +10% 인상', threshold: 3, compare: '<=', scope: 'type', closeChannels: [], raisePct: 10, raiseKrw: 0, lowerPct: 0, weekendOnly: true },
  { id: 'rule-3', enabled: true, name: '평일, 잔여 5실 이상: -10% 할인, 전 채널 열기', threshold: 5, compare: '>=', scope: 'all', closeChannels: [], raisePct: 0, raiseKrw: 0, lowerPct: 10, weekdayOnly: true },
  { id: 'rule-4', enabled: false, name: '당일, 잔여 4실 이상: -15% 당일 특가', threshold: 4, compare: '>=', scope: 'all', closeChannels: [], raisePct: 0, raiseKrw: 0, lowerPct: 15, sameDayOnly: true },
];

let competitors = [
  { id: 'C1', name: '하늘모텔 (샘플)', distanceKm: 0.8, prices: { weekday: 45000, weekend: 60000, sameDay: 50000 } },
  { id: 'C2', name: '달빛모텔 (샘플)', distanceKm: 1.2, prices: { weekday: 50000, weekend: 65000, sameDay: 55000 } },
  { id: 'C3', name: '별밤모텔 (샘플)', distanceKm: 1.9, prices: { weekday: 60000, weekend: 75000, sameDay: 62000 } },
  { id: 'C4', name: '초원모텔 (샘플)', distanceKm: 2.5, prices: { weekday: 48000, weekend: 58000, sameDay: 52000 } },
  { id: 'C5', name: '파도모텔 (샘플)', distanceKm: 4.2, prices: { weekday: 40000, weekend: 55000, sameDay: 45000 } },
];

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

// Minimal .ics parser (stub: DTSTART/DTEND/SUMMARY only)
function parseIcs(text) {
  const events = [];
  const blocks = text.split('BEGIN:VEVENT').slice(1);
  for (const b of blocks) {
    const get = (k) => { const m = b.match(new RegExp('^' + k + '[^:]*:(.+)$', 'm')); return m ? m[1].trim() : null; };
    const s = get('DTSTART'), e = get('DTEND'), sum = get('SUMMARY');
    if (!s || !e) continue;
    const f = (v) => v.slice(0, 4) + '-' + v.slice(4, 6) + '-' + v.slice(6, 8);
    events.push({ summary: sum || '(제목 없음)', checkIn: f(s), checkOut: f(e), source: 'ics' });
  }
  return events;
}

const SAMPLE_ICS = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//StayOps//Sample//KO',
  'BEGIN:VEVENT', 'UID:sample-1@stayops', 'DTSTART:20261220T150000', 'DTEND:20261221T110000', 'SUMMARY:Google Calendar 예약 (샘플) — 디럭스', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:sample-2@stayops', 'DTSTART:20261221T150000', 'DTEND:20261223T110000', 'SUMMARY:Google Calendar 예약 (샘플) — 디럭스', 'END:VEVENT',
  'END:VCALENDAR', '',
].join('\r\n');

// ---- HTTP ------------------------------------------------------------------
function send(res, code, obj, type = 'application/json') {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => { let t = ''; req.on('data', c => t += c); req.on('end', () => resolve(t)); });
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ics': 'text/calendar' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  // --- APIs ---
  if (p === '/api/status') {
    const today = fmt(new Date());
    return send(res, 200, { motelName: CONFIG.motelName, today, sampleData: true, roomsTotal: CONFIG.rooms.length, remainingToday: remaining(null, today), bookingsTotal: bookings.filter(b => b.status === 'confirmed').length, channels: CONFIG.channels.length, radiusKmDefault: CONFIG.radiusKmDefault });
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
    const body = JSON.parse(await readBody(req) || '{}');
    if (!body.roomId || !body.checkIn || !body.checkOut) return send(res, 400, { error: 'roomId, checkIn, checkOut가 필요합니다.' });
    if (nights(body.checkIn, body.checkOut) < 1) return send(res, 400, { error: '체크아웃은 체크인보다 하루 이상 뒤여야 합니다.' });
    const clash = bookings.find(b => b.roomId === body.roomId && b.status === 'confirmed' && b.checkIn < body.checkOut && body.checkIn < b.checkOut);
    if (clash) return send(res, 409, { error: `중복 예약: ${body.roomId}호에 ${clash.checkIn}~${clash.checkOut} 예약(${clash.id})이 이미 있습니다.`, conflict: clash });
    const type = CONFIG.roomTypes.find(t => t.id === body.typeId) || CONFIG.roomTypes[0];
    const n = nights(body.checkIn, body.checkOut);
    const price = body.pricePerNight || type.basePrice;
    const nb = { id: 'B' + String(nextBooking++).padStart(4, '0'), roomId: body.roomId, typeId: type.id, channel: body.channel || 'manual', guestName: body.guestName || '손님', checkIn: body.checkIn, checkOut: body.checkOut, pricePerNight: price, totalPrice: price * n, status: 'confirmed', source: 'manual' };
    bookings.push(nb);
    return send(res, 201, nb);
  }
  if (p.startsWith('/api/bookings/') && req.method === 'PATCH') {
    const id = p.split('/')[3];
    const body = JSON.parse(await readBody(req) || '{}');
    const b = bookings.find(x => x.id === id);
    if (!b) return send(res, 404, { error: '예약이 없습니다.' });
    if (body.status) b.status = body.status;
    if (body.guestName) b.guestName = body.guestName;
    return send(res, 200, b);
  }
  if (p === '/api/pricing/rules' && req.method === 'GET') return send(res, 200, pricingRules);
  if (p === '/api/pricing/rules' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req) || '{}');
    if (body.id) { const r = pricingRules.find(x => x.id === body.id); if (r) Object.assign(r, body); return send(res, 200, r || {}); }
    const nr = { id: 'rule-' + Date.now(), enabled: true, threshold: 2, compare: '<=', scope: 'type', closeChannels: [], raisePct: 0, raiseKrw: 0, lowerPct: 0, ...body };
    pricingRules.push(nr);
    return send(res, 201, nr);
  }
  if (p === '/api/pricing/simulate' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req) || '{}');
    return send(res, 200, simulate(body.date || fmt(new Date()), body.typeId || 'DLX'));
  }
  if (p === '/api/competitors' && req.method === 'GET') {
    const r = Number(url.searchParams.get('radiusKm') || CONFIG.radiusKmDefault);
    return send(res, 200, competitors.map(c => ({ ...c, inRadius: c.distanceKm <= r })));
  }
  if (p === '/api/competitors' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req) || '{}');
    if (body.id) { const c = competitors.find(x => x.id === body.id); if (c) Object.assign(c, body); return send(res, 200, c || {}); }
    const nc = { id: 'C' + Date.now(), name: body.name || '새 모텔 (샘플)', distanceKm: Number(body.distanceKm || 1), prices: body.prices || { weekday: 50000, weekend: 65000, sameDay: 55000 } };
    competitors.push(nc);
    return send(res, 201, nc);
  }
  if (p === '/api/calendar/sample.ics') return send(res, 200, SAMPLE_ICS, 'text/calendar');
  if (p === '/api/calendar/ics' && req.method === 'POST') {
    const text = await readBody(req);
    const events = parseIcs(text);
    return send(res, 200, { dryRun: true, parsed: events.length, events, note: '파싱 스텁: 실제 예약으로 확정하지 않았습니다. 화면에서 확인 후 확정하세요.' });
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
});

server.listen(PORT, () => console.log(`StayOps prototype running at http://localhost:${PORT} (sample data only)`));
