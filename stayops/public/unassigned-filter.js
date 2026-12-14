// 미배정 예약의 "그 날짜에 걸리는가" 판정 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
// 예전에는 기준일(baseDate)을 12/11 → 12/12 → 12/19로 바꿔도 미배정 카드가
// 날짜와 무관하게 전부 보여서, 그날 배정할 손님과 다른 날 손님이 섞였다.
//
// 규칙
//  - 숙박: checkIn <= date < checkOut   (그 날 밤 묵는 예약)
//  - 대실: checkIn === date             (그 날 하루만)
//  - 날짜가 아예 없으면 판단할 수 없으니 항상 보여준다(숨기면 영영 놓친다).
//
// 과거 건은 세지 않는다 (태경님 2026-12-15)
//  "10/26 김하슬린, 11/02 이성우처럼 이미 지난 미배정이 계속 3건으로 뜬다"
//  → 영업일(today) 기준으로 이미 끝난 미배정은 건수·팝업·달력 표시 어디에도 안 나온다.
//  - 숙박: checkOut > today  (오늘 밤 묵는 연박은 남고, 오늘 퇴실·지난 숙박은 빠진다)
//  - 대실: checkIn >= today  (그날 하루짜리라 지난 날 대실은 과거)
//  - 오늘 체크인은 checkIn >= today 이므로 언제나 남는다.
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
  // 이미 지난 미배정인가 — 영업일(today)보다 앞선 건은 배정할 것이 없다.
  //   날짜를 알 수 없으면(미정·깨진 값) 과거로 단정하지 않는다.
  function isPast(u, today) {
    if (!u) return false;
    const t = ymd(today);
    const checkIn = ymd(u.checkIn);
    if (!t || !checkIn) return false;
    if (isDayuse(u)) return checkIn < t;
    const checkOut = ymd(u.checkOut);
    if (!checkOut || checkOut <= checkIn) return checkIn < t; // 퇴실일이 없으면 하루짜리
    return checkOut <= t; // 오늘 퇴실(checkOut === today)도 지난 건으로 본다
  }
  // 아직 지나지 않은 미배정만 — 화면·집계·팝업이 모두 이 목록을 쓴다.
  function upcoming(list, today) {
    return (list || []).filter(u => !isPast(u, today));
  }
  return { ymd, isDayuse, occursOn, onDate, onOtherDates, isPast, upcoming };
});
