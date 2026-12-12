// 드래그 중 가장자리 오토스크롤 테스트 — Node 내장만 사용.
// 태경님 요청(2026-12-13): 폴드7 접은 화면·큰글씨에서 아래 미배정 카드를 위 호실로 끌 때
// 화면 밖 호실이 안 보여 놓을 수 없었다 → 가장자리(72px)에 머물면 화면이 스스로 흐른다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../public/auto-scroll.js');

const VIEW = { top: 0, height: 800 };

test('가장자리 영역은 위/아래 72px 이고, 가운데에서는 흐르지 않는다', () => {
  assert.equal(A.EDGE_PX, 72);
  const mid = A.edgeIntent(400, VIEW);
  assert.equal(mid, null);
  // 72px 경계 바로 안쪽은 아직 아님
  assert.equal(A.edgeIntent(72, VIEW), null);
  assert.equal(A.edgeIntent(728, VIEW), null);
});

test('위쪽 가장자리 → 위로(-1), 아래쪽 가장자리 → 아래로(+1)', () => {
  const top = A.edgeIntent(60, VIEW);
  assert.equal(top.dir, -1);
  assert.ok(top.speed > 0);
  const bottom = A.edgeIntent(740, VIEW);
  assert.equal(bottom.dir, 1);
  assert.ok(bottom.speed > 0);
});

test('가장자리에 가까울수록 빠르다 (최소 2px ~ 최대 18px/프레임)', () => {
  assert.equal(A.speedFor(0, 72), 0);
  const near = A.speedFor(4, 72);
  const far = A.speedFor(72, 72);
  assert.ok(near > 0 && near < far, `${near} < ${far}`);
  assert.ok(far <= A.MAX_SPEED);
  assert.ok(A.speedFor(1, 72) >= A.MIN_SPEED);
  // 화면 밖으로 밀어도 최대 속도를 넘지 않는다
  assert.equal(A.speedFor(400, 72), A.MAX_SPEED);
});

test('접은 폴드7(673px)·큰글씨처럼 작은 화면에서는 가장자리가 화면 높이의 1/3을 넘지 않는다', () => {
  const small = { top: 0, height: 600 };
  // 72px 은 600/3=200 보다 작으므로 그대로 72
  assert.equal(A.edgeIntent(60, small).dir, -1);
  // 높이가 아주 작으면(180px) 가장자리 영역은 72 → 화면 높이의 1/3(60px)로 줄어든다
  const tiny = { top: 0, height: 180 };
  assert.equal(A.edgeIntent(90, tiny), null);    // 가운데는 그대로 멈춤
  assert.equal(A.edgeIntent(50, tiny).dir, -1);
  assert.equal(A.edgeIntent(130, tiny).dir, 1);
});

test('스크롤 위치는 문서 끝에서 멈춘다(튕김 없음)', () => {
  const doc = { scrollTop: 100, scrollHeight: 2000, clientHeight: 800 };
  assert.deepEqual(A.nextScrollTop(doc, 1, 10), { top: 110, moved: 10, atEnd: false });
  const end = A.nextScrollTop({ scrollTop: 1190, scrollHeight: 2000, clientHeight: 800 }, 1, 10);
  assert.equal(end.top, 1200);
  assert.equal(end.moved, 10);
  const stuck = A.nextScrollTop({ scrollTop: 1200, scrollHeight: 2000, clientHeight: 800 }, 1, 10);
  assert.equal(stuck.moved, 0);
  assert.equal(stuck.atEnd, true);
  const topStuck = A.nextScrollTop({ scrollTop: 0, scrollHeight: 2000, clientHeight: 800 }, -1, 10);
  assert.equal(topStuck.moved, 0);
  assert.equal(topStuck.atEnd, true);
});

// 가짜 프레임 예약 — 실제 rAF 없이 루프를 한 프레임씩 돌린다.
function fakeClock() {
  const queue = [];
  let id = 0;
  return {
    schedule(fn) { id += 1; queue.push({ id, fn }); return id; },
    cancel(h) { const i = queue.findIndex((q) => q.id === h); if (i >= 0) queue.splice(i, 1); },
    frame() { const q = queue.shift(); if (q) { q.fn(); return true; } return false; },
    get pending() { return queue.length; },
  };
}

test('가장자리에 머무는 동안 프레임마다 스크롤하고, 손을 떼면 멈춘다', () => {
  const clock = fakeClock();
  const moved = [];
  const ctrl = A.createController({
    schedule: clock.schedule,
    cancel: clock.cancel,
    scroll: (dir, speed) => { moved.push([dir, speed]); return true; },
  });
  ctrl.update(A.edgeIntent(760, VIEW)); // 아래 가장자리
  assert.equal(ctrl.active, true);
  clock.frame(); clock.frame(); clock.frame();
  assert.equal(moved.length, 3);
  assert.deepEqual(moved.map((m) => m[0]), [1, 1, 1]);
  ctrl.update(null); // 손가락이 가장자리를 벗어남
  assert.equal(ctrl.active, false);
  assert.equal(clock.pending, 0);
  assert.equal(clock.frame(), false); // 남은 프레임 없음
});

test('스크롤 끝에 닿으면 스스로 멈춘다(계속 돌지 않음)', () => {
  const clock = fakeClock();
  let calls = 0;
  const ctrl = A.createController({
    schedule: clock.schedule,
    cancel: clock.cancel,
    scroll: () => { calls += 1; return false; }, // 끝 — 더 못 움직임
  });
  ctrl.update(A.edgeIntent(760, VIEW));
  clock.frame();
  assert.equal(calls, 1);
  assert.equal(ctrl.active, false);
  assert.equal(clock.pending, 0);
});

test('드래그가 끝나면(stop) 예약된 프레임을 취소한다', () => {
  const clock = fakeClock();
  const ctrl = A.createController({ schedule: clock.schedule, cancel: clock.cancel, scroll: () => true });
  ctrl.update(A.edgeIntent(10, VIEW));
  assert.equal(clock.pending, 1);
  ctrl.stop();
  assert.equal(clock.pending, 0);
  assert.equal(ctrl.active, false);
});

test('가운데로 돌아오면 update(null)과 같게 멈춘다', () => {
  const clock = fakeClock();
  const ctrl = A.createController({ schedule: clock.schedule, cancel: clock.cancel, scroll: () => true });
  ctrl.update(A.edgeIntent(10, VIEW));
  assert.equal(ctrl.active, true);
  assert.equal(ctrl.update(A.edgeIntent(400, VIEW)), false);
  assert.equal(ctrl.active, false);
});

// ---- 화면 연결: app.js 가 실제로 이 규칙을 쓰는지 (다른 ui 테스트와 같은 방식) ----
const fs = require('node:fs');
const path = require('node:path');

test('app.js: 터치 드래그·마우스 드래그 중 가장자리에서 오토스크롤을 켜고, 끝나면 멈춘다', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.match(app, /window\.StayOpsAutoScroll/, 'auto-scroll.js 를 쓴다');
  assert.match(app, /noteDragEdge\(t\.clientX, t\.clientY\)/, 'touchmove 에서 손가락 위치로 판단');
  assert.match(app, /addEventListener\('dragover'/, '마우스(HTML5) 드래그도 같은 규칙');
  assert.match(app, /stopDragAutoScroll\(\)/, '드래그가 끝나면 멈춘다');
  // 놓은 뒤에 화면이 더 흐르지 않게 endTouchDrag/endDragSession 이 멈춘다
  const endTouch = app.slice(app.indexOf('function endTouchDrag'), app.indexOf('function cancelTouchDrag'));
  assert.match(endTouch, /stopDragAutoScroll\(\)/);
  const endSession = app.slice(app.indexOf('function endDragSession'), app.indexOf('function setUnassignTargetActive'));
  assert.match(endSession, /stopDragAutoScroll\(\)/);
});

test('index.html: auto-scroll.js 를 touch-dnd.js 뒤·app.js 앞에서 불러온다(캐시 버스트 포함)', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /touch-dnd\.js\?v=[^"]+"><\/script>\s*<script src="auto-scroll\.js\?v=[^"]+"><\/script>\s*<script src="app\.js\?v=/);
});
