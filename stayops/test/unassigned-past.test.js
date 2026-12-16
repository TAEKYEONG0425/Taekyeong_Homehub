// 과거 미배정 제외 테스트 — Node 내장만 사용. Run: npm test
//
// 태경님 지적(2026-12-15): "10/26 김하슬린, 11/02 이성우처럼 이미 지난 미배정이
//   계속 미배정 3건으로 뜬다." → 영업일(today, 11시 기준)보다 앞선 미배정은
//   건수·팝업·월간 빨간 동그라미·주간 빨간 점 어디에도 나오면 안 된다.
//   단, 오늘 밤 묵는 연박(checkOut > today)과 오늘 체크인은 그대로 남는다.
//
// 1부: 판정 함수(unassigned-filter.js) 단위 테스트 — 실제 운영에 있던 건 그대로.
// 2부: 서버 API — 과거 미배정을 만들어도 /api/status 집계·호실판 목록에서 빠지고,
//      /api/bookings(원본 데이터)에는 그대로 남는지(무손실) 확인한다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const U = require('../public/unassigned-filter.js');
const D = require('../lib/dates');

const TODAY = '2026-12-15'; // 영업일

// ---- 1부: 판정 함수 ---------------------------------------------------------
// 실제 운영 state.json에 남아 있던 미배정 3건 + 경계값
const REAL = [
  { id: 'B0454', kind: 'stay', checkIn: '2026-10-26', checkOut: '2026-10-27' }, // 302호 김하슬린 — 과거
  { id: 'B0503', kind: 'stay', checkIn: '2026-11-02', checkOut: '2026-11-03' }, // 이성우 — 과거
  { id: 'B0573', kind: 'stay', checkIn: '2026-12-25', checkOut: '2026-12-26' }, // 심지윤 — 앞날
];

test('이미 지난 미배정(10/26 김하슬린, 11/02 이성우)은 과거로 판정', () => {
  assert.equal(U.isPast(REAL[0], TODAY), true);
  assert.equal(U.isPast(REAL[1], TODAY), true);
  assert.equal(U.isPast(REAL[2], TODAY), false);
});

test('과거 건은 어느 날짜의 미배정 목록에도 남지 않는다', () => {
  const live = U.upcoming(REAL, TODAY);
  assert.deepEqual(live.map(u => u.id), ['B0573']);
  for (const d of ['2026-10-26', '2026-11-02', '2026-12-15', '2026-12-25']) {
    assert.ok(!U.onDate(live, d).some(u => u.id === 'B0454' || u.id === 'B0503'), d);
  }
  assert.deepEqual(U.onDate(live, '2026-12-25').map(u => u.id), ['B0573']);
});

test('오늘 체크인은 남고 오늘 체크아웃·어제 건은 빠진다', () => {
  const inToday = { id: 'A', kind: 'stay', checkIn: TODAY, checkOut: '2026-12-16' };
  const outToday = { id: 'B', kind: 'stay', checkIn: '2026-12-14', checkOut: TODAY };
  const yesterday = { id: 'C', kind: 'stay', checkIn: '2026-12-14', checkOut: TODAY };
  assert.equal(U.isPast(inToday, TODAY), false);
  assert.equal(U.isPast(outToday, TODAY), true);
  assert.equal(U.isPast(yesterday, TODAY), true);
});

test('아직 지나지 않은 연박(투숙 중)은 남는다 — checkOut > today', () => {
  const staying = { id: 'D', kind: 'stay', checkIn: '2026-12-13', checkOut: '2026-12-16' };
  const endsToday = { id: 'E', kind: 'stay', checkIn: '2026-12-13', checkOut: '2026-12-15' };
  assert.equal(U.isPast(staying, TODAY), false);
  assert.equal(U.isPast(endsToday, TODAY), true);
});

test('대실은 그날 하루 — 지난 날 대실은 빠지고 오늘 대실은 남는다', () => {
  const past = { id: 'F', kind: 'dayuse', checkIn: '2026-12-14', checkOut: '2026-12-14' };
  const today = { id: 'G', kind: 'dayuse', checkIn: TODAY, checkOut: TODAY };
  assert.equal(U.isPast(past, TODAY), true);
  assert.equal(U.isPast(today, TODAY), false);
  // 서버 원본 kind=dayuse, 화면 카드 stayType='대실' 둘 다 같은 판정
  assert.equal(U.isPast({ id: 'H', stayType: '대실', checkIn: '2026-12-14' }, TODAY), true);
});

test('날짜를 모르는 미배정은 과거로 단정하지 않는다(숨기면 영영 놓친다)', () => {
  assert.equal(U.isPast({ id: 'I', kind: 'stay', checkIn: null, checkOut: null }, TODAY), false);
  assert.equal(U.isPast({ id: 'J', kind: 'stay', checkIn: '2026-12-20', checkOut: '' }, TODAY), false);
  assert.deepEqual(U.upcoming([{ id: 'I', checkIn: null }], TODAY).map(u => u.id), ['I']);
});

test('영업일 기준 — 11시 전날 판정도 같은 함수로 계산된다', () => {
  // 2026-12-15 08:00 KST = 아직 12/14 영업일. 12/14 체크아웃 건은 이 시각에 '오늘 퇴실'이 아니라 이미 끝난 건.
  const b = { id: 'K', kind: 'stay', checkIn: '2026-12-13', checkOut: '2026-12-14' };
  assert.equal(U.isPast(b, '2026-12-14'), true);
  assert.equal(U.isPast(b, '2026-12-13'), false);
});

// ---- 2부: 서버 API ---------------------------------------------------------
const PORT = 3612;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-unassigned-past-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;
let today;
let pastDay, pastIn, futureIn, stayingIn;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_CAL_WEBHOOK_DISABLED: '1' },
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

before(async () => {
  await startServer();
  const st = await api('/api/status');
  today = st.body.today;
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/, '서버가 영업일을 알려 준다');
  pastDay = D.addDays(today, -40);
  pastIn = { guestName: '과거손님', checkIn: D.addDays(today, -40), checkOut: D.addDays(today, -39), typeId: 'MINI', channel: 'cash', assignment: 'unassigned' };
  // 10/26 김하슬린 같은 건 — 오래전 체크인·체크아웃
  const a = await api('/api/bookings', json(pastIn));
  assert.equal(a.status, 201);
  assert.equal(a.body.assignment, 'unassigned', '과거 건도 예약 자체는 만들 수 있다');
  pastIn.id = a.body.id;
  // 11/02 이성우 같은 건 — 한 달 전
  const b = await api('/api/bookings', json({ guestName: '지난달손님', checkIn: D.addDays(today, -30), checkOut: D.addDays(today, -29), typeId: 'DLX', channel: 'cash', assignment: 'unassigned' }));
  assert.equal(b.status, 201);
  assert.equal(b.body.assignment, 'unassigned');
  // 앞날(12/25 심지윤 같은 건) — 남아야 한다
  futureIn = { guestName: '앞날손님', checkIn: D.addDays(today, 10), checkOut: D.addDays(today, 11), typeId: 'DLX', channel: 'cash', assignment: 'unassigned' };
  const c = await api('/api/bookings', json(futureIn));
  assert.equal(c.status, 201);
  assert.equal(c.body.assignment, 'unassigned');
  futureIn.id = c.body.id;
  // 투숙 중 연박(어제 체크인 · 내일 체크아웃) — 남아야 한다
  stayingIn = { guestName: '투숙중손님', checkIn: D.addDays(today, -1), checkOut: D.addDays(today, 1), typeId: 'MINI', channel: 'cash', assignment: 'unassigned' };
  const e = await api('/api/bookings', json(stayingIn));
  assert.equal(e.status, 201);
  assert.equal(e.body.assignment, 'unassigned');
  stayingIn.id = e.body.id;
});

after(async () => { await stopServer(); });

test('/api/status 미배정 건수에서 과거 건이 빠진다', async () => {
  const st = await api('/api/status');
  assert.equal(st.body.unassignedCount, 2, '앞날 1건 + 투숙 중 1건만 센다');
});

test('호실판 미배정 목록에도 과거 건이 없다', async () => {
  // 오늘 호실판: 투숙 중(어제 체크인·내일 체크아웃) 건만 걸리고 과거 건은 빠진다
  const g = await api('/api/rooms/grid?date=' + today);
  const ids = g.body.unassigned.map(u => u.id);
  assert.ok(!ids.includes(pastIn.id), '과거 체크인 건은 빠진다');
  assert.ok(ids.includes(stayingIn.id), '투숙 중 연박은 남는다');
  assert.equal(g.body.unassignedCount, g.body.unassigned.length);
  // 앞날 호실판: 앞날 건이 그대로 있다
  const gFuture = await api('/api/rooms/grid?date=' + futureIn.checkIn);
  assert.ok(gFuture.body.unassigned.some(u => u.id === futureIn.id), '앞날 건은 남는다');
  // 과거 날짜를 골라 봐도 이미 끝난 미배정은 내놓지 않는다
  const gPast = await api('/api/rooms/grid?date=' + pastDay);
  assert.ok(!gPast.body.unassigned.some(u => u.id === pastIn.id));
  assert.equal(gPast.body.unassignedCount, 0);
});

test('과거 건도 데이터에서는 지우지 않는다 (무손실)', async () => {
  const all = await api('/api/bookings');
  const found = all.body.find(b => b.id === pastIn.id);
  assert.ok(found, '예약 원본은 그대로 남아 있다');
  assert.equal(found.assignment, 'unassigned');
  assert.equal(found.status, 'confirmed');
});

test('화면도 같은 판정(isPast)을 쓰고 캐시 버전을 올렸다', async () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.match(app, /UnassignedFilter\.isPast\(u, unassignedDay\)/, '미배정 목록을 읽을 때 과거 건을 뺀다');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /unassigned-filter\.js\?v=20261216a/, '브라우저·웹뷰 캐시를 갱신한다');
  assert.match(html, /app\.js\?v=20261216a/);
});
