// StayOps — 여기어때(ad.goodchoice.kr) 실제 실행 어댑터.
//
// 확인한 화면(2026-12-12, 대구 동성로 해밀스테이):
//   예약캘린더  https://ad.goodchoice.kr/reservation/calendar/stay/2026-12
//   달력 한 칸에 객실(미니룸·디럭스·디럭스(도보전용))별로
//     상태(판매/마감/매진/준비중) · 판매(예약) 수 · 잔여 · 금액 이 모두 적혀 있다.
//   아래쪽에 [판매] [준비중] [마감] [전체선택/해제] [판매설정] 버튼이 있고,
//   날짜 칸을 골라 누르면 그 날짜들에 적용된다.
//
// 2026-12-12 haemil 로그인 테스트에서 잡은 것(고침):
//   로그인 화면 https://ad.goodchoice.kr/login 에는 숨은 ‘휴대폰 인증’ 폼(input#phone_number, display:none)이 먼저 있어
//   예전 셀렉터(input[type="text"])가 그 숨은 칸을 골라 아이디가 비었다("아이디를 입력해주세요.").
//   실제 칸은 <input name="uid" placeholder="아이디를 입력해주세요"> — login-form.js 가 보이는 칸만 고른다.
'use strict';
const parsers = require('../parsers');
const helpers = require('./helpers');

const BASE = 'https://ad.goodchoice.kr';
const CAPABILITIES = { read: true, open: true, close: true, price: 'beta', allotment: 'beta', dayuse: false, multiDate: true };

// 달력에서 '잔여/판매/마감' 이 적힌 칸의 글자 줄만 뽑는다.
const SCRAPE = `(() => {
  const out = [];
  document.querySelectorAll('table td').forEach((td) => {
    const t = td.innerText || '';
    if (!/잔여|판매|마감|매진|준비중/.test(t)) return;
    out.push(window.__s.leafLines(td));
  });
  return { url: location.href, title: document.title, cells: out };
})()`;

const LOGIN_CHECK = `(() => {
  const t = (document.body ? document.body.innerText : '') || '';
  const hasPw = !!document.querySelector('input[type="password"]');
  const onLogin = /\\/login/.test(location.pathname);
  const venue = t.includes('동성로 해밀스테이') || t.includes('예약캘린더');
  return { url: location.href, hasPw, onLogin, venue };
})()`;

function calendarUrl(month) { return `${BASE}/reservation/calendar/stay/${month}`; }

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

// 한 달치 현황 읽기
async function readMonth(page, { month } = {}) {
  const url = calendarUrl(month);
  await page.goto(url, { settleMs: 1500 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason, url: page.url ? await page.url() : url };
  const raw = await page.eval(SCRAPE);
  const days = {};
  let parsedCells = 0;
  for (const cell of (raw.cells || [])) {
    const day = parsers.dayOf(cell, { month });
    if (!day) continue;
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const products = parsers.parseYeogiCell(cell);
    if (products.length === 0) continue;
    parsedCells += 1;
    days[date] = { products };
  }
  if (parsedCells === 0) {
    return {
      ok: false, code: 'ui_changed',
      error: '달력에서 객실 판매 상태를 읽지 못했습니다(화면 구조 변경 의심).',
      detail: String((raw && raw.title) || '') + ' / cells=' + ((raw && raw.cells && raw.cells.length) || 0),
      url: raw.url,
    };
  }
  return { ok: true, month, days, url: raw.url || url, source: 'executor' };
}

// 날짜 칸 고르기 — data-date 속성 → 달력 칸 첫 숫자 순으로 시도(공통 도우미).
async function selectDates(page, dates, month) {
  for (const d of dates) {
    if (!String(d).startsWith(month)) return { ok: false, reason: `${d}는 ${month} 달력이 아닙니다(한 달 단위로만 선택).` };
  }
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

// 열기/닫기 — 아래쪽 [판매]/[마감] 버튼(선택한 날짜 전체 적용)
async function applyOpenClose(page, { dates, open }) {
  const month = String(dates[0]).slice(0, 7);
  await page.goto(calendarUrl(month), { settleMs: 1500 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason };
  const sel = await selectDates(page, dates, month);
  if (!sel.ok) return { ok: false, code: 'select_failed', error: sel.reason || '달력에서 날짜를 선택하지 못했습니다.' };
  const label = open ? '판매' : '마감';
  const clicked = await helpers.clickByText(page, [label]);
  if (!clicked.clicked) {
    return { ok: false, code: 'ui_changed', error: `달력 아래 '${label}' 버튼을 찾지 못했습니다(보이는 버튼: ${(clicked.labels || []).join(' / ').slice(0, 200)}).` };
  }
  await page.waitFor('true', { timeoutMs: 1200 });
  const confirmed = await confirmDialog(page);
  await page.waitFor('true', { timeoutMs: 2500 });
  return { ok: true, usedButton: clicked.label || label, confirmed, selected: sel.hits, selectedVia: sel.via };
}

// 금액·객실 수 — 날짜 선택 후 [판매설정] 창에서 객실별로 바꾼다. (beta)
async function applySettings(page, { dates, rules }) {
  const month = String(dates[0]).slice(0, 7);
  await page.goto(calendarUrl(month), { settleMs: 1500 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason };
  const sel = await selectDates(page, dates, month);
  if (!sel.ok) return { ok: false, code: 'select_failed', error: sel.reason || '달력에서 날짜를 선택하지 못했습니다.' };
  const opened = await helpers.clickByText(page, ['판매설정']);
  if (!opened.clicked) {
    return { ok: false, code: 'ui_changed', error: `판매설정 버튼을 찾지 못했습니다(보이는 버튼: ${(opened.labels || []).join(' / ').slice(0, 200)}).` };
  }
  await page.waitFor('!!__s.dialog()', { timeoutMs: 8000, label: '판매설정 창' });
  const filled = await page.eval(`(() => {
    const rules = ${JSON.stringify(rules)};
    const names = { deluxe: ['디럭스'], mini: ['미니룸'], dayuse: ['대실'] };
    const scope = __s.dialog() || document.body;
    const changes = [];
    for (const [type, rule] of Object.entries(rules)) {
      const aliases = names[type] || [];
      // 객실 이름이 적힌 행을 찾는다
      const row = [...scope.querySelectorAll('tr, li, div')].find((el) => {
        const t = __s.textOf(el);
        if (!aliases.some((a) => t.includes(a))) return false;
        return el.querySelector('input');
      });
      if (!row) continue;
      const inputs = [...row.querySelectorAll('input')].filter(__s.isVisible);
      if (rule.price != null && inputs[0]) { __s.setValue(inputs[0], rule.price); changes.push(type + ':price=' + rule.price); }
      if (rule.allotment != null && inputs[1]) { __s.setValue(inputs[1], rule.allotment); changes.push(type + ':allotment=' + rule.allotment); }
      if (rule.open === false) {
        const cb = [...row.querySelectorAll('input[type="checkbox"]')].find((c) => !c.checked);
        if (cb) { __s.clickEl(cb); changes.push(type + ':close'); }
      } else if (rule.open === true) {
        const cb = [...row.querySelectorAll('input[type="checkbox"]')].find((c) => c.checked);
        if (cb) { __s.clickEl(cb); changes.push(type + ':open'); }
      }
    }
    return changes;
  })()`);
  if (!Array.isArray(filled) || filled.length === 0) {
    await page.eval(`(() => { const d = __s.dialog(); if (d) { const b = [...d.querySelectorAll('button')].filter(__s.isVisible).find((x) => /^(취소|닫기)$/.test(__s.textOf(x))); if (b) __s.clickEl(b); } return true; })()`);
    return { ok: false, code: 'ui_changed', error: '판매설정 창에서 객실별 입력칸을 찾지 못했습니다(화면 구조 변경 의심).' };
  }
  const saved = await page.eval(`(() => {
    const scope = __s.dialog() || document.body;
    const b = [...scope.querySelectorAll('button')].filter(__s.isVisible).find((x) => /^(적용|저장|확인)$/.test(__s.textOf(x)));
    return b ? __s.clickEl(b) : false;
  })()`);
  if (!saved) return { ok: false, code: 'ui_changed', error: '판매설정 저장 버튼을 찾지 못했습니다.' };
  await confirmDialog(page);
  return { ok: true, usedSettings: true, changes: filled, selected: sel.hits, selectedVia: sel.via };
}

// 작업 실행 — 반드시 '실행 후 다시 읽어' 확인한다.
async function apply(page, { dates, rules, allowWrite }) {
  if (!allowWrite) return { ok: false, code: 'not_allowed', error: '쓰기 허용(--allow-live)이 없어 실행하지 않았습니다.' };
  const types = Object.keys(rules || {});
  if (types.length === 0) return { ok: false, code: 'no_rules', error: '바꿀 항목이 없습니다.' };
  const needsSettings = types.some((t) => rules[t].price != null || rules[t].allotment != null);
  const opens = types.filter((t) => rules[t].open === true).length;
  const closes = types.filter((t) => rules[t].open === false).length;
  if (!needsSettings && opens > 0 && closes > 0) {
    return { ok: false, code: 'unsupported_mix', error: '여기어때는 한 번에 열기와 닫기를 섞어 적용할 수 없습니다(타입별로 나눠 실행).' };
  }
  const done = needsSettings ? await applySettings(page, { dates, rules }) : await applyOpenClose(page, { dates, open: closes > 0 ? false : true });
  if (!done.ok) return done;
  // 실행 후 재조회로 확인 — 사이트가 실제로 바뀐 경우에만 applied:true
  const month = String(dates[0]).slice(0, 7);
  const after = await readMonth(page, { month });
  const verify = [];
  if (after.ok) {
    for (const date of dates) {
      const day = after.days[date];
      if (!day) { verify.push({ date, ok: false, reason: '다시 읽은 값에 날짜가 없음' }); continue; }
      for (const type of types) {
        const rule = rules[type];
        const prods = (day.products || []).filter((p) => p.type === type);
        if (!prods.length) { verify.push({ date, type, ok: false, reason: '상품 없음' }); continue; }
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
      steps: done,
      note: allOk ? '실행 후 재조회에서 변경이 확인되었습니다.' : '실행했지만 재조회에서 확인되지 않았습니다 — 파트너센터에서 눈으로 확인해 주세요.',
    },
  };
}

module.exports = {
  id: 'yeogi', name: '여기어때', kind: 'ota',
  partnerUrl: calendarUrl('2026-12'),
  loginUrl: `${BASE}/login`,
  capabilities: CAPABILITIES,
  calendarUrl, isLoggedIn, login, readMonth, apply,
};
