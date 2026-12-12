// 🖐️ 드래그 가장자리 오토스크롤 테스트 — Node 내장만 사용. Run: npm test
// 태경님 요청(2026-12-13): 호실 카드를 끌어 화면 밖 방으로 옮길 때, 손가락(마우스)이
// 화면 위/아래 끝 72px 안에 머물면 화면이 부드럽게 따라 올라/내려가야 한다.
//   - 방향: 위 가장자리 = 위로, 아래 가장자리 = 아래로, 가운데 = 그대로
//   - 속도: 가장자리에 가까울수록 빠르게(점진), 한 프레임 최대 14px
//   - 정리: 드래그 중일 때만, 끝나는 이벤트(pointerup·pointercancel·touchend·dragend)에서 즉시 멈춤
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../public/drag-edge-scroll.js');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const appCode = app.replace(/^\s*\/\/.*$/gm, ''); // 주석은 빼고 본다

const VH = 800;
const at = (y) => D.stepPx({ clientY: y, viewportHeight: VH, dragging: true });

// ---- 1) 방향 -----------------------------------------------------------------------
test('가장자리 72px 안에서만 움직인다 — 가운데는 그대로', () => {
  assert.equal(D.EDGE_PX, 72);
  assert.equal(D.MAX_STEP_PX, 14);
  // 위 가장자리 → 위로(음수)
  assert.ok(at(0) < 0, '맨 위에서는 위로 스크롤해야 함');
  assert.ok(at(10) < 0);
  assert.ok(at(71) < 0);
  assert.equal(at(72), 0, '가장자리 경계(72px)에서는 스크롤하지 않음');
  assert.equal(at(400), 0, '가운데에서는 스크롤하지 않음');
  assert.equal(at(VH - 72), 0);
  // 아래 가장자리 → 아래로(양수)
  assert.ok(at(VH - 1) > 0, '맨 아래에서는 아래로 스크롤해야 함');
  assert.ok(at(VH - 20) > 0);
  assert.ok(at(VH) > 0);
  // 방향 값 자체도 확인
  assert.equal(D.scrollIntent({ clientY: 5, viewportHeight: VH }).dir, -1);
  assert.equal(D.scrollIntent({ clientY: VH - 5, viewportHeight: VH }).dir, 1);
  assert.equal(D.scrollIntent({ clientY: VH / 2, viewportHeight: VH }).dir, 0);
});

// ---- 2) 속도 (점진 증가 · 최대 14px) -------------------------------------------------
test('가장자리에 가까울수록 빨라지고, 한 프레임 최대 14px', () => {
  // 맨 끝은 최대 속도
  assert.equal(Math.abs(at(0)), 14);
  assert.equal(Math.abs(at(VH)), 14);
  // 가장자리 안쪽(1px)도 최소 1px은 움직인다
  assert.equal(Math.abs(at(71)), 1);
  assert.equal(Math.abs(at(VH - 71)), 1);
  // 가까울수록 빠르다(단조 증가)
  const near = Math.abs(at(4));
  const far = Math.abs(at(40));
  assert.ok(near > far, `가까운 쪽(${near})이 먼 쪽(${far})보다 빨라야 함`);
  assert.ok(far > Math.abs(at(71)), '가장자리 안쪽으로 갈수록 느려져야 함');
  // 0 → 14 사이를 벗어나지 않고 정수(px)다
  for (let y = 0; y <= 72; y += 1) {
    const px = Math.abs(at(y));
    assert.ok(Number.isInteger(px), `정수 px 여야 함: ${px}`);
    assert.ok(px >= 0 && px <= 14, `범위를 벗어남: ${px}`);
  }
  for (let y = VH - 72; y <= VH; y += 1) {
    const px = Math.abs(at(y));
    assert.ok(px >= 0 && px <= 14);
  }
});

test('위·아래 가장자리가 겹칠 만큼 낮은 화면에서는 더 가까운 쪽을 따른다', () => {
  // 높이 100px, 가장자리 72px → 가운데가 없다. 위(10)는 위로, 아래(90)는 아래로.
  const short = { viewportHeight: 100, dragging: true };
  assert.equal(D.scrollIntent({ ...short, clientY: 10 }).dir, -1);
  assert.equal(D.scrollIntent({ ...short, clientY: 90 }).dir, 1);
  assert.equal(D.scrollIntent({ ...short, clientY: 50 }).dir, -1, '높이가 같으면 위쪽을 따른다');
  assert.ok(D.stepPx({ ...short, clientY: 50 }) < 0);
});

// ---- 3) 종료 정리 -------------------------------------------------------------------
test('드래그 중이 아니면 절대 스크롤하지 않는다', () => {
  assert.equal(D.stepPx({ clientY: 0, viewportHeight: VH, dragging: false }), 0);
  assert.equal(D.stepPx({ clientY: VH, viewportHeight: VH, dragging: false }), 0);
  assert.equal(D.shouldAutoScroll({ clientY: 0, viewportHeight: VH }), true);
  assert.equal(D.shouldAutoScroll({ clientY: 400, viewportHeight: VH }), false);
  assert.equal(D.shouldAutoScroll({ clientY: 0, viewportHeight: VH, dragging: false }), false);
});

test('드래그가 끝나는 이벤트는 모두 정리 대상 — 이동 이벤트는 아니다', () => {
  ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'mouseup', 'dragend', 'drop', 'blur']
    .forEach((ev) => assert.equal(D.isStopEvent(ev), true, `${ev} 에서 멈춰야 함`));
  ['pointermove', 'touchmove', 'dragover', 'dragstart', 'click', '']
    .forEach((ev) => assert.equal(D.isStopEvent(ev), false, `${ev} 는 정지 이벤트가 아님`));
  assert.deepEqual(D.STOP_EVENTS.slice(0, 4), ['pointerup', 'pointercancel', 'touchend', 'touchcancel']);
});

test('뷰포트 높이는 실제 보이는 높이(visualViewport)를 먼저 쓴다', () => {
  assert.equal(D.viewportHeight({ innerHeight: 800, visualViewport: { height: 612 } }), 612);
  assert.equal(D.viewportHeight({ innerHeight: 800 }), 800);
  assert.equal(D.viewportHeight({}), 0);
  assert.equal(D.stepPx({ clientY: 999, viewportHeight: 612 }), D.stepPx({ clientY: 999, viewportHeight: 612 }));
});

// ---- 4) 화면 배선 (app.js · index.html) --------------------------------------------
test('터치 드래그 경로 — 시작에 추적 시작, 이동마다 위치 갱신, 끝나면 정지', () => {
  const start = app.slice(app.indexOf('function startTouchDrag'), app.indexOf('function moveTouchDrag'));
  assert.match(start, /beginEdgeScrollTracking\(x, y\)/, '드래그 시작에 가장자리 판정을 시작하지 않음');
  const move = app.slice(app.indexOf('function moveTouchDrag'), app.indexOf('function endTouchDrag'));
  assert.match(move, /updateEdgeScrollPointer\(x, y\)/, '터치 이동마다 포인터 위치를 갱신하지 않음');
  const end = app.slice(app.indexOf('function endTouchDrag'), app.indexOf('function cancelTouchDrag'));
  assert.match(end, /stopEdgeScroll\(\)/, '손을 뗐을 때(touchend) 루프를 끄지 않음');
  const cancel = app.slice(app.indexOf('function cancelTouchDrag'), app.indexOf('// ---- 반투명'));
  assert.match(cancel, /stopEdgeScroll\(\)/, '취소(pointercancel)일 때 루프를 끄지 않음');
  // 반투명·하이라이트를 되돌리는 공통 정리에서도 반드시 멈춘다(모든 종료 경로)
  const reset = app.slice(app.indexOf('function resetDragArtifacts'), app.indexOf('function draggableCardFrom'));
  assert.match(reset, /stopEdgeScroll\(\)/);
});

test('마우스(HTML5) 드래그 경로 — dragstart·dragover(캡처)로 추적, dragend·drop에서 정지', () => {
  const init = app.slice(app.indexOf('function initTouchDnD'), app.length);
  assert.match(init, /addEventListener\('dragstart',\s*\(e\) => beginEdgeScrollTracking\(e\.clientX, e\.clientY\), true\)/);
  assert.match(init, /addEventListener\('dragover',\s*\(e\) => updateEdgeScrollPointer\(e\.clientX, e\.clientY\), true\)/);
  // 끝나는 이벤트에서 루프를 바로 정리한다(요구: pointerup·pointercancel·touchend·dragend)
  assert.match(init, /\['pointerup', 'touchend', 'touchcancel', 'mouseup'\]\.forEach\(ev => \{\s*document\.addEventListener\(ev, stopEdgeScroll, true\);/);
  assert.match(init, /addEventListener\('pointercancel', \(e\) => \{\s*if \(e && e\.pointerType === 'mouse'\) return;\s*stopEdgeScroll\(\);/);
  // 카드 ondragover 가 stopPropagation 을 해도 잡히도록 캡처(true)여야 한다
  assert.match(init, /addEventListener\('dragend', \(\) => \{ releaseTouchHold\(\); resetDragArtifacts\(\); endDragSession\(\); \}\)/);
  const ses = app.slice(app.indexOf('function endDragSession'), app.indexOf('// 호실 카드를 끌고 있는 동안'));
  assert.match(ses, /stopEdgeScroll\(\)/, '마우스 드래그가 끝났는데 루프를 끄지 않음');
});

test('오토스크롤은 rAF + window.scrollBy 로 움직이고, 스크롤 뒤 드롭 대상도 다시 맞춘다', () => {
  assert.match(appCode, /requestAnimationFrame\(edgeScrollLoop\)/);
  assert.match(appCode, /cancelAnimationFrame\(edgeScroll\.raf\)/, '끝났을 때 예약된 프레임을 취소하지 않음');
  assert.match(appCode, /window\.scrollBy\(0, px\)/);
  assert.match(appCode, /refreshDragTargetAfterScroll\(\)/, '스크롤 뒤 드롭 하이라이트를 갱신하지 않음');
  const refresh = app.slice(app.indexOf('function refreshDragTargetAfterScroll'), app.indexOf('function edgeScrollLoop'));
  assert.match(refresh, /touchDropTargetAt\(x, y\)/, 'elementFromPoint 판정을 쓰지 않음');
  assert.match(refresh, /setDropHover\(cell\)/);
  // 가장자리에서 벗어나면 루프를 멈춘다(다음 이동에 다시 시작)
  const loop = app.slice(app.indexOf('function edgeScrollLoop'), app.indexOf('function beginEdgeScrollTracking'));
  assert.match(loop, /if \(!px\) \{ edgeScroll\.hover = null; return; \}/);
});

test('index.html — drag-edge-scroll.js 를 app.js 보다 먼저 싣고, 캐시 버스트를 올렸다', () => {
  const mod = /<script src="drag-edge-scroll\.js\?v=(\d{8}[a-z]?)"><\/script>/.exec(html);
  const main = /<script src="app\.js\?v=(\d{8}[a-z]?)"><\/script>/.exec(html);
  assert.ok(mod, 'index.html 에 drag-edge-scroll.js 가 없음');
  assert.ok(main, 'index.html 에 app.js 가 없음');
  assert.ok(html.indexOf('drag-edge-scroll.js') < html.indexOf('app.js'), '모듈이 app.js 보다 먼저 와야 함');
  assert.equal(mod[1], main[1], '모듈과 app.js 캐시 버스트가 다름');
  assert.ok(mod[1] > '20261213b', '캐시 버스트가 갱신되지 않음(기존 20261213b)');
});
