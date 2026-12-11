// StayOps API tests — Node built-in only. Run: npm test  (node --test test/)
// Each test file run starts a fresh server on a temp STATE_FILE, so the
// real data/state.json is never touched by tests.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3457;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-test-'));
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

test('status: 해밀스테이, 16실, 영속 저장 켜짐', async () => {
  const { status, body } = await api('/api/status');
  assert.equal(status, 200);
  assert.equal(body.motelName, '해밀스테이');
  assert.equal(body.roomsTotal, 16);
  assert.equal(body.persisted, true);
  assert.equal(body.stateFile, 'data/state.json');
  assert.equal(body.overbookedCount, 0);
});

test('rooms: 실제 호실 16실 (304·504 없음), 확정 타입 14 디럭스 + 2 미니룸', async () => {
  const { body } = await api('/api/rooms');
  assert.equal(body.rooms.length, 16);
  assert.deepEqual(body.rooms.map(r => r.number), ['301', '302', '303', '305', '306', '307', '308', '309', '501', '502', '503', '505', '506', '507', '508', '509']);
  // 2026-12-11 확정: 301~308 · 501~508 = 디럭스, 309 · 509 = 미니룸
  assert.deepEqual(body.rooms.filter(r => r.typeId === 'MINI').map(r => r.number), ['309', '509']);
  assert.deepEqual(body.rooms.filter(r => r.typeId === 'DLX').map(r => r.number),
    ['301', '302', '303', '305', '306', '307', '308', '501', '502', '503', '505', '506', '507', '508']);
  assert.equal(body.rooms.every(r => r.typeId === 'DLX' || r.typeId === 'MINI'), true, '타입 미확인 객실이 없어야 함');

  // 층 정보: 3층 8실, 5층 8실 (화면 층별 배치용)
  assert.equal(body.rooms.filter(r => r.floor === 3).length, 8);
  assert.equal(body.rooms.filter(r => r.floor === 5).length, 8);
  assert.equal(body.roomTypes.find(t => t.id === 'DLX').basePrice, 85000);
  assert.equal(body.roomTypes.find(t => t.id === 'MINI').basePrice, 45000);
});

test('겹치는 예약은 다른 빈 호실로 재배정 (409 거부 안 함)', async () => {
  // B0001이 R302호 2026-12-11~13을 쓰고 있다. 같은 방·같은 날짜로
  // 예약하면 빈 호실로 재배정되고 roomChanged로 기록된다.
  const { status, body } = await api('/api/bookings', json({
    roomId: 'R302', channel: 'naver', guestName: '재배정테스트', checkIn: '2026-12-11', checkOut: '2026-12-13',
  }));
  assert.equal(status, 201);
  assert.equal(body.roomChanged, true);
  assert.equal(body.originalRoomId, 'R302');
  assert.notEqual(body.roomId, 'R302');
  assert.equal(body.overbooked, false);
  // 재배정된 방에 실제로 들어갔는지 확인
  const list = await api('/api/bookings?from=2026-12-11&to=2026-12-13');
  const mine = list.body.find(b => b.id === body.id);
  assert.equal(mine.roomId, body.roomId);
  assert.equal(mine.overbooked, false);
});

test('없는 객실은 400 (없는 4호 304 포함)', async () => {
  for (const roomId of ['R999', 'R304', 'R504']) {
    const { status } = await api('/api/bookings', json({
      roomId, checkIn: '2026-12-20', checkOut: '2026-12-21',
    }));
    assert.equal(status, 400, roomId + ' should be rejected');
  }
});

test('샘플 예약은 모두 실제 있는 호실을 가리킨다', async () => {
  const rooms = (await api('/api/rooms')).body.rooms.map(r => r.id);
  const bookings = (await api('/api/bookings')).body;
  assert.ok(bookings.length > 0);
  for (const b of bookings) assert.ok(rooms.includes(b.roomId), b.id + ' → ' + b.roomId + ' 없음');
});

test('가격 시뮬레이션: 미니룸 잔여 1실이면 +15% + 주말 +10% (dry-run)', async () => {
  // 2026-12-12(토) 미니룸: 309만 점유 → 잔여 1실 → rule-1(+15%)과 rule-2(주말 +10%) 둘 다 적용
  const { status, body } = await api('/api/pricing/simulate', json({ date: '2026-12-12', typeId: 'MINI' }));
  assert.equal(status, 200);
  assert.equal(body.dryRun, true);
  assert.equal(body.basePrice, 45000);
  assert.equal(body.total, 2);
  assert.equal(body.price, 56925); // 45000 * 1.15 * 1.10
  assert.equal(body.remaining, 1);
  const agoda = body.channels.find(c => c.id === 'agoda');
  assert.equal(agoda.open, false);
});

test('예약 추가 → state.json 저장 → 서버 재시작 후에도 유지', async () => {
  const { status, body } = await api('/api/bookings', json({
    roomId: 'R508', channel: 'manual', guestName: '영속테스트', checkIn: '2026-12-20', checkOut: '2026-12-22',
  }));
  assert.equal(status, 201);
  assert.ok(body.id.startsWith('B'));
  // state.json 파일에 실제로 기록됐는지 확인
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.ok(saved.bookings.some(b => b.id === body.id && b.guestName === '영속테스트'));
  // 재시작
  await stopServer();
  await startServer();
  const after = await api('/api/bookings?from=2026-12-20&to=2026-12-22');
  assert.ok(after.body.some(b => b.id === body.id));
  // 취소도 영속
  const cancelled = await api('/api/bookings/' + body.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'cancelled' }) });
  assert.equal(cancelled.body.status, 'cancelled');
  const saved2 = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.equal(saved2.bookings.find(b => b.id === body.id).status, 'cancelled');
});

test('가격 규칙·경쟁 모텔 변경도 state.json에 저장', async () => {
  const rule = await api('/api/pricing/rules', json({ name: '테스트 규칙', threshold: 1, compare: '<=', scope: 'type', raisePct: 5 }));
  assert.equal(rule.status, 201);
  const comp = await api('/api/competitors', json({ name: '테스트모텔', distanceKm: 1.0, prices: { weekday: 50000, weekend: 60000, sameDay: 55000 } }));
  assert.equal(comp.status, 201);
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.ok(saved.pricingRules.some(r => r.id === rule.body.id));
  assert.ok(saved.competitors.some(c => c.id === comp.body.id));
});

test('동기화 상태: 키 없으면 전부 미설정(dry-run)', async () => {
  const { body } = await api('/api/sync/status');
  assert.equal(body.dryRun, true);
  for (const a of body.adapters) {
    assert.equal(a.configured, false, a.channel + ' should be unconfigured without env keys');
  }
  const run = await api('/api/sync/run', json({}));
  assert.equal(run.body.dryRun, true);
  assert.equal(run.body.applied, false);
  assert.equal(run.body.results.naver.sync, 'skipped');
});

test('.ics 확정: 빈 방 자동 배정, 중복은 conflicts로', async () => {
  const first = await api('/api/calendar/ics/confirm', json({
    events: [{ summary: 'ICS 테스트', checkIn: '2026-12-23', checkOut: '2026-12-24', typeId: 'DLX' }],
  }));
  assert.equal(first.body.created, 1);
  assert.equal(first.body.bookings[0].channel, 'google');
  assert.equal(first.body.bookings[0].source, 'ics');
  // 같은 날짜·같은 객실로 다시 확정하면 충돌
  const second = await api('/api/calendar/ics/confirm', json({
    events: [{ summary: 'ICS 중복', checkIn: '2026-12-23', checkOut: '2026-12-24', typeId: 'DLX', roomId: first.body.bookings[0].roomId }],
  }));
  assert.equal(second.body.created, 0);
  assert.equal(second.body.conflictCount, 1);
  assert.equal(second.body.conflicts.length, 1);
});
