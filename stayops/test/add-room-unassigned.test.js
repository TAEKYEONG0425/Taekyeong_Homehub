// + 예약 추가 모달 호실 기본값 = 미배정 — 화면 배선 + 서버 동작 검사. Run: npm test
//
// 태경님 요청(2026-12-13, 금콩 전달):
//   "+ 예약 추가를 열면 호실이 301호로 잡혀 있어서 호실을 고르지 않고 등록하면 그 방에 들어간다.
//    기본을 미배정으로 두고, 필요할 때만 호실을 고르게 해 줘."
//     → 서버는 typeId만 주면 빈 방을 자동 배정해 왔다(findFreeRoom). 화면은 이제 방을 고르지
//       않으면 noAutoAssign을 실어 보내 미배정으로 저장하고, 방을 골랐을 때만 그 방으로 넣는다.
//     기존 타입 단위 자동 배정(캘린더 동기화·API 기본값·기존 테스트)은 그대로 둔다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');

// ---- 1) 화면: 호실 칸과 기본값 ---------------------------------------------
test('모달 호실 칸(#fRoom)의 첫 항목이 미배정이고 기본 선택도 미배정이다', () => {
  const modal = html.slice(html.indexOf('id="addModal"'), html.indexOf('id="addModal"') + 3000);
  assert.match(modal, /<label>호실 <select id="fRoom"><option value="">미배정<\/option><\/select><\/label>/, '호실 칸의 첫 항목이 미배정이어야 합니다');
  assert.match(modal, /id="fRoomHint"/);
  // 캐시 버스트 — 정확한 값은 고정하지 않고 하한만 본다
  const ver = /src="app\.js\?v=(\d{8}[a-z])"/.exec(html);
  assert.ok(ver && ver[1] >= '20261213g', `app.js 캐시 버스트가 낡음: ${ver && ver[1]}`);
});

test('모달을 열면 호실 목록을 새로 채우고, 일반 [+ 예약 추가]는 미배정으로 되돌린다', () => {
  const fn = app.slice(app.indexOf('function renderAddRoomOptions'), app.indexOf('function openAddModal'));
  assert.ok(fn.length > 0, 'renderAddRoomOptions 함수가 없습니다');
  assert.match(fn, /sel\.innerHTML = '<option value="">미배정<\/option>'/);
  const open = app.slice(app.indexOf('function openAddModal'), app.indexOf('function openAddModal') + 900);
  assert.match(open, /renderAddRoomOptions\(\);/);
  // 호실 카드에서 지정해 열 때(roomId 인자)만 그 방, 아니면 ''(미배정)
  assert.match(open, /\$\('#fRoom'\)\.value = roomId && rooms\.some\(r => r\.id === roomId\) \? roomId : '';/);
  // 버튼 핸들러는 인자 없이 연다 — 늘 미배정 기본
  assert.match(app, /\$\('#addOpenBtn'\)\.onclick = \(\) => openAddModal\(\);/);
  assert.match(app, /\$\('#fabAdd'\)\.onclick = \(\) => openAddModal\(\);/);
});

test('등록할 때 호실을 골랐으면 roomId, 미배정이면 noAutoAssign을 보낸다', () => {
  const submit = app.slice(app.indexOf("$('#addForm').onsubmit"), app.indexOf("$('#addForm').onsubmit") + 3000);
  assert.match(submit, /const roomId = \$\('#fRoom'\) \? \(\$\('#fRoom'\)\.value \|\| ''\) : '';/);
  assert.match(submit, /if \(roomId\) body\.roomId = roomId;/);
  assert.match(submit, /else body\.noAutoAssign = true;/);
  // 고른 방의 타입으로 typeId를 맞춘다(호실과 상품 타입이 어긋나지 않게)
  assert.match(submit, /\(pickedRoom && pickedRoom\.typeId\) \|\| type/);
  // 등록 결과 안내도 배정된 경우와 미배정을 구분한다
  assert.match(submit, /'미배정으로 들어갔어요/);
});

// ---- 2) 서버: POST /api/bookings ------------------------------------------
const PORT = 3488;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-addroom-'));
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
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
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
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}

test('API: noAutoAssign면 빈 방이 있어도 미배정으로 저장 (숙박)', async () => {
  const r = await api('/api/bookings', json({
    typeId: 'DLX', channel: 'cash', guestName: '미배정기본', checkIn: '2027-05-10', checkOut: '2027-05-11', noAutoAssign: true,
  }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.roomId, null);
  assert.equal(r.body.assignment, 'unassigned');
  assert.equal(r.body.autoAssigned, false);
  assert.match(r.body.note || '', /미배정/);
  const grid = await api('/api/rooms/grid?date=2027-05-10');
  assert.equal(grid.status, 200);
  assert.ok(grid.body.unassigned.some(b => b.id === r.body.id), '미배정 패널에 보여야 합니다');
  // 숙박 요금·박수는 그대로 계산된다
  assert.equal(r.body.kind, 'stay');
  assert.ok(r.body.pricePerNight > 0);
});

test('API: roomId가 ""로 와도 noAutoAssign이면 미배정 (대실)', async () => {
  const r = await api('/api/bookings', json({
    roomId: '', kind: 'dayuse', channel: 'cash', guestName: '대실미배정', checkIn: '2027-05-11', checkOut: '2027-05-11',
    timeRange: { startHour: 14, endHour: 19 }, noAutoAssign: true,
  }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.roomId, null);
  assert.equal(r.body.assignment, 'unassigned');
  assert.equal(r.body.kind, 'dayuse');
  // 구글 캘린더 제목은 호실 없이 '대실-이름(현) 시각'으로 만든다
  assert.match(r.body.calendarTitle || '', /^대실-대실미배정\(현\)/);
});

test('API: 호실을 고르면 그 방으로 저장된다 (자동 배정 대신 지정)', async () => {
  const r = await api('/api/bookings', json({
    roomId: 'R305', typeId: 'DLX', channel: 'naver', guestName: '지정배정', checkIn: '2027-05-12', checkOut: '2027-05-13',
  }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.roomId, 'R305');
  assert.equal(r.body.assignment, 'assigned');
  assert.match(r.body.calendarTitle || '', /^305디럭스-지정배정/);
});

test('API: 기존 기본값(타입 단위 자동 배정)은 그대로 — 다른 경로가 깨지지 않게', async () => {
  const r = await api('/api/bookings', json({
    typeId: 'MINI', channel: 'yeogi', guestName: '자동배정유지', checkIn: '2027-05-14', checkOut: '2027-05-15',
  }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.autoAssigned, true);
  assert.ok(r.body.roomId, 'noAutoAssign이 없으면 예전처럼 빈 방을 잡는다');
});
