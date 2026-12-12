// StayOps 2차 다듬기 — 가운데 정렬 · 2단 양쪽 호실 번호 · 현금/카드 회색 · Google Calendar 범례 제거
// Node 내장만 사용. Run: npm test
//  - [▶ 오늘 일정 보기 · N건] 토글은 왼쪽 정렬이 아니라 정중앙(justify-content:center)
//  - 2단 칸(대실+숙박)은 위·아래 칸 모두 자기 호실 번호를 보여 준다
//  - 현금·카드는 둘 다 회색(#6B7280) — 호실 카드 배지·범례 dot·유입 건수 칩·일간 일정 배지 동일
//  - 채널 색상은 최종 6종(2026-12-12 확정): 여기어때 #E53935 · 야놀자 #1E88E5 · 꿀스테이 #EAB308
//    · 네이버 #03C75A · 아고다 #7E57C2 · 현금/카드 #6B7280
//  - 주간 달력 아래 색상 범례·채널 필터에 'Google Calendar'는 남지 않는다
//    (실제 예약 채널 + 현금/카드만 표시 — '직접/전화'(manual)는 폐지. 서버 채널 목록에는 동기화 원본으로 google만 남긴다)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
// 현금·카드 금액 표시 로직은 room-card.js 한 곳에 있고 화면(app.js)이 그걸 쓴다 — Node에서 그대로 불러 검사한다.
const RoomCard = require(path.join(PUBLIC, 'room-card.js'));

// style.css 에서 선택자 규칙 하나를 꺼낸다 ('#6B7280' 값 비교용)
// 같은 이름이 다른 규칙의 뒷부분(.week-card .daily-toggle 등)에 들어 있어도
// 줄 맨앞에 선 선택자만 집는다.
function rule(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp('(?:^|\\n)' + esc + '\\{', 'm').exec(css);
  if (!m) return '';
  const i = m.index + m[0].indexOf(selector);
  return css.slice(i, css.indexOf('}', i) + 1);
}

test('[오늘 일정 보기 · N건] 접이식 바는 정중앙 정렬', () => {
  const r = rule('.daily-toggle');
  assert.ok(r, '.daily-toggle 규칙이 없음');
  assert.match(r, /justify-content:center/, '가운데 정렬(justify-content:center)이 아님');
  assert.match(r, /text-align:center/);
  assert.doesNotMatch(r, /text-align:left/, '왼쪽 정렬이 남아 있음');
  // 바 안의 화살표·글자·건수가 한 덩어리로 가운데 선다
  assert.match(html, /id="dailyToggle"[\s\S]{0,400}dailyToggleText[\s\S]{0,200}dailyCount/);
});

test('2단 칸은 위(대실)·아래(숙박) 칸 모두 자기 호실 번호를 표시한다', () => {
  // 묶음 첫 칸에만 붙이던 예전 규칙(i === 0)이 없어야 한다
  assert.doesNotMatch(app, /showRoomNo: i === 0/, '첫 칸에만 호실 번호를 붙이는 예전 규칙이 남아 있음');
  assert.match(app, /showRoomNo: true/, '모든 칸이 호실 번호를 표시해야 함');
  // 칸 한 장 그리는 함수는 p.showRoomNo 하나로 호실 번호(<span class="rc-no">)를 그린다
  const cell = app.slice(app.indexOf('function occupiedCellHtml'), app.indexOf('function renderBoard() {'));
  assert.match(cell, /p\.showRoomNo \? `<span class="rc-no">\$\{room\.number\}<\/span>` : ''/);
  // 카드마다 그 카드의 방(room) 번호를 쓴다 — 2단이면 위·아래 칸이 같은 방 번호를 각자 보여 준다
  assert.match(app, /html \+= occupiedCellHtml\(\{\s*\n\s*booking: cell\.booking,\s*\n\s*room: r,/);
});

test('현금·카드는 둘 다 회색(#6B7280) — 배지·범례·유입 칩·일간 일정 배지 동일', () => {
  // 서버 채널 목록(범례 dot·주간 달력 칩 배경의 원본)
  assert.match(server, /\{ id: 'cash', name: '현금', color: '#6B7280', offline: true \}/);
  assert.match(server, /\{ id: 'card', name: '카드', color: '#6B7280', offline: true \}/);
  // 화면의 브랜드 색 표(유입 건수 칩 --ch 등)
  assert.match(app, /cash: '#6B7280', card: '#6B7280'/);
  // 호실 카드 배지 · 일간 일정 배지 · 미배정 배지
  assert.match(rule('.rc-ch.ch-cash'), /background:#6B7280/);
  assert.match(rule('.rc-ch.ch-card'), /background:#6B7280/);
  assert.match(rule('.dv-ch.ch-cash'), /background:#6B7280/);
  assert.match(rule('.dv-ch.ch-card'), /background:#6B7280/);
  assert.match(rule('.un-ch.ch-cash'), /background:#6B7280/);
  assert.match(rule('.un-ch.ch-card'), /background:#6B7280/);
  // 예전 초록(현금)·파랑(카드) 색은 채널 어디에도 남지 않는다
  assert.doesNotMatch(css, /ch-cash\{background:#0E9F6E/);
  assert.doesNotMatch(css, /ch-card\{background:#2563EB/);
  assert.doesNotMatch(app, /cash: '#0E9F6E'/);
  assert.doesNotMatch(app, /card: '#2563EB'/);
  // 다른 채널 색은 최종 6종 (태경님 2026-12-12 확정) — 여기어때 빨강·야놀자 파랑·꿀스테이 노랑
  // · 네이버 초록·아고다 보라·현금/카드 회색
  assert.match(rule('.rc-ch.ch-naver'), /background:#03C75A/);
  assert.match(rule('.rc-ch.ch-yeogi'), /background:#E53935/);
  assert.match(rule('.rc-ch.ch-nol'), /background:#1E88E5/);
  assert.match(rule('.rc-ch.ch-kkulstay'), /background:#EAB308/);
  assert.match(rule('.rc-ch.ch-agoda'), /background:#7E57C2/);
  // 일간 일정 배지·미배정 배지도 같은 색
  assert.match(rule('.dv-ch.ch-nol'), /background:#1E88E5/);
  assert.match(rule('.dv-ch.ch-yeogi'), /background:#E53935/);
  assert.match(rule('.un-ch.ch-nol'), /background:#1E88E5/);
  assert.match(rule('.un-ch.ch-yeogi'), /background:#E53935/);
  // 서버 채널 목록(범례 dot·주간 달력 칩 색의 원본)도 같은 값
  assert.match(server, /\{ id: 'yeogi', name: '여기어때', color: '#E53935' \}/);
  assert.match(server, /\{ id: 'nol', name: '놀 \(NOL\)', color: '#1E88E5' \}/);
  assert.match(server, /\{ id: 'kkulstay', name: '꿀스테이', color: '#EAB308' \}/);
  assert.match(server, /\{ id: 'agoda', name: '아고다', color: '#7E57C2' \}/);
  // 화면의 브랜드 색 표(칩 --ch)도 같다
  assert.match(app, /nol: '#1E88E5', yeogi: '#E53935', agoda: '#7E57C2', kkulstay: '#EAB308', naver: '#03C75A'/);
  // 예전 로고 색은 채널 어디에도 남지 않는다
  for (const old of ['#FF3478', '#FF3B5C', '#6C2FF2', '#FFB300', '#7B61FF', '#607D8B']) {
    assert.equal(css.includes(old), false, `style.css에 예전 색 ${old} 가 남아 있음`);
    assert.equal(app.includes(old), false, `app.js에 예전 색 ${old} 가 남아 있음`);
    assert.equal(server.includes(old), false, `server.js에 예전 색 ${old} 가 남아 있음`);
  }
});

test('색상 범례·채널 필터에서 Google Calendar 항목이 빠진다', () => {
  // 범례는 실제 예약 채널 + 현금/카드만 — 'google'은 뺀다
  assert.match(app, /const visibleChannels = channels\.filter\(c => c\.id !== 'google'\)/);
  // 범례 그리기·채널 필터 모두 그 목록만 쓴다
  const legend = app.slice(app.indexOf("#legend').innerHTML ="), app.indexOf("#legend').innerHTML =") + 300);
  assert.match(legend, /visibleChannels\.map/);
  assert.doesNotMatch(legend, /channels\.map/, '범례가 전체 채널 목록을 그대로 그리면 안 됨');
  // 구글 채널 자체는 서버에 남아 있다 — .ics 가져오기·캘린더 동기화가 그 채널을 쓴다
  assert.match(server, /\{ id: 'google', name: 'Google Calendar', color: '#4285F4' \}/);
  // 화면의 한 글자 배지 표에는 남아 있다(구글에서 온 예약 표시용)
  assert.match(app, /google: '구'/);
});

// ---- 현금·카드 금액 표시 (태경님 2026-12-12) -----------------------------------
// 현금(cash)·카드(card) 예약은 호실 카드판 손님 이름 옆에 결제 금액을 함께 보여 준다.
//   예: '차유미 50,000원'. 금액이 0/비어 있으면 표시하지 않고, 이름에 이미 금액이
//   적혀 있으면(50,000 · 5만원 · 5만 등) 중복 표기하지 않는다.
//   다른 채널(야놀자·여기어때·아고다·꿀스테이·네이버)은 이름만 그린다.
test('현금·카드 예약은 이름 옆에 결제 금액을 보여 준다', () => {
  // 현금 + amount
  assert.deepEqual(
    RoomCard.guestNameWithAmount({ channel: 'cash', guestName: '차유미', amount: 50000 }),
    { name: '차유미', amount: 50000, amountText: '50,000원' },
  );
  // 카드 + 금액 필드가 쉼표 문자열이어도 읽는다
  assert.equal(
    RoomCard.guestNameWithAmount({ channel: 'card', guestName: '차유미', amount: '50,000원' }).amountText,
    '50,000원',
  );
  // amount → totalPrice → pricePerNight 순서
  assert.equal(RoomCard.bookingAmount({ channel: 'cash', amount: 50000, totalPrice: 90000, pricePerNight: 45000 }), 50000);
  assert.equal(RoomCard.bookingAmount({ channel: 'card', totalPrice: 90000, pricePerNight: 45000 }), 90000);
  assert.equal(RoomCard.bookingAmount({ channel: 'card', totalPrice: 0, pricePerNight: 45000 }), 45000);
  // 화면: 이름 옆에 .rc-amt 스팬으로 그리고(이름 문자열은 건드리지 않는다), 금액은 room-card.js가 계산한다
  const cell = app.slice(app.indexOf('function occupiedCellHtml'), app.indexOf('function renderBoard() {'));
  assert.match(cell, /RoomCard\.guestNameWithAmount\(b, guestDisplay\)/);
  assert.match(cell, /<div class="rc-line"><span class="rc-name">\$\{name\}<\/span>\$\{label\.amountText \? `<span class="rc-amt">\$\{escHtml\(label\.amountText\)\}<\/span>` : ''\}/);
  assert.ok(rule('.rc-amt'), '.rc-amt 규칙이 없음');
});

test('금액이 0이거나 비어 있으면 금액을 그리지 않는다', () => {
  for (const b of [
    { channel: 'cash', guestName: '차유미' },
    { channel: 'cash', guestName: '차유미', amount: 0, totalPrice: 0, pricePerNight: null },
    { channel: 'card', guestName: '차유미', amount: '', totalPrice: null },
  ]) {
    assert.equal(RoomCard.guestNameWithAmount(b).amountText, '', JSON.stringify(b));
  }
  // 이름은 그대로 남는다(빈 이름이 아니면)
  assert.equal(RoomCard.guestNameWithAmount({ channel: 'cash', guestName: '차유미' }).name, '차유미');
});

test('이름에 이미 금액이 적혀 있으면 중복 표기하지 않는다', () => {
  // 이름 안의 금액 표기: 쉼표 숫자 · 5만원 · 5만 · ₩50,000 · 12.5만
  for (const name of ['차유미 50,000', '차유미 50000', '차유미 5만원', '차유미 5만', '차유미 ₩50,000', '차유미 50,000원']) {
    const out = RoomCard.guestNameWithAmount({ channel: 'cash', guestName: name, amount: 50000 });
    assert.equal(out.amountText, '', `'${name}' 인데 금액을 또 붙임`);
    assert.equal(out.name, name);
  }
  // 손으로 적은 금액('카드5만')이 가격 필드(객실 기본가 85,000)와 달라도 이름을 믿고 덧붙이지 않는다
  assert.equal(RoomCard.guestNameWithAmount({ channel: 'card', guestName: '카드5만', pricePerNight: 85000 }).amountText, '');
  // 대실 시간(15-20) 같은 두 자리 숫자는 금액으로 보지 않는다
  assert.equal(RoomCard.nameHasAmount('대실 15-20 홍길동'), false);
  assert.deepEqual(RoomCard.nameAmounts('차유미 5만원'), [50000]);
});

test('현금·카드가 아닌 채널(야놀자·여기어때·아고다·꿀스테이·네이버·옛 직접)은 금액을 표시하지 않는다', () => {
  for (const channel of ['nol', 'yeogi', 'agoda', 'kkulstay', 'naver', 'manual', 'google', undefined, null]) {
    const out = RoomCard.guestNameWithAmount({ channel, guestName: '홍길동', amount: 85000 });
    assert.equal(out.amountText, '', `채널 ${channel} 에 금액이 붙음`);
    assert.equal(out.name, '홍길동');
  }
  assert.equal(RoomCard.isCashCard({ channel: 'cash' }), true);
  assert.equal(RoomCard.isCashCard({ channel: 'card' }), true);
  assert.equal(RoomCard.isCashCard({ channel: 'naver' }), false);
});

// ---- 연장 바 확대 + 입실 취소 칩 (태경님 2026-12-12) --------------------------
//  1. 연장 칩이 얇아 손가락으로 잡기 어렵다 → 위·아래 여백·높이를 넉넉하게(최소 38px)
//  2. '연장 취소' 옆에 '입실 취소' 칩 — 끌어다 놓으면 그 예약의 호실을 비우고
//     미배정으로 되돌린다(방 초기화 + 연장 정리 + 캘린더 제목에서 호실 번호 제거 + Undo).
const CalendarLib = require(path.join(ROOT, 'lib', 'calendar.js'));

test('연장 칩은 손가락으로 잡기 넉넉한 높이·여백을 갖는다', () => {
  const chip = rule('.ext-chip');
  assert.ok(chip, '.ext-chip 규칙이 없음');
  const h = /min-height:(\d+)px/.exec(chip);
  assert.ok(h && Number(h[1]) >= 36, `min-height가 36px 이상이어야 함(현재 ${h ? h[1] : '없음'})`);
  const pad = /padding:(\d+)px\s+(\d+)px/.exec(chip);
  assert.ok(pad && Number(pad[1]) >= 6 && Number(pad[2]) >= 10, `위·아래 여백이 6px 이상이어야 함(현재 ${pad ? pad[0] : '없음'})`);
  const fs2 = /font-size:([\d.]+)px/.exec(chip);
  assert.ok(fs2 && Number(fs2[1]) >= 12, `칩 글자가 12px 이상이어야 함(현재 ${fs2 ? fs2[1] : '없음'})`);
  const bar = rule('.extend-bar');
  assert.match(bar, /padding:9px 10px/, '칩 바 여백도 넓혀야 함');
  assert.match(bar, /gap:7px/);
  // 예전 얇은 규격(패딩 2px 6px · 10px 글자)이 남아 있지 않다
  assert.doesNotMatch(chip, /padding:2px 6px/);
});

test('연장 바에 빨간 [입실 취소] 칩이 연장 취소 바로 옆에 있다', () => {
  assert.match(html, /class="ext-chip cancel" data-ext="cancel" draggable="true"><span class="ext-lbl">연장 취소<\/span><\/button>\s*<button type="button" class="ext-chip vacate" data-ext="vacate"><span class="ext-lbl">입실 취소<\/span><\/button>/);
  assert.match(rule('.ext-chip.vacate'), /background:#F3B8B8/);
  assert.match(rule('.ext-chip.vacate'), /color:#5C1010/);
  assert.match(rule('.ext-chip.vacate.selected'), /background:#E48484/);
  // 보드에서 입실 취소 칩을 끌고 올 때/칩을 먼저 눌렀을 때 빨간 표시
  assert.match(css, /#roomBoard \.room-card\.drop-vacate\{/);
  assert.match(css, /#roomBoard\.vacate-mode \.room-card\.occupied::after\{content:'입실 취소'/);
});

test('[입실 취소] 칩은 끌기가 아니라 누르기 전용 (연장 칩 드래그는 유지)', () => {
  // 칩 자체가 draggable 이 아니다 — 길게 눌러도 드래그 고스트가 생기지 않는다
  assert.doesNotMatch(html, /class="ext-chip vacate"[^>]*draggable="true"/, '입실 취소 칩이 아직 draggable=true');
  assert.match(rule('.ext-chip.vacate'), /cursor:pointer/, '손가락/마우스 커서가 끌기(grab)가 아니라 누르기(pointer)여야 함');
  // 터치 길게 누르기 드래그 대상에서도 빠진다
  assert.match(app, /el\.dataset\.ext === 'vacate'\) return null;/, 'draggableCardFrom 이 입실 취소 칩을 걸러 내지 않음');
  // 끌기 payload 로도 잡히지 않는다(연장 시간 칩은 그대로 끌 수 있다)
  assert.match(app, /el\.dataset\.ext !== 'vacate'\) return \{ kind: 'ext', id: el\.dataset\.ext \};/);
  // 기존 드래그 경로(방 카드 → 미배정 칸)는 남아 있다
  assert.match(app, /function touchDropTargetAt\(x, y\)[\s\S]{0,300}closest\('#unassignedCard'\)/);
  assert.match(html, /id="unDropHint"/);
});

test('연장 바 정돈 — 윗줄 연장 3칸(균등 3열) · 아랫줄 관리 3칸(균등 3열)', () => {
  // 마크업: 시간 칩 3개가 한 줄, 연장 취소·입실 취소·퇴실이 다음 줄
  assert.match(html, /class="extend-row extend-row-time">\s*<button[^>]*data-ext="90"[\s\S]*?data-ext="180"[\s\S]*?data-ext="300"[\s\S]*?<\/div>\s*<div class="extend-row extend-row-manage">/);
  // 칩이 뒤죽박죽 줄바꿈되지 않게 격자로 균등 배분
  assert.match(rule('.extend-bar'), /display:grid/);
  assert.doesNotMatch(rule('.extend-bar'), /flex-wrap:wrap/);
  assert.match(rule('.extend-row-time'), /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(rule('.extend-row-manage'), /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  // 칸 폭을 꽉 채워 세 칸·두 칸이 같은 폭으로 서고, 긴 글씨는 말줄임
  assert.match(rule('.ext-chip'), /width:100%/);
  assert.match(rule('.ext-chip'), /flex-direction:column/);
  assert.match(rule('.ext-lbl'), /text-overflow:ellipsis/);
  // 안내 문구는 격자 전체 폭 한 줄
  assert.match(rule('.extend-hint'), /grid-column:1\/-1/);
  // 마크업이 바뀐 만큼 CSS·JS 캐시도 함께 새로 받아야 한다(폰/웹뷰 캐시 버스트)
  const cssV = /style\.css\?v=([0-9a-z]+)/.exec(html);
  const appV = /app\.js\?v=([0-9a-z]+)/.exec(html);
  assert.ok(cssV && appV, 'style.css/app.js 버전 쿼리가 없음');
  assert.equal(cssV[1], appV[1], 'style.css 와 app.js 캐시 버전이 어긋나면 옛 CSS + 새 마크업으로 깨짐');
  assert.notEqual(cssV[1], '20261212d', '연장 바를 바꿨는데 캐시 버전이 그대로');
});

test('입실 취소는 호실을 비우고 미배정으로 되돌린다 (서버·화면 배선)', () => {
  // 화면: 칩을 놓거나 누르면 서버 unassign-room을 부른다
  assert.match(app, /async function unassignBooking\(bookingId\)/);
  assert.match(app, /'\/api\/bookings\/' \+ bookingId \+ '\/unassign-room'/);
  // 2단 카드의 특정 예약(칸)에 놓으면 그 예약이 대상, 방 묶음에 놓으면 숙박(없으면 대실)
  assert.match(app, /function extTargetOn\(el, roomId\)/);
  assert.match(app, /if \(dragPayload\.kind === 'ext' && String\(dragPayload\.id\) === 'vacate'\) return extTargetOn\(el, roomId\) \? 'ext' : 'no';/);
  assert.match(app, /if \(id === 'vacate'\) \{\s*const target = extTargetOn\(el, roomId\);/);
  // 연장 칩을 먼저 누른 뒤 방을 누르는 방식에서도 대실 칸에 입실 취소를 놓을 수 있다
  assert.match(app, /if \(cell\.classList\.contains\('dayuse'\) && selectedExtend !== 'vacate'\) return;/);
  assert.match(app, /board\.classList\.toggle\('vacate-mode', selectedExtend === 'vacate'\)/);
  // 서버: roomId를 비우고 assignment='unassigned', 연장 정리, 캘린더 제목에서 호실 번호 제거
  const route = server.slice(server.indexOf("endsWith('/unassign-room')"), server.indexOf("endsWith('/unassign-room')") + 4200);
  assert.match(route, /b\.roomId = null/);
  assert.match(route, /b\.assignment = 'unassigned'/);
  assert.match(route, /b\.extension = null/);
  assert.match(route, /removeRoomNumber\(rawTitle\)/);
  assert.match(route, /enqueueCalendarWrite\(b, oldTitle, newTitle, 'unassign-room'\)/);
  assert.match(route, /pushUndoEntry\('unassign-room'/);
  // 제목에서 앞 호실 번호만 뗀다(뒷부분은 그대로)
  assert.equal(CalendarLib.removeRoomNumber('306디럭스-황선민(때)도'), '디럭스-황선민(때)도');
  assert.equal(CalendarLib.removeRoomNumber('305미니-차유미(때)차 3257. 미리주차'), '미니-차유미(때)차 3257. 미리주차');
  assert.equal(CalendarLib.removeRoomNumber('디럭스-김(현)도'), '디럭스-김(현)도');
  assert.equal(CalendarLib.removeRoomNumber('307대실-전혜수(현)도 15-20'), '대실-전혜수(현)도 15-20');
});

test('연장 바 칩 클릭 — [입실 취소](data-ext="vacate")가 NaN이 아니라 \'vacate\'로 선택된다', () => {
  // app.js 의 chip.onclick 본문을 그대로 떼어 내 mock으로 실행한다(글자만 보는 검사가 아니라 실제 동작 검사).
  const m = /chip\.onclick = \(e\) => \{([\s\S]*?)\n    \};/.exec(app);
  assert.ok(m, 'chip.onclick 핸들러를 app.js에서 찾지 못함');
  const body = m[1];
  // 예전 버그 모양(Number(chip.dataset.ext) 하나로 뭉뚱그리기)이 남아 있지 않다
  assert.doesNotMatch(body, /const v = chip\.dataset\.ext === 'cancel' \? 'cancel' : Number\(chip\.dataset\.ext\);/);

  const click = (ext, selected) => {
    const picked = [];
    const fn = new Function('e', 'chip', 'suppressClickUntil', 'selectedExtend', 'setExtendSelection', body);
    fn({ preventDefault() {} }, { dataset: { ext } }, 0, selected, v => picked.push(v));
    return picked;
  };

  // 입실 취소: 'vacate' 글자가 그대로 선택된다(NaN이면 아무것도 선택되지 않던 버그)
  assert.deepEqual(click('vacate', null), ['vacate'], '입실 취소 칩이 vacate로 선택되지 않음');
  // 이미 선택된 입실 취소를 다시 누르면 해제
  assert.deepEqual(click('vacate', 'vacate'), [null], '입실 취소 칩 재클릭 시 해제되지 않음');
  // 연장 취소도 글자 그대로
  assert.deepEqual(click('cancel', null), ['cancel']);
  // 연장 시간 칩은 숫자로 (문자열 '90'과 숫자 90이 섞이지 않게)
  assert.deepEqual(click('90', null), [90]);
  assert.deepEqual(click('180', null), [180]);
  assert.deepEqual(click('300', null), [300]);
  // 이미 선택된 연장 시간을 다시 누르면 해제(String/Number 혼용 비교로 어긋나지 않게)
  assert.deepEqual(click('90', 90), [null]);
  // 모르는 값은 조용히 NaN이 되지 않고 숫자 변환을 거친다(방어)
  assert.deepEqual(click('120', null), [120]);
});
