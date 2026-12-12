// 드래그 중 가장자리 오토스크롤 규칙 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 태경님 요청(2026-12-13): 폴드7 접은 화면·큰글씨 모드에서 아래쪽 **미배정 예약** 카드를
//   위쪽 호실(501호 등)로 끌어다 놓으려는데, 화면 밖 호실이 보이지 않아 놓을 수 없었다.
//   → 카드를 끌고 있는 동안 손가락(포인터)이 화면 위/아래 가장자리(72px)에 머물면
//     화면이 그 방향으로 부드럽게 스스로 흐르게 한다.
//
// 규칙
//  - 가장자리 안쪽 거리(depth)가 클수록 빠르다(가장자리에서 가장 빠름) — 손을 조금만
//    가장자리로 밀면 천천히, 끝까지 밀면 빠르게. 프레임당 2~18px.
//  - 화면이 아주 작으면(접은 폴드7 등) 위·아래 가장자리 영역이 겹치지 않게 화면 높이의
//    1/3까지만 쓴다.
//  - 스크롤 끝(맨 위·맨 아래)에서는 더 밀어도 멈춘다(튕김·발열 방지).
//  - 포인터가 가장자리를 벗어나는 순간 멈춘다(update(null) / stop()).
//
// 이 파일은 DOM 을 모른다 — 스크롤을 실제로 옮기는 일은 부르는 쪽(app.js)이 넘긴
// scroll 함수가 한다. 그래서 같은 규칙을 단위 테스트로 확인할 수 있다.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsAutoScroll = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const EDGE_PX = 72;    // 위/아래 가장자리 영역(px)
  const MIN_SPEED = 2;   // 가장자리 경계에서의 프레임당 이동(px)
  const MAX_SPEED = 18;  // 가장자리 끝(포인터가 화면 밖으로 밀린 상태)에서의 이동

  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

  // 가장자리 안쪽 거리(depth)에 따른 프레임당 이동 픽셀 — 가까울수록 빠르다(제곱 곡선).
  function speedFor(depth, edgePx) {
    const edge = Number(edgePx) > 0 ? Number(edgePx) : EDGE_PX;
    const d = clamp(Number(depth) || 0, 0, edge);
    if (d <= 0) return 0;
    const t = d / edge;            // 0(경계) → 1(가장자리)
    const eased = t * t;
    return Math.round((MIN_SPEED + (MAX_SPEED - MIN_SPEED) * eased) * 10) / 10;
  }

  // 포인터 Y 가 위/아래 가장자리 안이면 { dir:-1|1, depth, speed }, 아니면 null.
  // rect: { top, height } — window 는 { top:0, height: innerHeight },
  //       안쪽 스크롤 상자는 getBoundingClientRect() 값.
  function edgeIntent(y, rect = {}) {
    const top = Number(rect.top) || 0;
    const height = Number(rect.height) || 0;
    if (!(height > 0)) return null;
    const yy = Number(y);
    if (!Number.isFinite(yy)) return null;
    const edge = Number(rect.edge) > 0 ? Number(rect.edge) : EDGE_PX;
    // 작은 화면에서 위·아래 영역이 겹치지 않게 — 화면 높이의 1/3 을 넘지 않는다.
    const zone = Math.min(edge, height / 3);
    const topLine = top + zone;
    const bottomLine = top + height - zone;
    if (yy < topLine) {
      const depth = topLine - yy;
      return { dir: -1, depth, speed: speedFor(depth, zone) };
    }
    if (yy > bottomLine) {
      const depth = yy - bottomLine;
      return { dir: 1, depth, speed: speedFor(depth, zone) };
    }
    return null;
  }

  // 다음 스크롤 위치 — 한계에서 멈춘다. moved 가 0 이면 '더 못 움직임'.
  function nextScrollTop(scroller = {}, dir, speed) {
    const scrollTop = Number(scroller.scrollTop) || 0;
    const scrollHeight = Number(scroller.scrollHeight) || 0;
    const clientHeight = Number(scroller.clientHeight) || 0;
    const max = Math.max(0, scrollHeight - clientHeight);
    const cur = clamp(scrollTop, 0, max);
    const step = (Number(dir) || 0) * (Number(speed) || 0);
    const next = clamp(cur + step, 0, max);
    return { top: next, moved: next - cur, atEnd: next === cur && step !== 0 };
  }

  // 프레임 루프(getIntent 자체는 부르는 쪽이 넘긴 스크롤 함수가 한다).
  //  scroll(dir, speed) → 실제로 움직였으면 true, 끝에 닿아 못 움직였으면 false
  //  schedule(fn)/cancel(id) → requestAnimationFrame / cancelAnimationFrame
  function createController({ scroll, schedule, cancel, onFrame } = {}) {
    const raf = typeof schedule === 'function' ? schedule : (fn) => setTimeout(fn, 16);
    const unraf = typeof cancel === 'function' ? cancel : (id) => clearTimeout(id);
    let intent = null;
    let timer = 0;
    let running = false;

    function tick() {
      timer = 0;
      if (!intent) { running = false; return; }
      const moved = typeof scroll === 'function' ? scroll(intent.dir, intent.speed) : false;
      if (moved === false) { running = false; intent = null; return; } // 끝에 닿음
      if (typeof onFrame === 'function') onFrame(intent);
      timer = raf(tick);
    }

    function update(next) {
      const want = next && Number(next.speed) > 0 ? next : null;
      intent = want;
      if (!want) { stop(); return false; }
      if (!running) { running = true; timer = raf(tick); }
      return true;
    }

    function stop() {
      intent = null;
      running = false;
      if (timer) { unraf(timer); timer = 0; }
    }

    return {
      update,
      stop,
      get active() { return running; },
      get intent() { return intent; },
    };
  }

  return { EDGE_PX, MIN_SPEED, MAX_SPEED, speedFor, edgeIntent, nextScrollTop, createController };
});
