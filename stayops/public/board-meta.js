// 호실 카드판·주간 달력 보조 계산 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 1) typeBadge(예약, 방): 카드에 붙일 상품 타입 배지
//    - 디럭스 예약 → '디럭스'
//    - 미니룸 예약 → '미니' (디럭스 방에 배정된 업그레이드면 mini-up으로 구분)
//    - 대실 예약   → '대실 15–20' (시간까지)
//    - 타입 미확인(예전 예약) → 배지 없음
// 2) dayCounts / countText: 주간 달력 접힌 칸에 쓸 그날 예약 건수 표기
//    - 숙박·대실이 섞이면 '숙15·대1', 숙박만이면 '15건', 대실만이면 '대2', 없으면 '-'
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsBoardMeta = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TYPE_LABEL = { DLX: '디럭스', MINI: '미니' };

  function isDayuse(b) {
    return !!b && (b.kind === 'dayuse' || b.stayType === '대실');
  }

  // 대실 시간은 {startHour, endHour} 또는 '15:00–20:00' 문자열 둘 다 받는다.
  function dayHours(booking) {
    const tr = booking && booking.timeRange;
    if (!tr) return '';
    if (typeof tr === 'string') {
      const m = tr.match(/(\d{1,2}):?\d*\s*[–~\-]\s*(\d{1,2})/);
      return m ? ' ' + Number(m[1]) + '–' + Number(m[2]) : '';
    }
    if (tr.startHour != null && tr.endHour != null) return ' ' + tr.startHour + '–' + tr.endHour;
    return '';
  }

  function typeBadge(booking, room) {
    if (!booking) return null;
    if (isDayuse(booking)) {
      const hours = dayHours(booking);
      return { kind: 'day', label: '대실' + hours, title: '대실 예약' + (hours ? ' ·' + hours + '시' : '') };
    }
    const typeId = booking.typeId || null;
    const roomType = (room && room.typeId) || null;
    if (typeId === 'DLX') return { kind: 'dlx', label: TYPE_LABEL.DLX, title: '디럭스 예약' };
    if (typeId === 'MINI') {
      if (roomType === 'DLX') {
        return { kind: 'mini-up', label: TYPE_LABEL.MINI, title: '미니룸 예약 · 디럭스 방에 업그레이드 배정' };
      }
      return { kind: 'mini', label: TYPE_LABEL.MINI, title: '미니룸 예약' };
    }
    return null;
  }

  function dayCounts(list) {
    const arr = Array.isArray(list) ? list : [];
    let stay = 0, day = 0;
    for (const b of arr) {
      if (isDayuse(b)) day += 1;
      else stay += 1;
    }
    return { stay: stay, day: day, total: arr.length };
  }

  function countText(counts) {
    const c = counts || { stay: 0, day: 0, total: 0 };
    if (!c.total) return '-';
    if (c.day > 0 && c.stay > 0) return '숙' + c.stay + '·대' + c.day;
    if (c.day > 0) return '대' + c.day;
    return c.stay + '건';
  }

  return { typeBadge: typeBadge, dayCounts: dayCounts, countText: countText, isDayuse: isDayuse, dayHours: dayHours };
});
