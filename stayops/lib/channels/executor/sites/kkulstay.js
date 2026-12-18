// StayOps — 꿀스테이(pms.coolstay.co.kr) 실행 어댑터.
//
// 확인한 화면(2026-12-11~12, 대구 대봉 해밀스테이):
//   대시보드 https://pms.coolstay.co.kr/motel-biz-pc/dashboard
//     - 빠른 설정 체크박스 「오늘 숙박 만실(오늘 숙박 영업 종료)」 「오늘 대실 만실」 「오늘 주차장 만차」
//     - 오늘 숙박 표: 디럭스 잔여 1, 미니룸 잔여 1 / 버튼 「숙박 판매」「숙박 마감」
//     - 오늘 대실 표: 디럭스 잔여 2, 「마감 3시간 STAY」 / 버튼 「대실 판매」「대실 마감」
//   판매캘린더 https://pms.coolstay.co.kr/motel-biz-pc/calendar
//     - 숙박/대실 탭, 날짜 칸 선택 → 하단 [숙박 마감] / [숙박 판매]
//
// 공개 자료(2026-12, 꿀스테이 파트너센터 안내): pms.coolstay.co.kr 가 점주 관리 화면이고
//   예약·객실 관리(판매 가능 객실 정비·일정 조절)가 핵심 기능이다.
//   자세한 DOM 은 로그인 뒤에만 보여서, 아래 실행은 **여러 셀렉터 후보를 차례로 시도**하고
//   끝까지 못 찾으면 화면 글자를 evidence 로 남기고 멈춘다(추측으로 성공 꾸미지 않는다).
//
// 2026-12-12: 열기·닫기(숙박/대실) 실행을 켰다. 객실 수·금액 입력 창은 구조가 아직 확정되지
//   않아 'beta' 로 두고, 창을 못 찾으면 needs_check 로 멈춘다(현장에서 한 번 보고 셀렉터 보정).
//
// 2026-12-18 실서버 확인(자체 CMS 수준 안정화):
//   · sync 는 달력 글자로 잘 읽는데 `close-today`(apply)만 "날짜 칸을 찾지 못했습니다"로 실패했다.
//     원인: 달력 칸은 `div.col.cell` 이고 칸 안에 '판매' 글자가 들어 있는 작은 div 들이 또 있어,
//     helpers.selectDays 의 '가장 안쪽 덩어리' 고르기가 날짜 숫자가 없는 조각만 남겨 버렸다.
//     → selectDates 를 이 사이트 전용으로 바꿨다: `div.col.cell` 의 `span.number`(날짜)로 칸을 찾고
//       선택 표시(배경 rgb(255,238,238))가 없을 때만 `span.number` 를 눌러 고른다(두 번 눌러 풀리지 않게).
//   · 내부 JSON API(참고 — 앱이 부르는 주소, 2026-12-18 확인):
//       GET https://partnergw.prod.coolstay.co.kr/coolstay/ownerweb/motels/rooms/sales
//           ?motel_key=<매장키>&search_type=ST1602&search_extra=YYYYMMDD&item_type=010102(숙박)|010101(대실)
//       응답 result.daily_room_sales[].room_sales[] → { room_name, item_type, sale_yn(Y/N), total_amount(잔여),
//         sales_amount(판매), discount_price/standard_price(판매가), stay_time, start_time, end_time }
//       하루 단위 조회이고 헤더 `app-token`(앱 메모리 토큰)이 필요해 토큰을 꺼내 쓰지 않는다 —
//       한 달 전체는 이 화면 달력(DOM)을 그대로 읽는 편이 안전하고 정확하다.
'use strict';
const parsers = require('../parsers');
const helpers = require('./helpers');

const BASE = 'https://pms.coolstay.co.kr';
const URL_CALENDAR = `${BASE}/motel-biz-pc/calendar`;
const URL_DASHBOARD = `${BASE}/motel-biz-pc/dashboard`;
const CAPABILITIES = { read: 'beta', open: true, close: true, price: 'beta', allotment: 'beta', dayuse: true, multiDate: true };
// 내부 API(참고·테스트용) — 매장키는 응답(auth/refresh)에서 확인한 대구 대봉 해밀스테이.key
const MOTEL_KEY = 'P_KCST_20230502094811_cflQUh';
const API_SALES = 'https://partnergw.prod.coolstay.co.kr/coolstay/ownerweb/motels/rooms/sales';
const ITEM_TYPE = { stay: '010102', dayuse: '010101' };

// 내부 API 응답(하루치) → StayOps 상품 목록. (지금 읽기는 달력 DOM 을 쓰지만, API 구조를 테스트·확장용으로 둔다)
function parseKkulstaySalesApi(json, { tab = 'stay' } = {}) {
  const days = {};
  for (const day of (json && json.result && json.result.daily_room_sales) || []) {
    const dateRaw = String(day.date || '');
    if (!/^\d{8}$/.test(dateRaw)) continue;
    const date = `${dateRaw.slice(0, 4)}-${dateRaw.slice(4, 6)}-${dateRaw.slice(6, 8)}`;
    const products = [];
    for (const r of day.room_sales || []) {
      const open = r.sale_yn === 'Y';
      const remaining = Number.isFinite(Number(r.total_amount)) ? Number(r.total_amount) : null;
      const sold = Number.isFinite(Number(r.sales_amount)) ? Number(r.sales_amount) : null;
      const price = Number.isFinite(Number(r.discount_price)) && Number(r.discount_price) > 0 ? Number(r.discount_price) : Number(r.standard_price) || null;
      let type;
      if (tab === 'dayuse' || r.item_type === ITEM_TYPE.dayuse) type = 'dayuse';
      else if (/미니/.test(r.room_name || '')) type = 'mini';
      else type = 'deluxe';
      products.push({
        name: String(r.room_name || '객실').trim(), type,
        state: open ? (remaining === 0 ? '매진' : '판매') : '마감',
        open: open ? true : false, price, remaining, sold,
      });
    }
    if (products.length) days[date] = { products };
  }
  return days;
}

const TYPE_LABEL = { deluxe: '디럭스', mini: '미니룸', dayuse: '대실' };
const TYPE_ALIASES = {
  deluxe: ['디럭스', '스탠다드', '객실', '호실', '트윈', '더블'],
  mini: ['미니룸', '미니'],
  dayuse: ['대실', '시간'],
};

// 판매캘린더 칸 긁기 — 2026-12-12 실서버 화면(일반 월간 달력 표) 기준.
//
// 왜 다시 썼나: 예전 코드는 `[data-date]` 요소 7개만 먼저 잡고(요일 헤더·하단 버튼 줄),
//   거기서 out 이 비지 않아 달력 표를 보는 두 번째 길로 내려가지 않았다. 그래서
//   detail:"cells=7" 로 ui_changed 가 났다(실서버 테스트).
// 이제는 **날짜 숫자 줄 + 객실 이름 + 판매/잔여/마감 글자**가 함께 있는 가장 안쪽 덩어리를
//   날짜 칸으로 본다: 요일 헤더 7칸, 하단 [숙박 판매]/[숙박 마감] 버튼 줄, 범례는 이 조건에서 빠진다.
const SCRAPE = `(() => {
  const ROOM = /디럭스|미니룸|미니|객실|호실|스탠다드|트윈|더블|대실/;
  const MARK = /잔여|판매|마감|매진|원/;
  const DATE_LINE = /^([0-9]{1,2})(?:[.]([0-9]{1,2}))?(?:일)?$/;
  const WEEKDAY = /^(일|월|화|수|목|금|토)(요일)?$|^(sun|mon|tue|wed|thu|fri|sat)$/i;
  const daysFor = (el) => String(el.innerText || '').split(/[\\r\\n]+/).map(__s.norm).filter(Boolean);
  const dateIn = (lines) => {
    for (const t of lines.slice(0, 3)) {
      if (WEEKDAY.test(t)) return null;
      if (DATE_LINE.test(t)) return t;
    }
    return null;
  };
  const all = [...document.querySelectorAll('table td,[role="gridcell"],div,li')].filter((el) => {
    const t = el.innerText || '';
    return t.length < 1600 && __s.isVisible(el) && ROOM.test(t) && MARK.test(t);
  });
  const picked = [];
  for (const el of all) {
    const lines = daysFor(el);
    const dateLine = dateIn(lines);
    if (!dateLine) continue;
    const attrEl = (el.closest && el.closest('[data-date]')) || el;
    const attr = attrEl.getAttribute ? attrEl.getAttribute('data-date') : null;
    picked.push({ el, lines, date: attr || null });
  }
  // 같은 칸을 겉·속으로 여러 번 잡지 않도록 '더 안쪽 덩어리'만 남긴다.
  const cells = picked
    .filter((c) => !picked.some((o) => o !== c && c.el.contains(o.el)))
    .map((c) => ({ date: c.date, lines: c.lines }));
  return { url: location.href, title: document.title, cells };
})()`;

const LOGIN_CHECK = `(() => {
  const t = (document.body ? document.body.innerText : '') || '';
  const hasPw = !!document.querySelector('input[type="password"]');
  return { url: location.href, hasPw, onLogin: /login/i.test(location.href), venue: t.includes('해밀') || t.includes('판매캘린더') || t.includes('숙박 마감') };
})()`;

async function isLoggedIn(page) {
  const r = await page.eval(LOGIN_CHECK);
  if (!r || r.onLogin || (r.hasPw && !r.venue)) return { ok: false, reason: '꿀스테이 로그인 화면입니다(세션 만료).' };
  if (!r.venue) return { ok: false, reason: '꿀스테이 업체 화면이 확인되지 않습니다.' };
  return { ok: true, url: r.url };
}

async function login(page, { loginId, password } = {}) {
  if (!loginId || !password) return { ok: false, reason: '아이디/비밀번호가 없습니다.' };
  await page.goto(`${BASE}/motel-biz-pc/login`, { settleMs: 2000 });
  // 숨은 칸(휴대폰 인증 등)을 아이디로 고르지 않도록 공통 도우미로 보이는 칸만 채운다.
  const filled = await helpers.fillLogin(page, { loginId, password });
  if (!filled.ok) return { ok: false, code: filled.code, reason: filled.reason, detail: filled.inputs || null };
  await page.eval(`__s.click('button', '로그인', { exact:false }) || __s.click('button[type="submit"]')`);
  try {
    await page.waitFor('!/login/i.test(location.href)', { timeoutMs: 25000, label: '꿀스테이 로그인 완료' });
  } catch (_) {
    const why = await helpers.loginErrorText(page);
    return { ok: false, code: 'login_failed', reason: `꿀스테이 로그인 실패: ${why || '로그인 화면에 그대로 있습니다.'}`, detail: { idField: filled.idName || filled.idPlaceholder || null } };
  }
  return isLoggedIn(page);
}

async function openCalendar(page, month) {
  await page.goto(URL_CALENDAR, { settleMs: 2500 });
  const check = await isLoggedIn(page);
  if (!check.ok) return { ok: false, code: 'session_expired', error: check.reason, url: check.url };
  // 요청한 달이 아니면 한 번만 달을 넘겨 본다(무한 클릭 금지).
  let moved = null;
  try {
    moved = await page.eval(`(() => {
      const m = /(\\\\d{4})\\\\s*[.\\\\-년]\\\\s*(\\\\d{1,2})/.exec(__s.bodyText());
      return m ? m[1] + '-' + String(m[2]).padStart(2, '0') : null;
    })()`);
  } catch (_) { moved = null; }
  if (moved && month && moved !== month) {
    const forward = moved < month;
    await helpers.clickByText(page, forward ? ['›', '>', '다음'] : ['‹', '<', '이전'], { last: forward });
    try { await page.waitFor('true', { timeoutMs: 1500 }); } catch (_) { /* 무시 */ }
  }
  return { ok: true, url: check.url, shownMonth: moved || null };
}

// 지금 화면(한 탭)의 달력 칸을 긁어 날짜별 상품으로 묶는다.
//  tab 'dayuse' 이면 이 탭의 객실(디럭스·미니룸)은 모두 **대실 상품**이다(이름이 같아서 이름으로는 못 가른다).
async function scrapeMonth(page, { month, tab = 'stay' } = {}) {
  const raw = await page.eval(SCRAPE);
  const days = {};
  let count = 0;
  for (const cell of (raw && raw.cells) || []) {
    const dateAttr = cell && typeof cell.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(cell.date) ? cell.date.slice(0, 10) : null;
    const day = dateAttr ? Number(dateAttr.slice(8, 10)) : parsers.dayOf(cell.lines, { month });
    if (!day) continue;
    const date = dateAttr || `${month}-${String(day).padStart(2, '0')}`;
    const products = parsers.parseKkulstayCell(cell.lines, { tab });
    if (!products.length) continue;
    if (!days[date]) days[date] = { products: [] };
    // 같은 칸을 두 번 잡아 같은 상품이 겹치지 않게(잔여 합산이 두 배가 되는 것 방지).
    for (const p of products) {
      const key = JSON.stringify(p);
      if (days[date].products.some((x) => JSON.stringify(x) === key)) continue;
      days[date].products.push(p);
    }
    count += 1;
  }
  if (!count) {
    return {
      ok: false, code: 'ui_changed',
      error: '꿀스테이 판매캘린더의 칸 구조를 읽지 못했습니다(화면 개편/확인 필요).',
      detail: `cells=${(raw && raw.cells && raw.cells.length) || 0}`,
      url: raw && raw.url,
    };
  }
  return { ok: true, days, url: (raw && raw.url) || null, via: (raw && raw.via) || null };
}

// 한 달치 현황 — 숙박 탭을 먼저 읽고, 이어 **대실 탭**도 읽어 더한다(2026-12-13).
//  대실 탭을 못 열면 숙박 값만 돌려주고 tabs.dayuse 에 이유를 남긴다(숙박 값을 대실로 둔갑시키지 않는다).
async function readMonth(page, { month } = {}) {
  const opened = await openCalendar(page, month);
  if (!opened.ok) return { ok: false, code: opened.code, error: opened.error, url: opened.url };
  const stay = await scrapeMonth(page, { month, tab: 'stay' });
  if (!stay.ok) return stay;
  const out = {
    ok: true, month, days: stay.days, url: stay.url || opened.url, source: 'executor',
    tabs: { stay: 'ok', dayuse: null }, warnings: [],
  };
  try {
    const chosen = await chooseTab(page, '대실');
    if (!chosen) {
      out.tabs.dayuse = 'tab_not_found';
      out.warnings.push('꿀스테이 대실 탭을 찾지 못해 대실 현황은 읽지 못했습니다.');
      return out;
    }
    const dayuse = await scrapeMonth(page, { month, tab: 'dayuse' });
    if (!dayuse.ok) {
      out.tabs.dayuse = dayuse.code || 'failed';
      out.warnings.push(`대실 탭을 읽지 못했습니다 — ${dayuse.error || dayuse.code || '알 수 없는 이유'}`);
      return out;
    }
    out.tabs.dayuse = 'ok';
    for (const [date, day] of Object.entries(dayuse.days || {})) {
      if (!out.days[date]) out.days[date] = { products: [] };
      for (const p of day.products || []) {
        const key = JSON.stringify(p);
        if (out.days[date].products.some((x) => JSON.stringify(x) === key)) continue;
        out.days[date].products.push(p);
      }
    }
  } catch (err) {
    out.tabs.dayuse = 'executor_error';
    out.warnings.push(`대실 탭을 읽지 못했습니다 — ${String((err && err.message) || err)}`);
  }
  return out;
}

// 날짜 칸 고르기 — 2026-12-18 수정: div.col.cell 의 span.number(날짜)로 찾는다.
//  · 이미 선택된 칸(배경 rgb(255,238,238))은 다시 누르지 않는다 — 두 번 누르면 선택이 풀린다.
//  · 못 찾으면 예전 공통 도우미(helpers.selectDays)로 물러난다.
async function selectDates(page, dates, month) {
  for (const d of dates) {
    if (!String(d).startsWith(month)) return { ok: false, hits: [], via: 'none', reason: `${d}는 ${month} 달력이 아닙니다(한 달 단위로만 선택).` };
  }
  const numbers = dates.map((d) => Number(String(d).slice(8, 10)));
  let hits = [];
  try {
    hits = await page.eval(`(() => {
      const want = ${JSON.stringify(numbers)};
      const norm = (s) => String(s == null ? '' : s).replace(/[ \\t\\n\\u00a0]+/g, ' ').trim();
      const vis = (el) => __s.isVisible(el);
      const cells = [...document.querySelectorAll('div.col.cell')].filter(vis);
      const fallbackCells = () => [...document.querySelectorAll('div')].filter((el) => {
        if (!vis(el)) return false;
        const ls = String(el.innerText || '').split(/[\\r\\n]+/).map(norm).filter(Boolean);
        return ls.length > 2 && ls.length < 40 && /^\d{1,2}$/.test(ls[0]) && /디럭스|미니룸|대실|STAY|객실/.test(ls.join(' '));
      }).sort((a, b) => String(a.innerText).length - String(b.innerText).length);
      const hit = [];
      for (const dd of want) {
        let cell = cells.find((c) => {
          const n = norm(((c.querySelector('span.number') || {}).innerText) || '');
          return Number(n) === dd;
        });
        if (!cell) cell = fallbackCells().find((c) => Number(String(c.innerText || '').split(/[\\r\\n]+/).map(norm).filter(Boolean)[0]) === dd);
        if (!cell) continue;
        if (cell.closest && cell.closest('[role="dialog"], .modal, [class*="Modal"]')) continue;
        const bg = String(getComputedStyle(cell).backgroundColor || '').replace(/\\s+/g, '');
        const selected = bg === 'rgb(255,238,238)' || cell.getAttribute('aria-checked') === 'true';
        if (!selected) {
          const target = cell.querySelector('span.number') || cell;
          __s.clickEl(target);
        }
        hit.push(dd);
      }
      return hit;
    })()`);
  } catch (_) { hits = []; }
  if (Array.isArray(hits) && hits.length) return { ok: true, hits, via: 'cell' };
  let sel = await helpers.selectDays(page, dates, month, { requireText: '잔여|판매|마감' });
  let via = sel.via;
  if (!sel.ok) {
    sel = await helpers.selectDays(page, dates, month);
    via = sel.ok ? `${sel.via}-loose` : 'none';
  }
  return { ok: sel.ok, hits: sel.hits, via, reason: sel.ok ? null : '판매캘린더에서 날짜 칸을 찾지 못했습니다(화면 개편 의심).' };
}

// 숙박/대실 탭 고르기 — '숙박 마감' 같은 버튼 글자에 속지 않도록 정확히 같은 글자만 누른다.
// 화면에 따라 탭이 버튼이 아니라 글자·라디오일 수 있어 글자 토글도 한 번 더 시도한다.
async function chooseTab(page, label) {
  const r = await helpers.clickByText(page, [label], { exact: true });
  if (r && r.clicked) {
    try { await page.waitFor('true', { timeoutMs: 1200 }); } catch (_) { /* 무시 */ }
    return true;
  }
  const t = await helpers.chooseToggle(page, [label], { scope: null });
  if (t && t.chosen) {
    try { await page.waitFor('true', { timeoutMs: 1200 }); } catch (_) { /* 무시 */ }
    return true;
  }
  return false;
}

// 객실 수·금액 입력 창(구조 미확정, beta) — 찾으면 채우고, 못 찾으면 needs_check.
// 2026-12-12: 날짜 칸 안의 [변경] 버튼으로 그 날짜의 설정 창이 열리는 화면이 확인되어,
//   먼저 고른 칸 안의 [변경]을 누르고 창을 찾는다(페이지 전체의 첫 '변경'을 누르면 다른 날짜를 고친다).
async function applyNumbers(page, { rules, types, dates, month, tab = 'stay' }) {
  let via = null;
  // 바꿀 타입의 탭으로 먼저 옮긴다(탭을 바꾸면 달력이 다시 그려져 선택도 다시 한다).
  //  대실 수량은 **대실 탭 안에서만** 바뀐다 — 숙박 탭에서 대실 줄을 찾으면 못 찾고 멈춘다.
  if (tab === 'dayuse') {
    await chooseTab(page, '대실');
    if (Array.isArray(dates) && dates.length) {
      try { await helpers.selectDays(page, dates, month, { requireText: '잔여|판매|마감' }); } catch (_) { /* 아래에서 다시 고른다 */ }
    }
  } else if (tab === 'stay') {
    await chooseTab(page, '숙박');
    if (Array.isArray(dates) && dates.length) {
      try { await helpers.selectDays(page, dates, month, { requireText: '잔여|판매|마감' }); } catch (_) { /* 아래에서 다시 고른다 */ }
    }
  }
  if (Array.isArray(dates) && dates.length) {
    const inCell = await helpers.clickInDay(page, { dates, month, labels: ['변경'] });
    if (inCell && inCell.clicked) {
      via = `셀 안 [변경] (${inCell.day}일)`;
      try { await page.waitFor('!!__s.dialog()', { timeoutMs: 5000 }); } catch (_) { /* 아래에서 다시 찾는다 */ }
    } else {
      return {
        ok: false, code: 'needs_check',
        error: `꿀스테이 달력 칸에서 [변경] 버튼을 찾지 못했습니다(고른 날짜: ${dates.join(', ')}).`,
        hint: '달력 칸을 누른 뒤 화면 아래에 나타나는 버튼 이름을 알려 주시면 셀렉터를 맞추겠습니다.',
      };
    }
  }
  // 셀 안 [변경]으로 창이 열렸으면 다른 버튼을 더 누르지 않는다(창 안의 '수정' 오클릭 방지).
  let opened = null;
  if (via == null) {
    opened = await helpers.clickByText(page, ['객실 설정', '객실설정', '판매 설정', '판매설정', '수량 설정', '객실 수 설정', '수정'], { exact: false });
    if (!opened || !opened.clicked) {
      return {
        ok: false, code: 'needs_check',
        error: `꿀스테이에서 객실 수·금액을 넣는 창을 찾지 못했습니다(${helpers.evidenceLine(await helpers.evidence(page))}).`,
        hint: '달력에서 날짜를 고른 뒤 열리는 설정 창 이름을 알려 주시면 셀렉터를 맞춰 바로 켜겠습니다.',
      };
    }
  }
  try { await page.waitFor('!!__s.dialog()', { timeoutMs: 6000 }); } catch (_) { /* 창이 없을 수도 */ }
  const changes = [];
  for (const type of types) {
    const rule = rules[type] || {};
    const aliases = TYPE_ALIASES[type] || [TYPE_LABEL[type]];
    if (rule.allotment != null) {
      const filled = await helpers.fillRow(page, { rowLabels: aliases, inputLabels: ['객실 수', '수량', '잔여', '재고'], value: rule.allotment, index: 0 });
      if (filled.filled) changes.push(`${type}:allotment=${rule.allotment}(${filled.row})`);
    }
    if (rule.price != null) {
      const filled = await helpers.fillRow(page, { rowLabels: aliases, inputLabels: ['금액', '요금', '판매가', '원'], value: rule.price, index: 1 });
      if (filled.filled) changes.push(`${type}:price=${rule.price}(${filled.row})`);
    }
  }
  if (!changes.length) {
    return {
      ok: false, code: 'needs_check',
      error: `꿀스테이 설정 창에서 객실별 입력칸을 찾지 못했습니다(${helpers.evidenceLine(await helpers.evidence(page))}).`,
    };
  }
  const saved = await helpers.clickByText(page, ['적용', '저장', '확인'], { scope: helpers.PANEL_SCOPE, exact: false });
  if (!saved || !saved.clicked) {
    return { ok: false, code: 'ui_changed', error: `꿀스테이 설정 저장 버튼을 찾지 못했습니다(${helpers.evidenceLine(await helpers.evidence(page))}).` };
  }
  await helpers.confirmDialog(page);
  return { ok: true, changes, used: via || (opened && opened.label) || null };
}

// 열기/닫기 — 탭(숙박/대실)을 고르고 그 탭의 날짜를 고른 뒤 [숙박 마감]/[숙박 판매] 버튼.
// 탭을 바꾸면 달력이 다시 그려지므로, 날짜 선택은 탭마다 새로 한다.
// 버튼 글자는 **정확히 같은 글자**만 누른다: '숙박 판매'로 찾을 때 '숙박 판매설정'을 누르면
//   설정 창이 열려 개폐가 되지 않는다(avoid: '설정').
async function applyOpenClose(page, { tabs, open, dates, month }) {
  const suffix = open ? '판매' : '마감';
  const used = [];
  const selected = {};
  for (const tab of tabs) {
    if (tab === 'dayuse') await chooseTab(page, '대실');
    else await chooseTab(page, '숙박');
    const sel = await selectDates(page, dates, month);
    if (!sel.ok) {
      return { ok: false, code: 'select_failed', error: `${tab === 'dayuse' ? '대실' : '숙박'} 탭에서 ${sel.reason || '날짜를 선택하지 못했습니다.'}`, partial: { used, selected } };
    }
    selected[tab] = { hits: sel.hits, via: sel.via };
    const labels = tab === 'dayuse'
      ? [`대실 ${suffix}`, `대실${suffix}`, suffix]
      : [`숙박 ${suffix}`, `숙박${suffix}`, suffix];
    let clicked = await helpers.clickByText(page, labels, { exact: true });
    if (!clicked || !clicked.clicked) clicked = await helpers.clickByText(page, labels, { exact: false, avoid: ['설정', '변경'] });
    if (!clicked || !clicked.clicked) {
      return {
        ok: false, code: 'ui_changed',
        error: `꿀스테이 [${labels[0]}] 버튼을 찾지 못했습니다(${helpers.evidenceLine(await helpers.evidence(page))}).`,
        partial: { used, selected },
      };
    }
    used.push(clicked.label || labels[0]);
    try { await page.waitFor('true', { timeoutMs: 1200 }); } catch (_) { /* 무시 */ }
    await helpers.confirmDialog(page);
    try { await page.waitFor('true', { timeoutMs: 2200 }); } catch (_) { /* 무시 */ }
  }
  return { ok: true, used, selected };
}

async function verify(page, { dates, rules, month }) {
  const after = await readMonth(page, { month });
  if (!after.ok) return { after, verify: [], unknown: true, why: after.error };
  const verify = [];
  for (const date of dates) {
    const day = after.days[date];
    if (!day) { verify.push({ date, ok: false, reason: '다시 읽은 값에 날짜가 없음' }); continue; }
    for (const [type, rule] of Object.entries(rules || {})) {
      const prods = (day.products || []).filter((p) => p.type === type);
      if (!prods.length) {
        // 상품이 없다고 바로 '대상 아님'으로 넘기지 않는다 — 그 탭을 다시 읽었는지 먼저 본다.
        // (대실 탭을 못 열었는데 '적용됨'으로 꾸미면 사장님은 안 바뀐 걸 모른다)
        const tabKey = type === 'dayuse' ? 'dayuse' : 'stay';
        const tabState = after.tabs ? after.tabs[tabKey] : null;
        if (tabState && tabState !== 'ok') verify.push({ date, type, ok: false, reason: '해당 탭을 다시 읽지 못함' });
        else verify.push({ date, type, ok: true, reason: '이 채널에 없는 상품(적용 대상 아님)' });
        continue;
      }
      if (rule.open === false && !prods.every((p) => p.open === false)) verify.push({ date, type, ok: false, reason: '아직 닫히지 않음' });
      else if (rule.open === true && !prods.some((p) => p.open === true)) verify.push({ date, type, ok: false, reason: '아직 열리지 않음' });
      else if (rule.price != null && !prods.some((p) => p.price === rule.price)) verify.push({ date, type, ok: false, reason: '금액 미반영' });
      else if (rule.allotment != null && !prods.some((p) => p.remaining === rule.allotment)) verify.push({ date, type, ok: false, reason: '객실 수 미반영' });
      else verify.push({ date, type, ok: true });
    }
  }
  return { after, verify, unknown: false };
}

async function apply(page, { dates, rules, allowWrite, month } = {}) {
  if (!allowWrite) return { ok: false, code: 'not_allowed', error: '쓰기 허용(--allow-live)이 없어 실행하지 않았습니다.' };
  // 화면 [-] 를 0실까지 내리면 `{open:false, allotment:0}` 이 온다 — 0실 저장은 마감이 아니라서
  //  그때는 마감 버튼([숙박 마감]/[대실 마감])으로 닫는다.
  const wanted = {};
  for (const [type, rule] of Object.entries(rules || {})) {
    const r = { ...rule };
    if (r.open === false && r.allotment === 0 && r.price == null) delete r.allotment;
    wanted[type] = r;
  }
  rules = wanted;
  const types = Object.keys(rules);
  if (types.length === 0) return { ok: false, code: 'no_rules', error: '바꿀 항목이 없습니다.' };
  const opens = types.filter((t) => rules[t].open === true).length;
  const closes = types.filter((t) => rules[t].open === false).length;
  if (opens > 0 && closes > 0) {
    return { ok: false, code: 'unsupported_mix', error: '꿀스테이는 한 번에 열기와 닫기를 섞어 적용할 수 없습니다(타입별로 나눠 실행).' };
  }
  const monthOf = month || String(dates[0]).slice(0, 7);
  const opened = await openCalendar(page, monthOf);
  if (!opened.ok) return { ok: false, code: opened.code, error: opened.error };
  const sel = await selectDates(page, dates, monthOf);
  if (!sel.ok) {
    return { ok: false, code: 'select_failed', error: sel.reason || '판매캘린더에서 날짜를 선택하지 못했습니다.', evidence: await helpers.evidence(page) };
  }
  // 숙박·대실은 탭이 달라서 **탭별로 나눠** 실행한다(대실은 대실 탭에서만 바뀐다).
  const groups = { stay: {}, dayuse: {} };
  for (const type of types) groups[type === 'dayuse' ? 'dayuse' : 'stay'][type] = rules[type];
  const tabList = ['stay', 'dayuse'].filter((t) => Object.keys(groups[t]).length > 0);
  const steps = [];
  for (const tab of tabList) {
    const sub = groups[tab];
    const subTypes = Object.keys(sub);
    const needsNumbers = subTypes.some((t) => sub[t].allotment != null || sub[t].price != null);
    const done = needsNumbers
      ? await applyNumbers(page, { rules: sub, types: subTypes, dates, month: monthOf, tab })
      : await applyOpenClose(page, { tabs: [tab], open: closes === 0, dates, month: monthOf });
    if (!done.ok) return { ...done, partial: { selected: sel.hits, selectedVia: sel.via, steps } };
    steps.push({ tab, ...done });
  }
  const v = await verify(page, { dates, rules, month: monthOf });
  const allOk = v.verify.length > 0 && v.verify.every((x) => x.ok);
  return {
    ok: true,
    applied: allOk,
    evidence: {
      live: v.after && v.after.ok ? { month: monthOf, days: v.after.days, url: v.after.url, source: 'executor' } : null,
      verification: v.verify,
      steps: { selected: sel.hits, selectedVia: sel.via, tabs: tabList, steps },
      note: allOk
        ? '실행 후 재조회에서 변경이 확인되었습니다.'
        : (v.unknown
          ? `실행(저장)은 했지만 꿀스테이 달력을 다시 읽지 못해 확인하지 못했습니다 — ${v.why || ''} 파트너센터에서 눈으로 확인해 주세요.`
          : '실행했지만 재조회에서 확인되지 않았습니다 — 파트너센터에서 눈으로 확인해 주세요.'),
    },
  };
}

module.exports = {
  id: 'kkulstay', name: '꿀스테이', kind: 'pms',
  partnerUrl: URL_CALENDAR,
  dashboardUrl: URL_DASHBOARD,
  loginUrl: `${BASE}/motel-biz-pc/login`,
  capabilities: CAPABILITIES,
  isLoggedIn, login, readMonth, apply, selectDates,
  // 내부 API(참고) — 구조 확인·단위 테스트용
  MOTEL_KEY, API_SALES, ITEM_TYPE, parseKkulstaySalesApi,
};
