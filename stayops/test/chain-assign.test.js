// 연박 우선 배정 + 1박 손님 연쇄 이동 테스트. Run: npm test
// 태경님 확정 스펙:
//  - 연박(2박 이상)은 302·303·305·306·307·308 빈 방 우선 → 없으면 그 방의 1박 손님을
//    501~508 빈 방으로 자동 이동 후 배정
//  - 더 길거나 같은 연박이 이미 앉아 있으면 "지정된 연박 배정으로 인해 변경 불가"
// 별도 포트/임시 STATE_FILE 사용. 시드 예약과 겹치지 않는 2027-03-01~07을 쓴다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3464;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-chain-test-'));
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

const byId = async (id) => (await api('/api/bookings')).body.find(b => b.id === id);

// 제목에 호실이 없는 이벤트 → 미배정 예약으로 들어온다(실제 캘린더 흐름과 같게)
async function unassignedStay(title, start, end) {
  const r = await api('/api/import/calendar', json({ events: [{ id: 'ev-' + title, title, start, end }] }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const b = r.body.bookings[0];
  assert.equal(b.assignment, 'unassigned', JSON.stringify(b));
  return b;
}
async function stay(roomId, name, start, end) {
  const r = await api('/api/bookings', json({ roomId, channel: 'manual', guestName: name, checkIn: start, checkOut: end, typeId: 'DLX' }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('연박 → 302가 1박 손님으로 막혀 있으면 1박을 501·502로 옮기고 302에 배정', async () => {
  const oneA = await stay('R302', '일박A', '2027-03-01', '2027-03-02');
  const oneB = await stay('R302', '일박B', '2027-03-02', '2027-03-03');
  const long = await unassignedStay('디럭스-연박손님(때)', '2027-03-01', '2027-03-03');

  const res = await api(`/api/bookings/${long.id}/assign-room`, json({ roomId: 'R302' }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.booking.roomId, 'R302');
  assert.equal(res.body.movedStays.length, 2);
  const movedA = await byId(oneA.id);
  const movedB = await byId(oneB.id);
  assert.equal(movedA.roomId, 'R501');
  assert.equal(movedB.roomId, 'R502');
  // 옮겨진 1박 손님의 캘린더 제목도 새 호실로 바뀐다
  assert.match(movedA.calendarTitle, /^501/);
  assert.match(movedB.calendarTitle, /^502/);
  // 연박은 요금 타입(DLX) 유지
  assert.equal(res.body.booking.typeId, 'DLX');
});

test('더 긴 연박이 앉은 방으로는 "지정된 연박 배정으로 인해 변경 불가"', async () => {
  await stay('R303', '긴연박', '2027-04-01', '2027-04-04'); // 3박
  const short2 = await unassignedStay('디럭스-이박손님(때)', '2027-04-01', '2027-04-03'); // 2박
  const res = await api(`/api/bookings/${short2.id}/assign-room`, json({ roomId: 'R303' }));
  assert.equal(res.status, 409);
  assert.equal(res.body.error, '지정된 연박 배정으로 인해 변경 불가');
  assert.equal(res.body.code, 'long_stay_blocked');
  // 예약은 그대로 미배정
  assert.equal((await byId(short2.id)).roomId, null);
});

test('같은 길이(2박)의 연박이 앉은 방도 변경 불가', async () => {
  await stay('R305', '이박선배', '2027-05-01', '2027-05-03');
  const same = await unassignedStay('디럭스-이박후배(때)', '2027-05-01', '2027-05-03');
  const res = await api(`/api/bookings/${same.id}/assign-room`, json({ roomId: 'R305' }));
  assert.equal(res.status, 409);
  assert.equal(res.body.error, '지정된 연박 배정으로 인해 변경 불가');
});

test('자동 배정(auto)은 302~308 우선 → 1박 손님을 501~508로 옮긴다', async () => {
  // 306에는 1박, 302는 그 기간 내내 비어 있다 → 우선 방 중 302가 먼저
  await stay('R306', '일박C', '2027-06-01', '2027-06-02');
  const long = await unassignedStay('디럭스-자동손님(때)', '2027-06-01', '2027-06-03');
  const res = await api(`/api/bookings/${long.id}/assign-room`, json({ auto: true }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.booking.roomId, 'R302');
});

test('자동 배정: 우선 방이 전부 1박으로 막혀 있으면 그 1박들을 옮기고 들어간다', async () => {
  const dates = ['2027-07-01', '2027-07-02'];
  const made = [];
  const pref = ['R302', 'R303', 'R305', 'R306', 'R307', 'R308'];
  for (const room of pref) {
    for (const d of dates) {
      made.push(await stay(room, `일박-${room}-${d}`, d, nextDay(d)));
    }
  }
  const long = await unassignedStay('디럭스-막힘자동(때)', '2027-07-01', '2027-07-03');
  const res = await api(`/api/bookings/${long.id}/assign-room`, json({ auto: true }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  // 우선 방 첫 번째(302)에 들어가고, 302의 1박 2명만 옮겨진다
  assert.equal(res.body.booking.roomId, 'R302');
  assert.equal(res.body.movedStays.length, 2);
  for (const m of res.body.movedStays) {
    assert.ok(['R501', 'R502', 'R503', 'R505', 'R506', 'R507', 'R508'].includes(m.to));
  }
});

test('1박 예약은 연쇄 이동 없이 기존처럼 동작한다(다른 방으로 옮겨지지 않음)', async () => {
  await stay('R307', '일박D', '2027-08-01', '2027-08-02');
  const one = await unassignedStay('디럭스-일박신규(때)', '2027-08-01', '2027-08-02');
  const res = await api(`/api/bookings/${one.id}/assign-room`, json({ roomId: 'R307' }));
  // 1박은 연박 규칙 대상이 아니라 그 방에 그대로 배정(오버부킹 표시는 화면 몫)
  assert.equal(res.status, 200);
  assert.equal(res.body.booking.roomId, 'R307');
  assert.equal(res.body.movedStays.length, 0);
});

function nextDay(d) {
  const [y, m, dd] = d.split('-').map(Number);
  const dt = new Date(y, m - 1, dd + 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}
