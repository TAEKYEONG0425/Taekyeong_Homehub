// 미배정 예약 → 객실 배정 후보 계산 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 태경님 요청(2026-12-13, 금콩 측 전달):
//   "'오늘 일정'에 미배정 예약이 있으면, 그 카드를 누르면 바로 빈 방을 골라
//    배정할 수 있게 해 줘. 그 날 비어 있는 방을 먼저 보여 주고."
//
// 카드 하나(미배정 예약)에 대해 호실 16칸을 이렇게 나누고, 화면은 이 순서 그대로 그린다.
//   free  — 그 예약 기간(대실은 그 날)이 통째로 비어 있는 방  → 그냥 배정
//   chain — 연박(2박 이상)인데 그 방에 1박 손님만 걸려 있음    → 서버가 1박 손님을
//           501~508 빈 방으로 옮긴 뒤 이 예약을 넣는다(planLongStayAssign)
//   busy  — 이미 손님이 있는 방                              → 겹쳐 배정(2단·3단, {stack:true})
//
// 겹침 판정은 서버 assign-room·되돌리기의 overlapsBooking()과 같은 규칙을 쓴다:
//   - 숙박 × 숙박 : checkIn < 상대 checkOut && 상대 checkIn < checkOut
//   - 대실 × 대실 : 같은 날짜
//   - 대실 × 숙박 : 대실 날짜가 숙박 기간 안에 있으면 겹침
// (서버와 화면이 다른 기준을 쓰면 '빈 방'으로 보이는 방에 배정이 거절된다.)
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsAssignOptions = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const U = (typeof module === 'object' && module.exports)
    ? require('./unassigned-filter.js')
    : (root && root.StayOpsUnassigned) || null;

  // 방 크기 순서: 미니(1) < 디럭스(2). 미니 손님은 디럭스 방에도 들어간다(사장 확정 2026-12-11).
  // 디럭스 예약을 미니 방에 넣는 것만 막는다 — 서버 stackTypeFits와 같은 규칙.
  const TYPE_RANK = { MINI: 1, DLX: 2 };

  function ymd(v) {
    const s = String(v == null ? '' : v).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  }
  function isDayuse(b) {
    if (U && U.isDayuse) return U.isDayuse(b);
    return !!b && (b.kind === 'dayuse' || b.stayType === '대실');
  }
  function typeFits(bookingTypeId, roomTypeId) {
    if (!bookingTypeId || !roomTypeId) return true;
    const b = TYPE_RANK[bookingTypeId], r = TYPE_RANK[roomTypeId];
    if (b === undefined || r === undefined) return bookingTypeId === roomTypeId;
    return r >= b;
  }
  // 그 예약이 호실을 잡고 있나 — 취소·조기 퇴실([퇴실])한 예약은 방을 비워 준다.
  function holdsRoom(b) {
    return Boolean(b && b.status === 'confirmed' && !b.checkedOut);
  }
  function nightsOf(b) {
    if (!b || isDayuse(b)) return 0;
    const a = ymd(b.checkIn), o = ymd(b.checkOut);
    if (!a || !o) return 1;
    const n = Math.round((Date.parse(o + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
    return Number.isFinite(n) && n > 0 ? n : 1;
  }
  // 두 예약이 같은 방에서 하루라도 겹치나 (서버 overlapsBooking과 같은 기준)
  function overlapsBooking(x, b) {
    if (!x || !b) return false;
    const xIn = ymd(x.checkIn), bIn = ymd(b.checkIn);
    if (!xIn || !bIn) return false;
    const xOut = ymd(x.checkOut) || xIn, bOut = ymd(b.checkOut) || bIn;
    const myDay = isDayuse(b), otherDay = isDayuse(x);
    if (myDay && otherDay) return xIn === bIn;
    if (myDay) return xIn <= bIn && bIn < xOut;
    if (otherDay) return bIn <= xIn && xIn < bOut;
    return xIn < bOut && bIn < xOut;
  }
  // 그 방에서 이 예약과 겹치는 다른 예약들 (자기 자신은 뺀다)
  function conflictsIn(roomId, booking, bookings) {
    if (!roomId || !booking || !ymd(booking.checkIn)) return [];
    return (Array.isArray(bookings) ? bookings : []).filter(x =>
      x && x.id !== booking.id && x.roomId === roomId && holdsRoom(x) && overlapsBooking(x, booking));
  }

  const GROUPS = [
    { key: 'free', label: '빈 방' },
    { key: 'chain', label: '1박 손님 이동 후 배정' },
    { key: 'busy', label: '사용 중 · 겹쳐 배정' },
  ];
  function rank(state) {
    const i = GROUPS.findIndex(g => g.key === state);
    return i < 0 ? GROUPS.length : i;
  }

  // 호실 하나의 상태만 알고 싶을 때
  function stateOf(booking, room, bookings) {
    if (!room) return 'none';
    if (!typeFits(booking && booking.typeId, room.typeId)) return 'none';
    const hits = conflictsIn(room.id, booking, bookings);
    if (!hits.length) return 'free';
    if (nightsOf(booking) >= 2 && hits.every(x => nightsOf(x) === 1)) return 'chain';
    return 'busy';
  }

  // 입력: { booking, rooms, bookings }
  //  - booking: normalizeUnassigned()를 거친 미배정 예약(typeId·checkIn·checkOut·kind)
  //  - rooms  : /api/rooms 의 rooms (id·number·typeId)
  //  - bookings: 방에 배정된 확정 예약 목록
  // 반환: { rooms:[...], groups:[{key,label,rooms}], counts:{free,chain,busy} }
  //   각 호실: { id, number, typeId, state, occupants:[{id,guestName,dayuse,nights}] }
  function roomChoices(input) {
    const o = input || {};
    const booking = o.booking || {};
    const rooms = Array.isArray(o.rooms) ? o.rooms : [];
    const bookings = Array.isArray(o.bookings) ? o.bookings : [];
    const list = [];
    for (const r of rooms) {
      if (!r || !r.id) continue;
      if (!typeFits(booking.typeId, r.typeId)) continue;
      const state = stateOf(booking, r, bookings);
      const hits = state === 'free' ? [] : conflictsIn(r.id, booking, bookings);
      list.push({
        id: r.id,
        number: String(r.number == null ? String(r.id).replace(/^R/, '') : r.number),
        typeId: r.typeId || null,
        state,
        occupants: hits.map(x => ({
          id: x.id,
          guestName: String(x.guestName || x.calendarTitle || '손님'),
          dayuse: isDayuse(x),
          nights: nightsOf(x),
          checkIn: ymd(x.checkIn),
          checkOut: ymd(x.checkOut),
        })),
      });
    }
    // 빈 방 먼저 → 1박 이동 → 사용 중, 같은 묶음 안에서는 호실 번호 순(301 → 509)
    list.sort((a, b) => rank(a.state) - rank(b.state)
      || (Number(a.number) || 0) - (Number(b.number) || 0)
      || String(a.number).localeCompare(String(b.number)));
    const groups = GROUPS
      .map(g => ({ key: g.key, label: g.label, rooms: list.filter(r => r.state === g.key) }))
      .filter(g => g.rooms.length);
    const counts = { free: 0, chain: 0, busy: 0 };
    for (const r of list) if (counts[r.state] !== undefined) counts[r.state] += 1;
    return { rooms: list, groups, counts };
  }

  // ---- 드롭다운 HTML ---------------------------------------------------------
  // 화면(app.js)과 테스트가 같은 HTML을 본다. 값은 여기서 escape한다.
  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  // 옵션 한 줄: '302호 · 디럭스 · 사용 중(황선민)' / '305호 · 디럭스 · 1박 손님 이동'
  function optionText(item, typeName) {
    if (!item) return '';
    const name = typeName ? ` · ${typeName}` : '';
    const base = `${item.number}호${name}`;
    if (item.state === 'busy') {
      const who = (item.occupants || []).map(o => o.guestName).filter(Boolean).slice(0, 2).join(', ');
      return base + (who ? ` · 사용 중(${who})` : ' · 사용 중');
    }
    if (item.state === 'chain') return base + ' · 1박 손님 이동';
    return base;
  }
  // 호실 <optgroup> 묶음 — 빈 방 → 1박 손님 이동 → 사용 중 (roomChoices 순서 그대로)
  //   opts.typeLabel: typeId → '디럭스'/'미니룸' 이름 함수(없으면 호실 번호만)
  function selectOptionsHtml(info, opts) {
    const o = opts || {};
    const labelOf = typeof o.typeLabel === 'function' ? o.typeLabel : null;
    const groups = (info && info.groups) || [];
    return groups.map(g => `<optgroup label="${esc(g.label)} · ${g.rooms.length}">${
      g.rooms.map(item => `<option value="${esc(item.id)}" data-state="${esc(item.state)}">${
        esc(optionText(item, labelOf ? labelOf(item.typeId) : ''))}</option>`).join('')
    }</optgroup>`).join('');
  }

  return {
    roomChoices,
    selectOptionsHtml,
    optionText,
    stateOf,
    conflictsIn,
    overlapsBooking,
    typeFits,
    nightsOf,
    isDayuse,
    holdsRoom,
    GROUPS,
  };
});
