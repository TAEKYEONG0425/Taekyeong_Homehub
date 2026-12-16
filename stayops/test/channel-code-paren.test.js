// StayOps — 캘린더 제목의 '괄호 채널 코드 우선' 파싱 + 기존 state.json 보정 테스트.
// Run: npm test
//
// 태경님 요청(2026-12-15):
//  - 실화면 12/25 에서
//      "301디럭스-심지윤(야)도 21시" → 현금(정답 야놀자)
//      "305디럭스-이혜린(때)차21시" → 현금(정답 여기어때)
//      "306디럭스-황수빈(야)도21시" → 현금(정답 야놀자)
//    로 채널이 잘못 나오고, 고쳐도 다시 현금이 됐다.
//  - 원인: 예전 파서가 '(야)도 21시'처럼 채널 코드 뒤에 시간·메모가 붙은 꼬리를
//    이름 하나로 통째로 삼켜 코드를 못 찾고, 코드가 없으니 '현금'으로 적었다.
//  - 그래서 이름 바로 뒤 첫 번째 채널 괄호를 먼저 떼어 내고, 남은 글자에서 도/차·시간대만
//    읽는다(나머지는 메모). 이미 현금·카드로 저장된 예약도 제목의 코드로 바로잡는다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseCalendarTitle } = require('../lib/calendar');
const { defaultState } = require('../lib/store');

const PORT = 3571;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-cal-code-paren-1234';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-cal-codeparen-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

// 실제 서버(state.json)에서 확인한 오분류 예약들 + 손대면 안 되는 예약들.
function seedState() {
  const seed = defaultState();
  seed.version = 8; // 구버전(=수정 전) state
  seed.bookings = [
    // ① 이미 '현금'으로 잘못 저장된 캘린더 예약 — 제목의 괄호 코드로 바로잡아야 한다.
    { id: 'B0001', roomId: 'R301', typeId: 'DLX', channel: 'cash', guestName: '심지윤(야)도 21시', checkIn: '2027-05-01', checkOut: '2027-05-02', pricePerNight: 85000, status: 'confirmed', source: 'calendar', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: 'ev-sim', calendarTitle: '301디럭스-심지윤(야)도 21시' },
    { id: 'B0002', roomId: 'R305', typeId: 'DLX', channel: 'cash', guestName: '이혜린(때)차21시', checkIn: '2027-05-01', checkOut: '2027-05-02', pricePerNight: 85000, status: 'confirmed', source: 'calendar', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: 'ev-lee', calendarTitle: '305디럭스-이혜린(때)차21시' },
    { id: 'B0003', roomId: 'R306', typeId: 'DLX', channel: 'cash', guestName: '황수빈(야)도21시', checkIn: '2027-05-01', checkOut: '2027-05-02', pricePerNight: 85000, status: 'confirmed', source: 'calendar', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: 'ev-hwang', calendarTitle: '306디럭스-황수빈(야)도21시' },
    // ② 결제 메모가 '카드'라 카드로 잘못 저장된 건 — 채널은 여기어때.
    { id: 'B0004', roomId: 'R502', typeId: 'DLX', channel: 'card', guestName: '이다영(때)도 3시간연장 카드2,0결재완료', checkIn: '2027-05-02', checkOut: '2027-05-03', pricePerNight: 85000, status: 'confirmed', source: 'calendar', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: 'ev-lee2', calendarTitle: '502디럭스-이다영(때)도 3시간연장 카드2,0결재완료' },
    // ③ 그대로 둬야 하는 예약 — 현장 결제(현)·카드(카), 수기 예약, 제목 없는 예약.
    { id: 'B0005', roomId: 'R307', typeId: 'DLX', channel: 'cash', guestName: '현장손님(현)도', checkIn: '2027-05-02', checkOut: '2027-05-03', pricePerNight: 85000, status: 'confirmed', source: 'calendar', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: 'ev-cash', calendarTitle: '307디럭스-현장손님(현)도' },
    { id: 'B0006', roomId: 'R308', typeId: 'DLX', channel: 'cash', guestName: '전화손님', checkIn: '2027-05-03', checkOut: '2027-05-04', pricePerNight: 85000, status: 'confirmed', source: 'manual', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
    { id: 'B0007', roomId: 'R309', typeId: 'DLX', channel: 'card', guestName: '카드손님', checkIn: '2027-05-03', checkOut: '2027-05-04', pricePerNight: 85000, status: 'confirmed', source: 'manual', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: null, calendarTitle: null },
    // ④ 캘린더에서 온 예약인데 이미 맞게 저장된 건 — 그대로.
    { id: 'B0008', roomId: 'R501', typeId: 'DLX', channel: 'agoda', guestName: 'Aoi Nakata(아)도(일본사람청소x)', checkIn: '2027-05-04', checkOut: '2027-05-05', pricePerNight: 85000, status: 'confirmed', source: 'calendar', kind: 'stay', assignment: 'assigned', transport: null, timeRange: null, calendarEventId: 'ev-aoi', calendarTitle: '501디럭스-Aoi Nakata(아)도(일본사람청소x)' },
  ];
  fs.writeFileSync(STATE_FILE, JSON.stringify(seed, null, 2) + '\n');
}

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 아직 */ }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}

before(async () => {
  seedState();
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_BRIDGE_TOKEN: TOKEN, STAYOPS_CAL_WEBHOOK_DISABLED: '1' },
    stdio: 'pipe',
  });
  await waitUp();
});
after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function api(p, opts = {}) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const bookingById = async (id) => (await api('/api/bookings')).body.find(b => b.id === id);

// ---- 1) 파서: 채널 코드 뒤에 시간·메모가 붙는 실제 제목 ----
test('파서: 괄호 채널 코드 뒤에 시간·메모가 붙어도 채널을 정확히 읽는다', () => {
  const a = parseCalendarTitle('301디럭스-심지윤(야)도 21시');
  assert.equal(a.channel, 'nol', "'(야)' = 야놀자");
  assert.equal(a.guestName, '심지윤');
  assert.equal(a.transport, 'walk');
  assert.equal(a.typeId, 'DLX');
  assert.equal(a.roomNumber, '301');
  assert.equal(a.timeRange, null, "'21시'는 시간대가 아니라 메모");

  const b = parseCalendarTitle('305디럭스-이혜린(때)차21시');
  assert.equal(b.channel, 'yeogi');
  assert.equal(b.guestName, '이혜린');
  assert.equal(b.transport, 'car');

  const c = parseCalendarTitle('306디럭스-황수빈(야)도21시');
  assert.equal(c.channel, 'nol');
  assert.equal(c.guestName, '황수빈');
  assert.equal(c.transport, 'walk');

  // 같은 꼬리 변형들 — (야)도21시 · (야)차21시 · (때)도21시 · (꿀)도 14-19(메모)
  assert.equal(parseCalendarTitle('308디럭스-이수정(야)도21시').channel, 'nol');
  assert.equal(parseCalendarTitle('302디럭스-송민수(야)차21시').channel, 'nol');
  assert.equal(parseCalendarTitle('306디럭스-김영남(때)도21시').channel, 'yeogi');
  assert.equal(parseCalendarTitle('505디럭스-전호영(야)차21시').channel, 'nol');
  const d = parseCalendarTitle('505대실-곽승준(꿀)도 14-19(대실줄방  506 507)');
  assert.equal(d.channel, 'kkulstay');
  assert.equal(d.guestName, '곽승준');
  assert.deepEqual(d.timeRange, { startHour: 14, endHour: 19 });
});

test('파서: 괄호 뒤 시간대는 시간으로, 나머지 글자는 메모로 읽는다', () => {
  const a = parseCalendarTitle('501대실-배보람(때)도 18:30-23:30(501대실줄방)');
  assert.equal(a.channel, 'yeogi');
  assert.equal(a.guestName, '배보람');
  assert.deepEqual(a.timeRange, { startHour: 18, endHour: 23, startMin: 30, endMin: 30 });
  assert.equal(a.kind, 'dayuse');

  const b = parseCalendarTitle('307대실-김민석(때)차 12:30-17:30 (306대실방사람있음)');
  assert.equal(b.channel, 'yeogi');
  assert.equal(b.guestName, '김민석');
  assert.deepEqual(b.timeRange, { startHour: 12, endHour: 17, startMin: 30, endMin: 30 });

  // '15시30-20시30' · '21-26' 도 시간대로 읽는다.
  const c = parseCalendarTitle('302대실-ㄱㅈㄱ(때)15시30-20시30');
  assert.equal(c.channel, 'yeogi');
  assert.deepEqual(c.timeRange, { startHour: 15, endHour: 20, startMin: 30, endMin: 30 });
  const d = parseCalendarTitle('305대실-강민재(때)21-26 숙박변경');
  assert.equal(d.channel, 'yeogi');
  assert.deepEqual(d.timeRange, { startHour: 21, endHour: 26 });
});

test('파서: 이름 뒤 첫 채널 괄호가 채널 — 뒤에 결제 메모 괄호가 또 있어도 흔들리지 않는다', () => {
  // 실제 제목: 여기어때 예약인데 연장 결제만 현금(3257?)으로 적힌 건
  const a = parseCalendarTitle('505미니-차유미(때)차 3257. 미리주(현)차');
  assert.equal(a.channel, 'yeogi');
  assert.equal(a.guestName, '차유미');
  // 메모 괄호는 채널로 보지 않는다
  assert.equal(parseCalendarTitle('303디럭스-Aoi Nakata(아)도(일본사람청소x)').channel, 'agoda');
  assert.equal(parseCalendarTitle('305디럭스-이진원(야)도(1인추가)').channel, 'nol');
  assert.equal(parseCalendarTitle('306디럭스-김지호(때)차(결혼한다고)').channel, 'yeogi');
});

test('파서: 괄호 안에 채널 이름을 적은 제목(야놀)도 읽는다', () => {
  const a = parseCalendarTitle('501대실-현카3,5만 김기섭(야놀)');
  assert.equal(a.channel, 'nol');
  // 괄호 안이 채널이 아니면(전화번호·시간·메모) 채널로 보지 않는다
  assert.equal(parseCalendarTitle('507디럭스-최우혁(3809-7252)카드5.5만').channel, 'card');
  assert.equal(parseCalendarTitle('307대실-장재준(15시30-22시30)').channel, 'cash');
});

test('파서: 채널 괄호가 없는 제목은 예전 규칙 그대로 (카드/현금)', () => {
  const a = parseCalendarTitle('303디럭스-카드5만');
  assert.equal(a.channel, 'card');
  assert.equal(a.guestName, '카드5만');
  assert.equal(parseCalendarTitle('303디럭스-김손님').channel, 'cash');
  const b = parseCalendarTitle('307대실-전혜수 15-20');
  assert.equal(b.channel, 'cash');
  assert.equal(b.guestName, '전혜수');
  assert.deepEqual(b.timeRange, { startHour: 15, endHour: 20 });
  // (현)·(카)는 지금도 현금·카드
  assert.equal(parseCalendarTitle('508디럭스-박미래(현)도').channel, 'cash');
  assert.equal(parseCalendarTitle('302디럭스-카드손님(카)').channel, 'card');
});

// ---- 2) 기존 state.json 보정 (서버 기동 시) ----
test('로드: 이미 현금/카드로 잘못 저장된 캘린더 예약이 제목의 코드로 바로잡힌다', async () => {
  const list = (await api('/api/bookings')).body;
  const byId = Object.fromEntries(list.map(b => [b.id, b]));
  assert.equal(byId.B0001.channel, 'nol', '심지윤(야) → 야놀자');
  assert.equal(byId.B0002.channel, 'yeogi', '이혜린(때) → 여기어때');
  assert.equal(byId.B0003.channel, 'nol', '황수빈(야) → 야놀자');
  assert.equal(byId.B0004.channel, 'yeogi', "'카드2,0결재완료'는 결제 메모 — 채널은 여기어때");
  // 손대면 안 되는 건 그대로
  assert.equal(byId.B0005.channel, 'cash', '(현)은 현장 결제');
  assert.equal(byId.B0006.channel, 'cash', '수기 예약은 그대로');
  assert.equal(byId.B0007.channel, 'card', '수기 예약은 그대로');
  assert.equal(byId.B0008.channel, 'agoda', '이미 맞는 건 그대로');
  // 파일에도 바로 저장된다(다음 기동 때 다시 계산하지 않게)
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.equal(saved.version, 10);
  const savedById = Object.fromEntries(saved.bookings.map(b => [b.id, b]));
  assert.equal(savedById.B0001.channel, 'nol');
  assert.equal(savedById.B0003.channel, 'nol');
  assert.equal(savedById.B0001.channelFixedFrom, 'cash', '무엇에서 고쳤는지 남긴다');
});

// ---- 3) 캘린더 동기화: 제목이 같아도 틀린 채널은 제목 기준으로 고친다 ----
test('동기화: 같은 제목의 일정을 다시 받아도 채널이 흔들리지 않고, 새 일정도 코드대로 들어온다', async () => {
  const before2 = await bookingById('B0002');
  assert.equal(before2.channel, 'yeogi');
  const syncBody = {
    window: { from: '2027-05-01', to: '2027-06-01' },
    events: [
      { id: 'ev-lee', summary: '305디럭스-이혜린(때)차21시', start: { date: '2027-05-01' }, end: { date: '2027-05-02' }, status: 'confirmed' },
      { id: 'ev-new', summary: '306디럭스-황수빈(야)도21시', start: { date: '2027-05-01' }, end: { date: '2027-05-02' }, status: 'confirmed' },
      { id: 'ev-day', summary: '307대실-김민석(때)차 12:30-17:30 (306대실방사람있음)', start: { date: '2027-05-05' }, end: { date: '2027-05-05' }, status: 'confirmed' },
    ],
  };
  const r = await api('/api/calendar/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-stayops-bridge': TOKEN },
    body: JSON.stringify(syncBody),
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // 새로 들어온 일정도 채널이 야놀자/여기어때로 생성된다.
  const created = (await api('/api/bookings')).body.filter(b => b.source === 'calendar' && b.calendarEventId === 'ev-day');
  assert.equal(created.length, 1);
  assert.equal(created[0].channel, 'yeogi', '김민석(때) → 여기어때');
  assert.equal(created[0].guestName, '김민석');
  assert.equal(created[0].kind, 'dayuse');
  assert.deepEqual(created[0].timeRange, { startHour: 12, endHour: 17, startMin: 30, endMin: 30 });
  // 이미 있는 예약은 채널이 흔들리지 않는다.
  assert.equal((await bookingById('B0002')).channel, 'yeogi');
});

// ---- 4) 동기화(reconcile) 자체도 틀린 채널을 제목 기준으로 고친다 ----
test('동기화: 저장된 채널이 현금으로 남아 있어도 제목이 (때)·(야)면 그 채널로 고친다', () => {
  const { reconcile } = require('../lib/calsync');
  const state = {
    version: 9, nextBooking: 2,
    rooms: [{ id: 'R305', number: '305', typeId: 'DLX' }],
    roomTypes: [{ id: 'DLX', basePrice: 85000 }, { id: 'MINI', basePrice: 45000 }],
    bookings: [{
      id: 'B0001', roomId: 'R305', typeId: 'DLX', channel: 'cash', guestName: '이혜린(때)차21시',
      checkIn: '2027-05-01', checkOut: '2027-05-02', status: 'confirmed', source: 'calendar', kind: 'stay',
      assignment: 'assigned', calendarEventId: 'ev-lee', calendarTitle: '305디럭스-이혜린(때)차21시',
    }],
  };
  const report = reconcile(state, {
    events: [{ id: 'ev-lee', summary: '305디럭스-이혜린(때)차21시', start: { date: '2027-05-01' }, end: { date: '2027-05-02' }, status: 'confirmed' }],
    window: { from: '2027-05-01', to: '2027-06-01' },
    now: new Date('2027-05-01T01:00:00Z'),
  });
  assert.equal(report.updated.length, 1, JSON.stringify(report));
  assert.deepEqual(report.updated[0].changes, ['channel', 'guestName', 'transport'], '채널·이름·이동수단을 제목 기준으로 고침');
  assert.equal(state.bookings[0].channel, 'yeogi');
  assert.equal(state.bookings[0].guestName, '이혜린');
  assert.equal(state.bookings[0].transport, 'car');
});

// ---- 4) 예약 수정·호실 이동에도 제목 코드와 채널이 유지된다 ----
test('호실 배정: 제목의 채널 코드와 메모가 그대로 남고 채널도 유지된다', async () => {
  // B0001(301호 심지윤(야)도 21시)을 302호로 옮긴다.
  const r = await api('/api/bookings/B0001/assign-room', json({ roomId: 'R302' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = await bookingById('B0001');
  assert.equal(after.roomId, 'R302');
  assert.equal(after.channel, 'nol', '호실을 옮겨도 채널은 야놀자');
  assert.equal(after.calendarTitle, '302디럭스-심지윤(야)도 21시', '호실만 바뀌고 코드·메모는 그대로');
  // 다시 읽어도 같은 채널이다(제목·채널 일관성).
  assert.equal(parseCalendarTitle(after.calendarTitle).channel, 'nol');
});

test('예약 수정(PATCH): 상태만 바꿔도 채널·제목은 그대로다', async () => {
  const r = await api('/api/bookings/B0003', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'confirmed', guestName: '황수빈' }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.channel, 'nol');
  const saved = await bookingById('B0003');
  assert.equal(saved.channel, 'nol');
  assert.equal(parseCalendarTitle(saved.calendarTitle || '306디럭스-황수빈(야)도21시').channel, 'nol');
});
