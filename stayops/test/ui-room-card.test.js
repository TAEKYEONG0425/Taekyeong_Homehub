// 호실 카드 위·아래 2단 UI 검사 — Node 내장만 사용. Run: npm test
//  - 예약 한 건이 칸 한 장 — 대실 칸과 숙박 칸이 각자 data-booking-id와 드래그 핸들러를 갖는다
//  - 윗칸(대실)에는 대실 배지만, 아랫칸(숙박)에는 숙박 상품 배지만 (디럭스-연박이 대실 위에 뜨지 않는다)
//  - 2단 묶음은 같은 행의 1단 카드와 세로 가운데로 맞춰진다(위 반틈·아래 반틈)
//  - 방 이동 경고는 숙박+숙박 겹침만 (대실은 어느 경로로도 경고를 만들지 않는다)
//  - 영업일(11:00 KST) 기준일 계산이 화면·서버에서 같은 모듈을 쓴다
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

test('호실 카드는 room-card.js의 개별 칸(cells)으로 그린다', () => {
  assert.match(app, /RoomCard\.buildCard\(\{ room: r, hits, formatName: guestDisplay, date: baseDate, queue:/);
  assert.match(app, /const cells = \(card && card\.cells/, '개별 칸 목록을 쓴다');
  assert.match(app, /function occupiedCellHtml/, '칸 한 장 그리는 함수');
  // 예약 한 건 = 카드 한 장 — 각 칸이 자기 data-booking-id와 방 정보를 갖는다
  assert.match(app, /data-booking-id="\$\{escHtml\(b\.id\)\}"/);
  assert.match(app, /<div class="room-group droptarget/, '방 하나 = 칸 묶음(드롭 대상)');
  assert.match(app, /cells\.length > 1 \? ' two-tier'/, '칸이 둘 이상이면 2단 묶음');
  // 예전처럼 카드 한 장에 위·아래 단을 우겨넣지 않는다
  assert.doesNotMatch(app, /rc-tier rc-tier-top/);
  assert.doesNotMatch(app, /rc-tier rc-tier-main/);
  assert.doesNotMatch(css, /\.rc-tier/);
});

test('개별 칸은 자기 예약 id로만 끌린다 — 대실만·숙박만 따로 이동', () => {
  // 예약 칸 드래그 시작: 칸의 data-booking-id를 그대로 싣는다
  const dnd = app.slice(app.indexOf("document.querySelectorAll('#roomBoard .room-card[draggable=\"true\"]')"), app.indexOf('function initTouchDnD'));
  assert.match(dnd, /const id = card\.dataset\.bookingId;/);
  assert.match(dnd, /e\.dataTransfer\.setData\('text\/plain', 'b:' \+ id\)/);
  assert.match(dnd, /dragPayload = \{ kind: 'b', id \}/);
  // 터치 드래그도 같은 칸 기준
  assert.match(app, /if \(el\.dataset\.bookingId\) return \{ kind: 'b', id: el\.dataset\.bookingId \}/);
  // 놓을 곳은 방 하나 — 칸·칸 묶음·빈 방 모두 data-room을 갖고 같은 판정을 쓴다
  assert.match(app, /function handleDropOn\(el, kind, id\)/);
  assert.match(app, /const roomId = el\.dataset\.room \|\| null;/);
  assert.match(app, /handleDropOn\(target, kind, id\)/);
  // 같은 종류끼리만 맞바꾼다(대실↔숙박 맞바꾸기 금지)
  assert.match(app, /function swapPartnerFor\(roomId, b\)/);
  assert.match(app, /isDayBooking\(x\) === day/);
});

test('윗칸은 대실 정보만, 아랫칸은 숙박 배지만 — 디럭스-연박이 대실 위에 뜨지 않는다', () => {
  // 칸마다 그 칸의 예약(b)으로 배지를 만든다 — 예전에는 카드 대표(숙박) 예약으로 만들어
  // '디럭스-연박(2박)'이 대실 위 머리글에 붙었다 (태경님 2026-12-12 실기기 확인).
  const cell = app.slice(app.indexOf('function occupiedCellHtml'), app.indexOf('function renderBoard() {'));
  assert.match(cell, /BoardMeta\.typeLabel\(b, room\)/, '칸의 예약으로 상품 배지를 정한다');
  assert.doesNotMatch(cell, /card\.main/, '대표(숙박) 예약 배지를 칸에 쓰지 않는다');
  assert.match(cell, /data-booking-id="\$\{escHtml\(b\.id\)\}"/);
  // 대실 칸: 대실 시간(rc-time)·대실 손님 이름
  assert.match(cell, /dayTime/, '대실 시간을 그 칸에');
  assert.match(cell, /class="rc-time"/);
  // 숙박 칸: 연장 바는 숙박 칸 안에 붙는다(따로 떨어지지 않는다)
  assert.match(cell, /class="rc-ext/, '연장은 숙박 칸 안에');
  assert.match(css, /\.rc-ext\{/);
  // 호실 번호는 칸마다 — 2단이면 위(대실)·아래(숙박) 칸 모두 자기 호실 번호를 보여 준다
  // (태경님 2026-12-12: 처음엔 묶음 첫 칸에만 붙였는데, 아래 칸에도 번호가 보여야 함)
  assert.match(cell, /p\.showRoomNo \? `<span class="rc-no">/);
  assert.match(app, /showRoomNo: true/);
  assert.doesNotMatch(app, /showRoomNo: i === 0/, '첫 칸에만 호실 번호를 붙이는 예전 규칙');
});

test('2단 묶음은 1단 카드와 같은 행에서 세로 가운데 — 위 반틈·아래 반틈', () => {
  // "2단 카드만 밑으로 튀어나오지 않고 위로 반틈·아래로 반틈씩" (태경님 2026-12-12)
  // 1단 슬롯 높이(--rc-slot)는 글씨 크기 조정 때마다 바뀐다 — 값을 고정하지 않고 구조만 본다.
  assert.match(css, /\.board\{--rc-slot:\d+px;[^}]*align-items:center/, '같은 행 1단 카드는 세로 가운데 정렬');
  assert.doesNotMatch(css, /\.board\{[^}]*align-items:start/);
  // 1단 슬롯 높이는 .board 변수 한 곳 — 2단 묶음은 그 두 배(칸 두 장 + 사이 4px)
  assert.match(css, /\.room-card\{[^}]*min-height:var\(--rc-slot,\d+px\)/);
  // 두 배 높이를 '최소'로 두고 '고정'한다 — 연장 안내가 길어도 카드가 커져 다른 방을 밀지 않는다(2026-12-13)
  assert.match(css, /\.room-group\.two-tier\{min-height:calc\(var\(--rc-slot,\d+px\) \* 2 \+ 4px\);height:calc\(var\(--rc-slot,\d+px\) \* 2 \+ 4px\)\}/);
  assert.match(css, /\.room-group\.two-tier \.room-card\{flex:1 1 0;min-height:0;overflow:hidden\}/);
  assert.match(css, /\.room-group\{[^}]*justify-content:center/);
  // 행 높이는 가장 높은 카드가 정하므로 아래 행과 겹치지 않는다(그리드 gap 유지)
  assert.match(css, /\.board\{[^}]*gap:7px/);
  // 큰글씨 모드도 같은 변수를 키운다(2단 = 변수 × 2 그대로)
  assert.match(css, /body\.large-text-mode \.board\{--rc-slot:\d+px;/);
});

test('방 이동 경고는 숙박+숙박만 — 대실 때문에 경고가 붙지 않는다', () => {
  // 카드판: 예전 `hits.length > 1` 조건은 2단 카드에서 대실+숙박을 경고로 만들었으므로 없어야 함
  assert.doesNotMatch(app, /const move = hits\.length > 1 \|\| bookingHasMove\(b\);/);
  assert.match(app, /const move = card \? card\.move :/);
  // 주간 달력·일간 일정: 대실은 이동 판정에서 빠진다
  const fn = app.slice(app.indexOf('function bookingHasMove('), app.indexOf('function bookingHasMove(') + 700);
  assert.match(fn, /b\.kind === 'dayuse'\) return false/);
  assert.match(fn, /RoomCard\.moveConflict/);
});

test('영업일(11:00 KST) 기준일을 화면·서버가 같은 모듈로 계산한다', () => {
  assert.match(app, /window\.StayOpsBusinessDay/);
  assert.match(app, /BusinessDay\.businessToday\(\)/);
  assert.match(app, /function checkBusinessDay\(/);
  assert.match(server, /businessToday\(\)/);
  assert.doesNotMatch(server, /fmt\(new Date\(\)\)/, '서버 기본 날짜가 아직 자정 기준이면 안 됨');
  assert.match(server, /businessDayStartHour: 11/);
});

test('대실은 종료 시각이 지나도 윗칸에 남고, 연장도 유지된다', () => {
  const B = require('../public/room-card.js');
  const stay = { id: 'B1', roomId: 'R302', kind: 'stay', status: 'confirmed', guestName: '김*수', checkIn: '2026-12-12', checkOut: '2026-12-13', extension: { minutes: 90, payment: 'needed' } };
  const day = { id: 'D1', roomId: 'R302', kind: 'dayuse', status: 'confirmed', guestName: '홍길동', checkIn: '2026-12-12', checkOut: '2026-12-12', timeRange: { startHour: 15, endHour: 20 } };
  const card = B.buildCard({ hits: [stay, day], formatName: n => n });
  assert.deepEqual(card.top.map(l => l.kind), ['dayuse', 'extension'], '대실(끝난 시각)과 연장이 모두 남아야 함');
  assert.equal(card.main.id, 'B1');
  assert.equal(card.twoTier, true);
  // 개별 칸: 위 = 대실 1건, 아래 = 숙박 1건 (연장은 숙박 칸에 붙는다)
  assert.deepEqual(card.cells.map(c => c.bookingId), ['D1', 'B1']);
  assert.equal(card.cells[0].isDayuse, true);
  assert.equal(card.cells[0].extension, null, '대실 칸에 연장이 붙지 않는다');
  assert.equal(card.cells[1].extension.minutes, 90, '연장은 숙박 칸에 붙는다');
  // 예약 자체가 빠지면(취소·삭제) 1단으로 돌아간다
  const onlyStay = B.buildCard({ hits: [stay], formatName: n => n });
  assert.deepEqual(onlyStay.top.map(l => l.kind), ['extension']);
  const noExt = B.buildCard({ hits: [{ ...stay, extension: null }], formatName: n => n });
  assert.equal(noExt.twoTier, false);
});

test('안드로이드 WebView 다크 모드 방지 — 라이트 스킴 고정', () => {
  // 날짜 선택 팝업·입력칸이 검게 뜨던 문제 (태경님 2026-12-12, 금콩 경유)
  assert.match(css, /:root \{ color-scheme: light; \}/);
  assert.match(css, /input, select \{ color-scheme: light; \}/);
});

// ---- 상단 헤더 정리 + 선택 날짜 채널별 건수 (태경님 2026-12-12) ----------------
test('상단 헤더에서 채널 칩 줄과 마감·열기·동기화 버튼을 뺐다', () => {
  const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  assert.doesNotMatch(header, /id="channelBadges"/, '헤더에 채널 칩 줄이 남아 있으면 안 됨');
  assert.doesNotMatch(header, /id="closeTodayBtn"/);
  assert.doesNotMatch(header, /id="openOneBtn"/);
  assert.doesNotMatch(header, /id="syncBtn"/);
  assert.doesNotMatch(header, /class="chbar"/);
});

test('채널 칩·마감·열기·동기화는 예약·작업 탭의 채널 관리로 옮겨 그대로 동작한다', () => {
  const work = html.slice(html.indexOf('id="tab-work"'));
  const admin = work.slice(work.indexOf('id="channelAdmin"'), work.indexOf('id="channelAdmin"') + 1200);
  assert.match(admin, /id="channelBadges"/);
  assert.match(admin, /id="closeTodayBtn"/);
  assert.match(admin, /id="openOneBtn"/);
  assert.match(admin, /id="syncBtn"/);
  assert.match(admin, /id="channelActionMsg"/);
  // 화면(app.js)의 버튼 연결·채널 상태 그리기는 그대로 살아 있다
  assert.match(app, /\$\('#closeTodayBtn'\)\.onclick/);
  assert.match(app, /\$\('#openOneBtn'\)\.onclick/);
  assert.match(app, /\$\('#syncBtn'\)\.onclick/);
  assert.match(app, /function renderChannelBadges\(\)/);
});

test('타입·채널 필터와 ＋예약 추가는 상단 바에서 빠지고, 예약 추가는 미배정 줄 오른쪽으로', () => {
  const toolbar = html.slice(html.indexOf('class="toolbar"'), html.indexOf('id="tab-calendar"'));
  assert.doesNotMatch(toolbar, /id="typeFilter"/, '타입 필터는 없앤다');
  assert.doesNotMatch(toolbar, /id="channelFilter"/, '채널 필터는 없앤다');
  assert.doesNotMatch(toolbar, /id="addOpenBtn"/, '＋예약 추가는 상단 바에서 뺀다');
  // 미배정 헤더 줄 오른쪽에 예약 추가 버튼
  const un = html.slice(html.indexOf('class="un-head"'), html.indexOf('id="unassignedList"'));
  assert.match(un, /id="addOpenBtn"/);
  assert.match(css, /\.un-head \.un-add\{[^}]*margin-left:auto/, '좁은 화면에서도 오른쪽에 붙게');
  // 필터가 없어도 화면이 죽지 않는다 — 값이 없으면 전체로 본다
  assert.match(app, /const tf = \$\('#typeFilter'\) \? \$\('#typeFilter'\)\.value : '';/);
  assert.match(app, /const cf = \$\('#channelFilter'\) \? \$\('#channelFilter'\)\.value : '';/);
});

test('호실 카드판 머리에 선택 날짜 채널별 유입 건수 — 1건 이상만 보인다', () => {
  const board = html.slice(html.indexOf('board-card'), html.indexOf('id="roomBoard"'));
  assert.match(board, /id="boardChannelCounts"/);
  // 카드판 머리(빈 방 …) 아래·타입별 잔여 위
  assert.ok(html.indexOf('id="boardSub"') < html.indexOf('id="boardChannelCounts"'));
  assert.ok(html.indexOf('id="boardChannelCounts"') < html.indexOf('id="typeRemain"'));
  // 집계: 그 날짜에 걸리는 확정 예약을 채널별로 센다
  const fn = app.slice(app.indexOf('function boardChannelCounts('), app.indexOf('function channelOrderIndex('));
  assert.match(fn, /b\.status !== 'confirmed'/);
  assert.match(fn, /b\.kind === 'dayuse' \? b\.checkIn === d : \(b\.checkIn <= d && d < b\.checkOut\)/);
  assert.match(fn, /counts\[b\.channel\] = \(counts\[b\.channel\] \|\| 0\) \+ 1/);
  // 0건 채널은 숨긴다 + 빈 날은 줄 자체를 숨긴다 + 그리는 곳은 renderBoard
  const draw = app.slice(app.indexOf('function renderBoardChannelCounts('), app.indexOf('// 예약 한 건 = 카드 한 장'));
  assert.match(draw, /\.filter\(id => counts\[id\] > 0\)/);
  assert.match(draw, /wrap\.hidden = !ids\.length/);
  assert.match(app, /renderBoardChannelCounts\(\);/);
  assert.match(css, /\.board-ch-counts\[hidden\]\{display:none\}/);
});
