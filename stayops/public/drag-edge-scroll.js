// 드래그 중 가장자리 오토스크롤 규칙 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 태경님 요청(2026-12-13): 호실 카드를 끌어서 화면 밖으로 옮기려는데, 손가락(마우스)이
// 화면 위/아래 끝에 닿으면 화면이 따라 내려(올라)가지 않아 다른 방에 놓을 수 없었다.
//   - 포인터가 위/아래 가장자리 72px 안에 들어오면 requestAnimationFrame 루프로 부드럽게 스크롤
//   - 가장자리에 가까울수록 빠르게, 한 프레임 최대 14px
//   - 드래그 중일 때만 — 드래그가 끝나면(pointerup·pointercancel·touchend·dragend) 즉시 멈춘다
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsDragEdgeScroll = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const EDGE_PX = 72;       // 위/아래 가장자리로 보는 폭
  const MAX_STEP_PX = 14;   // 한 프레임에 움직이는 최대 거리
  const MIN_STEP_PX = 1;    // 가장자리 안이면 최소 1px은 움직인다

  // 화면(뷰포트) 높이 — 모바일 브라우저 주소창이 접히면 visualViewport가 실제 보이는 높이
  function viewportHeight(win) {
    const w = win || {};
    const vv = w.visualViewport;
    if (vv && Number(vv.height) > 0) return Number(vv.height);
    const h = Number(w.innerHeight);
    return h > 0 ? h : 0;
  }

  // 포인터가 가장자리에 있으면 { dir: -1(위) | 1(아래) | 0, strength: 0~1 }
  //   strength = 가장자리 안쪽으로 들어온 비율 (경계 0 → 끝 1)
  function scrollIntent(state) {
    const s = state || {};
    const edge = Number(s.edgePx) > 0 ? Number(s.edgePx) : EDGE_PX;
    const h = Number(s.viewportHeight) || 0;
    const y = Number(s.clientY);
    if (h <= 0 || !Number.isFinite(y)) return { dir: 0, strength: 0 };
    const fromTop = y;            // 위 가장자리에서 떨어진 거리
    const fromBottom = h - y;     // 아래 가장자리에서 떨어진 거리
    const topStrength = fromTop < edge ? clamp01((edge - Math.max(0, fromTop)) / edge) : 0;
    const bottomStrength = fromBottom < edge ? clamp01((edge - Math.max(0, fromBottom)) / edge) : 0;
    // 아주 낮은 화면에서 두 가장자리가 겹치면 더 가까운 쪽을 따른다(같으면 위)
    if (topStrength > 0 && topStrength >= bottomStrength) return { dir: -1, strength: topStrength };
    if (bottomStrength > 0) return { dir: 1, strength: bottomStrength };
    return { dir: 0, strength: 0 };
  }

  // 이번 프레임에 scrollBy 로 넘길 px (부호 포함 정수). 0이면 스크롤하지 않는다.
  function stepPx(state) {
    const s = state || {};
    if (s.dragging === false) return 0; // 드래그 중이 아니면 절대 움직이지 않는다
    const max = Number(s.maxStepPx) > 0 ? Number(s.maxStepPx) : MAX_STEP_PX;
    const it = scrollIntent(s);
    if (!it.dir || it.strength <= 0) return 0;
    const px = Math.min(max, Math.max(MIN_STEP_PX, Math.ceil(it.strength * max)));
    return it.dir * px;
  }

  function shouldAutoScroll(state) {
    return stepPx(state) !== 0;
  }

  // 드래그가 끝나는 모든 경로 — 이 이벤트가 오면 rAF 루프를 바로 정리한다.
  const STOP_EVENTS = ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'mouseup', 'dragend', 'drop', 'blur'];

  function isStopEvent(name) {
    return STOP_EVENTS.indexOf(String(name || '')) !== -1;
  }

  function clamp01(n) {
    if (!Number.isFinite(n)) return 0;
    if (n < 0) return 0;
    if (n > 1) return 1;
    return n;
  }

  return {
    EDGE_PX, MAX_STEP_PX, MIN_STEP_PX, STOP_EVENTS,
    viewportHeight, scrollIntent, stepPx, shouldAutoScroll, isStopEvent,
  };
});
