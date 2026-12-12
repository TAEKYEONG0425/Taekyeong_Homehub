// StayOps — 아고다·꿀스테이·네이버 3개 예약처 실행 어댑터 테스트. Run: npm test
//
// 실제 파트너센터는 절대 열지 않는다(로그인·쿠키 없음). 여기서 보는 것:
//  ① 세 채널이 열기·닫기·객실 수 실행 능력을 켰는지 (PR #107의 '자동 반영 미지원' 안내가 걷히는 조건)
//  ② 실행 전 차단(blockedTypes)이 더 이상 이 세 채널을 막지 않는지 + 게이트 자체는 살아 있는지
//  ③ 쓰기 가드(쓰기 허용 없음·바꿀 항목 없음·열기/닫기 섞임)가 사이트를 열기 전에 멈추는지
//  ④ 화면에서 요소를 못 찾으면 조용히 성공하지 않고 이유 있는 코드 + 화면 증거로 멈추는지
//  ⑤ 달력 글자 → 상품 파싱(아고다 객실 이름/Closed·N left, 꿀스테이 잔여, 네이버 공개 달력)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const executor = require('../lib/channels/executor');
const sites = require('../lib/channels/executor/sites');
const parsers = require('../lib/channels/executor/parsers');

const NEW = ['agoda', 'kkulstay', 'naver'];

// 스크립트 조각을 보고 정해진 값을 돌려주는 가짜 페이지(브라우저 없이 어댑터 흐름만 본다).
function scriptedPage(rules = [], { url = 'https://example.test/' } = {}) {
  const calls = [];
  return {
    calls,
    url: async () => url,
    goto: async (u) => { calls.push(['goto', u]); return u; },
    waitFor: async () => true,
    screenshot: async () => null,
    eval: async (expr) => {
      calls.push(['eval', String(expr)]);
      for (const [needle, value] of rules) {
        const hit = needle instanceof RegExp ? needle.test(expr) : String(expr).includes(needle);
        if (hit) return value;
      }
      return null;
    },
  };
}

const LOGGED_IN = [/input\[type="password"\]/, { url: 'https://partner.example/', hasPw: false, onLogin: false, venue: true }];

test('아고다·꿀스테이·네이버: 열기·닫기·객실 수 실행 능력을 켰다', () => {
  for (const id of NEW) {
    const caps = sites.byId(id).capabilities;
    assert.ok(caps.open && caps.open !== false, `${id} open`);
    assert.ok(caps.close && caps.close !== false, `${id} close`);
    assert.ok(caps.allotment && caps.allotment !== false, `${id} allotment`);
    assert.equal(typeof caps.read === 'boolean' || caps.read === 'beta', true, `${id} read`);
  }
  // 실행 수준을 정직하게: 열기/닫기는 확정 화면이 있는 곳은 true, 아직 화면 확인 전인 네이버는 'beta'.
  assert.equal(sites.byId('agoda').capabilities.open, true);
  assert.equal(sites.byId('kkulstay').capabilities.open, true);
  assert.equal(sites.byId('naver').capabilities.open, 'beta');
});

test('PR #107 안내("마감·열기 자동 반영은 아직 미지원 — 계획만 저장")가 5개 채널 모두에서 걷힌다', () => {
  // public/app.js 의 조건과 같은 식: open·close 가 둘 다 false 일 때만 안내를 그린다.
  const shownFor = sites.LIST.filter((s) => s.capabilities.open === false && s.capabilities.close === false).map((s) => s.id);
  assert.deepEqual(shownFor, [], '자동 반영 미지원으로 남는 채널이 없다');
});

test('실행 전 차단: 5개 채널 모두 마감·열기·객실 수·금액 요청을 더 이상 막지 않는다', () => {
  for (const site of sites.LIST) {
    assert.deepEqual(executor.blockedTypes(site, { deluxe: { open: false } }), [], `${site.id} 마감`);
    assert.deepEqual(executor.blockedTypes(site, { deluxe: { open: true, allotment: 2 } }), [], `${site.id} 열기+객실 수`);
    assert.deepEqual(executor.blockedTypes(site, executor.rulesForJob({ action: 'close-today', date: '2026-12-13' }, site)), [], `${site.id} 오늘 마감 규칙`);
    assert.deepEqual(executor.blockedTypes(site, executor.rulesForJob({ action: 'open-today', date: '2026-12-13' }, site)), [], `${site.id} 오늘 열기 규칙`);
  }
});

test('쓰기 가드: 허용 없음·바꿀 항목 없음·열기/닫기 섞임은 사이트를 열기 전에 멈춘다', async () => {
  for (const id of NEW) {
    const site = sites.byId(id);
    const page = scriptedPage([]);
    const notAllowed = await site.apply(page, { dates: ['2026-12-13'], rules: { deluxe: { open: true } }, allowWrite: false });
    assert.equal(notAllowed.code, 'not_allowed', `${id} not_allowed`);
    const noRules = await site.apply(page, { dates: ['2026-12-13'], rules: {}, allowWrite: true });
    assert.equal(noRules.code, 'no_rules', `${id} no_rules`);
    const mix = await site.apply(page, { dates: ['2026-12-13'], rules: { deluxe: { open: true }, mini: { open: false } }, allowWrite: true });
    assert.equal(mix.code, 'unsupported_mix', `${id} unsupported_mix`);
    assert.deepEqual(page.calls.filter((c) => c[0] === 'goto'), [], `${id} 가드에서 멈추면 사이트를 열지 않는다`);
  }
});

test('세션 확인: 로그인 화면이면 write 전에 session_expired 로 멈춘다', async () => {
  const loginPage = scriptedPage([[/input\[type="password"\]/, { url: 'https://x/login', hasPw: true, onLogin: true, venue: false }]]);
  for (const id of NEW) {
    const r = await sites.byId(id).apply(loginPage, { dates: ['2026-12-13'], rules: { deluxe: { open: true } }, allowWrite: true, month: '2026-12' });
    assert.equal(r.ok, false, `${id} 로그인 없이 쓰지 않음`);
    assert.equal(r.code, 'session_expired', `${id} session_expired`);
  }
});

test('화면에서 날짜 칸을 못 찾으면 select_failed + 화면 증거로 멈춘다(거짓 성공 없음)', async () => {
  for (const id of ['agoda', 'kkulstay']) {
    const page = scriptedPage([LOGGED_IN]);
    const r = await sites.byId(id).apply(page, { dates: ['2026-12-13'], rules: { deluxe: { open: false } }, allowWrite: true, month: '2026-12' });
    assert.equal(r.ok, false, `${id} 실패로 끝남`);
    assert.equal(r.code, 'select_failed', `${id} select_failed`);
    assert.ok(r.evidence && typeof r.evidence === 'object', `${id} 화면 증거 남김`);
  }
});

test('네이버: 재고수정 화면을 못 찾으면 ui_changed + 안내로 멈춘다', async () => {
  const page = scriptedPage([LOGGED_IN]);
  const r = await sites.byId('naver').apply(page, { dates: ['2026-12-13'], rules: { deluxe: { open: false } }, allowWrite: true, month: '2026-12' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'ui_changed');
  assert.match(r.error, /재고수정/);
  assert.ok(Array.isArray(r.partial.steps) && r.partial.steps.length >= 1, '어디까지 들어갔는지 남긴다');
});

test('아고다 달력: 객실 이름으로 타입을 정하고 Closed / N left / 금액을 읽는다', async () => {
  const page = scriptedPage([
    LOGGED_IN,
    [/January/i, '2026-12'],
    [/leafLines/, {
      url: 'https://portal.agoda.com/mldc/en-us/app/ari/calendar/84905909',
      title: 'ARI Calendar',
      cells: [
        { date: '2026-12-13', lines: ['Mini Room', 'Closed', 'KRW 50,000'] },
        { date: '2026-12-14', lines: ['Mini Room', '1 left', 'KRW 45,000'] },
      ],
    }],
  ]);
  const r = await sites.byId('agoda').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true);
  const d13 = r.days['2026-12-13'].products[0];
  assert.equal(d13.type, 'mini', 'Mini Room → mini');
  assert.equal(d13.open, false);
  assert.equal(d13.price, 50000);
  const d14 = r.days['2026-12-14'].products[0];
  assert.equal(d14.remaining, 1);
  assert.equal(d14.type, 'mini');
});

test('아고다 파서: Bookable/Unbookable 표기도 읽는다', () => {
  const closed = parsers.parseAgodaCell(['Mini Room', 'Unbookable', 'KRW 60,000'], '미니룸', 'mini');
  assert.equal(closed[0].open, false);
  const open = parsers.parseAgodaCell(['Mini Room', 'Bookable', '3 left'], '미니룸', 'mini');
  assert.equal(open[0].open, true);
  assert.equal(open[0].remaining, 3);
});

test('꿀스테이 달력: 디럭스 행의 판매/잔여/금액을 읽는다', async () => {
  const page = scriptedPage([
    LOGGED_IN,
    [/padStart\(2/, '2026-12'],
    // 2026-12-12: 달력 긁기 스크립트가 leafLines → innerText 기반(날짜 숫자+객실명+판매/잔여)으로 바뀌었다.
    [/디럭스/, {
      url: 'https://pms.coolstay.co.kr/motel-biz-pc/calendar',
      title: '판매캘린더',
      cells: [
        { date: '2026-12-13', lines: ['13', '디럭스', '판매', '잔여 2', '70,000'] },
      ],
    }],
  ]);
  const r = await sites.byId('kkulstay').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true);
  const p = r.days['2026-12-13'].products[0];
  assert.equal(p.type, 'deluxe');
  assert.equal(p.open, true);
  assert.equal(p.remaining, 2);
  assert.equal(p.price, 70000);
});

test('네이버 공개 달력 읽기(sync)는 로그인 없이 실행기를 통과하고, 쓰기는 세션이 필요하다', () => {
  assert.equal(executor.needsLogin(sites.byId('naver'), 'sync'), false, '네이버 읽기는 공개 달력');
  assert.equal(executor.needsLogin(sites.byId('naver'), 'close-today'), true, '네이버 쓰기는 로그인 필요');
  for (const id of ['agoda', 'kkulstay', 'yeogi', 'nol']) {
    assert.equal(executor.needsLogin(sites.byId(id), 'sync'), true, `${id} 읽기도 세션 필요`);
  }
});

test('네이버 공개 달력: 마감/5매 를 날짜별로 읽는다(로그인 없이 확인하는 값)', async () => {
  const page = scriptedPage([
    [/soldOut/, {
      url: 'https://booking.naver.com/booking/5/bizes/878582/items/4979160',
      days: [
        { text: '12.13(일) 5매', day: 13, soldOut: false, stock: '5' },
        { text: '12.14(월) 오늘 마감', day: 14, soldOut: true, stock: null },
      ],
    }],
  ]);
  const r = await sites.byId('naver').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'public-page');
  const open = r.days['2026-12-13'].products[0];
  assert.equal(open.open, true);
  assert.equal(open.remaining, 5);
  const closed = r.days['2026-12-14'].products[0];
  assert.equal(closed.open, false);
  assert.equal(closed.remaining, 0);
});
