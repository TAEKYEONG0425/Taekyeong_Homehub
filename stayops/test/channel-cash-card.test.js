// StayOps — '직접/전화'(manual) 채널 폐지 → 카드·현금 통일 테스트. Run: npm test
//
// 태경님 요청(2026-12-12):
//  - 캘린더 파서: (야)·(때)·(아)·(꿀)·(네) 같은 채널 표기가 없는 예약은
//    제목/이름에 '카드'가 있으면 카드(card), 그 외 현장·전화 예약은 현금(cash).
//  - 이미 state.json에 'manual'/'direct'로 저장된 예약도 로드할 때 카드/현금으로 자동 정규화.
//    (예: '최우혁(3809-7252)카드5.5만' → card)
//  - 범례·채널 목록·+ 예약 추가 모달에서 '직접/전화'가 사라지고 현금·카드만 남는다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseCalendarTitle, buildCalendarTitle, channelFromText } = require('../lib/calendar');
const { defaultState } = require('../lib/store');

const PORT = 3521;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-channel-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

// 구버전 state.json — '직접/전화'(manual)·'direct' 채널이 섞여 있다.
function seedLegacyState() {
  const seed = defaultState();
  seed.version = 6;
  seed.bookings = [
    { id: 'B0001', roomId: 'R301', typeId: 'DLX', channel: 'manual', guestName: '최우혁(3809-7252)카드5.5만', checkIn: '2027-09-01', checkOut: '2027-09-02', pricePerNight: 85000, status: 'confirmed', source: 'calendar', kind: 'stay', assignment: 'assigned', calendarTitle: '301디럭스-최우혁(3809-7252)카드5.5만' },
    { id: 'B0002', roomId: 'R302', typeId: 'DLX', channel: 'manual', guestName: '현금손님', checkIn: '2027-09-01', checkOut: '2027-09-02', pricePerNight: 85000, status: 'confirmed', source: 'calendar', kind: 'stay', assignment: 'assigned', calendarTitle: '302디럭스-현금손님(현)' },
    { id: 'B0003', roomId: 'R303', typeId: 'DLX', channel: 'direct', guestName: '전화카드손님', checkIn: '2027-09-02', checkOut: '2027-09-03', pricePerNight: 85000, status: 'confirmed', source: 'manual', kind: 'stay', assignment: 'assigned', calendarTitle: null },
    { id: 'B0004', roomId: 'R305', typeId: 'DLX', channel: 'yeogi', guestName: '야기손님', checkIn: '2027-09-02', checkOut: '2027-09-03', pricePerNight: 85000, status: 'confirmed', source: 'calendar', kind: 'stay', assignment: 'assigned', calendarTitle: '305디럭스-야기손님(때)' },
  ];
  fs.writeFileSync(STATE_FILE, JSON.stringify(seed, null, 2) + '\n');
}

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 아직 */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}

before(async () => {
  seedLegacyState();
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_CAL_WEBHOOK_DISABLED: '1' },
    stdio: 'pipe',
  });
  await waitUp();
});
after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const bookingById = async (id) => (await api('/api/bookings')).body.find(b => b.id === id);

// ---- 1) 파서: 채널 표기 없음 → 카드 / 현금 ----
test('파서: 채널 표기가 없으면 제목에 "카드"가 있을 때만 카드, 나머지는 현금', () => {
  assert.equal(parseCalendarTitle('301디럭스-최우혁(3809-7252)카드5.5만').channel, 'card');
  assert.equal(parseCalendarTitle('303디럭스-카드5만').channel, 'card');
  assert.equal(parseCalendarTitle('303디럭스-김손님').channel, 'cash');
  assert.equal(parseCalendarTitle('307대실-전혜수 15-20').channel, 'cash');
  // 괄호 채널 표기가 있으면 그 채널이 우선 (카드라는 글자가 있어도)
  assert.equal(parseCalendarTitle('306디럭스-카드손님(때)도').channel, 'yeogi');
  // (현)=현금, (카)=카드
  assert.equal(parseCalendarTitle('302디럭스-현금손님(현)').channel, 'cash');
  assert.equal(parseCalendarTitle('302디럭스-카드손님(카)').channel, 'card');
  // 예전 'manual'은 더 이상 나오지 않는다
  for (const title of ['301디럭스-김', '301디럭스-카드', '미니-윤승주', '디럭스-정효진']) {
    assert.notEqual(parseCalendarTitle(title).channel, 'manual', title);
  }
  assert.equal(channelFromText('카드 5.5만'), 'card');
  assert.equal(channelFromText('현금 5만'), 'cash');
  assert.equal(channelFromText(null), 'cash');
});

test('제목 생성: 현금은 (현), 카드가 (카) — 옛 manual은 (현)으로 적힌다', () => {
  assert.equal(buildCalendarTitle({ roomNumber: '301', typeId: 'DLX', guestName: '김', channel: 'cash' }), '301디럭스-김(현)');
  assert.equal(buildCalendarTitle({ roomNumber: '301', typeId: 'DLX', guestName: '김', channel: 'card' }), '301디럭스-김(카)');
  assert.equal(buildCalendarTitle({ roomNumber: '301', typeId: 'DLX', guestName: '김', channel: 'manual' }), '301디럭스-김(현)');
});

// ---- 2) 기존 state.json 정규화 ----
test('로드: 이미 manual/direct로 저장된 예약이 제목·이름을 보고 card/cash로 바뀐다', async () => {
  const list = (await api('/api/bookings')).body;
  const byId = Object.fromEntries(list.map(b => [b.id, b]));
  assert.equal(byId.B0001.channel, 'card', "'카드'가 이름에 있으므로 카드");
  assert.equal(byId.B0002.channel, 'cash');
  assert.equal(byId.B0003.channel, 'card', "'카드'가 이름에 있으므로 카드");
  assert.equal(byId.B0004.channel, 'yeogi', '실제 OTA 채널은 그대로');
  // state.json 파일에도 바로 반영된다(다음 기동 때 다시 계산하지 않게)
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  // v8(대실 기본 요금)·v9(괄호 채널 코드 보정)·v10(대실 줄 방) 마이그레이션까지 반영
  assert.equal(saved.version, 10);
  for (const b of saved.bookings) {
    assert.ok(['naver', 'yeogi', 'nol', 'kkulstay', 'agoda', 'google', 'cash', 'card'].includes(b.channel), `${b.id} ${b.channel}`);
  }
  assert.equal(saved.bookings.find(b => b.id === 'B0001').channel, 'card');
});

// ---- 3) 채널 목록: 직접/전화가 없다 ----
test('채널 목록: 직접/전화(manual)가 없고 현금·카드는 회색 #6B7280', async () => {
  const { status, body } = await api('/api/channels');
  assert.equal(status, 200);
  const ids = body.map(c => c.id);
  assert.ok(!ids.includes('manual'), 'manual 채널이 남아 있음');
  assert.ok(!ids.includes('direct'), 'direct 채널이 남아 있음');
  assert.deepEqual(ids, ['naver', 'yeogi', 'nol', 'kkulstay', 'agoda', 'google', 'cash', 'card']);
  const cash = body.find(c => c.id === 'cash');
  const card = body.find(c => c.id === 'card');
  assert.equal(cash.name, '현금');
  assert.equal(card.name, '카드');
  assert.equal(cash.color, '#6B7280');
  assert.equal(card.color, '#6B7280');
  // 이름에 '직접'이 붙은 채널도 없다
  assert.equal(body.some(c => String(c.name).includes('직접')), false);
});

// ---- 4) POST /api/bookings ----
test('예약 추가: channel=manual이어도 이름/제목에 따라 카드 또는 현금으로 저장된다', async () => {
  const card = await api('/api/bookings', json({
    roomId: 'R306', typeId: 'DLX', channel: 'manual', guestName: '카드손님',
    checkIn: '2027-09-05', checkOut: '2027-09-06',
  }));
  assert.equal(card.status, 201, JSON.stringify(card.body));
  assert.equal(card.body.channel, 'card');
  assert.equal(card.body.calendarTitle, '306디럭스-카드손님(카)');
  const cash = await api('/api/bookings', json({
    roomId: 'R307', typeId: 'DLX', channel: 'manual', guestName: '현장손님',
    checkIn: '2027-09-05', checkOut: '2027-09-06',
  }));
  assert.equal(cash.body.channel, 'cash');
  // 채널을 아예 안 보내도 현금/카드로 정리된다
  const none = await api('/api/bookings', json({
    roomId: 'R308', typeId: 'DLX', guestName: '무채널카드',
    checkIn: '2027-09-06', checkOut: '2027-09-07',
  }));
  assert.equal(none.body.channel, 'card');
  assert.equal((await bookingById(none.body.id)).channel, 'card');
  // OTA 채널은 그대로
  const ota = await api('/api/bookings', json({
    roomId: 'R309', typeId: 'MINI', channel: 'naver', guestName: '네이버손님',
    checkIn: '2027-09-06', checkOut: '2027-09-07',
  }));
  assert.equal(ota.body.channel, 'naver');
});

// ---- 5) 화면 배선: 범례·모달에 직접/전화가 없다 ----
test('화면: 범례·채널 필터·+ 예약 추가 모달은 서버 채널 목록에서 직접/전화 없이 그린다', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  // 범례·필터는 현금·카드만 남기고 google만 뺀다(직접 걸러내는 예전 코드가 없다)
  assert.match(app, /const visibleChannels = channels\.filter\(c => c\.id !== 'google'\)/);
  assert.doesNotMatch(app, /legacyManualUsed/);
  assert.doesNotMatch(app, /manual: '직접'/);
  assert.doesNotMatch(app, /manual: 'ch-direct'/);
  // 배지 클래스 표에 manual이 없다
  assert.doesNotMatch(app, /manual: 'ch-/);
  // style.css에도 ch-direct 규칙이 없다
  assert.doesNotMatch(css, /\.ch-direct\{/);
  // 현금·카드 배지는 둘 다 회색
  assert.match(css, /\.rc-ch\.ch-cash\{background:#6B7280\}/);
  assert.match(css, /\.rc-ch\.ch-card\{background:#6B7280\}/);
});
