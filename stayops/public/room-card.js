// 호실 카드 계산 — 위·아래 2단 구성과 '방 이동' 충돌 판정. 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 태경님 요청(2026-12-12):
//   "한 방에 대실이랑 숙박이 같이 있으면 호실 카드 안을 위·아래 2단으로 보여 줘.
//    위에는 대실(또는 연장), 아래에는 숙박 손님. 대실+숙박은 시간이 겹쳐도 '방 이동'
//    경고를 띄우지 마 — 진짜 숙박+숙박이 겹칠 때만 경고야."
//   정정(같은 날, 금콩 경유): "대실 종료 시각이 지나도 윗단에 그대로 유지해.
//    캘린더에서 실제로 취소·삭제돼 일정이 사라졌을 때만 1단으로 돌아가."
//
// 카드 한 장 = 한 호실. 그 날짜에 걸리는 예약(hits)을 받아 이렇게 나눈다.
//   - 아랫단(main): 본 숙박 손님. 숙박이 없으면(대실만 있는 방) 대실 예약이 주인공.
//   - 윗단(top[]): '대실 15-20 홍길동' 줄들과 '연장 1시간 30분 (12:30) · 결제필요' 줄.
//     대실은 끝난 시각이 지나도 지우지 않는다 — 예약이 취소·삭제되어 hits에서 빠질 때만 사라진다.
//   - move: 숙박끼리만 충돌로 센다. 대실이 몇 건이든 섞여 있어도 방 이동 경고는 없다.
//
// 계산만 하고 HTML은 화면(app.js)이 만든다(escape는 화면에서).
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsRoomCard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const B = (typeof module === 'object' && module.exports)
    ? require('./board-meta.js')
    : (root && root.StayOpsBoardMeta) || null;

  function ymd(v) {
    const s = String(v == null ? '' : v).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  }
  function isDayuse(b) {
    if (B && B.isDayuse) return B.isDayuse(b);
    return !!b && (b.kind === 'dayuse' || b.stayType === '대실');
  }
  // 카드에 그대로 쓰는 이름 — 영문 예약자면 괄호 한글을 붙인다(board-meta).
  function displayName(b, formatName) {
    const raw = String((b && (b.guestName || b.calendarTitle)) || '').trim();
    if (!raw) return '';
    return typeof formatName === 'function' ? formatName(raw) : raw;
  }

  // 숙박 두 건이 같은 호실에서 날짜로 실제 겹치나 (대실은 세지 않는다)
  function staysOverlap(a, b) {
    if (!a || !b || a === b) return false;
    if (isDayuse(a) || isDayuse(b)) return false;
    if (!a.roomId || a.roomId !== b.roomId) return false;
    const aIn = ymd(a.checkIn), aOut = ymd(a.checkOut), bIn = ymd(b.checkIn), bOut = ymd(b.checkOut);
    if (!aIn || !aOut || !bIn || !bOut) return false;
    return aIn < bOut && bIn < aOut;
  }
  // 이 방·이 목록에 '방 이동' 경고가 필요한가 — 숙박+숙박 겹침만 true
  function moveConflict(hits) {
    const list = (Array.isArray(hits) ? hits : []).filter(b => b && b.status !== 'cancelled');
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (staysOverlap(list[i], list[j])) return true;
      }
    }
    return false;
  }

  // 대실 줄: '대실 15-20 홍길동'
  function dayuseLine(b, formatName) {
    const time = (B && B.dayHoursText) ? B.dayHoursText(b) : '';
    const guest = displayName(b, formatName);
    return ['대실', time, guest].filter(Boolean).join(' ');
  }

  // 카드 한 장 계산
  //   input: { room, hits: [booking...], formatName: (name)=>string }
  function buildCard(input) {
    const o = input || {};
    // 취소된 예약은 카드에 올리지 않는다 — 캘린더에서 취소·삭제돼 사라진 일정만큼 카드가 줄어든다.
    const hits = (Array.isArray(o.hits) ? o.hits : []).filter(b => b && b.status !== 'cancelled');
    const stays = hits.filter(b => !isDayuse(b));
    const days = hits.filter(isDayuse);
    // 아랫단: 숙박이 있으면 숙박. 숙박 없이 대실만 있으면 대실이 카드의 주인공.
    const main = stays[0] || days[0] || null;
    const mainIsDayuse = isDayuse(main);

    // 대실 줄 — 시간이 지나도 유지한다(취소·삭제로 hits에서 빠질 때만 사라짐)
    const dayLines = days.map(d => ({ kind: 'dayuse', id: d.id, text: dayuseLine(d, o.formatName), booking: d }));
    // 연장 줄 — 숙박 손님의 연장. 역시 시간이 지나도 유지한다.
    const ext = (!mainIsDayuse && main && main.extension && main.extension.minutes) ? main.extension : null;
    let extLine = null;
    if (ext && B && B.extensionText) {
      const extText = B.extensionText(ext);
      if (extText) extLine = { kind: 'extension', id: (main && main.id) || '', text: extText, paid: ext.payment === 'paid', booking: main };
    }

    const top = [];
    if (stays.length) {
      // 숙박이 있으면: 윗단 = 대실(들) + 연장, 아랫단 = 숙박 손님
      top.push(...dayLines);
      if (extLine) top.push(extLine);
    } else if (dayLines.length > 1) {
      // 숙박 없이 대실만 여러 건이면 윗단에 전부 늘어놓는다
      top.push(...dayLines);
    }
    // 아랫단을 그리는가 — 숙박이 있거나, 한 줄짜리 카드(대실 하나)일 때
    const showMain = stays.length > 0 || top.length === 0;
    const twoTier = top.length > 0;

    // 개별 칸(태경님 2026-12-12): 위·아래를 한 카드에 우겨넣지 않고, 예약 한 건이
    // 카드 한 장이 된다 — 대실 칸은 대실만, 숙박 칸은 숙박만 끌어서 옮길 수 있다.
    // 연장은 숙박에만 걸리므로 숙박 칸에 붙여 둔다(연장 바는 숙박 칸을 따라간다).
    const cells = [];
    for (const d of days) {
      cells.push({ kind: 'dayuse', bookingId: d.id, booking: d, isDayuse: true, extension: null, extText: '' });
    }
    for (const s of stays) {
      const e = (s.extension && s.extension.minutes) ? s.extension : null;
      cells.push({
        kind: 'stay',
        bookingId: s.id,
        booking: s,
        isDayuse: false,
        extension: e,
        extText: (e && B && B.extensionText) ? B.extensionText(e) : '',
      });
    }

    return {
      occupied: hits.length > 0,
      main,
      mainIsDayuse,
      showMain,
      stays,
      dayuse: days,
      top,
      twoTier,
      cells,
      cellCount: cells.length,
      move: moveConflict(hits),
    };
  }

  return {
    buildCard,
    moveConflict,
    staysOverlap,
    dayuseLine,
    isDayuse,
  };
});
