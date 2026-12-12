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
'use strict';
const parsers = require('../parsers');
const helpers = require('./helpers');

const BASE = 'https://pms.coolstay.co.kr';
const URL_CALENDAR = `${BASE}/motel-biz-pc/calendar`;
const URL_DASHBOARD = `${BASE}/motel-biz-pc/dashboard`;
const CAPABILITIES = { read: 'beta', open: true, close: true, price: 'beta', allotment: 'beta', dayuse: true, multiDate: true };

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

// 달력 지문 — 숙박/대실 탭을 바꿨는지 판단한다(대실은 당일 시간제라 '익일'이 없다).
async function fingerprint(page) {
  return page.eval(`(() => {
    const cells = [...document.querySelectorAll('table td,[role="gridcell"],div')]
      .filter((el) => __s.isVisible(el) && (el.innerText || '').length < 1600)
      .map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())
      .filter((t) => /잔여|판매|마감/.test(t));
    const text = cells.join('|');
    const ACTIVE = /(^|[\\s_-])(active|on|sel|selected|curr|current)($|[\\s_-])/i;
    const tabs = [...document.querySelectorAll('button,a,[role="tab"],label,span,div')]
      .filter((el) => __s.isVisible(el) && /^(숙박|대실)$/.test(__s.textOf(el)))
      .map((el) => ({ text: __s.textOf(el), active: el.getAttribute('aria-selected') === 'true' || ACTIVE.test(' ' + String(el.className || '') + ' ') }));
    return { url: location.href, len: text.length, sig: text.slice(0, 900), overnight: /익일/.test(text), tabs };
  })()`);
}

// 숙박/대실 탭을 실제로 바꿨는지 확인하고 넘어간다. 확인 못 하면 멈춘다(숙박을 잘못 마감하지 않게).
async function switchTab(page, label) {
  const before = await fingerprint(page);
  const chosen = await chooseTab(page, label);
  if (!chosen) {
    return { ok: false, code: 'tab_not_found', error: `꿀스테이 판매캘린더에서 [${label}] 탭을 찾지 못했습니다.` };
  }
  const after = await fingerprint(page);
  const checks = [];
  if (after && (after.tabs || []).some((t) => t.text === label && t.active)) checks.push('tab-active');
  if (before && after && before.overnight === true && after.overnight === false) checks.push('dayuse-times');
  if (before && after && before.len > 0 && after.len > 0 && before.sig !== after.sig) checks.push('content-changed');
  if (checks.length) return { ok: true, via: checks[0], checks };
  return { ok: false, code: 'tab_not_confirmed', error: `꿀스테이 [${label}] 탭이 열렸는지 확인하지 못했습니다(숙박을 잘못 닫지 않으려고 멈췄습니다).`, detail: { before: before && before.len, after: after && after.len } };
}

// 한 탭 읽기 — 숙박은 이름대로 타입을, 대실은 탭 칸을 모두 대실로 본다.
async function readTab(page, month, tab) {
  const opened = await openCalendar(page, month);
  if (!opened.ok) return { ok: false, code: opened.code, error: opened.error, url: opened.url };
  let via = 'default';
  if (tab === 'dayuse') {
    const sw = await switchTab(page, '대실');
    if (!sw.ok) return { ok: false, code: sw.code, error: sw.error, detail: sw.detail || null, url: opened.url };
    via = sw.via;
    try { await page.waitFor('true', { timeoutMs: 600 }); } catch (_) { /* 무시 */ }
  }
  const raw = await page.eval(SCRAPE);
  const days = {};
  let count = 0;
  for (const cell of (raw && raw.cells) || []) {
    const dateAttr = cell && typeof cell.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(cell.date) ? cell.date.slice(0, 10) : null;
    const day = dateAttr ? Number(dateAttr.slice(8, 10)) : parsers.dayOf(cell.lines, { month });
    if (!day) continue;
    const date = dateAttr || `${month}-${String(day).padStart(2, '0')}`;
    const products = tab === 'dayuse'
      ? parsers.parseKkulstayCell(cell.lines, { defaultType: 'dayuse' }).map((p) => ({ ...p, name: /대실/.test(p.name) ? p.name : `${p.name} (대실)` }))
      : parsers.parseKkulstayCell(cell.lines);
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
  return { ok: true, tab, month, days, count, via, cells: ((raw && raw.cells) || []).length, url: (raw && raw.url) || opened.url };
}

async function readMonth(page, { month } = {}) {
  const stay = await readTab(page, month, 'stay');
  if (!stay.ok) return { ok: false, code: stay.code, error: stay.error, detail: stay.detail || null, url: stay.url };
  if (!stay.count) {
    return {
      ok: false, code: 'ui_changed',
      error: '꿀스테이 판매캘린더의 칸 구조를 읽지 못했습니다(화면 개편/확인 필요).',
      detail: `cells=${stay.cells || 0}`,
      url: stay.url,
    };
  }
  const days = stay.days;
  // 대실 탭도 읽어 함께 담는다 — 안 읽으면 재조회 확인이 '대실은 이 채널에 없다'로 오해한다.
  const dayuse = await readTab(page, month, 'dayuse');
  if (dayuse.ok) {
    for (const [date, day] of Object.entries(dayuse.days || {})) {
      if (!days[date]) days[date] = { products: [] };
      days[date].products.push(...day.products);
    }
  }
  return {
    ok: true, month, days, url: stay.url, source: 'executor',
    dayuse: dayuse.ok
      ? { ok: true, via: dayuse.via, days: Object.keys(dayuse.days || {}).length }
      : { ok: false, code: dayuse.code || 'dayuse_read_failed', reason: dayuse.error || null },
  };
}

async function selectDates(page, dates, month) {
  for (const d of dates) {
    if (!String(d).startsWith(month)) return { ok: false, hits: [], reason: `${d}는 ${month} 달력이 아닙니다(한 달 단위로만 선택).` };
  }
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
async function applyNumbers(page, { rules, types, dates, month }) {
  let via = null;
  // 대실만 바꾸는 경우에는 [대실] 탭으로 먼저 옮긴다(탭을 바꾸면 달력이 다시 그려져 선택도 다시 한다).
  // 탭이 실제로 열렸는지 확인한 뒤에만 값을 넣는다(숙박 줄을 대실로 오해하지 않게).
  if (Array.isArray(types) && types.length === 1 && types[0] === 'dayuse') {
    const sw = await switchTab(page, '대실');
    if (!sw.ok) return { ok: false, code: sw.code, error: sw.error, detail: sw.detail || null };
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
  for (let i = 0; i < tabs.length; i += 1) {
    const tab = tabs[i];
    // 대실 탭은 '정망 대실 탭이 열렸다'를 확인한 뒤에만 버튼을 누른다(숙박을 잘못 닫는 사고 방지).
    if (tab === 'dayuse') {
      const sw = await switchTab(page, '대실');
      if (!sw.ok) return { ok: false, code: sw.code, error: sw.error, detail: sw.detail || null, partial: { used, selected } };
    } else if (i > 0) {
      const sw = await switchTab(page, '숙박');
      if (!sw.ok) return { ok: false, code: sw.code, error: sw.error, detail: sw.detail || null, partial: { used, selected } };
    }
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
  const dayuseUnread = Boolean(after.dayuse && after.dayuse.ok === false);
  const verify = [];
  let unknown = false;
  for (const date of dates) {
    const day = after.days[date];
    if (!day) { verify.push({ date, ok: false, reason: '다시 읽은 값에 날짜가 없음' }); continue; }
    for (const [type, rule] of Object.entries(rules || {})) {
      const prods = (day.products || []).filter((p) => p.type === type);
      if (!prods.length) {
        // 대실 탭을 다시 읽지 못했으면 '없다'가 아니라 '확인 못 함'이다.
        if (type === 'dayuse' && dayuseUnread) {
          unknown = true;
          verify.push({ date, type, ok: false, unknown: true, reason: '대실 탭을 다시 읽지 못해 확인하지 못했습니다.' });
        } else {
          // 예전엔 '이 채널에 없는 상품'으로 ok:true 를 돌려줬다 — 확인 없이 성공으로 꾸미는 것이라 바로잡는다.
          verify.push({ date, type, ok: false, reason: '상품 없음(다시 읽은 값에 그 타입이 없음)' });
        }
        continue;
      }
      if (rule.open === false && !prods.every((p) => p.open === false)) verify.push({ date, type, ok: false, reason: '아직 닫히지 않음' });
      else if (rule.open === true && !prods.some((p) => p.open === true)) verify.push({ date, type, ok: false, reason: '아직 열리지 않음' });
      else if (rule.price != null && !prods.some((p) => p.price === rule.price)) verify.push({ date, type, ok: false, reason: '금액 미반영' });
      else if (rule.allotment != null && !prods.some((p) => p.remaining === rule.allotment)) verify.push({ date, type, ok: false, reason: '객실 수 미반영' });
      else verify.push({ date, type, ok: true });
    }
  }
  return { after, verify, unknown };
}

async function apply(page, { dates, rules, allowWrite, month } = {}) {
  if (!allowWrite) return { ok: false, code: 'not_allowed', error: '쓰기 허용(--allow-live)이 없어 실행하지 않았습니다.' };
  const types = Object.keys(rules || {});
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
  const tabs = [];
  if (types.some((t) => t !== 'dayuse')) tabs.push('stay');
  if (types.includes('dayuse')) tabs.push('dayuse');

  const needsNumbers = types.some((t) => rules[t].allotment != null || rules[t].price != null);
  let done = null;
  if (needsNumbers) {
    done = await applyNumbers(page, { rules, types, dates, month: monthOf });
    if (!done.ok) return { ...done, partial: { selected: sel.hits, selectedVia: sel.via } };
  } else {
    done = await applyOpenClose(page, { tabs, open: closes === 0, dates, month: monthOf });
    if (!done.ok) return { ...done, partial: { selected: sel.hits, selectedVia: sel.via } };
  }
  const v = await verify(page, { dates, rules, month: monthOf });
  const allOk = v.verify.length > 0 && v.verify.every((x) => x.ok);
  return {
    ok: true,
    applied: allOk,
    evidence: {
      live: v.after && v.after.ok ? { month: monthOf, days: v.after.days, url: v.after.url, source: 'executor' } : null,
      verification: v.verify,
      steps: { selected: sel.hits, selectedVia: sel.via, tabs, ...done },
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
  isLoggedIn, login, readMonth, apply,
};
