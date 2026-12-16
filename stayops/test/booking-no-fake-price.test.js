// StayOps — 캘린더 유입 예약의 임의 기본가를 그리지 않는다 (태경 님 2026-12-16).
//
//   스크린샷: 오늘 일정의 305·306·307·308·501 디럭스가 모두 '1박 85,000원', 309·509 미니가 '1박 45,000원'
//   "이거 왜 다 85000원으로 나와? 금액이 아닌데"
//   "예약 문자에 가격없으면 가격 적지마" · "싹 빼"
//
// 원인: 캘린더에서 들어온 예약(제목에 금액 없음)에 서버가 상품 타입 기본가(디럭스 85,000 · 미니룸 45,000)와
//       대실 기본가(30,000)를 pricePerNight/totalPrice 로 채워 저장했고, '오늘 일정'·예약 목록이 그 값을
//       실제 결제 금액처럼 그렸다. (호실 카드판만 PR #137에서 가려져 있었다.)
//
// 고친 뒤 규칙 — 금액을 그리는 경우는 둘뿐이다.
//   ① 수기로 직접 입력한 금액(수기 등록 예약)  ② 예약 문자(제목·이름)에 적힌 금액
//   캘린더 유입 예약의 기본가는 카드판·오늘 일정·예약 목록 어디에도 그리지 않는다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const P = require('../public/booking-price.js');
const D = require('../public/daily-view.js');
const R = require('../public/room-card.js');
const S = require('../lib/store');
const calsync = require('../lib/calsync');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const daily = fs.readFileSync(path.join(PUBLIC, 'daily-view.js'), 'utf8');
const card = fs.readFileSync(path.join(PUBLIC, 'room-card.js'), 'utf8');

const rooms = [
  { id: 'R305', number: '305', typeId: 'DLX' },
  { id: 'R309', number: '309', typeId: 'MINI' },
];
const rowOf = (b, date = '2026-12-16') => D.rowOf(b, date, { rooms, types: [] });

// ---- ① 예약 문자에 적힌 금액만 읽는다 ----------------------------------------
test('제목·이름에 적힌 금액 — 확실한 표기만 읽는다', () => {
  const cases = [
    ['307디럭스-카드5만', 50000],
    ['306디럭스-카드 34만', 340000],
    ['307디럭스-카드16만', 160000],
    ['507디럭스-최우혁(3809-7252)카드5.5만', 55000],
    ['301미니-카드4.7만5110-2150', 47000],
    ['303디럭스-현6,5만(18시까지)', 65000],
    ['501대실-현카3,5만 김기섭(야놀)', 35000],
    ['306대실-현3.5만', 35000],
    ['506디럭스-5만', 50000],
    ['305디럭스-카드5만9184-1331', 50000],
    ['302디럭스-손님 50,000원', 50000],
    // 애매한 숫자는 금액이 아니다 — 지어내지 않는다
    ['503디럭스-채수현(때)차5012', 0],
    ['508디럭스-카드5만 5335 0326', 50000],
    ['307디럭스-현오2236-0867', 0],
    ['308디럭스-현8.5', 0],
    ['305디럭스-카드 10', 0],
    ['305디럭스-이진원(야)도(1인추가)', 0],
    ['503디럭스-황지연(야)도 2방임', 0],
    ['307대실-전혜수(야)도 15-20', 0],
    // 이름이 단위 글자로 시작하면 금액이 아니다 ("21 백지원"·"30 천상현")
    ['308대실-백지원(야)도 16-21 백지원', 0],
    ['305대실-천상현(야)차 13:30-18:30 천상현', 0],
    ['503대실-백지원(야)도 16:30-21:30', 0],
    ['306디럭스-김지호(때)차(결혼한다고)', 0],
  ];
  for (const [title, want] of cases) {
    assert.equal(P.textAmountOf({ calendarTitle: title, guestName: title.split('-')[1] }), want, title);
  }
});

test('금액 판정 — 캘린더 유입은 비우고, 수기 입력·예약 문자 금액만 쓴다', () => {
  const base = { checkIn: '2026-12-16', checkOut: '2026-12-17', kind: 'stay', status: 'confirmed' };
  // 캘린더 유입 + 서버가 채운 기본가 → 금액 없음
  assert.equal(P.amountOf({ ...base, source: 'calendar', pricePerNight: 85000 }).amount, 0);
  assert.equal(P.amountOf({ ...base, source: 'calendar', typeId: 'MINI', pricePerNight: 45000 }).amount, 0);
  assert.equal(P.amountOf({ ...base, source: 'ics', pricePerNight: 85000 }).amount, 0);
  // 캘린더 유입 대실 30,000도 그리지 않는다
  assert.equal(P.amountOf({ ...base, kind: 'dayuse', source: 'calendar', pricePerNight: 30000 }).amount, 0);
  // 캘린더 유입 + 제목에 금액 → 그 금액(성격을 모르니 1박 표기 없음)
  const text = P.amountOf({ ...base, source: 'calendar', pricePerNight: 85000, calendarTitle: '307디럭스-카드5만', guestName: '카드5만' });
  assert.deepEqual({ amount: text.amount, perNight: text.perNight, from: text.from }, { amount: 50000, perNight: false, from: 'text' });
  // 수기 등록 → 금액 칸에 넣은 값(1박 요금)
  const manual = P.amountOf({ ...base, source: 'manual', pricePerNight: 70000 });
  assert.deepEqual({ amount: manual.amount, perNight: manual.perNight, from: manual.from }, { amount: 70000, perNight: true, from: 'manual' });
  // 캘린더 유입이라도 금액을 직접 넣었다는 표시가 있으면 그 값
  const fixed = P.amountOf({ ...base, source: 'calendar', pricePerNight: 90000, amountManual: true });
  assert.equal(fixed.amount, 90000);
  assert.equal(fixed.perNight, true);
});

// ---- ② 오늘 일정 --------------------------------------------------------------
test("'오늘 일정' — 캘린더 유입 디럭스·미니·대실 모두 금액을 그리지 않는다", () => {
  const dlx = rowOf({ id: 'B1', roomId: 'R305', typeId: 'DLX', channel: 'yeogi', guestName: '정명기(때)차', checkIn: '2026-12-16', checkOut: '2026-12-19', kind: 'stay', pricePerNight: 85000, totalPrice: 255000, status: 'confirmed', source: 'calendar', calendarTitle: '305디럭스-정명기(때)차' });
  assert.equal(dlx.priceText, '', '디럭스 85,000원이 남으면 안 된다(3박 합계 255,000원도)');
  const mini = rowOf({ id: 'B2', roomId: 'R309', typeId: 'MINI', channel: 'agoda', guestName: '김소정(때)도', checkIn: '2026-12-16', checkOut: '2026-12-17', kind: 'stay', pricePerNight: 45000, totalPrice: 45000, status: 'confirmed', source: 'calendar', calendarTitle: '309미니-김소정(때)도' });
  assert.equal(mini.priceText, '', '미니룸 45,000원도 그리지 않는다');
  const day = rowOf({ id: 'B3', roomId: 'R305', typeId: 'DLX', channel: 'cash', guestName: '정인경', checkIn: '2026-12-16', checkOut: '2026-12-16', kind: 'dayuse', pricePerNight: 30000, status: 'confirmed', source: 'calendar', timeRange: { startHour: 15, endHour: 20 } });
  assert.equal(day.priceText, '', '대실 기본 30,000원도 그리지 않는다');
});

test("'오늘 일정' — 예약 문자에 금액이 있으면 그 금액을, 수기 금액은 1박·합계 표기로", () => {
  const text = rowOf({ id: 'B4', roomId: 'R305', typeId: 'DLX', channel: 'card', guestName: '카드5만', checkIn: '2026-12-16', checkOut: '2026-12-17', kind: 'stay', pricePerNight: 85000, status: 'confirmed', source: 'calendar', calendarTitle: '305디럭스-카드5만' });
  assert.equal(text.priceText, '50,000원');
  const manual = rowOf({ id: 'B5', roomId: 'R305', typeId: 'DLX', channel: 'naver', guestName: '김숙박', checkIn: '2026-12-16', checkOut: '2026-12-18', kind: 'stay', pricePerNight: 90000, status: 'confirmed', source: 'manual' });
  assert.equal(manual.priceText, '1박 90,000원 · 2박 합계 180,000원');
});

// ---- ③ 호실 카드판 ------------------------------------------------------------
test('호실 카드판 — 캘린더 유입 현금·카드 예약도 금액을 그리지 않는다', () => {
  const cal = { source: 'calendar', channel: 'card', guestName: '정명기', pricePerNight: 85000, totalPrice: 255000, status: 'confirmed', kind: 'stay' };
  assert.equal(R.guestNameWithAmount(cal).amountText, '');
  assert.equal(R.knownAmountOf(cal), 0);
  // 수기 등록 현금·카드 예약은 그대로 그린다
  assert.equal(R.guestNameWithAmount({ source: 'manual', channel: 'card', guestName: '김현장', pricePerNight: 70000, totalPrice: 70000, kind: 'stay' }).amountText, '70,000원');
  // 이름에 금액을 적어 둔 건은 겹쳐 그리지 않는다
  assert.equal(R.guestNameWithAmount({ source: 'calendar', channel: 'card', guestName: '카드5만', pricePerNight: 85000, kind: 'stay' }).amountText, '');
});

// ---- ④ 캘린더 동기화·가져오기는 금액을 채우지 않는다 --------------------------
test('주기 동기화 — 제목에 금액이 없는 숙박·대실은 금액을 비워 저장한다', () => {
  const state = S.defaultState();
  state.bookings = [];
  const roomTypes = [{ id: 'DLX', name: '디럭스', basePrice: 85000 }, { id: 'MINI', name: '미니룸', basePrice: 45000 }];
  const roomList = rooms;
  const report = calsync.reconcile(state, {
    events: [
      { id: 'ev-1', summary: '305디럭스-정명기(때)차', start: '2026-12-16', end: '2026-12-19' },
      { id: 'ev-2', summary: '309미니-김소정(때)도', start: '2026-12-16', end: '2026-12-17' },
      { id: 'ev-3', summary: '305대실-정인경(야) 15-20', start: '2026-12-16', end: '2026-12-16' },
      { id: 'ev-4', summary: '305디럭스-카드5만', start: '2026-12-16', end: '2026-12-17' },
    ],
    window: { from: '2026-12-01', to: '2026-12-31' },
    roomTypes, rooms: roomList, today: '2026-12-16',
  });
  for (const b of report.created) {
    assert.equal(b.pricePerNight, null, `${b.calendarTitle} — 기본가를 채우면 안 된다`);
    assert.equal(b.totalPrice, 0);
  }
  // 저장된 금액이 비어도 화면은 제목 속 금액만 읽어 보여 준다
  const text = rowOf(report.created.find(b => b.calendarEventId === 'ev-4'));
  assert.equal(text.priceText, '50,000원');
});

test('저장 데이터를 읽을 때도 캘린더 유입 대실에 기본가를 채우지 않는다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-nofake-'));
  const file = path.join(dir, 'state.json');
  try {
    const st = S.defaultState();
    st.bookings = [
      { id: 'B0001', roomId: 'R305', typeId: 'DLX', channel: 'nol', guestName: '정인경', checkIn: '2026-12-16', checkOut: '2026-12-16', pricePerNight: null, totalPrice: 0, status: 'confirmed', kind: 'dayuse', source: 'calendar' },
    ];
    fs.writeFileSync(file, JSON.stringify(st));
    const { state } = S.loadState(file);
    assert.equal(state.bookings[0].pricePerNight, null);
    assert.equal(state.bookings[0].totalPrice, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- ⑤ 화면 배선 --------------------------------------------------------------
test('화면 공용 모듈 — booking-price.js 를 카드판·오늘 일정·예약 목록이 함께 쓴다', () => {
  assert.match(html, /<script src="booking-price\.js\?v=/, 'index.html이 booking-price.js를 안 불러온다');
  // 카드판·오늘 일정보다 먼저 실려야 한다
  const iPrice = html.indexOf('booking-price.js');
  assert.ok(iPrice > 0 && iPrice < html.indexOf('room-card.js'), 'booking-price.js가 room-card.js보다 먼저');
  assert.ok(iPrice < html.indexOf('daily-view.js'), 'booking-price.js가 daily-view.js보다 먼저');
  assert.match(daily, /require\('\.\/booking-price\.js'\)/, 'daily-view가 booking-price를 쓴다');
  assert.match(card, /require\('\.\/booking-price\.js'\)/, 'room-card가 booking-price를 쓴다');
  assert.match(app, /StayOpsBookingPrice/, '예약 목록(app.js)이 booking-price를 쓴다');
  // 기본가를 직접 그리던 자리가 사라졌다
  assert.doesNotMatch(app, /BoardMeta\.dayusePriceOf\(b\) : b\.pricePerNight/, '예약 목록이 아직 기본가를 그린다');
  assert.doesNotMatch(daily, /B\.dayusePriceOf\(b\) : b\.pricePerNight\);\s*$/m);
});
