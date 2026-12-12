// StayOps — 파트너센터 달력 글자 → 구조화된 현황(products) 파서.
//
// 실행기는 브라우저에서 '달력 칸의 글자 줄(leafLines)'만 뽑아 오고, 해석은 여기서 한다.
// 그래서 사이트를 열지 않고도 실제 화면 글자 샘플로 단위 테스트를 돌릴 수 있다.
// (표기 방식이 바뀌면 products 가 비어 나오고, 실행기는 조용히 0으로 꾸미지 않고
//  ui_changed 오류로 멈춘다.)
'use strict';

const STATES = ['매진', '마감', '판매', '준비중', '준비', '종료', '미설정', '설정됨'];
const TYPES_FALLBACK = ['deluxe', 'mini', 'dayuse'];
const PRICE_RE = /^(\d{1,3}(?:,\d{3})+|\d{4,6})\s*원?$/;

function normLines(input) {
  const list = Array.isArray(input) ? input : String(input == null ? '' : input).split(/\r?\n/);
  return list.map((t) => String(t).replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function toNumber(s) {
  if (s == null) return null;
  const n = Number(String(s).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : null;
}

function priceOf(token) {
  const m = PRICE_RE.exec(String(token || '').replace(/\s+/g, ' ').trim());
  return m ? toNumber(m[1]) : null;
}

// ---------- 여기어때 (ad.goodchoice.kr /reservation/calendar) -----------------
// 칸 글자 순서: [날짜] (공휴일) → 타입별 [타입명][시간][상태][빠른][판매 N][잔여 M][가격] …
// 예) 12 / 미니룸 / 17시 ~ 익일 11시 / 마감 / 빠른 / 판매 1 / 잔여 0 / 82,000 / 디럭스 …
const YEOGI_ROOMS = [
  { match: /^미니룸/, type: 'mini' },
  { match: /^디럭스\s*\(도보전용\)/, type: 'deluxe' },
  { match: /^디럭스/, type: 'deluxe' },
  { match: /^긴대실|^대실/, type: 'dayuse' },
];

function yeogiRoomOf(token) {
  for (const r of YEOGI_ROOMS) if (r.match.test(token)) return r.type;
  return null;
}

// tab: 'stay' | 'dayuse'. 파트너센터의 대실 탭(/reservation/calendar/hire)은 **숙박 탭과 객실 이름이 같고**
//   판매 유형(대실)만 다르다 — 그래서 대실 탭에서 읽은 상품은 이름과 상관없이 전부 dayuse 로 묶는다.
//   (숙박 탭에서는 이름 그대로: 미니룸=mini, 디럭스=deluxe, '대실'이 적힌 상품만 dayuse)
function parseYeogiCell(lines, { tab } = {}) {
  const tokens = normLines(lines);
  const products = [];
  let current = null;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const type = yeogiRoomOf(tok);
    if (type) {
      current = { name: tok, type, state: null, open: null, price: null, remaining: null, sold: null };
      products.push(current);
      continue;
    }
    if (!current) continue;
    // 화면의 한 줄 표기 「판매 1」「잔여 0」 (ul --room-list > li)
    const compact = /^(판매|잔여)\s*([0-9]+)$/.exec(tok);
    if (compact) {
      if (compact[1] === '판매') current.sold = toNumber(compact[2]);
      else current.remaining = toNumber(compact[2]);
      continue;
    }
    if (current.state == null && STATES.includes(tok)) {
      // 상태 배지. 단 '판매 N' 의 '판매' 는 숫자가 뒤따르므로 배지로 보지 않는다.
      const next = tokens[i + 1];
      if (tok === '판매' && next != null && /^\d+$/.test(next)) { /* 판매 건수 */ } else { current.state = tok; continue; }
    }
    if (tok === '판매') {
      const n = toNumber(tokens[i + 1]);
      if (n != null) { current.sold = n; continue; }
    }
    if (tok === '잔여') {
      const n = toNumber(tokens[i + 1]);
      if (n != null) { current.remaining = n; continue; }
    }
    if (current.price == null) {
      const p = priceOf(tok);
      if (p != null) { current.price = p; continue; }
    }
  }
  const forced = tab === 'dayuse' ? 'dayuse' : null;
  return products.map((p) => ({ ...p, type: forced || p.type, open: stateOpen(p.state) }));
}

// ---------- 놀(NOL) (partner.yanolja.com/sale/motel/calendar) ----------------
// 칸 글자 순서: [날짜] → 상품별 [상태][상품명]([설명])[시간][판매가][예약 N][/ 재고 M][정가] …
// 예) 12 / 마감 / 디럭스 / (넷플릭스 시청 가능, 스낵바 이용 가능) / 21-11시 /
//     82,800원 / 예약 2 / / 재고 0 / 92,000원 …
const NOL_ROOMS = [
  { match: /미니룸|미니/, type: 'mini' },
  { match: /긴대실|대실/, type: 'dayuse' },
  { match: /디럭스|객실|스탠다드|트윈|더블/, type: 'deluxe' },
];

function nolRoomOf(token) {
  for (const r of NOL_ROOMS) if (r.match.test(token)) return r.type;
  return null;
}

function parseNolCell(lines) {
  const tokens = normLines(lines);
  const products = [];
  let current = null;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    // 상태 → 다음 토큰이 상품명이면 새 상품 시작
    if (STATES.includes(tok)) {
      const next = tokens[i + 1];
      const type = next ? nolRoomOf(next) : null;
      if (type) {
        current = { name: next.replace(/\s+/g, ' ').trim(), type, state: tok, open: stateOpen(tok), price: null, listPrice: null, remaining: null, sold: null };
        products.push(current);
        i += 1;
        continue;
      }
      if (current && current.state == null) { current.state = tok; current.open = stateOpen(tok); }
      continue;
    }
    if (!current) continue;
    const soldMatch = /^예약\s*([\d-]+)/.exec(tok);
    if (soldMatch) { current.sold = soldMatch[1] === '-' ? null : toNumber(soldMatch[1]); continue; }
    const stockMatch = /재고\s*([\d-]+)/.exec(tok);
    if (stockMatch) { current.remaining = stockMatch[1] === '-' ? null : toNumber(stockMatch[1]); continue; }
    const p = priceOf(tok);
    if (p != null) {
      if (current.price == null) current.price = p;
      else if (current.listPrice == null) current.listPrice = p;
    }
  }
  return products.map((p) => ({ ...p, open: p.open == null ? stateOpen(p.state) : p.open }));
}

// ---------- 꿀스테이 (pms.coolstay.co.kr /motel-biz-pc/calendar) -------------
// 2026-12-12 실서버 화면(일반 월간 달력 표)을 그대로 옮긴 칸 글자 순서:
//   12 / 변경 / 마감 / 디럭스 / 판매1 / 잔여0 / 92,000 원 / 17시 ~ 익일 11시
//              / 마감 / 미니룸 / 판매0 / 잔여1 / 80,000 원 / 17시 ~ 익일 11시
// → **상태 배지(마감/판매/매진)가 객실 이름 앞에 온다.** 그래서 배지를 보관했다가
//   바로 뒤에 오는 객실 이름에 붙인다(이름 뒤에 오는 표기도 함께 받는다).
//   '판매1'·'잔여0'처럼 숫자가 붙은 표기와 '판매 1' 두 칸 표기를 모두 읽는다.
//   '변경'·'17시 ~ 익일 11시' 같은 조작 버튼·시간 글자는 수치가 아니므로 건너뛴다.
const KKUL_ROOMS = [
  { match: /미니/, type: 'mini' },
  { match: /디럭스|스탠다드|객실|호실|트윈|더블|슈페리어/, type: 'deluxe' },
  { match: /대실|시간/, type: 'dayuse' },
];
const KKUL_STATES = new Set(STATES);
// 버튼·탭 글자('숙박 판매설정', '객실 설정', '변경')를 객실 이름으로 오인하지 않는다.
const KKUL_NOT_NAME = /설정|변경|판매|마감|매진|숙박|대실\s*$|^\d/;
function kkulRoomOf(token) {
  const tok = String(token == null ? '' : token).trim();
  if (!tok || tok.length > 14 || KKUL_NOT_NAME.test(tok)) return null;
  for (const r of KKUL_ROOMS) if (r.match.test(tok)) return r.type;
  return null;
}
// tab: 'stay' | 'dayuse'. 꿀스테이 대실 탭(/motel-biz-pc/calendar 의 「대실」)은 숙박 탭과 객실 이름이
//   같고(디럭스·미니룸) 판매 유형만 다르다 — 대실 탭에서 읽은 상품은 전부 dayuse 로 묶는다.
function parseKkulstayCell(lines, { tab } = {}) {
  const tokens = normLines(lines);
  const products = [];
  let current = null;
  let pendingState = null; // 객실 이름 앞에 온 상태 배지
  const counted = (kind, value) => {
    if (!current) return;
    const n = toNumber(value);
    if (n == null) return;
    if (kind === '잔여' || kind === '재고') current.remaining = n;
    else current.sold = n;
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const type = kkulRoomOf(tok);
    if (type) {
      current = { name: tok, type, state: pendingState, open: null, price: null, remaining: null, sold: null };
      pendingState = null;
      products.push(current);
      continue;
    }
    // '판매1' / '잔여0' (숫자 붙은 표기)
    const compact = /^(판매|잔여|재고|예약)\s*([0-9]+)$/.exec(tok);
    if (compact) { counted(compact[1], compact[2]); continue; }
    // '판매 1' / '잔여 0' (두 칸 표기)
    if (/^(판매|잔여|재고|예약)$/.test(tok) && /^[0-9]{1,3}$/.test(tokens[i + 1] || '')) {
      counted(tok, tokens[i + 1]);
      i += 1;
      continue;
    }
    if (KKUL_STATES.has(tok)) {
      if (current && current.state == null) current.state = tok;
      else pendingState = tok;
      continue;
    }
    if (!current) continue;
    if (current.price == null) {
      const p = priceOf(tok);
      if (p != null) current.price = p;
    }
  }
  const forced = tab === 'dayuse' ? 'dayuse' : null;
  return products.map((p) => ({ ...p, type: forced || p.type, open: p.open == null ? stateOpen(p.state) : p.open }));
}

// ---------- 아고다 (portal.agoda.com ARI Calendar) --------------------------
// 칸 표기(영문): 'Closed', 'Sold out', '1 left', 'KRW 50,000', 'Open',
//               'Bookable' / 'Unbookable'(Partner Portal 달력이 객실 아래에 적는 상태)
// type 은 부르는 쪽이 객실 이름으로 정한다(Mini Room → mini, Deluxe → deluxe).
function parseAgodaCell(lines, productName, type) {
  const text = normLines(lines).join(' ');
  const lower = text.toLowerCase();
  let open = null;
  if (/\bunbookable\b/.test(lower)) open = false;
  else if (/\bclosed\b/.test(lower)) open = false;
  else if (/\bsold\s*out\b/.test(lower)) open = true; // 매진 = 판매 중·잔여 0
  else if (/\bbookable\b/.test(lower)) open = true;
  else if (/\bopen\b/.test(lower)) open = true;
  const left = /(\d+)\s*left/i.exec(text) || /remaining\s*(?:availability)?\s*[:：]?\s*(\d+)/i.exec(text);
  const price = /(?:KRW|₩)\s*([\d,]+)/i.exec(text) || /([\d,]{4,})\s*원/.exec(text);
  const state = /\bunbookable\b/i.test(text) ? 'Unbookable'
    : /\bclosed\b/i.test(text) ? 'Closed'
      : /\bsold\s*out\b/i.test(text) ? 'Sold out'
        : /\bbookable\b/i.test(text) ? 'Bookable'
          : /\bopen\b/i.test(text) ? 'Open' : null;
  if (!state && !left && !price) return [];
  return [{
    name: productName || '객실', type: TYPES_FALLBACK.includes(type) ? type : 'deluxe', state, open,
    price: price ? toNumber(price[1]) : null,
    remaining: left ? toNumber(left[1]) : (open === false ? 0 : null),
    sold: null,
  }];
}

// ---------- 네이버 (booking.naver.com 공개 달력) -----------------------------
// 공개 달력 표기: '12.12(토) 오늘 마감', '준비된 수량이 모두 매진되었습니다', '5매'
function parseNaverPublic(lines) {
  const text = normLines(lines).join(' ');
  const soldOut = /매진|마감|판매\s*종료/.test(text);
  const stock = /(\d+)\s*매/.exec(text);
  return [{
    name: '객실', type: 'deluxe', state: soldOut ? '마감' : (stock ? '판매' : null),
    open: soldOut ? false : (stock ? true : null),
    price: null,
    remaining: stock ? toNumber(stock[1]) : (soldOut ? 0 : null),
    sold: null,
  }];
}

const OPEN_SET = new Set(['판매', '설정됨', 'open', 'Open', 'OPEN']);
const CLOSED_SET = new Set(['마감', '준비중', '준비', '종료', '미설정', 'closed', 'Closed', 'CLOSED']);
function stateOpen(state) {
  if (!state) return null;
  const s = String(state).trim();
  if (OPEN_SET.has(s) || s === '매진') return true;
  if (CLOSED_SET.has(s)) return false;
  return null;
}

// 칸에서 날짜(1~31) 뽑기 — 첫 숫자 토큰(1~2자리) 또는 '12.12' 형태
function dayOf(lines, { month } = {}) {
  const tokens = normLines(lines);
  for (const tok of tokens.slice(0, 6)) {
    const cleaned = tok.replace(/\s*\(.*\)\s*$/, '').trim();
    const m = /^(\d{1,2})(?:\.(\d{1,2}))?(?:일)?$/.exec(cleaned);
    if (m) {
      const d = Number(m[2] || m[1]);
      if (d >= 1 && d <= 31) return d;
    }
  }
  if (month) {
    const m = new RegExp(`${month.slice(5)}-(\\d{1,2})`).exec(tokens.join(' '));
    if (m) return Number(m[1]);
  }
  return null;
}

module.exports = {
  parseYeogiCell, parseNolCell, parseKkulstayCell, parseAgodaCell, parseNaverPublic,
  stateOpen, dayOf, priceOf, toNumber, normLines, STATES,
};
