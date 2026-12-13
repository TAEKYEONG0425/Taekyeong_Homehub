// 퇴실일(체크아웃 당일) 연장 손님 2줄 유지·자동 소멸 테스트 — Node 내장만 사용. Run: npm test
//
// 태경님 요청(2026-12-13):
//  - 퇴실일 11시에 연장한 손님은 연장 끝 시각(최대 16:00)까지 호실 카드에 남는다.
//  - 그 방에 오늘 새 예약(대실·숙박)이 있으면 위=어제 연장 건(노랑)/아래=오늘 예약 2줄,
//    없으면 연장 줄 하나. 연장 끝 시각이 지나면 저절로 사라진다.
//  - 연장 줄의 [퇴실]을 누르면 즉시 checkedOut — 연장 줄만 사라지고 오늘 예약 줄은 그대로.
//  - 화면 표시 전용: 오늘 배정·잔여 호실·방 이동 판정에 끼어들지 않는다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const C = require('../public/checkout-extension.js');
const R = require('../public/room-card.js');

const ROOM = { id: 'R301', number: '301', typeId: 'DLX' };
const KST = (s) => new Date(Date.parse(s + '+09:00'));

const TODAY = '2026-12-13';   // 영업일(퇴실일)
const YESTERDAY = '2026-12-12';

// 어제 입실 → 오늘 퇴실, 5시간 연장(16:00)을 해 둔 숙박
const carryStay = (over) => Object.assign({
  id: 'B-CARRy', roomId: 'R301', typeId: 'DLX', kind: 'stay', status: 'confirmed',
  guestName: '어제손님', checkIn: YESTERDAY, checkOut: TODAY,
  extension: { minutes: 300, until: '16:00', payment: 'paid' },
}, over || {});

// 오늘 새 예약
const todayStay = (over) => Object.assign({
  id: 'B-TODAY', roomId: 'R301', typeId: 'DLX', kind: 'stay', status: 'confirmed',
  guestName: '오늘손님', checkIn: TODAY, checkOut: '2026-12-14',
}, over || {});
const todayDayuse = (over) => Object.assign({
  id: 'D-TODAY', roomId: 'R301', kind: 'dayuse', status: 'confirmed',
  guestName: '대실손님', checkIn: TODAY, checkOut: TODAY,
  timeRange: { startHour: 15, endHour: 20 },
}, over || {});

const at = (hhmm) => KST(TODAY + 'T' + hhmm + ':00');

// ---- 판정 규칙 (checkout-extension.js) -----------------------------------------
test('연장 끝 시각: 11:00 + 연장 분, 최대 16:00 상한', () => {
  assert.equal(C.extensionEndText(carryStay({ extension: { minutes: 300 } })), '16:00');
  assert.equal(C.extensionEndText(carryStay({ extension: { minutes: 90 } })), '12:30');
  assert.equal(C.extensionEndText(carryStay({ extension: { minutes: 180 } })), '14:00');
  // 16:00을 넘는 값이 와도 16:00에서 자른다(현장 최대 5시간)
  assert.equal(C.extensionEndText(carryStay({ extension: { minutes: 600 } })), '16:00');
  // minutes 없이 until만 있는 예전 데이터도 읽는다
  assert.equal(C.extensionEndText(carryStay({ extension: { until: '14:00' } })), '14:00');
  assert.equal(C.extensionEndText(carryStay({ extension: null })), '');
});

test('11:00 ~ 연장 끝 시각까지만 카드에 남는다 (그 전·그 뒤는 없음)', () => {
  const b = carryStay({ extension: { minutes: 300 } }); // 16:00
  const on = (hhmm) => C.isCarryOver(b, { date: TODAY, now: at(hhmm) });
  assert.equal(on('10:59'), false, '11:00 이전(아직 어제 영업일)에는 연장 줄이 없다');
  assert.equal(on('11:00'), true);
  assert.equal(on('12:00'), true);
  assert.equal(on('15:59'), true);
  assert.equal(on('16:00'), false, '16:00이 되면 저절로 사라진다');
  assert.equal(on('17:00'), false);
  // 1시간 30분 연장은 12:30에 사라진다
  const short = carryStay({ extension: { minutes: 90 } });
  assert.equal(C.isCarryOver(short, { date: TODAY, now: at('12:29') }), true);
  assert.equal(C.isCarryOver(short, { date: TODAY, now: at('12:30') }), false);
});

test('퇴실일·숙박·연장 조건을 모두 만족할 때만 연장 줄', () => {
  const opts = (hhmm) => ({ date: TODAY, now: at(hhmm || '13:00') });
  assert.equal(C.isCarryOver(carryStay(), opts()), true);
  // 퇴실일이 아니면(아직 묵는 중·이미 지난 날) 연장 줄 아님
  assert.equal(C.isCarryOver(carryStay({ checkOut: '2026-12-14' }), opts()), false);
  assert.equal(C.isCarryOver(carryStay(), { date: YESTERDAY, now: KST(YESTERDAY + 'T13:00:00') }), false);
  // 연장이 없으면 11:00에 그냥 빠진다
  assert.equal(C.isCarryOver(carryStay({ extension: null }), opts()), false);
  // 이미 퇴실(checkedOut)했으면 바로 없음
  assert.equal(C.isCarryOver(carryStay({ checkedOut: true, checkedOutDate: TODAY }), opts()), false);
  // 취소된 예약도 없음
  assert.equal(C.isCarryOver(carryStay({ status: 'cancelled' }), opts()), false);
  // 대실은 체크아웃 연장 대상이 아니다
  assert.equal(C.isCarryOver(todayDayuse({ extension: { minutes: 300 } }), opts()), false);
  // 1박 이상 숙박만(입실일 = 퇴실일인 당일 건은 제외)
  assert.equal(C.isCarryOver(carryStay({ checkIn: TODAY, checkOut: TODAY }), opts()), false);
});

test('연장 줄 목록은 원본 예약을 건드리지 않는다(복사본에 표시만)', () => {
  const b = carryStay();
  const list = C.carryOverBookings([b, todayStay()], { date: TODAY, now: at('13:00') });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, b.id);
  assert.equal(list[0].carryOver, true, '화면 표시용 표식');
  assert.equal(b.carryOver, undefined, '원본 예약에는 표식이 남지 않는다');
  assert.deepEqual(b.extension, { minutes: 300, until: '16:00', payment: 'paid' });
});

test('1분 감시 서명: 남아 있는 연장 줄이 달라지면 값이 바뀐다', () => {
  const b = carryStay(); // 16:00
  const s1210 = C.signature([b], { date: TODAY, now: at('12:10') });
  const s1559 = C.signature([b], { date: TODAY, now: at('15:59') });
  const s1600 = C.signature([b], { date: TODAY, now: at('16:00') });
  assert.equal(s1210, s1559, '같은 연장 줄이면 서명도 같다(불필요한 다시 그리기 없음)');
  assert.notEqual(s1559, s1600, '연장 끝 시각이 지나면 서명이 바뀐다(카드판 다시 그리기)');
  assert.equal(s1600, '');
  assert.equal(C.signature([b], { date: TODAY, now: at('10:59') }), '', '11:00 전에는 연장 줄 없음');
});

// ---- 호실 카드 2줄 (room-card.js) ----------------------------------------------
test('오늘 예약이 없으면 연장 줄 하나 — 노란 연장 카드', () => {
  const hits = C.carryOverBookings([carryStay()], { date: TODAY, now: at('13:00') });
  const card = R.buildCard({ room: ROOM, hits, date: TODAY });
  assert.equal(card.cellCount, 1);
  assert.equal(card.cells[0].kind, 'carry');
  assert.equal(card.cells[0].carryOver, true);
  assert.equal(card.carryOverCount, 1);
  assert.equal(card.cells[0].extText, '연장 5시간 (16:00) · 결제완료');
  assert.equal(R.cellTone(card.cells[0].booking), 'ext', '연장 카드는 노란색(ext)');
  assert.equal(card.move, false);
});

test('오늘 숙박 예약이 있으면 위=연장 줄(노랑) / 아래=오늘 예약 2줄', () => {
  const hits = C.carryOverBookings([carryStay()], { date: TODAY, now: at('13:00') }).concat([todayStay()]);
  const card = R.buildCard({ room: ROOM, hits, date: TODAY });
  assert.equal(card.cellCount, 2);
  assert.deepEqual(card.cells.map(c => c.kind), ['carry', 'stay'], '위 연장 · 아래 오늘 예약');
  assert.deepEqual(card.cells.map(c => c.bookingId), ['B-CARRy', 'B-TODAY']);
  assert.equal(card.cells[0].extText, '연장 5시간 (16:00) · 결제완료');
  assert.equal(card.cells[1].extText, '', '오늘 예약에는 연장 바가 묻지 않는다');
  // 연장 줄은 오늘 예약과 겹쳐도 '방 이동' 경고가 아니다
  assert.equal(card.move, false);
});

test('오늘 대실 예약과도 위=연장 줄 / 아래=대실 2줄', () => {
  const hits = C.carryOverBookings([carryStay()], { date: TODAY, now: at('13:00') }).concat([todayDayuse()]);
  const card = R.buildCard({ room: ROOM, hits, date: TODAY });
  assert.equal(card.cellCount, 2);
  assert.deepEqual(card.cells.map(c => c.kind), ['carry', 'dayuse']);
  assert.equal(card.cells[1].isDayuse, true);
  assert.equal(card.move, false);
});

test('연장 줄은 오늘 배정·잔여 계산에 끼지 않는다 (표시 전용)', () => {
  // 연장 줄만 있는 방: 카드에는 줄이 있지만 '오늘 예약으로 찬 방'(occupied)은 아니다
  const hits = C.carryOverBookings([carryStay()], { date: TODAY, now: at('13:00') });
  const card = R.buildCard({ room: ROOM, hits, date: TODAY });
  assert.equal(card.occupied, false, '연장 줄은 방을 잡고 있지 않다 — 잔여 호실 그대로');
  assert.equal(card.stays.length, 0, '오늘 숙박 목록에 섞이지 않는다');
  assert.equal(card.move, false, '방 이동 경고도 없다');
  // 오늘 예약이 있으면 그 예약만 오늘 숙박으로 센다
  const both = R.buildCard({
    room: ROOM,
    hits: C.carryOverBookings([carryStay()], { date: TODAY, now: at('13:00') }).concat([todayStay()]),
    date: TODAY,
  });
  assert.deepEqual(both.stays.map(b => b.id), ['B-TODAY']);
});

test('[퇴실]하면 연장 줄만 사라지고 오늘 예약 줄은 그대로', () => {
  const carry = carryStay();
  const today = todayStay();
  const opts = { date: TODAY, now: at('13:00') };
  const before = R.buildCard({ room: ROOM, hits: C.carryOverBookings([carry, today], opts).concat([today]), date: TODAY });
  assert.equal(before.cellCount, 2);
  // [퇴실] → checkedOut (앱의 toggleCheckout과 같은 상태)
  const checked = { ...carry, checkedOut: true, checkedOutDate: TODAY };
  const after = R.buildCard({ room: ROOM, hits: C.carryOverBookings([checked, today], opts).concat([today]), date: TODAY });
  assert.equal(after.carryOverCount, 0, '퇴실하면 연장 줄이 즉시 사라진다');
  assert.equal(after.cellCount, 1);
  assert.equal(after.cells[0].bookingId, 'B-TODAY', '오늘 예약 줄은 그대로 남는다');
});

test('연장 끝 시각이 지나면 연장 줄이 저절로 사라지고 오늘 예약만 남는다', () => {
  const b = carryStay();
  const now = at('16:00');
  const hits = C.carryOverBookings([b, todayStay()], { date: TODAY, now }).concat([todayStay()]);
  const card = R.buildCard({ room: ROOM, hits, date: TODAY });
  assert.equal(card.carryOverCount, 0);
  assert.equal(card.cellCount, 1);
  assert.equal(card.cells[0].bookingId, 'B-TODAY');
});

// ---- 화면 배선 (index.html · app.js · style.css) --------------------------------
const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');

function rule(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp('(?:^|\\n)' + esc + '\\s*(?:,[^{]*)?\\{([^}]*)\\}', 'm').exec(css);
  return m ? m[0] : '';
}
function fnBody(name) {
  const start = app.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' 함수가 없습니다');
  let depth = 0, i = app.indexOf('{', start);
  const from = i;
  for (; i < app.length; i++) {
    if (app[i] === '{') depth++;
    else if (app[i] === '}') { depth--; if (!depth) return app.slice(from, i + 1); }
  }
  return app.slice(from);
}

test('UI: checkout-extension.js를 불러오고 캐시 버스트를 올렸다', () => {
  // 정확한 버전은 고정하지 않는다 — 다음 배포에서 또 올려도 깨지지 않게 하한만 본다.
  const ceVer = /<script src="checkout-extension\.js\?v=(\d{8}[a-z])"><\/script>/.exec(html);
  assert.ok(ceVer && ceVer[1] >= '20261213c', 'checkout-extension.js 캐시 버스트가 낡음');
  assert.match(html, /<script src="room-card\.js\?v=\d{8}[a-z]"><\/script>[\s\S]*checkout-extension\.js/, 'room-card 다음에 불러온다');
  const appVer = /src="app\.js\?v=(\d{8}[a-z])"/.exec(html);
  const cssVer = /style\.css\?v=(\d{8}[a-z])/.exec(html);
  assert.ok(appVer && appVer[1] >= '20261213c', 'app.js 캐시 버스트가 낡음');
  assert.ok(cssVer && cssVer[1] >= '20261213c', 'style.css 캐시 버스트가 낡음');
  assert.doesNotMatch(html, /\?v=20261213a/, '예전 캐시 버전이 남아 있으면 안 된다');
});

test('UI: 카드판이 오늘 연장 줄을 카드에만 얹는다(bookings·잔여 계산은 그대로)', () => {
  assert.match(app, /const CheckoutExt = \(typeof window !== 'undefined' && window\.StayOpsCheckoutExtension\) \|\| null;/);
  const carry = app.slice(app.indexOf('function carryOverOn'), app.indexOf('function bookingsOn', app.indexOf('function carryOverOn')));
  assert.ok(carry.length > 0, 'carryOverOn 함수가 없습니다');
  assert.match(carry, /d !== todayStr/, '보는 날짜가 영업일 오늘일 때만');
  assert.match(carry, /CheckoutExt\.carryOverBookings\(bookings, \{ date: d, now: new Date\(\) \}\)/);
  const body = fnBody('renderBoard');
  assert.match(body, /const own = bookingsOn\(baseDate, r\.id\);/);
  assert.match(body, /const carry = carryOverOn\(baseDate, r\.id\);/);
  assert.match(body, /const hits = carry\.length \? own\.concat\(carry\) : own;/);
  assert.doesNotMatch(body, /bookings\s*=\s*bookings\.(concat|push)/, '연장 줄을 예약 목록에 넣으면 안 된다');
  // 잔여·투숙 계산은 그대로(occupiesOn만 본다)
  assert.match(body, /const occAll = rooms\.filter\(r => bookings\.some\(b => b\.roomId === r\.id && occupiesOn\(b, baseDate\)\)\)\.length;/);
  assert.match(app, /function occupiesOn\(b, d\) \{[^}]*!b\.checkedOut/);
});

test('UI: 연장 줄 카드는 끌기 불가 + [퇴실] 버튼으로 바로 퇴실', () => {
  const cell = app.slice(app.indexOf('function occupiedCellHtml'), app.indexOf('function renderBoard()'));
  assert.match(cell, /const carry = !!p\.carryOver;/);
  assert.match(cell, /data-checkout-btn="\$\{escHtml\(b\.id\)\}"/);
  assert.match(cell, /draggable="\$\{\(out \|\| carry\) \? 'false' : 'true'\}"/);
  assert.match(cell, /carry-over/);
  // [퇴실] → toggleCheckout (카드 탭으로 번지지 않게 stopPropagation)
  const wire = app.slice(app.indexOf("document.querySelectorAll('#roomBoard [data-checkout-btn]')"), app.indexOf('// ---- 주간 달력 월 표시 긴 바'));
  assert.match(wire, /btn\.stopPropagation|e\.stopPropagation\(\)/);
  assert.match(wire, /toggleCheckout\(id\)/);
  // 길게 눌러도 끌리지 않는다(터치)
  assert.match(app, /if \(el && el\.classList\.contains\('carry-over'\)\) return null;/);
});

test('UI: 1분마다 연장 줄 서명을 보고 사라지면 다시 그린다', () => {
  const watch = app.slice(app.indexOf('function checkCheckoutExtensions'), app.indexOf('// ---- 손가락 드래그'));
  assert.match(watch, /CheckoutExt\.signature\(bookings, \{ date: todayStr, now: new Date\(\) \}\)/);
  assert.match(watch, /if \(sig === carryOverSig\) return;/);
  assert.match(watch, /renderBoard\(\)/);
  assert.match(app, /setInterval\(checkCheckoutExtensions, 60000\)/);
});

test('UI: 연장 줄 노란 카드·[퇴실] 버튼 스타일', () => {
  const carry = rule('#roomBoard .room-card.carry-over');
  assert.match(carry, /linear-gradient/);
  assert.match(carry, /#F8DF86|#F4D56D/, '연장(노랑) 바탕');
  assert.match(css, /\.rc-carry-tag\{[^}]*border-radius/);
  const btn = rule('.rc-out-btn');
  assert.match(btn, /border|background/);
  assert.match(btn, /touch-action:manipulation/);
});
