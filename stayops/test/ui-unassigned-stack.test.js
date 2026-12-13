// 겹쳐 넣기(2단·3단) · 미배정 칸으로 빼기 — 화면 배선·스타일 검사. Run: npm test
//
// 태경님 요청(2026-12-12, 금콩 경유):
//  1) 미배정 카드를 이미 손님이 있는 방에 끌어다 놓으면 "이미 손님이 있어요"로 막지 않고
//     그 방에 겹쳐 쌓인다(2단·3단). 칸은 예약별로 따로 서서 각자 다른 방으로 빠지거나 입실 취소된다.
//  2) 반대로 호실 카드를 '미배정' 칸(#unassignedCard)으로 끌어다 놓으면 그 방에서 빠져
//     미배정으로 돌아간다(입실 취소와 같은 API · 실행취소 포함). 드래그 중에는 미배정 칸에
//     드롭 가능 강조 테두리·안내가 뜬다.
// 여기서는 소스 배선만 본다 — 실제 서버 동작은 unassigned-stack.test.js / unassign-room.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

test('미배정 카드를 손님 있는 방에 놓으면 막지 않고 겹쳐 넣기(stack)로 보낸다', () => {
  // 판정: 빈 방이 아니어도 타입만 맞으면 'stack' (예전엔 무조건 'no' = "이미 손님이 있어요")
  const fn = app.slice(app.indexOf('function dropStateFor'), app.indexOf('function handleDropOn'));
  assert.match(fn, /if \(!room \|\| !typeFits\(u\.typeId, room\.typeId\)\) return 'no';/, '객실 타입 제약은 그대로');
  assert.match(fn, /if \(activeRoomBookingsOn\(room\.id\)\.length\) return 'stack';/, '아직 묵는 중인 손님이 있는 방 = 겹쳐 넣기');
  assert.doesNotMatch(fn, /미배정은 이미 손님이 있는 방에 못 들어간다/);
  // 실행: 빈 방이면 배정, 아니면 stack 옵션으로 배정
  const drop = app.slice(app.indexOf('function handleDropOn'), app.indexOf('function applyDropHints'));
  assert.match(drop, /if \(el\.classList\.contains\('free'\) \|\| !activeRoomBookingsOn\(roomId\)\.length\) return assignRoom\(id, roomId\);/);
  assert.match(drop, /return assignRoom\(id, roomId, \{ stack: true \}\);/);
  // assignRoom이 서버로 stack을 실어 보낸다 (POST /api/bookings/:id/assign-room)
  const assign = app.slice(app.indexOf('async function assignRoom'), app.indexOf('async function assignRoom') + 2200);
  assert.match(assign, /const stack = opts\.stack === true && !auto;/);
  assert.match(assign, /stack \? \{ roomId, stack: true \} : \{ roomId \}/);
  assert.doesNotMatch(assign, /이미 손님이 있어요/, '겹쳐 넣을 때는 막는 문구를 쓰지 않는다');
  // 서버: stack이면 연박 연쇄이동 대신 그 방에 그대로 겹쳐 넣는다
  assert.match(server, /const wantsStack = body\.stack === true \|\| body\.overlap === 'stack';/);
  assert.match(server, /if \(!wantsStack && nNights >= 2 &&/);
  assert.match(server, /stackTypeFits\(b\.typeId, room\.typeId\)/, '서버도 타입 제약을 지킨다');
  assert.match(server, /stacked,/);
  assert.match(server, /stackCount: stacked \? stackCount \+ 1 : 1/);
});

test('드래그 중 표시 — 겹쳐 넣기는 초록 테두리·라벨, 미배정 칸은 빼기 강조', () => {
  const hints = app.slice(app.indexOf('function applyDropHints'), app.indexOf('function endDragSession'));
  assert.match(hints, /el\.classList\.toggle\('drop-stack', st === 'stack'\)/);
  assert.match(hints, /el\.classList\.toggle\('drop-unassign', st === 'unassign'\)/);
  // 지우기도 새 클래스를 포함한다(하이라이트가 남지 않게)
  const clear = app.slice(app.indexOf('function clearDropHighlight'), app.indexOf('function touchDropTargetAt'));
  assert.match(clear, /'drop-stack'/);
  assert.match(clear, /'drop-unassign'/);
  assert.match(clear, /#unassignedCard\.drop-unassign/);
  // 스타일
  assert.match(css, /\.room-group\.drop-stack\{/);
  assert.match(css, /\.room-group\.drop-stack::after\{content:'겹쳐 넣기'/);
  assert.match(css, /\.room-card\.drop-stack::after\{content:'겹쳐 넣기'/);
  assert.match(css, /\.un-block\.drop-unassign\{/);
  assert.match(css, /\.un-block\.drop-unassign \.un-drop-hint,/);
  assert.match(css, /\.un-block\.can-unassign\{/, '드래그 중에도 살짝 보여 준다');
  assert.match(css, /\.un-block\.can-unassign \.un-drop-hint\{/);
  assert.match(css, /\.un-drop-hint\{display:none;pointer-events:none\}/, '안내는 오버레이 — 드롭을 가리지 않는다');
  // 미배정 칸 안에 안내 말풍선이 있다
  assert.match(html, /id="unassignedCard"/);
  assert.match(html, /<div class="un-drop-hint" id="unDropHint"[^>]*>여기에 놓으면 이 방에서 빠져 미배정으로 돌아갑니다<\/div>/);
});

test('3단 이상 쌓인 방은 multi-tier로 그린다 (칸 수만큼 세로로)', () => {
  const r = app.slice(app.indexOf('function renderBoard() {'), app.indexOf('function renderBoard() {') + 3600);
  assert.match(r, /const tierCls = cells\.length > 2 \? ' multi-tier two-tier'/);
  assert.match(r, /data-tiers="\$\{cells\.length\}"/);
  assert.match(css, /\.room-group\.multi-tier\{min-height:calc\(var\(--rc-slot,\d+px\) \* 3 \+ 8px\)/);
  assert.match(css, /\.room-group\.multi-tier \.room-card\{flex:1 1 auto\}/);
});

test('칸은 예약 한 건 = 카드 한 장 — 3단이어도 각자 data-booking-id로 따로 끌린다', () => {
  const B = require('../public/room-card.js');
  const mk = (id, name) => ({ id, roomId: 'R302', kind: 'stay', status: 'confirmed', guestName: name, checkIn: '2026-12-12', checkOut: '2026-12-13' });
  const card = B.buildCard({ hits: [mk('B1', '일층'), mk('B2', '이층'), mk('B3', '삼층')], formatName: n => n });
  assert.deepEqual(card.cells.map(c => c.bookingId), ['B1', 'B2', 'B3'], '세 건이 각각 칸');
  assert.equal(card.cellCount, 3);
  assert.equal(card.twoTier, false, '숙박만 3건 — 윗단(대실) 줄은 없다(칸으로 서므로)');
  // 화면은 칸마다 그 예약의 id로 드래그 카드를 그린다
  const cell = app.slice(app.indexOf('function occupiedCellHtml'), app.indexOf('function renderBoard() {'));
  assert.match(cell, /data-booking-id="\$\{escHtml\(b\.id\)\}"/);
  assert.match(cell, /draggable="\$\{\(out \|\| carry\) \? 'false' : 'true'\}"/, '칸은 자기 id로 끌린다(조기 퇴실·퇴실일 연장 줄만 끌기 금지)');
  // 끌기 시작도 그 칸의 예약 id — 따로따로 옮겨진다
  assert.match(app, /const id = card\.dataset\.bookingId;/);
  assert.match(app, /dragPayload = \{ kind: 'b', id \}/);
});

test('호실 카드를 미배정 칸(#unassignedCard)에 놓으면 그 방에서 빠진다 — 마우스·터치 모두', () => {
  // 판정: 배정된 예약 카드만 'unassign'
  const fn = app.slice(app.indexOf('function dropStateFor'), app.indexOf('function handleDropOn'));
  assert.match(fn, /if \(el && el\.id === 'unassignedCard'\)/);
  assert.match(fn, /return \(b && b\.roomId\) \? 'unassign' : 'no';/);
  // 실행: 입실 취소와 같은 API(POST /api/bookings/:id/unassign-room)
  const drop = app.slice(app.indexOf('function handleDropOn'), app.indexOf('function applyDropHints'));
  assert.match(drop, /if \(el\.id === 'unassignedCard'\)/);
  assert.match(drop, /return unassignBooking\(id\);/);
  assert.match(app, /async function unassignBooking\([\s\S]{0,400}?\/unassign-room/);
  // 마우스: #unassignedCard 자체가 드롭 대상(카드는 정적 — 한 번만 붙인다)
  assert.match(app, /function initUnassignedDropTarget\(\)/);
  assert.match(app, /el\.ondragover = e => \{\n?\s*if \(dropStateFor\(el\) !== 'unassign'\)/);
  assert.match(app, /el\.ondrop = e => \{[\s\S]{0,500}?handleDropOn\(el, kind, id\)/);
  assert.match(app, /^initUnassignedDropTarget\(\);$/m, '처음에 한 번 붙인다');
  // 터치: 미배정 칸도 드롭 대상으로 찾는다
  const touch = app.slice(app.indexOf('function touchDropTargetAt'), app.indexOf('function startTouchDrag'));
  assert.match(touch, /el\.closest\('#unassignedCard'\)/);
  assert.match(touch, /dragPayload\.kind === 'b'/);
  // 실행취소가 되도록 입실 취소 그대로 쓴다
  assert.match(app, /입실 취소: \$\{label\} → 미배정 · 방 초기화/);
});
