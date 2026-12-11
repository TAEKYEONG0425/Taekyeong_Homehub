// StayOps — 채널 관리 '한 달 캘린더' 규칙 저장소.
//
// 예약 캘린더(lib/calendar.js)와는 다른 것이다. 여기는 5개 파트너 채널
// (여기어때·야놀자(놀)·아고다·네이버·꿀스테이) × 객실 타입 3종
// (deluxe=디럭스 / mini=미니룸 / dayuse=대실)의 **판매 설정**을 날짜별로 저장한다.
//
// 저장 모양 (state.channelCalendar — data/state.json):
//   {
//     "2026-12-12": {
//       "yeogi": {
//         "deluxe": { open: false, price: 85000, allotment: 2, updatedAt: "2026-12-12T..." },
//         "dayuse": { open: true,  price: 40000, allotment: null, updatedAt: "…" }
//       },
//       …
//     }
//   }
//
//  - open: true(열기) / false(닫기) / 없음(변경 안 함)
//  - price: 1박(또는 대실) 금액(원) / null(변경 안 함)
//  - allotment: 열어 둘 객실 수(개) / null(변경 안 함)
//  한 번 저장한 값은 다음 일괄 적용에서 그 항목을 다시 지정하지 않으면 그대로 남는다.
//  이 파일은 "무엇을 저장했는지"만 다룬다. 실제 파트너센터 반영은 작업 큐
//  (lib/channels/queue.js) → 브리지(bridge/worker.js)가 맡고, 여기서는 성공을 꾸미지 않는다.
const TYPES = ['deluxe', 'mini', 'dayuse'];
const TYPE_LABEL = { deluxe: '디럭스', mini: '미니룸', dayuse: '대실' };
const MAX_DATES = 62; // 한 번에 두 달까지
const MAX_PRICE = 10000000; // 1,000만원
const MAX_ALLOTMENT = 99;

function ensure(state) {
  if (!state || typeof state !== 'object') throw new Error('state가 없습니다.');
  if (!state.channelCalendar || typeof state.channelCalendar !== 'object' || Array.isArray(state.channelCalendar)) {
    state.channelCalendar = {};
  }
  return state;
}

// 'YYYY-MM' → { year, month } | null
function parseMonth(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  const mon = Number(m[2]);
  if (mon < 1 || mon > 12) return null;
  if (year < 2000 || year > 2100) return null;
  return { year, month: mon };
}

// 'YYYY-MM-DD'가 실제 달력에 있는 날짜인지 (2026-02-30 같은 값 거르기)
function isRealDate(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || '').trim());
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

function daysInMonth(month) {
  const p = parseMonth(month);
  if (!p) return [];
  const last = new Date(p.year, p.month, 0).getDate();
  const out = [];
  for (let d = 1; d <= last; d++) {
    out.push(`${month}-${String(d).padStart(2, '0')}`);
  }
  return out;
}

// 중복 제거 + 오래된 순 정렬. 하나라도 잘못된 날짜면 Error(400).
function normalizeDates(input) {
  if (!Array.isArray(input) || input.length === 0) throw new Error('dates에 날짜를 하나 이상 넣어 주세요.');
  if (input.length > MAX_DATES) throw new Error(`한 번에 ${MAX_DATES}일까지만 적용할 수 있습니다.`);
  const set = new Set();
  for (const raw of input) {
    const date = String(raw == null ? '' : raw).trim().slice(0, 10);
    if (!isRealDate(date)) throw new Error(`날짜 형식이 잘못되었습니다: ${raw} (YYYY-MM-DD)`);
    set.add(date);
  }
  return [...set].sort();
}

function intOrNull(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`${label}는 정수로 넣어 주세요: ${value}`);
  if (n < min || n > max) throw new Error(`${label}는 ${min}~${max} 사이여야 합니다: ${value}`);
  return n;
}

// rules: { deluxe: { open, price, allotment }, mini: {...}, dayuse: {...} }
// 아무 것도 바꾸지 않는 항목(open 없음 + 금액·객실 수 비움)은 빼고 돌려준다.
function normalizeRules(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('rules가 필요합니다.');
  const out = {};
  for (const type of TYPES) {
    const raw = input[type];
    if (raw == null) continue;
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`rules.${type} 형식이 잘못되었습니다.`);
    let open = null;
    const o = raw.open;
    if (o === true || o === 'open' || o === '열기') open = true;
    else if (o === false || o === 'close' || o === '닫기') open = false;
    else if (o == null || o === '' || o === 'none' || o === '변경 안 함') open = null;
    else throw new Error(`rules.${type}.open은 open/close/변경 안 함 중 하나여야 합니다: ${o}`);
    const price = intOrNull(raw.price, `rules.${type}.price`, { min: 0, max: MAX_PRICE });
    const allotment = intOrNull(raw.allotment, `rules.${type}.allotment`, { min: 0, max: MAX_ALLOTMENT });
    if (open == null && price == null && allotment == null) continue;
    out[type] = { open, price, allotment };
  }
  if (Object.keys(out).length === 0) throw new Error('열기/닫기·금액·객실 수 중 하나는 정해야 합니다.');
  return out;
}

function changeCount(rules) {
  let n = 0;
  for (const type of TYPES) {
    const r = rules[type];
    if (!r) continue;
    if (r.open === true || r.open === false) n += 1;
    if (r.price != null) n += 1;
    if (r.allotment != null) n += 1;
  }
  return n;
}

// 날짜 × 채널 × 타입에 규칙을 저장한다. 돌려주는 cells는 실제로 손댄 칸 수.
function apply(state, { dates, channels, rules, now = Date.now() } = {}) {
  ensure(state);
  const list = normalizeDates(dates);
  if (!Array.isArray(channels) || channels.length === 0) throw new Error('channels에 예약처를 하나 이상 넣어 주세요.');
  const normRules = normalizeRules(rules);
  const at = new Date(now).toISOString();
  const changed = [];
  for (const date of list) {
    const day = state.channelCalendar[date] || (state.channelCalendar[date] = {});
    for (const ch of channels) {
      const perChannel = day[ch] || (day[ch] = {});
      for (const type of TYPES) {
        const r = normRules[type];
        if (!r) continue;
        const cell = perChannel[type] || (perChannel[type] = {});
        if (r.open === true || r.open === false) cell.open = r.open;
        if (r.price != null) cell.price = r.price;
        if (r.allotment != null) cell.allotment = r.allotment;
        cell.updatedAt = at;
        changed.push({ date, channel: ch, type });
      }
    }
  }
  return { dates: list, channels: channels.slice(), rules: normRules, cells: changed.length, changed, at };
}

// 한 날짜의 뱃지용 요약 — 닫힘/열림/수정(금액·객실 수) 칸 수.
function summarizeDay(day) {
  const out = { cells: 0, closed: 0, opened: 0, priced: 0, allotment: 0, edited: 0, channels: [] };
  if (!day || typeof day !== 'object') return out;
  const chSet = new Set();
  for (const [ch, perType] of Object.entries(day)) {
    if (!perType || typeof perType !== 'object') continue;
    for (const type of TYPES) {
      const r = perType[type];
      if (!r || typeof r !== 'object') continue;
      out.cells += 1;
      chSet.add(ch);
      if (r.open === false) out.closed += 1;
      else if (r.open === true) out.opened += 1;
      if (r.price != null) out.priced += 1;
      if (r.allotment != null) out.allotment += 1;
      if (r.price != null || r.allotment != null) out.edited += 1;
    }
  }
  out.channels = [...chSet];
  return out;
}

// GET /api/channels/calendar?month=YYYY-MM 응답 본문.
// 저장된 날짜만 days에 넣는다(화면은 빈 날짜를 스스로 그린다).
function monthFor(state, month) {
  ensure(state);
  const p = parseMonth(month);
  if (!p) throw new Error(`month 형식이 잘못되었습니다: ${month} (YYYY-MM)`);
  const prefix = `${month}-`;
  const days = {};
  const totals = { days: 0, cells: 0, closed: 0, opened: 0, priced: 0, allotment: 0, edited: 0 };
  for (const [date, day] of Object.entries(state.channelCalendar)) {
    if (!date.startsWith(prefix)) continue;
    const summary = summarizeDay(day);
    if (summary.cells === 0) continue;
    days[date] = { channels: day, summary };
    totals.days += 1;
    for (const k of ['cells', 'closed', 'opened', 'priced', 'allotment', 'edited']) totals[k] += summary[k];
  }
  return { month, days, totals };
}

module.exports = {
  TYPES, TYPE_LABEL, MAX_DATES, MAX_PRICE, MAX_ALLOTMENT,
  ensure, parseMonth, isRealDate, daysInMonth, normalizeDates, normalizeRules, changeCount, apply, summarizeDay, monthFor,
};
