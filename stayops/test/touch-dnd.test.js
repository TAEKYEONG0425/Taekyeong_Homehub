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
  // 9px는 아직 스크롤로 보지 않는다 (250ms가 지났으면 강조만)
  assert.equal(D.holdState({ heldMs: 200, movedPx: 9 }), 'too-short');
  assert.equal(D.holdState({ heldMs: 400, movedPx: 9 }), 'arming');
});

test('holdState: 충분히 눌렀으면 ok', () => {
  assert.equal(D.holdState({ heldMs: 1000, movedPx: 0 }), 'ok');
});

test('250ms부터 "인식 중" 강조(arming), 아직 드래그는 아님', () => {
  assert.equal(D.ARMING_MS, 250);
  assert.equal(D.holdState({ heldMs: 200, movedPx: 0 }), 'too-short');
  assert.equal(D.holdState({ heldMs: 250, movedPx: 0 }), 'arming');
  assert.equal(D.holdState({ heldMs: 700, movedPx: 0 }), 'arming');
  // 강조만 켜고 드래그는 1초 전까지 시작하지 않는다
  assert.equal(D.shouldStartDrag({ heldMs: 700, movedPx: 0 }), false);
  assert.equal(D.shouldArm({ heldMs: 700, movedPx: 0 }), true);
});

test('10px 이상 움직였거나 손을 뗐으면 강조도 하지 않는다', () => {
  assert.equal(D.shouldArm({ heldMs: 300, movedPx: 12 }), false);
  assert.equal(D.shouldArm({ heldMs: 300, movedPx: 0, released: true }), false);
  assert.equal(D.shouldArm({ heldMs: 150, movedPx: 0 }), false);
});

// 태경님 보고(2026-12-11): "1초 안에 누르다가 반투명 된 애들은 왜 원래대로 안 올라와?"
// 안드로이드 크롬이 1초 전에 네이티브 dragstart를 쏘면서 .dragging(반투명)을 붙이고,
// 손을 떼도 dragend가 오지 않아 반투명이 남는다. 터치 중에는 네이티브 드래그를 아예 썼으면 안 된다.
test('터치·펜은 네이티브 HTML5 드래그를 쓰지 않는다(마우스만 쓴다)', () => {
  assert.equal(D.isTouchLike('touch'), true);
  assert.equal(D.isTouchLike('pen'), true);
  assert.equal(D.isTouchLike('mouse'), false);
  assert.equal(D.isTouchLike(''), false);
  // 손가락이 카드에 닿아 있는 동안
  assert.equal(D.shouldUseNativeDrag({ touchActive: true, pointerType: 'mouse' }), false);
  assert.equal(D.shouldUseNativeDrag({ touchActive: true }), false);
  // 터치로 발생한 dragstart (크롬 sourceCapabilities.firesTouchEvents)
  assert.equal(D.shouldUseNativeDrag({ firesTouchEvents: true }), false);
  assert.equal(D.shouldUseNativeDrag({ pointerType: 'touch' }), false);
  assert.equal(D.shouldUseNativeDrag({ pointerType: 'pen' }), false);
  // 순수 마우스만 허용
  assert.equal(D.shouldUseNativeDrag({ pointerType: 'mouse' }), true);
  assert.equal(D.shouldUseNativeDrag({}), true);
});
