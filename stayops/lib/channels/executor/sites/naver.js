// StayOps — 네이버 스마트플레이스(booking.naver.com / partner.booking.naver.com) 어댑터.
//
// 확인한 화면(2026-12-12):
//   파트너센터  https://partner.booking.naver.com/bizes/878582
//     예약상품 → 디럭스 → 일정설정 → 날짜 → '임시 일정'(일별 재고·요금) 저장
//   공개 예약   https://booking.naver.com/booking/5/bizes/878582/items/4979160
//     날짜별로 '오늘 마감' / '준비된 수량이 모두 매진되었습니다' / '5매' 가 보인다.
//
// 읽기는 **공개 예약 페이지**로도 가능하게 해 두었다(로그인 없이 볼 수 있는 값).
// 임시 일정(마감)은 파트너센터 로그인이 필요하고, 화면 구조 확인 전이라 쓰기는 꺼 두었다.
'use strict';
const parsers = require('../parsers');

const BIZ = '878582';
const ITEM = '4979160';
const PARTNER_URL = `https://partner.booking.naver.com/bizes/${BIZ}`;
const PUBLIC_URL = `https://booking.naver.com/booking/5/bizes/${BIZ}/items/${ITEM}`;
const CAPABILITIES = { read: true, open: false, close: false, price: false, allotment: false, dayuse: false, multiDate: false };

const SCRAPE_PUBLIC = `(() => {
  const days = [];
  const nodes = [...document.querySelectorAll('button,li,td,div')].filter((el) => {
    const t = el.innerText || '';
    return __s.isVisible(el) && /(마감|매진|\\d+\\s*매)/.test(t) && t.length < 120;
  });
  for (const el of nodes) {
    const t = __s.textOf(el);
    const m = /(\\d{1,2})\\s*(?:일|\\.)/.exec(t) || /^(\\d{1,2})\\b/.exec(t);
    days.push({ text: t, day: m ? Number(m[1]) : null, soldOut: /마감|매진/.test(t), stock: (/(\\d+)\\s*매/.exec(t) || [])[1] || null });
  }
  return { url: location.href, days };
})()`;

const LOGIN_CHECK = `(() => {
  const t = (document.body ? document.body.innerText : '') || '';
  return { url: location.href, hasPw: !!document.querySelector('input[type="password"]'), onLogin: /nid\\.naver|login/i.test(location.href), venue: t.includes('예약') && t.includes('해밀') };
})()`;

async function isLoggedIn(page) {
  const r = await page.eval(LOGIN_CHECK);
  if (!r || r.onLogin) return { ok: false, reason: '네이버 로그인 화면입니다(세션 만료).' };
  if (!r.venue) return { ok: false, reason: '네이버 파트너센터 업체 화면이 확인되지 않습니다.' };
  return { ok: true, url: r.url };
}

async function login() {
  return { ok: false, reason: '네이버는 아이디·비밀번호 외에 기기 인증/캡차가 붙을 수 있어 자동 로그인을 켜지 않았습니다.' };
}

// 공개 예약 달력 읽기(로그인 불필요)
async function readPublic(page, { month } = {}) {
  await page.goto(PUBLIC_URL, { settleMs: 3000 });
  const raw = await page.eval(SCRAPE_PUBLIC);
  const days = {};
  for (const d of raw.days || []) {
    if (!d.day) continue;
    const date = `${month}-${String(d.day).padStart(2, '0')}`;
    if (!days[date]) days[date] = { products: [] };
    days[date].products.push({
      name: '디럭스(공개 달력)', type: 'deluxe',
      state: d.soldOut ? '마감' : '판매',
      open: !d.soldOut,
      price: null,
      remaining: d.stock != null ? parsers.toNumber(d.stock) : (d.soldOut ? 0 : null),
      sold: null,
    });
  }
  if (!Object.keys(days).length) return { ok: false, code: 'ui_changed', error: '네이버 공개 예약 달력에서 날짜별 상태를 읽지 못했습니다.' };
  return { ok: true, month, days, url: raw.url, source: 'public-page' };
}

async function readMonth(page, { month } = {}) {
  return readPublic(page, { month });
}

async function apply() {
  return {
    ok: false, code: 'not_supported',
    error: '네이버 임시 일정(재고 0 = 마감) 저장은 화면 구조 확인 전이라 아직 켜지 않았습니다 — 네이버 파트너센터에서 직접 바꿔 주세요.',
  };
}

module.exports = {
  id: 'naver', name: '네이버 스마트플레이스', kind: 'portal',
  partnerUrl: PARTNER_URL,
  publicUrl: PUBLIC_URL,
  loginUrl: 'https://nid.naver.com/nidlogin.login',
  capabilities: CAPABILITIES,
  isLoggedIn, login, readMonth, readPublic, apply,
};
