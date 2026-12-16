// 대실 줄 방 — 호실 카드를 누르고 있을 때(롱프레스) 뜨는 메뉴와, 그 방에 보여 줄 표시 규칙.
// 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 태경님 지시(2026-12-16):
//  · 빈 방을 톡 누르면 팝업 — ① 미배정 예약을 이 방에 배정 ② 이 방을 '대실 줄 방'으로 선정(지정돼 있으면 해제)
//  · 이미 손님이 있는 방은 1초 이상 꾹 누르면 팝업 — '대실 줄 방' 선정/해제
//    (짧은 탭은 예약 수정·상세 등 기존 동작 그대로 — 1초를 채워야 팝업이 뜬다)
//  · 터치·마우스 모두 지원. 브라우저 기본 컨텍스트 메뉴·글자 선택은 막는다.
//
// 여기서는 판단만 한다 — 실제 팝업 HTML·API 호출은 app.js.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsRoomPress = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const LONG_PRESS_MS = 1000;   // 이만큼 눌러야 팝업(짧은 탭과 겹치지 않게)
  const MOVE_SLOP_PX = 10;      // 이만큼 움직이면 롱프레스 취소(스크롤·드래그)
  const LABEL = '대실 줄 방';

  // heldMs 누르고 있던 시간, movedPx 움직인 거리 → 팝업을 띄울 롱프레스인가
  function isLongPress(state) {
    const s = state || {};
    if (s.cancelled) return false;
    const moved = Number(s.movedPx) || 0;
    if (moved >= MOVE_SLOP_PX) return false;
    return (Number(s.heldMs) || 0) >= LONG_PRESS_MS;
  }

  // 그 방·그 날짜에 '대실 줄 방' 표시를 그리는가.
  //   줄 방은 영업일(오늘) 기준이다 — 다른 날짜를 보고 있으면 그리지 않는다.
  function queueOn(queueList, { roomId, date, today } = {}) {
    if (!roomId || !date || !today) return null;
    if (String(date) !== String(today)) return null;
    const list = Array.isArray(queueList) ? queueList : [];
    return list.find(e => e && e.roomId === roomId) || null;
  }

  // 팝업 메뉴 항목 — free(빈 방)면 '미배정 배정'이 먼저, 그 다음 줄 방 토글.
  //   이미 손님이 있는 방(occupied)은 줄 방 토글만 — 태경님 지시 3-1.
  function menuItems({ free = false, on = false, hasUnassigned = false } = {}) {
    const items = [];
    if (free) {
      items.push({
        id: 'assign',
        label: '미배정 예약을 이 방에 배정',
        disabled: !hasUnassigned,
        hint: hasUnassigned ? '누르면 그 손님이 이 방으로 들어갑니다.' : '이 날짜에 미배정 예약이 없습니다.',
      });
    }
    items.push({
      id: 'queue',
      label: on ? '대실 줄 방 해제' : '대실 줄 방으로 지정',
      disabled: false,
      active: !!on,
      hint: on
        ? '해제하면 오늘자 「000호 대실 줄 방」 캘린더 일정도 정리됩니다.'
        : '대실이 들어오면 이 방으로 먼저 배정됩니다.',
    });
    return items;
  }

  return { LONG_PRESS_MS, MOVE_SLOP_PX, LABEL, isLongPress, queueOn, menuItems };
});
