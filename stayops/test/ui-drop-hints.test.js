// 📳 드래그 잡힘 진동 강화 · 놓을 수 있는 방 점선(드래그 시작 즉시) — 화면 배선·스타일 검사
//   태경님 요청(2026-12-12):
//    1) 1초 롱프레스로 카드가 잡히는 순간 진동이 너무 약하다 → 두 번 세게(80ms·40ms·120ms).
//       「해밀」 안드로이드 WebView에는 VIBRATE 권한이 있어야 울리므로 앱 브리지가 있으면 그걸 먼저 쓴다.
//    2) 이미 방에 배정된 카드(2단 대실·숙박 포함)를 끌 때도 미배정 카드처럼,
//       드래그가 시작되자마자 이동 가능(빈 방·겹침)·맞바꾸기·1박 밀어내기 방 전부에 점선 테두리.
//       손가락(마우스)이 올라간 방은 더 진하게.
//    3) 연장 바: 시간 칩 3개는 무조건 한 줄(3열), 칸 안 글씨는 정확히 두 줄.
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
  // 여러 선택자를 쉼표로 묶은 규칙(`\n.a, .b{...}`)도 찾는다
  const m = new RegExp('(?:^|\\n)' + esc + '\\s*(?:,[^{]*)?\\{([^}]*)\\}', 'm').exec(css);
  return m ? m[0] : '';
}
const appCode = app.replace(/^\s*\/\/.*$/gm, ''); // 주석은 빼고 본다

// ---- 1) 진동 ---------------------------------------------------------------------
test('드래그가 잡히는 진동은 손으로 느껴지게 두 번 — 80ms·쉼 40ms·120ms', () => {
  assert.match(app, /grab:\s*\[0,\s*80,\s*40,\s*120\]/, 'HAPTIC.grab 이 약한 단발(10·15ms)임');
  const start = app.slice(app.indexOf('function startTouchDrag'), app.indexOf('function moveTouchDrag'));
  assert.match(start, /vibrate\(HAPTIC\.grab\)/, '드래그가 잡히는 순간에 강한 진동을 내지 않음');
  // 예전의 약한 단발 호출은 남아 있지 않다
  assert.doesNotMatch(appCode, /navigator\.vibrate\((10|12|15)\)/, '예전 약한 진동 호출이 남아 있음');
  assert.doesNotMatch(start, /navigator\.vibrate\(/, 'startTouchDrag 가 navigator.vibrate를 직접 부름(헬퍼를 써야 함)');
  // 250ms "인식 중"에도 짧은 진동이 한 번
  assert.match(app, /arm:\s*\[0,\s*25\]/);
  assert.match(app, /el\.classList\.add\('press-arming'\); vibrate\(HAPTIC\.arm\);/);
  // 놓기 성공/실패도 손으로 구분된다
  assert.match(app, /vibrate\(dropState === 'no' \? HAPTIC\.no : HAPTIC\.ok\)/);
});

test('WebView에서 vibrate가 막히는 경우 — 앱 브리지를 먼저 쓰고, 없으면 표준 API·없으면 조용히', () => {
  const helper = app.slice(app.indexOf('const HAPTIC = {'), app.indexOf('let suppressClickUntil'));
  assert.match(helper, /window\.HaemilNative \|\| window\.HaemilAndroid \|\| window\.AndroidHaemil/);
  assert.match(helper, /typeof bridge\.vibrate === 'function'/, '앱 브리지 vibrate를 찾지 않음');
  assert.match(helper, /typeof navigator\.vibrate === 'function'/, '표준 API 존재 확인이 없음');
  assert.match(helper, /catch \(_\)/g, '미지원 브라우저에서 예외를 삼켜야 함');
  assert.match(helper, /return false;/, '둘 다 없으면 false로 알려 준다');
});

// ---- 2) 후보 방 점선 -------------------------------------------------------------
test('드래그 시작 즉시 놓을 수 있는 모든 방에 점선 — 빈 방·맞바꾸기·1박 밀어내기', () => {
  assert.match(app, /function paintDropHints\(\)/, 'paintDropHints 가 없음');
  const paint = app.slice(app.indexOf('function paintDropHints()'), app.indexOf('function setDropHover'));
  assert.match(paint, /querySelectorAll\('#roomBoard \.droptarget'\)/, '판의 모든 드롭 대상(방)을 훑지 않음');
  assert.match(paint, /applyDropHints\(cell, \{ preview: true \}\)/, '불가(빨강)까지 칠하면 놓을 곳이 안 보임');
  // 터치: 잡히는 순간 / 마우스: 미배정·호실·연장 칩 dragstart 세 곳 모두
  const start = app.slice(app.indexOf('function startTouchDrag'), app.indexOf('function moveTouchDrag'));
  assert.match(start, /paintDropHints\(\)/);
  const starts = (app.match(/paintDropHints\(\);/g) || []).length;
  assert.ok(starts >= 4, `드래그 시작 경로(터치 1 + 마우스 3)에서 불리지 않음 (현재 ${starts}곳)`);
  // 드래그가 끝나면 모두 지운다(남으면 다음 드래그가 헷갈린다)
  const clear = app.slice(app.indexOf('function clearDropHighlight'), app.indexOf('function touchDropTargetAt'));
  assert.match(clear, /'drop-hover'/);
});

test('이미 배정된 카드를 끌 때 1박 밀어내기(chain)도 후보로 보인다', () => {
  const fn = app.slice(app.indexOf('function dropStateFor'), app.indexOf('function handleDropOn'));
  assert.match(fn, /return chainable\(b, roomId\) \? 'chain' : 'no';/, '배정 카드 드래그의 1박 밀어내기가 no로 막힘');
  // 놓을 때(moveBooking)와 같은 판정을 쓴다
  assert.match(app, /if \(clash && !chainable\(b, roomId\)\) return showAssignMsg/, '실행 경로가 chainable을 쓰지 않음');
});

test('후보 점선은 dashed, 손가락이 올라간 방은 더 굵고 진하게', () => {
  for (const sel of ['#roomBoard .droptarget.drop-ok', '#roomBoard .droptarget.drop-swap', '#roomBoard .droptarget.drop-chain']) {
    const r = rule(sel);
    assert.ok(r, `${sel} 규칙이 없음`);
    assert.match(r, /outline:[^;}]*dashed/, `${sel} 에 점선이 아님`);
  }
  const hover = rule('#roomBoard .droptarget.drop-hover');
  assert.match(hover, /outline-width:3\.5px/, '올라간 방이 더 굵지 않음');
  const hoverOk = rule('#roomBoard .droptarget.drop-hover.drop-ok');
  assert.match(hoverOk, /background:#FFEFC2/, '올라간 방 바탕이 진해지지 않음');
  // 빈 방의 원래 초록 점선과 헷갈리지 않게 드래그 중엔 금색 점선으로 바꾼다
  const freeOk = rule('#roomBoard .room-card.free.drop-ok');
  assert.match(freeOk, /border:2px dashed #C9A24A/, '빈 방이 초록 점선 그대로라 후보로 안 보임');
});

// ---- 3) 연장 칩 한 줄 · 칸 안 두 줄 --------------------------------------------------
test('연장 시간 칩 3개는 한 줄(3열 고정), 칸 안은 1시간 30분 / (12:30) 두 줄', () => {
  assert.match(rule('.extend-row-time'), /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  const chips = [...html.matchAll(/<button type="button" class="ext-chip" data-ext="(\d+)" draggable="true"><span class="ext-lbl">([^<]+)<\/span><small class="ext-time">(\([^<]+\))<\/small><\/button>/g)];
  assert.deepEqual(chips.map(c => c[1]), ['90', '180', '300'], '시간 칩 3개(두 줄 구조)가 아님');
  assert.deepEqual(chips.map(c => c[2]), ['1시간 30분', '3시간', '5시간']);
  assert.deepEqual(chips.map(c => c[3]), ['(12:30)', '(14:00)', '(16:00)']);
  // 아랫줄 취소 2칸 균등 배치는 그대로
  assert.match(rule('.extend-row-manage'), /repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(html, /class="ext-chip cancel" data-ext="cancel"[\s\S]{0,120}class="ext-chip vacate" data-ext="vacate"/);
  // 한 칸 안 두 줄 — 접히거나 넘치지 않게
  const chip = rule('.ext-chip');
  assert.match(chip, /flex-direction:column/);
  assert.match(chip, /white-space:nowrap/);
  assert.match(chip, /overflow:hidden/);
  assert.match(rule('.ext-lbl'), /white-space:nowrap/);
  assert.match(rule('.ext-chip small') || css, /\.ext-chip small,\.ext-chip b\{[^}]*white-space:nowrap/);
});

test('폰(WebView)이 옛 화면을 붙들지 않게 — HTML 캐시 금지 + 버전 일치', () => {
  assert.match(server, /'Cache-Control': ext === '\.html' \? 'no-store, must-revalidate' : 'no-cache'/);
  const cssV = /style\.css\?v=([0-9a-z]+)/.exec(html);
  const appV = /app\.js\?v=([0-9a-z]+)/.exec(html);
  assert.ok(cssV && appV);
  assert.equal(cssV[1], appV[1], 'style.css 와 app.js 캐시 버전이 어긋남');
  assert.notEqual(cssV[1], '20261212f', '점선·진동을 바꿨는데 캐시 버전이 그대로');
});
