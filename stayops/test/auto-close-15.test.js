// StayOps — 15실 매진 시 5개 예약처 자동 전체 마감 회귀 테스트 (2026-12-12 태경 님 요청)
//
// "15개에서 매진되는 순간 자동으로 전체 닫히면 좋겠어"
//  - 예약 추가·수정·구글 캘린더 웹훅 동기화 어느 길로 15실이 되어도
//    5개 예약처(여기어때·야놀자·아고다·네이버·꿀스테이) 마감 작업이 큐에 자동 등록된다.
//  - 같은 날짜·같은 채널의 마감 작업이 이미 있으면 중복 등록하지 않는다.
//  - 설정에서 자동 마감(autoCloseChannels)을 켜면 브리지 대기(pending_bridge),
//    꺼져 있으면 승인 대기(needs_approval)로 남는다. 토글을 켠 순간 이미 쌓여 있던
//    승인 대기 작업도 브리지 대기로 올라간다.
// 실제 외부 사이트는 건드리지 않는다(브리지는 claim하지 않는다).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3497;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-bridge-token-autoclose15';
const SECRET = 'test-auto15-secret';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-auto15-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_BRIDGE_TOKEN: TOKEN, STAYOPS_CAL_WEBHOOK_SECRET: SECRET },
    stdio: 'pipe',
  });
  return waitUp();
}
async function stopServer() {
  if (proc) { proc.kill(); await new Promise((r) => proc.once('exit', r)); proc = null; }
}
async function api(p, opts = {}) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const bridgeGet = (p) => api(p, { headers: { 'x-stayops-bridge': TOKEN } });
const today = () => require('../public/business-day').businessToday();
const addDays = (s, n) => {
  const [y, m, d] = String(s).split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
};
async function fillRooms(date, count, tag) {
  // 디럭스부터 채우고 모자라면 미니룸으로 — 미배정(roomId 없음)이어도 '판 실수'로 센다.
  const made = [];
  for (let i = 0; i < count; i++) {
    const typeId = i < 14 ? 'DLX' : 'MINI';
    const r = await api('/api/bookings', json({
      typeId, channel: 'cash', guestName: `${tag}-${i}`, checkIn: date, checkOut: addDays(date, 1),
    }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    made.push(r.body.id);
  }
  return made;
}
async function closeJobs(date, status) {
  const q = await bridgeGet(`/api/channels/queue?status=${status}&limit=200`);
  return q.body.jobs.filter((j) => j.date === date && j.action === 'close-today');
}

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('14실까지는 채널을 닫지 않는다', async () => {
  const date = addDays(today(), 20);
  await fillRooms(date, 14, '자동14');
  assert.equal((await closeJobs(date, 'needs_approval')).length, 0, '14실은 마감 작업이 없어야 한다');
  assert.equal((await closeJobs(date, 'pending_bridge')).length, 0);
  const blocks = await api(`/api/channels/blocks?date=${date}`);
  assert.equal(blocks.body.active.length, 0, '14실은 자동 차단 기록도 없어야 한다');
});

test('15번째 실이 차는 순간 5개 예약처 마감 작업이 자동 등록된다(승인 대기)', async () => {
  const date = addDays(today(), 20);
  await fillRooms(date, 1, '자동15');
  const needs = await closeJobs(date, 'needs_approval');
  assert.equal(needs.length, 5, `5개 예약처 마감 작업 (실제 ${needs.length}건)`);
  assert.deepEqual(needs.map((j) => j.channel).sort(), ['agoda', 'kkulstay', 'naver', 'nol', 'yeogi']);
  assert.ok(needs.every((j) => j.requestedBy === 'rule-5'), '자동 마감 규칙이 만든 작업');
  assert.ok(needs.every((j) => j.dryRun === false));
  // 토글이 꺼져 있으면 브리지로 넘어가지 않는다.
  assert.equal((await closeJobs(date, 'pending_bridge')).length, 0, '토글 OFF면 브리지 대기 없음');
  // 15실 자동 차단 기록도 남는다 — 화면 7일 스트립의 '마감' 배지 근거.
  const blocks = await api(`/api/channels/blocks?date=${date}`);
  assert.equal(blocks.body.active.length, 1);
  assert.equal(blocks.body.active[0].reason.includes('15') || blocks.body.active[0].reason.includes('예약'), true);
});

test('16번째 실이 차도 같은 날짜 마감 작업을 중복 등록하지 않는다', async () => {
  const date = addDays(today(), 20);
  await fillRooms(date, 1, '자동16');
  assert.equal((await closeJobs(date, 'needs_approval')).length, 5, '중복 등록 금지');
});

test('구글 캘린더 웹훅 동기화로 15실이 되어도 자동 등록된다', async () => {
  const date = addDays(today(), 22);
  await fillRooms(date, 14, '웹훅14');
  assert.equal((await closeJobs(date, 'needs_approval')).length, 0);
  // 캘린더에서 한 건이 더 들어와 15실이 되는 상황 — 웹훅 동기화 경로.
  const r = await api('/api/calendar/webhook-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Stayops-Cal-Secret': SECRET },
    body: JSON.stringify({
    reason: 'test-auto15',
    events: [{
      id: 'evt-auto15-1', status: 'confirmed', summary: `디럭스-웹훅손님(카) ${addDays(date, 1)} 퇴실`,
      start: { date }, end: { date: addDays(date, 1) }, updated: new Date().toISOString(),
    }],
    }),
  });
  assert.ok([200, 201, 202].includes(r.status), `웹훅 동기화 응답 ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  const needs = await closeJobs(date, 'needs_approval');
  assert.equal(needs.length, 5, `웹훅으로 15실이 되어도 5개 마감 작업 (실제 ${needs.length}건)`);
});

test('자동 마감 토글을 켜면 이미 쌓여 있던 승인 대기 마감 작업도 브리지 대기로 올라간다', async () => {
  const date = addDays(today(), 20);
  assert.equal((await closeJobs(date, 'needs_approval')).length, 5);
  const patch = await fetch(BASE + '/api/settings', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ autoCloseChannels: true }),
  });
  assert.equal(patch.status, 200);
  const body = await patch.json();
  assert.equal(body.autoCloseChannels, true, '설정이 켜진다');
  const pending = await closeJobs(date, 'pending_bridge');
  assert.equal(pending.length, 5, `토글을 켜면 5개 모두 브리지 대기 (실제 ${pending.length}건)`);
  assert.equal((await closeJobs(date, 'needs_approval')).length, 0, '승인 대기로 남지 않는다');
  // 실행기는 이 테스트에서 claim하지 않는다 — 실제 파트너센터는 건드리지 않음.
  assert.ok(pending.every((j) => j.approved === true));
});

test('토글이 켜진 뒤 15실이 되는 날짜는 곧바로 브리지 대기로 등록된다', async () => {
  const date = addDays(today(), 24);
  await fillRooms(date, 15, '켜진뒤');
  const pending = await closeJobs(date, 'pending_bridge');
  assert.equal(pending.length, 5, `토글 ON이면 바로 브리지 대기 (실제 ${pending.length}건)`);
  assert.ok(pending.every((j) => j.requestedBy === 'rule-5'));
});
