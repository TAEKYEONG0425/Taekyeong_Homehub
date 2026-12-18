// StayOps — 여기어때(ad.goodchoice.kr) 실제 실행 어댑터.
//
// 2026-12-18 실서버 개편 확인(자체 CMS 수준 안정화) — 화면이 React(v2) 로 새로 만들어졌다:
//   · 예약캘린더 주소가 **경로형 → 쿼리형** 으로 바뀌었다.
//       새 주소  https://ad.goodchoice.kr/reservation/calendar?type=stay&month=2026-12   (대실은 type=hire)
//       옛 주소  /reservation/calendar/stay/2026-12  → 에러_404 (이 때문에 어댑터가 로그인 실패로 오판했다)
//     (앱 라우트 코드 routes-*.js: mn() 이 URLSearchParams({type, month}) 를 읽고 X() 로 같은 쿼리를 만든다)
//   · 달력 칸 DOM
//       div[data-ui="calendar-day"]  → .day-num > .day-date(날짜 숫자), label.day-hit > input[type=checkbox]
//       div[data-ui="calendar-room"][data-status="sale|red|gray"] →
//         .room-name · .room-time · .room-stock(dt/dd: 판매 N·잔여 M) · .room-badges li(상태 배지: 판매/마감/매진/준비중) · .room-price
//   · 탭은 button.pds-switch-tab__trigger(「숙박」·「대실」), 아래 상태 버튼은 button.status-button(「판매」·「준비중」·「마감」)
//     과 「판매 설정」 버튼. 예전 div.calendar-item-wrapper·.segmented__item 도 fallback 으로 남겨 둔다.
//   · 읽기용 내부 JSON API(참고 — 앱이 부르는 주소):
//       GET https://partner.goodchoice.kr/api/giant-product-api/marketing-center/goods/{propertyNo}/{YYYYMM}
//           (숙박 propertyNo=2 · 대실 propertyNo=1 — 2026-12-18 화면에서 확인. 응답: result.rooms[] · goods[].rooms[]
//            {date, price, total_stock, sales_volume, status}).
//       앱 요청은 authorization(JWT)·x-partner-affiliate-id·x-service-type 헤더가 필요해
//       (헤더 없이 부르면 AUT017-400) 토큰을 꺼내 쓰지 않고, **구조화된 새 달력 DOM** 을 읽는다.
//
// 확인한 화면(2026-12-12~13, 대구 동성로 해밀스테이) — 예전 구조 기록:
//   달력 한 칸에 객실(미니룸·디럭스·디럭스(도보전용))별로 상태·판매 수·잔여·금액이 적혀 있다.
//   아래쪽 [판매] [준비중] [마감] [전체선택/해제] [판매설정] 버튼, 날짜를 골라 누르면 적용.
'use strict';
const parsers = require('../parsers');
const helpers = require('./helpers');

const BASE = 'https://ad.goodchoice.kr';
// 대실 탭까지 실제로 읽고 열고 닫는다(2026-12-13). 금액·객실 수 입력은 beta — 못 찾으면 needs_check 로 멈춘다.
const CAPABILITIES = { read: true, open: true, close: true, price: 'beta', allotment: 'beta', dayuse: true, multiDate: true };

// 탭 → 주소의 type 자리 · 화면 탭 글자. ('hire' 는 대실 — 2026-12-18 새 주소에서도 그대로, 화면 제목 예약캘린더_대실)
const TAB_PATH = { stay: 'stay', dayuse: 'hire' };
const TAB_LABEL = { stay: '숙박', dayuse: '대실' };
const TABS = ['stay', 'dayuse'];
// 내부 API propertyNo(참고용 — 테스트/디버그가 본다).
const PROPERTY_NO = { stay: 2, dayuse: 1 };
const API_GOODS = (type, month) => `https://partner.goodchoice.kr/api/giant-product-api/marketing-center/goods/${PROPERTY_NO[type] || 2}/${String(month).replace('-', '')}`;

// 2026-12-18 새 달력 긁기 — data-ui 속성으로 날짜 칸·객실 블록을 정확히 읽는다.
//  칸마다 day, rooms[{status, lines}] 를 돌려주고 파싱은 Node 쪽 parsers.parseYeogiCell 이 한다.
//  (lines 순서: 객실명 → 시간 → 상태배지 → 「판매 N」 → 「잔여 M」 → 금액)
const SCRAPE = `(() => {
  const norm = (s) => String(s == null ? '' : s).replace(/[ \\t\\n\\u00a0]+/g, ' ').trim();
  const dayEls = [...document.querySelectorAll('[data-ui="calendar-day"]')].filter((el) => __s.isVisible(el));
  if (dayEls.length) {
    const days = [];
    for (const dayEl of dayEls) {
      const numEl = dayEl.querySelector('.day-num .day-date') || dayEl.querySelector('.day-num');
      const numText = norm(numEl ? numEl.innerText : '');
      const m = /(\\d{1,2})/.exec(numText);
      const day = m ? Number(m[1]) : null;
      const input = dayEl.querySelector('input[type="checkbox"]');
      const rooms = [...dayEl.querySelectorAll('[data-ui="calendar-room"]')].map((room) => {
        const name = norm((room.querySelector('.room-name') || {}).innerText || '');
        const time = norm((room.querySelector('.room-time') || {}).innerText || '');
        const badges = [...room.querySelectorAll('.room-badges li')].map((li) => norm(li.innerText)).filter(Boolean);
        const stateBadge = badges.find((b) => /^(판매|마감|매진|준비중|준비|종료|미설정)$/.test(b)) || '';
        const stock = [...room.querySelectorAll('.room-stock > div, .room-stock div[class]')].map((d) => {
          const dt = norm((d.querySelector('dt') || {}).innerText || '');
          const dd = norm((d.querySelector('dd') || {}).innerText || '');
          return dt && dd ? dt + ' ' + dd : norm(d.innerText);
        }).filter((x) => /^(판매|잔여)/.test(x));
        const price = norm((room.querySelector('.room-price') || {}).innerText || '');
        const lines = [name, time, stateBadge, ...stock, price].filter(Boolean);
        return { status: room.getAttribute('data-status') || null, lines };
      }).filter((r) => r.lines.length > 0);
      if (day && rooms.length) days.push({ day, disabled: Boolean(input && input.disabled), rooms });
    }
    const active = document.querySelector('.pds-switch-tab__trigger[aria-selected="true"], .pds-switch-tab__trigger.is-active, .segmented__item.is-active');
    const menu = [...document.querySelectorAll('.pds-switch-tab__trigger, .segmented__item')].map((b) => norm(b.innerText)).filter(Boolean);
    return { url: location.href, title: document.title, via: 'day', tab: active ? norm(active.innerText) : null, tabs: menu, days, cells: [] };
  }
  // 예전 구조(fallback 1) — div.calendar-item-wrapper
  const cells = [];
  document.querySelectorAll('div.calendar-item-wrapper').forEach((cell) => {
    if (!__s.isVisible(cell)) return;
    const input = cell.querySelector('input[id^="day"]');
    const m = input && /day(\\d{1,2})$/.exec(input.id || '');
    const lines = [];
    if (m) lines.push(String(Number(m[1])));
    cell.querySelectorAll('div.calendar-item-wrapper__information-contents').forEach((item) => {
      const name = item.querySelector('.calendar-item-wrapper__information-contents--room-type');
      if (name) lines.push(norm(name.innerText));
      const time = item.querySelector('.calendar-item-wrapper__information-contents--time');
      if (time) lines.push(norm(time.innerText));
      item.querySelectorAll('.calendar-item-wrapper__information-contents--badge-list em').forEach((b) => {
        const t = norm(b.innerText);
        if (t) lines.push(t);
      });
      item.querySelectorAll('.calendar-item-wrapper__information-contents--room-list li').forEach((li) => {
        const t = norm(li.innerText);
        if (t) lines.push(t);
      });
      const price = item.querySelector('.calendar-item-wrapper__information-contents--price');
      if (price) {
        const p = norm(price.innerText);
        if (p) lines.push(p);
      }
    });
    if (lines.length > 1) cells.push({ day: m ? Number(m[1]) : null, lines });
  });
  const active = document.querySelector('.segmented__item.is-active');
  const menu = [...document.querySelectorAll('.segmented__item')].map((b) => norm(b.innerText)).filter(Boolean);
  if (cells.length) return { url: location.href, title: document.title, via: 'cell', tab: active ? norm(active.innerText) : null, tabs: menu, days: [], cells };
  // 예전 구조(fallback 2) — 표 칸
  const legacy = [];
  document.querySelectorAll('table td').forEach((td) => {
    const t = td.innerText || '';
    if (!/잔여|판매|마감|매진|준비중/.test(t)) return;
    legacy.push(window.__s.leafLines(td));
  });
  return { url: location.href, title: document.title, via: legacy.length ? 'table' : 'none', tab: active ? norm(active.innerText) : null, tabs: menu, days: [], cells: legacy.map((lines) => ({ day: null, lines })) };
})()`;

// 지금 열려 있는 탭(숙박/대실)을 읽는다 — 새 화면은 제목(예약캘린더_대실)으로도 알 수 있다.
const TAB_CHECK = `(() => {
  const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  const active = document.querySelector('.pds-switch-tab__trigger[aria-selected="true"], .pds-switch-tab__trigger.is-active, .segmented__item.is-active');
  const title = document.title || '';
  const fromTitle = /대실/.test(title) ? '대실' : (/숙박/.test(title) ? '숙박' : null);
  const tabs = [...document.querySelectorAll('.pds-switch-tab__trigger, .segmented__item')].map((b) => norm(b.innerText)).filter(Boolean);
  return {
    url: location.href,
    tab: active ? norm(active.innerText) : fromTitle,
    tabs,
    path: location.pathname,
    title,
  };
})()`;

const LOGIN_CHECK = `(() => {
  const t = (document.body ? document.body.innerText : '') || '';
  const hasPw = !!document.querySelector('input[type="password"]');
  const onLogin = /^\\/login/.test(location.pathname);
  const title = document.title || '';
  const err404 = /에러_404|찾을 수 없는 페이지/.test(title + ' ' + t);
  const venue = t.includes('동성로 해밀스테이') || t.includes('예약캘린더') || /예약캘린더/.test(title);
  return { url: location.href, title, hasPw, onLogin, venue, err404 };
})()`;

// 2026-12-18 새 주소: /reservation/calendar?type=stay|hire&month=YYYY-MM
function calendarUrl(month, tab = 'stay') {
  const type = TAB_PATH[tab] || TAB_PATH.stay;
  return `${BASE}/reservation/calendar?type=${type}&month=${month}`;
}

async function isLoggedIn(page) {
  const r = await page.eval(LOGIN_CHECK);
  if (!r) return { ok: false, reason: '페이지를 읽지 못했습니다.' };
  if (r.onLogin) return { ok: false, reason: '여기어때 로그인 화면입니다.' };
  if (r.err404) return { ok: false, reason: '여기어때 예약캘린더 주소를 찾지 못했습니다(404 — 주소 형식 변경 의심).' };
  if (r.hasPw && !r.venue) return { ok: false, reason: '여기어때 로그인 화면입니다.' };
  if (!r.venue) return { ok: false, reason: '업체 화면(동성로 해밀스테이)이 확인되지 않습니다.' };
  return { ok: true, url: r.url };
}

async function login(page, { loginId, password } = {}) {
  if (!loginId || !password) return { ok: false, reason: '아이디/비밀번호가 없습니다.' };
  await page.goto(`${BASE}/login`, { settleMs: 2000 });
  // 2026-12-18 실서버: 이미 로그인된 브라우저에서 /login 으로 가면 대시보드(오늘 객실 현황)로 넘어간다.
  //   → 그 화면에는 비밀번호 칸이 없어 예전 코드가 '입력칸 못 찾음(ui_changed)'으로 실패했다.
  //   먼저 로그인 상태인지 본다 — 로그인돼 있으면 그대로 성공으로 돌려준다.
  const already = await isLoggedIn(page);
  if (already.ok) return { ok: true, already: true, url: already.url };
  // 2026-12-12 실서버 버그: 이 화면에는 숨은 '휴대폰 인증' 폼(input#phone_number)이 먼저 있어,
  // 공통 도우미가 보이는 칸만 고른다. 실제 아이디 칸은 <input name="uid">.
  const filled = await helpers.fillLogin(page, { loginId, password });
  if (!filled.ok) {
    // 입력칸이 없는데 로그인 화면도 아니면 한 번 더 로그인 상태를 확인한다(리다이렉트가 늦게 끝난 경우).
    try { await page.waitFor('true', { timeoutMs: 800 }); } catch (_) { /* 무시 */ }
    const late = await isLoggedIn(page).catch(() => ({ ok: false }));
    if (late.ok) return { ok: true, already: true, url: late.url };
    return { ok: false, code: filled.code, reason: filled.reason, detail: filled.inputs || null };
  }
  await page.eval(`__s.click('button', '로그인', { exact:false }) || __s.click('button[type="submit"]')`);
  try {
    await page.waitFor('!/^\\/login/.test(location.pathname)', { timeoutMs: 20000, label: '여기어때 로그인 완료' });
  } catch (_) {
    const why = await helpers.loginErrorText(page);
    return {
      ok: false, code: 'login_failed',
      reason: `여기어때 로그인 실패: ${why || '로그인 화면에 그대로 있습니다.'}`,
      hint: '아이디/비밀번호가 맞는지, 업체 계정인지 확인해 주세요.',
      detail: { idField: filled.idName || filled.idPlaceholder || null },
    };
  }
  const done = await isLoggedIn(page);
  if (!done.ok) return { ok: false, code: 'login_failed', reason: done.reason };
  return { ...done, idField: filled.idName || filled.idPlaceholder || null };
}

// 탭 고르기 — 화면의 탭 버튼(숙박/대실) 중 정확히 같은 글자를 누른다.
//  이미 그 탭이면 누르지 않는다(다시 누르면 달력이 다시 그려져 고른 날짜가 풀린다).
async function chooseTab(page, tab) {
  const label = TAB_LABEL[tab];
  const now = await page.eval(TAB_CHECK).catch(() => null);
  if (now && now.tab === label) return { ok: true, already: true, tab: label };
  let clicked = await page.eval(`(() => {
    const label = ${JSON.stringify(label)};
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const btn = [...document.querySelectorAll('.pds-switch-tab__trigger, .segmented__item, button, [role="tab"]')]
      .filter(__s.isVisible).find((b) => norm(b.innerText) === label);
    return btn ? __s.clickEl(btn) : false;
  })()`).catch(() => false);
  if (!clicked) {
    const r = await helpers.clickByText(page, [label], { exact: true }).catch(() => null);
    clicked = Boolean(r && r.clicked);
  }
  try { await page.waitFor('true', { timeoutMs: 1500 }); } catch (_) { /* 무시 */ }
  // 화면이 다시 그려질 시간을 잠깐 준다(새 탭은 제목·본문 제목이 바뀐다).
  try { await page.waitFor(`(() => { const t = document.title || ''; const b = document.body ? document.body.innerText : ''; return ${JSON.stringify(label)} === '대실' ? /대실/.test(t) || /예약캘린더_대실/.test(b) : /숙박/.test(t); })()`, { timeoutMs: 4000 }); } catch (_) { /* 아래에서 확인 */ }
  const after = await page.eval(TAB_CHECK).catch(() => null);
  return { ok: Boolean(after && after.tab === label), clicked: Boolean(clicked), tab: after ? after.tab : null, tabs: (after && after.tabs) || [] };
}

// 상태 속성(data-status) → {state, open}. 새 화면의 색 점이 상태 배지보다 정확하다.
function statusInfo(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'sale') return { state: '판매', open: true };
  if (s === 'red') return { state: '마감', open: false };
  if (s === 'gray') return { state: '매진', open: true };
  return null;
}

function productsFromRoom(room, tab) {
  // 2026-12-18 대실 탭 객실 이름은 '긴~대실(5시간)' 이다 — parsers.parseYeogiCell 의 방 이름 규칙(긴대실|대실)에
  //  걸리도록 앞 토큰만 '긴대실' 로 바꿔 넘기고 이름은 원래 글자로 되돌린다.
  let lines = room.lines.slice();
  let origName = null;
  if (tab === 'dayuse' && lines[0] && /대실/.test(lines[0]) && !/^긴대실|^대실/.test(lines[0])) {
    origName = lines[0];
    lines[0] = '긴대실';
  }
  const ps = parsers.parseYeogiCell(lines, { tab });
  const info = statusInfo(room.status);
  return ps.map((p) => {
    const named = origName ? { ...p, name: origName } : p;
    if (!info) return named;
    // '준비중' 처럼 배지가 상태를 더 구체적으로 말하면 그대로 둔다(색 점은 주황 등 미지정).
    if (named.state && /준비|종료/.test(named.state)) return named;
    return { ...named, state: info.state, open: info.open };
  });
}

// 한 탭(숙박/대실)을 열고 그 달의 칸을 읽는다.
//  대실 탭은 주소(?type=hire)로 바로 열고, 그래도 활성 탭이 '숙박'이면 탭을 한 번 눌러 본다.
//  끝까지 '대실'이 확인되지 않으면 **숙박 값을 대실로 둔갑시키지 않고** dayuse_unavailable 로 멈춘다.
async function readTab(page, { month, tab = 'stay' }) {
  const url = calendarUrl(month, tab);
  await page.goto(url, { settleMs: 2500 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: login.reason && /주소를 찾지 못/.test(login.reason) ? 'ui_changed' : 'session_expired', error: login.reason, url };
  if (tab === 'dayuse') {
    const state = await page.eval(TAB_CHECK).catch(() => null);
    if (!state || state.tab !== TAB_LABEL.dayuse) {
      const chosen = await chooseTab(page, 'dayuse');
      if (!chosen.ok) {
        return {
          ok: false, code: 'dayuse_unavailable',
          error: `여기어때 대실 탭을 열지 못했습니다(화면 탭: ${((state && state.tabs) || chosen.tabs || []).join(' / ') || '없음'}).`,
          url: (state && state.url) || url,
          detail: { tab: (state && state.tab) || null },
        };
      }
    }
  }
  const raw = await page.eval(SCRAPE);
  const days = {};
  let parsedCells = 0;
  // 1) 새 data-ui 달력
  for (const dayEntry of (raw && raw.days) || []) {
    const day = dayEntry && dayEntry.day;
    if (!day) continue;
    const date = `${month}-${String(day).padStart(2, '0')}`;
    for (const room of dayEntry.rooms || []) {
      const products = productsFromRoom(room, tab);
      if (!products.length) continue;
      parsedCells += 1;
      if (!days[date]) days[date] = { products: [] };
      for (const p of products) {
        const key = JSON.stringify(p);
        if (days[date].products.some((x) => JSON.stringify(x) === key)) continue;
        days[date].products.push(p);
      }
    }
  }
  // 2) 예전 구조 fallback
  if (parsedCells === 0) {
    for (const cell of (raw && raw.cells) || []) {
      const day = cell.day || parsers.dayOf(cell.lines, { month });
      if (!day) continue;
      const date = `${month}-${String(day).padStart(2, '0')}`;
      const products = parsers.parseYeogiCell(cell.lines, { tab });
      if (products.length === 0) continue;
      parsedCells += 1;
      if (!days[date]) days[date] = { products: [] };
      for (const p of products) {
        const key = JSON.stringify(p);
        if (days[date].products.some((x) => JSON.stringify(x) === key)) continue;
        days[date].products.push(p);
      }
    }
  }
  if (parsedCells === 0) {
    return {
      ok: false, code: 'ui_changed',
      error: '달력에서 객실 판매 상태를 읽지 못했습니다(화면 구조 변경 의심).',
      detail: String((raw && raw.title) || '') + ' / cells=' + (((raw && raw.cells) || []).length) + ' / days=' + (((raw && raw.days) || []).length) + ' / via=' + ((raw && raw.via) || '?'),
      url: (raw && raw.url) || url,
    };
  }
  return { ok: true, month, days, url: (raw && raw.url) || url, source: 'executor', tab: TAB_LABEL[tab], via: (raw && raw.via) || null };
}

// 한 달치 현황 읽기 — 숙박 탭 먼저, 이어 대실 탭. 대실 탭이 안 열리면 숙박 값만 돌려주고 이유를 남긴다.
async function readMonth(page, { month } = {}) {
  const stay = await readTab(page, { month, tab: 'stay' });
  if (!stay.ok) return stay;
  const out = {
    ok: true, month, days: stay.days, url: stay.url, source: 'executor',
    tabs: { stay: 'ok', dayuse: null }, warnings: [],
  };
  let dayuse = null;
  try {
    dayuse = await readTab(page, { month, tab: 'dayuse' });
  } catch (err) {
    dayuse = { ok: false, code: 'executor_error', error: String((err && err.message) || err) };
  }
  if (dayuse.ok) {
    out.tabs.dayuse = 'ok';
    for (const [date, day] of Object.entries(dayuse.days || {})) {
      if (!out.days[date]) out.days[date] = { products: [] };
      for (const p of day.products || []) {
        const key = JSON.stringify(p);
        if (out.days[date].products.some((x) => JSON.stringify(x) === key)) continue;
        out.days[date].products.push(p);
      }
    }
  } else {
    out.tabs.dayuse = dayuse.code || 'failed';
    out.warnings.push(`대실 탭을 읽지 못했습니다 — ${dayuse.error || dayuse.code || '알 수 없는 이유'}`);
  }
  return out;
}

// 날짜 칸 고르기.
//  ① 2026-12-18 새 달력: div[data-ui="calendar-day"] 의 .day-num 숫자로 찾아 label.day-hit 을 누른다.
//     지난 날짜는 input 이 disabled 라 고르지 않는다.
//  ② 예전 달력: label[for="day12"] → data-date → 표/그리드 순으로 물러난다.
async function selectDates(page, dates, month) {
  for (const d of dates) {
    if (!String(d).startsWith(month)) return { ok: false, hits: [], via: 'none', reason: `${d}는 ${month} 달력이 아닙니다(한 달 단위로만 선택).` };
  }
  const numbers = dates.map((d) => Number(String(d).slice(8, 10)));
  let hits = [];
  try {
    hits = await page.eval(`(() => {
      const days = ${JSON.stringify(numbers)};
      const norm = (s) => String(s == null ? '' : s).replace(/[ \\t\\n\\u00a0]+/g, ' ').trim();
      const hit = [];
      const cells = [...document.querySelectorAll('[data-ui="calendar-day"]')].filter(__s.isVisible);
      for (const dd of days) {
        const cell = cells.find((c) => {
          const num = norm(((c.querySelector('.day-num .day-date') || c.querySelector('.day-num')) || {}).innerText || '');
          return Number((num.match(/\\d{1,2}/) || [])[0]) === dd;
        });
        if (!cell) continue;
        const input = cell.querySelector('input[type="checkbox"]');
        if (input && input.disabled) continue;
        const label = cell.querySelector('label.day-hit') || cell.querySelector('label') || cell;
        __s.clickEl(label);
        hit.push(dd);
      }
      return hit;
    })()`);
  } catch (_) { hits = []; }
  if (Array.isArray(hits) && hits.length) return { ok: true, hits, via: 'day-cell' };
  // 예전 달력 fallback
  try {
    hits = await page.eval(`(() => {
      const days = ${JSON.stringify(numbers)};
      const hit = [];
      for (const dd of days) {
        const id = 'day' + String(dd).padStart(2, '0');
        const el = document.querySelector('label[for="' + id + '"]') || document.getElementById(id);
        if (!el) continue;
        __s.clickEl(el);
        hit.push(dd);
      }
      return hit;
    })()`);
  } catch (_) { hits = []; }
  if (Array.isArray(hits) && hits.length) return { ok: true, hits, via: 'day-label' };
  const sel = await helpers.selectDays(page, dates, month, { requireText: '잔여|판매|마감|매진|준비중' });
  return { ok: sel.ok, hits: sel.hits, via: sel.via, reason: sel.ok ? null : `${month} 달력에서 날짜 칸을 찾지 못했습니다(화면 구조 변경 의심).` };
}

async function confirmDialog(page) {
  const clicked = await page.eval(`(() => {
    const d = __s.dialog();
    const scope = d || document.body;
    const btn = [...scope.querySelectorAll('button')].filter(__s.isVisible)
      .find((b) => /^(확인|적용|저장|예|네)$/.test(__s.textOf(b)));
    return btn ? __s.clickEl(btn) : false;
  })()`);
  return Boolean(clicked);
}

// 열기/닫기 — 그 탭의 달력에서 날짜를 고르고 아래쪽 상태 버튼(새 화면: button.status-button 「판매」/「마감」).
async function applyOpenClose(page, { dates, open, month, tab = 'stay' }) {
  await page.goto(calendarUrl(month, tab), { settleMs: 2500 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason };
  if (tab === 'dayuse') {
    const state = await page.eval(TAB_CHECK).catch(() => null);
    if (!state || state.tab !== TAB_LABEL.dayuse) {
      const chosen = await chooseTab(page, 'dayuse');
      if (!chosen.ok) {
        return {
          ok: false, code: 'dayuse_unavailable',
          error: `여기어때 대실 탭을 열지 못했습니다(화면 탭: ${((state && state.tabs) || []).join(' / ') || '없음'}).`,
        };
      }
    }
  }
  const sel = await selectDates(page, dates, month);
  if (!sel.ok) return { ok: false, code: 'select_failed', error: sel.reason || '달력에서 날짜를 선택하지 못했습니다.' };
  const label = open ? '판매' : '마감';
  // 새 화면: 아래 상태 버튼(button.status-button)을 정확히 같은 글자로 누른다.
  //  ('판매'로 찾다가 [판매 설정]을 누르면 설정 화면으로 넘어가므로 정확히 같은 글자만.)
  let clicked = { clicked: false, label: null };
  try {
    const statusRes = await page.eval(`(() => {
      const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
      const btn = [...document.querySelectorAll('button.status-button')].filter(__s.isVisible).find((b) => norm(b.innerText) === ${JSON.stringify(label)});
      return btn ? (__s.clickEl(btn), { clicked: true, label: norm(btn.innerText) }) : { clicked: false };
    })()`);
    if (statusRes && typeof statusRes === 'object') clicked = statusRes;
  } catch (_) { clicked = { clicked: false }; }
  if (!clicked.clicked) clicked = await helpers.clickByText(page, [label], { exact: true });
  if (!clicked.clicked) clicked = await helpers.clickByText(page, [label], { avoid: ['설정', '준비'] });
  if (!clicked.clicked) {
    return { ok: false, code: 'ui_changed', error: `달력 아래 '${label}' 버튼을 찾지 못했습니다(보이는 버튼: ${(clicked.labels || []).join(' / ').slice(0, 200)}).` };
  }
  await page.waitFor('true', { timeoutMs: 1200 });
  const confirmed = await confirmDialog(page);
  await page.waitFor('true', { timeoutMs: 2500 });
  return { ok: true, usedButton: clicked.label || label, confirmed, selected: sel.hits, selectedVia: sel.via, tab: TAB_LABEL[tab] };
}

// 금액·객실 수 — 날짜 선택 후 [판매 설정] 화면(reservation/calendar/setup)에서 바꾼다(beta).
async function applySettings(page, { dates, rules, month, tab = 'stay' }) {
  await page.goto(calendarUrl(month, tab), { settleMs: 2500 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason };
  if (tab === 'dayuse') {
    const state = await page.eval(TAB_CHECK).catch(() => null);
    if (!state || state.tab !== TAB_LABEL.dayuse) {
      const chosen = await chooseTab(page, 'dayuse');
      if (!chosen.ok) return { ok: false, code: 'dayuse_unavailable', error: `여기어때 대실 탭을 열지 못했습니다(화면 탭: ${((state && state.tabs) || []).join(' / ') || '없음'}).` };
    }
  }
  const sel = await selectDates(page, dates, month);
  if (!sel.ok) return { ok: false, code: 'select_failed', error: sel.reason || '달력에서 날짜를 선택하지 못했습니다.' };
  let opened = await helpers.clickByText(page, ['판매 설정', '판매설정'], { exact: true });
  if (!opened.clicked) opened = await helpers.clickByText(page, ['판매 설정', '판매설정'], { exact: false });
  if (!opened.clicked) {
    return { ok: false, code: 'ui_changed', error: `판매 설정 버튼을 찾지 못했습니다(보이는 버튼: ${(opened.labels || []).join(' / ').slice(0, 200)}).` };
  }
  try {
    await page.waitFor('location.pathname.indexOf("/calendar/setup") > -1 || !!__s.dialog()', { timeoutMs: 10000, label: '판매설정 화면' });
  } catch (_) { /* 아래에서 화면 글자로 다시 판단한다 */ }
  const filled = await page.eval(`(() => {
    const rules = ${JSON.stringify(rules)};
    const names = { deluxe: ['디럭스 (도보전용)', '디럭스(도보전용)', '디럭스'], mini: ['미니룸', '미니'], dayuse: ['긴~대실(5시간)', '긴대실(5시간)', '대실', '객실'] };
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const rows = [...document.querySelectorAll('tr')].filter(__s.isVisible)
      .filter((tr) => tr.querySelector('td.calendar-setup-item__title') && tr.querySelector('input,select'));
    const changes = [];
    for (const [type, rule] of Object.entries(rules)) {
      const aliases = (names[type] || [type]).map((a) => a.replace(/\\s+/g, ' '));
      let row = rows.find((tr) => {
        const title = tr.querySelector('td.calendar-setup-item__title');
        const t = norm(title ? title.innerText : '');
        return aliases.some((a) => t === a) || aliases.some((a) => t.includes(a));
      });
      if (!row && rows.length === 1) row = rows[0];
      if (!row) continue;
      const title = norm((row.querySelector('td.calendar-setup-item__title') || {}).innerText || '') || type;
      if (rule.allotment != null) {
        const cell = row.querySelector('td.calendar-setup-item__room-number');
        const box = cell && cell.querySelector('select');
        let done = false;
        if (box) {
          const want = String(rule.allotment);
          const opt = [...box.options].find((o) => String(o.value) === want
            || String(o.text || '').replace(/[^0-9]/g, '') === want);
          if (opt) {
            box.value = opt.value;
            box.dispatchEvent(new Event('change', { bubbles: true }));
            done = true;
          }
        }
        if (!done && cell) {
          const inp = [...cell.querySelectorAll('input')].filter(__s.isVisible)[0];
          if (inp) { __s.setValue(inp, rule.allotment); done = true; }
        }
        if (done) changes.push(type + ':allotment=' + rule.allotment + '(' + title + ')');
      }
      if (rule.price != null) {
        const cell = row.querySelector('td.calendar-setup-item__price');
        const inp = cell ? [...cell.querySelectorAll('input')].filter(__s.isVisible)[0] : null;
        if (inp) { __s.setValue(inp, rule.price); changes.push(type + ':price=' + rule.price + '(' + title + ')'); }
      }
    }
    return changes;
  })()`);
  if (!Array.isArray(filled) || filled.length === 0) {
    const ev = await helpers.evidence(page).catch(() => null);
    return {
      ok: false, code: 'needs_check',
      error: `여기어때 판매설정 화면에서 객실별 입력칸을 찾지 못했습니다(${helpers.evidenceLine(ev)}).`,
      hint: '판매설정 화면에서 잔여객실수·판매가 칸 이름을 알려 주시면 셀렉터를 맞추겠습니다.',
      partial: { selected: sel.hits, selectedVia: sel.via },
    };
  }
  const saved = await helpers.clickByText(page, ['적용', '저장'], { exact: true });
  if (!saved.clicked) return { ok: false, code: 'ui_changed', error: '판매설정 화면의 [적용] 버튼을 찾지 못했습니다.' };
  await page.waitFor('true', { timeoutMs: 1500 });
  const confirmed = await confirmDialog(page);
  try { await page.waitFor('true', { timeoutMs: 2500 }); } catch (_) { /* 무시 */ }
  return { ok: true, usedSettings: true, changes: filled, confirmed, selected: sel.hits, selectedVia: sel.via, tab: TAB_LABEL[tab] };
}

// 작업 실행 — 반드시 '실행 후 다시 읽어' 확인한다.
//  숙박 타입과 대실 타입은 탭이 달라서 **탭별로 나눠** 실행한다(대실은 대실 탭에서만 바뀐다).
async function apply(page, { dates, rules, allowWrite }) {
  if (!allowWrite) return { ok: false, code: 'not_allowed', error: '쓰기 허용(--allow-live)이 없어 실행하지 않았습니다.' };
  // 화면의 [-] 를 0실까지 내리면 `{open:false, allotment:0}` 이 온다 — 0실 저장은 '마감'이 아니다.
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
    return { ok: false, code: 'unsupported_mix', error: '여기어때는 한 번에 열기와 닫기를 섞어 적용할 수 없습니다(타입별로 나눠 실행).' };
  }
  const month = String(dates[0]).slice(0, 7);
  const groups = { stay: {}, dayuse: {} };
  for (const type of types) groups[type === 'dayuse' ? 'dayuse' : 'stay'][type] = rules[type];
  const steps = [];
  for (const tab of TABS) {
    const sub = groups[tab];
    const subTypes = Object.keys(sub);
    if (subTypes.length === 0) continue;
    const needsSettings = subTypes.some((t) => sub[t].price != null || sub[t].allotment != null);
    const done = needsSettings
      ? await applySettings(page, { dates, rules: sub, month, tab })
      : await applyOpenClose(page, { dates, open: closes === 0, month, tab });
    if (!done.ok) return done;
    steps.push({ tab: TAB_LABEL[tab], ...done });
  }
  // 실행 후 재조회로 확인 — 사이트가 실제로 바뀐 경우에만 applied:true
  const after = await readMonth(page, { month });
  const verify = [];
  if (after.ok) {
    for (const date of dates) {
      const day = after.days[date];
      if (!day) { verify.push({ date, ok: false, reason: '다시 읽은 값에 날짜가 없음' }); continue; }
      for (const type of types) {
        const rule = rules[type];
        const prods = (day.products || []).filter((p) => p.type === type);
        if (!prods.length) {
          verify.push({ date, type, ok: false, reason: (after.tabs && after.tabs[type === 'dayuse' ? 'dayuse' : 'stay'] !== 'ok') ? '해당 탭을 다시 읽지 못함' : '상품 없음' });
          continue;
        }
        if (rule.open === false && !prods.every((p) => p.open === false)) verify.push({ date, type, ok: false, reason: '아직 닫히지 않음' });
        else if (rule.open === true && !prods.some((p) => p.open === true)) verify.push({ date, type, ok: false, reason: '아직 열리지 않음' });
        else if (rule.price != null && !prods.some((p) => p.price === rule.price)) verify.push({ date, type, ok: false, reason: '금액 미반영' });
        else if (rule.allotment != null && !prods.some((p) => p.remaining === rule.allotment)) verify.push({ date, type, ok: false, reason: '객실 수 미반영' });
        else verify.push({ date, type, ok: true });
      }
    }
  }
  const allOk = verify.length > 0 && verify.every((v) => v.ok);
  return {
    ok: true,
    applied: allOk,
    evidence: {
      live: after.ok ? { month, days: after.days, url: after.url, source: 'executor' } : null,
      verification: verify,
      steps,
      tabs: after.ok ? after.tabs : null,
      warnings: (after.ok && after.warnings) || [],
      note: allOk ? '실행 후 재조회에서 변경이 확인되었습니다.' : '실행했지만 재조회에서 확인되지 않았습니다 — 파트너센터에서 눈으로 확인해 주세요.',
    },
  };
}

module.exports = {
  id: 'yeogi', name: '여기어때', kind: 'ota',
  partnerUrl: calendarUrl('2026-12'),
  loginUrl: `${BASE}/login`,
  capabilities: CAPABILITIES,
  calendarUrl, isLoggedIn, login, readMonth, readTab, apply,
  // 테스트·화면(디버그)이 함께 본다.
  TAB_PATH, TAB_LABEL, PROPERTY_NO, API_GOODS, statusInfo, SCRAPE,
};
