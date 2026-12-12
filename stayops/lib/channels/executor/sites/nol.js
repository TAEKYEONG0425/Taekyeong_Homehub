// StayOps — 놀(NOL, partner.yanolja.com) 실제 실행 어댑터.
//
// 확인한 화면(2026-12-12, 대구 동성로 해밀스테이):
//   판매 캘린더  https://partner.yanolja.com/sale/motel/calendar  (숙박 탭)
//   달력 한 칸에 하위타입(디럭스·미니룸·디럭스(도보전용)·긴대실 5시간)별로
//     상태(판매/마감/매진/미설정) · 예약 수 · 재고 · 판매가/정상가 가 적혀 있다.
//   날짜 칸을 골라 상단 [일괄 수정] 또는 하단 [일괄 마감] 으로 한 번에 바꾼다.
'use strict';
const parsers = require('../parsers');

const BASE = 'https://partner.yanolja.com';
const URL_CALENDAR = `${BASE}/sale/motel/calendar`;
const CAPABILITIES = { read: true, open: true, close: true, price: 'beta', allotment: 'beta', dayuse: true, multiDate: true };

// 날짜 칸(재고가 적힌 가장 안쪽 덩어리)만 뽑는다.
const SCRAPE = `(() => {
  const hasStock = (el) => /재고/.test(el.innerText || '');
  const all = [...document.querySelectorAll('div,li,td')].filter((el) => hasStock(el) && __s.isVisible(el));
  const inner = all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
  // 너무 큰 덩어리(달력 전체)는 버린다 — 한 칸은 보통 4개 미만의 상품을 담는다.
  const cells = inner
    .map((el) => __s.leafLines(el))
    .filter((lines) => {
      const joined = lines.join(' ');
      if (!/예약\\s*[\\d-]/.test(joined)) return false;
      return joined.length < 1200;
    });
  return { url: location.href, title: document.title, cells };
})()`;

const LOGIN_CHECK = `(() => {
  const t = (document.body ? document.body.innerText : '') || '';
  const hasPw = !!document.querySelector('input[type="password"]');
  return { url: location.href, hasPw, onLogin: /login|signin/i.test(location.href),
    venue: t.includes('대구 동성로 해밀스테이') || t.includes('판매 캘린더') };
})()`;

async function isLoggedIn(page) {
  const r = await page.eval(LOGIN_CHECK);
  if (!r) return { ok: false, reason: '페이지를 읽지 못했습니다.' };
  if (r.onLogin || (r.hasPw && !r.venue)) return { ok: false, reason: '놀 파트너센터 로그인 화면입니다.' };
  if (!r.venue) return { ok: false, reason: '업체 화면(대구 동성로 해밀스테이)이 확인되지 않습니다.' };
  return { ok: true, url: r.url };
}

async function login(page, { loginId, password } = {}) {
  if (!loginId || !password) return { ok: false, reason: '아이디/비밀번호가 없습니다.' };
  await page.goto(`${BASE}/login`, { settleMs: 2000 });
  await page.eval(`__s.setValue(document.querySelector('input[type="text"],input[name*="id"],input[name*="Id"],input[type="email"]'), ${JSON.stringify(loginId)})`);
  await page.eval(`__s.setValue(document.querySelector('input[type="password"]'), ${JSON.stringify(password)})`);
  await page.eval(`__s.click('button', '로그인', { exact:false }) || __s.click('button[type="submit"]')`);
  await page.waitFor('!/(login|signin)/i.test(location.href)', { timeoutMs: 25000, label: '놀 파트너센터 로그인 완료' });
  return isLoggedIn(page);
}

async function readMonth(page, { month } = {}) {
  await page.goto(URL_CALENDAR, { settleMs: 3500 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason, url: await page.url() };
  // 요청한 달이 아니면 달 이동(‹ ›) — 현재 표시 월을 먼저 읽는다.
  const shown = await page.eval(`(() => { const m = /(\\d{4})\\s*[.\\-]\\s*(\\d{1,2})/.exec(__s.bodyText()); return m ? m[1] + '-' + String(m[2]).padStart(2, '0') : null; })()`);
  for (let i = 0; i < 3 && shown && shown !== month; i += 1) {
    const forward = shown < month;
    await page.eval(`(() => {
      const btns = [...document.querySelectorAll('button')].filter(__s.isVisible);
      const idx = ${forward ? 'btns.length - 1' : '0'};
      // 월 이동 버튼은 보통 '‹' '›' 두 개 — 첫 페이지에 있는 달력 이동 버튼만 고른다.
      const cand = btns.filter((b) => /^(‹|〈|<|＜|›|〉|>|＞)$/.test(__s.textOf(b)) || b.querySelector('svg'));
      if (cand.length >= 2) return __s.clickEl(${forward ? 'cand[cand.length - 1]' : 'cand[0]'});
      return false;
    })()`);
    await page.waitFor('true', { timeoutMs: 1500 });
    break; // 자동 이동은 1회만 시도(무한 클릭 방지) — 못 맞추면 아래에서 오류로 알린다.
  }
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
    days[date] = { products };
  }
  if (cells === 0) return { ok: false, code: 'ui_changed', error: '판매 캘린더에서 재고·상태를 읽지 못했습니다(화면 구조 변경 의심).', url: raw.url };
  return { ok: true, month, days, url: raw.url || URL_CALENDAR, source: 'executor' };
}

async function selectDates(page, dates, month) {
  const wanted = dates.map((d) => Number(String(d).slice(8, 10)));
  const script = `(() => {
    const want = ${JSON.stringify(wanted)};
    const hasStock = (el) => /재고/.test(el.innerText || '');
    const all = [...document.querySelectorAll('div,li,td')].filter((el) => hasStock(el) && __s.isVisible(el));
    const cells = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
    const hits = [];
    for (const el of cells) {
      const lines = __s.leafLines(el);
      const m = /^(\\d{1,2})$/.exec(lines[0] || '');
      if (!m) continue;
      if (!want.includes(Number(m[1]))) continue;
      __s.clickEl(el);
      hits.push(Number(m[1]));
    }
    return hits;
  })()`;
  const hits = await page.eval(script);
  return { ok: Array.isArray(hits) && hits.length > 0, hits: hits || [], month };
}

async function apply(page, { dates, rules, allowWrite }) {
  if (!allowWrite) return { ok: false, code: 'not_allowed', error: '쓰기 허용(--allow-live)이 없어 실행하지 않았습니다.' };
  const types = Object.keys(rules || {});
  if (!types.length) return { ok: false, code: 'no_rules', error: '바꿀 항목이 없습니다.' };
  const month = String(dates[0]).slice(0, 7);
  await page.goto(URL_CALENDAR, { settleMs: 3500 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason };
  const sel = await selectDates(page, dates, month);
  if (!sel.ok) return { ok: false, code: 'select_failed', error: '판매 캘린더에서 날짜 칸을 선택하지 못했습니다.' };
  const needsEdit = types.some((t) => rules[t].price != null || rules[t].allotment != null);
  const opens = types.filter((t) => (rules[t].open === true)).length;
  const closes = types.filter((t) => (rules[t].open === false)).length;
  if (!needsEdit && opens > 0 && closes > 0) {
    return { ok: false, code: 'unsupported_mix', error: '놀은 한 번에 열기와 닫기를 섞어 적용할 수 없습니다.' };
  }
  let used = null;
  if (needsEdit) {
    used = '일괄 수정';
    const opened = await page.eval(`__s.click('button', '일괄 수정', { exact:false })`);
    if (!opened) return { ok: false, code: 'ui_changed', error: '놀의 [일괄 수정] 버튼을 찾지 못했습니다(금액·객실 수는 화면 확인이 더 필요합니다).' };
    return { ok: false, code: 'needs_check', error: '놀 금액·객실 수 일괄 수정 창은 아직 구조 확인 전이라 저장하지 않았습니다.', partial: { selected: sel.hits, opened: true } };
  }
  const label = closes > 0 ? '일괄 마감' : '일괄 판매';
  used = label;
  let clicked = await page.eval(`__s.click('button', ${JSON.stringify(label)}, { exact:false })`);
  if (!clicked) clicked = await page.eval(`__s.click('button', ${JSON.stringify(closes > 0 ? '마감' : '판매')})`);
  if (!clicked) return { ok: false, code: 'ui_changed', error: `놀의 [${label}] 버튼을 찾지 못했습니다.` };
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
      live: after.ok ? { month, days: after.days, url: after.url, source: 'executor' } : null,
      verification: verify, used, confirmed, selected: sel.hits,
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
};
