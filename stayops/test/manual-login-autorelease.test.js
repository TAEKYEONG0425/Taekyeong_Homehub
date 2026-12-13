// StayOps — 직접 로그인 창이 '스스로' 닫혔을 때 브리지 자동 재개 (2026-12-12 긴급 재발 방지).
//
// 왜: [로그인 완료 · 닫기]를 누르지 않고 noVNC 안 크롬의 X 를 눌러 닫으면 state.bridgePaused 가
//     선 채로 남아 채널 조회·새로고침이 영원히 '조회 중…'에 머물렀다. 이제는
//      ① 크롬 exit/close 이벤트가 오는 즉시,
//      ② 상태를 볼 때 저장된 pid 가 죽어 있으면(getStatus),
//     서버가 bridgePaused=false · manualLogin(꺼짐) 으로 되돌리고 persist()+SSE(state-changed)를 보낸다.
//     화면은 대기 이유('앞선 작업 대기 중 (수동 로그인이 열려 있음)')와 60초 타임아웃 실패 사유를 적는다.
//
// Run: npm test (실제 크롬·실제 사이트는 열지 않는다 — 가짜 spawn/가짜 pid 만 쓴다)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn: spawnReal } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ml = require('../lib/channels/manual-login');
const executor = require('../lib/channels/executor');
const worker = require('../bridge/worker.js');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

// ---- 도우미 -----------------------------------------------------------------
// 크롬을 우리가 죽이지 않고, 테스트가 직접 exit/close 를 낼 수 있는 가짜 spawn.
function controllableSpawn() {
  const procs = [];
  const spawnFn = (cmd, args, opts) => {
    const proc = new EventEmitter();
    proc.pid = 47100 + procs.length;
    proc.killed = false;
    proc.stderr = new EventEmitter();
    proc.kill = () => { proc.killed = true; return true; }; // 우리가 닫은 경우엔 exit 이벤트가 없다
    procs.push({ proc, args, env: (opts && opts.env) || {} });
    return proc;
  };
  spawnFn.procs = procs;
  return spawnFn;
}
function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function managerWith(spawnFn, dir, extra = {}) {
  const exits = [];
  const manager = ml.createManager({
    spawn: spawnFn, dataDir: dir, probeMs: 5, lockWaitMs: 50, stopWaitMs: 200,
    xauthority: '', autofill: false, log: () => {},
    onExit: (info) => exits.push(info),
    ...extra,
  });
  return { manager, exits };
}
async function waitFor(fn, { timeoutMs = 4000, stepMs = 50 } = {}) {
  const by = Date.now() + timeoutMs;
  while (Date.now() < by) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return false;
}

// ---- ① 크롬이 스스로 종료되면 즉시 해제 + onExit -----------------------------
test('자동 해제: 크롬 exit 이벤트가 오면 즉시 상태를 내리고 onExit 로 서버에 알린다', async () => {
  const dir = tmpDir('stayops-autorelease-');
  const spawn = controllableSpawn();
  const { manager, exits } = managerWith(spawn, dir);
  const started = await manager.start({ channelId: 'nol' });
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(manager.status().active, true);
  assert.equal(exits.length, 0, '창이 열려 있는 동안에는 알리지 않는다');

  // 사장님이 noVNC 안 크롬의 X 를 눌렀다 — 크롬이 스스로 끝난다.
  spawn.procs[0].proc.emit('exit', 0, null);

  assert.equal(exits.length, 1, '스스로 닫히면 한 번 알린다');
  assert.deepEqual(
    { channelId: exits[0].channelId, pid: exits[0].pid, reason: exits[0].reason, code: exits[0].code },
    { channelId: 'nol', pid: started.pid, reason: 'window_closed', code: 0 },
  );
  const st = manager.status();
  assert.equal(st.active, false, '상태 조회도 곧바로 꺼짐');
  assert.equal(st.lastExit.code, 0);

  // close 가 뒤따라 와도(Chromium 은 exit→close 를 둘 다 낸다) 두 번 알리지 않는다.
  spawn.procs[0].proc.emit('close', 0, null);
  assert.equal(exits.length, 1, 'exit·close 중복 알림 금지');
});

test('자동 해제: close 이벤트만 와도(exit 을 못 받은 경우) 해제한다', async () => {
  const dir = tmpDir('stayops-autorelease-close-');
  const spawn = controllableSpawn();
  const { manager, exits } = managerWith(spawn, dir);
  const started = await manager.start({ channelId: 'yeogi' });
  assert.equal(started.ok, true, JSON.stringify(started));
  spawn.procs[0].proc.emit('close', 0, null);
  assert.equal(exits.length, 1);
  assert.equal(exits[0].channelId, 'yeogi');
  assert.equal(manager.status().active, false);
});

test('자동 해제: 우리가 [닫기]·채널 전환으로 죽인 것은 "스스로 닫힘"으로 알리지 않는다', async () => {
  const dir = tmpDir('stayops-autorelease-stop-');
  const spawn = controllableSpawn();
  const { manager, exits } = managerWith(spawn, dir);

  await manager.start({ channelId: 'nol' });
  const stopped = await manager.stop({});
  assert.equal(stopped.ok, true);
  assert.equal(exits.length, 0, 'stop() 은 onExit 를 부르지 않는다');
  assert.equal(manager.status().active, false);

  // 창을 바꾸는 경우(switch)도 마찬가지다.
  await manager.start({ channelId: 'agoda' });
  await manager.start({ channelId: 'naver' });
  assert.equal(exits.length, 0, 'switch 는 onExit 를 부르지 않는다');
  await manager.stop({});
});

test('자동 해제: 서버 재기동 뒤 이어받은(adopt) 창의 pid 가 죽으면 상태 조회만으로 해제한다', async () => {
  const dir = tmpDir('stayops-autorelease-adopt-');
  const profile = executor.profileDir(dir, 'nol');
  fs.mkdirSync(profile, { recursive: true });
  // 그 프로필로 띄운 크롬처럼 보이는 실제 프로세스(브리지 크롬 역할).
  //  --user-data-dir 를 **명령줄 인자**로 가져야 /proc/<pid>/cmdline 검사(pidUsesProfile)를 통과한다.
  const scriptFile = path.join(dir, 'fake-chrome.js');
  fs.writeFileSync(scriptFile, 'setTimeout(() => {}, 30000);\n');
  const child = spawnReal(process.execPath,
    [scriptFile, `--user-data-dir=${profile}`], { stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 150)); // cmdline 이 /proc 에 보이도록
    const { manager, exits } = managerWith(controllableSpawn(), dir);
    const adopted = manager.adopt({ active: true, channelId: 'nol', pid: child.pid, startedAt: new Date().toISOString() });
    assert.equal(adopted.active, true, JSON.stringify(adopted));
    assert.equal(manager.status().active, true);
    assert.equal(manager.status().adopted, true);
    assert.equal(exits.length, 0);

    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    // 이어받은 창은 exit 이벤트 핸들이 없다 — 상태 조회가 pid 생존(process.kill(pid,0))으로 알아낸다.
    assert.ok(await waitFor(() => manager.status().active === false), 'pid 가 죽었는데도 active 로 남았다');
    assert.equal(exits.length, 1);
    assert.equal(exits[0].reason, 'pid_gone');
    assert.equal(manager.status().lastExit.reason, 'pid_gone');
  } finally {
    try { child.kill('SIGKILL'); } catch (_) { /* 이미 종료 */ }
  }
});

test('자동 해제: 서버는 창 종료 콜백(onExit)을 매니저에 연결하고 pid 사망도 직접 확인한다', () => {
  assert.match(serverSrc, /onExit:\s*\(info\)\s*=>\s*onManualLoginExit\(info\)/, 'onExit 연결이 없다');
  assert.match(serverSrc, /function onManualLoginExit\(/, 'onManualLoginExit 구현이 없다');
  // 즉시 해제: bridgePaused=false + manualLogin 꺼짐 + persist(=SSE state-changed)
  const body = serverSrc.slice(serverSrc.indexOf('function onManualLoginExit('));
  const fn = body.slice(0, body.indexOf('\n}\n') + 2);
  assert.match(fn, /state\.bridgePaused = false/);
  assert.match(fn, /state\.manualLogin = newManualLoginState\(/);
  assert.match(fn, /persist\(\)/);
  // 상태 조회 때 저장된 pid 사망 확인
  assert.match(serverSrc, /manualLogin\.isPidAlive\(saved\.pid\)/);
});

// ---- ② 서버 API: 스스로 닫히면 자동 재개 + SSE -------------------------------
const PORT = 3496; // 다른 테스트와 겹치지 않는 포트(3493·3494 는 memos/manual-login 이 쓴다)
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-manual-login-autorelease';
const tmp = tmpDir('stayops-autorelease-api-');
const STATE_FILE = path.join(tmp, 'state.json');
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

before(async () => {
  proc = spawnReal(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_BRIDGE_TOKEN: TOKEN,
      STAYOPS_DATA_DIR: path.join(tmp, 'data'),
      STAYOPS_MANUAL_LOGIN_FAKE: '1', STAYOPS_MANUAL_LOGIN_PROBE_MS: '10',
      // 크롬(가짜)이 스스로 닫히는 상황 — 사장님이 X 를 누른 것과 같다.
      STAYOPS_MANUAL_LOGIN_FAKE_AUTO_EXIT_MS: '1500',
    },
    stdio: 'pipe',
  });
  await waitUp();
});
after(async () => {
  if (proc) { proc.kill(); await new Promise((r) => proc.once('exit', r)); proc = null; }
  fs.rmSync(tmp, { recursive: true, force: true });
});

function openSse() {
  const ctrl = new AbortController();
  let buf = '';
  const ready = fetch(BASE + '/api/events', { signal: ctrl.signal }).then(async (res) => {
    const reader = res.body.getReader();
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += Buffer.from(value).toString('utf8');
        }
      } catch (_) { /* 닫힘 */ }
    })();
    return res;
  });
  return { ready, text: () => buf, close: () => { try { ctrl.abort(); } catch (_) { /* 무시 */ } } };
}

test('API: 창이 스스로 닫히면 서버가 스스로 정리한다 — active=false·bridgePaused=false + SSE + state.json', async () => {
  const sse = openSse();
  try {
    await sse.ready;
    await waitFor(() => sse.text().includes('event: hello'));

    const started = await api('/api/channels/manual-login/start', json({ channelId: 'nol' }));
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal(started.body.active, true);
    assert.equal(started.body.bridgePaused, true);
    const paused = await api('/api/channels/status');
    assert.equal(paused.body.bridgePaused, true);
    assert.equal(paused.body.manualLogin.active, true);
    const revBefore = (await api('/api/version')).body.rev;

    // 대기 중인 조회는 '조회 중…'이 아니라 이유를 돌려준다(화면이 그대로 보여 준다).
    const refresh = await api('/api/channels/live-status/refresh', json({ date: '2026-12-12', channels: ['nol'] }));
    assert.equal(refresh.status, 200, JSON.stringify(refresh.body));
    assert.equal(refresh.body.bridgePaused, true);
    assert.match(String(refresh.body.waitReason), /앞선 작업 대기 중/);
    assert.match(String(refresh.body.waitReason), /수동 로그인이 열려 있음/);

    // [로그인 완료 · 닫기] 를 누르지 않았는데 크롬(가짜)이 스스로 끝난다.
    assert.ok(await waitFor(async () => (await api('/api/channels/manual-login/status')).body.active === false),
      '창이 스스로 닫혔는데도 active 로 남았다(브리지가 계속 멈춤)');

    const after = await api('/api/channels/status');
    assert.equal(after.body.bridgePaused, false, 'bridgePaused 가 저절로 풀리지 않았다');
    assert.equal(after.body.manualLogin.active, false);
    assert.equal(after.body.manualLogin.endedReason, 'window_closed');

    // persist() → state.json 에도 꺼진 상태로 남는다(서버를 다시 켜도 멈춰 있지 않다).
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    assert.equal(saved.bridgePaused, false);
    assert.equal(saved.manualLogin.active, false);

    // 다른 화면이 바로 따라오도록 SSE(state-changed)가 나간다.
    const revAfter = (await api('/api/version')).body.rev;
    assert.ok(revAfter > revBefore, `rev 가 오르지 않았다(${revBefore} → ${revAfter})`);
    assert.ok(await waitFor(() => sse.text().includes(`"rev":${revAfter}`)), 'SSE state-changed 가 오지 않았다');

    // 브리지도 다시 움직인다(멈춘 채로 남지 않는다).
    const summary = await worker.runOnce({ limit: 5, quiet: true, bridgeId: 'test-bridge-autorelease' },
      { baseUrl: BASE, token: TOKEN, sessions: {} });
    assert.equal(summary.paused, false, JSON.stringify(summary));
  } finally {
    sse.close();
  }
});

// ---- ③ 화면: 대기 이유 + 60초 타임아웃 ---------------------------------------
// app.js 함수 본문만 꺼내 필요한 값을 주입해 그대로 실행한다(브라우저 없이 동작 검사).
function fnBody(name, { async = false } = {}) {
  const sig = `${async ? 'async ' : ''}function ${name}(`;
  const i = app.indexOf(sig);
  assert.ok(i >= 0, `${name} 함수가 없습니다`);
  const j = app.indexOf('\n}\n', i);
  assert.ok(j > i, `${name} 함수 끝을 찾지 못했습니다`);
  return app.slice(i, j + 2);
}
const CHANNEL_NAME = (id) => ({ yeogi: '여기어기', nol: '야놀자', agoda: '아고다', naver: '네이버', kkulstay: '꿀스테이' }[id] || null);

test('화면: 수동 로그인이 열려 있으면 버튼이 "앞선 작업 대기 중 (… 수동 로그인이 열려 있음)" 이다', () => {
  const pausedFn = new Function('chvStatusMeta', 'chvChannelName',
    `${fnBody('chvPausedReason')}\n; return chvPausedReason;`)(null, CHANNEL_NAME);
  const busyFn = new Function('chvPausedReason', 'chvStatusMeta',
    `${fnBody('chvBusyReason')}\n; return chvBusyReason;`)(pausedFn, null);

  const paused = { bridgePaused: true, manualLogin: { active: true, channelId: 'nol', label: '놀 (NOL)' } };
  assert.equal(pausedFn(paused), '앞선 작업 대기 중 (야놀자 수동 로그인이 열려 있음)');
  assert.equal(busyFn(paused), '앞선 작업 대기 중 (야놀자 수동 로그인이 열려 있음)');
  // 채널 이름을 모를 때도 이유는 그대로 보인다.
  assert.equal(pausedFn({ bridgePaused: true, manualLogin: { active: true, channelId: '???' } }),
    '앞선 작업 대기 중 (수동 로그인이 열려 있음)');
  // 브리지만 멈춘 경우 / 아무 이유도 없을 때
  assert.equal(pausedFn({ bridgePaused: true, manualLogin: null }), '앞선 작업 대기 중 (브리지 일시 중지)');
  assert.equal(pausedFn(null), null);
  assert.equal(busyFn(null), '조회 중…');

  // 카드 버튼은 대기 중일 때 '조회 중…'이 아니라 이유를 쓴다.
  const labelFn = new Function('chvRefreshBusy', 'chvBusyReason', 'chvStatusMeta',
    `${fnBody('chvRetryLabel')}\n; return chvRetryLabel;`)({ nol: true }, busyFn, paused);
  assert.equal(labelFn('nol', { action: 'refresh' }), '앞선 작업 대기 중 (야놀자 수동 로그인이 열려 있음)');
  const idle = new Function('chvRefreshBusy', 'chvBusyReason', 'chvStatusMeta',
    `${fnBody('chvRetryLabel')}\n; return chvRetryLabel;`)({}, busyFn, null);
  assert.equal(idle('nol', { action: 'refresh' }), '↻ 새로고침');
  assert.equal(idle('nol', { action: 'relogin' }), '↻ 다시 로그인');
  // '조회 중…'만 남기는 예전 코드가 돌아오지 않게
  assert.ok(!/chvRefreshBusy\[ch\]\)\s*return '조회 중…'/.test(app), '버튼이 이유 없이 조회 중… 만 보여 준다');
});

test('화면: 대기 타임아웃은 60초이고, 넘기면 실패 사유를 화면에 남긴다', async () => {
  assert.match(app, /const CHV_WAIT_TIMEOUT_MS = 60000;/, '60초 상수가 없다');

  const timeoutText = new Function(`${fnBody('chvTimeoutText')}\n; return chvTimeoutText;`)();
  assert.equal(timeoutText(null), '조회 시간 초과 — 잠시 후 다시 시도해 주세요');
  assert.match(timeoutText('앞선 작업 대기 중 (수동 로그인이 열려 있음)'), /^조회 시간 초과 — 잠시 후 다시 시도해 주세요 \(.+\)$/);

  // 대기 루프는 timeoutMs 를 넘기면 false 로 끝난다(무한 '조회 중…' 금지).
  const wait = new Function('CHV_WAIT_TIMEOUT_MS', 'chvLiveSignal', 'loadChannelLive',
    `${fnBody('chvWaitLive', { async: true })}\n; return chvWaitLive;`)(60000, () => 'same', async () => {});
  const t0 = Date.now();
  const timedOut = await wait('nol', 'same', { timeoutMs: 120, pollMs: 20 });
  const spent = Date.now() - t0;
  assert.equal(timedOut, false, '값이 그대로인데 성공으로 끝났다');
  assert.ok(spent >= 110 && spent < 2000, `시간 초과가 ${spent}ms`);

  // 값이 바뀌면 바로 성공으로 끝난다.
  let hits = 0;
  const wait2 = new Function('CHV_WAIT_TIMEOUT_MS', 'chvLiveSignal', 'loadChannelLive',
    `${fnBody('chvWaitLive', { async: true })}\n; return chvWaitLive;`)(60000, () => (hits++ >= 2 ? 'changed' : 'same'), async () => {});
  assert.equal(await wait2('nol', 'same', { timeoutMs: 5000, pollMs: 10 }), true);

  // 새로고침은 기본 60초로 기다리고, 실패하면 사유 문구를 쓴다.
  const refreshBody = fnBody('chvRefreshChannel');
  assert.match(refreshBody, /chvWaitLive\(ch, before\)/, '기본(60초) 대기를 쓰지 않는다');
  assert.match(refreshBody, /chvTimeoutText\(/, '타임아웃 사유를 화면에 쓰지 않는다');
  assert.match(refreshBody, /chvWaitHint\(/, '대기 중 다음 행동을 알려 주지 않는다');
  const hint = new Function(`${fnBody('chvWaitHint')}\n; return chvWaitHint;`)();
  assert.equal(hint('앞선 작업 대기 중 (야놀자 수동 로그인이 열려 있음)'), '로그인 창을 닫으면 조회가 이어집니다.');
  assert.equal(hint('앞선 작업 대기 중 (브리지 일시 중지)'), '실행기(브리지)가 다시 움직이면 이어서 읽습니다.');
});

test('화면: index.html 캐시 버스트를 올려 예전 app.js 가 계속 쓰이지 않게 한다', () => {
  // 정확한 버전은 고정하지 않는다 — 다음 배포에서 또 올려도 깨지지 않게 하한만 본다.
  const appVer = /app\.js\?v=(\d{8}[a-z])/.exec(html);
  const cssVer = /style\.css\?v=(\d{8}[a-z])/.exec(html);
  assert.ok(appVer && appVer[1] >= '20261213c', 'app.js 캐시 버스트가 낡음');
  assert.ok(cssVer && cssVer[1] >= '20261213c', 'style.css 캐시 버스트가 낡음');
  assert.ok(!/\?v=20261212[uvwxy]/.test(html), '예전 캐시 버전이 남아 있다');
});
