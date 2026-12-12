// StayOps — 5개 예약처 '실시간 현황'(읽기 연동 결과) 저장소.
//
// 태경 님 요청(2026-12-12, #41623·#41632):
//   "현재 각 예약처별 몇 개 열려있는지 얼마에 열려있는지 더 나와야 될 것 같은데"
//   "현황과 우리가 열고 닫을 것도 넣고"
// 채널 관리 화면은 **StayOps에 저장한 계획**(channelCalendar)과 별도로
// **파트너센터에서 실제로 읽어 온 값**(channelLive)을 함께 보여 준다.
//
// 저장 모양 (state.channelLive — data/state.json):
//   {
//     "yeogi": {
//       at: "2026-12-12T02:40:00.000Z",     // 마지막으로 실제 읽은 시각
//       source: "executor",                   // executor | bridge | public-page
//       url: "https://ad.goodchoice.kr/reservation/calendar/stay/2026-12",
//       month: "2026-12",
//       error: null,                          // 마지막 실패 사유
//       session: { ok:true, at:"…" },
//       days: {
//         "2026-12-12": {
//           products: [
//             { name:"미니룸", type:"mini", state:"마감", open:false, price:82000, remaining:0, sold:1 },
//             { name:"디럭스", type:"deluxe", state:"마감", open:false, price:92000, remaining:1, sold:2 },
//             { name:"디럭스 (도보전용)", type:"deluxe", state:"마감", open:false, price:88000, remaining:1, sold:3 }
//           ],
//           types: {                         // products 를 3타입으로 묶은 값(화면 요약용)
//             deluxe: { supported:true, open:false, price:88000, remaining:2, sold:5, state:"마감" },
//             mini:   { supported:true, open:false, price:82000, remaining:0, sold:1, state:"마감" },
//             dayuse: { supported:false }
//           }
//         }
//       }
//     }
//   }
//
// 규칙
//  - open(열림/닫힘)은 파트너센터가 보여 준 상태를 그대로 옮긴다: 판매=true, 마감·준비중·종료=false,
//    매진(재고 0)은 '판매 중이지만 잔여 0'이다. state 문자열을 함께 남겨 화면이 구분해 보여 준다.
//  - remaining(잔여)은 파트너센터 표기 그대로. 모르면 null — 0으로 꾸미지 않는다.
//  - 플랫폼에 없는 상품(예: 대실 미운영)은 { supported:false } 그대로. 화면은 '-'로 표시한다.
//  - 실제 사이트를 읽는 일은 실행기(lib/channels/executor)가 하고, 이 파일은 저장·요약만 한다.
const TYPES = ['deluxe', 'mini', 'dayuse'];
const TYPE_LABEL = { deluxe: '디럭스', mini: '미니룸', dayuse: '대실' };
const STALE_MS = 30 * 60 * 1000;
const MAX_DAYS = 120;

function ensure(state) {
  if (!state || typeof state !== 'object') throw new Error('state가 없습니다.');
  if (!state.channelLive || typeof state.channelLive !== 'object' || Array.isArray(state.channelLive)) {
    state.channelLive = {};
  }
  return state;
}

function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')); }
function isMonth(s) { return /^\d{4}-\d{2}$/.test(String(s || '')); }

function intOrNull(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n) : null;
}

// 파트너센터 상태 문자열 → 열림/닫힘. (모르는 표기는 null — 추측하지 않는다.)
const OPEN_STATES = new Set(['판매', '판매중', 'open', 'Open', 'OPEN', '예약가능']);
const CLOSED_STATES = new Set(['마감', '준비중', '준비', '종료', '미설정', 'closed', 'Closed', 'CLOSED', 'blocked']);
function stateToOpen(state) {
  if (!state) return null;
  const s = String(state).trim();
  if (OPEN_STATES.has(s) || s === '매진') return true; // 매진 = 판매 중·재고 0
  if (CLOSED_STATES.has(s)) return false;
  return null;
}

function normalizeProduct(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || raw.key || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) return null;
  const state = raw.state == null ? null : String(raw.state).trim().slice(0, 12) || null;
  return {
    key: String(raw.key || name).slice(0, 40),
    name,
    type: TYPES.includes(raw.type) ? raw.type : null,
    state,
    open: raw.open === true ? true : raw.open === false ? false : stateToOpen(state),
    price: intOrNull(raw.price),
    remaining: intOrNull(raw.remaining),
    allotment: intOrNull(raw.allotment),
    sold: intOrNull(raw.sold),
  };
}

// 상품 여러 개를 3타입 요약으로 묶는다.
function aggregateTypes(products) {
  const out = {};
  for (const type of TYPES) {
    const list = (products || []).filter((p) => p && p.type === type);
    if (list.length === 0) { out[type] = { supported: false }; continue; }
    const opens = list.filter((p) => p.open === true);
    const closes = list.filter((p) => p.open === false);
    let open = null;
    if (opens.length) open = true;
    else if (closes.length === list.length) open = false;
    const remainders = list.map((p) => p.remaining).filter((n) => n != null);
    const solds = list.map((p) => p.sold).filter((n) => n != null);
    const prices = list.map((p) => p.price).filter((n) => n != null);
    out[type] = {
      supported: true,
      open,
      state: opens.length ? '판매' : (closes.length ? list[0].state : null),
      price: prices.length ? Math.min(...prices) : null,
      remaining: remainders.length ? remainders.reduce((a, b) => a + b, 0) : null,
      sold: solds.length ? solds.reduce((a, b) => a + b, 0) : null,
      products: list.length,
    };
  }
  return out;
}

function normalizeDay(raw) {
  if (!raw || typeof raw !== 'object') return { products: [], types: aggregateTypes([]) };
  const products = [];
  if (Array.isArray(raw.products)) {
    for (const p of raw.products) { const n = normalizeProduct(p); if (n) products.push(n); }
  }
  if (products.length === 0 && raw.types) {
    // 타입만 넘어온 경우(수동 입력·테스트) — 타입을 상품처럼 보관한다.
    for (const type of TYPES) {
      const t = raw.types[type];
      if (!t) continue;
      if (t.supported === false) continue;
      products.push(normalizeProduct({ name: TYPE_LABEL[type], type, ...t }));
    }
  }
  return { products, types: aggregateTypes(products) };
}

function trimDays(entry) {
  const keys = Object.keys(entry.days || {});
  if (keys.length <= MAX_DAYS) return;
  keys.sort();
  for (const k of keys.slice(0, keys.length - MAX_DAYS)) delete entry.days[k];
}

function meta(entry, m = {}) {
  entry.at = m.at || new Date().toISOString();
  if (m.source) entry.source = String(m.source).slice(0, 24);
  if (m.url) entry.url = String(m.url).slice(0, 400);
  if (m.month && isMonth(m.month)) entry.month = m.month;
  entry.error = m.error ? String(m.error).slice(0, 300) : null;
  if (m.session) entry.session = m.session;
}

// 한 채널의 하루치 상태를 저장한다. day = { products:[…] } 또는 { types:{…} }
function setDay(state, id, date, day, m = {}) {
  ensure(state);
  if (!id) throw new Error('channel id가 필요합니다.');
  if (!isDate(date)) throw new Error(`날짜 형식이 잘못되었습니다: ${date}`);
  const entry = state.channelLive[id] || (state.channelLive[id] = { days: {} });
  if (!entry.days) entry.days = {};
  entry.days[date] = normalizeDay(day);
  meta(entry, { month: date.slice(0, 7), ...m });
  trimDays(entry);
  return entry;
}

// 한 채널의 한 달치(날짜 여러 개)를 저장한다. days: { 'YYYY-MM-DD': { products:[…] } }
function setMonth(state, id, month, days, m = {}) {
  ensure(state);
  if (!isMonth(month)) throw new Error(`month 형식이 잘못되었습니다: ${month}`);
  const entry = state.channelLive[id] || (state.channelLive[id] = { days: {} });
  if (!entry.days) entry.days = {};
  let count = 0;
  for (const [date, day] of Object.entries(days || {})) {
    if (!isDate(date) || !date.startsWith(month)) continue;
    entry.days[date] = normalizeDay(day);
    count += 1;
  }
  meta(entry, { month, ...m });
  trimDays(entry);
  return { entry, count };
}

// 실패를 기록한다(마지막 성공 값은 지우지 않는다).
function setError(state, id, error, m = {}) {
  ensure(state);
  const entry = state.channelLive[id] || (state.channelLive[id] = { days: {} });
  entry.error = error ? String(error).slice(0, 300) : null;
  entry.errorAt = new Date(m.now || Date.now()).toISOString();
  if (m.session) entry.session = m.session;
  return entry;
}

// 하루치 요약(몇 개 열려 있는지·얼마인지).
function summarize(day) {
  const out = { openTypes: 0, closedTypes: 0, remaining: 0, allotment: 0, sold: 0, prices: [], unsupported: [], unknown: [], openProducts: 0, closedProducts: 0 };
  const types = day && day.types ? day.types : {};
  for (const type of TYPES) {
    const t = types[type];
    if (!t) continue;
    if (t.supported === false) { out.unsupported.push(type); continue; }
    if (t.open === true) out.openTypes += 1;
    else if (t.open === false) out.closedTypes += 1;
    else out.unknown.push(type);
    if (t.remaining != null) out.remaining += t.remaining;
    if (t.allotment != null) out.allotment += t.allotment;
    if (t.sold != null) out.sold += t.sold;
    if (t.price != null) out.prices.push({ type, price: t.price, label: TYPE_LABEL[type] });
  }
  for (const p of (day && day.products) || []) {
    if (p.open === true) out.openProducts += 1;
    else if (p.open === false) out.closedProducts += 1;
  }
  return out;
}

function priceRange(summary) {
  const list = (summary.prices || []).map((p) => p.price).filter((n) => Number.isFinite(n));
  if (list.length === 0) return { min: null, max: null };
  return { min: Math.min(...list), max: Math.max(...list) };
}

function staleAt(entry, now = Date.now(), ttl = STALE_MS) {
  if (!entry || !entry.at) return true;
  const at = Date.parse(entry.at);
  if (!Number.isFinite(at)) return true;
  return now - at > ttl;
}

// GET /api/channels/live-status 응답의 채널 1개.
function channelView(state, id, { date, now = Date.now(), ttl = STALE_MS } = {}) {
  ensure(state);
  const entry = state.channelLive[id] || null;
  const day = entry && entry.days ? entry.days[date] : null;
  const types = {};
  for (const type of TYPES) {
    types[type] = day && day.types && day.types[type] ? { ...day.types[type] } : { supported: null };
  }
  const summary = summarize(day);
  const range = priceRange(summary);
  return {
    id,
    date,
    status: day ? (staleAt(entry, now, ttl) ? 'stale' : 'live') : (entry && entry.error ? 'error' : 'unknown'),
    at: entry ? entry.at || null : null,
    error: entry ? entry.error || null : null,
    source: entry ? entry.source || null : null,
    url: entry ? entry.url || null : null,
    session: entry ? entry.session || null : null,
    types,
    products: day ? (day.products || []).map((p) => ({ ...p })) : [],
    summary: {
      openTypes: summary.openTypes,
      closedTypes: summary.closedTypes,
      openProducts: summary.openProducts,
      closedProducts: summary.closedProducts,
      remaining: summary.remaining,
      allotment: summary.allotment,
      sold: summary.sold,
      minPrice: range.min,
      maxPrice: range.max,
      prices: summary.prices,
      unsupported: summary.unsupported,
      unknown: summary.unknown,
    },
  };
}

// 실행기(sync job)가 읽어 온 evidence.live 를 저장한다.
// live = { month, days } 또는 { date, products|types }
function ingestEvidence(state, id, evidence, { now = Date.now() } = {}) {
  ensure(state);
  const live = evidence && evidence.live;
  if (!live) return null;
  const at = new Date(now).toISOString();
  const session = live.session || { ok: true, at };
  if (live.month && live.days) {
    setMonth(state, id, live.month, live.days, { at, source: live.source || 'executor', url: live.url, session });
    return state.channelLive[id];
  }
  if (live.date && (live.products || live.types)) {
    setDay(state, id, live.date, { products: live.products, types: live.types }, { at, source: live.source || 'executor', url: live.url, session });
    return state.channelLive[id];
  }
  return null;
}

module.exports = {
  TYPES, TYPE_LABEL, STALE_MS,
  ensure, setDay, setMonth, setError,
  normalizeProduct, normalizeDay, aggregateTypes, stateToOpen,
  summarize, priceRange, staleAt, channelView, ingestEvidence, isDate, isMonth,
};
