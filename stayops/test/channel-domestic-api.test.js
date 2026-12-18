// StayOps — 국내 숙박 3채널(놀·여기어때·꿀스테이) 2026-12-18 개편 대응 테스트. Run: npm test
//
// 왜 필요한가(2026-12-18 실서버 evidence):
//   · 놀: 공지 팝업·온보딩 모달이 달력을 덮어 실패 → 팝업 닫기 + 내부 재고 JSON API 우선 읽기 + DOM fallback.
//   · 여기어때: 예약캘린더 주소가 경로형(/reservation/calendar/stay/2026-12)에서 쿼리형
//     (?type=stay&month=2026-12)으로 바뀌어 404 가 났고, 이미 로그인된 /login 리다이렉트를 실패로 오판했다.
//   · 꿀스테이: 달력 칸이 div.col.cell 이라 공통 selectDays 의 '가장 안쪽 덩어리'가 날짜를 놓쳐
//     close-today 날짜 선택이 실패했다 → 사이트 전용 selectDates 로 교체.
//
// 실제 사이트는 열지 않는다 — 가짜 page.eval 응답만 쓴다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const nol = require('../lib/channels/executor/sites/nol');
const yeogi = require('../lib/channels/executor/sites/yeogi');
const kkul = require('../lib/channels/executor/sites/kkulstay');
const parsers = require('../lib/channels/executor/parsers');

// ---------- 놀(NOL) ----------------------------------------------------------
test('놀 내부 재고 API 매핑: 상태(판매/매진/마감) · 대실(RENT·긴대실) · 미등록 제외', () => {
  const base = { roomtypeName: '디럭스', rulesetName: '디럭스', bookingRate: 92000, rackRate: 0, reservableQuantity: 0, soldQuantity: 3, saleOpen: true, onService: true };
  const sale = nol.productFromInventory({ ...base, inventoryStatus: 'SALE', reservableQuantity: 2, soldQuantity: 1 });
  assert.equal(sale.state, '판매');
  assert.equal(sale.open, true);
  assert.equal(sale.price, 92000);
  assert.equal(sale.remaining, 2);
  assert.equal(sale.sold, 1);
  assert.equal(sale.type, 'deluxe');

  const sold = nol.productFromInventory({ ...base, inventoryStatus: 'SOLD_OUT' });
  assert.equal(sold.state, '매진');
  assert.equal(sold.open, true, '매진은 판매 중·잔여 0');
  assert.equal(sold.remaining, 0);

  const closed = nol.productFromInventory({ ...base, inventoryStatus: 'CLOSE', saleOpen: false, reservableQuantity: 1 });
  assert.equal(closed.state, '마감');
  assert.equal(closed.open, false);

  assert.equal(nol.productFromInventory({ ...base, inventoryStatus: 'UNREGISTERED' }), null, '미등록은 상품이 아니다');
  const rent = nol.productFromInventory({ ...base, inventoryStatus: 'SALE', useType: 'RENT', roomtypeName: '긴대실 5시간', rulesetName: '긴대실 5시간', bookingRate: 35000 });
  assert.equal(rent.type, 'dayuse');
  assert.equal(nol.productFromInventory({ ...base, inventoryStatus: 'SALE', roomtypeName: '미니룸', rulesetName: '미니룸' }).type, 'mini');
});

test('놀 월 범위(monthRange): 12월 31일 · 2월 말일', () => {
  assert.deepEqual(nol.monthRange('2026-12'), { start: '2026-12-01', end: '2026-12-31' });
  assert.deepEqual(nol.monthRange('2026-02'), { start: '2026-02-01', end: '2026-02-28' });
  assert.equal(nol.monthRange('202612'), null);
});

function nolPage({ api, cells } = {}) {
  const state = { gotos: [], dismissed: 0, scraped: 0, selected: 0 };
  const page = {
    state,
    async goto(url) { state.gotos.push(url); },
    async url() { return 'https://partner.yanolja.com/sale/motel/calendar'; },
    async waitFor() { return true; },
    async screenshot() { return null; },
    async mouseClick() {},
    async eval(script) {
      const s = String(script);
      if (s.includes('window.__s.version === 3')) return true;
      if (s.includes('hasPw') && s.includes('venue')) return { url: 'https://partner.yanolja.com/sale/motel/calendar', hasPw: false, onLogin: false, venue: true };
      if (s.includes('다시 보지 않기')) { state.dismissed += 1; return { clicked: ['온보딩:다시 보지 않기', '공지:X'], noticeClose: { x: 10, y: 10 } }; }
      if (s.includes('atoken') && s.includes('useType')) { // readMonthApi
        if (api === 'no_token') return { ok: false, code: 'no_token', reason: 'atoken 쿠키가 없습니다.' };
        return {
          ok: true,
          out: {
            STAY: { status: 200, inventories: [
              { date: '2026-12-20', useType: 'STAY', inventoryStatus: 'SALE', roomtypeName: '디럭스', rulesetName: '디럭스', bookingRate: 51000, reservableQuantity: 2, soldQuantity: 0, saleOpen: true, onService: true },
              { date: '2026-12-20', useType: 'STAY', inventoryStatus: 'SALE', roomtypeName: '긴대실 5시간', rulesetName: '긴대실 5시간', bookingRate: 35000, reservableQuantity: 1, soldQuantity: 0, saleOpen: true, onService: true },
              { date: '2026-12-20', useType: 'STAY', inventoryStatus: 'UNREGISTERED', roomtypeName: '미니룸', rulesetName: '미니룸' },
            ] },
            RENT: { status: 200, inventories: [
              { date: '2026-12-20', useType: 'RENT', inventoryStatus: 'CLOSE', roomtypeName: '긴대실 5시간', rulesetName: '긴대실 5시간', bookingRate: 35000, reservableQuantity: 1, soldQuantity: 0, saleOpen: false, onService: true },
            ] },
          },
        };
      }
      if (s.includes('__s.bodyText()') && s.includes('padStart')) return '2026-12'; // moveToMonth 표시 월
      if (s.includes('const linesOf') && s.includes('looksLikeCell')) {
        state.scraped += 1;
        return { url: 'https://partner.yanolja.com/sale/motel/calendar', title: 't', via: 'dateCell', cells: cells || [
          ['12.20', '판매', '디럭스(넷플릭스 시청 가능)', '17-11시', '51,000원', '예약 0 / 재고 2', '51,000원'],
          ['21', '마감', '미니룸(넷플릭스 시청 가능)', '17-11시', '47,000원', '예약 1 / 재고 1', '47,000원'],
        ] };
      }
      if (s.includes("'[class*=\"DataCalendar-dateCell\"]'") && s.includes('const days')) { state.selected += 1; return [20]; }
      if (s.includes('id=\"checkbox\"') && s.includes('DataCalendar')) return [20];
      return null;
    },
  };
  return page;
}

test('놀 readMonth: 내부 JSON API 우선 — 팝업을 닫고 API 로 읽는다(DOM 안 긁음)', async () => {
  const page = nolPage({ api: 'ok' });
  const r = await nol.readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.source, 'api');
  assert.equal(r.tabs.stay, 'ok');
  assert.equal(r.tabs.dayuse, 'ok');
  assert.equal(page.state.dismissed, 1, '팝업·온보딩을 먼저 닫는다');
  assert.equal(page.state.scraped, 0);
  const prods = r.days['2026-12-20'].products;
  const byType = Object.fromEntries(prods.map((p) => [p.type + (p.open ? ':open' : ':closed'), p]));
  assert.ok(byType['deluxe:open'], '디럭스 판매');
  assert.ok(byType['dayuse:open'] || byType['dayuse:closed'], '대실');
});

test('놀 readMonth: 내부 API 실패 시 DOM fallback 으로 읽는다(via dateCell)', async () => {
  const page = nolPage({ api: 'no_token' });
  const r = await nol.readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.source, 'executor');
  assert.equal(r.via, 'dateCell');
  assert.equal(page.state.scraped, 1);
  assert.ok(r.days['2026-12-20'], '12.20 칸을 날짜로 읽는다');
  assert.equal(r.days['2026-12-20'].products.length, 1);
  assert.equal(r.days['2026-12-20'].products[0].type, 'deluxe');
  assert.equal(r.days['2026-12-21'].products[0].open, false, '마감');
  assert.equal(r.days['2026-12-21'].products[0].type, 'mini');
  assert.match(r.warnings[0], /내부 API 대신/);
});

test('놀 selectDates: DataCalendar-dateCell 의 날짜 숫자로 고른다', async () => {
  const page = nolPage({ api: 'ok' });
  const r = await nol.selectDates(page, ['2026-12-20'], '2026-12');
  assert.equal(r.ok, true);
  assert.deepEqual(r.hits, [20]);
  assert.equal(r.via, 'dateCell');
});

test('놀 dismissPopups: 합성 클릭이 안 닫으면 실제 마우스로 공지 X 한 번 더 누른다', async () => {
  let mouse = 0;
  let still = true;
  const page = {
    async mouseClick() { mouse += 1; },
    async eval(s) {
      const t = String(s);
      if (t.includes('다시 보지 않기')) return { clicked: [], noticeClose: { x: 1418, y: 109 } };
      if (t.includes('.MuiDialog-root')) { const v = still; still = false; return v; }
      return null;
    },
  };
  const r = await nol.dismissPopups(page);
  assert.ok(r.dismissed.includes('공지:X(마우스)'));
  assert.equal(mouse, 1);
});

// ---------- 여기어때 ----------------------------------------------------------
test('여기어때 calendarUrl: 2026-12-18 개편 주소는 쿼리형(?type=stay|hire&month=)', () => {
  assert.equal(yeogi.calendarUrl('2026-12', 'stay'), 'https://ad.goodchoice.kr/reservation/calendar?type=stay&month=2026-12');
  assert.equal(yeogi.calendarUrl('2026-12', 'dayuse'), 'https://ad.goodchoice.kr/reservation/calendar?type=hire&month=2026-12');
  assert.ok(yeogi.API_GOODS('stay', '2026-12').endsWith('/goods/2/202612'));
  assert.ok(yeogi.API_GOODS('dayuse', '2026-12').endsWith('/goods/1/202612'));
});

test('여기어때 상태 속성(data-status): sale=판매 · red=마감 · gray=매진', () => {
  assert.deepEqual(yeogi.statusInfo('sale'), { state: '판매', open: true });
  assert.deepEqual(yeogi.statusInfo('red'), { state: '마감', open: false });
  assert.deepEqual(yeogi.statusInfo('gray'), { state: '매진', open: true });
  assert.equal(yeogi.statusInfo('attention'), null);
});

function yeogiPage({ closed = false, loggedIn = true, days } = {}) {
  const state = { gotos: [], statusClicked: [], confirms: 0 };
  const page = {
    state,
    async goto(url) { state.gotos.push(url); this.current = url; },
    async url() { return this.current || ''; },
    async waitFor() { return true; },
    async screenshot() { return null; },
    async eval(script) {
      const s = String(script);
      if (s.includes('window.__s.version === 3')) return true;
      if (s.includes('err404') && s.includes('venue')) {
        if (!loggedIn) return { url: 'https://ad.goodchoice.kr/login', title: '로그인', hasPw: true, onLogin: true, venue: false, err404: false };
        const title = /type=hire/.test(this.current || '') ? '예약캘린더_대실 | 마케팅센터' : '예약캘린더_숙박 | 마케팅센터';
        return { url: this.current, title, hasPw: false, onLogin: false, venue: true, err404: false };
      }
      if (s.includes('fromTitle') && s.includes('tabs')) {
        const hire = /[?&]type=hire/.test(this.current || '');
        return { url: this.current, tab: hire ? '대실' : '숙박', tabs: ['숙박', '대실'], path: '/reservation/calendar', title: hire ? '예약캘린더_대실' : '예약캘린더_숙박' };
      }
      if (s.includes('dayEls') && s.includes('data-ui="calendar-day"')) {
        const hire = /[?&]type=hire/.test(this.current || '');
        if (days) return { url: this.current, title: '예약캘린더', via: 'day', days: days(hire), cells: [] };
        const stay = [{
          day: 19, disabled: false, rooms: [
            { status: 'gray', lines: ['미니룸', '17시 ~ 다음날 11시', '매진', '판매 2', '잔여 0', '82,000원'] },
            { status: closed ? 'red' : 'sale', lines: ['디럭스', '17시 ~ 다음날 11시', closed ? '마감' : '판매', '판매 2', closed ? '잔여 1' : '잔여 3', '92,000원'] },
          ],
        }];
        const hireDays = [{
          day: 19, disabled: false, rooms: [
            { status: closed ? 'red' : 'sale', lines: ['긴~대실(5시간)', '12시 ~ 26시(5시간)', closed ? '마감' : '판매', '판매 1', closed ? '잔여 1' : '잔여 1', '35,000원'] },
          ],
        }];
        return { url: this.current, title: '예약캘린더', via: 'day', days: hire ? hireDays : stay, cells: [] };
      }
      if (s.includes('label.day-hit') && s.includes('calendar-day')) return [19];
      if (s.includes('button.status-button')) {
        const m = /=== "([^"]+)"/.exec(s);
        const label = m ? m[1] : '마감';
        state.statusClicked.push(label);
        return { clicked: true, label };
      }
      if (s.includes('const d = __s.dialog();')) { state.confirms += 1; return true; }
      return null;
    },
  };
  return page;
}

test('여기어때 readMonth: 새 data-ui 달력에서 숙박·대실을 읽고 상태 속성·가격을 맞춘다', async () => {
  const page = yeogiPage();
  const r = await yeogi.readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.tabs, { stay: 'ok', dayuse: 'ok' });
  const prods = r.days['2026-12-19'].products;
  const stayMini = prods.find((p) => p.type === 'mini');
  assert.equal(stayMini.state, '매진');
  assert.equal(stayMini.open, true);
  assert.equal(stayMini.remaining, 0);
  assert.equal(stayMini.price, 82000);
  const stayDeluxe = prods.filter((p) => p.type === 'deluxe');
  assert.equal(stayDeluxe.length, 1);
  assert.equal(stayDeluxe[0].state, '판매');
  assert.equal(stayDeluxe[0].price, 92000);
  const dayuse = prods.find((p) => p.type === 'dayuse');
  assert.ok(dayuse, '긴~대실(5시간) 도 대실 상품으로 읽는다');
  assert.equal(dayuse.name, '긴~대실(5시간)');
  assert.equal(dayuse.price, 35000);
  assert.equal(dayuse.open, true);
  assert.ok(page.state.gotos[0].includes('type=stay&month=2026-12'));
  assert.ok(page.state.gotos.some((u) => u.includes('type=hire&month=2026-12')));
});

test('여기어때 login: 이미 로그인돼 /login 이 대시보드로 넘어가면 실패가 아니라 성공(already)', async () => {
  let fills = 0;
  const page = {
    state: { gotos: [] },
    async goto(u) { this.state.gotos.push(u); this.current = u; },
    async eval(script) {
      const s = String(script);
      if (s.includes('err404') && s.includes('venue')) return { url: 'https://ad.goodchoice.kr/dashboard', title: '오늘 객실 현황', hasPw: false, onLogin: false, venue: true, err404: false };
      if (s.includes("document.querySelectorAll('input').map((el, i)")) { fills += 1; return [{ index: 0, type: 'text', name: 'uid', placeholder: '', visible: true }]; }
      return null;
    },
  };
  const r = await yeogi.login(page, { loginId: 'id', password: 'pw' });
  assert.equal(r.ok, true);
  assert.equal(r.already, true);
  assert.equal(fills, 0, '이미 로그인돼 있으면 입력칸을 채우지 않는다');
});

test('여기어때 apply 대실 마감: 새 달력에서 날짜를 고르고 button.status-button [마감] → 재조회 확인', async () => {
  const page = yeogiPage({ closed: false });
  // 상태 버튼을 누르면 서버가 닫힌 것처럼: closed 플래그를 가짜 페이지에 반영
  const origEval = page.eval.bind(page);
  let isClosed = false;
  page.eval = async (script) => {
    const s = String(script);
    if (s.includes('button.status-button')) { isClosed = true; page.state.statusClicked.push('마감'); return { clicked: true, label: '마감' }; }
    if (s.includes('dayEls') && s.includes('data-ui="calendar-day"')) {
      const hire = /[?&]type=hire/.test(page.current || '');
      const stay = [{ day: 19, disabled: false, rooms: [{ status: 'sale', lines: ['디럭스', '17시 ~ 다음날 11시', '판매', '판매 0', '잔여 1', '92,000원'] }] }];
      const days = hire ? [{ day: 19, disabled: false, rooms: [{ status: isClosed ? 'red' : 'sale', lines: ['긴~대실(5시간)', '12시 ~ 26시(5시간)', isClosed ? '마감' : '판매', '판매 1', '잔여 1', '35,000원'] }] }] : stay;
      return { url: page.current, title: '예약캘린더', via: 'day', days, cells: [] };
    }
    return origEval(script);
  };
  const r = await yeogi.apply(page, { dates: ['2026-12-19'], rules: { dayuse: { open: false } }, allowWrite: true });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.applied, true, '재조회에서 마감 확인');
  assert.equal(r.evidence.steps[0].usedButton, '마감');
  assert.ok(page.state.statusClicked.includes('마감'));
  assert.ok(page.state.gotos[0].includes('type=hire'));
});

// ---------- 꿀스테이 ----------------------------------------------------------
test('꿀스테이 selectDates: div.col.cell 의 span.number 로 날짜를 고른다(공통 selectDays 대체)', async () => {
  let seen = null;
  const page = {
    async eval(s) {
      const t = String(s);
      if (t.includes('div.col.cell') && t.includes('span.number')) { seen = t; return [13]; }
      return [];
    },
  };
  const r = await kkul.selectDates(page, ['2026-12-13'], '2026-12');
  assert.equal(r.ok, true);
  assert.deepEqual(r.hits, [13]);
  assert.equal(r.via, 'cell');
  assert.ok(seen && seen.includes('rgb(255,238,238)'), '이미 선택된 칸은 다시 누르지 않는다(선택 해제 방지)');
});

test('꿀스테이 내부 매출 API 파서: 숙박/대실 item_type 과 sale_yn·잔여·판매가를 옮긴다', () => {
  const json = { result: { daily_room_sales: [{ date: '20261218', room_sales: [
    { room_name: '디럭스', item_type: '010102', sale_yn: 'Y', total_amount: 1, sales_amount: 0, discount_price: 55000, standard_price: 55000 },
    { room_name: '미니룸', item_type: '010102', sale_yn: 'N', total_amount: 0, sales_amount: 0, discount_price: 50000, standard_price: 50000 },
  ] }] } };
  const days = kkul.parseKkulstaySalesApi(json, { tab: 'stay' });
  assert.equal(days['2026-12-18'].products.length, 2);
  assert.equal(days['2026-12-18'].products[0].type, 'deluxe');
  assert.equal(days['2026-12-18'].products[0].open, true);
  assert.equal(days['2026-12-18'].products[0].price, 55000);
  assert.equal(days['2026-12-18'].products[1].type, 'mini');
  assert.equal(days['2026-12-18'].products[1].state, '마감');
  const hire = kkul.parseKkulstaySalesApi(json, { tab: 'dayuse' });
  assert.equal(hire['2026-12-18'].products[0].type, 'dayuse');
});

test('꿀스테이 달력 글자(실제 칸 모양) 파싱: 18일 디럭스/미니룸 판매·잔여', () => {
  const lines = ['18', '변경', '판매', '디럭스', '판매0', '55,000 원', '잔여1', '17시 ~ 익일 11시',
    '판매', '미니룸', '판매0', '50,000 원', '잔여1', '17시 ~ 익일 11시'];
  const ps = parsers.parseKkulstayCell(lines, { tab: 'stay' });
  assert.equal(ps.length, 2);
  assert.deepEqual(ps.map((p) => [p.name, p.type, p.open, p.price, p.remaining]), [
    ['디럭스', 'deluxe', true, 55000, 1],
    ['미니룸', 'mini', true, 50000, 1],
  ]);
});
