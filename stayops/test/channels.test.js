// StayOps — 5개 채널 작업 큐 테스트.
// 실제 외부 사이트는 절대 건드리지 않는다. dry-run·큐·인증·lease만 검증한다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3482;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-bridge-token-1234';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-channels-'));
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
const bridge = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', 'x-stayops-bridge': TOKEN }, body: JSON.stringify(o) });
const bridgeGet = (p) => api(p, { headers: { 'x-stayops-bridge': TOKEN } });

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

// 영업일 기준 '오늘' — 11시에 날짜가 넘어가므로 실행 시각에 따라 달라진다.
// (예전에는 '2026-12-11' 고정이라 12-12 11시가 지나자 서버의 오늘과 어긋나 실패했다.)
const TODAY = require('../public/business-day').businessToday();

test('채널 상태: 5개 채널이 순서대로 오고 모두 기본 미연결', async () => {
  const { status, body } = await api('/api/channels/status');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.channels.map(c => c.id), ['agoda', 'yeogi', 'nol', 'kkulstay', 'naver']);
  for (const c of body.channels) {
    assert.equal(c.hasSession, false, `${c.id} 세션 없음이 기본`);
    assert.equal(c.todayClosed, false);
    assert.equal(c.pendingJobs, 0);
    assert.ok(c.partnerUrl.startsWith('https://'), `${c.id} 파트너 주소`);
  }
  assert.equal(body.autoCloseChannels, false, '자동 마감 토글은 기본 꺼짐');
});

test('dry-run 마감: 모의 실행으로만 기록되고 브리지 대기열에 들어가지 않는다', async () => {
  const { status, body } = await api('/api/channels/close-today', json({ date: TODAY, dryRun: true }));
  assert.equal(status, 200);
  assert.equal(body.dryRun, true);
  assert.equal(body.approved, false);
  assert.equal(body.jobs.length, 5);
  for (const j of body.jobs) {
    assert.equal(j.status, 'done');
    assert.equal(j.dryRun, true);
    assert.ok(j.plan.url.startsWith('https://'));
    assert.ok(Array.isArray(j.plan.steps) && j.plan.steps.length > 0);
  }
  const pending = await bridgeGet('/api/channels/queue?status=pending_bridge');
  assert.equal(pending.body.jobs.length, 0, 'dry-run 작업은 브리지 대기열에 없다');
});

test('confirm 없는 실제 마감 요청: needs_approval로만 남고 실행 대기열에 안 들어간다', async () => {
  const { body } = await api('/api/channels/close-today', json({ date: TODAY, channels: ['agoda', 'yeogi'] }));
  assert.equal(body.jobs.length, 2);
  for (const j of body.jobs) assert.equal(j.status, 'needs_approval');
  const pending = await bridgeGet('/api/channels/queue?status=pending_bridge');
  assert.equal(pending.body.jobs.length, 0);
  const status = await api('/api/channels/status');
  const agoda = status.body.channels.find(c => c.id === 'agoda');
  assert.equal(agoda.needsApproval, 1, '승인 대기 건수가 상태에 보인다');
});

test('confirm:true 실제 마감 요청: pending_bridge로 큐에 들어간다', async () => {
  const { body } = await api('/api/channels/close-today', json({ date: TODAY, channels: ['nol'], confirm: true }));
  assert.equal(body.approved, true);
  assert.equal(body.jobs[0].status, 'pending_bridge');
  assert.equal(body.jobs[0].dryRun, false);
});

test('브리지 토큰 없으면 claim·queue 접근이 401', async () => {
  // 작업 목록은 화면(UI)이 읽는 공개 API, 큐 상세는 브리지 전용이다.
  const queueList = await api('/api/channels/queue?status=pending_bridge');
  assert.equal(queueList.status, 401);
  const claim = await api('/api/channels/jobs/whatever/claim', json({}));
  assert.equal(claim.status, 401);
  const presence = await api('/api/channels/bridge/heartbeat', json({ channel: 'agoda', hasSession: true }));
  assert.equal(presence.status, 401);
});

test('claim → complete: lease로 중복 실행을 막고 결과가 상태에 반영된다', async () => {
  const pending = await bridgeGet('/api/channels/jobs?status=pending_bridge');
  const job = pending.body.jobs.find(j => j.channel === 'nol');
  assert.ok(job, '앞 테스트에서 만든 대기 작업');
  // 다른 사람이 먼저 가져가면 두 번째 claim은 거절된다.
  const first = await api(`/api/channels/jobs/${job.id}/claim`, bridge({ bridgeId: 'test-bridge' }));
  assert.equal(first.status, 200);
  assert.ok(first.body.leaseToken);
  const second = await api(`/api/channels/jobs/${job.id}/claim`, bridge({ bridgeId: 'other' }));
  assert.equal(second.status, 409, '이미 가져간 작업은 다시 못 가져간다');
  // 잘못된 leaseToken으로 완료할 수 없다.
  const bad = await api(`/api/channels/jobs/${job.id}/complete`, bridge({ leaseToken: 'wrong', ok: true, applied: true }));
  assert.equal(bad.status, 409);
  const hb = await api(`/api/channels/jobs/${job.id}/heartbeat`, bridge({ leaseToken: first.body.leaseToken }));
  assert.equal(hb.status, 200);
  assert.equal(hb.body.status, 'running');
  const done = await api(`/api/channels/jobs/${job.id}/complete`, bridge({
    leaseToken: first.body.leaseToken, ok: true, applied: true,
    evidence: { url: 'https://partner.yanolja.com/', title: 'NOL 파트너센터', text: '마감 체크 완료', screenshotPath: 'browser/x.png' },
  }));
  assert.equal(done.status, 200);
  assert.equal(done.body.job.status, 'done');
  assert.equal(done.body.job.applied, true);
  assert.equal(done.body.job.evidence.screenshotPath, 'browser/x.png');
  const status = await api('/api/channels/status');
  const nol = status.body.channels.find(c => c.id === 'nol');
  assert.equal(nol.todayClosed, true, '마감이 적용돼 오늘 마감으로 보인다');
  assert.ok(nol.lastSyncAt, '마지막 동기화 시각 기록');
});

test('브리지 presence: 세션 보유 보고가 상태 배지에 반영된다', async () => {
  const r = await api('/api/channels/bridge/heartbeat', bridge({ bridgeId: 'test-bridge', channel: 'agoda', hasSession: true }));
  assert.equal(r.status, 200);
  const status = await api('/api/channels/status');
  const agoda = status.body.channels.find(c => c.id === 'agoda');
  assert.equal(agoda.hasSession, true);
  assert.equal(status.body.bridge.connected, true);
});

test('브리지 세션이 있으면 비밀번호 없이 마감 실행 작업을 만든다', async () => {
  // 앞 테스트에서 agoda hasSession:true 를 보고했다 — 파트너 계정 저장 없이도 실행 준비.
  const st = await api('/api/channels/status');
  const agoda0 = st.body.channels.find(c => c.id === 'agoda');
  assert.equal(agoda0.configured, true, '브리지 세션만으로 실행 준비');
  assert.equal(agoda0.configuredSource, 'bridge-session');
  assert.equal(agoda0.bridgeSession, true);
  const r = await api('/api/channels/agoda/close', json({ date: '2026-12-15', confirm: true }));
  assert.equal(r.status, 200);
  assert.equal(r.body.approved, true);
  assert.equal(r.body.dryRun, false);
  assert.equal(r.body.job.status, 'pending_bridge', '승인하면 브리지 대기열로 간다');
  assert.equal(r.body.job.channel, 'agoda');
  assert.equal(r.body.job.action, 'close-today');
  assert.equal(r.body.readiness.source, 'bridge-session');
  assert.equal(r.body.loginId, null, '아이디 없이 세션만으로도 실행 큐 생성');
});

test('동기화 요청: 5개 채널 sync 작업이 만들어지고 완료하면 lastSyncAt이 갱신된다', async () => {
  const { body } = await api('/api/channels/sync', json({ date: TODAY, confirm: true }));
  assert.equal(body.jobs.filter(j => j.status === 'pending_bridge').length, 5);
  const pending = await bridgeGet('/api/channels/jobs?status=pending_bridge&limit=50');
  const syncJob = pending.body.jobs.find(j => j.channel === 'kkulstay' && j.action === 'sync');
  const claim = await api(`/api/channels/jobs/${syncJob.id}/claim`, bridge({ bridgeId: 'test-bridge' }));
  const done = await api(`/api/channels/jobs/${syncJob.id}/complete`, bridge({
    leaseToken: claim.body.leaseToken, ok: true, applied: false, evidence: { url: 'https://pms.coolstay.co.kr/motel-biz-pc/dashboard', text: '숙박 디럭스 잔여 1, 미니룸 잔여 1' },
  }));
  assert.equal(done.body.job.status, 'done');
  const status = await api('/api/channels/status');
  const kk = status.body.channels.find(c => c.id === 'kkulstay');
  assert.ok(kk.lastSyncAt, '동기화 시각 갱신');
});

test('15실 자동 마감: 토글 꺼짐이면 승인 대기, 켜짐이면 브리지 대기로 생성된다', async () => {
  // ① 토글 꺼짐: 2027-02-10을 15건으로 채우면 승인 대기로만 만든다.
  for (let i = 0; i < 14; i++) {
    const r = await api('/api/bookings', json({ typeId: 'DLX', channel: 'manual', guestName: `자동-${i}`, checkIn: '2027-02-10', checkOut: '2027-02-11' }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  const mini = await api('/api/bookings', json({ typeId: 'MINI', channel: 'manual', guestName: '자동-M', checkIn: '2027-02-10', checkOut: '2027-02-11' }));
  assert.equal(mini.status, 201);
  const needList = await bridgeGet('/api/channels/queue?status=needs_approval&limit=100');
  const needs = needList.body.jobs.filter(j => j.date === '2027-02-10' && j.action === 'close-today');
  assert.equal(needs.length, 5, `토글 OFF에서는 5개 채널 모두 승인 대기 (실제 ${needs.length}건)`);
  const pendingBefore = await bridgeGet('/api/channels/queue?status=pending_bridge&limit=100');
  assert.equal(pendingBefore.body.jobs.filter(j => j.date === '2027-02-10').length, 0, '토글 OFF에서는 브리지로 안 넘어간다');

  // ② 토글 켜고 다른 날짜(2027-02-12)를 15건으로 채우면 브리지 대기로 만든다.
  const patch = await fetch(BASE + '/api/settings', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ autoCloseChannels: true }),
  });
  assert.equal(patch.status, 200);
  for (let i = 0; i < 14; i++) {
    const r = await api('/api/bookings', json({ typeId: 'DLX', channel: 'manual', guestName: `켬-${i}`, checkIn: '2027-02-12', checkOut: '2027-02-13' }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  const mini2 = await api('/api/bookings', json({ typeId: 'MINI', channel: 'manual', guestName: '켬-M', checkIn: '2027-02-12', checkOut: '2027-02-13' }));
  assert.equal(mini2.status, 201);
  const after = await bridgeGet('/api/channels/queue?status=pending_bridge&limit=100');
  const autoJobs = after.body.jobs.filter(j => j.date === '2027-02-12' && j.action === 'close-today');
  assert.equal(autoJobs.length, 5, `토글 ON이면 5개 채널 마감이 브리지 대기로 들어간다 (실제 ${autoJobs.length}건)`);
  assert.ok(autoJobs.every(j => j.requestedBy === 'rule-5'));
});

test('작업 목록: 상태 필터와 limit이 동작한다', async () => {
  const all = await bridgeGet('/api/channels/jobs?limit=5');
  assert.equal(all.status, 200);
  assert.ok(all.body.jobs.length <= 5);
  const done = await bridgeGet('/api/channels/jobs?status=done&limit=5');
  assert.ok(done.body.jobs.every(j => j.status === 'done'));
});

// ---- [동기화] 버튼: 보고 있는 날짜로, 사장이 누른 승인으로 큐에 들어간다 (2026-12-12 전수 점검) ----
// 예전 화면은 dateFrom/dateTo(기간)를 보냈고 서버는 그 필드를 읽지 않아,
// 12/20을 보며 [동기화]를 눌러도 늘 '오늘' 날짜가 큐에 들어갔다. 또 confirm이 없어
// 승인 대기(needs_approval)로만 남아 실행기가 가져가지 않았다.
test('채널 동기화: date(또는 구버전 dateFrom)로 그 날짜 작업을 만들고, 같은 날짜면 중복 생성하지 않는다', async () => {
  const r = await api('/api/channels/sync', json({ channels: ['yeogi'], date: '2026-12-20', confirm: true }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.action, 'sync');
  assert.equal(r.body.date, '2026-12-20');
  assert.equal(r.body.approved, true, '사장이 누른 동기화는 승인된 작업');
  const job = r.body.jobs[0];
  assert.equal(job.date, '2026-12-20', '보고 있던 날짜로 들어간다');
  assert.equal(job.status, 'pending_bridge', '실행기가 가져갈 수 있는 상태');

  // 구버전 화면이 보내던 dateFrom도 시작일로 읽는다(오늘로 새지 않게).
  const legacy = await api('/api/channels/sync', json({ channels: ['nol'], dateFrom: '2026-12-21', dateTo: '2026-12-27' }));
  assert.equal(legacy.status, 200, JSON.stringify(legacy.body));
  assert.equal(legacy.body.date, '2026-12-21');
  assert.equal(legacy.body.jobs[0].date, '2026-12-21');

  // 같은 날짜·채널·동작을 다시 요청하면 중복 작업을 만들지 않는다
  const again = await api('/api/channels/sync', json({ channels: ['nol'], dateFrom: '2026-12-21' }));
  assert.equal(again.body.jobs.length, 0);
  assert.equal(again.body.skipped[0].reason, 'duplicate');
});

test('화면: [동기화]는 선택한 날짜(date)와 confirm:true를 보낸다 (기간 필드 아님)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const i = app.indexOf("$('#syncBtn').onclick");
  assert.ok(i >= 0, '$(\'#syncBtn\').onclick 이 없습니다');
  const body = app.slice(i, app.indexOf('};', i));
  assert.match(body, /'\/api\/channels\/sync'/);
  assert.match(body, /date: d/, '보고 있는 날짜를 date로 보낸다');
  assert.match(body, /confirm: true/, '사장이 누른 조작은 승인으로 보낸다');
  assert.doesNotMatch(body, /dateFrom/, '서버가 읽지 않는 기간 필드를 보내지 않는다');
});
