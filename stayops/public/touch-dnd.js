// 터치 드래그 시작 규칙 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 태경님 요청(2026-12-11): 살짝 건드리거나 화면을 스크롤할 때는 절대 드래그가
// 시작되지 않고, 1초(1000ms) 이상 꾹 눌러야 드래그가 시작된다.
//   - 250ms부터: 카드 테두리가 살짝 강조되어 "인식 중"임을 알린다(ARMING_MS)
//   - 누른 채 1000ms가 지나면: 짧은 진동 + 고스트 카드 생성 → 드래그 시작
//   - 그 전에 손가락이 10px 이상 움직이거나 손을 떼면: 일반 스크롤/탭으로 취소
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsTouchDnd = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const LONG_PRESS_MS = 1000; // 이만큼 눌러야 드래그 시작
  const TOUCH_SLOP_PX = 10;   // 이만큼 움직이면 길게 누르기 취소(스크롤)
  const ARMING_MS = 250;      // 이만큼 누르면 "인식 중" 강조를 켠다

  // heldMs: 누른 뒤 흐른 시간, movedPx: 손가락이 움직인 거리, released: 손을 뗐는가
  function shouldStartDrag(state) {
    const s = state || {};
    if (s.released) return false;
    const moved = Number(s.movedPx) || 0;
    if (moved >= TOUCH_SLOP_PX) return false;
    return (Number(s.heldMs) || 0) >= LONG_PRESS_MS;
  }

  // 왜 드래그를 시작하지 않았는지 (테스트·디버그용):
  // 'released' | 'moved' | 'too-short' | 'arming'(250ms~1초, 강조만) | 'ok'(1초 이상 → 드래그)
  function holdState(state) {
    const s = state || {};
    if (s.released) return 'released';
    if ((Number(s.movedPx) || 0) >= TOUCH_SLOP_PX) return 'moved';
    const held = Number(s.heldMs) || 0;
    if (held < ARMING_MS) return 'too-short';
    if (held < LONG_PRESS_MS) return 'arming';
    return 'ok';
  }

  // 250ms 강조를 켜도 되는 상태인가 (손을 떼지 않았고 10px 안 움직임)
  function shouldArm(state) {
    const s = holdState(state);
    return s === 'arming' || s === 'ok';
  }

  // 터치·펜은 전부 이 파일(touch-dnd.js)이 전담한다.
  function isTouchLike(pointerType) {
    return pointerType === 'touch' || pointerType === 'pen';
  }

  // 브라우저 기본 HTML5 드래그(dragstart/dragend)를 써도 되는가.
  //
  // 태경님 보고(2026-12-11): "1초 안에 누르다가 반투명 된 애들은 왜 원래대로 안 올라와?"
  // 안드로이드 크롬/WebView는 draggable="true" 카드를 400~500ms만 눌러도 우리 1초
  // 규칙보다 먼저 네이티브 dragstart를 쏘고(.dragging → 반투명), 손을 떼도 dragend가
  // 오지 않아 반투명이 그대로 굳었다. 그래서 터치로 만지는 동안에는 네이티브 드래그를
  // 아예 쓰지 않는다(터치 = touch-dnd.js 전담, 마우스만 HTML5 DnD).
  function shouldUseNativeDrag(state) {
    const s = state || {};
    if (s.touchActive) return false;          // 지금 손가락이 카드에 닿아 있다
    if (isTouchLike(s.pointerType)) return false;
    if (s.firesTouchEvents) return false;      // 터치로 시작된 dragstart(크롬 sourceCapabilities)
    return true;
  }

  return {
    LONG_PRESS_MS, TOUCH_SLOP_PX, ARMING_MS,
    shouldStartDrag, holdState, shouldArm,
    isTouchLike, shouldUseNativeDrag,
  };
});
