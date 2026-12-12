// StayOps — SMP '일괄처리' 매크로(smp-macro) 테스트.  Run: npm test
//
// 실화면 사진 4장으로 확인한 내용을 그대로 검사한다.
//   1) [좌표] 사진에서 잰 비율 좌표가 말이 되는 범위 안에 있는지
//      (도구는 왼쪽 위, 일괄처리는 그 아래, 체크박스는 16행이 일정 간격,
//       대실입실 < 숙박입실 < 퇴실 < 공실 < 닫기 순서, 예(Y)는 확인 창 안)
//   2) [순서] checkout_empty / checkin_stay / checkin_day × room / floor3 / floor5 / all
//      의 클릭 순서·개수·좌표, 400ms 간격(주입 가능)
//   3) [검증] 잘못된 action·scope·room → 400, 프런트 뷰어 미연결 → 409, 실행 중 → 409
//   4) [전달] 진짜 WebSocket 으로 붙은 가짜 프런트 PC 가 클릭을 순서대로 받는지
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const macro = require('../lib/front-viewer/smp-macro');

const ROOT = path.join(__dirname, '..');
const TOKEN = 'test-smp-macro-token-0425';
const WS_PATH = '/api/front-viewer/ws';
const STEP_MS = 5;

const C = macro.SMP_MACRO_COORDS;
const ACTION_STEP_COUNT = { checkout_empty: 5, checkin_stay: 3, checkin_day: 3 };

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 진짜 WebSocket 으로 붙는 가짜 프런트 PC 뷰어 --------------------------
class FakeAgent {
  constructor(url, protocols) {
    this.messages = [];
    this.ws = new WebSocket(url, protocols);
    this.ws.addEventListener('message', (ev) => {
      let data = null;
      try { data = JSON.parse(String(ev.data)); } catch (_) { data = null; }
      if (data) this.messages.push(data);
    });
  }
  opened() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(this));
      this.ws.addEventListener('error', () => reject(new Error('WebSocket 연결 실패')));
      setTimeout(() => reject(new Error('WebSocket 연결 시간 초과')), 6000);
    });
  }
  send(obj) { this.ws.send(JSON.stringify(obj)); }
  controls() { return this.messages.filter((m) => m && m.type === 'control'); }
  close() { try { this.ws.close(); } catch (_) { /* 무시 */ } }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-smp-macro-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let SERVER_PORT = 0;
let serverProc = null;
let serverLog = '';

async function startServer(port) {
  SERVER_PORT = port || SERVER_PORT;
  serverProc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      PORT: String(SERVER_PORT),
      STATE_FILE,
      STAYOPS_DATA_DIR: path.join(tmpDir, 'data'),
      STAYOPS_FRONT_VIEWER_TOKEN: TOKEN,
      STAYOPS_SMP_MACRO_STEP_MS: String(STEP_MS),
      STAYOPS_MANUAL_LOGIN_FAKE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (d) => { serverLog = (serverLog + d.toString()).slice(-8000); });
  serverProc.stderr.on('data', (d) => { serverLog = (serverLog + d.toString()).slice(-8000); });
  for (let i = 0; i < 100; i += 1) {
    try { const r = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/status`); if (r.ok) return; } catch (_) { /* 아직 */ }
    await sleep(150);
  }
  throw new Error(`테스트 서버가 뜨지 않았습니다: ${serverLog.slice(-500)}`);
}
async function stopServer() {
  if (!serverProc) return;
  const p = serverProc;
  serverProc = null;
  p.kill();
  await new Promise((resolve) => { p.once('exit', resolve); setTimeout(resolve, 3000); });
  await sleep(120);
}
async function postJson(p, obj) {
  const r = await fetch(`http://127.0.0.1:${SERVER_PORT}${p}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj),
  });
  let body = null;
  try { body = await r.json(); } catch (_) { body = null; }
  return { status: r.status, body };
}

let agent = null;
before(async () => {
  await startServer(await freePort());
});
after(async () => {
  if (agent) agent.close();
  await stopServer();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ==== 1) 좌표 ===============================================================
test('smp-macro: 호실 목록은 4호를 뺀 16실이고 층별 8실로 갈린다', () => {
  assert.equal(macro.SMP_ROOMS.length, 16);
  assert.deepEqual(macro.SMP_ROOMS, ['301', '302', '303', '305', '306', '307', '308', '309',
    '501', '502', '503', '505', '506', '507', '508', '509']);
  assert.equal(macro.SMP_ROOMS.includes('304'), false, '4호는 없다');
  assert.equal(macro.SMP_ROOMS.includes('504'), false, '4호는 없다');
  assert.deepEqual(macro.SCOPE_ROOMS.floor3, ['301', '302', '303', '305', '306', '307', '308', '309']);
  assert.deepEqual(macro.SCOPE_ROOMS.floor5, ['501', '502', '503', '505', '506', '507', '508', '509']);
  assert.deepEqual(macro.targetRooms('room', '302'), ['302']);
  assert.equal(macro.targetRooms('all').length, 16);
});

test('smp-macro: 도구·일괄처리 좌표는 창 왼쪽 위 메뉴 자리에 있다(사진 기준)', () => {
  const { tools, bulk } = C.menu;
  // 메뉴 막대는 클라이언트 맨 위 — 도구는 왼쪽에서 3~6%, 위에서 0.5~2.5%
  assert.ok(tools.x > 0.02 && tools.x < 0.06, `도구 x=${tools.x}`);
  assert.ok(tools.y > 0.004 && tools.y < 0.025, `도구 y=${tools.y}`);
  // 일괄처리는 도구를 누르면 아래로 열리는 드롭다운 안 — 더 오른쪽·더 아래
  assert.ok(bulk.x > tools.x && bulk.x < 0.14, `일괄처리 x=${bulk.x}`);
  assert.ok(bulk.y > tools.y + 0.03 && bulk.y < 0.10, `일괄처리 y=${bulk.y}`);
});

test('smp-macro: 팝업 체크박스 16행이 일정 간격으로 내려간다(사진 기준)', () => {
  const rows = C.popup.rows;
  assert.ok(rows.x > 0.20 && rows.x < 0.28, `체크박스 x=${rows.x}`);
  assert.ok(rows.firstY > 0.33 && rows.firstY < 0.41, `첫 행 y=${rows.firstY}`);
  assert.ok(rows.pitch > 0.018 && rows.pitch < 0.026, `행 간격=${rows.pitch}`);
  // 16행이 팝업 목록 안에서 끝나야 한다(닫기 버튼 위)
  const last = macro.rowPoint(15);
  assert.ok(last.y > rows.firstY && last.y < C.popup.buttons.close.y, `마지막 행 y=${last.y}`);
  assert.ok(Math.abs(last.y - rows.firstY) / rows.pitch > 14.5, '15칸 내려간다');
  // 행마다 y 가 정확히 간격만큼 커진다
  for (let i = 1; i < 16; i += 1) {
    const a = macro.rowPoint(i - 1), b = macro.rowPoint(i);
    assert.ok(b.y > a.y, `${i}행이 아래`);
    assert.ok(Math.abs((b.y - a.y) - rows.pitch) < 1e-9);
  }
  // 전체선택은 체크박스 열 위쪽에 있다
  assert.ok(C.popup.selectAll.y < rows.firstY, '전체선택은 첫 행보다 위');
  assert.ok(Math.abs(C.popup.selectAll.x - rows.x) < 0.05, '전체선택은 같은 열 근처');
});

test('smp-macro: 팝업 오른쪽 버튼이 위에서부터 대실입실·숙박입실·퇴실·공실·닫기 순서다', () => {
  const b = C.popup.buttons;
  assert.ok(b.dayCheckin.y < b.stayCheckin.y, '대실입실이 숙박입실 위');
  assert.ok(b.stayCheckin.y < b.checkout.y, '숙박입실이 퇴실 위');
  assert.ok(b.checkout.y < b.empty.y, '퇴실이 공실 위');
  assert.ok(b.empty.y < b.close.y, '공실이 닫기 위(닫기는 맨 아래)');
  for (const k of Object.keys(b)) {
    assert.ok(b[k].x > 0.50 && b[k].x < 0.65, `${k} x=${b[k].x}`);
    assert.ok(b[k].y > 0.25 && b[k].y < 0.90, `${k} y=${b[k].y}`);
  }
  // 확인 창 — 예(Y)가 아니오(N) 왼쪽
  assert.ok(C.popup.confirm.yes.x < C.popup.confirm.no.x, '예(Y)가 왼쪽');
  assert.ok(C.popup.confirm.yes.y > b.checkout.y, '확인 창은 퇴실 버튼 아래쪽에 뜬다');
  assert.ok(C.popup.confirm.yes.y < b.close.y, '확인 창은 닫기 위');
});

test('smp-macro: 모든 좌표가 0~1 안이다', () => {
  const all = [];
  const walk = (o) => {
    for (const v of Object.values(o)) {
      if (v && typeof v === 'object' && typeof v.x === 'number' && typeof v.y === 'number') all.push(v);
      else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(C.menu);
  walk(C.popup);
  assert.ok(all.length >= 10);
  for (const p of all) {
    assert.ok(p.x >= 0 && p.x <= 1, `x=${p.x}`);
    assert.ok(p.y >= 0 && p.y <= 1, `y=${p.y}`);
  }
});

// ==== 2) 클릭 순서 ==========================================================
test('smp-macro: 도구 → 일괄처리로 시작하고, 동작마다 마지막이 닫기다', () => {
  for (const action of macro.ACTIONS) {
    for (const scope of macro.SCOPES) {
      const steps = macro.buildSteps({ action, scope, room: '302' });
      assert.equal(steps[0].label, '도구');
      assert.equal(steps[1].label, '일괄처리');
      assert.equal(steps[steps.length - 1].label, '닫기', `${action}/${scope} 마지막은 닫기`);
      assert.equal(steps.length, 2 + (scope === 'all' ? 1 : scope === 'room' ? 1 : 8) + ACTION_STEP_COUNT[action]);
    }
  }
});

test('smp-macro: checkout_empty 는 퇴실 → 예(Y) → 공실 → 예(Y) → 닫기 순서다', () => {
  const steps = macro.buildSteps({ action: 'checkout_empty', scope: 'room', room: '302' });
  assert.deepEqual(steps.map((s) => s.label),
    ['도구', '일괄처리', '302호', '퇴실', '예(Y)', '공실', '예(Y)', '닫기']);
  assert.deepEqual(steps[2], { step: 'select', label: '302호', x: macro.rowPoint(1).x, y: macro.rowPoint(1).y });
  assert.deepEqual({ x: steps[3].x, y: steps[3].y }, C.popup.buttons.checkout);
  assert.deepEqual({ x: steps[4].x, y: steps[4].y }, C.popup.confirm.yes);
  assert.deepEqual({ x: steps[5].x, y: steps[5].y }, C.popup.buttons.empty);
  assert.deepEqual({ x: steps[6].x, y: steps[6].y }, C.popup.confirm.yes);
  assert.deepEqual({ x: steps[7].x, y: steps[7].y }, C.popup.buttons.close);
});

test('smp-macro: checkin_stay 는 숙박입실 → 예(Y) → 닫기, checkin_day 는 대실입실 → 예(Y) → 닫기', () => {
  const stay = macro.buildSteps({ action: 'checkin_stay', scope: 'room', room: '305' });
  assert.deepEqual(stay.map((s) => s.label), ['도구', '일괄처리', '305호', '숙박입실', '예(Y)', '닫기']);
  assert.deepEqual({ x: stay[3].x, y: stay[3].y }, C.popup.buttons.stayCheckin);
  const day = macro.buildSteps({ action: 'checkin_day', scope: 'room', room: '505' });
  assert.deepEqual(day.map((s) => s.label), ['도구', '일괄처리', '505호', '대실입실', '예(Y)', '닫기']);
  assert.deepEqual({ x: day[3].x, y: day[3].y }, C.popup.buttons.dayCheckin);
  assert.deepEqual(day[2], { step: 'select', label: '505호', x: macro.rowPoint(11).x, y: macro.rowPoint(11).y });
});

test('smp-macro: all 은 전체선택 한 번, floor3/floor5 는 그 층 8실을 위에서 아래로 누른다', () => {
  const all = macro.buildSteps({ action: 'checkin_stay', scope: 'all' });
  assert.equal(all[2].label, '전체선택');
  assert.deepEqual({ x: all[2].x, y: all[2].y }, C.popup.selectAll);
  assert.equal(all.filter((s) => s.step === 'select').length, 1);

  const f3 = macro.buildSteps({ action: 'checkin_day', scope: 'floor3' });
  const sel3 = f3.filter((s) => s.step === 'select');
  assert.deepEqual(sel3.map((s) => s.label), ['301호', '302호', '303호', '305호', '306호', '307호', '308호', '309호']);
  assert.deepEqual(sel3.map((s) => s.y), sel3.map((s) => s.y).slice().sort((a, b) => a - b), '위에서 아래로');

  const f5 = macro.buildSteps({ action: 'checkin_day', scope: 'floor5' });
  const sel5 = f5.filter((s) => s.step === 'select');
  assert.deepEqual(sel5.map((s) => s.label), ['501호', '502호', '503호', '505호', '506호', '507호', '508호', '509호']);
  assert.ok(sel5[0].y > sel3[0].y, '5층이 3층보다 아래');
});

test('smp-macro: 요청 객체의 room/scope 는 room 일 때만 쓴다', () => {
  const steps = macro.buildSteps({ action: 'checkin_stay', scope: 'floor3', room: 'zzz' });
  assert.equal(steps.filter((s) => s.step === 'select').length, 8, '층 단위면 room 은 무시');
  const none = macro.buildSteps({ action: 'checkin_stay', scope: 'room', room: '' });
  assert.equal(none.filter((s) => s.step === 'select').length, 1, 'room 이 비어도 한 행은 누른다');
});

// ==== 2-1) 여러 호실(rooms) ================================================
test('smp-macro: rooms 는 중복을 빼고 팝업 행 순서(301→509)대로 정렬한다', () => {
  assert.deepEqual(macro.dedupeRooms(['501', '302', '305', '302']), ['302', '305', '501']);
  assert.deepEqual(macro.dedupeRooms(['509', '301']), ['301', '509']);
  assert.deepEqual(macro.dedupeRooms(['307']), ['307']);
  assert.deepEqual(macro.dedupeRooms(['304', '302']), ['302'], '없는 호실은 검증에서 걸러지고 여기서는 빠진다');
  assert.deepEqual(macro.dedupeRooms([]), []);
});

test('smp-macro: rooms 배열만 보내도(scope 생략) 그 호실들만 위에서 아래로 누른다', () => {
  const steps = macro.buildSteps({ action: 'checkin_stay', rooms: ['501', '302', '305', '302'] });
  assert.deepEqual(steps.map((s) => s.label),
    ['도구', '일괄처리', '302호', '305호', '501호', '숙박입실', '예(Y)', '닫기']);
  assert.deepEqual(steps[2], { step: 'select', label: '302호', x: macro.rowPoint(1).x, y: macro.rowPoint(1).y });
  assert.deepEqual(steps[3], { step: 'select', label: '305호', x: macro.rowPoint(3).x, y: macro.rowPoint(3).y });
  assert.deepEqual(steps[4], { step: 'select', label: '501호', x: macro.rowPoint(8).x, y: macro.rowPoint(8).y });
  assert.equal(steps.filter((s) => s.step === 'select').length, 3, '중복 302 는 한 번만');
});

test('smp-macro: scope: rooms / room 과 rooms 배열을 함께 보내도 같은 결과다', () => {
  const want = ['도구', '일괄처리', '302호', '305호', '501호', '퇴실', '예(Y)', '공실', '예(Y)', '닫기'];
  for (const scope of ['rooms', 'room', undefined, '', 'all']) {
    const steps = macro.buildSteps({ action: 'checkout_empty', scope, room: '306', rooms: ['305', '302', '501'] });
    assert.deepEqual(steps.map((s) => s.label), want, `scope=${scope}`);
  }
  // scope 만 rooms 고 rooms 가 없으면 빈 배열 — 검증 단계에서 400 이 된다
  assert.deepEqual(macro.targetRooms('rooms'), []);
  assert.deepEqual(macro.targetRooms('rooms', '', []), []);
});

test('smp-macro: rooms 검증 — 비었거나 배열이 아니거나 16실에 없는 호실이 섞이면 400(bad_rooms)', () => {
  const bad = [
    { rooms: [] },
    { rooms: '302' },
    { rooms: 302 },
    { rooms: ['302', '304'] },
    { rooms: ['302', '999'] },
    { rooms: ['302', ''] },
    { scope: 'rooms' },
    { scope: 'rooms', room: '302' },
  ];
  for (const b of bad) {
    const out = macro.validateRequest({ action: 'checkin_stay', ...b });
    assert.ok(out, `400 이어야 함: ${JSON.stringify(b)}`);
    assert.equal(out.status, 400, JSON.stringify(b));
    assert.equal(out.code, 'bad_rooms', JSON.stringify(b));
  }
  // 16실 목록에 있는 호실만 있으면 통과 — 숫자로 보내도 문자열로 맞춰 준다
  assert.equal(macro.validateRequest({ action: 'checkin_stay', rooms: ['302', '305', '501'] }), null);
  assert.equal(macro.validateRequest({ action: 'checkin_day', scope: 'rooms', rooms: [302, 305] }), null);
  assert.equal(macro.validateRequest({ action: 'checkin_day', rooms: ['302', '302'] }), null, '중복은 허용');
});

test('smp-macro: 기존 단건·층별·전체 요청은 예전 그대로 검증을 통과한다', () => {
  for (const scope of ['room', 'floor3', 'floor5', 'all']) {
    assert.equal(macro.validateRequest({ action: 'checkin_stay', scope, room: '302' }), null, scope);
  }
  assert.equal(macro.validateRequest({ action: 'checkin_stay', scope: 'room', room: '304' }).code, 'bad_room');
  assert.equal(macro.validateRequest({ action: 'nope', rooms: ['302'] }).code, 'bad_action');
});

// ==== 3) 실행기(간격·동시 실행·실패) =========================================
function fakeHub(responses = []) {
  const sent = [];
  return {
    sent,
    control(slot, payload) {
      sent.push({ slot, ...payload });
      const r = responses[sent.length - 1];
      return r || { ok: true, status: 200, forwarded: true, slot: 'smp', action: 'click' };
    },
  };
}

test('smp-macro: 단계 사이 간격은 기본 400ms 이고 테스트에서 주입할 수 있다', async () => {
  const waits = [];
  const hub = fakeHub();
  const m = macro.createMacro({ hub, sleep: async (ms) => { waits.push(ms); }, now: () => 0 });
  assert.equal(m.stepDelayMs, 400);
  const out = await m.run({ action: 'checkin_stay', scope: 'room', room: '301' });
  assert.equal(out.ok, true);
  assert.equal(out.count, 6, '도구·일괄처리·301호·숙박입실·예·닫기');
  assert.equal(waits.length, 5, '클릭 6번이면 기다림은 5번');
  assert.deepEqual([...new Set(waits)], [400]);

  const waits2 = [];
  const m2 = macro.createMacro({ hub, stepDelayMs: 12, sleep: async (ms) => { waits2.push(ms); }, now: () => 0 });
  assert.equal(m2.stepDelayMs, 12);
  await m2.run({ action: 'checkout_empty', scope: 'all' });
  assert.deepEqual([...new Set(waits2)], [12]);
});

test('smp-macro: 실행기는 1번 창(smp)으로 clicks 를 순서대로 보낸다', async () => {
  const hub = fakeHub();
  const m = macro.createMacro({ hub, stepDelayMs: 0, sleep: async () => {} });
  const out = await m.run({ action: 'checkout_empty', scope: 'floor3' });
  assert.equal(out.ok, true);
  assert.equal(hub.sent.length, 2 + 8 + 5);
  assert.ok(hub.sent.every((c) => c.slot === 'smp' && c.action === 'click'));
  assert.deepEqual(hub.sent.map((c) => [c.x, c.y]), macro.buildSteps({ action: 'checkout_empty', scope: 'floor3' }).map((s) => [s.x, s.y]));
  assert.equal(out.clicks.length, hub.sent.length);
  assert.equal(out.rooms.length, 8);
});

test('smp-macro: 실행 중에 또 부르면 409(macro_busy)', async () => {
  const hub = fakeHub();
  let release;
  const gate = new Promise((r) => { release = r; });
  const m = macro.createMacro({ hub, stepDelayMs: 0, sleep: () => gate });
  const first = m.run({ action: 'checkin_stay', scope: 'room', room: '302' });
  await sleep(20);
  const second = await m.run({ action: 'checkin_day', scope: 'room', room: '303' });
  assert.equal(second.status, 409);
  assert.equal(second.code, 'macro_busy');
  assert.equal(second.ok, false);
  release();
  const done = await first;
  assert.equal(done.ok, true);
  // 끝난 뒤에는 다시 된다
  const third = await m.run({ action: 'checkin_day', scope: 'room', room: '303', dryRun: false });
  assert.equal(third.status, undefined);
  assert.equal(third.ok, true);
});

test('smp-macro: 중간에 전송이 실패하면 거기서 멈추고 실패한 단계를 알린다', async () => {
  const hub = fakeHub([{ ok: true, status: 200 }, { ok: true, status: 200 }, { ok: false, status: 409, code: 'front_viewer_offline', error: '끊김' }]);
  const m = macro.createMacro({ hub, stepDelayMs: 0, sleep: async () => {} });
  const out = await m.run({ action: 'checkin_stay', scope: 'room', room: '301' });
  assert.equal(out.ok, false);
  assert.equal(out.status, 409);
  assert.equal(out.code, 'front_viewer_offline');
  assert.equal(out.failedStep.index, 2);
  assert.equal(out.failedStep.label, '301호');
  assert.equal(out.clicks.length, 2);
  assert.equal(hub.sent.length, 3, '실패한 단계 뒤로는 보내지 않는다');
});

test('smp-macro: dryRun 은 좌표만 돌려주고 클릭은 보내지 않는다', async () => {
  const hub = fakeHub();
  const m = macro.createMacro({ hub, stepDelayMs: 0, sleep: async () => {} });
  const out = await m.run({ action: 'checkout_empty', scope: 'room', room: '306', dryRun: true });
  assert.equal(out.ok, true);
  assert.equal(out.dryRun, true);
  assert.equal(out.count, 8);
  assert.equal(hub.sent.length, 0, '클릭 0번');
  assert.deepEqual(out.steps.map((s) => s.label),
    ['도구', '일괄처리', '306호', '퇴실', '예(Y)', '공실', '예(Y)', '닫기']);
});

test('smp-macro: 실행기는 rooms 를 행 순서대로 하나씩 누른다', async () => {
  const hub = fakeHub();
  const waits = [];
  const m = macro.createMacro({ hub, stepDelayMs: 0, sleep: async (ms) => { waits.push(ms); } });
  const out = await m.run({ action: 'checkin_stay', rooms: ['509', '301', '305', '301'] });
  assert.equal(out.ok, true);
  assert.equal(out.scope, 'rooms');
  assert.equal(out.room, null);
  assert.deepEqual(out.rooms, ['301', '305', '509']);
  assert.equal(out.count, 2 + 3 + 3);
  assert.equal(hub.sent.length, out.count);
  assert.ok(hub.sent.every((c) => c.slot === 'smp' && c.action === 'click'));
  assert.deepEqual(hub.sent.map((c) => [c.x, c.y]), out.steps.map((s) => [s.x, s.y]));
  assert.equal(m.lastRun.rooms.length, 3);
  // 단계 사이 간격은 그대로 들어간다
  assert.equal(waits.length, out.count - 1);
});

test('smp-macro: rooms 검증 실패는 클릭을 한 번도 보내지 않는다', async () => {
  const hub = fakeHub();
  const m = macro.createMacro({ hub, stepDelayMs: 0, sleep: async () => {} });
  const out = await m.run({ action: 'checkout_empty', rooms: ['302', '304'] });
  assert.equal(out.ok, false);
  assert.equal(out.status, 400);
  assert.equal(out.code, 'bad_rooms');
  assert.equal(hub.sent.length, 0);
});

// ==== 4) HTTP ===============================================================
test('smp-macro API: 잘못된 action / scope / room 은 400', async () => {
  let r = await postJson('/api/front-viewer/smp-macro', { action: 'nope', scope: 'all' });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'bad_action');
  r = await postJson('/api/front-viewer/smp-macro', { action: 'checkin_stay', scope: 'floor4' });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'bad_scope');
  r = await postJson('/api/front-viewer/smp-macro', { action: 'checkin_stay', scope: 'room', room: '304' });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'bad_room');
  r = await postJson('/api/front-viewer/smp-macro', { action: 'checkin_stay', scope: 'room' });
  assert.equal(r.status, 400, 'room 없이 room 범위는 400');
  r = await postJson('/api/front-viewer/smp-macro', {});
  assert.equal(r.status, 400);
});

test('smp-macro API: rooms 요청도 dryRun 이면 연결 없이 좌표를 확인할 수 있다', async () => {
  let r = await postJson('/api/front-viewer/smp-macro', {
    action: 'checkout_empty', rooms: ['501', '302', '305', '302'], dryRun: true,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.scope, 'rooms');
  assert.equal(r.body.room, null);
  assert.deepEqual(r.body.rooms, ['302', '305', '501']);
  assert.equal(r.body.count, 2 + 3 + 5);
  assert.deepEqual(r.body.steps.map((s) => s.label),
    ['도구', '일괄처리', '302호', '305호', '501호', '퇴실', '예(Y)', '공실', '예(Y)', '닫기']);

  // scope: rooms 를 붙여도 같다
  r = await postJson('/api/front-viewer/smp-macro', {
    action: 'checkin_stay', scope: 'rooms', rooms: ['505', '303'], dryRun: true,
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rooms, ['303', '505']);
  assert.deepEqual(r.body.steps.map((s) => s.label),
    ['도구', '일괄처리', '303호', '505호', '숙박입실', '예(Y)', '닫기']);
});

test('smp-macro API: rooms 가 비었거나 배열이 아니거나 없는 호실이 섞이면 400', async () => {
  const cases = [
    { rooms: [] },
    { rooms: '302' },
    { rooms: ['302', '304'] },
    { rooms: ['302', '5090'] },
    { scope: 'rooms' },
    { scope: 'rooms', room: '302' },
  ];
  for (const c of cases) {
    const r = await postJson('/api/front-viewer/smp-macro', { action: 'checkin_stay', dryRun: true, ...c });
    assert.equal(r.status, 400, JSON.stringify(c));
    assert.equal(r.body.code, 'bad_rooms', JSON.stringify(c));
  }
});

test('smp-macro API: 프런트 뷰어가 연결되어 있지 않으면 409', async () => {
  assert.equal(agent, null, '아직 붙기 전');
  const r = await postJson('/api/front-viewer/smp-macro', { action: 'checkin_stay', scope: 'room', room: '302' });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'front_viewer_offline');
});

test('smp-macro API: dryRun 은 연결 없이도 좌표를 확인할 수 있다', async () => {
  const r = await postJson('/api/front-viewer/smp-macro', { action: 'checkout_empty', scope: 'room', room: '302', dryRun: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.dryRun, true);
  assert.equal(r.body.count, 8);
  assert.deepEqual(r.body.steps.map((s) => s.label), ['도구', '일괄처리', '302호', '퇴실', '예(Y)', '공실', '예(Y)', '닫기']);
});

test('smp-macro API: 프런트 PC 가 붙으면 클릭이 순서대로 전달되고 200 을 돌려준다', async () => {
  agent = new FakeAgent(`ws://127.0.0.1:${SERVER_PORT}${WS_PATH}`, ['stayops-front-viewer-v1', `stayops-token-${TOKEN}`]);
  await agent.opened();
  agent.send({ type: 'hello', hostname: 'test-pc', platform: 'win32' });
  agent.send({ type: 'slot', slot: 'smp', selected: true, title: 'SMP Ver1.40 [26029]', width: 1520, height: 830 });
  for (let i = 0; i < 60; i += 1) {
    const st = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/front-viewer/status`).then((x) => x.json());
    if (st.connected) break;
    await sleep(100);
  }
  const r = await postJson('/api/front-viewer/smp-macro', { action: 'checkin_stay', scope: 'room', room: '309' });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.action, 'checkin_stay');
  assert.equal(r.body.scope, 'room');
  assert.equal(r.body.room, '309');
  assert.equal(r.body.count, 6);
  assert.equal(r.body.stepDelayMs, STEP_MS);
  assert.ok(r.body.elapsedMs >= STEP_MS * 5, '단계 사이 간격이 실제로 들어간다');

  const want = macro.buildSteps({ action: 'checkin_stay', scope: 'room', room: '309' });
  for (let i = 0; i < 80 && agent.controls().length < want.length; i += 1) await sleep(50);
  const got = agent.controls();
  assert.equal(got.length, want.length, `클릭 ${want.length}번`);
  got.forEach((c, i) => {
    assert.equal(c.slot, 'smp');
    assert.equal(c.action, 'click');
    assert.ok(Math.abs(c.x - want[i].x) < 1e-9, `${i}번째 x`);
    assert.ok(Math.abs(c.y - want[i].y) < 1e-9, `${i}번째 y`);
  });
  // 화면 쪽 1번 창 제어와 같은 경로를 쓰는지 — 허브가 좌표를 0~1 로 잘라 보낸다
  assert.ok(got.every((c) => c.x >= 0 && c.x <= 1 && c.y >= 0 && c.y <= 1));
});

test('smp-macro API: rooms 여러 호실도 프런트 PC 로 순서대로 전달된다', async () => {
  assert.ok(agent, '앞 테스트에서 붙은 프런트 PC 를 그대로 쓴다');
  const beforeCount = agent.controls().length;
  const r = await postJson('/api/front-viewer/smp-macro', {
    action: 'checkin_stay', rooms: ['501', '302', '309', '302'],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.scope, 'rooms');
  assert.deepEqual(r.body.rooms, ['302', '309', '501']);
  assert.equal(r.body.count, 2 + 3 + 3);

  const want = macro.buildSteps({ action: 'checkin_stay', rooms: ['501', '302', '309', '302'] });
  for (let i = 0; i < 80 && agent.controls().length < beforeCount + want.length; i += 1) await sleep(50);
  const got = agent.controls().slice(beforeCount);
  assert.equal(got.length, want.length, `클릭 ${want.length}번`);
  got.forEach((c, i) => {
    assert.equal(c.slot, 'smp');
    assert.equal(c.action, 'click');
    assert.ok(Math.abs(c.x - want[i].x) < 1e-9, `${i}번째 x`);
    assert.ok(Math.abs(c.y - want[i].y) < 1e-9, `${i}번째 y`);
  });
});
