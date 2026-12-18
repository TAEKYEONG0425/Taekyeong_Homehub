// StayOps — 여기어때·꿀스테이 **대실 여닫기·수량** 테스트. Run: npm test
//
// 왜 필요한가(2026-12-13):
//   여기어때는 `capabilities.dayuse = false` 라 대실 줄이 화면에서 '미지원'이었고,
//   꿀스테이는 대실 탭 선택까지만 하고 수량·현황이 숙박 탭에만 묶여 있었다.
//   파트너센터 화면 코드로 확인한 값(여기어때): 달력 탭은 「숙박」(stay)·「대실」(hire),
//   (2026-12-18 개편) 달력 주소는 /reservation/calendar?type=stay|hire&month=YYYY-MM — 예전 경로형은 404,
//   아래 버튼은 숙박·대실 모두 [판매]/[마감] (고른 탭 안에서만 적용).
//
// 여기서 보는 것(실제 사이트는 열지 않는다 — 페이지를 흉내 낸 실행기로 확인):
//   ① 두 채널 모두 capabilities.dayuse === true (실행 전 차단이 풀린다)
//   ② 대실 탭 글자(디럭스·12시~18시(6시간)·판매/잔여)를 대실 상품으로 읽는다
//   ③ 여기어때 readMonth 가 숙박+대실을 함께 읽고, 대실 탭을 못 열면 **숙박 값을 대실로 둔갑시키지 않는다**
//   ④ 여기어때 대실 마감/열기 — /hire/ 주소로 가서 대실 탭 확인 → 날짜 선택 → [마감] → 재조회 확인
//   ⑤ 여기어때 대실 수량 — [판매설정] 화면의 잔여객실수 칸을 바꾸고 재조회로 2실 확인
//   ⑥ 꿀스테이 대실 마감 — 대실 탭 선택 → [대실 마감] → 재조회 확인
//   ⑦ 화면(public/app.js)은 실행기가 대실을 읽어 오면 '미지원'을 그리지 않는다
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sites = require('../lib/channels/executor/sites');
const executor = require('../lib/channels/executor');
const parsers = require('../lib/channels/executor/parsers');
const live = require('../lib/channels/live');

const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');

const MONTH = '2026-12';
const DATE = '2026-12-13';

// ---- ① 실행 능력 -------------------------------------------------------------
test('여기어때·꿀스테이 모두 대실(dayuse) 실행 능력이 켜져 있다', () => {
  for (const id of ['yeogi', 'kkulstay']) {
    const site = sites.byId(id);
    assert.equal(site.capabilities.dayuse, true, `${id} dayuse`);
    assert.equal(site.capabilities.open, true, `${id} open`);
    assert.equal(site.capabilities.close, true, `${id} close`);
    assert.ok(site.capabilities.allotment, `${id} allotment`);
  }
  // 실행 전 차단 게이트도 대실을 막지 않는다(숙박·대실 모두 통과)
  assert.deepEqual(executor.blockedTypes(sites.byId('yeogi'), { dayuse: { open: false } }), []);
  assert.deepEqual(executor.blockedTypes(sites.byId('yeogi'), { dayuse: { open: true, allotment: 2 } }), []);
  assert.deepEqual(executor.blockedTypes(sites.byId('kkulstay'), { dayuse: { open: false } }), []);
});

// ---- ② 대실 탭 글자 → 대실 상품 ----------------------------------------------
test('여기어때 대실 탭: 객실 이름이 같아도(디럭스·미니룸) 전부 대실 상품으로 읽는다', () => {
  // 실제 달력 칸에서 뽑는 순서: [날짜] 객실명 → 시간 → 상태 → 판매 N → 잔여 M → 금액
  const hire = ['13', '디럭스', '12시 ~ 18시(6시간)', '판매', '빠른', '판매 1', '잔여 2', '30,000',
    '미니룸', '12시 ~ 18시(6시간)', '마감', '판매 0', '잔여 1', '25,000'];
  const products = parsers.parseYeogiCell(hire, { tab: 'dayuse' });
  assert.equal(products.length, 2);
  assert.deepEqual(products.map((p) => p.type), ['dayuse', 'dayuse']);
  assert.equal(products[0].remaining, 2);
  assert.equal(products[0].sold, 1);
  assert.equal(products[0].price, 30000);
  assert.equal(products[0].open, true);
  assert.equal(products[1].open, false, '마감 배지');
  // 숙박 탭은 이름 그대로 — 디럭스는 deluxe, 시간 줄이 대실 상품을 만들지 않는다
  const stay = ['13', '미니룸', '17시 ~ 익일 11시', '판매', '판매 1', '잔여 0', '82,000',
    '디럭스', '17시 ~ 익일 11시', '마감', '판매 2', '잔여 1', '92,000'];
  const sp = parsers.parseYeogiCell(stay);
  assert.deepEqual(sp.map((p) => p.type), ['mini', 'deluxe']);
  assert.equal(sp[0].remaining, 0);
  assert.equal(sp[1].open, false);
});

test('꿀스테이 대실 탭: 같은 객실 이름도 대실로 묶고, 숙박 탭은 이름 그대로', () => {
  const lines = ['13', '변경', '마감', '디럭스', '판매0', '잔여2', '25,000 원'];
  const hire = parsers.parseKkulstayCell(lines, { tab: 'dayuse' });
  assert.equal(hire[0].type, 'dayuse');
  assert.equal(hire[0].open, false);
  assert.equal(hire[0].remaining, 2);
  const stay = parsers.parseKkulstayCell(lines);
  assert.equal(stay[0].type, 'deluxe');
});

// ---- 실행기 흉내 페이지 -------------------------------------------------------
//  실제 사이트를 열지 않고, 어댑터가 던지는 스크립트를 알아보고 그에 맞는 값을 돌려준다.
function fakePage(state) {
  const page = {
    calls: [],
    current: '',
    async goto(url) { this.calls.push(['goto', url]); this.current = url; },
    async url() { return this.current; },
    async waitFor() { return true; },
    async screenshot() { return null; },
    async eval(script) {
      const s = String(script);
      if (s.includes('window.__s.version === 3')) return true;
      // 로그인 확인(두 어댑터 모두 hasPw·venue 를 읽는다)
      if (s.includes('hasPw') && s.includes('venue')) return { url: this.current, hasPw: false, onLogin: false, venue: true };
      // 여기어때 달력 긁기
      if (s.includes('calendar-item-wrapper__information-contents')) {
        const hire = (/[?&]type=hire/.test(this.current) || /\/calendar\/hire\//.test(this.current));
        return {
          url: this.current, title: '예약캘린더', via: 'cell',
          tab: hire ? state.hireTab || '대실' : '숙박', tabs: state.hireTab === '없음' ? ['숙박'] : ['숙박', '대실'],
          cells: hire ? state.hireCells() : state.stayCells,
        };
      }
      // 꿀스테이 달력 긁기(ROOM·MARK 조건으로 칸을 고른다)
      if (s.includes('const ROOM =') && s.includes('dateIn')) {
        return { url: this.current, title: '판매캘린더', cells: state.kkulTab === 'dayuse' ? state.kkulDayuse() : state.kkulStay };
      }
      // 여기어때 활성 탭 확인
      if (s.includes('.segmented__item.is-active') && s.includes('tabs')) {
        const hire = (/[?&]type=hire/.test(this.current) || /\/calendar\/hire\//.test(this.current));
        if (hire && state.hireTab === '없음') return { url: this.current, tab: '숙박', tabs: ['숙박'], path: '/reservation/calendar/hire/' };
        return { url: this.current, tab: hire ? '대실' : '숙박', tabs: ['숙박', '대실'], path: this.current };
      }
      // 여기어때 탭 누르기(segmented__item 직접 클릭)
      if (s.includes("'.segmented__item, button, [role=\"tab\"]'")) {
        if (state.hireTab === '없음') return false;
        return true;
      }
      // 여기어때 날짜 칸(label[for="day13"]) 고르기
      if (s.includes("label[for=\"' + id + '\"]")) return state.days;
      // 여기어때 판매설정 화면의 줄 입력
      if (s.includes('calendar-setup-item__room-number')) {
        if (state.setupChanges) state.setupApplied = true;
        return state.setupChanges || [];
      }
      // 꿀스테이 날짜 고르기 / 여기어때 예전 경로(공통 도우미)
      if (s.includes('data-date="')) return { hits: state.days, via: 'data-date' };
      if (s.includes('const must =')) return { hits: state.days, via: 'grid' };
      // 확인창
      if (s.includes('const d = __s.dialog();')) { state.confirms = (state.confirms || 0) + 1; return true; }
      // 화면 증거
      if (s.includes('buttons: [...new Set(buttons)]')) return { url: this.current, title: 't', buttons: [], inputs: [], text: '' };
      // 글자로 누르기(clickByText) — 어떤 글자를 찾았는지 기록하고, 대실 마감/판매 설정을 흉내 낸다
      const m = /const labels = (\[[^\]]*\]);/.exec(s);
      if (m) {
        let labels = [];
        try { labels = JSON.parse(m[1]); } catch (_) { labels = []; }
        if (s.includes('input[type=\\"radio\\"],input[type=\\"checkbox\\"]')) return { chosen: false, labels: [] };
        const want = labels.find((l) => state.buttons.includes(l));
        if (!want) return { clicked: false, labels: state.buttons };
        state.clicks.push(want);
        if (want === '판매설정') state.setupOpened = true;
        if (want === '마감' || want === '대실 마감' || want === '숙박 마감') state.closed = true;
        if (want === '적용') state.setupApplied = true;
        return { clicked: true, label: want };
      }
      return null;
    },
  };
  return page;
}

function noonLines({ state: closed, remaining }) {
  return ['13', '디럭스', '12시 ~ 18시(6시간)', closed ? '마감' : '판매', '판매 0',
    '잔여 ' + remaining, '30,000'];
}

// ---- ③ 여기어때 readMonth: 숙박 + 대실 --------------------------------------
test('여기어때 readMonth: 숙박 달력과 대실(/hire/) 달력을 함께 읽는다', async () => {
  const state = {
    days: [13], buttons: [], clicks: [], hireTab: '대실',
    stayCells: [{ day: 13, lines: ['13', '미니룸', '17시 ~ 익일 11시', '판매', '판매 1', '잔여 0', '82,000'] }],
    hireCells: () => [{ day: 13, lines: noonLines({ state: false, remaining: 2 }) }],
  };
  const page = fakePage(state);
  const r = await sites.byId('yeogi').readMonth(page, { month: MONTH });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.tabs, { stay: 'ok', dayuse: 'ok' });
  const types = r.days[DATE].products.map((p) => p.type).sort();
  assert.deepEqual(types, ['dayuse', 'mini'], '숙박(미니룸)과 대실(디럭스)이 같은 날짜에 함께');
  const urls = page.calls.filter((c) => c[0] === 'goto').map((c) => c[1]);
  assert.ok(urls.some((u) => /[?&]type=stay/.test(u) && u.includes('month=2026-12')), '숙박 달력(?type=stay)');
  assert.ok(urls.some((u) => /[?&]type=hire/.test(u) && u.includes('month=2026-12')), '대실 달력(?type=hire)');

  // 이 값이 화면에 그대로 들어가면 대실 줄은 '미지원'이 아니라 실제 숫자로 그려진다
  const st = {};
  live.setMonth(st, 'yeogi', MONTH, r.days, { source: 'executor' });
  const view = live.channelView(st, 'yeogi', { date: DATE });
  assert.equal(view.types.dayuse.supported, true, '대실 상품을 읽었으면 supported=true');
  assert.equal(view.types.dayuse.remaining, 2);
});

test('여기어때: 대실 탭이 없으면 숙박 값을 대실로 둔갑시키지 않고 이유를 남긴다', async () => {
  const state = {
    days: [13], buttons: [], clicks: [], hireTab: '없음',
    stayCells: [{ day: 13, lines: ['13', '디럭스', '17시 ~ 익일 11시', '판매', '판매 1', '잔여 1', '92,000'] }],
    hireCells: () => [{ day: 13, lines: ['13', '디럭스', '17시 ~ 익일 11시', '판매', '판매 1', '잔여 1', '92,000'] }],
  };
  const page = fakePage(state);
  const r = await sites.byId('yeogi').readMonth(page, { month: MONTH });
  assert.equal(r.ok, true);
  assert.equal(r.tabs.dayuse, 'dayuse_unavailable');
  assert.equal(r.warnings.length, 1);
  assert.deepEqual(r.days[DATE].products.map((p) => p.type), ['deluxe'], '숙박 값만 남는다');
});

// ---- ④ 여기어때 대실 마감 -----------------------------------------------------
test('여기어때 대실 마감: /hire/ 대실 탭에서 날짜를 고르고 [마감] → 재조회로 확인', async () => {
  const state = {
    days: [13], buttons: ['판매', '마감', '판매설정', '적용'], clicks: [], hireTab: '대실',
    stayCells: [{ day: 13, lines: ['13', '미니룸', '17시 ~ 익일 11시', '판매', '판매 1', '잔여 0', '82,000'] }],
    hireCells: () => [{ day: 13, lines: noonLines({ state: state.closed === true, remaining: 2 }) }],
  };
  const page = fakePage(state);
  const r = await sites.byId('yeogi').apply(page, { dates: [DATE], rules: { dayuse: { open: false } }, allowWrite: true });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.applied, true, '재조회에서 대실 마감이 확인돼야 applied');
  assert.equal(r.evidence.steps[0].tab, '대실');
  assert.equal(r.evidence.steps[0].usedButton, '마감');
  assert.deepEqual(state.clicks.filter((c) => c === '마감'), ['마감']);
  const urls = page.calls.filter((c) => c[0] === 'goto').map((c) => c[1]);
  assert.ok(/[?&]type=hire/.test(urls[0]), '대실만 바꿀 때는 대실 달력부터 연다');
});

test('여기어때 숙박+대실 함께: 탭별로 나눠 실행하고 둘 다 재조회로 확인한다', async () => {
  const state = {
    days: [13], buttons: ['판매', '마감', '판매설정', '적용'], clicks: [], hireTab: '대실',
    stayCells: [{ day: 13, lines: ['13', '디럭스', '17시 ~ 익일 11시', '판매', '판매 1', '잔여 1', '92,000'] }],
    hireCells: () => [{ day: 13, lines: noonLines({ state: state.closed === true, remaining: 2 }) }],
  };
  const page = fakePage(state);
  const r = await sites.byId('yeogi').apply(page, {
    dates: [DATE], rules: { deluxe: { open: true }, dayuse: { open: true } }, allowWrite: true,
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.evidence.steps.map((s) => s.tab), ['숙박', '대실']);
  const urls = page.calls.filter((c) => c[0] === 'goto').map((c) => c[1]);
  assert.ok(urls.some((u) => /[?&]type=stay/.test(u)));
  assert.ok(urls.some((u) => /[?&]type=hire/.test(u)));
});

test('여기어때 [-] 로 0실까지 내리면(마감) — 0실 저장이 아니라 [마감] 버튼으로 닫는다', async () => {
  const state = {
    days: [13], buttons: ['판매', '마감', '판매설정', '적용'], clicks: [], hireTab: '대실',
    stayCells: [{ day: 13, lines: ['13', '디럭스', '17시 ~ 익일 11시', '판매', '판매 0', '잔여 1', '92,000'] }],
    hireCells: () => [{ day: 13, lines: noonLines({ state: state.closed === true, remaining: 2 }) }],
  };
  const page = fakePage(state);
  const r = await sites.byId('yeogi').apply(page, { dates: [DATE], rules: { dayuse: { open: false, allotment: 0 } }, allowWrite: true });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.applied, true, r.error);
  assert.ok(state.clicks.includes('마감'));
  assert.equal(state.clicks.includes('판매설정'), false, '0실은 판매설정 화면으로 가지 않는다');
});

// ---- ⑤ 여기어때 대실 수량 -----------------------------------------------------
test('여기어때 대실 수량: [판매설정] 화면에서 잔여객실수 2실로 → 재조회로 확인', async () => {
  const state = {
    days: [13], buttons: ['판매설정', '적용'], clicks: [], hireTab: '대실',
    setupChanges: ['dayuse:allotment=2(디럭스)'],
    stayCells: [{ day: 13, lines: ['13', '디럭스', '17시 ~ 익일 11시', '판매', '판매 0', '잔여 1', '92,000'] }],
    hireCells: () => [{ day: 13, lines: noonLines({ state: false, remaining: state.setupApplied ? 2 : 1 }) }],
  };
  const page = fakePage(state);
  const r = await sites.byId('yeogi').apply(page, { dates: [DATE], rules: { dayuse: { allotment: 2 } }, allowWrite: true });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.applied, true, r.error);
  assert.equal(r.evidence.steps[0].usedSettings, true);
  assert.deepEqual(r.evidence.steps[0].changes, ['dayuse:allotment=2(디럭스)']);
  assert.equal(r.evidence.verification[0].ok, true);
  assert.ok(state.clicks.includes('판매설정'));
});

// ---- ⑥ 꿀스테이 대실 마감 -----------------------------------------------------
test('꿀스테이 대실 마감: 대실 탭을 고르고 [대실 마감] → 재조회로 확인', async () => {
  const state = {
    days: [13], buttons: ['대실', '대실 마감', '숙박 마감', '숙박 판매', '대실 판매', '적용'], clicks: [],
    kkulTab: 'stay',
    kkulStay: [{ date: DATE, lines: ['13', '변경', '마감', '디럭스', '판매 0', '잔여 2', '70,000 원'] }],
    kkulDayuse: () => [{ date: DATE, lines: ['13', '변경', state.closed ? '마감' : '판매', '디럭스', '판매 0', '잔여 2', '25,000 원'] }],
  };
  // 탭 선택은 clickByText('대실') → 서버가 탭을 바꾼 것처럼 기록한다
  const page = fakePage(state);
  const origin = page.eval.bind(page);
  page.eval = async (s) => {
    const out = await origin(s);
    if (/const labels = (\[[^\]]*\]);/.test(String(s)) && state.clicks[state.clicks.length - 1] === '대실') state.kkulTab = 'dayuse';
    if (String(s).includes('const ROOM =') && state.kkulTab === 'dayuse') state.kkulTab = 'dayuse';
    return out;
  };
  const r = await sites.byId('kkulstay').apply(page, { dates: [DATE], rules: { dayuse: { open: false } }, allowWrite: true, month: MONTH });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.applied, true, r.error);
  assert.ok(state.clicks.includes('대실'), '대실 탭을 골랐다');
  assert.ok(state.clicks.includes('대실 마감'), '[대실 마감]을 눌렀다');
  assert.deepEqual(r.evidence.steps.tabs, ['dayuse']);
  assert.equal(r.evidence.verification[0].type, 'dayuse');
  assert.equal(r.evidence.verification[0].ok, true);
});

// ---- ⑦ 화면: 대실 '미지원' 해제 ----------------------------------------------
function fnBody(name) {
  const i = app.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `${name} 함수가 없습니다`);
  const j = app.indexOf('\n}\n', i);
  assert.ok(j > i, `${name} 함수 끝을 찾지 못했습니다`);
  return app.slice(i, j + 2);
}

test('UI: 대실 줄의 미지원은 "실행기가 읽어 온 값이 없음"일 때만 — 능력값으로 숨기지 않는다', () => {
  const row = fnBody('chvRowModel');
  assert.match(row, /if \(live && live\.unsupported\) return \{ unsupported: true, source: 'live' \}/);
  const cards = fnBody('renderChvCards');
  // 아고다만 실제로 대실 상품이 없어 고정 '미지원' — 여기어때·꿀스테이는 값이 오면 그대로 그린다
  assert.match(cards, /if \(m\.unsupported \|\| \(ch === 'agoda' && t\.id === 'dayuse'\)\)/);
  assert.doesNotMatch(cards, /ch === 'yeogi'[^\n]*미지원/);
  assert.doesNotMatch(cards, /ch === 'kkulstay'[^\n]*미지원/);
});

test('UI 데이터: 여기어때·꿀스테이 대실 값을 읽으면 supported=true 로 내려간다(미지원 아님)', () => {
  const st = {};
  live.setMonth(st, 'yeogi', MONTH, { [DATE]: { products: [{ name: '디럭스', type: 'dayuse', state: '판매', remaining: 2, price: 30000, sold: 0 }] } }, { source: 'executor' });
  live.setMonth(st, 'kkulstay', MONTH, { [DATE]: { products: [{ name: '디럭스', type: 'dayuse', state: '마감', remaining: 1, price: 25000, sold: 0 }] } }, { source: 'executor' });
  for (const id of ['yeogi', 'kkulstay']) {
    const view = live.channelView(st, id, { date: DATE });
    assert.equal(view.types.dayuse.supported, true, `${id} 대실 supported`);
    assert.equal(view.summary.unsupported.includes('dayuse'), false, `${id} 미지원 목록에 대실 없음`);
  }
});
