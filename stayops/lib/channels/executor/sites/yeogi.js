// StayOps — 여기어때(ad.goodchoice.kr) 실제 실행 어댑터.
//
// 확인한 화면(2026-12-12~13, 대구 동성로 해밀스테이):
//   예약캘린더  https://ad.goodchoice.kr/reservation/calendar/stay/2026-12
//     위쪽에 **[숙박] [대실]** 탭, 그 아래 객실 필터(미니룸·디럭스·디럭스(도보전용)).
//     달력 한 칸에 객실별로 상태(판매/마감/매진/준비중) · 판매(예약) 수 · 잔여 · 금액.
//     아래쪽에 [판매] [준비중] [마감] [전체선택/해제] [판매설정] 버튼 —
//     날짜 칸을 골라 누르면 그 날짜들에 적용된다.
//   판매설정 창(2026-12-12 캡처 `stayops-shots/마감-20261212/02b-여기어때-12-12-마감전.png`):
//     표 머리  객실명/상태 | 잔여객실수 | 판매가/입금가 | 입실/퇴실시간 | 마감
//     각 줄    객실 이름 + 상태배지 / `1개` 수량칸(+/-) / 판매가 입력칸 + 입금가 글자 /
//              시간 select / 마감 체크박스,  아래 [초기화] [적용]
//     → 수량칸이 **판매가보다 앞**이다(예전 코드는 첫 칸을 금액으로 봤다 — 바로잡음).
//
// 2026-12-13 (대실):
//   대실 탭도 같은 달력 틀이다. 탭을 열면 그 탭의 [판매]/[마감] 이 그 탭 상품에 적용된다.
//   탭을 잘못 열어 놓고 [마감]을 누르면 **숙박까지 닫히는 사고**가 나므로,
//   대실 탭에서 쓰기 전에는 '대실 탭이 열렸다'는 증거(주소의 /dayuse, 활성 탭 표시,
//   또는 칸 글자에서 '익일'(숙박 시간)이 사라짐)를 반드시 확인하고, 확인 못 하면 멈춘다.
//
// 2026-12-12 haemil 로그인 테스트에서 잡은 것(고침):
//   로그인 화면 https://ad.goodchoice.kr/login 에는 숨은 ‘휴대폰 인증’ 폼(input#phone_number, display:none)이 먼저 있어
//   예전 셀렉터(input[type="text"])가 그 숨은 칸을 골라 아이디가 비었다("아이디를 입력해주세요.").
//   실제 칸은 <input name="uid" placeholder="아이디를 입력해주세요"> — login-form.js 가 보이는 칸만 고른다.
'use strict';
const parsers = require('../parsers');
const helpers = require('./helpers');

const BASE = 'https://ad.goodchoice.kr';
const TAB_LABEL = { stay: '숙박', dayuse: '대실' };
const CAPABILITIES = { read: true, open: true, close: true, price: 'beta', allotment: 'beta', dayuse: true, multiDate: true };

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

// 화면 지문 — 탭을 바꿨는지 판단하는 데 쓴다.
//  sig: 달력 칸 글자(바뀌면 다른 화면), overnight: 숙박 상품의 '익일' 표시가 있는지
//  (숙박 탭에서만 참, 대실 탭에서는 거짓 — 대실은 당일 시간제라 '익일'이 없다),
//  tabs: 숙박/대실 탭 요소의 활성 표시(aria-selected·클래스).
const FINGERPRINT = `(() => {
  const tds = [...document.querySelectorAll('table td')].filter(__s.isVisible);
  const text = tds.map((td) => (td.innerText || '').replace(/\\s+/g, ' ').trim()).filter(Boolean).join('|');
  const ACTIVE = /(^|[\\s_-])(active|on|sel|selected|curr|current)($|[\\s_-])/i;
  const tabs = [...document.querySelectorAll('button,a,[role="tab"],[role="button"],li,label,span,div')]
    .filter((el) => __s.isVisible(el) && /^(숙박|대실)$/.test(__s.textOf(el)))
    .map((el) => {
      const cls = String(el.className || '');
      const aria = el.getAttribute('aria-selected');
      return { text: __s.textOf(el), active: aria === 'true' || ACTIVE.test(' ' + cls + ' ') };
    });
  return { url: location.href, cells: tds.length, len: text.length, sig: text.slice(0, 900), overnight: /익일/.test(text), tabs };
})()`;

function calendarUrl(month, tab) {
  return `${BASE}/reservation/calendar/${tab === 'dayuse' ? 'dayuse' : 'stay'}/${month}`;
}

function tabOfType(type) { return type === 'dayuse' ? 'dayuse' : 'stay'; }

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

// 달력 위에 뜨는 안내창(공휴일·연휴 특정일 안내 등)을 닫는다 — 판매설정 창은 건드리지 않는다.
async function dismissPopups(page) {
  try {
    await page.eval(`(() => {
      const d = __s.dialog();
      if (!d) return false;
      if (/판매설정|객실명/.test(__s.textOf(d))) return false; // 판매설정 창은 그대로
      const b = [...d.querySelectorAll('button,[role="button"],a')].filter(__s.isVisible)
        .find((x) => /^(닫기|확인|오늘 하루 보지 않기|다음 특정일까지 보지 않기)$/.test(__s.textOf(x)));
      return b ? __s.clickEl(b) : false;
    })()`);
  } catch (_) { /* 창이 없으면 그냥 넘어간다 */ }
}

// 숙박/대실 탭 — 글자 '대실'을 누르고, 정말 그 탭이 열렸는지 확인한다.
// 주소(/dayuse)·활성 탭 표시·'익일' 사라짐 중 하나라도 있어야 인정한다(아니면 멈춤).
async function switchTab(page, tab) {
  if (tab !== 'dayuse') return { ok: true, via: 'url' };
  const before = await page.eval(FINGERPRINT);
  if (before && /\/calendar\/dayuse\b/.test(String(before.url || ''))) return { ok: true, via: 'url', url: before.url };
  const clicked = await page.eval(`(() => {
    const cands = [...document.querySelectorAll('button,a,[role="tab"],[role="button"],li,label,span')]
      .filter((el) => __s.isVisible(el) && __s.textOf(el) === '대실');
    if (!cands.length) return { clicked: false, found: 0 };
    // 탭처럼 생긴 것 우선(role=tab, 클래스에 tab, 부모가 탭 묶음) — 달력 칸 글자를 누르지 않게
    const tabby = cands.filter((el) => {
      const own = String(el.className || '') + ' ' + String(el.getAttribute('role') || '');
      const parent = el.parentElement ? String(el.parentElement.className || '') : '';
      return /tab/i.test(own) || /tab/i.test(parent);
    });
    const pick = tabby[0] || cands[0];
    __s.clickEl(pick);
    return { clicked: true, matched: tabby.length, cls: String(pick.className || '').slice(0, 80) };
  })()`);
  if (!clicked || !clicked.clicked) return { ok: false, code: 'tab_not_found', detail: clicked || null };
  try { await page.waitFor('true', { timeoutMs: 1500 }); } catch (_) { /* 아래 지문으로 판단 */ }
  const after = await page.eval(FINGERPRINT);
  const checks = [];
  if (after && /\/calendar\/dayuse\b/.test(String(after.url || ''))) checks.push('url');
  if (after && (after.tabs || []).some((t) => t.text === '대실' && t.active)) checks.push('tab-active');
  if (before && after && before.overnight === true && after.overnight === false) checks.push('dayuse-times');
  if (checks.length) return { ok: true, via: checks[0], checks, url: after && after.url };
  return {
    ok: false, code: 'tab_not_confirmed',
    detail: { url: after && after.url, overnight: after && after.overnight, cells: after && after.cells },
  };
}

// 탭 하나 열기 — 주소로 바로 → 안 되면 숙박 달력에서 탭 글자를 눌러 옮긴다.
async function openTab(page, month, tab) {
  await page.goto(calendarUrl(month, tab), { settleMs: tab === 'dayuse' ? 1800 : 1500 });
  let login = await isLoggedIn(page);
  if (!login.ok) {
    // 대실 주소가 없거나(404) 화면이 안 뜨면 숙박 달력으로 돌아가 탭으로 연다.
    await page.goto(calendarUrl(month, 'stay'), { settleMs: 1500 });
    login = await isLoggedIn(page);
    if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason, url: login.url };
    await dismissPopups(page);
    if (tab !== 'dayuse') return { ok: true, url: login.url, via: 'url' };
    const sw = await switchTab(page, 'dayuse');
    if (!sw.ok) {
      return {
        ok: false, code: sw.code || 'tab_not_confirmed',
        error: sw.code === 'tab_not_found'
          ? '여기어때 달력 위의 [대실] 탭을 찾지 못했습니다.'
          : '여기어때 [대실] 탭이 열렸는지 확인하지 못했습니다(숙박을 잘못 닫지 않으려고 멈췄습니다).',
        detail: sw.detail || null,
      };
    }
    return { ok: true, url: sw.url, via: sw.via, checks: sw.checks };
  }
  await dismissPopups(page);
  if (tab !== 'dayuse') return { ok: true, url: login.url, via: 'url' };
  if (/\/calendar\/dayuse\b/.test(String(login.url || ''))) {
    const probe = await page.eval(SCRAPE);
    if (probe && (probe.cells || []).length) return { ok: true, url: probe.url || login.url, via: 'url' };
  }
  // 대실 주소가 숙박 화면으로 되돌아온 경우 — 탭 글자로 옮긴다.
  const sw = await switchTab(page, 'dayuse');
  if (!sw.ok) {
    return {
      ok: false, code: sw.code || 'tab_not_confirmed',
      error: sw.code === 'tab_not_found'
        ? '여기어때 달력 위의 [대실] 탭을 찾지 못했습니다.'
        : '여기어때 [대실] 탭이 열렸는지 확인하지 못했습니다(숙박을 잘못 닫지 않으려고 멈췄습니다).',
      detail: sw.detail || null,
    };
  }
  return { ok: true, url: sw.url, via: sw.via, checks: sw.checks };
}

// 탭 하나 읽기 — 숙박 탭은 이름대로 타입을 정하고, 대실 탭은 모두 대실로 묶는다.
async function readTab(page, month, tab) {
  const opened = await openTab(page, month, tab);
  if (!opened.ok) return { ok: false, code: opened.code, error: opened.error, detail: opened.detail || null, url: opened.url };
  const raw = await page.eval(SCRAPE);
  const days = {};
  let parsedCells = 0;
  for (const cell of (raw && raw.cells) || []) {
    const day = parsers.dayOf(cell, { month });
    if (!day) continue;
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const products = tab === 'dayuse'
      ? parsers.parseYeogiCell(cell, { defaultType: 'dayuse' }).map((p) => ({ ...p, name: /대실/.test(p.name) ? p.name : `${p.name} (대실)` }))
      : parsers.parseYeogiCell(cell);
    if (products.length === 0) continue;
    parsedCells += 1;
    if (!days[date]) days[date] = { products: [] };
    for (const p of products) days[date].products.push(p);
  }
  return {
    ok: true, tab, month, days, via: opened.via, url: (raw && raw.url) || opened.url,
    cells: ((raw && raw.cells) || []).length, parsedCells,
  };
}

// 한 달치 현황 읽기 — 숙박 탭을 먼저(실패하면 오류), 대실 탭은 이어서(실패해도 숙박 값은 살린다).
async function readMonth(page, { month } = {}) {
  const stay = await readTab(page, month, 'stay');
  if (!stay.ok) {
    return { ok: false, code: stay.code || 'read_failed', error: stay.error || '읽기 실패', detail: stay.detail || null, url: stay.url };
  }
  if (stay.parsedCells === 0) {
    return {
      ok: false, code: 'ui_changed',
      error: '달력에서 객실 판매 상태를 읽지 못했습니다(화면 구조 변경 의심).',
      detail: `cells=${stay.cells || 0}`, url: stay.url,
    };
  }
  const days = stay.days;
  const dayuse = await readTab(page, month, 'dayuse');
  if (dayuse.ok) {
    for (const [date, day] of Object.entries(dayuse.days || {})) {
      if (!days[date]) days[date] = { products: [] };
      days[date].products.push(...day.products);
    }
  }
  return {
    ok: true, month, days, url: stay.url, source: 'executor',
    // 대실 탭을 읽었는지 함께 남긴다 — 못 읽었으면 화면은 대실을 '—'로 두고,
    // 실행 결과의 확인(verification)도 '확인 못 함'으로 남긴다(거짓 성공 없음).
    dayuse: dayuse.ok
      ? { ok: true, via: dayuse.via, days: Object.keys(dayuse.days || {}).length }
      : { ok: false, code: dayuse.code || 'dayuse_read_failed', reason: dayuse.error || null, detail: dayuse.detail || null },
  };
}

// 날짜 칸 고르기 — data-date 속성 → 달력 칸 첫 숫자 순으로 시도(공통 도우미).
async function selectDates(page, dates, month, { tab } = {}) {
  for (const d of dates) {
    if (!String(d).startsWith(month)) return { ok: false, hits: [], reason: `${d}는 ${month} 달력이 아닙니다(한 달 단위로만 선택).` };
  }
  let sel = await helpers.selectDays(page, dates, month, { requireText: '잔여|판매|마감|매진|준비중' });
  let via = sel.via;
  if (!sel.ok) {
    // 대실 탭은 칸 글자가 다를 수 있다 — 날짜 숫자만으로 한 번 더 고른다.
    sel = await helpers.selectDays(page, dates, month);
    via = sel.ok ? `${sel.via}-loose` : 'none';
  }
  return {
    ok: sel.ok, hits: sel.hits, via,
    reason: sel.ok ? null : `${month} ${TAB_LABEL[tab || 'stay']} 달력에서 날짜 칸을 찾지 못했습니다(화면 구조 변경 의심).`,
  };
}

async function confirmDialog(page) {
  const clicked = await page.eval(`(() => {
    const d = __s.dialog();
    const scope = d || document.body;
    if (d && /판매설정|객실명/.test(__s.textOf(d))) return false; // 판매설정 창을 확인창으로 오인하지 않는다
    const btn = [...scope.querySelectorAll('button')].filter(__s.isVisible)
      .find((b) => /^(확인|적용|저장|예|네)$/.test(__s.textOf(b)));
    return btn ? __s.clickEl(btn) : false;
  })()`);
  return Boolean(clicked);
}

// 열기/닫기 — 그 탭의 아래쪽 [판매]/[마감] 버튼(선택한 날짜 전체 적용)
async function applyOpenClose(page, { tab, open }) {
  const label = open ? '판매' : '마감';
  const labels = tab === 'dayuse'
    ? [`대실 ${label}`, `대실${label}`, label]
    : [label];
  let clicked = await helpers.clickByText(page, labels, { exact: true, avoid: ['설정', '준비중', '이력'] });
  if (!clicked || !clicked.clicked) clicked = await helpers.clickByText(page, labels, { avoid: ['설정', '준비중', '이력'] });
  if (!clicked || !clicked.clicked) {
    return {
      ok: false, code: 'ui_changed',
      error: `여기어때 ${TAB_LABEL[tab]} 달력의 [${label}] 버튼을 찾지 못했습니다(보이는 버튼: ${(clicked && clicked.labels || []).join(' / ').slice(0, 200)}).`,
    };
  }
  try { await page.waitFor('true', { timeoutMs: 1200 }); } catch (_) { /* 무시 */ }
  const confirmed = await confirmDialog(page);
  try { await page.waitFor('true', { timeoutMs: 2500 }); } catch (_) { /* 무시 */ }
  return { ok: true, usedButton: clicked.label || label, confirmed };
}

// 판매설정 창의 줄(객실 한 줄) 찾기 규칙 — 수집·입력 두 스크립트가 같은 규칙을 쓰도록 한 곳에 둔다.
//   · 객실 이름(미니룸/디럭스/대실…)이 **한 종류만** 들어 있고 입력칸이 있는 가장 안쪽 덩어리 = 한 줄.
//     (여러 줄을 감싼 컨테이너는 이름이 2종 이상이라 빠진다 — 디럭스 줄에 미니룸 값을 넣는 사고 방지)
const ROW_COLLECT = `
    const NAME = /(미니룸|디럭스|대실|스탠다드|트윈|더블)/g;
    const cands = [...scope.querySelectorAll('tr,li,div,section')].filter((el) => {
      if (!__s.isVisible(el)) return false;
      const t = __s.textOf(el);
      if (!t || t.length > 320) return false;
      if (new Set(t.match(NAME) || []).size !== 1) return false;
      return [...el.querySelectorAll('input')].some((i) => __s.isVisible(i) && !/^(hidden|radio|checkbox)$/.test(String(i.type || '')));
    });
    const rows = cands.filter((el) => !cands.some((o) => o !== el && el.contains(o)));
    const valueInputs = (el) => [...el.querySelectorAll('input')]
      .filter((i) => __s.isVisible(i) && !/^(hidden|radio|checkbox)$/.test(String(i.type || '')));
`;

// 판매설정 창의 줄·칸을 읽어 온다(값을 넣지는 않는다 — 계획은 Node 쪽 planPanelFill 이 만든다).
const COLLECT_PANEL = `(() => {
  const scope = __s.dialog() || document.body;
  ${ROW_COLLECT}
  return {
    rows: rows.map((el) => {
      const inputs = valueInputs(el);
      const cb = [...el.querySelectorAll('input[type="checkbox"]')].filter((i) => __s.isVisible(i))[0] || null;
      return {
        text: __s.textOf(el).slice(0, 120),
        inputs: inputs.map((i) => ({
          value: String(i.value || ''),
          type: String(i.type || 'text'),
          unit: __s.textOf(i.nextElementSibling || null).slice(0, 6),
          near: __s.textOf(i.parentElement || null).slice(0, 24),
        })),
        check: { present: Boolean(cb), checked: cb ? Boolean(cb.checked) : null },
      };
    }),
  };
})()`;

// 계획(plan)대로 입력칸을 채운다 — 줄·칸은 수집할 때와 같은 순서로 다시 찾는다.
function applyPanelPlan(page, plan) {
  return page.eval(`(() => {
    const plan = ${JSON.stringify(plan)};
    const scope = __s.dialog() || document.body;
    ${ROW_COLLECT}
    const done = [];
    for (const step of plan) {
      const el = rows[step.row];
      if (!el) { done.push({ what: step.what, ok: false, why: 'row-missing' }); continue; }
      if (step.check != null) {
        const cb = [...el.querySelectorAll('input[type="checkbox"]')].filter((i) => __s.isVisible(i))[0];
        if (!cb) { done.push({ what: step.what, ok: false, why: 'checkbox-missing' }); continue; }
        if (Boolean(cb.checked) !== Boolean(step.check)) __s.clickEl(cb);
        done.push({ what: step.what, ok: true });
        continue;
      }
      const inp = valueInputs(el)[step.input];
      if (!inp) { done.push({ what: step.what, ok: false, why: 'input-missing' }); continue; }
      __s.setValue(inp, step.value);
      done.push({ what: step.what, ok: true });
    }
    return done;
  })()`);
}

// 수량칸인가 — 실서버 판매설정의 수량칸은 값이 '1개' 이고 옆에 '개'가 붙는다.
function isCountInput(inp) {
  const v = String((inp && inp.value) || '');
  if (/개\s*$/.test(v)) return true;
  if (String((inp && inp.type) || '') === 'number') return true;
  if (/^개/.test(String((inp && inp.unit) || ''))) return true;
  return /개/.test(String((inp && inp.near) || ''));
}
function looksPrice(inp) { return /[\d,]{4,}/.test(String((inp && inp.value) || '')); }

// 순수 계산 — 판매설정 창에서 '어느 줄의 몇 번째 칸'에 무슨 값을 넣을지 정한다.
//   tab/rules/typeList + COLLECT_PANEL 결과(rows)만 있으면 되므로 Node 단위 테스트로 확인한다.
//   · 숙박 탭: 디럭스 줄·미니룸 줄 각각에 그 타입의 값을 넣는다.
//   · 대실 탭: 화면에 있는 대실 상품 줄(미니룸·디럭스) **모두**에 같은 값을 넣는다.
//   · 수량칸이 판매가칸보다 앞이다(실서버 캡처) — 값/'개' 표시로 수량칸을 먼저 집어낸다.
function planPanelFill({ rows, rules, typeList, tab } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const types = Array.isArray(typeList) ? typeList : Object.keys(rules || {});
  const plan = [];
  const missing = [];
  const rowsFor = (type) => {
    const idx = list.map((r, i) => ({ r, i }));
    if (tab === 'dayuse' || type === 'dayuse') {
      const want = ['미니룸', '디럭스'];
      return idx.filter(({ r }) => want.some((n) => String((r && r.text) || '').includes(n)));
    }
    const names = { deluxe: ['디럭스'], mini: ['미니룸'] }[type] || [];
    for (const name of names) {
      const hit = idx.filter(({ r }) => String((r && r.text) || '').includes(name));
      if (hit.length) return [hit[0]];
    }
    return [];
  };
  for (const type of types) {
    const rule = (rules && rules[type]) || {};
    const picked = rowsFor(type);
    if (!picked.length) { missing.push(type); continue; }
    for (const { r, i } of picked) {
      const inputs = (r && Array.isArray(r.inputs)) ? r.inputs : [];
      if (!inputs.length) { missing.push(type); continue; }
      let countIdx = inputs.findIndex((x) => isCountInput(x));
      if (countIdx < 0) countIdx = 0;
      if (rule.allotment != null) plan.push({ what: `${type}:allotment`, row: i, input: countIdx, value: String(rule.allotment) });
      if (rule.price != null) {
        let priceIdx = inputs.findIndex((x, k) => k !== countIdx && looksPrice(x));
        if (priceIdx < 0) priceIdx = inputs.findIndex((x, k) => k !== countIdx);
        if (priceIdx >= 0) plan.push({ what: `${type}:price`, row: i, input: priceIdx, value: String(rule.price) });
      }
      if (rule.open === true || rule.open === false) {
        const check = r && r.check;
        if (check && check.present) {
          const wantClosed = rule.open === false;
          if (Boolean(check.checked) !== wantClosed) plan.push({ what: `${type}:${wantClosed ? 'close' : 'open'}`, row: i, check: wantClosed });
        }
      }
    }
  }
  return { plan, missing, rows: list.length };
}

// 금액·객실 수 — 날짜 선택 후 [판매설정] 창에서 객실별로 바꾼다. (beta)
//   계획(planPanelFill)을 Node 에서 만들어 그대로 입력한다 — 창 구조가 바뀌면 계획이 비고
//   changes 가 없어 ui_changed 로 멈춘다(반쯤 바꾼 채로 두지 않는다).
async function applySettings(page, { tab, rules, typeList }) {
  const labels = tab === 'dayuse' ? ['대실 판매설정', '판매설정'] : ['숙박 판매설정', '판매설정'];
  const opened = await helpers.clickByText(page, labels, { avoid: ['이력'] });
  if (!opened || !opened.clicked) {
    return {
      ok: false, code: 'ui_changed',
      error: `${TAB_LABEL[tab]} [판매설정] 버튼을 찾지 못했습니다(보이는 버튼: ${(opened && opened.labels || []).join(' / ').slice(0, 200)}).`,
    };
  }
  try { await page.waitFor('!!__s.dialog()', { timeoutMs: 8000, label: '판매설정 창' }); } catch (_) { /* 창 클래스가 다를 수 있다 — 아래 수집이 판단 */ }
  const closePanel = `(() => { const d = __s.dialog(); if (d) { const b = [...d.querySelectorAll('button')].filter(__s.isVisible).find((x) => /^(취소|닫기)$/.test(__s.textOf(x))); if (b) __s.clickEl(b); } return true; })()`;
  const collected = await page.eval(COLLECT_PANEL);
  const found = (collected && Array.isArray(collected.rows)) ? collected.rows : [];
  const { plan, missing } = planPanelFill({ rows: found, rules, typeList, tab });
  if (!plan.length) {
    await page.eval(closePanel); // 못 채웠으면 창을 닫아 둔다
    return {
      ok: false, code: 'ui_changed',
      error: `${TAB_LABEL[tab]} 판매설정 창에서 객실별 입력칸을 찾지 못했습니다(화면 구조 변경 의심).`,
      detail: { rows: found.length, missing },
    };
  }
  const done = await applyPanelPlan(page, plan);
  const changes = (done || []).filter((x) => x && x.ok).map((x) => x.what);
  const failed = (done || []).filter((x) => x && !x.ok);
  if (!changes.length) {
    await page.eval(closePanel);
    return {
      ok: false, code: 'ui_changed',
      error: `${TAB_LABEL[tab]} 판매설정 창의 입력칸에 값을 넣지 못했습니다.`,
      detail: { rows: found.length, plan, failed },
    };
  }
  const saved = await page.eval(`(() => {
    const scope = __s.dialog() || document.body;
    const b = [...scope.querySelectorAll('button')].filter(__s.isVisible)
      .find((x) => /^(적용|저장|확인)$/.test(__s.textOf(x)));
    return b ? __s.clickEl(b) : false;
  })()`);
  if (!saved) return { ok: false, code: 'ui_changed', error: `${TAB_LABEL[tab]} 판매설정 저장([적용]) 버튼을 찾지 못했습니다.` };
  try { await page.waitFor('true', { timeoutMs: 1500 }); } catch (_) { /* 무시 */ }
  const confirmed = await confirmDialog(page);
  try { await page.waitFor('true', { timeoutMs: 2500 }); } catch (_) { /* 무시 */ }
  return { ok: true, usedSettings: true, changes, failed, missing, confirmed };
}

// 한 탭 몫 실행 — 탭 열기 → 날짜 고르기 → (수량·금액) 또는 (판매/마감).
async function applyTab(page, { dates, month, tab, rules, typeList }) {
  const opened = await openTab(page, month, tab);
  if (!opened.ok) {
    return {
      ok: false, code: opened.code || 'ui_changed',
      error: `${TAB_LABEL[tab]} 탭을 열지 못했습니다 — ${opened.error || ''}`.trim(),
      detail: opened.detail || null,
    };
  }
  const sel = await selectDates(page, dates, month, { tab });
  if (!sel.ok) return { ok: false, code: 'select_failed', error: sel.reason || `${TAB_LABEL[tab]} 달력에서 날짜를 선택하지 못했습니다.` };
  const needsSettings = typeList.some((t) => rules[t].price != null || rules[t].allotment != null);
  const done = needsSettings
    ? await applySettings(page, { tab, rules, typeList })
    : await applyOpenClose(page, { tab, open: typeList.every((t) => rules[t].open !== false) });
  if (!done.ok) return { ...done, selected: sel.hits, selectedVia: sel.via };
  return { ...done, tab, selected: sel.hits, selectedVia: sel.via, openedVia: opened.via };
}

// 작업 실행 — 반드시 '실행 후 다시 읽어' 확인한다.
async function apply(page, { dates, rules, allowWrite, month } = {}) {
  if (!allowWrite) return { ok: false, code: 'not_allowed', error: '쓰기 허용(--allow-live)이 없어 실행하지 않았습니다.' };
  const types = Object.keys(rules || {});
  if (types.length === 0) return { ok: false, code: 'no_rules', error: '바꿀 항목이 없습니다.' };
  const monthOf = month || String(dates[0]).slice(0, 7);

  // 탭별로 나눈다 — 숙박 탭: 디럭스·미니룸 / 대실 탭: 대실.
  const groups = { stay: {}, dayuse: {} };
  for (const type of types) groups[tabOfType(type)][type] = rules[type];
  for (const [tabKey, sub] of Object.entries(groups)) {
    const opens = Object.keys(sub).filter((t) => sub[t].open === true).length;
    const closes = Object.keys(sub).filter((t) => sub[t].open === false).length;
    if (opens > 0 && closes > 0) {
      return {
        ok: false, code: 'unsupported_mix',
        error: `여기어때 ${TAB_LABEL[tabKey]} 탭에서는 한 번에 열기와 닫기를 섞어 적용할 수 없습니다(타입별로 나눠 실행).`,
      };
    }
  }

  const steps = [];
  for (const tabKey of ['stay', 'dayuse']) {
    const sub = groups[tabKey];
    const typeList = Object.keys(sub);
    if (!typeList.length) continue;
    const done = await applyTab(page, { dates, month: monthOf, tab: tabKey, rules: sub, typeList });
    if (!done.ok) return { ...done, steps: steps.concat([{ tab: tabKey, failed: done.code || 'failed' }]) };
    steps.push(done);
  }

  // 실행 후 재조회로 확인 — 사이트가 실제로 바뀐 경우에만 applied:true
  const after = await readMonth(page, { month: monthOf });
  const verify = [];
  let unknown = false;
  if (after.ok) {
    const dayuseUnread = after.dayuse && after.dayuse.ok === false;
    for (const date of dates) {
      const day = after.days[date];
      if (!day) { verify.push({ date, ok: false, reason: '다시 읽은 값에 날짜가 없음' }); continue; }
      for (const type of types) {
        const rule = rules[type];
        const prods = (day.products || []).filter((p) => p.type === type);
        if (!prods.length) {
          // 대실 탭을 다시 읽지 못했으면 '안 바뀌었다'가 아니라 '확인 못 함'이다.
          if (type === 'dayuse' && dayuseUnread) { unknown = true; verify.push({ date, type, ok: false, unknown: true, reason: '대실 탭을 다시 읽지 못해 확인하지 못했습니다.' }); }
          else verify.push({ date, type, ok: false, reason: '상품 없음' });
          continue;
        }
        if (rule.open === false && !prods.every((p) => p.open === false)) verify.push({ date, type, ok: false, reason: '아직 닫히지 않음' });
        else if (rule.open === true && !prods.some((p) => p.open === true)) verify.push({ date, type, ok: false, reason: '아직 열리지 않음' });
        else if (rule.price != null && !prods.some((p) => p.price === rule.price)) verify.push({ date, type, ok: false, reason: '금액 미반영' });
        else if (rule.allotment != null && !prods.some((p) => p.remaining === rule.allotment)) verify.push({ date, type, ok: false, reason: '객실 수 미반영' });
        else verify.push({ date, type, ok: true });
      }
    }
  } else {
    // 다시 읽기 자체가 실패하면 '적용됐다'고 말하지 않는다.
    unknown = true;
    for (const date of dates) for (const type of types) verify.push({ date, type, ok: false, unknown: true, reason: after.error || '다시 읽지 못했습니다.' });
  }
  const allOk = verify.length > 0 && verify.every((v) => v.ok);
  return {
    ok: true,
    applied: allOk,
    evidence: {
      live: after.ok ? { month: monthOf, days: after.days, url: after.url, source: 'executor' } : null,
      dayuseTab: after.ok ? after.dayuse : null,
      verification: verify,
      steps,
      note: allOk
        ? '실행 후 재조회에서 변경이 확인되었습니다.'
        : (unknown
          ? '실행(저장)은 했지만 예약처 화면을 다시 읽어 확인하지 못했습니다 — 파트너센터에서 눈으로 확인해 주세요.'
          : '실행했지만 재조회에서 확인되지 않았습니다 — 파트너센터에서 눈으로 확인해 주세요.'),
    },
  };
}

module.exports = {
  id: 'yeogi', name: '여기어때', kind: 'ota',
  partnerUrl: calendarUrl('2026-12', 'stay'),
  loginUrl: `${BASE}/login`,
  capabilities: CAPABILITIES,
  calendarUrl, tabLabel: TAB_LABEL,
  isLoggedIn, login, readMonth, apply,
  // 테스트·다른 코드가 탭·판매설정 규칙을 그대로 쓸 수 있게 열어 둔다.
  readTab, openTab, switchTab, tabOfType, planPanelFill,
};
