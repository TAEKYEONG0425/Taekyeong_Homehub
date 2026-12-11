// StayOps 별칭 API + 브리지 계약 테스트 — Node 내장만 사용. Run: npm test
// - POST /api/channels/close-today, /open-today, /sync (일괄 별칭)
// - GET /api/channels/jobs?status=pending_bridge&limit=20
// - 브리지 계약: POST /api/channels/jobs/:id/claim|complete|heartbeat,
//   GET /api/channels/bridge/presence (헤더 x-stayops-bridge 토큰 필수)
//   상태 전이: needs_approval → queued → pending_bridge → claimed
//   → running → done|failed.
// 토큰 값은 환경변수 STAYOPS_BRIDGE_TOKEN으로만 받는다. 테스트용 토큰은
// 더미 값이며, 응답에 토큰이 그대로 나가지 않는지 단언한다.
// 별도 포트/임시 STATE_FILE 사용. 실제 파트너센터에는 아무것도 적용하지 않는다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createChannelAdapters } = require('../lib/channels');
const { ChannelJobQueue } = require('../lib/channels/queue');

const TOKEN = 'test-bridge-token-9f3a7c2e-dummy'; // HTTP 헤더는 Latin-1만 되므로 ASCII로만 쓴다
const PORT = 3462;
const BASE = `http://127.0.0.1:${PORT}`;
const PORT_NO_TOKEN = 3464;
const BASE_NO_TOKEN = `http://127.0.0.1:${PORT_NO_TOKEN}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-bridge-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
const STATE_FILE2 = path.join(tmpDir, 'state2.json');
let proc, proc2;

async function waitUp(base) {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(base + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start: ' + base);
}
function startServer(port, stateFile, extraEnv) {
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), STATE_FILE: stateFile, ...extraEnv },
    stdio: 'pipe',
  });
  return p;
}
async function stopServer(p) {
  if (p) { p.kill(); await new Promise(r => p.once('exit', r)); }
}
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const bridgeJson = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', 'x-stayops-bridge': TOKEN }, body: JSON.stringify(o || {}) });
const bridgeHeaders = { 'x-stayops-bridge': TOKEN };
const patchJson = (o) => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

before(async () => {
  proc = startServer(PORT, STATE_FILE, { STAYOPS_BRIDGE_TOKEN: TOKEN, TZ: 'UTC' });
  proc2 = startServer(PORT_NO_TOKEN, STATE_FILE2, { TZ: 'UTC' });
  delete process.env.STAYOPS_BRIDGE_TOKEN;
  await waitUp(BASE);
  await waitUp(BASE_NO_TOKEN);
});
after(async () => {
  await stopServer(proc); await stopServer(proc2);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---- 1) 큐 단위: 브리지 상태머신 ----

test('큐: 브리지 상태 전이 needs_approval → queued → pending_bridge → claimed → running → done', async () => {
  const adapters = createChannelAdapters();
  const q = new ChannelJobQueue({ adapters });
  // 승인 필요 live 작업은 needs_approval에서 시작한다
  const pending = q.enqueue({ type: 'close', channel: 'naver', dryRun: false, requireApproval: true, reason: '승인 테스트' });
  assert.equal(pending.status, 'needs_approval');
  assert.equal(pending.bridgeStatus, 'needs_approval');
  assert.throws(() => q.claim(pending.id, 'motel-pc'), /승인 대기/);
  const approved = q.approve(pending.id);
  assert.equal(approved.status, 'queued');
  assert.equal(approved.bridgeStatus, 'pending_bridge');
  assert.throws(() => q.approve(pending.id), /승인할 수 없는 상태/);
  // live 작업은 enqueue 직후 pending_bridge
  const live = q.enqueue({ type: 'open', channel: 'yeogi', dryRun: false, reason: 'live 테스트' });
  assert.equal(live.status, 'queued');
  assert.equal(live.bridgeStatus, 'pending_bridge');
  // dry-run 작업은 브리지 대상이 아니고 서버 큐 상태만 따른다
  const dry = q.enqueue({ type: 'sync', channel: 'nol', dryRun: true, reason: 'dry-run 테스트' });
  assert.equal(dry.bridgeStatus, 'queued');
  assert.throws(() => q.claim(dry.id, 'motel-pc'), /dry-run 작업은 claim 대상이 아닙니다/);
  // claim → heartbeat → running → complete → done
  const claimed = q.claim(live.id, 'motel-pc');
  assert.equal(claimed.status, 'claimed');
  assert.equal(claimed.bridgeStatus, 'claimed');
  assert.equal(claimed.claimedBy, 'motel-pc');
  assert.throws(() => q.heartbeat(dry.id, 'motel-pc'), /heartbeat할 수 없는 상태/);
  const hb = q.heartbeat(live.id, 'motel-pc');
  assert.equal(hb.status, 'running');
  assert.equal(hb.bridgeStatus, 'running');
  assert.equal(hb.heartbeats, 1);
  assert.ok(hb.lastHeartbeatAt);
  const hb2 = q.heartbeat(live.id, 'motel-pc');
  assert.equal(hb2.heartbeats, 2);
  // 다른 실행기의 heartbeat는 거부
  assert.throws(() => q.heartbeat(live.id, 'haemil-server'), /다른 실행기/);
  const done = q.complete(live.id, { applied: true, note: '닫기 완료(테스트)' });
  assert.equal(done.status, 'done');
  assert.equal(done.bridgeStatus, 'done');
  assert.equal(done.result.applied, true);
  assert.throws(() => q.complete(live.id, {}), /complete할 수 없는 상태/);
  // 실패 경로
  const fail = q.enqueue({ type: 'close', channel: 'agoda', dryRun: false });
  q.claim(fail.id, 'motel-pc');
  const failed = q.complete(fail.id, { error: '파트너센터 로그인 만료(테스트)' });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.bridgeStatus, 'failed');
  assert.match(failed.error, /로그인 만료/);
});

// ---- 2) 별칭 API ----

test('API: 일괄 동기화 /api/channels/sync — 5채널 작업 생성, dry-run 기본', async () => {
  const sync = await api('/api/channels/sync', json({}));
  assert.equal(sync.status, 200);
  assert.equal(sync.body.action, 'sync');
  assert.equal(sync.body.dryRun, true);
  assert.equal(sync.body.jobs.length, 5, '파트너 채널 5곳에 동기화 작업이 가야 함');
  assert.deepEqual(sync.body.jobs.map((j) => j.channel).sort(), ['agoda', 'kkulstay', 'naver', 'nol', 'yeogi']);
  assert.ok(sync.body.jobs.every((j) => j.type === 'sync' && j.dryRun === true));
  // dry-run 작업은 브리지 대기(pending_bridge)가 아니다
  const pending = await api('/api/channels/jobs?status=pending_bridge&limit=20');
  assert.equal(pending.status, 200);
  assert.equal(pending.body.jobs.length, 0, 'dry-run 동기화는 브리지가 가져갈 작업이 아님');
  // drain으로 처리하고 나면 done으로 보인다
  await api('/api/channels/queue/drain', json({}));
  const done = await api('/api/channels/jobs?status=done&limit=20');
  assert.equal(done.body.jobs.length, 5);
  assert.ok(done.body.jobs.every((j) => j.status === 'done' && j.result.applied === false));
  // limit이 동작한다
  const limited = await api('/api/channels/jobs?limit=2');
  assert.equal(limited.body.jobs.length, 2);
  assert.equal(limited.body.total, 5);
});

test('API: 오늘 열기/닫기 별칭 — 계정 있는 채널만 작업, 없으면 skipped, 전부 없으면 409', async () => {
  // 계정이 하나도 없으면 409
  const none = await api('/api/channels/close-today', json({}));
  assert.equal(none.status, 409);
  assert.equal(none.body.skipped.length, 5);
  // 여기어때 계정만 저장
  await api('/api/settings/partners', patchJson({ channel: 'yeogi', loginId: 'haemil_yeogi', password: 'pw-bridge-test-1' }));
  const close = await api('/api/channels/close-today', json({}));
  assert.equal(close.status, 200);
  assert.equal(close.body.action, 'close');
  assert.equal(close.body.date, new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), '오늘은 KST 날짜여야 함');
  assert.equal(close.body.jobs.length, 1, '계정 있는 채널만 작업 생성');
  assert.equal(close.body.jobs[0].channel, 'yeogi');
  assert.equal(close.body.jobs[0].type, 'close');
  assert.equal(close.body.jobs[0].date, close.body.date);
  assert.equal(close.body.skipped.length, 4);
  assert.ok(!JSON.stringify(close.body).includes('pw-bridge-test-1'), '응답에 비밀번호 평문 없음');
  const open = await api('/api/channels/open-today', json({}));
  assert.equal(open.status, 200);
  assert.equal(open.body.action, 'open');
  assert.equal(open.body.jobs.length, 1);
  assert.equal(open.body.jobs[0].channel, 'yeogi');
  // dry-run 작업은 워커가 처리한다
  await api('/api/channels/queue/drain', json({}));
  const q = await api('/api/channels/queue');
  const mine = q.body.jobs.filter((j) => ['close', 'open'].includes(j.type) && j.channel === 'yeogi');
  assert.ok(mine.length >= 2);
  assert.ok(mine.every((j) => j.status === 'done'));
});

// ---- 3) 브리지 계약 API ----

test('API: 브리지 토큰 없으면 401, 틀리면 401, 서버에 토큰 미설정이면 503', async () => {
  // 토큰이 설정된 서버: 헤더 없으면 401
  const noHeader = await fetch(BASE + '/api/channels/bridge/presence');
  assert.equal(noHeader.status, 401);
  const wrong = await fetch(BASE + '/api/channels/bridge/presence', { headers: { 'x-stayops-bridge': 'wrong-token' } });
  assert.equal(wrong.status, 401);
  // 토큰이 설정되지 않은 서버: 503
  const r = await fetch(BASE_NO_TOKEN + '/api/channels/bridge/presence', { headers: { 'x-stayops-bridge': 'anything' } });
  assert.equal(r.status, 503);
  const body = await r.json();
  assert.match(body.error, /STAYOPS_BRIDGE_TOKEN/);
  assert.ok(!JSON.stringify(body).includes('anything'));
});

test('API: 브리지 presence — 호출 전에는 미연결, 호출 후에는 연결됨', async () => {
  const before = await fetch(BASE + '/api/channels/bridge/presence', { headers: bridgeHeaders });
  assert.equal(before.status, 200);
  const b0 = await before.json();
  assert.equal(b0.tokenConfigured, true);
  assert.equal(b0.present, false, '아직 브리지가 신호를 안 보냈으면 미연결');
  assert.equal(b0.lastSeenAt, null);
  assert.ok(!JSON.stringify(b0).includes(TOKEN), '응답에 토큰 값 없음');
});

test('API: 브리지 claim → heartbeat → complete 전체 흐름', async () => {
  // live 작업 만들기 (여기어때 계정은 앞 테스트에서 저장됨)
  const live = await api('/api/channels/yeogi/close', json({ dryRun: false }));
  assert.equal(live.status, 200);
  const jobId = live.body.job.id;
  assert.equal(live.body.job.bridgeStatus, 'pending_bridge');
  // 브리지 대기 목록에 보인다
  const pending = await api('/api/channels/jobs?status=pending_bridge&limit=20');
  assert.ok(pending.body.jobs.some((j) => j.id === jobId), 'live 작업이 pending_bridge 목록에 있어야 함');
  // 토큰 없이 claim하면 401
  const noAuth = await api(`/api/channels/jobs/${jobId}/claim`, json({ worker: 'motel-pc' }));
  assert.equal(noAuth.status, 401);
  // 토큰으로 claim
  const claimed = await api(`/api/channels/jobs/${jobId}/claim`, bridgeJson({ worker: 'motel-pc' }));
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.job.status, 'claimed');
  assert.equal(claimed.body.job.bridgeStatus, 'claimed');
  assert.equal(claimed.body.job.claimedBy, 'motel-pc');
  // 이미 가져간 작업은 다시 claim 불가
  const claimedAgain = await api(`/api/channels/jobs/${jobId}/claim`, bridgeJson({ worker: 'haemil-server' }));
  assert.equal(claimedAgain.status, 409);
  // heartbeat → running
  const hb = await api(`/api/channels/jobs/${jobId}/heartbeat`, bridgeJson({ worker: 'motel-pc' }));
  assert.equal(hb.status, 200);
  assert.equal(hb.body.job.status, 'running');
  assert.equal(hb.body.job.bridgeStatus, 'running');
  assert.equal(hb.body.job.heartbeats, 1);
  assert.ok(hb.body.job.lastHeartbeatAt);
  // presence는 이제 연결됨
  const pres = await fetch(BASE + '/api/channels/bridge/presence', { headers: bridgeHeaders });
  const presBody = await pres.json();
  assert.equal(presBody.present, true);
  assert.equal(presBody.lastWorker, 'motel-pc');
  assert.equal(presBody.jobs.running, 1);
  assert.ok(!JSON.stringify(presBody).includes(TOKEN));
  // complete → done
  const done = await api(`/api/channels/jobs/${jobId}/complete`, bridgeJson({ worker: 'motel-pc', applied: true, note: '여기어때 마감 완료(테스트)' }));
  assert.equal(done.status, 200);
  assert.equal(done.body.job.status, 'done');
  assert.equal(done.body.job.bridgeStatus, 'done');
  assert.equal(done.body.job.result.applied, true);
  // 끝난 작업은 heartbeat/complete 불가
  const hbAfter = await api(`/api/channels/jobs/${jobId}/heartbeat`, bridgeJson({ worker: 'motel-pc' }));
  assert.equal(hbAfter.status, 409);
  const doneAgain = await api(`/api/channels/jobs/${jobId}/complete`, bridgeJson({ worker: 'motel-pc', applied: true }));
  assert.equal(doneAgain.status, 409);
  // 없는 작업은 409
  const missing = await api('/api/channels/jobs/no-such-job/claim', bridgeJson({ worker: 'motel-pc' }));
  assert.equal(missing.status, 409);
});

test('API: 승인 대기 live 작업은 approve 후에만 claim 가능', async () => {
  const sync = await api('/api/channels/sync', json({ dryRun: false, requireApproval: true }));
  assert.equal(sync.status, 200);
  assert.equal(sync.body.jobs.length, 5);
  assert.ok(sync.body.jobs.every((j) => j.bridgeStatus === 'needs_approval'));
  const jobId = sync.body.jobs[0].id;
  // 승인 전 claim은 409
  const early = await api(`/api/channels/jobs/${jobId}/claim`, bridgeJson({ worker: 'motel-pc' }));
  assert.equal(early.status, 409);
  // approve (앱/사장용, 토큰 불필요)
  const approved = await api(`/api/channels/jobs/${jobId}/approve`, json({}));
  assert.equal(approved.status, 200);
  assert.equal(approved.body.job.bridgeStatus, 'pending_bridge');
  // 이제 claim 가능
  const claimed = await api(`/api/channels/jobs/${jobId}/claim`, bridgeJson({ worker: 'haemil-server' }));
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.job.claimedBy, 'haemil-server');
  // 나머지 승인 대기 작업 4개는 pending_bridge 목록에 안 보인다
  const pending = await api('/api/channels/jobs?status=pending_bridge&limit=20');
  assert.ok(!pending.body.jobs.some((j) => j.id === sync.body.jobs[1].id));
});
