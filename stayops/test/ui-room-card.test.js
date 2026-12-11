// 호실 카드 위·아래 2단 UI 검사 — Node 내장만 사용. Run: npm test
//  - 카드 안이 윗단(대실·연장)과 아랫단(숙박 손님)으로 나뉘어 그려진다
//  - 2단 카드는 기존 1단 칸에 우겨넣지 않고 카드 높이 자체를 두 칸으로 늘리고 1:1로 나눈다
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

test('호실 카드는 room-card.js로 윗단·아랫단을 나눠 그린다', () => {
  assert.match(app, /RoomCard\.buildCard\(\{ room: r, hits, formatName: guestDisplay \}\)/);
  assert.match(app, /class="rc-tier rc-tier-top"/);
  assert.match(app, /class="rc-tier rc-tier-main"/);
  assert.match(app, /rc-sub \$\{l\.kind\}/, '윗단 줄은 대실/연장 클래스로 구분');
  // 2단 카드에 별도 클래스를 붙여 CSS로 단 구분선을 그린다
  assert.match(app, /card && card\.twoTier \? 'two-tier'/);
  assert.match(css, /\.rc-tier-top \+ \.rc-tier-main\{border-top:1px dashed/);
  assert.match(css, /\.rc-sub\.ext\{/);
});

test('2단 카드는 높이를 두 칸으로 늘리고 윗·아랫단을 1:1로 나눈다', () => {
  // "한 칸을 늘리라는 거지 기존 칸에서 반반을 하라는 말이 아니야" (태경님 2026-12-12)
  // 1단 슬롯 높이를 변수로 두고, 2단 카드만 그 두 배로 키운다.
  assert.match(css, /\.room-card\{\s*--rc-slot:56px;/, '1단 슬롯 높이 변수가 없음');
  assert.match(css, /\.room-card\.occupied\.two-tier\{min-height:calc\(var\(--rc-slot\) \* 2\)\}/);
  // 윗단·아랫단은 같은 몫(flex 1 1 0)으로 나눠 갖는다
  assert.match(css, /\.room-card\.two-tier \.rc-tier\{flex:1 1 0;/, '2단이 1:1로 나뉘지 않음');
  assert.match(css, /\.room-card\.two-tier \.rc-top\{flex:0 0 auto\}/, '머리글은 높이를 나눠 갖지 않아야 함');
  // 같은 줄의 1단 카드가 2단 카드 높이에 끌려 늘어나지 않게
  assert.match(css, /\.board\{[^}]*align-items:start/);
  // 큰글씨 모드도 슬롯 높이 변수를 같이 키운다(2단 = 변수 × 2가 그대로 적용)
  assert.match(css, /body\.large-text-mode \.room-card\{--rc-slot:86px;/);
  assert.match(css, /body\.large-text-mode \.room-card\{--rc-slot:80px;/);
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

test('대실은 종료 시각이 지나도 윗단에 남고, 연장도 유지된다', () => {
  const B = require('../public/room-card.js');
  const stay = { id: 'B1', roomId: 'R302', kind: 'stay', status: 'confirmed', guestName: '김*수', checkIn: '2026-12-12', checkOut: '2026-12-13', extension: { minutes: 90, payment: 'needed' } };
  const day = { id: 'D1', roomId: 'R302', kind: 'dayuse', status: 'confirmed', guestName: '홍길동', checkIn: '2026-12-12', checkOut: '2026-12-12', timeRange: { startHour: 15, endHour: 20 } };
  const card = B.buildCard({ hits: [stay, day], formatName: n => n });
  assert.deepEqual(card.top.map(l => l.kind), ['dayuse', 'extension'], '대실(끝난 시각)과 연장이 모두 남아야 함');
  assert.equal(card.main.id, 'B1');
  assert.equal(card.twoTier, true);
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
