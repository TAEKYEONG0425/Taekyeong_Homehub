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
  // '실제로 확인된 금액' 판정(public/booking-price.js) — 캘린더 유입 예약의 기본가를 가린다.
  const P = (typeof module === 'object' && module.exports)
    ? require('./booking-price.js')
    : (root && root.StayOpsBookingPrice) || null;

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
  // ---- 조기 퇴실([퇴실]) 카드 (태경님 2026-12-12) ------------------------------
  //   "손님이 먼저 나간 방은 카드를 흐리게 아래칸에 남기고, 그 방에 새 숙박을 넣으면
  //    새 숙박은 위칸·흐린 퇴실 카드는 아래칸으로 보여 줘."
  //   - checkedOut 예약은 '방 이동' 경고에서 뺀다 — 이미 나갔으니 새 손님과 겹칠 일이 없다.
  //   - 퇴실한 날(checkedOutDate)보다 앞선 날짜를 보고 있으면 그날은 아직 묵던 중이므로
  //     흐리게 그리지 않는다(과거 날짜 화면이 '퇴실'로 뒤덮이지 않게).
  function checkedOutOn(b, date) {
    if (!b || !b.checkedOut) return false;
    const out = ymd(b.checkedOutDate);
    const day = ymd(date);
    if (!out || !day) return true;
    return out <= day;
  }
  // 이 방·이 목록에 '방 이동' 경고가 필요한가 — 숙박+숙박 겹침만 true
  function moveConflict(hits) {
    const list = (Array.isArray(hits) ? hits : []).filter(b => b && b.status !== 'cancelled' && !b.checkedOut);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (staysOverlap(list[i], list[j])) return true;
      }
    }
    return false;
  }

  // ---- 현금·카드 결제 금액 (태경님 2026-12-12) ----------------------------------
  //   "현금·카드로 받은 예약은 호실 카드판 손님 이름 옆에 결제 금액도 보여 줘.
  //    이름에 이미 금액을 적어 뒀으면(예: '카드5만') 또 붙이지 마."
  //   - 대상 채널: cash(현금) · card(카드)만. 야놀자·여기어때·아고다 등은 이름만.
  //   - 금액: 예약의 amount → totalPrice(예약 전체 결제액) → pricePerNight(1박 요금) 순서로
  //     처음 나오는 0보다 큰 값. 0이거나 비어 있으면 표시하지 않는다.
  //   - 이름에 금액이 이미 적혀 있으면(쉼표 숫자·5만/5만원·12.5만 등) 그 이름을 그대로 쓰고
  //     금액을 덧붙이지 않는다. 캘린더에서 온 예약의 가격 필드는 객실 기본가(계산값)라
  //     손으로 적은 이름 속 금액이 더 정확하기 때문이다.
  //   - 구글 캘린더에서 들어온 예약(source:'calendar')은 채널이 cash/card 여도 금액을 그리지 않는다
  //     (서버가 채운 객실 기본가일 뿐 현장에서 받은 돈이 아니다 — 태경님 2026-12-13).
  const CASH_CHANNELS = { cash: true, card: true };
  function isCashCard(b) { return !!b && CASH_CHANNELS[b.channel] === true; }
  // 숫자·'50,000원'·'50000'·'5만' 같은 값을 원 단위 정수로
  const UNIT_WON = { '만': 10000, '천': 1000, '백': 100 };
  function toWon(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : 0;
    const s = String(v == null ? '' : v);
    const u = /(\d+(?:\.\d+)?)\s*(만|천|백)\s*원?/.exec(s);
    if (u) return Math.round(Number(u[1]) * UNIT_WON[u[2]]);
    const digits = s.replace(/[^0-9]/g, '');
    return digits ? Number(digits) : 0;
  }
  function commaWon(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function amountText(n) { const v = toWon(n); return v > 0 ? commaWon(v) + '원' : ''; }
  // 예약에서 보여 줄 결제 금액(원). 없으면 0.
  function bookingAmount(b) {
    if (!b) return 0;
    for (const k of ['amount', 'totalPrice', 'pricePerNight']) {
      const n = toWon(b[k]);
      if (n > 0) return n;
    }
    return 0;
  }
  // 이름 안에 적힌 금액 후보들 — '50,000' · '50000' · '5만' · '5만원' · '12.5만'
  function nameAmounts(name) {
    const s = String(name == null ? '' : name);
    const out = [];
    let m;
    const unitRe = /(\d+(?:\.\d+)?)\s*(만|천|백)\s*원?/g;
    while ((m = unitRe.exec(s))) out.push(Math.round(Number(m[1]) * UNIT_WON[m[2]]));
    // 2자리 숫자(대실 시간 15-20 등)는 금액으로 보지 않는다 — 3자리 이상만.
    const numRe = /\d{1,3}(?:,\d{3})+|\d{3,}/g;
    while ((m = numRe.exec(s))) out.push(Number(m[0].replace(/,/g, '')));
    return out;
  }
  // 이름 문자열에 이미 금액이 들어 있나
  function nameHasAmount(name) { return nameAmounts(name).length > 0; }

  // 카드에 그릴 손님 이름 + 결제 금액 — { name, amount, amountText }
  //   amountText 가 비어 있으면 금액을 그리지 않는다(현금·카드 아님 / 금액 없음 / 이름에 이미 금액).
  //   구글 캘린더에서 들어온 예약(source:'calendar')은 채널이 cash/card 로 잡혀 있어도
  //   카드판에 금액을 그리지 않는다 — 그 금액은 서버가 채운 객실 기본가라 현장에서 받은 돈이 아니다
  //   (태경님 2026-12-13: B0148 '503디럭스-채수현(때)차5012' 에 85,000원이 엉뚱하게 붙었다).
  //   '오늘 일정' 목록도 같은 규칙으로 바뀌었다(2026-12-16 "싹 빼") — daily-view 가 booking-price 를 쓴다.
  //   nameAmounts/nameHasAmount가 '카드5만' 같은 이름 속 금액을 이미 금액으로 읽으므로,
  //   카드판에 금액을 겹쳐 그리지 않는다.
  function isCalendarSourced(b) { return !!b && (b.source === 'calendar' || b.source === 'ics'); }
  // 카드판에 그릴 결제 금액 — 현금·카드 채널만, 그리고 **실제로 확인된 금액만**.
  //   캘린더에서 들어온 예약의 pricePerNight/totalPrice 는 서버가 채운 객실 기본가라(85,000·45,000·
  //   대실 30,000) 현장에서 받은 돈이 아니다 — 금액을 직접 넣었다는 표시가 없으면 그리지 않는다
  //   (태경님 2026-12-16: "이거 왜 다 85000원으로 나와?" · "예약 문자에 가격없으면 가격 적지마" · "싹 빼").
  function knownAmountOf(b) {
    if (!b || !isCashCard(b)) return 0;
    if (!isCalendarSourced(b)) return bookingAmount(b);
    const manual = P && P.hasManualPrice ? P.hasManualPrice(b) : (b.amountManual === true || b.priceManual === true);
    return manual ? bookingAmount(b) : 0;
  }
  function guestNameWithAmount(b, formatName) {
    const name = displayName(b, formatName);
    const amount = knownAmountOf(b);
    if (!amount) return { name, amount: 0, amountText: '' };
    if (nameHasAmount(name)) return { name, amount, amountText: '' };
    return { name, amount, amountText: amountText(amount) };
  }

  // ---- 칸 배경색 (태경님 2026-12-12 최종 색상 규칙) ---------------------------
  //   우선순위: 연장(노랑) > 대실(연한 파랑) > 연박 2박 이상(연한 연두) > 1박 숙박(기본 흰·크림)
  //   화면은 이 값을 클래스(tone-long)로만 쓴다 — 색상은 style.css 한 곳.
  function cellTone(b) {
    if (!b) return 'single';
    if (b.extension && b.extension.minutes) return 'ext';
    if (isDayuse(b)) return 'dayuse';
    const nights = (B && B.nightsOf) ? B.nightsOf(b) : 0;
    return nights >= 2 ? 'long' : 'single';
  }

  // 대실 줄: '대실 15-20 홍길동'
  function dayuseLine(b, formatName) {
    const time = (B && B.dayHoursText) ? B.dayHoursText(b) : '';
    const guest = displayName(b, formatName);
    return ['대실', time, guest].filter(Boolean).join(' ');
  }

  // 카드 한 장 계산
  //   input: { room, hits: [booking...], formatName: (name)=>string, date: 'YYYY-MM-DD',
  //            queue: { title } | null  — 대실 줄 방(태경님 2026-12-16) }
  //     date = 화면이 보고 있는 날짜 — 그 날짜에 이미 퇴실한 예약만 흐린 카드로 그린다.
  //     queue = 이 방이 오늘 '대실 줄 방'이면 카드 한 칸을 더 세운다.
  //       · 숙박이 함께 있으면 숙박 칸 + '대실 줄 방' 칸 = 위·아래 2단(추가 조건).
  //       · 예약이 없는 빈 방이면 '대실 줄 방' 칸 하나가 그 방의 카드가 된다.
  function buildCard(input) {
    const o = input || {};
    const day = ymd(o.date);
    const queue = (o.queue && o.queue.title) ? o.queue : null;
    const outNow = (b) => checkedOutOn(b, day);
    // 취소된 예약은 카드에 올리지 않는다 — 캘린더에서 취소·삭제돼 사라진 일정만큼 카드가 줄어든다.
    const rawHits = (Array.isArray(o.hits) ? o.hits : []).filter(b => b && b.status !== 'cancelled');
    // ---- 체크아웃 연장 줄 (태경님 2026-12-13) ------------------------------------
    //   어제(퇴실일) 11시에 연장한 손님은 연장 끝 시각(최대 16:00)까지 카드에 남는다.
    //   화면 표시 전용(carryOver) — 판매·배정·잔여 호실 계산에는 끼지 않는다.
    //   그 방에 오늘 예약이 있으면 위(연장·노랑) / 아래(오늘 예약) 2줄, 없으면 연장 줄 하나.
    const carry = rawHits.filter(b => b.carryOver === true);
    const hits = rawHits.filter(b => b.carryOver !== true);
    const stays = hits.filter(b => !isDayuse(b));
    const days = hits.filter(isDayuse);
    // 아랫단: 숙박이 있으면 숙박. 숙박 없이 대실만 있으면 대실이 카드의 주인공.
    //   조기 퇴실한 카드보다는 아직 묵는 중인 예약을 주인공으로 본다.
    const main = stays.find(s => !outNow(s)) || stays[0] || days.find(x => !outNow(x)) || days[0] || null;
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
    // 체크아웃 연장 줄은 늘 맨 위 — 오늘 새 예약(숙박·대실)이 있으면 그 아래로 내려간다.
    for (const c of carry) {
      const e = (c.extension && c.extension.minutes) ? c.extension : null;
      cells.push({
        kind: 'carry',
        bookingId: c.id,
        booking: c,
        isDayuse: false,
        extension: e,
        extText: (e && B && B.extensionText) ? B.extensionText(e) : '',
        checkedOut: false,
        carryOver: true,
      });
    }
    for (const d of days) {
      cells.push({ kind: 'dayuse', bookingId: d.id, booking: d, isDayuse: true, extension: null, extText: '', checkedOut: outNow(d) });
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
        checkedOut: outNow(s),
      });
    }
    // 조기 퇴실 카드는 **아래칸** — 새 숙박(위칸) 아래로 내려 보낸다(태경님 2026-12-12).
    //   같은 묶음 안에서만 순서를 바꾼다(위·아래 2단은 CSS가 세로로 세운다).
    //   순서: 체크아웃 연장 줄(맨 위) → 대실 → 대실 줄 방 → 숙박 → 퇴실한 카드(맨 아래).
    //   (대실 줄 방은 대실 자리를 나타내는 칸이라 대실 바로 뒤에 선다)
    if (queue) {
      cells.push({
        kind: 'queue', queue: true, bookingId: null, booking: null, title: queue.title,
        isDayuse: false, extension: null, extText: '', checkedOut: false, queueRoom: true,
      });
    }
    const rank = (c) => (c.carryOver ? 0 : (c.kind === 'queue' ? 2 : (c.isDayuse ? 1 : 3)));
    cells.sort((a, b) => (a.checkedOut ? 1 : 0) - (b.checkedOut ? 1 : 0) || rank(a) - rank(b));

    return {
      occupied: hits.length > 0 || Boolean(queue),
      main,
      mainIsDayuse,
      showMain,
      stays,
      dayuse: days,
      top,
      twoTier,
      cells,
      cellCount: cells.length,
      // 대실 줄 방 칸 수 — 화면·테스트가 "숙박+줄 방 = 2단"을 확인한다.
      queueCount: cells.filter(c => c.queueRoom).length,
      queueTitle: queue ? queue.title : null,
      // 흐린 퇴실 카드 수 — 화면·테스트가 "퇴실 카드가 아래칸"을 확인한다.
      checkedOutCount: cells.filter(c => c.checkedOut).length,
      // 체크아웃 연장 줄 수 — 1분 감시·화면이 "연장 줄만 따로" 확인할 때 쓴다.
      carryOverCount: cells.filter(c => c.carryOver).length,
      move: moveConflict(hits),
    };
  }

  return {
    buildCard,
    moveConflict,
    staysOverlap,
    checkedOutOn,
    dayuseLine,
    isDayuse,
    isCashCard,
    isCalendarSourced,
    knownAmountOf,
    bookingAmount,
    amountText,
    nameAmounts,
    nameHasAmount,
    guestNameWithAmount,
    cellTone,
  };
});
