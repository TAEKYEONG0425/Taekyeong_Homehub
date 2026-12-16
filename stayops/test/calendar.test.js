// StayOps 캘린더 가져오기 테스트 — Node 내장만 사용. Run: npm test
// 파서 단위 테스트 + POST /api/import/calendar (필터링·제외·오버부킹·미배정)
// + POST /api/bookings/:id/assign-room. 별도 포트/임시 STATE_FILE 사용.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseCalendarTitle, buildCalendarTitle, isOurRoomNumber } = require('../lib/calendar');

const PORT = 3458;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-cal-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE },
    stdio: 'pipe',
  });
  return waitUp();
}
async function stopServer() {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); proc = null; }
}
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

// --- 파서 단위 테스트 (태경이 준 예시 제목) ---
test('파서: 태경 예시 5개 제목', () => {
  const a = parseCalendarTitle('306디럭스-황선민(때)도');
  assert.deepEqual({ ...a, raw: undefined, typo: undefined, spaceSeparated: undefined }, {
    raw: undefined, roomNumber: '306', validRoom: true, typeId: 'DLX', kind: 'stay',
    guestName: '황선민', channel: 'yeogi', transport: 'walk', timeRange: null,
    typo: undefined, spaceSeparated: undefined,
  });
  const b = parseCalendarTitle('307대실-전혜수(야)도 15-20');
  assert.equal(b.roomNumber, '307'); assert.equal(b.typeId, null); assert.equal(b.kind, 'dayuse');
  assert.equal(b.guestName, '전혜수'); assert.equal(b.channel, 'nol'); assert.equal(b.transport, 'walk');
  assert.deepEqual(b.timeRange, { startHour: 15, endHour: 20 });
  const c = parseCalendarTitle('509미니-양승재(때)차');
  assert.equal(c.roomNumber, '509'); assert.equal(c.typeId, 'MINI'); assert.equal(c.transport, 'car');
  const d = parseCalendarTitle('508대실-박민국(꿀)차 15-20');
  assert.equal(d.kind, 'dayuse'); assert.equal(d.channel, 'kkulstay'); assert.equal(d.transport, 'car');
  const e = parseCalendarTitle('301미니-daeseop kim(아)도');
  assert.equal(e.roomNumber, '301'); assert.equal(e.guestName, 'daeseop kim'); assert.equal(e.channel, 'agoda');
});

test('파서: 실 캘린더 변형 (분 단위 시간, 현장(현), 채널 없는 결제 메모)', () => {
  const a = parseCalendarTitle('306대실-김동혁(꿀)차 18:30-23:30');
  assert.equal(a.roomNumber, '306');
  assert.equal(a.kind, 'dayuse');
  assert.equal(a.channel, 'kkulstay');
  assert.deepEqual(a.timeRange, { startHour: 18, endHour: 23, startMin: 30, endMin: 30 });
  const b = parseCalendarTitle('508디럭스-박미래(현)도');
  assert.equal(b.channel, 'cash'); // (현)=현장결제 → 현금 (2026-12-11 현금/카드 분리)
  assert.equal(b.transport, 'walk');
  const c = parseCalendarTitle('303디럭스-카드5만');
  assert.equal(c.roomNumber, '303');
  assert.equal(c.guestName, '카드5만');
  // 채널 표기가 없어도 제목에 '카드'가 있으면 카드 — '직접/전화'(manual)는 폐지 (2026-12-12)
  assert.equal(c.channel, 'card');
  // 채널 표기도 '카드'도 없으면 현금
  assert.equal(parseCalendarTitle('303디럭스-김현장도').channel, 'cash');
  // 괄호 메모·결제 안내가 붙은 비정형 제목은 예약으로 읽지 않는다
  assert.equal(parseCalendarTitle('306이다영(이른입실)14시 2만 결재요망'), null);
  // 제목 생성도 분 단위 시간과 현장 채널을 되살린다
  assert.equal(buildCalendarTitle({ roomNumber: '306', kind: 'dayuse', guestName: '김동혁', channel: 'kkulstay', transport: 'car', timeRange: { startHour: 18, startMin: 30, endHour: 23, endMin: 30 } }), '306대실-김동혁(꿀)차 18:30-23:30');
});

test('파서: 미배정 제목 (호실 없음)', () => {
  const a = parseCalendarTitle('미니-윤승주(때)차');
  assert.equal(a.roomNumber, null); assert.equal(a.typeId, 'MINI'); assert.equal(a.kind, 'stay');
  assert.equal(a.channel, 'yeogi'); assert.equal(a.transport, 'car');
  const b = parseCalendarTitle('디럭스-정효진(때)도');
  assert.equal(b.roomNumber, null); assert.equal(b.typeId, 'DLX'); assert.equal(b.transport, 'walk');
});

test('파서: 예약 아닌 일정은 null, 우리 호실 범위 확인', () => {
  assert.equal(parseCalendarTitle('노르 회의'), null);
  assert.equal(parseCalendarTitle('해밀스테이 청소'), null);
  assert.equal(parseCalendarTitle('개인 일정 - 병원'), null);
  assert.equal(parseCalendarTitle(''), null);
  const out = parseCalendarTitle('201디럭스-홍길동(네)도');
  assert.equal(out.roomNumber, '201'); assert.equal(out.validRoom, false);
  assert.equal(isOurRoomNumber('301'), true);
  assert.equal(isOurRoomNumber('509'), true);
  assert.equal(isOurRoomNumber('201'), false);
  assert.equal(isOurRoomNumber('310'), false);
  // 304호·504호는 없다
  assert.equal(isOurRoomNumber('304'), false);
  assert.equal(isOurRoomNumber('504'), false);
  assert.equal(parseCalendarTitle('304디럭스-홍길동(네)도').validRoom, false);
  assert.equal(parseCalendarTitle('504미니-홍길동(네)도').validRoom, false);
});

test('제목 생성: 배정 시 호실이 앞에 붙는다', () => {
  assert.equal(
    buildCalendarTitle({ roomNumber: '301', typeId: 'MINI', kind: 'stay', guestName: '윤승주', channel: 'yeogi', transport: 'car' }),
    '301미니-윤승주(때)차');
  assert.equal(
    buildCalendarTitle({ roomNumber: '307', typeId: null, kind: 'dayuse', guestName: '전혜수', channel: 'nol', transport: 'walk', timeRange: { startHour: 15, endHour: 20 } }),
    '307대실-전혜수(야)도 15-20');
  assert.equal(
    buildCalendarTitle({ roomNumber: null, typeId: 'DLX', kind: 'stay', guestName: '정효진', channel: 'yeogi', transport: 'walk' }),
    '디럭스-정효진(때)도');
});

// --- 가져오기 엔드포인트 ---
const SAMPLE_EVENTS = [
  { id: 'ev-1', title: '306디럭스-황선민(때)도', start: '2026-12-26', end: '2026-12-27' },
  { id: 'ev-2', title: '307대실-전혜수(야)도 15-20', start: '2026-12-26', end: '2026-12-26' },
  { id: 'ev-3', title: '509미니-양승재(때)차', start: '2026-12-26', end: '2026-12-27' },
  { id: 'ev-4', title: '508대실-박민국(꿀)차 15-20', start: '2026-12-26', end: '2026-12-26' },
  { id: 'ev-5', title: '301미니-daeseop kim(아)도', start: '2026-12-26', end: '2026-12-27' },
  { id: 'ev-6', title: '미니-윤승주(때)차', start: '2026-12-26', end: '2026-12-27' },
  { id: 'ev-7', title: '디럭스-정효진(때)도', start: '2026-12-26', end: '2026-12-27' },
  { id: 'ev-8', title: '노르 회의', start: '2026-12-26', end: '2026-12-26' },
];

test('가져오기: 예시 5개 + 미배정 2개 저장, 개인 일정 1개 제외', async () => {
  const { status, body } = await api('/api/import/calendar', json({ events: SAMPLE_EVENTS }));
  assert.equal(status, 200);
  assert.equal(body.imported, 7);
  assert.equal(body.excluded.length, 1);
  assert.match(body.excluded[0].reason, /예약 제목 형식/);
  const byId = Object.fromEntries(body.bookings.map(b => [b.calendarEventId, b]));
  assert.equal(byId['ev-1'].roomId, 'R306');
  assert.equal(byId['ev-1'].channel, 'yeogi');
  assert.equal(byId['ev-1'].transport, 'walk');
  assert.equal(byId['ev-1'].kind, 'stay');
  assert.equal(byId['ev-2'].kind, 'dayuse');
  assert.deepEqual(byId['ev-2'].timeRange, { startHour: 15, endHour: 20 });
  assert.equal(byId['ev-2'].checkIn, '2026-12-26');
  assert.equal(byId['ev-2'].checkOut, '2026-12-26');
  // 제목에 금액이 없는 예약은 금액을 지어내지 않는다(태경님 2026-12-16 "예약 문자에 가격없으면 가격 적지마" · "싹 빼").
  //   대실 기본 30,000원도 캘린더 유입 예약에는 채우지 않는다.
  assert.equal(byId['ev-2'].pricePerNight, null);
  assert.equal(byId['ev-3'].roomId, 'R509');
  assert.equal(byId['ev-4'].channel, 'kkulstay');
  assert.equal(byId['ev-5'].guestName, 'daeseop kim');
  assert.equal(byId['ev-5'].channel, 'agoda');
  assert.equal(byId['ev-6'].roomId, null);
  assert.equal(byId['ev-6'].assignment, 'unassigned');
  assert.equal(byId['ev-7'].assignment, 'unassigned');
  assert.equal(byId['ev-7'].typeId, 'DLX');
  // 중복 가져오기는 건너뜀
  const again = await api('/api/import/calendar', json({ events: SAMPLE_EVENTS }));
  assert.equal(again.body.imported, 0);
  assert.equal(again.body.duplicateCount, 7);
});

test('가져오기: 오타·띄어쓰기 제목도 예약으로 저장된다 (조용히 빠지지 않음)', async () => {
  const events = [
    { id: 'typo-1', title: '302디릭스-홍길동(때)도', start: '2026-12-28', end: '2026-12-29' },
    { id: 'typo-2', title: '503미니륨-김철수(야)차', start: '2026-12-28', end: '2026-12-29' },
    { id: 'typo-3', title: '505대쉴-이영희(꿀)도 15-20', start: '2026-12-28', end: '2026-12-28' },
    { id: 'typo-4', title: '306디럭스 박민수(때)도', start: '2026-12-28', end: '2026-12-29' },
    { id: 'typo-5', title: '노르 회의', start: '2026-12-28', end: '2026-12-28' },
  ];
  const { status, body } = await api('/api/import/calendar', json({ events }));
  assert.equal(status, 200);
  assert.equal(body.imported, 4, '오타 4건이 저장돼야 함');
  assert.equal(body.excluded.length, 1, '개인 일정만 제외');
  const byId = Object.fromEntries(body.bookings.map(b => [b.calendarEventId, b]));
  assert.equal(byId['typo-1'].typeId, 'DLX');
  assert.equal(byId['typo-1'].roomId, 'R302');
  assert.equal(byId['typo-1'].channel, 'yeogi');
  assert.equal(byId['typo-2'].typeId, 'MINI');
  assert.equal(byId['typo-2'].roomId, 'R503');
  assert.equal(byId['typo-2'].channel, 'nol');
  assert.equal(byId['typo-3'].kind, 'dayuse');
  assert.equal(byId['typo-3'].timeRange.startHour, 15);
  assert.equal(byId['typo-4'].roomId, 'R306');
  assert.equal(byId['typo-4'].guestName, '박민수');
  // 원문 제목은 한 글자도 바꾸지 않고 보존(화면에서 '뭐가 어떻게 들어왔는지' 보여 준다)
  assert.equal(byId['typo-1'].calendarTitle, '302디릭스-홍길동(때)도');
});

test('가져오기: 우리 호실이 아닌 제목은 제외', async () => {
  const { body } = await api('/api/import/calendar', json({
    events: [{ id: 'ev-x', title: '201디럭스-홍길동(네)도', start: '2026-12-27', end: '2026-12-28' }],
  }));
  assert.equal(body.imported, 0);
  assert.equal(body.excluded.length, 1);
  assert.match(body.excluded[0].reason, /우리 호실이 아님/);
});

test('오버부킹: 같은 날짜·같은 호실 숙박 2건은 저장되고 overbooked 표시', async () => {
  const { body } = await api('/api/import/calendar', json({
    events: [
      { id: 'ev-ob1', title: '308디럭스-첫손님(네)도', start: '2026-12-27', end: '2026-12-28' },
      { id: 'ev-ob2', title: '308디럭스-둘손님(야)차', start: '2026-12-27', end: '2026-12-28' },
    ],
  }));
  assert.equal(body.imported, 2);
  assert.equal(body.overbookedCount, 2);
  const list = await api('/api/bookings?from=2026-12-27&to=2026-12-28');
  const obs = list.body.filter(b => b.calendarEventId === 'ev-ob1' || b.calendarEventId === 'ev-ob2');
  assert.equal(obs.length, 2);
  assert.ok(obs.every(b => b.overbooked === true));
  const st = await api('/api/status');
  assert.ok(st.body.overbookedCount >= 2);
});

test('assign-room: 미배정 예약에 호실 지정하면 제목 앞에 호실이 붙는다', async () => {
  const list = await api('/api/bookings?from=2026-12-26&to=2026-12-27');
  const un = list.body.find(b => b.calendarEventId === 'ev-6');
  assert.ok(un, '미배정 예약이 있어야 함');
  assert.equal(un.assignment, 'unassigned');
  // 미니 예약이므로 실제 미니룸(309)에 배정한다 (301은 디럭스).
  const { status, body } = await api('/api/bookings/' + un.id + '/assign-room', json({ roomId: 'R309' }));
  assert.equal(status, 200);
  assert.equal(body.booking.roomId, 'R309');
  assert.equal(body.booking.assignment, 'assigned');
  assert.equal(body.calendarTitle, '309미니-윤승주(때)차');
  // 캘린더 반영은 즉시(1분 대기 없음). 이 테스트는 웹훅 없이 돌기 때문에
  // 바로 보내지 못하고 pending(30분 백업 대기)으로 남는다.
  assert.equal(body.calendarUpdate.status, 'pending');
  assert.match(body.calendarUpdate.writeId, /^W\d{4}$/);
  assert.equal(body.calendarUpdate.newTitle, '309미니-윤승주(때)차');
  assert.match(body.calendarUpdate.note, /30분 백업/);
  const queued = await api('/api/calendar/writes?limit=50');
  const w = queued.body.writes.find(x => x.id === body.calendarUpdate.writeId);
  assert.ok(w, '쓰기 큐에 남아 있어야 함');
  assert.equal(w.status, 'pending');
  assert.equal(w.reason, 'assign-room');
  // 실캘린더 이벤트가 연결된 예약이므로 eventId가 함께 담긴다
  assert.ok(w.eventId, 'eventId가 큐에 담겨야 함');
  // state.json에도 반영됐는지 확인
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  const savedB = saved.bookings.find(b => b.id === un.id);
  assert.equal(savedB.roomId, 'R309');
  assert.equal(savedB.calendarTitle, '309미니-윤승주(때)차');
});

test('assign-room: 없는 객실은 400, 없는 예약은 404', async () => {
  const bad = await api('/api/bookings/B9999/assign-room', json({ roomId: 'R301' }));
  assert.equal(bad.status, 404);
  const list = await api('/api/bookings?from=2026-12-26&to=2026-12-27');
  const some = list.body.find(b => b.calendarEventId === 'ev-7');
  const badRoom = await api('/api/bookings/' + some.id + '/assign-room', json({ roomId: 'R999' }));
  assert.equal(badRoom.status, 400);
});

test('설정·객실관리 진입점', async () => {
  const s = await api('/api/settings');
  assert.equal(s.status, 200);
  assert.ok(s.body.externalUrls);
  const patched = await api('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ externalUrls: { roomsScreen: 'https://example.com/rooms' } }) });
  assert.equal(patched.body.externalUrls.roomsScreen, 'https://example.com/rooms');
  const rc = await api('/api/rooms-control');
  assert.equal(rc.status, 200);
  assert.equal(rc.body.length, 16);
  assert.ok(rc.body.every(r => ['free', 'occupied', 'checkedin', 'cleaning'].includes(r.status)));
  const ctl = await api('/api/rooms-control', json({ roomId: 'R301', action: 'clean', note: '테스트 청소' }));
  assert.equal(ctl.status, 200);
  assert.equal(ctl.body.action, 'clean');
  const bad = await api('/api/rooms-control', json({ roomId: 'R301', action: '폭파' }));
  assert.equal(bad.status, 400);
  const spec = await api('/api/sync/spec');
  assert.equal(spec.status, 200);
  assert.ok(spec.body.channels.some(c => c.channel === 'agoda'));
  assert.ok(spec.body.channels.some(c => c.channel === 'google'));
});

test('제목 파서: 호실 번호와 타입 사이 공백 허용 (실캘린더 "305 디럭스-김준재(야)차")', () => {
  const b = parseCalendarTitle('305 디럭스-김준재(야)차');
  assert.ok(b);
  assert.equal(b.roomNumber, '305');
  assert.equal(b.typeId, 'DLX');
  assert.equal(b.guestName, '김준재');
  assert.equal(b.channel, 'nol');
  assert.equal(b.transport, 'car');
});
