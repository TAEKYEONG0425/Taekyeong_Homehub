// 터치 드래그 시작 규칙 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 태경님 요청(2026-12-11): 살짝 건드리거나 화면을 스크롤할 때는 절대 드래그가
// 시작되지 않고, 1초(1000ms) 이상 꾹 눌러야 드래그가 시작된다.
//   - 누른 채 1000ms가 지나면: 짧은 진동 + 고스트 카드 생성 → 드래그 시작
//   - 그 전에 손가락이 10px 이상 움직이거나 손을 떼면: 일반 스크롤/탭으로 취소
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsTouchDnd = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const LONG_PRESS_MS = 1000; // 이만큼 눌러야 드래그 시작
  const TOUCH_SLOP_PX = 10;   // 이만큼 움직이면 길게 누르기 취소(스크롤)

  // heldMs: 누른 뒤 흐른 시간, movedPx: 손가락이 움직인 거리, released: 손을 뗐는가
  function shouldStartDrag(state) {
    const s = state || {};
    if (s.released) return false;
    const moved = Number(s.movedPx) || 0;
    if (moved >= TOUCH_SLOP_PX) return false;
    return (Number(s.heldMs) || 0) >= LONG_PRESS_MS;
  }

  // 왜 드래그를 시작하지 않았는지 (테스트·디버그용): 'released' | 'moved' | 'too-short' | 'ok'
  function holdState(state) {
    const s = state || {};
    if (s.released) return 'released';
    if ((Number(s.movedPx) || 0) >= TOUCH_SLOP_PX) return 'moved';
    if ((Number(s.heldMs) || 0) < LONG_PRESS_MS) return 'too-short';
    return 'ok';
  }

  return { LONG_PRESS_MS, TOUCH_SLOP_PX, shouldStartDrag, holdState };
});
