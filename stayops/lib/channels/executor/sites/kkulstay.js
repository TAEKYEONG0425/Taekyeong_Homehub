// StayOps — 꿀스테이(pms.coolstay.co.kr) 실행 어댑터.
//
// 확인한 화면(2026-12-12): 판매캘린더 https://pms.coolstay.co.kr/motel-biz-pc/calendar
//   숙박/대실 탭, 날짜 칸 선택 → 하단 [숙박 마감] / [숙박 판매].
// ⚠️ 달력 칸의 글자 구조를 아직 확정하지 못했다(2026-12-12 세션 만료로 재확인 필요).
//    그래서 '읽기'는 글자 패턴으로 시도하고, 값을 못 알아보면 조용히 0으로 만들지 않고
//    ui_changed 로 멈춘다. '쓰기'는 화면 구조 확인 전이라 켜지 않았다.
'use strict';
const parsers = require('../parsers');

const BASE = 'https://pms.coolstay.co.kr';
const URL_CALENDAR = `${BASE}/motel-biz-pc/calendar`;
const CAPABILITIES = { read: 'beta', open: false, close: false, price: false, allotment: false, dayuse: 'beta', multiDate: false };

const SCRAPE = `(() => {
  const out = [];
  [...document.querySelectorAll('div,li,td')].forEach((el) => {
    const t = el.innerText || '';
    if (!/잔여|판매|마감/.test(t)) return;
    if (!__s.isVisible(el)) return;
    const kids = [...el.children].filter((c) => /잔여|판매|마감/.test(c.innerText || ''));
    if (kids.length) return; // 더 안쪽 덩어리만
    out.push(__s.leafLines(el));
  });
  return { url: location.href, title: document.title, cells: out };
})()`;

const LOGIN_CHECK = `(() => {
  const t = (document.body ? document.body.innerText : '') || '';
  const hasPw = !!document.querySelector('input[type="password"]');
  return { url: location.href, hasPw, onLogin: /login/i.test(location.href), venue: t.includes('해밀') || t.includes('판매캘린더') };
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
  await page.eval(`__s.setValue(document.querySelector('input[type="text"],input[name*="id"],input[type="email"]'), ${JSON.stringify(loginId)})`);
  await page.eval(`__s.setValue(document.querySelector('input[type="password"]'), ${JSON.stringify(password)})`);
  await page.eval(`__s.click('button', '로그인', { exact:false }) || __s.click('button[type="submit"]')`);
  await page.waitFor('!/login/i.test(location.href)', { timeoutMs: 25000, label: '꿀스테이 로그인 완료' });
  return isLoggedIn(page);
}

async function readMonth(page, { month } = {}) {
  await page.goto(URL_CALENDAR, { settleMs: 2500 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason, url: await page.url() };
  const raw = await page.eval(SCRAPE);
  const days = {};
  let count = 0;
  for (const cell of raw.cells || []) {
    const day = parsers.dayOf(cell, { month });
    if (!day) continue;
    const products = parsers.parseKkulstayCell(cell);
    if (!products.length) continue;
    days[`${month}-${String(day).padStart(2, '0')}`] = { products };
    count += 1;
  }
  if (!count) return { ok: false, code: 'ui_changed', error: '꿀스테이 판매캘린더의 칸 구조를 읽지 못했습니다(확인 필요).', url: raw.url };
  return { ok: true, month, days, url: raw.url, source: 'executor' };
}

async function apply() {
  return {
    ok: false, code: 'not_supported',
    error: '꿀스테이 쓰기(마감/열기)는 달력 칸 구조 확인 전이라 아직 켜지 않았습니다 — 꿀스테이 파트너센터에서 직접 바꿔 주세요.',
  };
}

module.exports = {
  id: 'kkulstay', name: '꿀스테이', kind: 'pms',
  partnerUrl: URL_CALENDAR,
  loginUrl: `${BASE}/motel-biz-pc/login`,
  capabilities: CAPABILITIES,
  isLoggedIn, login, readMonth, apply,
};
