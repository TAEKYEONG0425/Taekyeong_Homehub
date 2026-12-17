// StayOps — 주기 캘린더 동기화(reconcile) 테스트.
// 실제 구글 캘린더는 부르지 않는다. gog 결과와 같은 모양의 이벤트 목록을 넣고
// 추가 → 변경 없음 → 갱신 → 취소 → 구간 밖 보존 → dryRun 을 검증한다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3483;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-calendar-token-1234';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-calsync-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_BRIDGE_TOKEN: TOKEN },
    stdio: 'pipe',
  });
  return waitUp();
}
async function stopServer() {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); proc = null; }
}
async function api(p, opts = {}) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const sync = (body) => api('/api/calendar/sync', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-stayops-bridge': TOKEN },
  body: JSON.stringify(body),
});
// gog 결과와 같은 모양(all-day: {date}, 종일 아님: {dateTime})
const ev = (id, summary, start, end) => ({ id, summary, status: 'confirmed', start: { date: start }, end: { date: end } });
const WINDOW = { from: '2027-03-01', to: '2027-04-01' };
const addDaysStr = (s, n) => {
  const d = new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)) + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('sync: 토큰 없으면 401 (예약 상태를 바꾸는 경로)', async () => {
  const r = await api('/api/calendar/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [] }) });
  assert.equal(r.status, 401);
  assert.equal(r.body.code, 'bridge_auth_required');
});

test('sync: 샘플 제거 + 신규 생성 → 재실행 시 변경 없음', async () => {
  const first = await sync({ events: [ev('e1', '301디럭스-홍길동(때)도', '2027-03-01', '2027-03-03')], window: WINDOW, removeMock: true });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.counts.created, 1);
  assert.ok(first.body.mockRemoved >= 1, '샘플 예약이 지워져야 함');
  assert.equal(first.body.sampleData, false);
  const b = first.body.created[0];
  assert.equal(b.roomId, 'R301');
  assert.equal(b.checkIn, '2027-03-01');
  assert.equal(b.checkOut, '2027-03-03');
  assert.equal(b.channel, 'yeogi');
  assert.equal(b.kind, 'stay');

  const status = await api('/api/calendar/sync/status');
  assert.equal(status.body.sampleBookings, 0);
  assert.equal(status.body.calendarBookings, 1);
  assert.ok(status.body.lastSyncedAt, '신규 생성에도 동기화 시각이 기록되어야 함');

  const again = await sync({ events: [ev('e1', '301디럭스-홍길동(때)도', '2027-03-01', '2027-03-03')], window: WINDOW });
  assert.equal(again.body.counts.created, 0);
  assert.equal(again.body.counts.unchanged, 1);
  assert.equal(again.body.counts.cancelled, 0);
});

test('sync: 이름·날짜·방이 바뀌면 같은 예약을 갱신', async () => {
  const r = await sync({ events: [ev('e1', '302디럭스-홍길순(야)차', '2027-03-02', '2027-03-04')], window: WINDOW });
  assert.equal(r.body.counts.updated, 1);
  assert.equal(r.body.counts.created, 0);
  const u = r.body.updated[0];
  assert.ok(u.changes.includes('guestName'));
  assert.ok(u.changes.includes('checkIn'));
  assert.ok(u.changes.includes('roomId'));
  assert.equal(u.before.roomId, 'R301');

  const list = await api('/api/bookings?from=2027-03-01&to=2027-03-05');
  const mine = list.body.find(b => b.calendarEventId === 'e1');
  assert.equal(mine.roomId, 'R302');
  assert.equal(mine.guestName, '홍길순');
  assert.equal(mine.channel, 'nol');
  assert.equal(mine.status, 'confirmed');
});

test('sync: 캘린더에서 사라진 예약은 연속 2회 누락에 취소, 구간 밖 예약은 그대로', async () => {
  const out = await sync({ events: [ev('e2', '309미니-김밖(아)도', '2027-05-01', '2027-05-02')], window: WINDOW });
  assert.equal(out.body.counts.created, 1);
  // 1회 누락은 일시적일 수 있어 취소하지 않는다(505호 오탐 방지).
  assert.equal(out.body.counts.cancelled, 0, '1회 누락은 유지');
  assert.equal(out.body.counts.missed, 1);
  assert.equal(out.body.missed[0].missCount, 1);
  const kept = await api('/api/bookings?from=2027-03-02&to=2027-03-04');
  const e1kept = kept.body.find(b => b.calendarEventId === 'e1');
  assert.equal(e1kept.status, 'confirmed', '1회 누락으로 취소되면 안 됨');
  assert.equal(e1kept.calendarMissCount, 1, '누락 횟수를 예약에 남긴다');

  const again = await sync({ events: [ev('e2', '309미니-김밖(아)도', '2027-05-01', '2027-05-02')], window: WINDOW });
  assert.equal(again.body.counts.cancelled, 1, '2회 연속 누락이면 취소');
  const cancelled = again.body.cancelled[0];
  assert.ok(cancelled.title.includes('홍길순'));
  assert.equal(cancelled.missCount, 2);
  // 5월 예약은 이번 구간(3월) 밖 — 다음 동기화에서 목록에 없어도 취소하지 않는다
  const third = await sync({ events: [ev('e2', '309미니-김밖(아)도', '2027-05-01', '2027-05-02')], window: WINDOW });
  assert.equal(third.body.counts.cancelled, 0, '구간 밖 예약은 목록에 없어도 취소하지 않음');
  const may = await api('/api/bookings?from=2027-05-01&to=2027-05-02');
  assert.ok(may.body.some(b => b.calendarEventId === 'e2' && b.status === 'confirmed'));
  const mar = await api('/api/bookings?from=2027-03-02&to=2027-03-04');
  const e1 = mar.body.find(b => b.calendarEventId === 'e1');
  assert.equal(e1.status, 'cancelled');
});

test('sync: 다시 목록에 나타나면 누락 카운터가 0으로 리셋된다', async () => {
  const win = { from: '2027-09-01', to: '2027-10-01' };
  const made = await sync({ events: [ev('e20', '305디럭스-리셋손님(때)도', '2027-09-05', '2027-09-07')], window: win });
  assert.equal(made.body.counts.created, 1);
  // 다른 일정만 보내 1회 누락
  const miss1 = await sync({ events: [ev('e21', '306디럭스-다른손님(때)도', '2027-09-10', '2027-09-11')], window: win });
  assert.equal(miss1.body.counts.cancelled, 0);
  assert.equal(miss1.body.counts.missed, 1);
  // e20이 다시 목록에 나타남 → 카운터 0
  const back = await sync({
    events: [
      ev('e20', '305디럭스-리셋손님(때)도', '2027-09-05', '2027-09-07'),
      ev('e21', '306디럭스-다른손님(때)도', '2027-09-10', '2027-09-11'),
    ],
    window: win,
  });
  assert.equal(back.body.counts.unchanged, 2);
  assert.ok(back.body.counts.missReset >= 1, '다시 나타난 예약의 누락 카운터 리셋');
  const list = await api('/api/bookings?from=2027-09-05&to=2027-09-07');
  const e20 = list.body.find(b => b.calendarEventId === 'e20');
  assert.equal(e20.status, 'confirmed');
  assert.equal(e20.calendarMissCount, undefined, '카운터가 지워져야 함');
  // 리셋 뒤 1회 누락으로는 취소되지 않는다(= 이전 카운터가 남아 2회로 오판하지 않음)
  const after = await sync({ events: [ev('e21', '306디럭스-다른손님(때)도', '2027-09-10', '2027-09-11')], window: win });
  assert.equal(after.body.counts.cancelled, 0);
  assert.equal(after.body.counts.missed, 1);
});

test('sync: 당일 체크인·투숙 중 예약이라도 연속 2회 누락되면 자동 취소한다(2026-12-17 보류 폐지)', async () => {
  const today = (await api('/api/status')).body.today;
  const win = { from: addDaysStr(today, -2), to: addDaysStr(today, 3) };
  const inHouse = addDaysStr(today, -1), out = addDaysStr(today, 1);
  const todayCheckin = today;
  const laterCheckin = addDaysStr(today, 2);
  const created = await sync({
    events: [
      ev('e30', '305디럭스-투숙중(때)도', inHouse, out),
      ev('e31', '306디럭스-오늘입실(때)도', todayCheckin, addDaysStr(today, 1)),
      ev('e32', '307디럭스-모레입실(때)도', laterCheckin, addDaysStr(laterCheckin, 1)),
    ],
    window: win,
  });
  assert.equal(created.body.counts.created, 3);
  // 세 예약을 모두 목록에서 빼고 두 번 동기화 — 1회 누락은 아직 취소하지 않는다.
  const other = [ev('e33', '308디럭스-다른손님(때)도', addDaysStr(today, 1), addDaysStr(today, 2))];
  const first = await sync({ events: other, window: win });
  assert.equal(first.body.counts.cancelled, 0, '1회 누락으로는 취소하지 않음(연속 누락 가드)');
  assert.ok(first.body.counts.missed >= 3, JSON.stringify(first.body.missed));
  const second = await sync({ events: other, window: win });
  assert.equal(second.body.counts.cancelled, 3, '투숙 중·당일 입실 예약도 2회 누락이면 취소');
  assert.equal(second.body.counts.cancelHeld, 0, '보류는 더 이상 없다');
  const list = await api(`/api/bookings?from=${inHouse}&to=${addDaysStr(today, 3)}`);
  const e30 = list.body.find(b => b.calendarEventId === 'e30');
  const e31 = list.body.find(b => b.calendarEventId === 'e31');
  const e32 = list.body.find(b => b.calendarEventId === 'e32');
  assert.equal(e30.status, 'cancelled', '투숙 중 예약도 취소');
  assert.equal(e31.status, 'cancelled', '당일 체크인 예약도 취소');
  assert.equal(e32.status, 'cancelled', '모레 입실 예약도 2회 누락에 취소');
  assert.match(String(e30.cancelledReason), /연속 2회 누락/);
  assert.equal(e30.calendarHoldReason, undefined, '보류 메모는 남기지 않음');
  // 다시 캘린더에 나타나면 살아난다.
  const back = await sync({ events: [ev('e30', '305디럭스-투숙중(때)도', inHouse, out)], window: win });
  assert.equal(back.status, 200);
  const again = await api(`/api/bookings?from=${inHouse}&to=${out}`);
  assert.equal(again.body.find(b => b.calendarEventId === 'e30').status, 'confirmed', '다시 나타나면 되살아남');
});

test('sync: 빈 목록이면 아무것도 취소하지 않는다', async () => {
  const r = await sync({ events: [], window: WINDOW });
  assert.equal(r.body.counts.cancelled, 0);
  assert.ok(r.body.cancelledOutsideWindow >= 1, '구간 밖 확정 예약(e2)은 그대로 남아야 함');
});

test('sync: dryRun 은 계산만 하고 저장하지 않는다', async () => {
  const before = await api('/api/bookings?from=2027-03-01&to=2027-03-05');
  const r = await sync({ events: [ev('e1', '301디럭스-되살아남(때)도', '2027-03-01', '2027-03-03')], window: WINDOW, dryRun: true });
  assert.equal(r.body.dryRun, true);
  assert.equal(r.body.counts.updated, 1);
  const still = await api('/api/bookings?from=2027-03-01&to=2027-03-05');
  const e1 = still.body.find(b => b.calendarEventId === 'e1');
  assert.equal(e1.status, 'cancelled', 'dryRun 은 상태를 바꾸지 않아야 함');
  assert.equal(JSON.stringify(before.body), JSON.stringify(still.body));
});

test('sync: 대실(dayuse)도 같은 날짜로 들어가고 예약 제목 형식이 아니면 제외', async () => {
  const r = await sync({
    events: [
      ev('e3', '307대실-전혜수(야)도 15-20', '2027-03-10', '2027-03-11'),
      ev('e4', '노르-곽정훈(14-17) 드레스1', '2027-03-10', '2027-03-11'),
      ev('e5', '[개인] 엄마병원', '2027-03-10', '2027-03-11'),
    ],
    window: WINDOW,
  });
  assert.equal(r.body.counts.created, 1);
  assert.equal(r.body.counts.excluded, 2);
  const d = r.body.created[0];
  assert.equal(d.kind, 'dayuse');
  assert.equal(d.checkIn, '2027-03-10');
  assert.equal(d.checkOut, '2027-03-10');
  assert.deepEqual(d.timeRange.startHour, 15);
});

test('sync(단위): 이미 취소된 예약에 남은 옛 "당일 보류" 메모를 지운다(2026-12-17 보류 폐지)', () => {
  const calsync = require('../lib/calsync');
  const state = {
    nextBooking: 2,
    roomTypes: [{ id: 'deluxe', name: '디럭스' }],
    rooms: [{ id: 'R305', typeId: 'deluxe' }],
    bookings: [
      {
        id: 'B0001', source: 'calendar', calendarEventId: 'old1', status: 'cancelled',
        checkIn: '2026-12-16', checkOut: '2026-12-19', kind: 'stay', roomId: 'R305', typeId: 'deluxe',
        guestName: '정명기', calendarMissCount: 68,
        calendarHoldReason: '당일/투숙 중 예약이라 자동 취소를 보류했습니다(캘린더 연속 누락 68회).',
      },
    ],
  };
  const report = calsync.reconcile(state, { events: [], now: new Date('2026-12-17T09:00:00Z'), today: '2026-12-17' });
  assert.equal(state.bookings[0].calendarHoldReason, undefined, '보류 메모가 지워져야 함');
  assert.equal(state.bookings[0].status, 'cancelled', '취소 상태는 그대로');
  assert.equal(report.counts.cancelHeld, 0);
});
