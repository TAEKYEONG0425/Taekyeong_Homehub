// 모바일(390px·폴드7 접힘) 화면 확인 — 2026-12-12 태경 님 요청 두 건
//  ① "위에 보기(드롭다운)가 4개뿐이니 접지 말고 그냥 옆으로 펼쳐놔" → 4개 탭을 한 줄 4칸으로
//  ② "주간 달력에서 중간에 있는 날짜를 눌렀을 때 아래 호실 카드판으로 화면이 내려가는 기능이 안 된다"
//     → 레이아웃 안정 뒤 좌표로 내려가고, 제자리면 한 번 더 확실하게
// 화면을 실제로 띄우지 않고 마크업·CSS·스크립트 규칙을 고정한다(렌더 확인은 390px 캡처로 했다).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pub = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(pub, 'style.css'), 'utf8');
const app = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');

// @media (max-width:640px) 블록만 꺼낸다(중첩 중괄호 세기)
function mobileBlock(source) {
  const start = source.indexOf('@media (max-width:640px)');
  assert.ok(start > 0, '모바일 미디어 쿼리가 없다');
  let i = source.indexOf('{', start), depth = 0, end = -1;
  for (let j = i; j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}') { depth--; if (depth === 0) { end = j; break; } }
  }
  return source.slice(i, end);
}

test('상단 4개 탭: 넓은 화면은 긴 이름, 폰은 짧은 이름(.tab-short)을 쓴다', () => {
  const nav = html.slice(html.indexOf('id="subNav"'), html.indexOf('</nav>'));
  const tabs = [...nav.matchAll(/data-tab="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(tabs, ['calendar', 'pricing', 'competitors', 'work']);
  for (const s of ['달력', '가격', '경쟁가', '예약·작업']) assert.ok(nav.includes(s), `짧은 라벨 ${s} 없음`);
  for (const s of ['통합 달력', '가격 엔진', '경쟁가 대시보드']) assert.ok(nav.includes(s), `긴 라벨 ${s} 없음`);
  assert.match(nav, /class="tab-full"/);
  assert.match(nav, /class="tab-short"/);
  // 기본(넓은 화면)은 긴 이름만 보인다
  assert.match(css, /\.tab-short\{display:none\}/);
});

test('폰(≤640px)에서는 보기 드롭다운을 숨기고 4개 탭을 한 줄 4칸으로 펼친다', () => {
  const mob = mobileBlock(css);
  // 보기 드롭다운·빈 툴바는 숨김
  assert.match(mob, /\.view-pill\{display:none\}/);
  assert.match(mob, /\.toolbar\{display:none\}/);
  // 탭은 grid 4칸, 넘침 없이
  assert.match(mob, /\.subtabs\{[^}]*display:grid[^}]*grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
  assert.doesNotMatch(mob, /\.subtabs\{display:none\}/, '폰에서 탭을 숨기면 안 된다');
  // 폰에서는 짧은 이름, 글자가 꺾이지 않게
  assert.match(mob, /\.subtabs \.tab-full\{display:none\}/);
  assert.match(mob, /\.subtabs \.tab-short\{display:inline\}/);
  assert.match(mob, /\.subtabs \.tab\{[^}]*white-space:nowrap/);
  // 드롭다운은 DOM 에 남겨 둔다(폰 밖 화면·기존 스크립트가 참조한다)
  assert.match(html, /id="viewSelect"/);
});

test('날짜를 누르면 호실 카드판으로 내려간다 — 레이아웃 안정(60ms) 뒤 좌표 스크롤 + 확실한 대비책', () => {
  const fn = app.slice(app.indexOf('function focusRoomBoard()'), app.indexOf('function setBaseDate('));
  assert.ok(fn.length > 100, 'focusRoomBoard 를 찾지 못했다');
  // 60ms 뒤로 미룬다(달력 펼침·카드판 다시 그리기 뒤에 잰다)
  assert.match(fn, /setTimeout\(\(\) => \{[\s\S]*\}, 60\);/);
  // 카드 위 64px 을 빼고 좌표로 내려간다 — WebView 에서 scrollIntoView 가 누락되던 자리
  assert.match(app, /function roomBoardScrollTop\(card\) \{[\s\S]{0,200}getBoundingClientRect\(\)\.top \+ pageScrollY\(\) - 64/);
  assert.match(fn, /window\.scrollTo\(\{ top, behavior: 'smooth' \}\)/);
  // smooth 를 무시하는 WebView: 좌표로 한 번 더, 그래도 안 되면 scrollIntoView
  assert.match(fn, /window\.scrollTo\(0, roomBoardScrollTop\(card\)\)/);
  assert.match(app, /card\.scrollIntoView\(\{ behavior: 'smooth', block: 'start' \}\)/);
  assert.match(fn, /if \(moved\) return;/);
  // 카드판 강조 테두리는 그대로
  assert.match(fn, /classList\.add\('date-jump'\)/);
});
