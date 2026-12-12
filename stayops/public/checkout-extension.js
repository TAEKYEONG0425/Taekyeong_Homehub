// StayOps — 퇴실일 연장 손님의 '체크아웃 연장 줄' 계산. 브라우저(app.js)·Node 테스트가 함께 쓴다.
//
// 태경님 요청(2026-12-13):
//   "퇴실일(오늘 11시)에 연장한 손님은 연장 끝나는 시각(최대 16시)까지 호실 카드에 남겨 줘.
//    그 방에 오늘 새 예약(대실·숙박)이 있으면 위는 어제 연장 건(노랑), 아래는 오늘 예약으로
//    두 줄로 보여 주고, 연장 시각이 지나면 저절로 사라지게. [퇴실]을 누르면 바로 빠지고.
//    단, 남은 방·판매 가능 여부 계산에는 절대 끼어들지 마 — 화면 표시 전용이야."
//
// 그래서 여기서는 **보여 줄지 말지**만 판단한다(예약 데이터·잔여 호실·배정은 건드리지 않는다).
//   - 대상: 숙박 예약(대실 제외) · status 'confirmed' · 아직 퇴실 안 함(checkedOut 아님)
//           · 연장(extension.minutes) 있음 · 이 날짜가 그 예약의 퇴실일(checkOut)
//   - 시간: 그날 11:00 KST 부터 연장 종료 시각(11:00 + 분, 최대 16:00) 전까지
//           (영업일이 11:00에 넘어가므로 11:00 이전에는 이 줄이 없다)
//   - 끝나는 순간 화면에서 사라진다. [퇴실](checkedOut)을 누르면 즉시 사라진다.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsCheckoutExtension = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const B = (typeof module === 'object' && module.exports)
    ? require('./business-day.js')
    : (root && root.StayOpsBusinessDay) || null;

  const CHECKOUT_HOUR = 11;         // 퇴실 11:00 = 연장 기준 시각
  const MAX_EXTENSION_MINUTES = 300; // 16:00 상한 (11:00 + 5시간)
  const MAX_END_MINUTES = CHECKOUT_HOUR * 60 + MAX_EXTENSION_MINUTES; // 960 = 16:00

  function pad2(n) { return String(n).padStart(2, '0'); }
  function ymd(v) {
    const s = String(v == null ? '' : v).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  }
  function isStay(b) {
    return !!b && !(b.kind === 'dayuse' || b.stayType === '대실');
  }
  function extensionOf(b) {
    const e = b && b.extension;
    if (!e) return null;
    if (Number(e.minutes) > 0) return e;
    // minutes 없이 until('12:30')만 저장된 예전 데이터도 퇴실 시각으로 쓴다(11:00 이후만)
    if (hhmmMinutes(e.until) > CHECKOUT_HOUR * 60) return e;
    return null;
  }
  // 'HH:MM' → 자정부터 지난 분 (읽을 수 없으면 0)
  function hhmmMinutes(v) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(v == null ? '' : v).trim());
    if (!m) return 0;
    const h = Number(m[1]), mi = Number(m[2]);
    if (h > 23 || mi > 59) return 0;
    return h * 60 + mi;
  }
  function minutesText(min) {
    const t = Number(min) || 0;
    return pad2(Math.floor(t / 60) % 24) + ':' + pad2(t % 60);
  }
  // 연장 종료 시각 — 자정부터 지난 분. 연장이 없으면 0.
  //   extension.minutes(90·180·300) 우선, 없으면 extension.until('12:30' 등)을 읽는다.
  //   어느 쪽이든 16:00을 넘지 않게 자른다(현장 최대 5시간 연장).
  function extensionEndMinutes(b) {
    const e = extensionOf(b);
    if (!e) return 0;
    let end = 0;
    if (Number(e.minutes) > 0) end = CHECKOUT_HOUR * 60 + Math.min(Number(e.minutes), MAX_EXTENSION_MINUTES);
    else { const u = hhmmMinutes(e.until); if (u > CHECKOUT_HOUR * 60) end = Math.min(u, MAX_END_MINUTES); }
    if (!end) return 0;
    return Math.min(end, MAX_END_MINUTES);
  }
  // 연장 종료 시각 표기 'HH:MM' (연장 없으면 '')
  function extensionEndText(b) {
    const end = extensionEndMinutes(b);
    return end ? minutesText(end) : '';
  }
  // 이 예약이 그 날짜·그 시각에 '체크아웃 연장 줄'로 카드에 남아 있어야 하나
  //   opts = { date: 'YYYY-MM-DD' (보고 있는 영업일), now: Date|ms|문자열 }
  function isCarryOver(b, opts) {
    const o = opts || {};
    if (!isStay(b)) return false;
    if (b.status && b.status !== 'confirmed') return false;
    if (b.checkedOut) return false;
    const checkIn = ymd(b.checkIn), checkOut = ymd(b.checkOut), day = ymd(o.date);
    if (!checkIn || !checkOut || !day) return false;
    if (checkOut !== day) return false;    // 퇴실일 그날만
    if (checkIn >= checkOut) return false; // 대실·당일 건은 대상 아님(1박 이상 숙박)
    const end = extensionEndMinutes(b);
    if (!end) return false;                // 연장 없으면 11:00에 그냥 빠진다
    const p = B && B.kstParts ? B.kstParts(o.now) : null;
    if (!p) return false;
    if (p.date !== day) return false;      // 그 날 11:00 이후(달력상 같은 날)에만
    if (p.minutes < CHECKOUT_HOUR * 60) return false;
    return p.minutes < end;                // 종료 시각이 지나면 저절로 사라진다
  }
  // 카드판에 얹을 '연장 줄' 예약들 — 원본은 그대로 두고 복사본에 carryOver 표시만 붙인다.
  // (복사본은 화면 표시 전용: 잔여 호실·배정·겹침 계산에 쓰이지 않는다)
  function carryOverBookings(list, opts) {
    const arr = Array.isArray(list) ? list : [];
    const out = [];
    for (const b of arr) {
      if (!isCarryOver(b, opts)) continue;
      out.push(Object.assign({}, b, { carryOver: true }));
    }
    return out;
  }
  // 1분 감시용 서명 — 이 값이 바뀌면 화면을 다시 그린다(시각이 지나 줄이 사라질 때).
  function signature(list, opts) {
    const arr = Array.isArray(list) ? list : [];
    return arr.filter(b => isCarryOver(b, opts))
      .map(b => String(b.id) + '@' + extensionEndText(b))
      .sort()
      .join(',');
  }

  return {
    CHECKOUT_HOUR,
    MAX_EXTENSION_MINUTES,
    MAX_END_MINUTES,
    isStay,
    hhmmMinutes,
    minutesText,
    extensionEndMinutes,
    extensionEndText,
    isCarryOver,
    carryOverBookings,
    signature,
  };
});
