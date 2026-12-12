// StayOps — 채널 '직접 로그인'(noVNC 원격 화면) 테스트.
//  - lib/channels/manual-login.js: 크롬 실행/종료를 가짜 spawn 으로 갈아 끼워 검증한다(실제 크롬 없음).
//  - 서버 API: STAYOPS_MANUAL_LOGIN_FAKE=1 로 서버를 띄워 status/start/stop·브리지 일시 중지/재개를 본다.
//  - 브리지(worker.js): 직접 로그인 중에는 새 작업을 claim하지 않는지 본다.
// 실제 외부 사이트는 절대 열지 않는다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ml = require('../lib/channels/manual-login');
const executor = require('../lib/channels/executor');
const worker = require('../bridge/worker.js');

const ROOT = path.join(__dirname, '..');
const VNC_EXPECT = '/vnc/vnc.html?autoconnect=1&resize=scale&reconnect=1&path=vnc/websockify';

// ---- 1) 매니저 단위 테스트 (가짜 크롬) -------------------------------------
function makeManager(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-manuallogin-'));
  const fake = ml.createFakeSpawn({});
  const manager = ml.createManager({
    spawn: fake, dataDir: dir, probeMs: 5, lockWaitMs: 200, stopWaitMs: 300, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    xauthority: '', // 단위 테스트에서는 /tmp 의 실제 Xauthority 를 집지 않는다
    ...extra,
  });
  return { dir, fake, manager };
}

test('직접 로그인: 채널 5곳의 로그인 주소가 스펙과 같다', () => {
  assert.deepEqual(ml.CHANNEL_IDS.sort(), ['agoda', 'kkulstay', 'naver', 'nol', 'yeogi']);
  assert.equal(ml.LOGIN_URLS.nol, 'https://partner.yanolja.com/');
  assert.equal(ml.LOGIN_URLS.naver, 'https://nid.naver.com/nidlogin.login');
  assert.equal(ml.LOGIN_URLS.agoda, 'https://portal.agoda.com/');
  assert.equal(ml.LOGIN_URLS.yeogi, 'https://ad.goodchoice.kr/');
  assert.equal(ml.LOGIN_URLS.kkulstay, 'https://pms.coolstay.co.kr/');
  assert.equal(ml.VNC_URL, VNC_EXPECT, 'noVNC 는 websockify 경로(path=vnc/websockify)를 지정해야 붙는다');
});

test('직접 로그인: 알 수 없는 채널은 bad_channel 로 거부한다', async () => {
  const { manager } = makeManager();
  const r = await manager.start({ channelId: 'coupang' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'bad_channel');
  assert.deepEqual(r.channels.sort(), ['agoda', 'kkulstay', 'naver', 'nol', 'yeogi']);
});

test('직접 로그인: 브리지와 같은 프로필(userDataDir)·DISPLAY(:99)로 화면 있는 크롬을 띄운다', async () => {
  const { dir, fake, manager } = makeManager({ display: ':99', xauthority: '/tmp/xvfb-run.test/Xauthority' });
  const r = await manager.start({ channelId: 'nol' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.active, true);
  assert.equal(r.channelId, 'nol');
  assert.equal(r.url, 'https://partner.yanolja.com/');
  assert.equal(r.vncUrl, VNC_EXPECT);
  assert.equal(r.display, ':99');
  assert.equal(r.xauthority, '/tmp/xvfb-run.test/Xauthority');
  assert.ok(r.pid);
  assert.ok(r.startedAt);
  // 프로필 경로는 실행기(브리지)와 100% 같아야 한다 — 직접 로그인한 쿠키를 브리지가 이어받는다.
  assert.equal(r.profile, executor.profileDir(dir, 'nol'));
  const call = fake.calls.find((c) => !c.signal);
  assert.equal(call.env.DISPLAY, ':99');
  assert.equal(call.env.XAUTHORITY, '/tmp/xvfb-run.test/Xauthority', 'X 인증 파일을 크롬에 넘긴다');
  assert.ok(call.args.includes(`--user-data-dir=${executor.profileDir(dir, 'nol')}`), call.args.join(' '));
  assert.ok(!call.args.some((a) => a.startsWith('--headless')), '직접 로그인 창은 헤드리스가 아니다');
  assert.ok(call.args.includes('https://partner.yanolja.com/'));
  // --no-sandbox 경고 띠(unsupported command-line flag)를 띄우지 않는다.
  assert.ok(call.args.includes('--test-type'), `--test-type 이 크롬 인자에 있어야 한다: ${call.args.join(' ')}`);
  assert.ok(call.args.includes('--no-sandbox'));
  assert.equal(fs.existsSync(executor.profileDir(dir, 'nol')), true, '프로필 폴더를 만들어 둔다');
});

test('직접 로그인: 같은 채널을 다시 누르면 새 창을 띄우지 않고 재사용한다', async () => {
  const { fake, manager } = makeManager();
  const first = await manager.start({ channelId: 'agoda' });
  const second = await manager.start({ channelId: 'agoda' });
  assert.equal(second.ok, true);
  assert.equal(second.reused, true);
  assert.equal(second.pid, first.pid);
  assert.equal(fake.calls.filter((c) => !c.signal).length, 1);
});

test('직접 로그인: 다른 채널을 누르면 기존 창을 SIGTERM 으로 닫고 새로 연다', async () => {
  const { fake, manager } = makeManager();
  const first = await manager.start({ channelId: 'nol' });
  const second = await manager.start({ channelId: 'yeogi' });
  assert.equal(second.ok, true);
  assert.equal(second.channelId, 'yeogi');
  assert.notEqual(second.pid, first.pid);
  const killed = fake.calls.filter((c) => c.signal === 'SIGTERM');
  assert.equal(killed.length, 1);
  assert.equal(killed[0].pid, first.pid);
});

test('직접 로그인: 살아 있는 크롬이 프로필을 잡고 있으면 profile_locked, 죽은 크롬의 잠금은 지우고 연다', async () => {
  const { dir, manager } = makeManager();
  const profile = executor.profileDir(dir, 'naver');
  fs.mkdirSync(profile, { recursive: true });

  // (1) 살아 있는 프로세스(테스트 자신)가 잡은 잠금 → 기다려도 안 풀리면 열지 않는다.
  fs.symlinkSync(`${os.hostname()}-${process.pid}`, path.join(profile, 'SingletonLock'));
  const locked = await manager.start({ channelId: 'naver', waitMs: 120 });
  assert.equal(locked.ok, false);
  assert.equal(locked.code, 'profile_locked');
  assert.equal(locked.lock.pid, process.pid);
  assert.equal(LOCKSTILL(profile), true, '남의 잠금은 지우지 않는다');

  // (2) 이미 죽은 pid 의 잠금 → 지우고 연다.
  fs.unlinkSync(path.join(profile, 'SingletonLock'));
  fs.symlinkSync(`${os.hostname()}-999999`, path.join(profile, 'SingletonLock'));
  const opened = await manager.start({ channelId: 'naver', waitMs: 120 });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  assert.equal(opened.channelId, 'naver');
  assert.equal(LOCKSTILL(profile), false, '죽은 크롬의 잠금 파일은 치운다');
});
// 잠금 파일은 보통 'hostname-pid' 심볼릭 링크라 existsSync(대상 추적) 대신 lstat 으로 본다.
function LOCKSTILL(profile) {
  try { fs.lstatSync(path.join(profile, 'SingletonLock')); return true; } catch (_) { return false; }
}

test('직접 로그인: 닫기는 SIGTERM 으로 정상 종료하고 상태를 내린다(다시 닫아도 안전)', async () => {
  const { fake, manager } = makeManager();
  const started = await manager.start({ channelId: 'kkulstay' });
  const stopped = await manager.stop({});
  assert.equal(stopped.ok, true);
  assert.equal(stopped.channelId, 'kkulstay');
  assert.equal(stopped.pid, started.pid);
  assert.equal(stopped.flushed, true);
  assert.equal(fake.calls.filter((c) => c.signal === 'SIGTERM').length, 1);
  assert.equal(manager.status().active, false);
  const again = await manager.stop({});
  assert.equal(again.ok, true);
  assert.equal(again.alreadyStopped, true);
});

test('직접 로그인: 서버 재시작 시 state 의 pid 가 죽어 있으면 adopt 하지 않는다', () => {
  const { manager } = makeManager();
  const r = manager.adopt({ active: true, channelId: 'nol', pid: 999998 });
  assert.equal(r.active, false);
  assert.equal(r.reason, 'gone');
});

test('직접 로그인: XAUTHORITY 는 환경변수 우선, 없으면 /tmp/xvfb-run.* 중 가장 최근 파일', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-xauth-'));
  const oldDir = path.join(dir, 'xvfb-run.old');
  const newDir = path.join(dir, 'xvfb-run.new');
  fs.mkdirSync(oldDir, { recursive: true });
  fs.mkdirSync(newDir, { recursive: true });
  const oldFile = path.join(oldDir, 'Xauthority');
  const newFile = path.join(newDir, 'Xauthority');
  fs.writeFileSync(oldFile, 'cookie-old');
  fs.writeFileSync(newFile, 'cookie-new');
  const past = new Date(Date.now() - 60 * 1000);
  fs.utimesSync(oldFile, past, past);

  const found = ml.resolveXauthority({ dir, env: {} });
  assert.equal(found.path, newFile, '가장 최근 xvfb-run 폴더의 Xauthority 를 고른다');
  assert.equal(found.source, 'xvfb-run');

  // 환경변수로 직접 준 값이 있으면 그쪽이 우선이다.
  const explicit = ml.resolveXauthority({ dir, env: { XAUTHORITY: oldFile } });
  assert.equal(explicit.path, oldFile);
  assert.equal(explicit.source, 'env');

  // xvfb-run 폴더가 없으면 null(인증 없이 시도한다).
  const empty = ml.resolveXauthority({ dir: path.join(dir, 'none'), env: {} });
  assert.equal(empty.path, null);
});

test('직접 로그인: X 인증이 틀려 크롬이 바로 죽으면 XAUTHORITY 없이 한 번 더 시도한다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-xauth-retry-'));
  const calls = [];
  let seq = 0;
  const flaky = (cmd, args, opts) => {
    seq += 1;
    const proc = new EventEmitter();
    proc.pid = 51000 + seq;
    proc.killed = false;
    proc.stderr = new EventEmitter();
    proc.kill = () => { proc.killed = true; setTimeout(() => proc.emit('exit', 0, 'SIGTERM'), 5); return true; };
    calls.push({ env: opts.env, args, pid: proc.pid });
    if (seq === 1) {
      setTimeout(() => {
        proc.stderr.emit('data', 'Authorization required, but no authorization protocol specified\n');
        proc.emit('exit', 1, null);
      }, 5);
    }
    return proc;
  };
  const manager = ml.createManager({ spawn: flaky, dataDir: dir, probeMs: 40, xauthority: '/tmp/xvfb-run.wrong/Xauthority', log: () => {} });
  const r = await manager.start({ channelId: 'nol' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(calls.length, 2, '인증 포함 1회 + 인증 없이 1회');
  assert.equal(calls[0].env.XAUTHORITY, '/tmp/xvfb-run.wrong/Xauthority');
  assert.equal('XAUTHORITY' in calls[1].env, false);
});

// ---- 2) 서버 API 통합 테스트 ----------------------------------------------
const PORT = 3493;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-manual-login-token';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-manuallogin-api-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 아직 */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
async function api(p, opts = {}) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const bridgeJson = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', 'x-stayops-bridge': TOKEN }, body: JSON.stringify(o) });

before(async () => {
  proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_BRIDGE_TOKEN: TOKEN,
      STAYOPS_DATA_DIR: path.join(tmpDir, 'data'),
      STAYOPS_MANUAL_LOGIN_FAKE: '1', STAYOPS_MANUAL_LOGIN_PROBE_MS: '10',
    },
    stdio: 'pipe',
  });
  await waitUp();
});
after(async () => {
  if (proc) { proc.kill(); await new Promise((r) => proc.once('exit', r)); proc = null; }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('API: 직접 로그인 상태 — 처음에는 꺼져 있고 채널 5곳을 알려 준다', async () => {
  const { status, body } = await api('/api/channels/manual-login/status');
  assert.equal(status, 200);
  assert.equal(body.active, false);
  assert.equal(body.bridgePaused, false);
  assert.equal(body.vncUrl, VNC_EXPECT);
  assert.deepEqual(body.channels.map((c) => c.id).sort(), ['agoda', 'kkulstay', 'naver', 'nol', 'yeogi']);
});

test('API: 잘못된 채널로는 창을 열지 않고 400 + 이유를 돌려준다', async () => {
  const { status, body } = await api('/api/channels/manual-login/start', json({ channelId: 'coupang' }));
  assert.equal(status, 400);
  assert.equal(body.code, 'bad_channel');
  assert.match(String(body.error), /채널/);
  const st = await api('/api/channels/manual-login/status');
  assert.equal(st.body.active, false, '실패하면 상태는 그대로 꺼짐');
});

test('API: 시작하면 브리지가 멈추고(claim 409), worker 는 작업을 가져가지 않는다', async () => {
  const started = await api('/api/channels/manual-login/start', json({ channelId: 'nol' }));
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.active, true);
  assert.equal(started.body.channelId, 'nol');
  assert.equal(started.body.bridgePaused, true);
  assert.equal(started.body.vncUrl, VNC_EXPECT);
  assert.ok(started.body.pid);

  const chStatus = await api('/api/channels/status');
  assert.equal(chStatus.body.bridgePaused, true);
  assert.equal(chStatus.body.manualLogin.channelId, 'nol');

  // 브리지가 가져갈 작업을 하나 만들어 둔다.
  const created = await api('/api/channels/sync', json({ channels: ['nol'], confirm: true }));
  const job = created.body.jobs[0];
  assert.equal(job.status, 'pending_bridge');

  const claim = await api(`/api/channels/jobs/${job.id}/claim`, bridgeJson({ bridgeId: 'test-bridge' }));
  assert.equal(claim.status, 409);
  assert.equal(claim.body.code, 'bridge_paused');

  const summary = await worker.runOnce({ limit: 10, quiet: true, bridgeId: 'test-bridge' },
    { baseUrl: BASE, token: TOKEN, sessions: {} });
  assert.equal(summary.paused, true, JSON.stringify(summary));
  assert.equal(summary.claimed, 0);
  assert.ok(summary.skipped.some((s) => String(s.reason).includes('manual-login')));

  const jobs = await api('/api/channels/jobs?channel=nol&limit=5');
  const still = jobs.body.jobs.find((j) => j.id === job.id);
  assert.equal(still.status, 'pending_bridge', '직접 로그인 중에는 claim 하지 않는다');
  assert.equal(still.attempts, 0);
});

test('API: [로그인 완료 · 닫기]는 창을 닫고 브리지를 재개하며 그 채널 sync 1회를 큐에 넣는다', async () => {
  const stopped = await api('/api/channels/manual-login/stop', json({ sync: true }));
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  assert.equal(stopped.body.active, false);
  assert.equal(stopped.body.bridgePaused, false);
  assert.equal(stopped.body.stopped.channelId, 'nol');
  assert.equal(stopped.body.stopped.flushed, true);
  assert.ok(stopped.body.sync, 'sync 결과를 함께 돌려준다');
  assert.equal(Array.isArray(stopped.body.sync.jobs), true);

  const chStatus = await api('/api/channels/status');
  assert.equal(chStatus.body.bridgePaused, false);
  assert.equal(chStatus.body.manualLogin.active, false);

  // 재개됐으니 브리지가 다시 작업을 가져간다(세션이 없으니 applied:false 로 정직하게 닫힌다).
  const summary = await worker.runOnce({ limit: 10, quiet: true, bridgeId: 'test-bridge' },
    { baseUrl: BASE, token: TOKEN, sessions: {} });
  assert.equal(summary.paused, false);
  assert.ok(summary.claimed >= 1, JSON.stringify(summary));
  assert.equal(summary.failed, 0, JSON.stringify(summary));
});

// ---- 3) 화면(마크업·스크립트) 테스트 --------------------------------------
test('화면: 설정의 채널 파트너 계정과 채널 카드에 [직접 로그인] 버튼이 있다', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(app, /\/api\/channels\/manual-login\/start/);
  assert.match(app, /\/api\/channels\/manual-login\/stop/);
  assert.match(app, /data-manual="\$\{p\.id\}"/);
  assert.match(app, /data-manual-login="\$\{ch\}"/);
  assert.match(app, /로그인 완료 · 닫기/);
});

test('화면: noVNC 를 iframe 모달로 띄우고 새 창 링크를 함께 둔다', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');
  assert.match(app, /manualLoginFrame/);
  assert.match(app, /vnc\.html\?autoconnect=1&resize=scale&reconnect=1&path=vnc\/websockify/);
  // 서버가 준 vncUrl 의 쿼리(path=vnc/websockify)를 잘라 버리면 안 된다.
  assert.ok(!app.includes("vncUrl.split('?')"), 'vncUrl 쿼리를 잘라 버리면 noVNC 가 붙지 않는다');
  assert.match(app, /manualLoginOpenTab/);
  assert.match(html, /id="manualLoginModal"/);
  assert.match(html, /id="manualLoginFrame"/);
  assert.match(html, /id="manualLoginDoneBtn"/);
  assert.match(css, /\.manual-login-box/);
  assert.match(css, /#manualLoginFrame\{[^}]*width:100%/);
  // 캐시 버스트 — 예전 index.html 이 iframe 없는 화면을 계속 보여 주지 않게.
  assert.match(html, /app\.js\?v=20261212v/);
  assert.match(html, /style\.css\?v=20261212v/);
  assert.ok(!/\?v=20261212u/.test(html), '예전 캐시 버전이 남아 있으면 안 된다');
});

test('브리지 유닛 파일: 직접 로그인 화면용 Xvfb(:99) 를 문서화한다', () => {
  const unit = fs.readFileSync(path.join(ROOT, 'deploy', 'stayops-bridge.service'), 'utf8');
  assert.match(unit, /STAYOPS_VNC_DISPLAY/);
});
