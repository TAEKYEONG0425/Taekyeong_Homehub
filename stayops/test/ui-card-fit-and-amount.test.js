// 호실 카드판 정리 — (1) 호실 번호가 연장/퇴실 배지에 가리지 않는다 (2) 연장+2팀 카드가 슬롯을 넘지 않는다
// (3) 구글 캘린더에서 온 예약은 카드판에 금액을 그리지 않는다. Run: npm test
//
// 태경님 지적(2026-12-13, 금콩 전달 · 실서버 스크린샷):
//  - 306(이다영 연장 5시간)·503(채수현 연장 3시간) 노란 카드에서 [연장][퇴실] 배지가 호실 번호를 덮었다.
//  - 연장+2팀 카드가 연장 안내 줄·금액 줄 때문에 슬롯 높이를 넘쳐 같은 줄 307·501·502·505 정렬이 어긋났다.
//  - 가격은 StayOps에서 직접 넣은 현장 건(source!=='calendar')만 카드에 보이고,
//    캘린더 유입 건(B0148 '503디럭스-채수현(때)차5012')은 채널이 cash여도 금액을 숨긴다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');

// ---- 1) 호실 번호를 배지가 덮지 않는다 --------------------------------------
test('호실 번호는 줄어들지 않고, 연장 카드의 배지는 번호 뒤에 온다 (배지가 번호를 가리지 않음)', () => {
  assert.match(css, /\.rc-no\{flex:none;white-space:nowrap/, '호실 번호는 flex로 줄지 않는다');
  assert.match(css, /\.rc-top\{display:flex;align-items:flex-start/, '첫 줄은 번호·배지가 한 줄에 서는 기본 배치');
  assert.match(css, /\.room-card\{[^}]*overflow:hidden/, '카드 밖으로 내용이 넘치지 않는다');
  // 연장 카드에서는 연장·퇴실 배지가 채널 배지와 같은 줄에 서지 않는다 — 채널 배지를 빼서 번호 자리를 비운다
  assert.doesNotMatch(css, /\.rc-top\{display:flex;flex-wrap:wrap/, '첫 줄이 줄바꿈되면 일반 카드의 채널 배지 위치가 바뀈다');
});

test('연장 카드는 번호 + [연장] + [퇴실]만 첫 줄에 두고, 채널·상품 배지는 카드에서 뺀다', () => {
  const cell = app.slice(app.indexOf('function occupiedCellHtml'), app.indexOf('function renderBoard()'));
  assert.match(cell, /const headHtml = `<span class="rc-head">\$\{p\.showRoomNo \? `<span class="rc-no">\$\{room\.number\}<\/span>` : ''\}\$\{carry \? '' : typeTag\}<\/span>`;/);
  assert.match(cell, /const chHtml = carry \? '' : `<span class="rc-ch/, '연장 카드에는 채널 배지를 넣지 않는다');
  assert.match(cell, /const carryTagHtml = carry \? '<span class="rc-carry-tag"/);
  // 첫 줄 순서: 호실 번호 → 연장 태그 → 퇴실 버튼 → (연장 카드가 아니면) 채널 배지
  assert.match(cell, /<div class="rc-top">\$\{headHtml\}\$\{carryTagHtml\}\$\{outBtn\}\$\{chHtml\}<\/div>/);
  // 채널·상품 타입은 title 툴팁에 남는다
  assert.match(cell, /tipParts = \[`\$\{room\.number\}호`, chName\(b\.channel\), guestDisplay\(b\.guestName\)\]/);
});

// ---- 2) 2단 슬롯 높이를 넘지 않는다 -----------------------------------------
test('2단 묶음은 슬롯 두 칸 높이로 고정 — 카드가 커져 다른 방을 밀지 않는다', () => {
  assert.match(css, /\.room-group\.two-tier\{min-height:calc\(var\(--rc-slot,\d+px\) \* 2 \+ 4px\);height:calc\(var\(--rc-slot,\d+px\) \* 2 \+ 4px\)\}/);
  assert.match(css, /\.room-group\.two-tier \.room-card\{flex:1 1 0;min-height:0;overflow:hidden\}/);
  // 연장 안내는 최대 2줄(넘치는 글은 툴팁) — 3~4줄로 늘어나 카드를 밀지 않게
  assert.match(css, /\.rc-ext\{[^}]*-webkit-line-clamp:2;overflow:hidden/, '연장 안내 줄 수를 제한');
});

test('연장 카드 압축 배치 — 이름·금액 한 줄, 연장 안내 2줄', () => {
  assert.match(css, /#roomBoard \.room-card\.carry-over\{padding:3px 5px;gap:1px\}/);
  assert.match(css, /#roomBoard \.room-card\.carry-over \.rc-line\{flex-wrap:nowrap/, '이름·금액은 한 줄');
  assert.match(css, /#roomBoard \.room-card\.carry-over \.rc-name\{flex:1 1 auto;min-width:0;[^}]*-webkit-line-clamp:1\}/);
  assert.match(css, /#roomBoard \.room-card\.carry-over \.rc-ext\{font-size:8\.5px/);
  assert.match(css, /#roomBoard \.room-card\.carry-over \.rc-carry-tag\{font-size:8px/, '배지를 조금 줄여 한 줄에 들어가게');
  assert.match(css, /#roomBoard \.room-card\.carry-over \.rc-out-btn\{font-size:8px/);
});

// ---- 3) 캘린더 유입 예약은 카드판에 금액을 그리지 않는다 ----------------------
const RoomCard = require('../public/room-card.js');

const base = {
  id: 'B0148', roomId: 'R503', typeId: 'DLX', kind: 'stay', status: 'confirmed',
  guestName: '채수현', checkIn: '2026-12-12', checkOut: '2026-12-13',
  channel: 'cash', totalPrice: 85000, pricePerNight: 85000,
};

test('캘린더 유입(source:calendar) 현금 건은 카드판 금액을 숨긴다 (B0148)', () => {
  const b = { ...base, source: 'calendar' };
  const label = RoomCard.guestNameWithAmount(b);
  assert.equal(label.name, '채수현');
  assert.equal(label.amountText, '', '카드판에 85,000원이 붙으면 안 된다');
  assert.equal(label.amount, 0);
  assert.equal(RoomCard.isCalendarSourced(b), true);
});

test('직접 등록한 현장 건은 그대로 금액을 보여 준다', () => {
  const manual = { ...base, id: 'B-M', guestName: '현장손님', source: 'manual' };
  assert.equal(RoomCard.guestNameWithAmount(manual).amountText, '85,000원');
  // source가 없는 예전 예약도 현장 건으로 본다
  const legacy = { ...base, id: 'B-L', guestName: '옛손님' };
  assert.equal(RoomCard.guestNameWithAmount(legacy).amountText, '85,000원');
  // 카드(카드 결제) 채널도 같다
  assert.equal(RoomCard.guestNameWithAmount({ ...base, id: 'B-C', guestName: '카드손님', channel: 'card', source: 'manual' }).amountText, '85,000원');
  // 이름에 금액을 적어 둔 건은 그대로 둔다(금액 덧붙이지 않음)
  assert.equal(RoomCard.guestNameWithAmount({ ...base, id: 'B-N', guestName: '카드5만', source: 'manual' }).amountText, '');
});

test('오늘 일정 목록의 금액 표시는 그대로 — 카드판만 숨긴다', () => {
  const DailyView = require('../public/daily-view.js');
  const b = { ...base, source: 'calendar' };
  const row = DailyView.rowOf(b, '2026-12-12', { rooms: [{ id: 'R503', number: '503', typeId: 'DLX' }], types: [] });
  assert.match(row.priceText, /85,000/, '오늘 일정에는 금액이 남는다');
});

test('카드 한 장에 금액이 없다 — 캘린더 유입 예약으로 그려도', () => {
  const card = RoomCard.buildCard({
    room: { id: 'R503', number: '503', typeId: 'DLX' },
    hits: [{ ...base, source: 'calendar' }],
    date: '2026-12-12',
  });
  assert.equal(card.cells.length, 1);
  assert.equal(RoomCard.guestNameWithAmount(card.cells[0].booking).amountText, '');
});

// ---- 4) 캐시 버스트 -----------------------------------------------------------
test('이번 변경으로 정적 파일 버전을 올렸다 (모든 ?v= 한 값)', () => {
  const vers = [...html.matchAll(/\?v=(\d{8}[a-z])/g)].map(m => m[1]);
  assert.ok(vers.length > 10);
  assert.equal(new Set(vers).size, 1, `버전이 섞여 있다: ${[...new Set(vers)].join(', ')}`);
  assert.ok(vers[0] >= '20261213g', `버전이 낡음: ${vers[0]}`);
});
