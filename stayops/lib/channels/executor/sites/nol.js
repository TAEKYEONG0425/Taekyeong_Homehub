// StayOps — 놀(NOL, partner.yanolja.com) 실제 실행 어댑터.
//
// 확인한 화면(2026-12-12, 대구 동성로 해밀스테이):
//   판매 캘린더  https://partner.yanolja.com/sale/motel/calendar  (숙박/대실 탭)
//   달력 한 칸에 하위타입(디럭스·미니룸·디럭스(도보전용)·긴대실 5시간)별로
//     상태(판매/마감/매진/미설정) · 예약 수 · 재고 · 판매가/정상가 가 적혀 있다.
//   날짜 칸을 골라 상단 [일괄 수정] 또는 하단 [일괄 마감] 으로 한 번에 바꾼다.
//
// 2026-12-18 실서버 확인(자체 CMS 수준 안정화):
//   - 판매 캘린더 위에 **공지 팝업**(「중요한 알림 3개」·「오늘 하루」·우상단 X)과 **파란 온보딩 모달**
//     (「시작하기」 / 「다시 보지 않기」)이 떠서 달력 칸 찾기가 실패했다.
//     → 화면을 열면 먼저 두 팝업을 닫는다(dismissPopups). 온보딩은 「다시 보지 않기」로 닫히고,
//       공지 팝업은 MuiDialog 안의 아이콘 닫기 버튼(우상단 X)으로 닫힌다(실마우스 클릭 필요).
//   - 읽기는 **내부 JSON API 우선 + 실패 시 DOM fallback** 으로 바꿨다:
//       GET https://sos-mashup.yanolja.com/motel/properties/<id>/salesCalendar/rateplan/daily/inventories
//           ?endDate=YYYY-MM-DD&startDate=YYYY-MM-DD&useType=STAY|RENT&includeEndedInventory=false
//     · 페이지 안 fetch 로 호출한다 — 쿠키의 atoken(JWT)을 헤더 `atoken` 으로, `client-platform: PC_WEB` 를 붙인다.
//     · 응답 inventories[] 각 항목: date, useType(STAY|RENT), rulesetName/roomtypeName, bookingRate(판매가),
//       quantity, soldQuantity, reservableQuantity, saleOpen, onService, inventoryStatus(SALE|SOLD_OUT|CLOSE|UNREGISTERED)
//     · 대실은 useType=RENT(탭 이름은 대실). STAY 응답에도 '긴대실 5시간' 상품이 섞여 오므로 이름으로 dayuse 를 가른다.
//   - 달력 칸 DOM 은 `div.DataCalendar-dateCell` 이다(예전 '재고가 적힌 가장 안쪽 덩어리'는 날짜 숫자가 없어 실패).
//
// 2026-12-12 haemil 로그인 테스트에서 잡은 것:
//   로그인은 account.yanolja.biz 로 넘어가고(아이디 칸 <input name="id">),
//   데이터센터 IP·헤드리스에서는 Cloudflare Turnstile("Performing security verification")이 뜬다.
//   → guards 가 bot_challenge 로 멈추고, 세션(쿠키/storageState) 재사용이나 xvfb 헤드풀로 넘긴다.
//   로그아웃 상태에서 `partner.yanolja.com/login` 은 곧바로 입력칸이 아니라 **인트로 화면**(「로그인하기」 버튼)일 수 있다
//   → 입력칸이 없으면 「로그인하기」를 한 번 눌러 account.yanolja.biz 로 넘어간 뒤 채운다.
'use strict';
const parsers = require('../parsers');
const helpers = require('./helpers');

const BASE = 'https://partner.yanolja.com';
const URL_CALENDAR = `${BASE}/sale/motel/calendar`;
const CAPABILITIES = { read: true, open: true, close: true, price: 'beta', allotment: 'beta', dayuse: true, multiDate: true };

const PROPERTY_ID = '1000104419';
const API_BASE = 'https://sos-mashup.yanolja.com';
const API_INVENTORIES = `${API_BASE}/motel/properties/${PROPERTY_ID}/salesCalendar/rateplan/daily/inventories`;
const INVENTORY_TYPES = { STAY: 'stay', RENT: 'dayuse' };

// 날짜 칸 긁기 — 2026-12-18 개편 화면(div.DataCalendar-dateCell) 기준 + 예전(날짜 없는 내부 덩어리) fallback.
const SCRAPE = `(() => {
  const norm = (s) => String(s == null ? '' : s).replace(/[ \\t\\n\\u00a0]+/g, ' ').trim();
  const linesOf = (el) => String(el.innerText || '').split(/[\\r\\n]+/).map(norm).filter(Boolean);
  const looksLikeCell = (lines) => {
    const joined = lines.join(' ');
    return /재고/.test(joined) && /예약\\s*[\\d-]/.test(joined) && joined.length < 1400;
  };
  const cells = [];
  // 1) 2026-12-18 화면: DataCalendar-dateCell — 칸 글자 첫 줄이 '12.1' · '2' 같은 날짜다.
  for (const el of [...document.querySelectorAll('[class*="DataCalendar-dateCell"]')]) {
    if (!__s.isVisible(el)) continue;
    if (el.closest('[role="dialog"], .MuiDialog-root, .MuiModal-root')) continue;
    const lines = linesOf(el);
    if (!looksLikeCell(lines)) continue;
    cells.push(lines);
  }
  if (cells.length) return { url: location.href, title: document.title, cells, via: 'dateCell' };
  // 2) 예전 fallback — 재고가 적힌 가장 안쪽 덩어리(날짜가 안 들어 있을 수 있어 parsers.dayOf 로 보정).
  const all = [...document.querySelectorAll('div,li,td')].filter((el) => /재고/.test(el.innerText || '') && __s.isVisible(el));
  const inner = all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
  for (const el of inner) {
    const lines = linesOf(el);
    if (looksLikeCell(lines)) cells.push(lines);
  }
  return { url: location.href, title: document.title, cells, via: 'legacy' };
})()`;

const LOGIN_CHECK = `(() => {
  const t = (document.body ? document.body.innerText : '') || '';
  const hasPw = !!document.querySelector('input[type="password"]');
  return { url: location.href, hasPw, onLogin: /login|signin/i.test(location.href),
    venue: t.includes('대구 동성로 해밀스테이') || t.includes('판매 캘린더'),
    intro: t.includes('함께하세요') || (!hasPw && !!__s_byText('로그인하기')) };
  function __s_byText(label) {
    return [...document.querySelectorAll('button,a,[role="button"]')].some((el) => String(el.innerText || '').replace(/\\s+/g, ' ').trim() === label);
  }
})()`;

async function isLoggedIn(page) {
  const r = await page.eval(LOGIN_CHECK);
  if (!r) return { ok: false, reason: '페이지를 읽지 못했습니다.' };
  if (r.onLogin || (r.hasPw && !r.venue)) return { ok: false, reason: '놀 파트너센터 로그인 화면입니다.' };
  if (!r.venue) return { ok: false, reason: '업체 화면(대구 동성로 해밀스테이)이 확인되지 않습니다.' };
  return { ok: true, url: r.url };
}

// 공지 팝업·온보딩 모달 닫기(2026-12-18 추가).
//  - 온보딩 모달: 「다시 보지 않기」 버튼(합성 클릭으로 닫힌다 — 확인됨).
//  - 공지 팝업: MuiDialog 안의 우상단 아이콘 버튼(X). 합성 클릭이 안 먹으면 좌표를 돌려주고
//    부르는 쪽이 실제 마우스 클릭(page.mouseClick)으로 한 번 더 시도한다.
const DISMISS_SCRIPT = `(() => {
  const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  const clicked = [];
  const vis = (el) => el && __s.isVisible(el);
  // 1) 온보딩 모달 '다시 보지 않기'
  const dont = [...document.querySelectorAll('button,[role="button"]')].filter(vis).find((b) => norm(b.innerText) === '다시 보지 않기');
  if (dont) { __s.clickEl(dont); clicked.push('온보딩:다시 보지 않기'); }
  // 2) 공지 팝업(중요한 알림) 우상단 X — MuiIconButton(글자 없음)
  const dialogs = [...document.querySelectorAll('.MuiDialog-root,[role="dialog"]')].filter(vis);
  const notice = dialogs.find((d) => /중요한 알림|오늘 하루|공지/.test(norm(d.innerText)));
  if (notice) {
    const icons = [...notice.querySelectorAll('button.MuiIconButton-root, [aria-label="Close"], [aria-label="닫기"]')].filter(vis);
    const x = icons[icons.length - 1];
    if (x) {
      __s.clickEl(x);
      clicked.push('공지:X');
      const r = x.getBoundingClientRect();
      return { clicked, noticeClose: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } };
    }
  }
  return { clicked, noticeClose: null };
})()`;

async function dismissPopups(page) {
  let r = null;
  try { r = await page.eval(DISMISS_SCRIPT); } catch (_) { return { dismissed: [] }; }
  const dismissed = (r && r.clicked) || [];
  // 실제 마우스 클릭 폴백 — 공지 팝업 X 가 합성 클릭으로 안 닫혔을 때만.
  if (r && r.noticeClose && typeof page.mouseClick === 'function') {
    await new Promise((resolve) => setTimeout(resolve, 600));
    try {
      const still = await page.eval(`(() => [...document.querySelectorAll('.MuiDialog-root,[role="dialog"]')].filter(__s.isVisible).some((d) => /중요한 알림|오늘 하루/.test(String(d.innerText || ''))))()`);
      if (still) {
        await page.mouseClick(r.noticeClose.x, r.noticeClose.y);
        dismissed.push('공지:X(마우스)');
      }
    } catch (_) { /* 팝업이 이미 닫혔거나 마우스 클릭을 못 쓰는 형식이면 무시 */ }
  }
  if (dismissed.some((x) => String(x).startsWith('온보딩')) || (r && r.noticeClose)) {
    try { await new Promise((resolve) => setTimeout(resolve, 500)); } catch (_) { /* 무시 */ }
  }
  return { dismissed };
}

// 내부 JSON API 매핑 — 응답 inventory 1건 → StayOps 상품 1개.
function typeOfInventory(inv) {
  if (!inv) return null;
  if (String(inv.useType || '').toUpperCase() === 'RENT') return 'dayuse';
  const name = `${inv.roomtypeName || ''} ${inv.rulesetName || ''}`;
  if (/긴대실|대실|시간/.test(name)) return 'dayuse';
  if (/미니/.test(name)) return 'mini';
  if (/디럭스|객실|스탠다드|트윈|더블/.test(name)) return 'deluxe';
  return null;
}

function productFromInventory(inv) {
  const type = typeOfInventory(inv);
  if (!type) return null;
  const st = String(inv.inventoryStatus || '').toUpperCase();
  if (st === 'UNREGISTERED') return null;
  let state = null;
  let open = null;
  if (inv.saleOpen === false || inv.onService === false || st === 'CLOSE' || st === 'CLOSED' || st === 'PAUSED') {
    state = '마감'; open = false;
  } else if (st === 'SOLD_OUT' || (inv.reservableQuantity === 0 && st !== 'CLOSE')) {
    state = '매진'; open = true;
  } else if (st === 'SALE' || st === 'OPEN' || inv.saleOpen === true) {
    state = '판매'; open = true;
  } else {
    return null;
  }
  const price = Number.isFinite(Number(inv.bookingRate)) && inv.bookingRate != null ? Math.round(Number(inv.bookingRate)) : null;
  return {
    name: String(inv.rulesetName || inv.roomtypeName || '객실').trim(),
    type, state, open, price,
    listPrice: Number.isFinite(Number(inv.rackRate)) && Number(inv.rackRate) > 0 ? Math.round(Number(inv.rackRate)) : null,
    remaining: inv.reservableQuantity == null ? null : Math.round(Number(inv.reservableQuantity)),
    sold: inv.soldQuantity == null ? null : Math.round(Number(inv.soldQuantity)),
  };
}

function monthRange(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { start: `${m[1]}-${m[2]}-01`, end: `${m[1]}-${m[2]}-${String(last).padStart(2, '0')}` };
}

// 한 달 재고를 내부 JSON API 로 읽는다(페이지 안 fetch).
// 성공: { ok:true, month, days:{date:{products[]}}, url, source:'api', tabs:{stay,dayuse}, warnings:[] }
// 실패/없음: { ok:false, reason, code } → 부르는 쪽이 DOM fallback 으로 넘어간다.
async function readMonthApi(page, { month } = {}) {
  const range = monthRange(month);
  if (!range) return { ok: false, code: 'bad_date', reason: '월 형식이 올바르지 않습니다.' };
  const script = `(async () => {
    const atk = (document.cookie.split('; ').find((s) => s.startsWith('atoken=')) || '').slice(7);
    if (!atk) return { ok: false, code: 'no_token', reason: 'atoken 쿠키가 없습니다.' };
    const out = {};
    for (const useType of ['STAY', 'RENT']) {
      const u = ${JSON.stringify(API_INVENTORIES)} + '?endDate=' + ${JSON.stringify(range.end)} + '&startDate=' + ${JSON.stringify(range.start)} + '&useType=' + useType + '&includeEndedInventory=false';
      try {
        const resp = await fetch(u, { credentials: 'include', headers: { accept: 'application/json', atoken: atk, 'client-platform': 'PC_WEB' } });
        let j = null;
        try { j = await resp.json(); } catch (_) { j = null; }
        out[useType] = { status: resp.status, inventories: (j && Array.isArray(j.inventories)) ? j.inventories : null };
      } catch (err) {
        out[useType] = { status: 0, error: String((err && err.message) || err) };
      }
    }
    return { ok: true, out };
  })()`;
  let raw = null;
  try { raw = await page.eval(script); } catch (err) {
    return { ok: false, code: 'api_error', reason: String((err && err.message) || err).slice(0, 200) };
  }
  if (!raw || !raw.ok) return { ok: false, code: (raw && raw.code) || 'api_failed', reason: (raw && raw.reason) || '내부 API 호출 실패' };
  const days = {};
  const warnings = [];
  let total = 0;
  let gotStay = false;
  let gotRent = false;
  for (const useType of ['STAY', 'RENT']) {
    const part = raw.out && raw.out[useType];
    if (!part || part.status !== 200 || !Array.isArray(part.inventories)) {
      warnings.push(`${useType === 'RENT' ? '대실' : '숙박'} API 응답 없음(${(part && (part.status || part.error)) || '무응답'})`);
      continue;
    }
    if (useType === 'STAY') gotStay = true; else gotRent = true;
    for (const inv of part.inventories) {
      const date = String(inv && inv.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      if (month && !date.startsWith(month)) continue;
      const p = productFromInventory(inv);
      if (!p) continue;
      if (!days[date]) days[date] = { products: [] };
      const key = JSON.stringify(p);
      if (days[date].products.some((x) => JSON.stringify(x) === key)) continue;
      days[date].products.push(p);
      total += 1;
    }
  }
  if (!gotStay && !gotRent) return { ok: false, code: 'api_failed', reason: warnings.join(' / ') || '내부 API 응답이 비었습니다.' };
  if (!total) return { ok: false, code: 'api_empty', reason: '내부 API 응답에 상품이 없습니다.' };
  return {
    ok: true, month, days, url: URL_CALENDAR, source: 'api',
    tabs: { stay: gotStay ? 'ok' : 'failed', dayuse: gotRent ? 'ok' : 'failed' },
    warnings,
  };
}

async function login(page, { loginId, password } = {}) {
  if (!loginId || !password) return { ok: false, reason: '아이디/비밀번호가 없습니다.' };
  await page.goto(`${BASE}/login`, { settleMs: 2000 });
  // 로그아웃 상태에서는 /login 이 바로 입력칸이 아니라 인트로 화면(「로그인하기」 버튼)일 수 있다(2026-12-18 실서버).
  //   → 입력칸이 없으면 「로그인하기」를 눌러 account.yanolja.biz 로 넘어간 뒤 채운다.
  let filled = await helpers.fillLogin(page, { loginId, password });
  if (!filled.ok) {
    let went = null;
    try { went = await helpers.clickByText(page, ['로그인하기'], { exact: false }); } catch (_) { went = null; }
    if (went && went.clicked) {
      try { await page.waitFor('!!document.querySelector(\'input[type="password"]\')', { timeoutMs: 12000, label: '놀 로그인 입력칸' }); } catch (_) { /* 아래에서 한 번 더 확인 */ }
      try { await page.waitFor('true', { timeoutMs: 800 }); } catch (_) { /* 무시 */ }
      try { await helpers.ensureAgent(page); } catch (_) { /* 무시 */ }
      filled = await helpers.fillLogin(page, { loginId, password });
    }
  }
  if (!filled.ok) return { ok: false, code: filled.code, reason: filled.reason, detail: filled.inputs || null };
  // 폼 제출 — 실제 마우스 클릭 → Enter → JS 폴백(공통 도우미).
  const submitted = await helpers.submitLoginForm(page, { passwordSelector: 'input[name="password"]' });
  try {
    // 계정 호스트(account.yanolja.biz)를 벗어나면 성공 후보 — 파트너센터 화면인지는 isLoggedIn 이 확인한다.
    await page.waitFor('!/account\\.yanolja\\.biz/.test(location.host)', { timeoutMs: 25000, label: '놀 파트너센터 로그인 완료' });
  } catch (_) {
    const why = await helpers.loginErrorText(page);
    return {
      ok: false, code: 'login_failed',
      reason: `놀 파트너센터 로그인 실패: ${why || '로그인 화면에 그대로 있습니다.'}`,
      hint: '아이디/비밀번호와 업체 연결 상태를 확인해 주세요. 보안 확인(Cloudflare)이 뜨면 실행기에서 한 번 직접 로그인해 주세요.',
      detail: { idField: filled.idName || filled.idPlaceholder || null, clicked: submitted.clicked || null, afterUrl: submitted.afterUrl || null },
    };
  }
  const done = await isLoggedIn(page);
  if (!done.ok) return { ok: false, code: 'login_failed', reason: done.reason };
  return { ...done, idField: filled.idName || filled.idPlaceholder || null };
}

// 화면 표시 월을 요청한 달로 1회 이동(무한 클릭 방지).
async function moveToMonth(page, month) {
  let shown = null;
  try {
    shown = await page.eval(`(() => { const m = /(\\d{4})\\s*[.\\-]\\s*(\\d{1,2})/.exec(__s.bodyText()); return m ? m[1] + '-' + String(m[2]).padStart(2, '0') : null; })()`);
  } catch (_) { shown = null; }
  if (!shown || !month || shown === month) return shown;
  const forward = shown < month;
  await page.eval(`(() => {
    const btns = [...document.querySelectorAll('button')].filter(__s.isVisible);
    const cand = btns.filter((b) => /^(‹|〈|<|＜|›|〉|>|＞)$/.test(__s.textOf(b)) || (b.querySelector('svg') && b.getAttribute('aria-label')));
    const aria = btns.filter((b) => /${forward ? '다음|next' : '이전|prev'}/i.test(b.getAttribute('aria-label') || ''));
    const pick = aria[0] || (cand.length >= 2 ? cand[${forward ? 'cand.length - 1' : '0'}] : null);
    return pick ? __s.clickEl(pick) : false;
  })()`).catch(() => false);
  try { await page.waitFor('true', { timeoutMs: 1500 }); } catch (_) { /* 무시 */ }
  return shown;
}

async function readMonth(page, { month } = {}) {
  await page.goto(URL_CALENDAR, { settleMs: 3000 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason, url: await page.url() };
  // 공지 팝업·온보딩 모달이 달력 읽기를 막는다 — 먼저 닫는다.
  await dismissPopups(page);

  // 1) 내부 JSON API 우선.
  const api = await readMonthApi(page, { month });
  if (api.ok) return api;

  // 2) DOM fallback.
  await moveToMonth(page, month);
  const raw = await page.eval(SCRAPE);
  const days = {};
  let cells = 0;
  for (const cell of (raw.cells || [])) {
    const day = parsers.dayOf(cell, { month });
    if (!day) continue;
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const products = parsers.parseNolCell(cell);
    if (!products.length) continue;
    cells += 1;
    if (!days[date]) days[date] = { products: [] };
    for (const p of products) {
      const key = JSON.stringify(p);
      if (days[date].products.some((x) => JSON.stringify(x) === key)) continue;
      days[date].products.push(p);
    }
  }
  if (cells === 0) {
    return {
      ok: false, code: 'ui_changed',
      error: '판매 캘린더에서 재고·상태를 읽지 못했습니다(화면 구조 변경 의심).',
      detail: `cells=${(raw && raw.cells && raw.cells.length) || 0} / via=${(raw && raw.via) || '?'} / api=${api.code || 'failed'}`,
      url: raw.url,
    };
  }
  return {
    ok: true, month, days, url: raw.url || URL_CALENDAR, source: 'executor', via: raw.via || null,
    warnings: api && api.reason ? [`내부 API 대신 화면 글자로 읽었습니다 — ${api.reason}`] : [],
  };
}

async function selectDates(page, dates, month) {
  for (const d of dates) {
    if (!String(d).startsWith(month)) return { ok: false, hits: [], month, reason: `${d}는 ${month} 달력이 아닙니다(한 달 단위로만 선택).` };
  }
  const numbers = dates.map((d) => Number(String(d).slice(8, 10)));
  // 2026-12-18 화면: div.DataCalendar-dateCell — 칸 글자 첫 줄의 날짜 숫자로 찾는다.
  let hits = [];
  try {
    hits = await page.eval(`(() => {
      const days = ${JSON.stringify(numbers)};
      const norm = (s) => String(s == null ? '' : s).replace(/[ \\t\\n\\u00a0]+/g, ' ').trim();
      const hit = [];
      const cells = [...document.querySelectorAll('[class*="DataCalendar-dateCell"]')].filter(__s.isVisible);
      for (const dd of days) {
        const cell = cells.find((el) => {
          const first = String(el.innerText || '').split(/[\\r\\n]+/).map(norm).filter(Boolean)[0] || '';
          const m = /^(?:\\d{1,2}\\.)?(\\d{1,2})$/.exec(first);
          return m && Number(m[1]) === dd;
        });
        if (!cell) continue;
        const box = cell.querySelector('input[type="checkbox"]');
        if (box && !box.disabled) __s.clickEl(box); else __s.clickEl(cell);
        hit.push(dd);
      }
      return hit;
    })()`);
  } catch (_) { hits = []; }
  if (Array.isArray(hits) && hits.length) return { ok: true, hits, via: 'dateCell', month };
  const sel = await helpers.selectDays(page, dates, month, { requireText: '재고|예약' });
  return { ok: sel.ok, hits: sel.hits, via: sel.via, month, reason: sel.ok ? null : '판매 캘린더에서 날짜 칸을 찾지 못했습니다.' };
}

async function apply(page, { dates, rules, allowWrite }) {
  if (!allowWrite) return { ok: false, code: 'not_allowed', error: '쓰기 허용(--allow-live)이 없어 실행하지 않았습니다.' };
  const types = Object.keys(rules || {});
  if (!types.length) return { ok: false, code: 'no_rules', error: '바꿀 항목이 없습니다.' };
  const month = String(dates[0]).slice(0, 7);
  await page.goto(URL_CALENDAR, { settleMs: 3500 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason };
  // 팝업·온보딩 모달이 날짜 칸을 덮으므로 먼저 닫는다.
  await dismissPopups(page);
  const sel = await selectDates(page, dates, month);
  if (!sel.ok) return { ok: false, code: 'select_failed', error: sel.reason || '판매 캘린더에서 날짜 칸을 선택하지 못했습니다.', partial: { selectedVia: sel.via || null } };
  const needsEdit = types.some((t) => rules[t].price != null || rules[t].allotment != null);
  const opens = types.filter((t) => (rules[t].open === true)).length;
  const closes = types.filter((t) => (rules[t].open === false)).length;
  if (!needsEdit && opens > 0 && closes > 0) {
    return { ok: false, code: 'unsupported_mix', error: '놀은 한 번에 열기와 닫기를 섞어 적용할 수 없습니다.' };
  }
  let used = null;
  if (needsEdit) {
    used = '일괄 수정';
    const opened = await helpers.clickByText(page, ['일괄 수정', '수정']);
    if (!opened.clicked) return { ok: false, code: 'ui_changed', error: `놀의 [일괄 수정] 버튼을 찾지 못했습니다(보이는 버튼: ${(opened.labels || []).join(' / ').slice(0, 200)}).` };
    return { ok: false, code: 'needs_check', error: '놀 금액·객실 수 일괄 수정 창은 아직 구조 확인 전이라 저장하지 않았습니다.', partial: { selected: sel.hits, opened: true } };
  }
  const label = closes > 0 ? '일괄 마감' : '일괄 판매';
  used = label;
  let clicked = await helpers.clickByText(page, [label, closes > 0 ? '마감' : '판매']);
  if (!clicked.clicked) return { ok: false, code: 'ui_changed', error: `놀의 [${label}] 버튼을 찾지 못했습니다(보이는 버튼: ${(clicked.labels || []).join(' / ').slice(0, 200)}).` };
  await page.waitFor('true', { timeoutMs: 1200 });
  const confirmed = await page.eval(`(() => {
    const d = __s.dialog() || document.body;
    const b = [...d.querySelectorAll('button')].filter(__s.isVisible).find((x) => /^(확인|적용|저장)$/.test(__s.textOf(x)));
    return b ? __s.clickEl(b) : false;
  })()`);
  await page.waitFor('true', { timeoutMs: 3000 });
  const after = await readMonth(page, { month });
  const verify = [];
  if (after.ok) {
    for (const date of dates) {
      for (const type of types) {
        const prods = ((after.days[date] || {}).products || []).filter((p) => p.type === type);
        if (!prods.length) { verify.push({ date, type, ok: false, reason: '상품 없음' }); continue; }
        const want = rules[type].open;
        if (want === false && !prods.every((p) => p.open === false)) verify.push({ date, type, ok: false, reason: '아직 닫히지 않음' });
        else if (want === true && !prods.some((p) => p.open === true)) verify.push({ date, type, ok: false, reason: '아직 열리지 않음' });
        else verify.push({ date, type, ok: true });
      }
    }
  }
  const allOk = verify.length > 0 && verify.every((v) => v.ok);
  return {
    ok: true, applied: allOk,
    evidence: {
      live: after.ok ? { month, days: after.days, url: after.url, source: after.source || 'executor' } : null,
      verification: verify, used, confirmed, selected: sel.hits, selectedVia: sel.via,
      note: allOk ? '실행 후 재조회에서 변경이 확인되었습니다.' : '실행했지만 재조회에서 확인되지 않았습니다.',
    },
  };
}

module.exports = {
  id: 'nol', name: '놀 (NOL)', kind: 'ota',
  partnerUrl: URL_CALENDAR,
  loginUrl: `${BASE}/login`,
  capabilities: CAPABILITIES,
  isLoggedIn, login, readMonth, apply,
  // 테스트·디버그가 함께 본다.
  PROPERTY_ID, API_INVENTORIES, dismissPopups, readMonthApi,
  productFromInventory, typeOfInventory, monthRange, SCRAPE, selectDates,
};
