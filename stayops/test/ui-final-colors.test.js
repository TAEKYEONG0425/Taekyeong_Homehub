// StayOps 최종 색상 + 주간 달력 밀도 테스트 — Node 내장만 사용. Run: npm test
//
// 태경님 확정(2026-12-12):
//  [채널 색 6종] 여기어때 #E53935 · 야놀자(놀) #1E88E5 · 꿀스테이 #EAB308 · 네이버 #03C75A
//                · 아고다 #7E57C2 · 현금/카드 #6B7280
//    → 채널 칩 · 범례 · 호실 카드 배지 · 일정 배지 전체에 같은 색
//  [호실 칸 배경 3종] 연장(노랑, 최우선) · 대실(연한 파랑, 기존 유지) · 연박 2박 이상(연한 연두 #DCFCE7 · 테두리 #86EFAC)
//  [주간 달력 밀도]
//   1) 좁은 화면(≤480px · 폴드 접힘 390px)에서 날짜 칸 54~68px → 한 화면에 5~7일
//   2) 펼침 상태는 구글 캘린더식 얇은 1줄 칩 최대 6개 + '··· (+N)' 요약 (전체는 [오늘 일정 보기])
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
const RoomCard = require(path.join(PUBLIC, 'room-card.js'));

// 선택자 하나의 규칙 본문(중괄호 안)을 꺼낸다 — @media 안에 있는 것은 못 집는다.
function rule(selector, src = css) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp('(?:^|\\n)' + esc + '\\{', 'm').exec(src);
  if (!m) return '';
  const i = m.index + m[0].indexOf(selector);
  return src.slice(i, src.indexOf('}', i) + 1);
}
function mediaBlock(condition) {
  const i = css.indexOf('@media ' + condition + '{');
  if (i < 0) return '';
  // 중괄호 짝을 세어 블록 전체를 꺼낸다
  let depth = 0, j = css.indexOf('{', i);
  for (let k = j; k < css.length; k++) {
    if (css[k] === '{') depth++;
    else if (css[k] === '}') { depth--; if (depth === 0) return css.slice(i, k + 1); }
  }
  return '';
}

// ---- 채널 색 6종 -------------------------------------------------------------
const FINAL = {
  yeogi: '#E53935',
  nol: '#1E88E5',
  kkulstay: '#EAB308',
  naver: '#03C75A',
  agoda: '#7E57C2',
  cash: '#6B7280',
  card: '#6B7280',
};

test('채널 색 6종 — 호실 카드 배지(.rc-ch)·일간 일정 배지(.dv-ch)·미배정 배지(.un-ch)가 같은 색', () => {
  for (const [id, color] of Object.entries(FINAL)) {
    for (const prefix of ['rc-ch', 'dv-ch', 'un-ch']) {
      const r = rule(`.${prefix}.ch-${id}`);
      assert.ok(r, `.${prefix}.ch-${id} 규칙이 없음`);
      assert.match(r, new RegExp('background:' + color, 'i'), `.${prefix}.ch-${id} 가 ${color} 가 아님: ${r}`);
    }
  }
});

test('서버 채널 목록·화면 브랜드 표도 같은 6색 (칩·범례 색의 원본)', () => {
  assert.match(server, /\{ id: 'yeogi', name: '여기어때', color: '#E53935' \}/);
  assert.match(server, /\{ id: 'nol', name: '놀 \(NOL\)', color: '#1E88E5' \}/);
  assert.match(server, /\{ id: 'kkulstay', name: '꿀스테이', color: '#EAB308' \}/);
  assert.match(server, /\{ id: 'naver', name: '네이버', color: '#03C75A' \}/);
  assert.match(server, /\{ id: 'agoda', name: '아고다', color: '#7E57C2' \}/);
  assert.match(server, /\{ id: 'cash', name: '현금', color: '#6B7280', offline: true \}/);
  assert.match(server, /\{ id: 'card', name: '카드', color: '#6B7280', offline: true \}/);
  assert.match(app, /const CH_BRAND = \{ nol: '#1E88E5', yeogi: '#E53935', agoda: '#7E57C2', kkulstay: '#EAB308', naver: '#03C75A', google: '#4285F4', cash: '#6B7280', card: '#6B7280' \}/);
  // 예전 로고 색이 하나도 남지 않는다
  for (const old of ['#FF3478', '#FF3B5C', '#6C2FF2', '#FFB300', '#7B61FF', '#607D8B']) {
    assert.equal(css.includes(old), false, `style.css에 예전 색 ${old}`);
    assert.equal(app.includes(old), false, `app.js에 예전 색 ${old}`);
    assert.equal(server.includes(old), false, `server.js에 예전 색 ${old}`);
  }
});

test('주간 달력 칩도 같은 색을 쓴다 (칩 배경 = 채널 색 막대)', () => {
  // 칩은 --ch 변수로 채널 색을 받고, 색막대(.wc-bar)가 그 색을 칠한다
  assert.match(app, /<i class="wc-bar"><\/i>/);
  assert.match(app, /style="--ch:\$\{chColor\(b\.channel\)\}"/);
  assert.match(rule('.wc-bar'), /background:var\(--ch/);
});

// ---- 호실 칸 배경 3종 --------------------------------------------------------
test('호실 칸 배경: 연장 노랑(최우선) · 대실 연한 파랑(기존) · 연박 연한 연두(#DCFCE7/#86EFAC)', () => {
  // 연장 — 기존 머스타드/연한 노랑 유지
  const ext = rule('#roomBoard .room-card.extended');
  assert.ok(ext, '연장 칸 규칙이 없음');
  assert.match(ext, /background:linear-gradient\(180deg,#F8DF86,#F4D56D/);
  // 대실 — 기존 연한 보라·파랑 유지
  assert.match(rule('.room-card.occupied.dayuse'), /background:linear-gradient\(180deg,#fafaff,#eff0ff\)/);
  // 연박 — 연한 연두 + 연두 테두리
  const long = rule('#roomBoard .room-card.occupied.tone-long');
  assert.ok(long, '연박 칸(.tone-long) 규칙이 없음');
  assert.match(long, /#DCFCE7/i);
  assert.match(long, /border-color:#86EFAC/i);
  // 우선순위: 연장 규칙이 연박 규칙보다 뒤에 있어 같은 특이도에서 이긴다
  assert.ok(css.indexOf('#roomBoard .room-card.extended{') > css.indexOf('#roomBoard .room-card.occupied.tone-long{'),
    '연장(extended) 규칙이 연박(tone-long)보다 뒤에 있어야 최우선으로 칠해진다');
});

test('칸 색은 room-card.js cellTone 한 곳에서 정하고 화면은 클래스만 붙인다', () => {
  assert.equal(typeof RoomCard.cellTone, 'function');
  assert.equal(RoomCard.cellTone({ kind: 'stay', checkIn: '2026-12-12', checkOut: '2026-12-14' }), 'long');
  assert.equal(RoomCard.cellTone({ kind: 'stay', checkIn: '2026-12-12', checkOut: '2026-12-13' }), 'single');
  assert.equal(RoomCard.cellTone({ kind: 'dayuse', checkIn: '2026-12-12', checkOut: '2026-12-12' }), 'dayuse');
  assert.equal(RoomCard.cellTone({ kind: 'stay', checkIn: '2026-12-12', checkOut: '2026-12-14', extension: { minutes: 90 } }), 'ext');
  // 화면: tone-long 클래스를 붙이고, 연장·대실은 기존 클래스가 맡는다
  const cell = app.slice(app.indexOf('function occupiedCellHtml'), app.indexOf('function renderBoard() {'));
  assert.match(cell, /tone === 'long' \? 'tone-long' : ''/);
  assert.match(cell, /RoomCard\.cellTone\(b\)/);
});

// ---- 주간 달력 밀도 1) 좁은 화면 5~7일 --------------------------------------
test('좁은 화면(≤480px)에서 날짜 칸 54~68px — 한 화면에 5~7일이 보인다', () => {
  const block = mediaBlock('(max-width:480px)');
  assert.ok(block, '480px 이하 미디어 블록이 없음');
  const m = /\.weekstrip\{--wcal-cell:(\d+)px\}/.exec(block);
  assert.ok(m, '좁은 화면의 --wcal-cell 값이 없음');
  const px = Number(m[1]);
  assert.ok(px >= 54 && px <= 68, `--wcal-cell 이 54~68px 여야 함 (현재 ${px}px)`);
  // 390px(폴드 접힘)에서 5일 이상 보인다
  assert.ok(Math.floor(390 / (px + 2)) >= 5, `390px 화면에 5일 이상 안 보임 (${Math.floor(390 / (px + 2))}일)`);
  // 가운데 고정 프레임·스냅 스크롤은 그대로 (--wcal-cell 을 같이 쓴다)
  assert.match(rule('.wcal-frame'), /width:var\(--wcal-cell\)/);
  assert.match(rule('.wcal-frame'), /left:50%/);
  assert.match(rule('.weekcal'), /scroll-snap-type:x mandatory/);
  assert.match(rule('.wday'), /scroll-snap-align:center/);
  assert.match(rule('.weekgrid'), /padding-inline:calc\(50% - var\(--wcal-cell,84px\) \/ 2\)/);
  // HTML 구조도 그대로 — 프레임은 날짜 스트립 위에 겹쳐 있다
  assert.match(html, /class="wcal-frame"/);
});

// ---- 주간 달력 밀도 2) 컴팩트 요약 칩 ----------------------------------------
test('펼친 달력은 얇은 1줄 칩 최대 6개 + \'··· (+N)\' — 전체는 [오늘 일정 보기]', () => {
  // 최대 개수는 상수 한 곳
  assert.match(app, /const WEEK_CHIP_MAX = 6;/);
  const fn = app.slice(app.indexOf('function renderWeekly('), app.indexOf("// ---- 호실 카드판"));
  assert.match(fn, /const shown = list\.slice\(0, WEEK_CHIP_MAX\)/);
  assert.match(fn, /const hidden = list\.length - shown\.length/);
  assert.match(fn, /··· \(\+\$\{hidden\}\)/);
  assert.match(fn, /class="wmore"/);
  assert.match(fn, /aria-label="\$\{d\} 일간 객실판 보기, 예약 \$\{list\.length\}건"/);
  // '··· (+N)'을 누르면 그 날 [오늘 일정 보기]를 편다
  assert.match(app, /querySelectorAll\('\.wmore'\)/);
  assert.match(app, /setDailyOpen\(true\)/);
  // 칩은 얇은 1줄(고정 높이) · 한 줄 말줄임
  const chip = rule('.wchip');
  assert.match(chip, /height:16px/);
  assert.match(chip, /white-space:nowrap/);
  assert.match(chip, /overflow:hidden/);
  assert.match(rule('.wmore'), /height:16px/);
  // 예전 두꺼운 칩(색 배경 전체 + 1글자 배지)은 없다
  assert.doesNotMatch(app, /<span class="wc-ch">/);
  assert.doesNotMatch(fn, /background:' \+ chColor/);
});
