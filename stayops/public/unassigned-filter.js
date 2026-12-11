// 미배정 예약의 "그 날짜에 걸리는가" 판정 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
// 예전에는 기준일(baseDate)을 12/11 → 12/12 → 12/19로 바꿔도 미배정 카드가
// 날짜와 무관하게 전부 보여서, 그날 배정할 손님과 다른 날 손님이 섞였다.
//
// 규칙
//  - 숙박: checkIn <= date < checkOut   (그 날 밤 묵는 예약)
//  - 대실: checkIn === date             (그 날 하루만)
//  - 날짜가 아예 없으면 판단할 수 없으니 항상 보여준다(숨기면 영영 놓친다).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsUnassigned = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function ymd(v) {
    const s = String(v == null ? '' : v).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  }
  // 대실인가? (normalize된 카드는 stayType, 서버 원본은 kind)
  function isDayuse(u) {
    return !!u && (u.kind === 'dayuse' || u.stayType === '대실');
  }
  function occursOn(u, date) {
    if (!u) return false;
    const d = ymd(date);
    const checkIn = ymd(u.checkIn);
    if (!checkIn) return true; // 날짜 미정 — 어느 날짜에서도 보여준다
    if (!d) return true;
    if (isDayuse(u)) return checkIn === d;
    const checkOut = ymd(u.checkOut);
    if (!checkOut || checkOut <= checkIn) return checkIn === d; // 퇴실일이 없으면 하루짜리로 본다
    return checkIn <= d && d < checkOut;
  }
  // 그 날짜에 걸리는 미배정만, 입실일 → id 순으로 (날짜 미정은 맨 뒤)
  function onDate(list, date) {
    const key = u => ymd(u.checkIn) || '9999-99-99';
    return (list || [])
      .filter(u => occursOn(u, date))
      .sort((a, b) => key(a).localeCompare(key(b))
        || String(a.id || '').localeCompare(String(b.id || '')));
  }
  // 다른 날짜에 남아 있는 미배정 건수 (헤더의 "(다른 날 N건)" 힌트용)
  function onOtherDates(list, date) {
    return (list || []).filter(u => !occursOn(u, date)).length;
  }
  return { ymd, isDayuse, occursOn, onDate, onOtherDates };
});
