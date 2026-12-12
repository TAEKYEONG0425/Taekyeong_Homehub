// StayOps — 여기어때·꿀스테이 '대실(dayuse) 여닫기' 테스트. Run: node --test test/channel-dayuse.test.js
//
// 실제 파트너센터는 절대 열지 않는다(로그인·쿠키 없음). 여기서 보는 것:
//  ① 두 채널이 대실 실행 능력(CAPABILITIES.dayuse)을 켰는지
//  ② 대실을 다룰 수 없는 채널(아고다·네이버)에서는 대실 규칙을 숙박 버튼으로 눌러 버리지 않는지
//  ③ 여기어때: 대실 탭을 열고 → 날짜를 고르고 → [마감]/[판매] 를 누르고 → 다시 읽어 확인하는지
//  ④ 여기어때: 대실 탭이 열렸는지 확인하지 못하면 **아무것도 누르지 않고** 멈추는지
//     (숙박까지 닫히는 사고 방지)
//  ⑤ 여기어때 판매설정 창: 수량칸이 판매가칸보다 앞인 구조에서 제 칸에 값을 넣는지(순수 계산)
//  ⑥ 꿀스테이: 대실 탭을 함께 읽어 대실 재조회가 '상품 없음'으로 오해되지 않는지
const { test } = require('node:test');
const assert = require('node:assert/strict');
const executor = require('../lib/channels/executor');
const sites = require('../lib/channels/executor/sites');
const parsers = require('../lib/channels/executor/parsers');

const STAY_URL = 'https://ad.goodchoice.kr/reservation/calendar/stay/2026-12';
const DAYUSE_URL = 'https://ad.goodchoice.kr/reservation/calendar/dayuse/2026-12';

test('여기어때·꿀스테이는 대실 실행 능력을 켰다', () => {
  assert.equal(sites.byId('yeogi').capabilities.dayuse, true);
  assert.equal(sites.byId('kkulstay').capabilities.dayuse, true);
  // 대실 상품이 없는 채널은 그대로 false — 이 값이 차단 근거가 된다.
  assert.equal(sites.byId('agoda').capabilities.dayuse, false);
  assert.equal(sites.byId('naver').capabilities.dayuse, false);
});

test('대실을 다룰 수 없는 채널: 오늘 마감/열기 규칙에서 대실을 빼고 보낸다(숙박 버튼 오조작 방지)', () => {
  for (const id of ['agoda', 'naver']) {
    const close = executor.rulesForJob({ action: 'close-today', date: '2026-12-13' }, sites.byId(id));
    assert.deepEqual(Object.keys(close).sort(), ['deluxe', 'mini'], `${id} 오늘 마감`);
    const open = executor.rulesForJob({ action: 'open-today', date: '2026-12-13' }, sites.byId(id));
    assert.deepEqual(Object.keys(open).sort(), ['deluxe', 'mini'], `${id} 오늘 열기`);
  }
  // 대실을 다룰 수 있는 채널은 3타입 그대로.
  for (const id of ['yeogi', 'nol', 'kkulstay']) {
    const close = executor.rulesForJob({ action: 'close-today', date: '2026-12-13' }, sites.byId(id));
    assert.deepEqual(Object.keys(close).sort(), ['dayuse', 'deluxe', 'mini'], `${id} 3타입`);
  }
});

test('대실 규칙을 대실 미지원 채널에 직접 보내면 이유 있는 차단(not_supported)', () => {
  const blocked = executor.blockedTypes(sites.byId('agoda'), { dayuse: { open: false } });
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].need, 'dayuse');
  // 지원 채널은 막히지 않는다.
  assert.deepEqual(executor.blockedTypes(sites.byId('yeogi'), { dayuse: { open: false } }), []);
  assert.deepEqual(executor.blockedTypes(sites.byId('kkulstay'), { dayuse: { open: true, allotment: 2 } }), []);
});

// ---------- 여기어때 가짜 페이지 -------------------------------------------------
// goto 한 주소에 따라 '지금 탭'이 바뀌고, 달력 칸 글자·지문이 그 탭 것으로 바뀐다.
function yeogiFake({ stayCells = [], dayuseCells = [], tabSwitchWorks = true } = {}) {
  let url = STAY_URL;
  let tab = 'stay';
  const calls = [];
  const setFromUrl = (u) => {
    if (/\/calendar\/dayuse\//.test(u)) tab = 'dayuse';
    else if (/\/calendar\/stay\//.test(u)) tab = 'stay';
  };
  const page = {
    calls,
    get tab() { return tab; },
    get urlNow() { return url; },
    clicks() { return calls.filter((c) => c[0] === 'click').map((c) => c[1]); },
    url: async () => url,
    goto: async (u) => { calls.push(['goto', u]); url = u; setFromUrl(u); return u; },
    waitFor: async () => true,
    screenshot: async () => null,
    eval: async (expr) => {
      const s = String(expr);
      calls.push(['eval', s.length > 120 ? s.slice(0, 120) : s]);
      // 로그인 확인
      if (s.includes('hasPw') && s.includes('venue')) return { url, hasPw: false, onLogin: false, venue: true };
      // 달력 긁기
      if (s.includes('leafLines')) return { url, title: '예약캘린더', cells: tab === 'dayuse' ? dayuseCells : stayCells };
      // 화면 지문
      if (s.includes('overnight')) {
        const cells = tab === 'dayuse' ? dayuseCells : stayCells;
        const text = cells.map((c) => c.join(' ')).join('|');
        return { url, cells: cells.length, len: text.length, sig: text.slice(0, 900), overnight: /익일/.test(text), tabs: [{ text: '숙박', active: tab === 'stay' }, { text: '대실', active: tab === 'dayuse' }] };
      }
      // 대실 탭 클릭
      if (s.includes("=== '대실'")) {
        if (tabSwitchWorks) {
          tab = 'dayuse';
          if (!/dayuse/.test(url)) url = url.replace('/stay/', '/dayuse/');
          calls.push(['click', '대실 탭']);
        }
        return { clicked: true, matched: 1 };
      }
      // 도우미 clickByText(판매/마감·탭 글자)
      if (s.includes('const avoids')) {
        const hit = /const labels = (\[[^\]]*\]);/.exec(s);
        const labels = hit ? hit[1] : '';
        if (labels.includes('마감') || labels.includes('판매')) {
          const label = labels.includes('마감') ? '마감' : '판매';
          calls.push(['click', label]);
          return { clicked: true, label };
        }
        return { clicked: false, labels: [] };
      }
      // 날짜 칸
      if (s.includes('data-date')) return { hits: [13], via: 'data-date' };
      // 팝업 닫기·확인창
      if (s.includes('__s.dialog()')) return false;
      return null;
    },
  };
  return page;
}

const STAY_CELLS = [['13', '미니룸', '17시 ~ 익일 11시', '판매', '빠른', '판매', '0', '잔여', '3', '82,000']];
const DAYUSE_CELLS = [['13', '미니룸', '12시 ~ 15시', '마감', '판매', '0', '잔여', '2', '45,000']];

test('여기어때: 대실 탭을 열어 [대실 마감]을 실행하고 재조회로 확인한다', async () => {
  const page = yeogiFake({ stayCells: STAY_CELLS, dayuseCells: DAYUSE_CELLS });
  const r = await sites.byId('yeogi').apply(page, { dates: ['2026-12-13'], rules: { dayuse: { open: false } }, allowWrite: true, month: '2026-12' });
  // 대실 탭 주소를 먼저 열어 본다
  assert.deepEqual(page.calls.filter((c) => c[0] === 'goto').map((c) => c[1])[0], DAYUSE_URL);
  assert.ok(page.clicks().includes('마감'), '대실 탭의 [마감]을 누른다');
  assert.ok(!page.clicks().includes('판매'), '판매는 누르지 않는다');
  assert.equal(r.ok, true);
  assert.equal(r.applied, true, JSON.stringify(r.evidence && r.evidence.verification));
  assert.equal(r.evidence.dayuseTab.ok, true);
  const v = r.evidence.verification[0];
  assert.equal(v.type, 'dayuse');
  assert.equal(v.ok, true);
});

test('여기어때: 대실 탭을 열었는지 확인하지 못하면 아무 버튼도 누르지 않고 멈춘다', async () => {
  // 주소도, 활성 탭도, '익일' 사라짐도 확인되지 않는 상황 — 클릭이 화면을 못 바꾼 경우.
  const page = yeogiFake({ stayCells: STAY_CELLS, dayuseCells: STAY_CELLS, tabSwitchWorks: false });
  // 대실 주소로 열리지도 않게 만든다(주소는 stay 로 남는다).
  const baseGoto = page.goto;
  page.goto = async (u) => { await baseGoto(String(u).replace('/calendar/dayuse/', '/calendar/stay/')); return u; };
  const r = await sites.byId('yeogi').apply(page, { dates: ['2026-12-13'], rules: { dayuse: { open: false } }, allowWrite: true, month: '2026-12' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'tab_not_confirmed');
  assert.deepEqual(page.clicks().filter((c) => c === '마감' || c === '판매'), [], '숙박 달력의 버튼을 누르지 않는다');
});

test('여기어때: 숙박 탭 규칙은 예전처럼 [판매]/[마감] 으로 적용된다', async () => {
  const page = yeogiFake({ stayCells: [['13', '미니룸', '17시 ~ 익일 11시', '마감', '판매', '0', '잔여', '3', '82,000'],
    ['13', '디럭스', '21시 ~ 익일 11시', '마감', '판매', '0', '잔여', '1', '92,000']], dayuseCells: DAYUSE_CELLS });
  const r = await sites.byId('yeogi').apply(page, { dates: ['2026-12-13'], rules: { deluxe: { open: false }, mini: { open: false } }, allowWrite: true, month: '2026-12' });
  assert.equal(r.ok, true);
  assert.equal(r.applied, true);
  assert.ok(page.calls.some((c) => c[0] === 'goto' && c[1] === STAY_URL));
  assert.ok(page.clicks().includes('마감'));
});

test('여기어때: 숙박과 대실을 한 번에(서로 다른 방향) 탭을 나눠 적용한다', async () => {
  const page = yeogiFake({
    stayCells: [['13', '디럭스', '17시 ~ 익일 11시', '판매', '판매', '0', '잔여', '2', '92,000']],
    dayuseCells: [['13', '미니룸', '12시 ~ 15시', '마감', '판매', '0', '잔여', '2', '45,000']],
  });
  // 숙박은 판매(열기) 로 이미 판매중, 대실은 마감으로 요청 → 재조회에서 둘 다 만족.
  const r = await sites.byId('yeogi').apply(page, { dates: ['2026-12-13'], rules: { deluxe: { open: true }, dayuse: { open: false } }, allowWrite: true, month: '2026-12' });
  assert.equal(r.ok, true);
  assert.equal(r.applied, true, JSON.stringify(r.evidence && r.evidence.verification));
  const tabsUsed = (r.evidence.steps || []).map((s) => s.tab);
  assert.deepEqual(tabsUsed, ['stay', 'dayuse']);
});

test('여기어때: 한 탭 안에서 열기·닫기를 섞으면 사이트를 열기 전에 멈춘다', async () => {
  const page = yeogiFake({ stayCells: STAY_CELLS, dayuseCells: DAYUSE_CELLS });
  const r = await sites.byId('yeogi').apply(page, { dates: ['2026-12-13'], rules: { deluxe: { open: true }, mini: { open: false } }, allowWrite: true, month: '2026-12' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'unsupported_mix');
  assert.deepEqual(page.calls.filter((c) => c[0] === 'goto'), []);
});

test('여기어때 달력: 대실 탭은 모두 대실로, 숙박 탭은 이름대로 읽는다', async () => {
  const page = yeogiFake({ stayCells: STAY_CELLS, dayuseCells: DAYUSE_CELLS });
  const r = await sites.byId('yeogi').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true);
  assert.equal(r.dayuse.ok, true);
  const products = r.days['2026-12-13'].products;
  const mini = products.find((p) => p.type === 'mini');
  const day = products.find((p) => p.type === 'dayuse');
  assert.ok(mini && mini.open === true, '숙박 미니룸은 판매중');
  assert.equal(mini.remaining, 3);
  assert.ok(day && day.open === false, '대실은 마감');
  assert.equal(day.remaining, 2);
  assert.match(day.name, /대실/);
});

test('여기어때 파서: 대실 탭 칸을 defaultType 으로 모두 대실로 묶는다', () => {
  const ps = parsers.parseYeogiCell(['13', '디럭스', '12시 ~ 15시', '판매', '판매', '1', '잔여', '2', '45,000'], { defaultType: 'dayuse' });
  assert.equal(ps.length, 1);
  assert.equal(ps[0].type, 'dayuse');
  assert.equal(ps[0].open, true);
  assert.equal(ps[0].sold, 1);
  assert.equal(ps[0].remaining, 2);
  assert.equal(ps[0].price, 45000);
});

// ---------- 여기어때 판매설정 창(수량·금액) ------------------------------------
const panelRows = () => ([
  { text: '미니룸 마감 1개 82,000 17:00 ~ 익일 11:00', inputs: [{ value: '1개', type: 'text', unit: '', near: '1개' }, { value: '82,000', type: 'text', unit: '', near: '82,000' }], check: { present: true, checked: false } },
  { text: '디럭스 마감 1개 92,000 21:00 ~ 익일 11:00', inputs: [{ value: '1개', type: 'text', unit: '', near: '1개' }, { value: '92,000', type: 'text', unit: '', near: '92,000' }], check: { present: true, checked: false } },
]);

test('판매설정 계획: 수량칸(0번)에 객실 수, 판매가칸(1번)에 금액을 넣는다 — 예전엔 반대였다', () => {
  const { plan } = sites.byId('yeogi').planPanelFill({ rows: panelRows(), rules: { deluxe: { allotment: 2, price: 90000 } }, typeList: ['deluxe'], tab: 'stay' });
  const allot = plan.find((p) => p.what === 'deluxe:allotment');
  const price = plan.find((p) => p.what === 'deluxe:price');
  assert.equal(allot.row, 1, '디럭스 줄');
  assert.equal(allot.input, 0, '잔여객실수 칸');
  assert.equal(allot.value, '2');
  assert.equal(price.input, 1, '판매가 칸');
  assert.equal(price.value, '90000');
});

test('판매설정 계획: 대실 탭은 화면의 객실 줄 모두에 같은 값을 넣는다', () => {
  const { plan } = sites.byId('yeogi').planPanelFill({ rows: panelRows(), rules: { dayuse: { allotment: 3 } }, typeList: ['dayuse'], tab: 'dayuse' });
  const rows = plan.filter((p) => p.what === 'dayuse:allotment').map((p) => p.row);
  assert.deepEqual(rows, [0, 1]);
  assert.ok(plan.every((p) => p.input === 0 && p.value === '3'));
});

test('판매설정 계획: 마감 체크박스는 요청과 다를 때만 누른다', () => {
  const rows = panelRows();
  rows[0].check = { present: true, checked: true }; // 이미 마감
  const close = sites.byId('yeogi').planPanelFill({ rows, rules: { mini: { open: false }, deluxe: { open: false } }, typeList: ['mini', 'deluxe'], tab: 'stay' });
  assert.equal(close.plan.filter((p) => p.what === 'mini:close').length, 0, '이미 마감이면 누르지 않는다');
  assert.equal(close.plan.filter((p) => p.what === 'deluxe:close').length, 1);
  const open = sites.byId('yeogi').planPanelFill({ rows, rules: { mini: { open: true } }, typeList: ['mini'], tab: 'stay' });
  assert.equal(open.plan.filter((p) => p.what === 'mini:open').length, 1);
  assert.equal(open.plan.find((p) => p.what === 'mini:open').check, false);
});

test('판매설정 계획: 없는 객실 줄은 missing 으로 남겨 조용히 성공하지 않는다', () => {
  const { plan, missing } = sites.byId('yeogi').planPanelFill({ rows: panelRows(), rules: { mini: { allotment: 1 } }, typeList: ['mini', 'deluxe'], tab: 'stay' });
  // 미니룸 줄이 없으면 missing
  const nothing = sites.byId('yeogi').planPanelFill({ rows: [panelRows()[1]], rules: { mini: { allotment: 1 } }, typeList: ['mini'], tab: 'stay' });
  assert.deepEqual(nothing.missing, ['mini']);
  assert.equal(nothing.plan.length, 0);
  assert.equal(plan.length, 1);
});

// ---------- 꿀스테이 ------------------------------------------------------------
function kkulFake({ stayCells = [], dayuseCells = [] } = {}) {
  let tab = 'stay';
  const calls = [];
  const page = {
    calls,
    url: async () => 'https://pms.coolstay.co.kr/motel-biz-pc/calendar',
    goto: async (u) => { calls.push(['goto', u]); tab = 'stay'; return u; },
    waitFor: async () => true,
    screenshot: async () => null,
    eval: async (expr) => {
      const s = String(expr);
      calls.push(['eval', s.slice(0, 100)]);
      if (s.includes('hasPw') && s.includes('venue')) return { url: 'https://pms.coolstay.co.kr/motel-biz-pc/calendar', hasPw: false, onLogin: false, venue: true };
      // 달력 긁기(칸 구조)
      if (s.includes('ROOM') && s.includes('dateIn')) return { url: 'https://pms.coolstay.co.kr/motel-biz-pc/calendar', title: '판매캘린더', cells: tab === 'dayuse' ? dayuseCells : stayCells };
      // 달력 지문
      if (s.includes('overnight')) {
        const cells = tab === 'dayuse' ? dayuseCells : stayCells;
        const text = cells.map((c) => (c.lines || []).join(' ')).join('|');
        return { url: 'x', len: text.length, sig: text.slice(0, 900), overnight: /익일/.test(text), tabs: [{ text: '숙박', active: tab === 'stay' }, { text: '대실', active: tab === 'dayuse' }] };
      }
      // 탭 글자 클릭(chooseTab → clickByText) · 버튼 클릭
      if (s.includes('const avoids')) {
        const hit = /const labels = (\[[^\]]*\]);/.exec(s);
        const labels = hit ? hit[1] : '';
        if (labels.includes('대실')) { tab = 'dayuse'; calls.push(['click', '대실']); return { clicked: true, label: '대실' }; }
        if (labels.includes('숙박')) { tab = 'stay'; calls.push(['click', '숙박']); return { clicked: true, label: '숙박' }; }
        if (/마감|판매/.test(labels)) { calls.push(['click', labels.includes('마감') ? '마감' : '판매']); return { clicked: true, label: labels.includes('마감') ? '마감' : '판매' }; }
        return { clicked: false, labels: [] };
      }
      if (s.includes('__s.dialog()')) return false;
      return null;
    },
  };
  return page;
}

const KKUL_STAY = [{ date: '2026-12-13', lines: ['13', '디럭스', '판매', '잔여 2', '70,000', '17시 ~ 익일 11시'] }];
const KKUL_DAY = [{ date: '2026-12-13', lines: ['13', '디럭스', '마감', '잔여 1', '35,000', '12시 ~ 15시'] }];

test('꿀스테이: 대실 탭도 읽어 대실 현황이 함께 담긴다(재조회가 대실을 오해하지 않게)', async () => {
  const page = kkulFake({ stayCells: KKUL_STAY, dayuseCells: KKUL_DAY });
  const r = await sites.byId('kkulstay').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true);
  assert.equal(r.dayuse.ok, true);
  const ps = r.days['2026-12-13'].products;
  const stay = ps.find((p) => p.type === 'deluxe' && !/대실/.test(p.name));
  const day = ps.find((p) => p.type === 'dayuse');
  assert.ok(stay && stay.open === true);
  assert.ok(day && day.open === false, '대실은 마감');
  assert.equal(day.remaining, 1);
});
