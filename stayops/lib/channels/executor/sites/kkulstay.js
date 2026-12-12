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

const SCRAPE = `(() => {
  const out = [];
  const seen = new Set();
  const push = (el, dateAttr) => {
    if (!el || !__s.isVisible(el)) return;
    const lines = __s.leafLines(el);
    const t = (lines || []).join(' ');
    if (!/잔여|판매|마감|매진/.test(t)) return;
    const key = (dateAttr || '') + '|' + t.slice(0, 80);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ date: dateAttr || null, lines });
  };
  [...document.querySelectorAll('[data-date]')].forEach((el) => push(el, el.getAttribute('data-date')));
  if (!out.length) {
    [...document.querySelectorAll('table td,div,li')].forEach((el) => {
      const t = el.innerText || '';
      if (!/잔여|판매|마감/.test(t)) return;
      const kids = [...el.children].filter((c) => /잔여|판매|마감/.test(c.innerText || ''));
      if (kids.length) return; // 더 안쪽 덩어리만
      push(el, null);
    });
  }
  return { url: location.href, title: document.title, cells: out };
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

async function readMonth(page, { month } = {}) {
  const opened = await openCalendar(page, month);
  if (!opened.ok) return { ok: false, code: opened.code, error: opened.error, url: opened.url };
  const raw = await page.eval(SCRAPE);
  const days = {};
  let count = 0;
  for (const cell of (raw && raw.cells) || []) {
    const dateAttr = cell && typeof cell.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(cell.date) ? cell.date.slice(0, 10) : null;
    const day = dateAttr ? Number(dateAttr.slice(8, 10)) : parsers.dayOf(cell.lines, { month });
    if (!day) continue;
    const date = dateAttr || `${month}-${String(day).padStart(2, '0')}`;
    const products = parsers.parseKkulstayCell(cell.lines);
    if (!products.length) continue;
    if (!days[date]) days[date] = { products: [] };
    days[date].products.push(...products);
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
  return { ok: true, month, days, url: (raw && raw.url) || opened.url, source: 'executor' };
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
async function chooseTab(page, label) {
  const r = await helpers.clickByText(page, [label], { exact: true });
  if (r && r.clicked) {
    try { await page.waitFor('true', { timeoutMs: 1200 }); } catch (_) { /* 무시 */ }
    return true;
  }
  return false;
}

// 객실 수·금액 입력 창(구조 미확정, beta) — 찾으면 채우고, 못 찾으면 needs_check.
async function applyNumbers(page, { rules, types }) {
  const opened = await helpers.clickByText(page, ['객실 설정', '객실설정', '판매 설정', '판매설정', '수량 설정', '객실 수 설정', '수정'], { exact: false });
  if (!opened || !opened.clicked) {
    return {
      ok: false, code: 'needs_check',
      error: `꿀스테이에서 객실 수·금액을 넣는 창을 찾지 못했습니다(${helpers.evidenceLine(await helpers.evidence(page))}).`,
      hint: '달력에서 날짜를 고른 뒤 열리는 설정 창 이름을 알려 주시면 셀렉터를 맞춰 바로 켜겠습니다.',
    };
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
  return { ok: true, changes, used: opened.label };
}

// 열기/닫기 — 탭(숙박/대실)을 고르고 그 탭의 날짜를 고른 뒤 [숙박 마감]/[숙박 판매] 버튼.
// 탭을 바꾸면 달력이 다시 그려지므로, 날짜 선택은 탭마다 새로 한다.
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
    const clicked = await helpers.clickByText(page, labels);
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
      if (!prods.length) { verify.push({ date, type, ok: true, reason: '이 채널에 없는 상품(적용 대상 아님)' }); continue; }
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
    done = await applyNumbers(page, { rules, types });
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
