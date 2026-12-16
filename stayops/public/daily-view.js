// 일간 일정(오늘 일정) 계산 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 태경님 요청(2026-12-12, #39203):
//   "주간달력에서 일간으로도 볼 수 있으면 좋겠네 이렇게 보니가 뭐가 어떻게 들어온지
//    정확히 보고싶기도 하다. 이번주 옆에 오늘 일정 넣어서 짤리지 않고 전체 보이게 하면 되겠다"
//
// 주간 달력 칸(.wchip)은 좁아서 이름이 '…'로 잘린다. 이 모듈은 선택한 날짜에 걸리는
// 모든 예약·미배정·연장을 **자르지 않은 원문 제목 그대로** 한 줄씩 늘어놓을 수 있게
// 행(row) 데이터로 만들어 준다. 화면에서는 이 행을 그대로 그리기만 한다.
//  - 원문 제목(calendarTitle)은 절대 줄이지 않는다(말줄임 없음).
//  - 호실 번호 → 미배정, 상품 타입(디럭스·미니룸↑·연박), 채널 풀네임, 기간·대실 시간,
//    요금, 연장(시간·결제 여부)까지 한 행에 담는다.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsDailyView = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const B = (typeof module === 'object' && module.exports)
    ? require('./board-meta.js')
    : (root && root.StayOpsBoardMeta) || null;
  // 요금 — '실제로 확인된 금액'만 그린다(public/booking-price.js).
  //   캘린더에서 들어온 예약은 서버가 채워 둔 기본가(85,000·45,000·30,000)를 쓰지 않는다
  //   (태경님 2026-12-16: "이거 왜 다 85000원으로 나와?" · "예약 문자에 가격없으면 가격 적지마" · "싹 빼").
  const P = (typeof module === 'object' && module.exports)
    ? require('./booking-price.js')
    : (root && root.StayOpsBookingPrice) || null;

  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  const TYPE_NAME = { DLX: '디럭스', MINI: '미니룸' };

  function ymd(v) {
    const s = String(v == null ? '' : v).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  }
  function weekdayOf(date) {
    const s = ymd(date);
    if (!s) return '';
    return WEEKDAYS[new Date(s + 'T00:00:00Z').getUTCDay()];
  }
  // 2026-12-12 → 12/12
  function md(date) {
    const s = ymd(date);
    return s ? `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}` : '';
  }
  function dayLabel(date) {
    const s = ymd(date);
    if (!s) return '';
    return `${md(s)} (${weekdayOf(s)})`;
  }
  function nightsBetween(checkIn, checkOut) {
    const a = ymd(checkIn), b = ymd(checkOut);
    if (!a || !b) return 0;
    const n = Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  function isDayuse(b) {
    if (B && B.isDayuse) return B.isDayuse(b);
    return !!b && (b.kind === 'dayuse' || b.stayType === '대실');
  }
  function won(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '';
    return n.toLocaleString('ko-KR') + '원';
  }

  // 그 날 자리에 있는 예약인가 (숙박: 체크인 ≤ 날짜 < 체크아웃 / 대실: 그 날 하루)
  function onDate(b, date) {
    const d = ymd(date);
    if (!b || !d) return false;
    if (b.status && b.status !== 'confirmed') return false;
    const ci = ymd(b.checkIn), co = ymd(b.checkOut);
    if (isDayuse(b)) return ci ? ci === d : true;
    if (!ci) return false;
    if (!co) return ci === d;
    return ci <= d && d < co;
  }

  // 행 하나: 화면이 그대로 그릴 수 있는 값만 담는다(HTML은 화면에서 escape).
  function rowOf(b, date, opts) {
    const o = opts || {};
    const rooms = o.rooms || [];
    const types = o.types || [];
    const channelName = o.channelName || (id => id || '현금');
    const room = b.roomId ? rooms.find(r => r.id === b.roomId) : null;
    const unassigned = !b.roomId || b.assignment === 'unassigned';
    const day = isDayuse(b);
    const type = (B && B.typeLabel) ? B.typeLabel(b, room) : null;
    const nights = day ? 0 : nightsBetween(b.checkIn, b.checkOut);
    const guest = String(b.guestName || '').trim();
    // 원문 제목이 있으면 그것이 '뭐가 어떻게 들어왔는지'를 가장 정확히 보여 준다.
    const title = String(b.calendarTitle || b.rawTitle || b.title || guest || '예약').trim();
    const parts = [];
    if (day) {
      const t = (B && (B.dayHoursDisplay || B.dayHoursText)) ? (B.dayHoursDisplay ? B.dayHoursDisplay(b) : B.dayHoursText(b)) : '';
      parts.push(md(b.checkIn) + (t ? ` 대실 ${t}` : ' 대실'));
    } else if (b.checkIn && b.checkOut) {
      parts.push(`${md(b.checkIn)}~${md(b.checkOut)} · ${Math.max(1, nights)}박`);
    } else if (b.checkIn) {
      parts.push(md(b.checkIn) + ' 체크인');
    }
    const tr = String(b.transport || '').toLowerCase();
    if (tr) parts.push((tr === '차' || tr === 'car' || tr === '차량') ? '차량' : (tr === '도' || tr === 'walk' || tr === '도보') ? '도보' : String(b.transport));
    const when = parts.join(' · ');
    // 요금 — 실제로 확인된 금액만 그린다(태경님 2026-12-16 "싹 빼").
    //   · 수기로 넣은 금액 → '1박 90,000원 · 2박 합계 180,000원'
    //   · 예약 문자(제목·이름)에 적힌 금액('카드5만') → 성격을 알 수 없으니 '50,000원'만
    //   · 캘린더 유입 예약의 기본가(85,000·45,000·30,000)는 아예 그리지 않는다.
    const money = P && P.amountOf
      ? P.amountOf(b)
      : { amount: Number(day && B && B.dayusePriceOf ? B.dayusePriceOf(b) : b.pricePerNight) || 0, perNight: !day };
    const price = won(money.amount);
    let priceText = '';
    if (price) {
      priceText = day ? price
        : (money.perNight
          ? (nights >= 2 ? `1박 ${price} · ${nights}박 합계 ${won(money.amount * nights)}` : `1박 ${price}`)
          : price);
    }
    const extension = b.extension && b.extension.minutes ? ((B && B.extensionText) ? B.extensionText(b.extension) : '') : '';
    const typeName = type ? type.label : (b.typeId ? (TYPE_NAME[b.typeId] || b.typeId) : (day ? '대실' : ''));
    return {
      id: b.id,
      kind: unassigned ? 'unassigned' : (day ? 'dayuse' : 'stay'),
      roomId: b.roomId || null,
      roomNumber: room ? String(room.number) : (b.roomId ? String(b.roomId).replace(/^R/, '') : ''),
      roomLabel: room ? String(room.number) : (b.roomId ? String(b.roomId).replace(/^R/, '') : '미배정'),
      roomTypeId: (room && room.typeId) || null,
      typeLabel: typeName,
      typeKind: type ? type.kind : (day ? 'day' : ''),
      channelId: b.channel || 'manual',
      channelName: channelName(b.channel || 'manual'),
      guest: guest || title,
      title,
      when,
      nights,
      priceText,
      extensionText: extension,
      extensionPaid: !!(b.extension && b.extension.payment === 'paid'),
      // 조기 퇴실([퇴실]) — 오늘 일정에도 '퇴실'로 표시한다(태경님 2026-12-12).
      checkedOut: !!b.checkedOut,
      needsMove: !!o.needsMove && o.needsMove(b),
      checkIn: b.checkIn || '',
      checkOut: b.checkOut || '',
    };
  }

  function sortRows(a, b) {
    // 미배정은 맨 뒤, 나머지는 호실 번호 순 (숫자 비교)
    if ((a.kind === 'unassigned') !== (b.kind === 'unassigned')) return a.kind === 'unassigned' ? 1 : -1;
    const na = Number(a.roomNumber) || 0, nb = Number(b.roomNumber) || 0;
    if (na !== nb) return na - nb;
    const da = a.kind === 'dayuse';
    if (da !== (b.kind === 'dayuse')) return da ? 1 : -1;
    return String(a.title).localeCompare(String(b.title), 'ko');
  }

  // 선택한 날짜의 전체 일정 — 확정 예약 + 그 날 미배정 + 연장
  function buildSchedule(input) {
    const o = input || {};
    const date = ymd(o.date);
    const bookings = Array.isArray(o.bookings) ? o.bookings : [];
    const unassigned = Array.isArray(o.unassigned) ? o.unassigned : [];
    const rows = [];
    for (const b of bookings) {
      if (!onDate(b, date)) continue;
      rows.push(rowOf(b, date, o));
    }
    for (const u of unassigned) {
      if (!onDate(u, date)) continue;
      // 미배정 목록은 normalizeUnassigned()를 거친 객체라 roomId가 없다 → 그대로 미배정 행.
      rows.push(rowOf({ ...u, roomId: null, assignment: 'unassigned' }, date, o));
    }
    // 퇴실일 연장(카드판 노란 연장 줄) — 체크아웃 당일 11시~연장 끝 시각까지만 목록에도 보인다.
    //   카드판과 '오늘 일정'이 같은 얼굴을 하고, 그 날 연장 내역·요금이 집계에 함께 잡힌다(태경님 2026-12-13).
    //   연장 끝 시각이 지나면 목록에서도 저절로 빠진다(carryOver 목록은 화면이 시간을 보고 만든다).
    for (const c of (Array.isArray(o.carryOver) ? o.carryOver : [])) {
      if (!c) continue;
      const row = rowOf(c, date, o);
      row.carryOver = true;
      rows.push(row);
    }
    rows.sort(sortRows);
    return { date, rows, summary: summarize(rows) };
  }

  function summarize(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const s = { total: list.length, stay: 0, day: 0, unassigned: 0, extensions: 0, moves: 0 };
    for (const r of list) {
      if (r.kind === 'unassigned') s.unassigned += 1;
      else if (r.kind === 'dayuse') s.day += 1;
      else s.stay += 1;
      if (r.extensionText) s.extensions += 1;
      if (r.needsMove) s.moves += 1;
    }
    return s;
  }

  // '12/12 (토) 전체 일정 · 16건'
  function headerText(date, summary) {
    const s = summary || { total: 0 };
    return `${dayLabel(date)} 전체 일정 · ${s.total}건`;
  }
  // '숙박 13 · 대실 1 · 미배정 2 · 연장 1'
  function summaryText(summary) {
    const s = summary || {};
    const out = [];
    if (s.stay) out.push('숙박 ' + s.stay);
    if (s.day) out.push('대실 ' + s.day);
    if (s.unassigned) out.push('미배정 ' + s.unassigned);
    if (s.extensions) out.push('연장 ' + s.extensions);
    if (s.moves) out.push('이동 ' + s.moves);
    return out.length ? out.join(' · ') : '일정 없음';
  }
  // 빈 날 표시 문구
  function emptyText(date) {
    return `${dayLabel(date)}에 잡힌 예약이 없습니다.`;
  }

  return {
    buildSchedule,
    rowOf,
    onDate,
    summarize,
    headerText,
    summaryText,
    emptyText,
    dayLabel,
    weekdayOf,
    nightsBetween,
    isDayuse,
  };
});
