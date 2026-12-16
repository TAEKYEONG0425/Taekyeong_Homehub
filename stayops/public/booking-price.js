// StayOps — '실제로 확인된 금액' 판정 (호실 카드판·오늘 일정·예약 목록 공용).
//
// 태경님(2026-12-16, 스크린샷):
//   "이거 왜 다 85000원으로 나와? 금액이 아닌데"
//   "예약 문자에 가격없으면 가격 적지마" · "싹 빼"
//
// 왜 이런 일이 났나
//   구글 캘린더에서 들어온 예약은 제목에 금액이 없다 — "305디럭스-정명기(때)차".
//   그런데 캘린더 동기화(lib/calsync.js)와 가져오기(server.js)가 상품 타입 기본가
//   (디럭스 85,000 · 미니룸 45,000)와 대실 기본가(30,000)를 pricePerNight 로 채워 저장했고,
//   '오늘 일정'·예약 목록이 그 값을 실제 결제 금액처럼 그려 왔다.
//   (호실 카드판은 PR #137에서 캘린더 유입 금액만 가렸고, 목록에는 그대로 남아 있었다.)
//
// 규칙 — 금액을 그리는 경우는 둘뿐이다.
//   ① 수기로 직접 넣은 금액
//      · 캘린더 유입 예약이 아닌 예약(수기 등록·샘플) → 금액 칸에 넣은 값이 곧 손님이 낸 돈이다.
//      · 캘린더 유입 예약이라도 금액을 직접 넣었다는 표시(amountManual/priceManual/amountSource='manual')가
//        있으면 그 값을 쓴다(나중에 수정 팝업에서 금액을 넣는 경우).
//   ② 예약 문자(캘린더 제목·원문 제목·손님 이름)에 금액이 적혀 있을 때
//      · '카드5만' · '카드 34만' · '현6,5만(18시까지)' · '카드5.5만' · '50,000원'
//      · 이때는 금액의 성격(1박 요금인지 전체 결제액인지)을 알 수 없으므로 '1박 …' 표기를 붙이지 않는다.
//   그 밖에는 아무 금액도 지어내지 않는다 — 화면은 금액을 그리지 않는다(빈 값/—).
//   호실 번호·전화번호(3809-7252)·대실 시간(15-20)·'1인추가'·'2방임' 같은 숫자는 금액으로 읽지 않는다.
//
// 계산만 하고 HTML은 화면이 만든다. 브라우저(app.js/room-card.js/daily-view.js)와 Node 테스트가 함께 쓴다.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsBookingPrice = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // 캘린더에서 들어온 예약 — 서버가 채운 금액은 실제 결제액이 아니다.
  const INBOUND_SOURCES = { calendar: true, ics: true };
  // '만'·'천'·'백' 표기 금액
  const UNIT_WON = { '만': 10000, '천': 1000, '백': 100 };

  // '50,000원' · '50000' · 50000 처럼 들어온 값을 원 단위 정수로 (없으면 0)
  function toWon(v) {
    if (v == null || v === '') return 0;
    if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : 0;
    const digits = String(v).replace(/[^0-9]/g, '');
    return digits ? Number(digits) : 0;
  }
  function isDayuse(b) { return !!b && (b.kind === 'dayuse' || b.stayType === '대실'); }
  // 캘린더(구글 일정·ICS)에서 들어온 예약인가
  function isInbound(b) { return !!b && INBOUND_SOURCES[b.source] === true; }
  // 수기로 금액을 직접 넣었다는 표시가 있나
  function hasManualPrice(b) {
    return !!b && (b.amountManual === true || b.priceManual === true || b.amountSource === 'manual');
  }
  // 박수 (숙박이 아니면 0)
  function nightsOf(b) {
    if (!b) return 0;
    const a = String(b.checkIn || '').slice(0, 10), z = String(b.checkOut || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(z)) return 0;
    const n = Math.round((Date.parse(z + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  // ---- 예약 문자(제목·이름)에 적힌 금액 ----------------------------------------
  //  '6,5만'처럼 한국식으로 소수점을 쉼표로 적은 값도 6.5만으로 읽는다.
  function parseNum(text) {
    const s = String(text == null ? '' : text);
    const m = /^(\d{1,3})[.,](\d{1,2})$/.exec(s);
    if (m) return Number(m[1] + '.' + m[2]);
    return Number(s.replace(/,/g, ''));
  }
  // 제목/이름에서 **확실한 금액만** 읽는다. 애매한 숫자(현8.5·카드 10 같은)는 0.
  //   ① 단위가 붙은 금액: '5만' '34만' '5.5만' '6,5만' '3천'  — 숫자와 단위가 붙어 있어야 한다
  //   ② '원'이 붙은 숫자: '50,000원' '35000원'
  //  이름이 단위 글자로 시작하는 경우를 조심한다 — "308대실-백지원(야)도 16-21"의 '21 백지원'은
  //  금액이 아니고, "305대실-천상현(야)차 13:30-18:30"의 '30 천상현'도 금액이 아니다.
  //  그래서 단위 뒤에 한글이 바로 이어지면(원은 예외) 금액으로 보지 않는다.
  function textAmountOf(b) {
    if (!b) return 0;
    const text = [b.calendarTitle, b.rawTitle, b.guestName]
      .filter(v => v != null && String(v).trim() !== '').join(' ');
    if (!text) return 0;
    let m;
    const unitRe = /(\d{1,3}(?:[.,]\d{1,2})?)(만|천|백)/g;
    while ((m = unitRe.exec(text))) {
      let after = text.slice(m.index + m[0].length);
      if (after.startsWith('원')) after = after.slice(1);
      if (/^[가-힣]/.test(after)) continue; // 이름이 이어지면 금액이 아니다
      const n = Math.round(parseNum(m[1]) * UNIT_WON[m[2]]);
      if (n >= 1000) return n; // 첫 금액을 쓴다
    }
    const wonRe = /(\d[\d,]{2,})\s*원/g;
    while ((m = wonRe.exec(text))) {
      const n = Math.round(parseNum(m[1]));
      if (n >= 1000) return n;
    }
    return 0;
  }

  // ---- 예약 한 건의 '보여 줄 금액' ---------------------------------------------
  //   반환: { amount, perNight, from }
  //     amount  = 화면에 그릴 금액(0이면 그리지 않는다)
  //     perNight= 이 금액이 1박 요금인가('1박 90,000원 · 2박 합계 180,000원' 표기에 쓴다)
  //     from    = 'manual'(수기 입력) · 'text'(예약 문자에 적힌 금액) · ''(모름)
  function amountOf(b) {
    if (!b) return { amount: 0, perNight: false, from: '' };
    const day = isDayuse(b);
    const own = toWon(b.pricePerNight);
    // ① 수기로 넣은 금액 — 캘린더 유입 예약이 아니면 저장된 값이 곧 손님이 낸 돈이다.
    if (!isInbound(b) || hasManualPrice(b)) {
      if (own > 0) return { amount: own, perNight: !day, from: 'manual' };
    }
    // ② 예약 문자에 적힌 금액
    const text = textAmountOf(b);
    if (text > 0) return { amount: text, perNight: false, from: 'text' };
    // ③ 그 밖(캘린더 유입 기본가 등)은 금액을 지어내지 않는다.
    return { amount: 0, perNight: false, from: '' };
  }

  return {
    INBOUND_SOURCES,
    toWon, isDayuse, isInbound, hasManualPrice, nightsOf,
    parseNum, textAmountOf, amountOf,
  };
});
