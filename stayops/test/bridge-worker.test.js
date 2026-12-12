// StayOps — 브리지 실행기(worker.js) 테스트.
// 실제 외부 사이트(아고다·여기어때·놀·꿀스테이·네이버)는 절대 열지 않는다.
// presence → queue → claim → heartbeat → complete 왕복과
// "안전 모드에서는 실제 마감/열기 작업을 가져가지 않는다"만 검증한다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const worker = require('../bridge/worker.js');

const PORT = 3484;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-worker-token-1234';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-worker-'));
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
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('worker: 토큰이 없으면 서버에 닿지 못하고 큐도 건드리지 않는다', async () => {
  const summary = await worker.runOnce({ limit: 5, quiet: true }, { baseUrl: BASE, token: 'wrong-token', sessions: {} });
  assert.equal(summary.present, false);
  assert.ok(summary.errors[0].startsWith('heartbeat:'));
  assert.equal(summary.claimed, 0);
});

test('worker: presence 보고 후 sync 작업을 claim→heartbeat→complete (적용 안 함)', async () => {
  // 동기화(읽기 전용) 작업 하나를 브리지 대기로 만든다.
  const created = await api('/api/channels/sync', json({ channels: ['agoda'], confirm: true }));
  assert.equal(created.status, 200);
  const job = created.body.jobs[0];
  assert.equal(job.status, 'pending_bridge');

  const summary = await worker.runOnce({ limit: 5, quiet: true, bridgeId: 'test-bridge' },
    { baseUrl: BASE, token: TOKEN, sessions: { agoda: true, yeogi: false } });
  assert.equal(summary.present, true);
  assert.equal(summary.claimed, 1);
  assert.equal(summary.done, 1);
  assert.equal(summary.failed, 0);

  const jobs = await api('/api/channels/jobs?channel=agoda&limit=5');
  const done = jobs.body.jobs.find(j => j.id === job.id);
  assert.equal(done.status, 'done');
  assert.equal(done.applied, false, '브라우저 세션이 없으니 applied 는 false');
  assert.equal(done.evidence.simulated, true);
  assert.match(done.evidence.reason, /외부 사이트 무접촉|브라우저 세션/);

  const st = await api('/api/channels/status');
  assert.equal(st.body.bridge.bridgeId, 'test-bridge');
  assert.equal(st.body.bridge.connected, true);
  assert.equal(st.body.channels.find(c => c.id === 'agoda').hasSession, true);
  assert.equal(st.body.channels.find(c => c.id === 'yeogi').hasSession, false);
});

test('worker(안전 모드): 실제 마감 작업은 가져가지 않고 큐에 남긴다', async () => {
  const created = await api('/api/channels/close-today', json({ channels: ['yeogi'], confirm: true }));
  const job = created.body.jobs[0];
  assert.equal(job.status, 'pending_bridge');

  const summary = await worker.runOnce({ limit: 10, quiet: true, bridgeId: 'test-bridge' },
    { baseUrl: BASE, token: TOKEN, sessions: {} });
  assert.ok(summary.skipped.some(s => s.id === job.id && s.reason.includes('safe-mode')));

  const jobs = await api('/api/channels/jobs?channel=yeogi&limit=5');
  const still = jobs.body.jobs.find(j => j.id === job.id);
  assert.equal(still.status, 'pending_bridge', '안전 모드에서는 claim하지 않는다');
  assert.equal(still.attempts, 0);
});

test('worker: 드라이버가 있으면(--allow-live) 결과를 그대로 complete 한다', async () => {
  const created = await api('/api/channels/close-today', json({ channels: ['nol'], confirm: true }));
  const job = created.body.jobs[0];
  const called = [];
  const driver = {
    async execute(j, ctx) {
      called.push({ channel: j.channel, action: j.action, sessions: ctx.sessions });
      return { ok: true, applied: true, evidence: { applied: true, mode: 'test-driver', screenshotPath: 'browser/test.png' } };
    },
  };
  const summary = await worker.runOnce({ limit: 10, quiet: true, allowLive: true, bridgeId: 'test-bridge' },
    { baseUrl: BASE, token: TOKEN, sessions: {}, driver });
  // --allow-live 면 앞 테스트가 남긴 yeogi 마감까지 함께 가져간다.
  assert.ok(summary.claimed >= 1);
  assert.ok(called.some(c => c.channel === 'nol' && c.action === 'close-today'));
  assert.ok(called.every(c => (c.channel === 'nol' || c.channel === 'yeogi') && c.action === 'close-today'));

  const jobs = await api('/api/channels/jobs?channel=nol&limit=5');
  const done = jobs.body.jobs.find(j => j.id === job.id);
  assert.equal(done.status, 'done');
  assert.equal(done.applied, true);
  assert.equal(done.evidence.mode, 'test-driver');
  const st = await api('/api/channels/status');
  assert.equal(st.body.channels.find(c => c.id === 'nol').todayClosed, true);
});

// ---- 2026-12-12 추가: 잘못된 작업·세션 없는 채널·드라이버 오류 ----
test('validateJob: 알 수 없는 action·날짜·bulk 계획 누락을 실행 전에 걸러낸다', () => {
  assert.equal(worker.validateJob({ id: 'J1', action: 'nope', date: '2026-12-12' }).code, 'unknown_action');
  assert.equal(worker.validateJob({ id: 'J2', action: 'sync', date: '2026-02-30' }).code, 'bad_date');
  assert.equal(worker.validateJob({ id: 'J3', action: 'sync' }).code, 'bad_date');
  const bulk = worker.validateJob({ id: 'J4', action: 'bulk-apply', date: '2026-12-12' });
  assert.equal(bulk.code, 'bad_plan');
  assert.equal(worker.validateJob({ id: 'J5', action: 'bulk-apply', date: '2026-12-12', dates: ['2026-12-12'] }).code, 'bad_plan');
  assert.equal(worker.validateJob({
    id: 'J6', action: 'bulk-apply', date: '2026-12-12', dates: ['2026-12-12'], roomRules: { deluxe: { open: false } },
  }).ok, true);
  // --sessions 로 '없다'고 보고한 채널은 가져가지 않는다(skip)
  const skip = worker.validateJob({ id: 'J7', action: 'close-today', channel: 'yeogi', date: '2026-12-12' }, { yeogi: false });
  assert.equal(skip.skip, true);
  assert.equal(skip.code, 'no_session');
  assert.equal(worker.validateJob({ id: 'J8', action: 'close-today', channel: 'yeogi', date: '2026-12-12' }, {}).ok, true);
});

test('worker: 세션이 없는 채널의 작업은 claim하지 않고 다른 실행기에 남긴다', async () => {
  const created = await api('/api/channels/sync', json({ channels: ['naver'], confirm: true }));
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const job = created.body.jobs[0];
  assert.equal(job.status, 'pending_bridge');

  const summary = await worker.runOnce({ limit: 10, quiet: true, bridgeId: 'test-bridge' },
    { baseUrl: BASE, token: TOKEN, sessions: { naver: false } });
  assert.ok(summary.skipped.some(s => s.id === job.id && String(s.reason).includes('no-session')), JSON.stringify(summary.skipped));

  const jobs = await api('/api/channels/jobs?channel=naver&limit=5');
  const still = jobs.body.jobs.find(j => j.id === job.id);
  assert.equal(still.status, 'pending_bridge');
  assert.equal(still.attempts, 0, '가져가지 않았으니 시도 횟수도 0');
});

test('worker: 드라이버가 던진 오류는 failed로 닫고 이유를 남긴다(lease 만료 대기 없음)', async () => {
  const created = await api('/api/channels/close-today', json({ channels: ['kkulstay'], confirm: true }));
  const job = created.body.jobs[0];
  const driver = {
    async execute() { const e = new Error('브라우저 프로필 잠김'); e.timeout = false; throw e; },
  };
  const summary = await worker.runOnce({ limit: 10, quiet: true, allowLive: true, bridgeId: 'test-bridge' },
    { baseUrl: BASE, token: TOKEN, sessions: {}, driver });
  assert.ok(summary.failed >= 1);
  const jobs = await api('/api/channels/jobs?channel=kkulstay&limit=5');
  const failed = jobs.body.jobs.find(j => j.id === job.id);
  assert.equal(failed.status, 'failed');
  assert.match(String(failed.error), /브라우저 프로필 잠김/);
  assert.equal(failed.applied, false);
});

test('API: 잘못된 날짜로는 채널 작업을 만들지 않고 400 + 이유를 돌려준다', async () => {
  const bad = await api('/api/channels/close-today', json({ channels: ['yeogi'], confirm: true, date: '2026-02-30' }));
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
  assert.equal(bad.body.code, 'bad_date');
  assert.match(String(bad.body.error), /날짜/);
  const okDate = await api('/api/channels/sync', json({ channels: ['yeogi'], confirm: true, date: '2026-12-12' }));
  assert.equal(okDate.status, 200, JSON.stringify(okDate.body));
});
