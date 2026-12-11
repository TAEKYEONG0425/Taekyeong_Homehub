// 터치 드래그 시작 규칙 테스트 — Node 내장만 사용. Run: npm test
// 태경님 요청(2026-12-11): 드래그는 1초(1000ms) 이상 꾹 눌러야 시작되고,
// 그 전에 움직이거나(10px 이상) 손을 떼면 일반 스크롤/탭이어야 한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../public/touch-dnd.js');

test('드래그 시작은 1000ms 이상 눌렀을 때만', () => {
  assert.equal(D.LONG_PRESS_MS, 1000);
  assert.equal(D.shouldStartDrag({ heldMs: 0, movedPx: 0 }), false);
  assert.equal(D.shouldStartDrag({ heldMs: 300, movedPx: 0 }), false);
  assert.equal(D.shouldStartDrag({ heldMs: 999, movedPx: 0 }), false);
  assert.equal(D.shouldStartDrag({ heldMs: 1000, movedPx: 0 }), true);
  assert.equal(D.shouldStartDrag({ heldMs: 1600, movedPx: 2 }), true);
});

test('1초 전에 손을 떼면 탭/스크롤 (드래그 아님)', () => {
  assert.equal(D.shouldStartDrag({ heldMs: 1200, movedPx: 0, released: true }), false);
  assert.equal(D.holdState({ heldMs: 1200, movedPx: 0, released: true }), 'released');
});

test('10px 이상 움직이면 길게 누르기 취소 → 페이지 스크롤', () => {
  assert.equal(D.TOUCH_SLOP_PX, 10);
  assert.equal(D.shouldStartDrag({ heldMs: 400, movedPx: 10 }), false);
  assert.equal(D.shouldStartDrag({ heldMs: 1500, movedPx: 24 }), false);
  assert.equal(D.holdState({ heldMs: 400, movedPx: 12 }), 'moved');
  // 9px는 아직 스크롤로 보지 않는다
  assert.equal(D.holdState({ heldMs: 400, movedPx: 9 }), 'too-short');
});

test('holdState: 충분히 눌렀으면 ok', () => {
  assert.equal(D.holdState({ heldMs: 1000, movedPx: 0 }), 'ok');
});
