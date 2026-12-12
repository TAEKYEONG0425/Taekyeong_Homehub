// StayOps — 여기어때(ad.goodchoice.kr) 실제 실행 어댑터.
//
// 확인한 화면(2026-12-12~13, 대구 동성로 해밀스테이):
//   예약캘린더(숙박)  https://ad.goodchoice.kr/reservation/calendar/stay/2026-12
//   예약캘린더(대실)  https://ad.goodchoice.kr/reservation/calendar/hire/2026-12
//   달력 한 칸에 객실(미니룸·디럭스·디럭스(도보전용))별로
//     상태(판매/마감/매진/준비중) · 판매(예약) 수 · 잔여 · 금액 이 모두 적혀 있다.
//   아래쪽에 [판매] [준비중] [마감] [전체선택/해제] [판매설정] 버튼이 있고,
//   날짜 칸을 골라 누르면 그 날짜들에 적용된다.
//
// 2026-12-13 대실 탭(대실 여닫기·수량) — 파트너센터 화면 코드로 확인한 사실:
//   · 달력 위 탭은 segmented 버튼 두 개: 「숙박」(value 'stay') · 「대실」(value 'hire').
//     주소의 :type 자리도 'stay' | 'hire' 이고, 'hire' 일 때 화면 제목이 「예약캘린더_대실」이다.
//     (app.js 라우트 calendar/:type?/:month? · 표 제목 "hire"===params.type ? 대실 : 숙박)
//   · 날짜 칸 하나의 실제 DOM:
//       div.calendar-item-wrapper
//         input[type=checkbox][id="day12"]          ← 날짜 선택(칸 누르면 이 체크가 바뀐다)
//         label[for="day12"] > strong 12
//         div.calendar-item-wrapper__information-contents   ← 상품 1개
//           em...--room-type  디럭스
//           span...--time     12시 ~ 18시(6시간)
//           ul...--badge-list > li > em.common-component--badge  판매|마감|매진|준비중
//           ul...--room-list > li  「판매 1」 · li 「잔여 0」
//           span...--price     82,000
//   · 아래 버튼은 숙박/대실 모두 같은 글자([판매]/[마감])이고, 고른 탭 안에서만 적용된다.
//   · [판매설정] 은 창이 아니라 **판매설정 화면**으로 넘어간다:
//       /reservation/calendar/setup/{type}/{date}  (표 제목 숙박판매설정 / 대실판매설정)
//       줄마다 td.calendar-setup-item__title(객실명) · __room-number(잔여객실수 select)
//              · __price(판매가 input) · 시작/종료/이용시간
//       맨 아래 [초기화] [적용] → 확인창 「판매설정을 적용하시겠습니까?」.
//
// 2026-12-12 haemil 로그인 테스트에서 잡은 것(고침):
//   로그인 화면 https://ad.goodchoice.kr/login 에는 숨은 ‘휴대폰 인증’ 폼(input#phone_number, display:none)이 먼저 있어
//   예전 셀렉터(input[type="text"])가 그 숨은 칸을 골라 아이디가 비었다("아이디를 입력해주세요.").
//   실제 칸은 <input name="uid" placeholder="아이디를 입력해주세요"> — login-form.js 가 보이는 칸만 고른다.
'use strict';
const parsers = require('../parsers');
const helpers = require('./helpers');

const BASE = 'https://ad.goodchoice.kr';
// 대실 탭까지 실제로 읽고 열고 닫는다(2026-12-13). 금액·객실 수 입력은 판매설정 화면 구조를
// 확인했지만 현장 화면에서 한 번 더 보기 전까지 beta 로 둔다 — 못 찾으면 needs_check 로 멈춘다.
const CAPABILITIES = { read: true, open: true, close: true, price: 'beta', allotment: 'beta', dayuse: true, multiDate: true };

// 탭 → 주소의 type 자리 · 화면 탭 글자. ('hire' 는 파트너센터 코드에서 확인한 대실 값)
const TAB_PATH = { stay: 'stay', dayuse: 'hire' };
const TAB_LABEL = { stay: '숙박', dayuse: '대실' };
const TABS = ['stay', 'dayuse'];

// 달력 긁기 — 날짜 칸(div.calendar-item-wrapper)마다 상품 줄을 **화면 순서 그대로** 뽑는다.
//  파서(parsers.parseYeogiCell)가 읽는 순서와 같다: [날짜] → 객실명 → 시간 → 배지(상태) → 판매 N → 잔여 M → 금액.
//  칸 구조가 바뀌어 이 방식으로 못 찾으면 예전처럼 '잔여/판매'가 적힌 칸의 글자 줄로 물러난다.
const SCRAPE = `(() => {
  const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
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
  if (cells.length) return { url: location.href, title: document.title, via: 'cell', tab: active ? norm(active.innerText) : null, tabs: menu, cells };
  // 예전 구조(표 칸) — 화면 개편 때를 대비한 물러설 길.
  const legacy = [];
  document.querySelectorAll('table td').forEach((td) => {
    const t = td.innerText || '';
    if (!/잔여|판매|마감|매진|준비중/.test(t)) return;
    legacy.push(window.__s.leafLines(td));
  });
  return { url: location.href, title: document.title, via: legacy.length ? 'table' : 'none', tab: active ? norm(active.innerText) : null, tabs: menu, cells: legacy.map((lines) => ({ day: null, lines })) };
})()`;

// 지금 열려 있는 탭(숙박/대실)을 읽는다 — 주소만 믿지 않고 화면의 활성 탭을 본다.
const TAB_CHECK = `(() => {
  const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  const active = document.querySelector('.segmented__item.is-active');
  return {
    url: location.href,
    tab: active ? norm(active.innerText) : null,
    tabs: [...document.querySelectorAll('.segmented__item')].map((b) => norm(b.innerText)).filter(Boolean),
    path: location.pathname,
  };
})()`;

const LOGIN_CHECK = `(() => {
  const t = (document.body ? document.body.innerText : '') || '';
  const hasPw = !!document.querySelector('input[type="password"]');
  const onLogin = /\\/login/.test(location.pathname);
  const venue = t.includes('동성로 해밀스테이') || t.includes('예약캘린더');
  return { url: location.href, hasPw, onLogin, venue };
})()`;

function calendarUrl(month, tab = 'stay') {
  return `${BASE}/reservation/calendar/${TAB_PATH[tab] || TAB_PATH.stay}/${month}`;
}

async function isLoggedIn(page) {
  const r = await page.eval(LOGIN_CHECK);
  if (!r) return { ok: false, reason: '페이지를 읽지 못했습니다.' };
  if (r.onLogin || (r.hasPw && !r.venue)) return { ok: false, reason: '여기어때 로그인 화면입니다.' };
  if (!r.venue) return { ok: false, reason: '업체 화면(동성로 해밀스테이)이 확인되지 않습니다.' };
  return { ok: true, url: r.url };
}

async function login(page, { loginId, password } = {}) {
  if (!loginId || !password) return { ok: false, reason: '아이디/비밀번호가 없습니다.' };
  await page.goto(`${BASE}/login`, { settleMs: 2000 });
  // 2026-12-12 실서버 버그: 이 화면에는 숨은 '휴대폰 인증' 폼(input#phone_number)이 먼저 있어,
  // 예전 셀렉터(input[type="text"])가 숨은 폰번호 칸을 골라 **아이디가 비어** "아이디를 입력해주세요." 에서 멈췄다.
  // 실제 아이디 칸은 <input name="uid" placeholder="아이디를 입력해주세요"> 이다 — 공통 도우미가 보이는 칸만 고른다.
  const filled = await helpers.fillLogin(page, { loginId, password });
  if (!filled.ok) return { ok: false, code: filled.code, reason: filled.reason, detail: filled.inputs || null };
  await page.eval(`__s.click('button', '로그인', { exact:false }) || __s.click('button[type="submit"]')`);
  try {
    await page.waitFor('!/\\/login/.test(location.pathname)', { timeoutMs: 20000, label: '여기어때 로그인 완료' });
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

// 탭 고르기 — 화면의 segmented 버튼(숙박/대실) 중 정확히 같은 글자를 누른다.
//  이미 그 탭이면 누르지 않는다(다시 누르면 달력이 다시 그려져 고른 날짜가 풀린다).
async function chooseTab(page, tab) {
  const label = TAB_LABEL[tab];
  const now = await page.eval(TAB_CHECK).catch(() => null);
  if (now && now.tab === label) return { ok: true, already: true, tab: label };
  let clicked = await page.eval(`(() => {
    const label = ${JSON.stringify(label)};
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const btn = [...document.querySelectorAll('.segmented__item, button, [role="tab"]')]
      .filter(__s.isVisible).find((b) => norm(b.innerText) === label);
    return btn ? __s.clickEl(btn) : false;
  })()`).catch(() => false);
  if (!clicked) {
    const r = await helpers.clickByText(page, [label], { exact: true }).catch(() => null);
    clicked = Boolean(r && r.clicked);
  }
  try { await page.waitFor('true', { timeoutMs: 1500 }); } catch (_) { /* 무시 */ }
  const after = await page.eval(TAB_CHECK).catch(() => null);
  return { ok: Boolean(after && after.tab === label), clicked: Boolean(clicked), tab: after ? after.tab : null, tabs: (after && after.tabs) || [] };
}

// 한 탭(숙박/대실)을 열고 그 달의 칸을 읽는다.
//  대실 탭은 주소(/hire/)로 바로 열고, 그래도 활성 탭이 '숙박'이면 탭을 한 번 눌러 본다.
//  끝까지 '대실'이 확인되지 않으면 **숙박 값을 대실로 둔갑시키지 않고** dayuse_unavailable 로 멈춘다.
async function readTab(page, { month, tab = 'stay' }) {
  const url = calendarUrl(month, tab);
  await page.goto(url, { settleMs: 1500 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason, url };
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
  if (parsedCells === 0) {
    return {
      ok: false, code: 'ui_changed',
      error: '달력에서 객실 판매 상태를 읽지 못했습니다(화면 구조 변경 의심).',
      detail: String((raw && raw.title) || '') + ' / cells=' + (((raw && raw.cells) || []).length) + ' / via=' + ((raw && raw.via) || '?'),
      url: (raw && raw.url) || url,
    };
  }
  return { ok: true, month, days, url: (raw && raw.url) || url, source: 'executor', tab: TAB_LABEL[tab], via: raw && raw.via };
}

// 한 달치 현황 읽기 — 숙박 탭 먼저(기존과 같은 오류 규칙), 이어 대실 탭.
//  대실 탭이 안 열리면 숙박 값만 돌려주고 `tabs.dayuse` 에 이유를 남긴다(거짓 성공 없음).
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

// 날짜 칸 고르기 — 여기어때 달력은 칸마다 <label for="day12"> 가 있어 날짜 숫자로 정확히 누른다.
//  못 찾으면 예전처럼 data-date → 표/그리드 순으로 물러난다.
async function selectDates(page, dates, month) {
  for (const d of dates) {
    if (!String(d).startsWith(month)) return { ok: false, hits: [], via: 'none', reason: `${d}는 ${month} 달력이 아닙니다(한 달 단위로만 선택).` };
  }
  const numbers = dates.map((d) => Number(String(d).slice(8, 10)));
  let hits = [];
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

// 열기/닫기 — 그 탭(숙박/대실)의 달력에서 날짜를 고르고 아래쪽 [판매]/[마감] 버튼.
//  숙박·대실 모두 버튼 글자는 같고 고른 탭 안에서만 적용되므로, 탭을 먼저 확실히 연다.
async function applyOpenClose(page, { dates, open, month, tab = 'stay' }) {
  await page.goto(calendarUrl(month, tab), { settleMs: 1500 });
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
  // 정확히 같은 글자 우선 — '판매'로 찾다가 [판매설정]을 누르면 설정 화면으로 넘어간다.
  let clicked = await helpers.clickByText(page, [label], { exact: true });
  if (!clicked.clicked) clicked = await helpers.clickByText(page, [label], { avoid: ['설정', '준비'] });
  if (!clicked.clicked) {
    return { ok: false, code: 'ui_changed', error: `달력 아래 '${label}' 버튼을 찾지 못했습니다(보이는 버튼: ${(clicked.labels || []).join(' / ').slice(0, 200)}).` };
  }
  await page.waitFor('true', { timeoutMs: 1200 });
  const confirmed = await confirmDialog(page);
  await page.waitFor('true', { timeoutMs: 2500 });
  return { ok: true, usedButton: clicked.label || label, confirmed, selected: sel.hits, selectedVia: sel.via, tab: TAB_LABEL[tab] };
}

// 금액·객실 수 — 날짜 선택 후 [판매설정] 화면(/reservation/calendar/setup/:type/:date)에서
//  줄마다 td.calendar-setup-item__room-number(잔여객실수 select) · __price(판매가 input)를 바꾼다.
//  (beta: 현장 화면에서 한 번 더 보기 전까지, 못 찾으면 needs_check 로 멈춘다.)
async function applySettings(page, { dates, rules, month, tab = 'stay' }) {
  await page.goto(calendarUrl(month, tab), { settleMs: 1500 });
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
  const opened = await helpers.clickByText(page, ['판매설정'], { exact: true });
  if (!opened.clicked) {
    return { ok: false, code: 'ui_changed', error: `판매설정 버튼을 찾지 못했습니다(보이는 버튼: ${(opened.labels || []).join(' / ').slice(0, 200)}).` };
  }
  try {
    await page.waitFor('location.pathname.indexOf("/calendar/setup") > -1 || !!__s.dialog()', { timeoutMs: 10000, label: '판매설정 화면' });
  } catch (_) { /* 아래에서 화면 글자로 다시 판단한다 */ }
  const filled = await page.eval(`(() => {
    const rules = ${JSON.stringify(rules)};
    const names = { deluxe: ['디럭스 (도보전용)', '디럭스(도보전용)', '디럭스'], mini: ['미니룸', '미니'], dayuse: ['대실', '디럭스', '미니룸', '객실'] };
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const rows = [...document.querySelectorAll('tr')].filter(__s.isVisible)
      .filter((tr) => tr.querySelector('td.calendar-setup-item__title') && tr.querySelector('input,select'));
    const changes = [];
    for (const [type, rule] of Object.entries(rules)) {
      const aliases = (names[type] || [type]).map((a) => a.replace(/\\s+/g, ' '));
      let row = rows.find((tr) => {
        const title = tr.querySelector('td.calendar-setup-item__title');
        const t = norm(title ? title.innerText : '');
        // 더 구체적인 이름(도보전용)을 먼저 본다 — '디럭스'가 그것까지 잡지 않게.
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
  // 화면의 [-] 를 0실까지 내리면 `{open:false, allotment:0}` 이 온다 — 0실 저장은 '마감'이 아니고,
  //  판매설정에서 0을 넣으면 매진(판매 중·잔여 0)이 될 뿐이다. 이때는 [마감] 버튼으로 닫는다.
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
  // (types/opens/closes 는 위에서 정리한 rules 로 이미 계산됐다)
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
  // 탭 이름·주소는 화면 코드에서 확인한 값 — 테스트와 화면(디버그)이 함께 본다.
  TAB_PATH, TAB_LABEL,
};
