// StayOps — 상품 타입(요금) vs 배정 호실 타입(재고) 분리 테스트.
//
// 사장 확정(2026-12-11): 미니룸을 결제한 손님을 디럭스 호실에 배정할 수 있다.
//  - 예약의 상품/요금 타입(bookings[].typeId)은 제목의 '미니' 기준으로 유지된다.
//  - 잔여 객실(재고)은 실제 배정된 호실의 타입 기준으로 차감된다.
// 그래서 "미니 손님이 묵는 305호(디럭스)"는 디럭스 잔여에서 빠지고,
// 미니룸(309·509) 잔여는 줄지 않는다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3497;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-room-type-token-1234';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-roomtype-'));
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
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const sim = (date, typeId) => api('/api/pricing/simulate', json({ date, typeId }));

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('미니 예약을 디럭스 호실(305)에 배정: 요금은 미니, 디럭스 재고만 차감', async () => {
  const date = '2027-05-01';
  const next = '2027-05-02';
  // 미니룸 2실(309·509)을 미니 예약으로 채운 뒤, 3번째 미니 예약은 미배정이 된다.
  const m1 = await api('/api/bookings', json({ typeId: 'MINI', channel: 'yeogi', guestName: '미니1', checkIn: date, checkOut: next }));
  const m2 = await api('/api/bookings', json({ typeId: 'MINI', channel: 'naver', guestName: '미니2', checkIn: date, checkOut: next }));
  assert.equal(m1.body.roomId, 'R309');
  assert.equal(m2.body.roomId, 'R509');
  const m3 = await api('/api/bookings', json({ typeId: 'MINI', channel: 'agoda', guestName: '미니-디럭스배정', checkIn: date, checkOut: next }));
  assert.equal(m3.status, 201);
  assert.equal(m3.body.assignment, 'unassigned');
  assert.equal(m3.body.typeId, 'MINI');
  assert.equal(m3.body.pricePerNight, 45000);

  // 배정 전: 디럭스 14실 전부 빈 방, 미니는 2실 모두 사용 중
  let d = await sim(date, 'DLX');
  assert.equal(d.body.total, 14);
  assert.equal(d.body.remaining, 14);
  let m = await sim(date, 'MINI');
  assert.equal(m.body.total, 2);
  assert.equal(m.body.remaining, 0);

  // 미배정 미니 손님을 빈 디럭스 호실 305에 배정한다.
  const assign = await api(`/api/bookings/${m3.body.id}/assign-room`, json({ roomId: 'R305' }));
  assert.equal(assign.status, 200, JSON.stringify(assign.body));
  assert.equal(assign.body.booking.roomId, 'R305');
  assert.equal(assign.body.booking.assignment, 'assigned');
  // 상품/요금 타입은 미니 그대로 (예전에는 호실 타입 DLX로 덮어썼다)
  assert.equal(assign.body.booking.typeId, 'MINI');
  assert.equal(assign.body.booking.pricePerNight, 45000);
  assert.equal(assign.body.productTypeId, 'MINI');
  assert.equal(assign.body.roomTypeId, 'DLX');
  // 캘린더 제목도 '305미니-…' (호실만 붙고 타입은 미니)
  assert.match(assign.body.calendarTitle, /^305미니-/);

  // 재고: 디럭스 13실(305 점유) / 미니 0실 (309·509 점유, 305는 미니 재고에 영향 없음)
  d = await sim(date, 'DLX');
  assert.equal(d.body.remaining, 13);
  m = await sim(date, 'MINI');
  assert.equal(m.body.remaining, 0);

  // 예약 목록에도 미니 45,000원으로 남아 있어야 한다.
  const list = await api(`/api/bookings?from=${date}&to=${next}`);
  const saved = list.body.find(b => b.id === m3.body.id);
  assert.equal(saved.roomId, 'R305');
  assert.equal(saved.typeId, 'MINI');
  assert.equal(saved.pricePerNight, 45000);

  // 호실판에서도 305호는 디럭스 호실로 표시된다(방 타입은 호실 고유 속성).
  const grid = await api(`/api/rooms/grid?date=${date}`);
  const r305 = grid.body.floors.flatMap(f => f.rooms).find(r => r.id === 'R305');
  assert.equal(r305.typeId, 'DLX');
  assert.equal(r305.status, 'occupied');
  assert.equal(r305.booking.guestName, '미니-디럭스배정');
});

test('디럭스 예약은 디럭스 재고에서 차감 (기준 확인)', async () => {
  const date = '2027-05-03';
  const b = await api('/api/bookings', json({ typeId: 'DLX', channel: 'manual', guestName: '디럭스손님', checkIn: date, checkOut: '2027-05-04' }));
  assert.equal(b.body.roomId, 'R301');
  assert.equal(b.body.typeId, 'DLX');
  const d = await sim(date, 'DLX');
  assert.equal(d.body.remaining, 13);
  const m = await sim(date, 'MINI');
  assert.equal(m.body.remaining, 2);
});

test('캘린더 "305미니-…" 동기화: 방은 디럭스, 요금·상품은 미니, 재고는 디럭스 차감', async () => {
  const date = '2027-06-05';
  const r = await api('/api/calendar/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-stayops-bridge': TOKEN },
    body: JSON.stringify({
      events: [{
        id: 'ev-mini-in-dlx', summary: '305미니-박미니(때)도', status: 'confirmed',
        start: { date }, end: { date: '2027-06-06' },
      }],
      window: { from: '2027-06-01', to: '2027-07-01' },
    }),
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.counts.created, 1);
  const b = r.body.created[0];
  assert.equal(b.roomId, 'R305');
  assert.equal(b.typeId, 'MINI', '제목의 미니가 상품 타입이어야 함');
  // 금액은 제목에 없다 — 캘린더 유입 예약은 금액을 지어내지 않는다(태경님 2026-12-16 "싹 빼").
  assert.equal(b.pricePerNight, null);
  assert.equal(b.totalPrice, 0);

  const d = await sim(date, 'DLX');
  assert.equal(d.body.remaining, 13, '미니 손님이 묵는 305호는 디럭스 재고에서 빠져야 함');
  const m = await sim(date, 'MINI');
  assert.equal(m.body.remaining, 2, '미니룸 309·509는 비어 있으므로 미니 재고는 그대로');
});
