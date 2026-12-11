// StayOps — persistent state store (data/state.json).
// Mutable data only: bookings, pricingRules, competitors, nextBooking.
// Room config (CONFIG in server.js) stays in code, not in state.json.
// No credentials are ever stored here.
const fs = require('fs');
const path = require('path');

// Seed = the previous in-memory sample data (해밀스테이, 2026-12-11 기준).
// 객실 ID는 실제 호실을 그대로 쓴다: 3층 301·302·303·305·306·307·308(디럭스)·309(미니룸),
// 5층 501·502·503·505·506·507·508(디럭스)·509(미니룸). 304·504는 없는 호실.
function defaultState() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    nextBooking: 13,
    bookings: [
      { id: 'B0001', roomId: 'R301', typeId: 'DLX', channel: 'naver', guestName: '홍*동', checkIn: '2026-12-11', checkOut: '2026-12-13', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
      { id: 'B0002', roomId: 'R302', typeId: 'DLX', channel: 'yeogi', guestName: '김*수', checkIn: '2026-12-11', checkOut: '2026-12-12', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
      { id: 'B0003', roomId: 'R306', typeId: 'DLX', channel: 'nol', guestName: '이*영', checkIn: '2026-12-12', checkOut: '2026-12-14', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
      { id: 'B0004', roomId: 'R309', typeId: 'MINI', channel: 'agoda', guestName: '박*민', checkIn: '2026-12-12', checkOut: '2026-12-15', pricePerNight: 45000, status: 'confirmed', source: 'mock' },
      { id: 'B0005', roomId: 'R307', typeId: 'DLX', channel: 'kkulstay', guestName: '최*아', checkIn: '2026-12-13', checkOut: '2026-12-14', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
      { id: 'B0006', roomId: 'R501', typeId: 'DLX', channel: 'google', guestName: '정*훈', checkIn: '2026-12-13', checkOut: '2026-12-16', pricePerNight: 85000, status: 'confirmed', source: 'ics' },
      { id: 'B0007', roomId: 'R502', typeId: 'DLX', channel: 'manual', guestName: '강*호', checkIn: '2026-12-14', checkOut: '2026-12-15', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
      { id: 'B0008', roomId: 'R509', typeId: 'MINI', channel: 'naver', guestName: '윤*지', checkIn: '2026-12-15', checkOut: '2026-12-17', pricePerNight: 45000, status: 'confirmed', source: 'mock' },
      { id: 'B0009', roomId: 'R301', typeId: 'DLX', channel: 'yeogi', guestName: '신*범', checkIn: '2026-12-15', checkOut: '2026-12-16', pricePerNight: 85000, status: 'cancelled', source: 'mock' },
      { id: 'B0010', roomId: 'R503', typeId: 'DLX', channel: 'nol', guestName: '문*희', checkIn: '2026-12-18', checkOut: '2026-12-20', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
      { id: 'B0011', roomId: 'R505', typeId: 'DLX', channel: 'agoda', guestName: '오*석', checkIn: '2026-12-19', checkOut: '2026-12-21', pricePerNight: 85000, status: 'confirmed', source: 'mock' },
      { id: 'B0012', roomId: 'R509', typeId: 'MINI', channel: 'kkulstay', guestName: '한*별', checkIn: '2026-12-19', checkOut: '2026-12-22', pricePerNight: 45000, status: 'confirmed', source: 'mock' },
    ],
    pricingRules: [
      { id: 'rule-1', enabled: true, name: '잔여 2실 이하: 아고다·꿀스테이 닫기 + 15% 인상', threshold: 2, compare: '<=', scope: 'type', closeChannels: ['agoda', 'kkulstay'], raisePct: 15, raiseKrw: 0, lowerPct: 0 },
      { id: 'rule-2', enabled: true, name: '금·토, 잔여 3실 이하: +10% 인상', threshold: 3, compare: '<=', scope: 'type', closeChannels: [], raisePct: 10, raiseKrw: 0, lowerPct: 0, weekendOnly: true },
      { id: 'rule-3', enabled: true, name: '평일, 잔여 5실 이상: -10% 할인, 전 채널 열기', threshold: 5, compare: '>=', scope: 'all', closeChannels: [], raisePct: 0, raiseKrw: 0, lowerPct: 10, weekdayOnly: true },
      { id: 'rule-4', enabled: false, name: '당일, 잔여 4실 이상: -15% 당일 특가', threshold: 4, compare: '>=', scope: 'all', closeChannels: [], raisePct: 0, raiseKrw: 0, lowerPct: 15, sameDayOnly: true },
    ],
    competitors: [
      { id: 'C1', name: '하늘모텔 (샘플)', distanceKm: 0.8, prices: { weekday: 45000, weekend: 60000, sameDay: 50000 } },
      { id: 'C2', name: '달빛모텔 (샘플)', distanceKm: 1.2, prices: { weekday: 50000, weekend: 65000, sameDay: 55000 } },
      { id: 'C3', name: '별밤모텔 (샘플)', distanceKm: 1.9, prices: { weekday: 60000, weekend: 75000, sameDay: 62000 } },
      { id: 'C4', name: '초원모텔 (샘플)', distanceKm: 2.5, prices: { weekday: 48000, weekend: 58000, sameDay: 52000 } },
      { id: 'C5', name: '파도모텔 (샘플)', distanceKm: 4.2, prices: { weekday: 40000, weekend: 55000, sameDay: 45000 } },
    ],
  };
}

function validate(state) {
  if (!state || typeof state !== 'object') throw new Error('state is not an object');
  for (const k of ['bookings', 'pricingRules', 'competitors']) {
    if (!Array.isArray(state[k])) throw new Error(`state.${k} is not an array`);
  }
  if (typeof state.nextBooking !== 'number') throw new Error('state.nextBooking is not a number');
  return state;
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
    return { state: validate(JSON.parse(fs.readFileSync(statePath, 'utf8'))), seeded: false, corrupt: false };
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
