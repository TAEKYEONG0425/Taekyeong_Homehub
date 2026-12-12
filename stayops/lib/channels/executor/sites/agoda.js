// StayOps — 아고다(portal.agoda.com YCS ARI Calendar) 어댑터.
//
// 확인한 화면(2026-12-12, 숙소 84905909 · Mini Room 1322064232):
//   ARI 달력 https://portal.agoda.com/mldc/en-us/app/ari/calendar/84905909
//   12월 12일 셀: 사선 처리 + 우측 패널 판매 개폐 라디오 Closed / Remaining availability /
//   Sell inclusive rate / Save.
//
// ⚠️ 이 서버(haemil)에서 portal.agoda.com 은 headless Chrome 으로 DOM 을 받지 못했다
//    (0바이트). 사내망/브라우저 지문 차단으로 보인다. 그래서 읽기도 'beta'이며,
//    로그인 세션이 없으면 session_expired 로 멈춘다.
'use strict';
const parsers = require('../parsers');

const BASE = 'https://portal.agoda.com';
const PROPERTY = '84905909';
const URL_CALENDAR = `${BASE}/mldc/en-us/app/ari/calendar/${PROPERTY}`;
const CAPABILITIES = { read: 'beta', open: false, close: false, price: false, allotment: false, dayuse: false, multiDate: false };

const SCRAPE = `(() => {
  const cells = [];
  [...document.querySelectorAll('[data-date],td,div[role="gridcell"]')].forEach((el) => {
    const t = el.innerText || '';
    if (!/(Closed|Open|Sold out|left|KRW|\\d{1,2}\\s*Dec)/i.test(t)) return;
    if (!__s.isVisible(el)) return;
    cells.push(__s.leafLines(el));
  });
  return { url: location.href, title: document.title, cells };
})()`;

const LOGIN_CHECK = `(() => {
  const t = (document.body ? document.body.innerText : '') || '';
  return { url: location.href, hasPw: !!document.querySelector('input[type="password"]'), onLogin: /login|signin/i.test(location.href), venue: /84905909|Haemil|해밀|ARI/i.test(t) };
})()`;

async function isLoggedIn(page) {
  try {
    const r = await page.eval(LOGIN_CHECK);
    if (!r) return { ok: false, reason: '아고다 포털을 읽지 못했습니다.' };
    if (r.onLogin || (r.hasPw && !r.venue)) return { ok: false, reason: '아고다 파트너 포털 로그인 화면입니다(세션 만료).' };
    if (!r.venue) return { ok: false, reason: '아고다 ARI 달력 화면이 확인되지 않습니다.' };
    return { ok: true, url: r.url };
  } catch (err) {
    return { ok: false, reason: `아고다 포털 접속 실패: ${err.message}` };
  }
}

async function login() {
  return { ok: false, reason: '아고다 파트너 포털은 로그인에 이메일 인증/2단계가 붙어 자동 로그인을 켜지 않았습니다.' };
}

async function readMonth(page, { month } = {}) {
  await page.goto(URL_CALENDAR, { settleMs: 4000 });
  const login = await isLoggedIn(page);
  if (!login.ok) return { ok: false, code: 'session_expired', error: login.reason, url: await page.url() };
  const raw = await page.eval(SCRAPE);
  const days = {};
  let count = 0;
  for (const cell of raw.cells || []) {
    const day = parsers.dayOf(cell, { month });
    if (!day) continue;
    const products = parsers.parseAgodaCell(cell, 'Mini Room');
    if (!products.length) continue;
    days[`${month}-${String(day).padStart(2, '0')}`] = { products };
    count += 1;
  }
  if (!count) return { ok: false, code: 'ui_changed', error: '아고다 ARI 달력에서 셀 상태를 읽지 못했습니다(구조 변경/차단 의심).', url: raw.url };
  return { ok: true, month, days, url: raw.url, source: 'executor' };
}

async function apply() {
  return {
    ok: false, code: 'not_supported',
    error: '아고다 판매 개폐/금액 저장은 이 서버에서 포털 접속이 안정적이지 않아 아직 켜지 않았습니다 — 아고다 포털에서 직접 바꿔 주세요.',
  };
}

module.exports = {
  id: 'agoda', name: '아고다', kind: 'ota',
  partnerUrl: URL_CALENDAR,
  loginUrl: 'https://portal.agoda.com/',
  capabilities: CAPABILITIES,
  isLoggedIn, login, readMonth, apply,
};
