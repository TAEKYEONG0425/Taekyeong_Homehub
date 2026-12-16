// StayOps — 대실 기본 요금 30,000원 (태경 님 2026-12-13) 테스트. Run: npm test
//
//  "'오늘 일정'에서 숙박(디럭스 85,000·미니룸 45,000)은 요금이 나오는데 대실(502 정인경·503 백지환)
//   카드에는 요금이 빠져 있다. 대실 요금은 30,000원이야."
//
//  ※ 2026-12-16 태경 님 정정 — "예약 문자에 가격없으면 가격 적지마" · "싹 빼"
//     캘린더에서 들어온 예약은 금액을 **지어내지 않는다**. 대실 기본 30,000원도 마찬가지다.
//     기본가(디럭스 85,000 · 미니룸 45,000 · 대실 30,000)는 수기로 등록할 때(+ 예약 추가)
//     금액 칸에 채워 주는 값일 뿐, 캘린더 예약의 결제 금액이 아니다.
//
//  확인하는 것
//   ① 대실 기본 요금 상수는 30,000원 (수기 등록 모달의 기본값) — 서버(lib)·화면(board-meta) 두 곳이 같은 값.
//   ② 수기 예약은 요금이 비어 있으면 30,000원으로 채운다. 캘린더 유입 예약(calendar·ics)은 채우지 않는다.
//   ③ + 예약 추가 모달: 대실 30,000원 · 숙박은 상품 타입 기본가를 채우고, 금액 칸에서 고친 값이 저장에 우선한다.
//   ④ 호실 카드판은 사전 예약(채널) 금액을 그리지 않고 현금·카드만, 그것도 **확인된 금액만** 그린다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DP = require('../lib/dayuse-price');
const S = require('../lib/store');
const calsync = require('../lib/calsync');
const B = require('../public/board-meta.js');
const D = require('../public/daily-view.js');
const R = require('../public/room-card.js');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');

// ---- ① 대실 기본 요금 상수 -------------------------------------------------
test('대실 기본 요금은 30,000원 — 서버(lib)·화면(board-meta) 두 곳이 같은 값', () => {
  assert.equal(DP.DAYUSE_DEFAULT_PRICE, 30000);
  assert.equal(B.DAYUSE_DEFAULT_PRICE, 30000);
  assert.equal(DP.DAYUSE_DEFAULT_PRICE, B.DAYUSE_DEFAULT_PRICE, '서버와 화면의 기본가가 어긋남');
});

test('요금이 비어 있는 대실만 채운다 — 0 · null · undefined · 빈 문자열', () => {
  for (const price of [0, null, undefined, '', '   ', '0원']) {
    const b = { kind: 'dayuse', pricePerNight: price, totalPrice: 0 };
    DP.fillDayusePrice(b);
    assert.equal(b.pricePerNight, 30000, `pricePerNight=${JSON.stringify(price)}`);
    assert.equal(b.totalPrice, 30000, '결제 금액도 같은 값으로');
  }
});

test('이미 금액이 있는 대실은 그대로 둔다 (25,000 · 35,000 · 쉼표·원 표기)', () => {
  for (const [input, want] of [[25000, 25000], [35000, 35000], ['25,000', 25000], ['35000원', 35000]]) {
    const b = { kind: 'dayuse', pricePerNight: input, totalPrice: 0 };
    DP.fillDayusePrice(b);
    assert.equal(b.pricePerNight, input, '값이 바뀌면 안 됨');
    assert.equal(DP.toWon(b.pricePerNight), want);
  }
  const keep = { kind: 'dayuse', pricePerNight: 35000, totalPrice: 35000 };
  DP.fillDayusePrice(keep);
  assert.deepEqual({ p: keep.pricePerNight, t: keep.totalPrice }, { p: 35000, t: 35000 });
});

test('숙박(대실 아님)은 건드리지 않는다', () => {
  const b = { kind: 'stay', pricePerNight: null, totalPrice: 0 };
  DP.fillDayusePrice(b);
  assert.equal(b.pricePerNight, null);
  assert.equal(DP.dayusePriceOf({ kind: 'stay', pricePerNight: 85000 }), 85000);
  assert.equal(DP.dayusePriceOf({ kind: 'stay', pricePerNight: null }), 0, '숙박은 기본가를 지어내지 않는다');
});

// ---- ② 저장 데이터 보완 (lib/store.js normalize) ----------------------------
test('예전에 요금 없이 저장된 대실: 수기는 30,000원으로 채우고, 캘린더 유입은 비워 둔다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-dayuse-price-'));
  const file = path.join(dir, 'state.json');
  try {
    const st = S.defaultState();
    st.version = 7;
    st.bookings = [
      // 수기 등록 대실 — 요금이 비어 있으면 기본 30,000원(사장님이 금액 칸에 보는 값과 같다)
      { id: 'B0000', roomId: 'R501', typeId: 'DLX', channel: 'cash', guestName: '수기대실', checkIn: '2026-12-13', checkOut: '2026-12-13', pricePerNight: null, totalPrice: 0, status: 'confirmed', kind: 'dayuse', source: 'manual', timeRange: { startHour: 15, endHour: 20 } },
      // 502 정인경 — 요금 없이 캘린더에서 들어온 대실: 비워 둔다(지어내지 않는다)
      { id: 'B0001', roomId: 'R502', typeId: 'DLX', channel: 'nol', guestName: '정인경', checkIn: '2026-12-13', checkOut: '2026-12-13', pricePerNight: null, totalPrice: 0, status: 'confirmed', kind: 'dayuse', source: 'calendar' },
      // 503 백지환 — 채널에서 35,000원으로 들어온 대실(보존 대상)
      { id: 'B0002', roomId: 'R503', typeId: 'DLX', channel: 'yeogi', guestName: '백지환', checkIn: '2026-12-13', checkOut: '2026-12-13', pricePerNight: 35000, totalPrice: 0, status: 'confirmed', kind: 'dayuse', source: 'calendar' },
      // 숙박은 그대로
      { id: 'B0003', roomId: 'R501', typeId: 'DLX', channel: 'naver', guestName: '김숙박', checkIn: '2026-12-13', checkOut: '2026-12-14', pricePerNight: 85000, status: 'confirmed', kind: 'stay', source: 'calendar' },
    ];
    fs.writeFileSync(file, JSON.stringify(st));

    const { state } = S.loadState(file);
    const byId = Object.fromEntries(state.bookings.map(b => [b.id, b]));
    assert.equal(byId.B0000.pricePerNight, 30000, '수기 대실은 기본 30,000원');
    assert.equal(byId.B0000.totalPrice, 30000);
    assert.equal(byId.B0001.pricePerNight, null, '캘린더 유입 대실은 금액을 지어내지 않는다');
    assert.equal(byId.B0001.totalPrice, 0);
    assert.equal(byId.B0002.pricePerNight, 35000, '이미 있던 35,000원은 그대로');
    assert.equal(byId.B0003.pricePerNight, 85000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- ③ 캘린더 주기 동기화(calsync) ------------------------------------------
test('주기 동기화가 만드는 예약은 금액을 지어내지 않는다 — 대실·숙박 모두 비워 둔다', () => {
  const state = S.defaultState();
  state.bookings = [];
  const roomTypes = [{ id: 'DLX', name: '디럭스', basePrice: 85000 }, { id: 'MINI', name: '미니룸', basePrice: 45000 }];
  const rooms = [{ id: 'R502', number: '502', typeId: 'DLX' }, { id: 'R501', number: '501', typeId: 'DLX' }];
  const report = calsync.reconcile(state, {
    events: [
      { id: 'ev-dayuse', summary: '502대실-정인경(야) 15-20', start: '2026-12-13', end: '2026-12-13' },
      { id: 'ev-stay', summary: '501디럭스-김숙박(때)', start: '2026-12-13', end: '2026-12-14' },
    ],
    window: { from: '2026-12-01', to: '2026-12-31' },
    roomTypes, rooms, today: '2026-12-13',
  });
  const day = report.created.find(b => b.calendarEventId === 'ev-dayuse');
  const stay = report.created.find(b => b.calendarEventId === 'ev-stay');
  assert.ok(day && stay, '두 예약이 만들어져야 함');
  assert.equal(day.kind, 'dayuse');
  assert.equal(day.pricePerNight, null, '대실 30,000원도 지어내지 않는다');
  assert.equal(day.totalPrice, 0);
  assert.equal(stay.pricePerNight, null, '숙박 85,000원도 지어내지 않는다');
  assert.equal(stay.totalPrice, 0);
});

// ---- ④ 화면 표시 -------------------------------------------------------------
test("'오늘 일정': 수기로 넣은 금액만 그리고, 캘린더 유입 기본가는 그리지 않는다", () => {
  const rooms = [{ id: 'R502', number: '502', typeId: 'DLX' }];
  // 수기 등록 대실 — 금액 칸을 비우면 서버가 기본 30,000원으로 저장한다(모달 안내와 같은 값).
  //   그래서 화면이 지어낼 기본가는 없다 — 저장된 금액이 없으면 금액을 그리지 않는다.
  const day = { id: 'D1', roomId: 'R502', typeId: 'DLX', channel: 'cash', guestName: '정인경', checkIn: '2026-12-13', checkOut: '2026-12-13', kind: 'dayuse', pricePerNight: null, status: 'confirmed', source: 'manual' };
  assert.equal(D.rowOf(day, '2026-12-13', { rooms, types: [] }).priceText, '');
  // 실제 금액이 있으면 그 금액
  const row2 = D.rowOf({ ...day, pricePerNight: 25000 }, '2026-12-13', { rooms, types: [] });
  assert.equal(row2.priceText, '25,000원');
  // 캘린더 유입 예약은 서버가 채워 둔 기본가(85,000·30,000)를 그리지 않는다
  const calDay = D.rowOf({ ...day, source: 'calendar', pricePerNight: 30000 }, '2026-12-13', { rooms, types: [] });
  assert.equal(calDay.priceText, '', '캘린더 유입 대실 — 기본가를 그리지 않는다');
  const calStay = D.rowOf({ id: 'S1', roomId: 'R501', typeId: 'DLX', channel: 'naver', guestName: '김숙박', checkIn: '2026-12-13', checkOut: '2026-12-14', kind: 'stay', pricePerNight: 85000, status: 'confirmed', source: 'calendar' }, '2026-12-13', { rooms: [{ id: 'R501', number: '501', typeId: 'DLX' }], types: [] });
  assert.equal(calStay.priceText, '', '캘린더 유입 숙박 — 85,000원을 그리지 않는다');
  // 수기 숙박은 예전 그대로
  const stay = D.rowOf({ id: 'S2', roomId: 'R501', typeId: 'DLX', channel: 'naver', guestName: '김숙박', checkIn: '2026-12-13', checkOut: '2026-12-14', kind: 'stay', pricePerNight: 85000, status: 'confirmed', source: 'manual' }, '2026-12-13', { rooms: [{ id: 'R501', number: '501', typeId: 'DLX' }], types: [] });
  assert.equal(stay.priceText, '1박 85,000원');
});

test('호실 카드판: 사전 예약(채널) 대실은 금액을 그리지 않고, 현금·카드는 그린다', () => {
  // 사전 예약 — 야놀자 대실 30,000원 → 카드에는 이름만
  const booked = R.guestNameWithAmount({ channel: 'nol', guestName: '정인경', pricePerNight: 30000, totalPrice: 30000 });
  assert.equal(booked.amountText, '', '사전 예약 금액은 호실 카드판에 그리지 않는다');
  assert.equal(booked.name, '정인경');
  // 현장 결제(현금·카드) — 금액을 그대로 보여 준다
  assert.equal(R.guestNameWithAmount({ channel: 'cash', guestName: '정인경', pricePerNight: 30000, totalPrice: 30000 }).amountText, '30,000원');
  assert.equal(R.guestNameWithAmount({ channel: 'card', guestName: '백지환', pricePerNight: 35000, totalPrice: 35000 }).amountText, '35,000원');
  // 숙박 사전 예약도 마찬가지
  assert.equal(R.guestNameWithAmount({ channel: 'naver', guestName: '김숙박', pricePerNight: 85000, totalPrice: 85000 }).amountText, '');
});

// ---- ⑤ + 예약 추가 모달 (화면 배선) ----------------------------------------
test('+ 예약 추가: 대실도 금액 칸을 쓴다(30,000원 기본) — 예전처럼 비활성·미정이 아니다', () => {
  assert.doesNotMatch(app, /대실은 요금 미정/, '예전 "요금 미정" 안내가 남아 있음');
  assert.doesNotMatch(app, /price\.disabled = true/, '대실에서 금액 칸을 잠그면 안 됨');
  assert.match(app, /price\.disabled = false/, '금액 칸은 늘 직접 고칠 수 있어야 함');
  // 금액 칸 이름도 대실에서는 '대실 요금'
  assert.match(app, /label\.textContent = isDayuse \? '대실 요금' : '1박 요금'/);
  assert.match(html, /id="fPriceLabel"/);
});

test('+ 예약 추가: 대실 30,000원 · 숙박 디럭스 85,000 / 미니룸 45,000 기본가를 채운다', () => {
  // 대실 기본가 — 서버 dayusePrice → board-meta 상수
  assert.match(app, /function dayuseBasePrice\(\)/, '대실 기본가 함수가 없음');
  assert.match(app, /BoardMeta\.DAYUSE_DEFAULT_PRICE/, '화면 기본가 상수(board-meta)를 안 씀');
  // 숙박은 상품 타입 기본가(서버 /api/rooms 의 basePrice) — 요일표(50,000·65,000·90,000) 대신
  assert.match(app, /function typeBasePrice\(typeId\)/, '타입 기본가 함수가 없음');
  assert.match(app, /function addDefaultPrice\(typeId, isDayuse\)/);
  assert.doesNotMatch(app, /WEEKDAY_RATES/, '요일표 기본가가 남아 있음');
  assert.match(app, /if \(fill && fallback > 0\) price\.value = wonText\(fallback\)/);
});

test('+ 예약 추가: 사용자가 고친 금액을 지키고(덮어쓰지 않음), 그 값을 저장한다', () => {
  // 금액 칸을 손대면 addPriceTouched=true — 타입·날짜 변경 시 다시 채우지 않는다
  assert.match(app, /let addPriceTouched = false;/);
  assert.match(app, /const fill = force \|\| !addPriceTouched \|\| empty;/);
  assert.match(app, /addPriceTouched = true;/, '직접 고친 것을 표시하지 않음');
  // 모달을 새로 열면 초기화 후 기본가로 채운다
  assert.match(app, /addPriceTouched = false;\n\s*syncAddPrice\(true\);/);
  // 저장: 입력한 금액을 그대로 보낸다(대실도 포함, 비우면 null → 서버 기본 30,000원)
  assert.match(app, /pricePerNight: typedPrice > 0 \? typedPrice : null/);
});

// ---- ⑥ 서버 API -------------------------------------------------------------
const PORT = 3551;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-dayuse-price-api-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 시작 중 */ }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
before(async () => {
  proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_CAL_WEBHOOK_URL: '', STAYOPS_CAL_WEBHOOK_SECRET: '' },
    stdio: 'pipe',
  });
  await waitUp();
});
after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); proc = null; }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

test('API: 대실을 요금 없이 추가하면 30,000원으로 저장한다', async () => {
  const r = await fetch(BASE + '/api/bookings', json({
    kind: 'dayuse', channel: 'nol', guestName: '정인경', checkIn: '2027-05-01', checkOut: '2027-05-01',
    timeRange: { startHour: 15, endHour: 20 },
  }));
  const b = await r.json();
  assert.equal(r.status, 201, JSON.stringify(b));
  assert.equal(b.pricePerNight, 30000);
  assert.equal(b.totalPrice, 30000);
});

test('API: 대실에 손님이 넣은 다른 금액(25,000원)은 그대로 저장한다', async () => {
  const r = await fetch(BASE + '/api/bookings', json({
    kind: 'dayuse', channel: 'cash', guestName: '백지환', checkIn: '2027-05-02', checkOut: '2027-05-02',
    pricePerNight: 25000, timeRange: { startHour: 14, endHour: 19 },
  }));
  const b = await r.json();
  assert.equal(r.status, 201, JSON.stringify(b));
  assert.equal(b.pricePerNight, 25000);
  assert.equal(b.totalPrice, 25000);
});

test('API: 숙박은 상품 타입 기본가(디럭스 85,000 · 미니룸 45,000) — 넣은 금액이 있으면 그 값', async () => {
  const dlx = await (await fetch(BASE + '/api/bookings', json({
    typeId: 'DLX', kind: 'stay', channel: 'naver', guestName: '김디럭스', checkIn: '2027-05-03', checkOut: '2027-05-04',
  }))).json();
  assert.equal(dlx.pricePerNight, 85000);
  const mini = await (await fetch(BASE + '/api/bookings', json({
    typeId: 'MINI', kind: 'stay', channel: 'yeogi', guestName: '김미니', checkIn: '2027-05-03', checkOut: '2027-05-04',
  }))).json();
  assert.equal(mini.pricePerNight, 45000);
  const typed = await (await fetch(BASE + '/api/bookings', json({
    typeId: 'DLX', kind: 'stay', channel: 'cash', guestName: '김 현장', checkIn: '2027-05-04', checkOut: '2027-05-05', pricePerNight: 70000,
  }))).json();
  assert.equal(typed.pricePerNight, 70000, '직접 넣은 금액 우선');
});

test('API: 캘린더 가져오기(/api/import/calendar)는 금액을 지어내지 않는다', async () => {
  const r = await fetch(BASE + '/api/import/calendar', json({
    events: [{ id: 'imp-dayuse-1', title: '503대실-백지환(때) 15-20', start: '2027-05-10', end: '2027-05-10' }],
  }));
  const body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  const made = (body.bookings || []).find(b => b.calendarEventId === 'imp-dayuse-1');
  assert.ok(made, '대실 예약이 만들어져야 함');
  assert.equal(made.kind, 'dayuse');
  assert.equal(made.pricePerNight, null, '제목에 금액이 없으면 비워 둔다');
  assert.equal(made.totalPrice, 0);
});

test('API: /api/rooms 가 대실 기본가(dayusePrice 30,000)를 함께 내려준다', async () => {
  const body = await (await fetch(BASE + '/api/rooms')).json();
  assert.equal(body.dayusePrice, 30000);
  assert.equal(body.roomTypes.find(t => t.id === 'DLX').basePrice, 85000);
  assert.equal(body.roomTypes.find(t => t.id === 'MINI').basePrice, 45000);
});
