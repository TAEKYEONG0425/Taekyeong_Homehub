// StayOps 2차 다듬기 — 가운데 정렬 · 2단 양쪽 호실 번호 · 현금/카드 회색 · Google Calendar 범례 제거
// Node 내장만 사용. Run: npm test
//  - [▶ 오늘 일정 보기 · N건] 토글은 왼쪽 정렬이 아니라 정중앙(justify-content:center)
//  - 2단 칸(대실+숙박)은 위·아래 칸 모두 자기 호실 번호를 보여 준다
//  - 현금·카드는 둘 다 회색(#6B7280) — 호실 카드 배지·범례 dot·유입 건수 칩·일간 일정 배지 동일
//  - 주간 달력 아래 색상 범례·채널 필터에 'Google Calendar'는 남지 않는다
//    (실제 예약 채널 + 현금/카드/직접만 표시. 서버 채널 목록에는 동기화 원본으로 남겨 둔다)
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
  // 다른 채널 색은 그대로 (네이버 녹색·여기어때 빨강·야놀자 파랑·꿀스테이 주황·아고다 보라)
  assert.match(rule('.rc-ch.ch-naver'), /background:#03C75A/);
  assert.match(rule('.rc-ch.ch-yeogi'), /background:#FF3B5C/);
  assert.match(rule('.rc-ch.ch-kkulstay'), /background:#FFB300/);
  assert.match(rule('.rc-ch.ch-agoda'), /background:#6C2FF2/);
  assert.match(server, /\{ id: 'nol', name: '놀 \(NOL\)', color: '#7B61FF' \}/);
});

test('색상 범례·채널 필터에서 Google Calendar 항목이 빠진다', () => {
  // 범례는 실제 예약 채널 + 현금/카드/직접만 — 'google'은 뺀다
  assert.match(app, /const visibleChannels = channels\.filter\(c => c\.id !== 'google' &&/);
  // 범례 그리기·채널 필터 모두 그 목록만 쓴다
  const legend = app.slice(app.indexOf("#legend').innerHTML ="), app.indexOf("#legend').innerHTML =") + 300);
  assert.match(legend, /visibleChannels\.map/);
  assert.doesNotMatch(legend, /channels\.map/, '범례가 전체 채널 목록을 그대로 그리면 안 됨');
  // 구글 채널 자체는 서버에 남아 있다 — .ics 가져오기·캘린더 동기화가 그 채널을 쓴다
  assert.match(server, /\{ id: 'google', name: 'Google Calendar', color: '#4285F4' \}/);
  // 화면의 한 글자 배지 표에는 남아 있다(구글에서 온 예약 표시용)
  assert.match(app, /google: '구'/);
});
