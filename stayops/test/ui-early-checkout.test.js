// 조기 [퇴실] 버튼 — 화면 배선(마크업·모드·API·스타일) 테스트. Run: npm test
//
// 태경님 요청(2026-12-12): 호실 카드판 하단 액션 바(연장 취소·입실 취소 옆) [퇴실] 버튼.
//  - 칩을 누르면 퇴실 모드 → 호실 카드(또는 2단 카드의 그 예약 칸)를 누르면 그 예약이 퇴실
//  - 이미 퇴실한 카드를 다시 누르면 되돌리기(checkedOut:false)
//  - 화면은 POST /api/bookings/:id/checkout, 실패하면 스냅샷으로 되돌린다
//  - 퇴실 카드는 흐리게(opacity .45~.5) + 작은 '퇴실' 배지, 끌기 금지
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

function rule(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp('(?:^|\\n)' + esc + '\\{', 'm').exec(css);
  if (!m) return '';
  const i = m.index + m[0].indexOf(selector);
  return css.slice(i, css.indexOf('}', i) + 1);
}
function fnBody(name) {
  const start = app.indexOf('function ' + name + '(');
  const asy = app.indexOf('async function ' + name + '(');
  const i = start >= 0 ? start : asy;
  assert.ok(i >= 0, name + ' 함수가 없습니다');
  // 다음 top-level function/async function 까지
  const rest = app.slice(i + 10);
  const m = /\n(?:async )?function [A-Za-z0-9_$]+\(/.exec(rest);
  return app.slice(i, m ? i + 10 + m.index : app.length);
}

test('[퇴실] 칩은 연장 취소·입실 취소 바로 옆(같은 줄)에 있다', () => {
  const manage = html.slice(html.indexOf('extend-row extend-row-manage'), html.indexOf('id="extendHint"'));
  assert.match(manage, /class="ext-chip cancel" data-ext="cancel" draggable="true"[\s\S]*class="ext-chip vacate" data-ext="vacate"[\s\S]*class="ext-chip checkout" data-ext="checkout"/);
  assert.match(manage, /<span class="ext-lbl">퇴실<\/span>/);
  // 탭 전용 — 끌기 없음(입실 취소와 같은 규칙)
  assert.doesNotMatch(manage, /class="ext-chip checkout"[^>]*draggable="true"/);
  assert.match(rule('.extend-row-manage'), /repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(rule('.ext-chip.checkout'), /cursor:pointer/);
});

test('퇴실 모드: 칩을 누르면 그 모드가 켜지고, 카드를 누르면 그 예약이 대상이 된다', () => {
  const set = fnBody('setExtendSelection');
  assert.match(set, /board\.classList\.toggle\('checkout-mode', selectedExtend === 'checkout'\)/);
  assert.match(app, /let selectedExtend = null;\s*\/\/[^\n]*'checkout'/);
  // 칩 클릭은 'checkout'을 글자 그대로 넘긴다
  const bar = fnBody('initExtendBar');
  assert.match(bar, /raw === 'cancel' \|\| raw === 'vacate' \|\| raw === 'checkout'/);
  // 카드(칸) 탭 → extTargetOn이 그 칸의 예약 → toggleCheckout
  const board = fnBody('renderBoard');
  assert.match(board, /if \(selectedExtend === 'checkout'\) \{[\s\S]{0,220}toggleCheckout\(target\.id\)/);
  // 마우스로 칩을 카드에 끌어다 놓아도 같은 동작
  const drop = fnBody('handleDropOn');
  assert.match(drop, /if \(id === 'checkout'\) \{[\s\S]{0,200}toggleCheckout\(target\.id\)/);
  // 드롭 판정: 묵는 중인 예약이 있는 방·칸이면 받는다
  const state = fnBody('dropStateFor');
  assert.match(state, /String\(dragPayload\.id\) === 'checkout'\) return extTargetOn\(el, roomId\) \? 'ext' : 'no';/);
});

test('퇴실 토글은 POST /api/bookings/:id/checkout — 0초 반영 후 실패하면 되돌린다', () => {
  const t = fnBody('toggleCheckout');
  assert.match(t, /'\/api\/bookings\/' \+ bookingId \+ '\/checkout'/);
  assert.match(t, /JSON\.stringify\(\{ checkedOut: next \}\)/);
  assert.match(t, /const next = !b\.checkedOut;/, '이미 퇴실이면 누를 때 되돌린다');
  assert.match(t, /beginOptimistic\(\)/, '먼저 화면에 반영');
  assert.match(t, /rollbackOptimistic\(snap\)/, '실패하면 원래대로');
  assert.match(t, /checkedOutDate: next \? \(todayStr \|\| todayLocal\(\)\) : null/);
  // 실패 메시지·성공 안내
  assert.match(t, /퇴실: \$\{label\}/);
  assert.match(t, /퇴실 취소: \$\{label\}/);
});

test('퇴실 카드는 흐리게(opacity .45~.5) + 작은 퇴실 배지, 끌기 금지', () => {
  const r = rule('#roomBoard .room-card.occupied.checked-out');
  const m = /opacity:\s*(0?\.\d+)/.exec(r);
  assert.ok(m, '퇴실 카드에 opacity가 없습니다');
  const v = Number(m[1]);
  assert.ok(v >= 0.45 && v <= 0.5, `opacity는 0.45~0.5여야 합니다: ${v}`);
  assert.match(rule('.rc-tag.out'), /background:/);
  // 카드 한 장 그리기: 퇴실이면 checked-out 클래스·퇴실 배지·draggable=false
  const cell = app.slice(app.indexOf('function occupiedCellHtml'), app.indexOf('function renderBoard() {'));
  assert.match(cell, /out \? 'checked-out' : ''/);
  assert.match(cell, /class="rc-tag out"/);
  // 퇴실 카드 + 퇴실일 연장 줄(2026-12-13)은 끌기 금지 — 나머지 칸은 자기 id로 끌린다
  assert.match(cell, /draggable="\$\{\(out \|\| carry\) \? 'false' : 'true'\}"/);
  // 길게 눌러도 드래그가 시작되지 않는다(터치)
  assert.match(app, /el\.classList\.contains\('checked-out'\)\) return null;/);
});

test('퇴실한 방에는 새 숙박을 바로 넣는다 (겹쳐 넣기 아님)', () => {
  // 판정: 아직 묵는 중인 예약이 없으면 'stack'이 아니라 빈 방처럼 배정
  const state = fnBody('dropStateFor');
  assert.match(state, /if \(activeRoomBookingsOn\(room\.id\)\.length\) return 'stack';/);
  // 실행: 겹침 없는 방이면 일반 배정
  const drop = fnBody('handleDropOn');
  assert.match(drop, /!activeRoomBookingsOn\(roomId\)\.length\) return assignRoom\(id, roomId\);/);
  // 배정 가능한 방 계산·연쇄이동·맞바꾸기 짝에서 퇴실 예약은 빠진다
  assert.match(fnBody('freeRoomsFor'), /b\.status === 'confirmed' && !b\.checkedOut/);
  assert.match(fnBody('chainable'), /x\.status === 'confirmed' && !x\.checkedOut/);
  assert.match(fnBody('swapPartnerFor'), /activeRoomBookingsOn\(roomId\)/);
  assert.match(fnBody('activeRoomBookingsOn'), /filter\(x => !x\.checkedOut\)/);
});

test('서버: POST /api/bookings/:id/checkout — 플래그만 세우고 방을 비운다', () => {
  const route = server.slice(server.indexOf("endsWith('/checkout') && req.method === 'POST'"), server.indexOf("endsWith('/checkout') && req.method === 'POST'") + 4200);
  assert.match(route, /b\.checkedOut = true;/);
  assert.match(route, /b\.checkedOutAt = new Date\(\)\.toISOString\(\);/);
  assert.match(route, /b\.checkedOutDate = businessToday\(\);/);
  assert.match(route, /wantOut === isCheckedOut\(b\)/, '같은 상태면 아무 일도 하지 않는다');
  assert.match(route, /code: 'unassigned'/);
  assert.match(route, /code: 'not_confirmed'/);
  assert.match(route, /pushUndoEntry\('checkout'/, '실행취소에 쌓는다');
  assert.match(route, /refreshAutoBlocks\(/, '퇴실로 방이 비면 15실 자동 차단을 다시 본다');
  // 점유·충돌·잔여·오버부킹 계산에서 빠진다
  assert.match(server, /function holdsRoom\(b\) \{ return Boolean\(b && b\.status === 'confirmed' && !b\.checkedOut\); \}/);
  assert.match(server, /function occupiedOn\(roomId, dateStr\) \{\s*\n\s*return bookings\.some\(b => b\.roomId === roomId && holdsRoom\(b\)/);
  // 실행취소로 퇴실 전 상태로 돌아온다
  assert.match(server, /if \('checkedOut' in snap\) \{/);
});

test('폰이 새 화면을 받도록 캐시 버스트를 올렸다', () => {
  const versions = [...html.matchAll(/\?v=([0-9a-z]+)/g)].map(m => m[1]);
  assert.ok(versions.length >= 5);
  assert.equal(new Set(versions).size, 1, '모든 정적 파일 버전이 같아야 한다');
  assert.ok(versions[0] > '20261212q', `퇴실 버튼 이전보다 새 버전이어야 함: ${versions[0]}`);
});

test('방 이동(moveBooking)도 퇴실 카드를 충돌로 보지 않는다 — 끌어서 퇴실한 방으로 옮길 수 있다', () => {
  // 예전에는 moveBooking의 clash 판정에 !x.checkedOut이 빠져 있어,
  // 퇴실 카드만 남은 방으로 카드를 끌면 API도 보내기 전에 '이미 예약이 있어요'로 막혔다.
  const move = fnBody('moveBooking');
  assert.match(move, /x\.status === 'confirmed' && !x\.checkedOut && x\.roomId === roomId && x\.checkIn < b\.checkOut/);
  // 드롭 판정(dropStateFor)과 같은 기준 — 아직 묵는 중인 예약만 충돌
  const state = fnBody('dropStateFor');
  assert.match(state, /x\.status === 'confirmed' && !x\.checkedOut && x\.roomId === room\.id/);
  // 퇴실 카드가 남은 방은 activeRoomBookingsOn이 비어 있어 'ok'로 들어온다
  assert.match(state, /if \(!clash\) return 'ok';/);
});

test('화면 캐시 버스트를 퇴실 방 이동 수정판으로 올렸다', () => {
  const versions = [...html.matchAll(/\?v=([0-9a-z]+)/g)].map(m => m[1]);
  assert.ok(versions.length >= 5);
  assert.equal(new Set(versions).size, 1, '모든 정적 파일 버전이 같아야 한다');
  assert.ok(versions[0] > '20261216a', `퇴실 방 이동 수정 이전 버전: ${versions[0]}`);
});
