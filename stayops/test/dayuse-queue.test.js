// 대실 줄 방 — 태경님 지시 3-1 · 3-2 · 3-3 (2026-12-16).  Run: npm test
//
// 시나리오
//  3-1  새로 들어온·미배정·아직 입실 전인 대실을 줄 방으로 먼저 배정/이동,
//       이미 입실한 대실은 건드리지 않는다, 순서는 입실 시각 → 앞쪽 호실 → 미배정.
//  3-2  방 안에 '대실 줄 방' 표시(숙박이 있으면 2단), 대실이 실제로 들어가면 사라짐,
//       숙박이 배정된 채 영업일이 지나면 사라짐, 비어 있으면 하루가 지나도 유지.
//  3-3  구글 캘린더에 '000호 대실 줄 방' 을 그 영업일 날짜로 적고, 해제하면 정리.
//       캘린더 파서·동기화·일반 일정이 이 일정을 예약/미배정으로 오인하지 않는다.
//
// 날짜는 실제 '오늘 영업일'(11시 기준)을 쓴다 — 줄 방은 영업일 오늘에만 의미가 있다.
// 별도 포트/임시 STATE_FILE 사용. 시드 예약과 겹치지 않는 빈 방을 골라 쓴다.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BD = require('../public/business-day');
const dayuseQueueLib = require('../lib/dayuse-queue');
const { parseCalendarTitle } = require('../lib/calendar');
const calsync = require('../lib/calsync');
const calevents = require('../lib/calevents');
const RoomCard = require('../public/room-card');
const RoomPress = require('../public/room-press');

const NOW = new Date();
const TODAY = BD.businessToday(NOW);
const NOW_MIN = BD.nowMinutes(NOW);
const TOMORROW = BD.addDays(TODAY, 1);
const YESTERDAY = BD.addDays(TODAY, -1);

const PORT = 3632;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-queue-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 아직 */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    // 웹훅 없이 큐 상태만 본다(실제 구글 캘린더는 건드리지 않는다).
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_KEEPALIVE: '0' },
    stdio: 'pipe',
  });
  return waitUp();
}
async function stopServer() {
  if (!proc) return;
  proc.kill();
  await new Promise(r => proc.once('exit', r));
  proc = null;
}
async function restartServer() { await stopServer(); await startServer(); }

async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const readState = () => JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
const queueIds = async () => ((await api('/api/dayuse-queue')).body.queue || []).map(q => q.roomId).sort();

async function designate(roomId, on = true) {
  const r = await api(`/api/rooms/${roomId}/dayuse-queue`, json({ on }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
async function addBooking(o) {
  const r = await api('/api/bookings', json(o));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
// 오늘 비어 있는 방 하나 (시드 예약과 겹치지 않게 확인해서 고른다)
const usedRooms = new Set();
const TEST_PREFIX = '시험';
async function freeRoom() {
  const all = (await api('/api/bookings')).body.filter(b => b.status === 'confirmed');
  const rooms = (await api('/api/rooms')).body.rooms;
  for (const r of rooms) {
    if (usedRooms.has(r.id)) continue;
    const busy = all.some(b => b.roomId === r.id
      && (b.kind === 'dayuse' ? b.checkIn === TODAY : (b.checkIn <= TODAY && TODAY < b.checkOut)));
    if (!busy) { usedRooms.add(r.id); return r; }
  }
  throw new Error('오늘 빈 방이 없습니다');
}
// 오늘 늦은 시각(아직 입실 전) — 지금 시각보다 뒤여야 한다
function laterTime(minutesAhead = 60) {
  const start = Math.min(23 * 60 + 30, NOW_MIN + minutesAhead);
  return { startHour: Math.floor(start / 60), startMin: start % 60, endHour: 23, endMin: 59 };
}
// 수 있게 남겨 두어야 한다(21시가 넘으면 셋 다 23:30으로 잘려 순서 시험이 무의미해진다).
const CAN_USE_LATER_TIME = NOW_MIN + 185 < 23 * 60 + 30;
async function roomCellCount(roomId) {
  const grid = (await api('/api/rooms/grid?date=' + TODAY)).body;
  for (const f of grid.floors) {
    const r = f.rooms.find(x => x.id === roomId);
    if (r) return r;
  }
  return null;
}

before(async () => { await startServer(); });
after(async () => {
  await stopServer();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// 각 시나리오가 서로 섞이지 않게 — 앞 시험에서 만든 예약은 취소하고 줄 방은 모두 해제한다.
// (아직 입실 전인 대실은 '다음 줄 방 지정'때 또 후보가 되므로 반드시 치운다.)
async function cleanup() {
  const all = (await api('/api/bookings')).body;
  for (const b of all) {
    if (b.status === 'confirmed' && String(b.guestName || '').startsWith(TEST_PREFIX)) {
      await api('/api/bookings/' + b.id, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'cancelled' }),
      });
    }
  }
  const q = (await api('/api/dayuse-queue')).body.queue || [];
  for (const e of q) await api(`/api/rooms/${e.roomId}/dayuse-queue`, json({ on: false }));
}
beforeEach(cleanup);

// ───────────────────────────────────────────────────────────────── 3-3 캘린더
test('3-3 지정하면 그 영업일 날짜로 「000호 대실 줄 방」 캘린더 일정을 적고, 해제하면 오늘자 일정을 지운다', async () => {
  const room = await freeRoom();
  const made = await designate(room.id, true);
  assert.equal(made.on, true);
  assert.equal(made.title, `${room.number}호 대실 줄 방`);
  assert.deepEqual(await queueIds(), [room.id]);
  // 화면·API 모양
  const v = (await api('/api/dayuse-queue')).body.queue[0];
  assert.equal(v.roomNumber, room.number);
  assert.equal(v.fromDate, TODAY);
  // 캘린더 쓰기 큐 — 연장 통로(kind:'extension')에 줄 방 열쇠로 들어간다(새 배포 없이 동작)
  let st = readState();
  const up = st.calendarWrites.filter(w => w.bookingId === dayuseQueueLib.queueKey(room.id) && w.action === 'upsert');
  assert.equal(up.length, 1, 'upsert 한 건');
  assert.equal(up[0].date, TODAY, '오늘(영업일) 날짜로 적는다');
  assert.equal(up[0].summary, `${room.number}호 대실 줄 방`);
  assert.equal(up[0].kind, 'extension');
  assert.equal(up[0].roomId, room.id);

  const off = await designate(room.id, false);
  assert.equal(off.on, false);
  assert.deepEqual(await queueIds(), []);
  st = readState();
  const del = st.calendarWrites.filter(w => w.bookingId === dayuseQueueLib.queueKey(room.id) && w.action === 'delete');
  assert.equal(del.length, 1, '오늘자 일정을 지우는 쓰기');
  assert.equal(del[0].date, TODAY);
});

// ───────────────────────────────────────────────────────── 3-1 우선 배정
test('3-1 미배정 대실은 줄 방으로 먼저 들어가고, 들어간 뒤에는 표시가 사라진다(3-2①)', async () => {
  const room = await freeRoom();
  await designate(room.id, true);
  const day = await addBooking({
    kind: 'dayuse', channel: 'cash', guestName: TEST_PREFIX + '줄방손님', checkIn: TODAY, checkOut: TODAY,
    timeRange: laterTime(90), noAutoAssign: true,
  });
  const got = (await api('/api/bookings')).body.find(b => b.id === day.id);
  assert.equal(got.roomId, room.id, '미배정 대실이 줄 방으로 배정된다');
  assert.equal(got.assignment, 'assigned');
  assert.deepEqual(await queueIds(), [], '대실이 들어갔으니 줄 방 표시는 사라진다');
  // 캘린더도 오늘자 줄 방 일정을 정리한다
  const st = readState();
  const del = st.calendarWrites.filter(w => w.bookingId === dayuseQueueLib.queueKey(room.id) && w.action === 'delete' && w.date === TODAY);
  assert.equal(del.length, 1, '오늘자 줄 방 일정 삭제');
});

test('3-1 다른 방에 있어도 아직 입실 전이면 줄 방으로 옮긴다', { skip: !CAN_USE_LATER_TIME }, async () => {
  const target = await freeRoom();
  const other = await freeRoom();
  const day = await addBooking({
    kind: 'dayuse', channel: 'card', guestName: TEST_PREFIX + '옮겨질손님', checkIn: TODAY, checkOut: TODAY,
    roomId: other.id, timeRange: laterTime(120),
  });
  assert.equal(day.roomId, other.id);
  await designate(target.id, true);
  const got = (await api('/api/bookings')).body.find(b => b.id === day.id);
  assert.equal(got.roomId, target.id, '아직 입실 전이면 줄 방으로 옮긴다');
  assert.match(got.calendarTitle || '', new RegExp(`^${target.number}`), '캘린더 제목 앞 호실도 새 방으로');
});

test('3-1 이미 입실한(입실 시간이 지난) 대실은 옮기지 않는다', async () => {
  const target = await freeRoom();
  const other = await freeRoom();
  // 00:00~23:59 대실 = 이미 입실한 손님
  const day = await addBooking({
    kind: 'dayuse', channel: 'cash', guestName: TEST_PREFIX + '입실중손님', checkIn: TODAY, checkOut: TODAY,
    roomId: other.id, timeRange: { startHour: 0, endHour: 23 },
  });
  await designate(target.id, true);
  const got = (await api('/api/bookings')).body.find(b => b.id === day.id);
  assert.equal(got.roomId, other.id, '이미 들어간 대실은 건드리지 않는다');
  assert.deepEqual(await queueIds(), [target.id], '줄 방은 손님을 못 받아 그대로 남는다');
  await designate(target.id, false);
});

test('3-1 순서 — 입실 시각이 빠른 손님 먼저, 같은 시각이면 앞쪽 호실에 배정된 손님 먼저(미배정은 맨 뒤)', { skip: !CAN_USE_LATER_TIME }, async () => {
  const qa = await freeRoom();
  const qb = await freeRoom();
  const front = await freeRoom();
  const front2 = await freeRoom();
  const byId = async (id) => (await api('/api/bookings')).body.find(b => b.id === id);
  // ① 시각이 빠른 미배정 손님(B)이, 더 늦은 시각이지만 이미 앞쪽 방에 있는 손님(A)보다 먼저 줄 방을 받는다
  const aLate = await addBooking({
    kind: 'dayuse', channel: 'cash', guestName: TEST_PREFIX + '늦은앞방', checkIn: TODAY, checkOut: TODAY,
    roomId: front.id, timeRange: laterTime(180),
  });
  const bEarly = await addBooking({
    kind: 'dayuse', channel: 'cash', guestName: TEST_PREFIX + '빠른미배정', checkIn: TODAY, checkOut: TODAY,
    timeRange: laterTime(60), noAutoAssign: true,
  });
  await designate(qa.id, true);
  assert.equal((await byId(bEarly.id)).roomId, qa.id, '입실 시각이 빠른 손님이 먼저 줄 방을 받는다');
  assert.equal((await byId(aLate.id)).roomId, front.id, '늦은 손님은 그대로');
  assert.deepEqual(await queueIds(), [], '줄 방 하나에 한 팀만 — 들어가면 표시는 사라진다');
  // ①에서 만든 대실은 아직 입실 전이라 다음 지정때 또 후보가 된다 — 시나리오를 가르려고 취소한다
  for (const id of [bEarly.id, aLate.id]) {
    await api('/api/bookings/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'cancelled' }) });
  }
  // ② 같은 시각이면 앞쪽 호실에 이미 배정된 손님(C)이 미배정 손님(D)보다 먼저
  const cFront = await addBooking({
    kind: 'dayuse', channel: 'cash', guestName: TEST_PREFIX + '같은시각앞방', checkIn: TODAY, checkOut: TODAY,
    roomId: front2.id, timeRange: laterTime(120),
  });
  const dUn = await addBooking({
    kind: 'dayuse', channel: 'cash', guestName: TEST_PREFIX + '같은시각미배정', checkIn: TODAY, checkOut: TODAY,
    timeRange: laterTime(120), noAutoAssign: true,
  });
  await designate(qb.id, true);
  assert.equal((await byId(cFront.id)).roomId, qb.id, '같은 시각이면 앞쪽 호실에 배정된 손님 먼저');
  assert.equal((await byId(dUn.id)).roomId, null, '미배정 손님은 줄 방이 남아 있지 않아 그대로 미배정');
  assert.equal((await byId(dUn.id)).assignment, 'unassigned');
});

test('3-1 줄 방이 옮겨 놓은 대실은 다른 줄 방을 지정해도 따라가지 않는다(방마이 옮겨 다니지 않음)', { skip: !CAN_USE_LATER_TIME }, async () => {
  const q1 = await freeRoom();
  const q2 = await freeRoom();
  const day = await addBooking({
    kind: 'dayuse', channel: 'cash', guestName: TEST_PREFIX + '안옮겨짐', checkIn: TODAY, checkOut: TODAY,
    timeRange: laterTime(90), noAutoAssign: true,
  });
  await designate(q1.id, true);
  const first = (await api('/api/bookings')).body.find(b => b.id === day.id);
  assert.equal(first.roomId, q1.id, '첫 줄 방으로 들어간다');
  // 두 번째 줄 방을 지정해도 그 손님은 첫 줄 방에 그대로 — 줄 방만 남는다
  const second = await designate(q2.id, true);
  assert.equal(second.assignments.length, 0, '이미 줄 방이 옮긴 손님은 다시 옮기지 않는다');
  assert.equal((await api('/api/bookings')).body.find(b => b.id === day.id).roomId, q1.id);
  assert.deepEqual(await queueIds(), [q2.id], '두 번째 줄 방은 손님을 기다리며 남아 있다');
});

// ───────────────────────────────────────── 3-2 표시(숙박과 2단) · 생명주기
test('3-2 숙박이 배정된 방에도 줄 방은 사라지지 않고 숙박 칸 + 「대실 줄 방」 칸 2단으로 보인다 (태경님 추가 조건)', async () => {
  const room = await freeRoom();
  await designate(room.id, true);
  const stay = await addBooking({
    roomId: room.id, typeId: 'DLX', channel: 'yeogi', guestName: TEST_PREFIX + '숙박손님',
    checkIn: TODAY, checkOut: TOMORROW,
  });
  assert.equal(stay.roomId, room.id);
  assert.deepEqual(await queueIds(), [room.id], '숙박이 들어와도 줄 방은 그대로 남는다');
  // 서버가 주는 카드 수 — 예약 1칸 + 줄 방 1칸 = 2단
  const cell = await roomCellCount(room.id);
  assert.equal(cell.bookingCount, 1);
  assert.equal(cell.cellCount, 2, '2단으로 보인다');
  assert.equal(cell.queue.title, `${room.number}호 대실 줄 방`);
  // 화면 모듈(room-card.js)도 같은 2단을 만든다 — 위에 줄 방, 아래에 숙박
  const card = RoomCard.buildCard({
    room, hits: [{ ...stay }], formatName: (n) => n, date: TODAY, queue: { title: `${room.number}호 대실 줄 방` },
  });
  assert.equal(card.cellCount, 2);
  assert.equal(card.queueCount, 1);
  assert.equal(card.cells[0].queueRoom, true, '줄 방 칸이 위');
  assert.equal(card.cells[1].kind, 'stay', '숙박 칸이 아래');
  assert.equal(card.cells.length > 1, true, '한 방 카드 안에 위·아래 2단으로 쌓인다');
});

test('3-2 숙박이 배정된 채 영업일이 지나면 사라지고, 비어 있으면 하루가 지나도 유지된다', async () => {
  // 지난 영업일에 지정된 상태를 만들고 서버를 다시 켜서 '하루 지남'을 재현한다.
  const withStay = await freeRoom();
  const empty = await freeRoom();
  await designate(withStay.id, true);
  await designate(empty.id, true);
  await addBooking({ roomId: withStay.id, typeId: 'DLX', channel: 'cash', guestName: TEST_PREFIX + '지난숙박', checkIn: TODAY, checkOut: TOMORROW });
  await stopServer();
  // state.json 의 지정일을 어제로 돌린다 = 하루가 지난 상태
  const st = readState();
  for (const e of st.dayuseQueue) e.fromDate = YESTERDAY;
  fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2));
  await startServer();
  const ids = await queueIds();
  assert.deepEqual(ids, [empty.id], '숙박이 있던 방은 정리되고, 빈 방은 하루가 지나도 유지된다');
  const after = readState();
  const gone = after.dayuseQueue.find(e => e.roomId === withStay.id);
  assert.equal(gone, undefined, '숙박 채로 하루 지난 줄 방은 state에서도 사라진다');
  const del = after.calendarWrites.filter(w => w.bookingId === dayuseQueueLib.queueKey(withStay.id) && w.action === 'delete');
  assert.equal(del.length >= 1, true, '오늘자 줄 방 일정도 정리한다');
  // 유지된 줄 방은 오늘 날짜 일정이 살아 있다
  const kept = after.dayuseQueue.find(e => e.roomId === empty.id);
  assert.ok(kept.calendar && kept.calendar[TODAY], '오늘 날짜 일정 기록 유지');
  assert.equal(kept.fromDate, YESTERDAY, '지정일은 처음 그대로(매일 새 날짜로 일정만 다시 적는다)');
});

// ────────────────────────────────────── 3-3 파서·동기화·화면 예외(오인 방지)
test('3-3 「000호 대실 줄 방」 일정은 예약·미배정·일반 일정 어디에도 잡히지 않는다', () => {
  const title = '302호 대실 줄 방';
  assert.equal(parseCalendarTitle(title), null, '예약 제목으로 읽지 않는다');
  assert.equal(parseCalendarTitle('302호 대실줄방'), null);
  // 캘린더 → StayOps 동기화: 새 예약을 만들지 않고 이유를 남긴다
  const ev = { id: 'ev-queue-1', summary: title, start: { date: TODAY }, end: { date: TOMORROW } };
  const n = calsync.normalizeEvent(ev, [{ id: 'DLX', basePrice: 85000 }], [{ id: 'R302', number: '302', typeId: 'DLX' }]);
  assert.equal(n.skip, true);
  assert.match(n.reason, /대실 줄 방/);
  const report = calsync.reconcile({ bookings: [], nextBooking: 1 }, {
    events: [ev], roomTypes: [{ id: 'DLX', basePrice: 85000 }], rooms: [{ id: 'R302', number: '302', typeId: 'DLX' }],
    today: TODAY, window: { from: TODAY, to: TOMORROW },
  });
  assert.equal(report.counts.created, 0, '예약이 생기지 않는다');
  assert.equal(report.counts.excluded, 1);
  // 일반 일정(점검·청소) 카드에도 올리지 않는다 — StayOps가 호실 카드에 직접 그린다
  const g = calevents.normalizeEvent(ev);
  assert.equal(g.skip, true);
  const collected = calevents.collect([ev]);
  assert.equal(collected.events.length, 0);
});

test('3-3 순수 규칙 — 생명주기·후보·순서·롱프레스·팝업 메뉴', () => {
  const stay = (roomId, from, to) => ({ id: 'S1', roomId, kind: 'stay', status: 'confirmed', checkIn: from, checkOut: to });
  const day = (id, roomId, h) => ({ id, roomId, kind: 'dayuse', status: 'confirmed', checkIn: TODAY, checkOut: TODAY, timeRange: { startHour: h, endHour: h + 2 } });
  // 대실이 실제로 들어가면 사라진다
  let ev = dayuseQueueLib.evaluate([{ roomId: 'R302', fromDate: TODAY }], { bookings: [day('D1', 'R302', 15)], today: TODAY });
  assert.equal(ev.kept.length, 0);
  assert.equal(ev.removed[0].reason, 'replaced-by-dayuse');
  // 숙박이 배정된 날(같은 영업일)에는 남는다 — 태경님 추가 조건
  ev = dayuseQueueLib.evaluate([{ roomId: 'R302', fromDate: TODAY }], { bookings: [stay('R302', TODAY, TOMORROW)], today: TODAY });
  assert.equal(ev.kept.length, 1);
  // 숙박이 배정된 채 하루 지나면 사라진다
  ev = dayuseQueueLib.evaluate([{ roomId: 'R302', fromDate: YESTERDAY }], { bookings: [stay('R302', TODAY, TOMORROW)], today: TODAY });
  assert.equal(ev.kept.length, 0);
  assert.equal(ev.removed[0].reason, 'stay-passed-day');
  // 비어 있으면 하루가 지나도 유지
  ev = dayuseQueueLib.evaluate([{ roomId: 'R302', fromDate: YESTERDAY }], { bookings: [], today: TODAY });
  assert.equal(ev.kept.length, 1);
  // 후보: 미배정·아직 입실 전만. 입실 지난 사람·시간 없는 사람은 제외
  const list = [
    day('D_un', null, 20),
    { ...day('D_past', 'R307', 0) },
    { id: 'D_notime', roomId: 'R308', kind: 'dayuse', status: 'confirmed', checkIn: TODAY, checkOut: TODAY },
    // 이미 줄 방이 옮겨 놓은 손님(그 방에 그대로 있음)은 후보가 아니다 — 방마이 옮겨 다니지 않게
    { ...day('D_queued', 'R309', 21), queuedRoomId: 'R309' },
  ];
  const cand = dayuseQueueLib.candidates(list, { today: TODAY, nowMinutes: 12 * 60 });
  assert.deepEqual(cand.map(b => b.id), ['D_un'], '미배정만 대상(입실 지난 사람·시간 없는 사람은 제외)');
  // 순서: 입실 시각 → 앞쪽 호실 → 미배정 맨 뒤
  const sorted = dayuseQueueLib.sortCandidates([
    day('late', 'R301', 21), day('earlyB', 'R303', 15), day('earlyA', 'R307', 15),
    { ...day('un', null, 15) },
  ]);
  assert.deepEqual(sorted.map(b => b.id), ['earlyB', 'earlyA', 'un', 'late'], '시각 먼저, 같으면 앞쪽 호실, 미배정은 같은 시각에서 맨 뒤');
  // 롱프레스 1초 규칙
  assert.equal(RoomPress.isLongPress({ heldMs: 999, movedPx: 0 }), false);
  assert.equal(RoomPress.isLongPress({ heldMs: 1000, movedPx: 0 }), true);
  assert.equal(RoomPress.isLongPress({ heldMs: 3000, movedPx: 12 }), false, '움직이면 롱프레스 아님');
  // 팝업 메뉴 — 빈 방은 배정 + 줄 방 지정, 예약 있는 방은 줄 방만
  assert.deepEqual(RoomPress.menuItems({ free: true, on: false, hasUnassigned: true }).map(i => i.id), ['assign', 'queue']);
  assert.deepEqual(RoomPress.menuItems({ free: false, on: false }).map(i => i.id), ['queue']);
  assert.equal(RoomPress.menuItems({ on: false })[0].label, '대실 줄 방으로 지정');
  assert.equal(RoomPress.menuItems({ free: true, on: true })[1].label, '대실 줄 방 해제');
  // 오늘(영업일)이 아닌 날짜에는 표시하지 않는다
  assert.equal(RoomPress.queueOn([{ roomId: 'R302' }], { roomId: 'R302', date: TOMORROW, today: TODAY }), null);
  assert.ok(RoomPress.queueOn([{ roomId: 'R302' }], { roomId: 'R302', date: TODAY, today: TODAY }));
});

test('화면 — 「대실 줄 방」 칸·톡/꾹 팝업·1초 롱프레스가 화면에 붙어 있다', () => {
  const PUBLIC = path.join(__dirname, '..', 'public');
  const appSrc = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
  // 칸: 대실과 같은 색 + 가운데 '대실 줄 방' 글자, 끌 수 없는 칸
  assert.match(appSrc, /function queueCellHtml/);
  assert.match(appSrc, /draggable="false"[^>]*data-queue-room="1"/);
  assert.match(appSrc, /rc-queue-title">\$\{escHtml\(label\)\}/);
  // 숙박과 함께 2단 — room-card.js에 queue 칸을 넘긴다
  assert.match(appSrc, /date: baseDate, queue: queueOn \? \{ title: queueOn\.title \} : null/);
  assert.match(appSrc, /cells\.length > 1 \? ' two-tier'/);
  // 톡(번 방)·1초 꾹(예약 있는 방) → 같은 팝업
  assert.match(appSrc, /function openRoomMenu/);
  assert.match(appSrc, /function toggleDayuseQueue/);
  assert.match(appSrc, /\/api\/rooms\/' \+ encodeURIComponent\(roomId\) \+ '\/dayuse-queue'/);
  assert.match(appSrc, /function bindRoomLongPress/);
  assert.match(appSrc, /RoomPress\.isLongPress\(\{ heldMs, movedPx \}\)/);
  assert.match(html, /id="roomMenuModal"/);
  assert.match(html, /id="roomMenuBody"/);
  // 모듈은 화면 스크립트(app.js)보다 먼저 실린다
  assert.match(html, /room-press\.js\?v=\d{8}[a-z]?"/);
  assert.ok(html.indexOf('room-press.js') > 0 && html.indexOf('room-press.js') < html.lastIndexOf('app.js'), 'room-press.js가 app.js 앞에 실린다');
  // 대실과 같은 색(연한 파랑) 블록
  const at = css.indexOf('.room-card.queue-room{');
  assert.ok(at > 0, '대실 줄 방 칸 스타일이 없습니다');
  const block = css.slice(at, at + 400);
  assert.match(block, /#eff6ff/);
  assert.match(block, /#dbeafe/);
  assert.match(css, /\.rc-queue-title\{[^}]*font-weight:900/);
});
