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
const cdp = require('../lib/channels/executor/cdp');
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

// ---- 1-b) 저장 계정 자동 입력 (가짜 크롬 + 가짜 CDP) --------------------------
// 실제 크롬·실제 사이트 없이 '무엇이 채워졌고 무엇은 안 했는지'만 본다.
const LOGIN_INPUTS = [
  { index: 0, type: 'text', name: 'uid', placeholder: '아이디를 입력해주세요', ariaLabel: '', visible: true, disabled: false, readOnly: false },
  { index: 1, type: 'password', name: 'upw', placeholder: '비밀번호', ariaLabel: '', visible: true, disabled: false, readOnly: false },
];
const NO_PASSWORD_INPUTS = [
  { index: 0, type: 'text', name: 'q', placeholder: '검색', ariaLabel: '', visible: true, disabled: false, readOnly: false },
];

// 실행기 helpers.fillLogin 이 실제로 부르는 두 가지 스크립트에만 대답하는 가짜 페이지.
//  - 입력칸 목록 스크립트 → inputs
//  - 값 넣기 스크립트 → 새 값을 되읽어 돌려준다(refuseId 면 아이디가 안 들어간 것처럼)
function fakePage({ inputs = LOGIN_INPUTS, refuseId = false, readyState = 'complete', detachError = false } = {}) {
  const evals = [];
  const state = { idValue: '', pwLength: 0, detached: 0 };
  return {
    evals,
    state,
    async eval(expr) {
      evals.push(expr);
      if (expr === 'document.readyState') return readyState;
      if (expr.includes('window.__s')) return true; // 실행기 페이지 도구 주입
      if (expr.includes("document.querySelectorAll('input')") && expr.includes('readOnly:')) return inputs;
      if (expr.includes('__s.setValue(idEl')) {
        const id = JSON.parse(/__s\.setValue\(idEl, (".*?")/.exec(expr)[1]);
        const pw = JSON.parse(/__s\.setValue\(pwEl, (".*?")/.exec(expr)[1]);
        state.idValue = refuseId ? '' : id;
        state.pwLength = String(pw).length;
        return { idValue: state.idValue, idName: 'uid', idPlaceholder: '아이디를 입력해주세요', pwLength: state.pwLength };
      }
      return true;
    },
    async detach() { state.detached += 1; if (detachError) throw new Error('detach failed'); },
  };
}

function autofillManager({ creds = null, page = null, connect = null, extra = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-autofill-'));
  if (creds) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'channel-secrets.json'), JSON.stringify(creds));
  }
  const fake = ml.createFakeSpawn({});
  const logs = [];
  const calls = [];
  const manager = ml.createManager({
    spawn: fake, dataDir: dir, probeMs: 5, lockWaitMs: 20, stopWaitMs: 200,
    xauthority: '', sleep: () => Promise.resolve(), log: (m) => logs.push(String(m)),
    autofillReadyWaitMs: 0, autofillFieldWaitMs: 30, autofillBudgetMs: 500,
    connect: connect || (async (opts) => { calls.push(opts); return page || fakePage(); }),
    ...extra,
  });
  return { dir, fake, manager, logs, calls, page };
}

test('자동 입력: 저장된 계정이 있으면 아이디·비밀번호 칸을 채우고 로그인 버튼은 누르지 않는다', async () => {
  const password = 'pw-secret-9481';
  const page = fakePage();
  const { fake, manager, logs, calls } = autofillManager({ creds: { nol: { loginId: 'haemil-id', password } }, page });
  const r = await manager.start({ channelId: 'nol' });

  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.autofill, 'filled', JSON.stringify(r));
  assert.match(r.autofillNote, /채워/);
  // 실제로 아이디·비밀번호가 입력칸에 들어갔다(값을 되읽어 확인).
  assert.equal(page.state.idValue, 'haemil-id');
  assert.equal(page.state.pwLength, password.length);
  // 크롬에는 DevTools 포트가 열려 있고, 같은 포트로 붙었다.
  const spawnCall = fake.calls.find((c) => !c.signal);
  const portArg = spawnCall.args.find((a) => a.startsWith('--remote-debugging-port='));
  assert.ok(portArg, `DevTools 포트 인자가 없다: ${spawnCall.args.join(' ')}`);
  const port = Number(portArg.split('=')[1]);
  assert.ok(port > 1024, portArg);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].port, port);
  // CDP 연결은 놓았지만 창(탭)은 닫지 않았다.
  assert.equal(page.state.detached, 1);
  assert.equal(manager.status().active, true, '자동 입력 뒤에도 창은 살아 있다');
  assert.equal(fake.calls.filter((c) => c.signal).length, 0, '크롬을 죽이지 않는다');
  // 자동 제출·버튼 클릭은 하지 않았다.
  const actions = page.evals.filter((e) => !e.includes('window.__s'));
  for (const expr of actions) {
    assert.ok(!/requestSubmit|\.click\(|dispatchMouseEvent|pressKey/.test(expr), `제출/클릭 스크립트가 있다: ${expr.slice(0, 120)}`);
  }
  // 비밀번호 평문은 로그·응답 어디에도 남지 않는다.
  assert.ok(!logs.join('\n').includes(password), '로그에 비밀번호가 남았다');
  assert.ok(!JSON.stringify(r).includes(password), '응답에 비밀번호가 남았다');
  assert.ok(!JSON.stringify(manager.status()).includes(password), '상태에 비밀번호가 남았다');
});

test('자동 입력: 저장된 계정이 없으면 no_credentials 로 조용히 건너뛰고 창은 그대로 둔다', async () => {
  const { fake, manager, calls } = autofillManager({});
  const r = await manager.start({ channelId: 'yeogi' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.autofill, 'no_credentials');
  assert.equal(calls.length, 0, '계정이 없으면 CDP 에 붙지 않는다');
  assert.equal(manager.status().active, true);
  assert.equal(fake.calls.filter((c) => c.signal).length, 0);
});

test('자동 입력: 이미 로그인된 화면(입력칸 없음)이면 no_fields 로 건너뛴다', async () => {
  const page = fakePage({ inputs: NO_PASSWORD_INPUTS });
  const { manager } = autofillManager({ creds: { agoda: { loginId: 'haemil-id', password: 'pw-1' } }, page });
  const r = await manager.start({ channelId: 'agoda' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.autofill, 'no_fields');
  assert.match(r.autofillNote, /입력칸이 없어/);
  assert.equal(page.state.idValue, '', '입력칸이 없으면 아무 값도 넣지 않는다');
  assert.equal(manager.status().active, true);
});

test('자동 입력: CDP 연결이 실패/시간 초과여도 start 는 성공하고 창은 살아 있다', async () => {
  const creds = { naver: { loginId: 'haemil-id', password: 'pw-cdp-fail' } };
  // (1) 연결이 바로 실패
  const failed = autofillManager({ creds, connect: async () => { throw new Error('DevTools 접속 실패(포트 1)'); } });
  const r1 = await failed.manager.start({ channelId: 'naver' });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r1.autofill, 'cdp_unavailable');
  assert.equal(failed.manager.status().active, true);
  assert.equal(failed.fake.calls.filter((c) => c.signal).length, 0, '실패해도 크롬을 죽이지 않는다');
  assert.ok(!JSON.stringify(r1).includes('pw-cdp-fail'));

  // (2) 연결이 영원히 안 끝남 → 정해진 시간(autoFillBudgetMs) 안에 돌아온다.
  //     예산을 넘긴 것은 'CDP 실패'가 아니라 '시간 초과'다 — 화면 안내도 그렇게 구분한다.
  const started = Date.now();
  const hung = autofillManager({ creds: { kkulstay: { loginId: 'haemil-id', password: 'pw-hang' } }, connect: () => new Promise(() => {}) });
  const r2 = await hung.manager.start({ channelId: 'kkulstay' });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.autofill, 'timeout', JSON.stringify(r2));
  assert.equal(r2.autofillNote, ml.AUTOFILL_NOTE.timeout);
  assert.ok(Date.now() - started < 3000, `시간 초과가 너무 늦다: ${Date.now() - started}ms`);
  assert.equal(hung.manager.status().active, true);
});

test('자동 입력: 사이트가 아이디 입력을 되돌려도(failed) 창은 그대로 두고 상태만 남긴다', async () => {
  const page = fakePage({ refuseId: true });
  const { manager } = autofillManager({ creds: { nol: { loginId: 'haemil-id', password: 'pw-refuse' } }, page });
  const r = await manager.start({ channelId: 'nol' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.autofill, 'failed');
  assert.equal(manager.status().active, true);
});

test('자동 입력: 끄면(autofill:false) DevTools 포트도 열지 않고 skipped', async () => {
  const { fake, manager, calls } = autofillManager({ creds: { nol: { loginId: 'haemil-id', password: 'pw-off' } }, extra: { autofill: false } });
  const r = await manager.start({ channelId: 'nol' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.autofill, 'skipped');
  assert.equal(calls.length, 0);
  const spawnCall = fake.calls.find((c) => !c.signal);
  assert.ok(!spawnCall.args.some((a) => a.startsWith('--remote-debugging-port=')), '끈 경우에는 디버거 포트를 열지 않는다');
});

test('cdp.attach: 열려 있지 않은 포트면 짧은 시간 안에 오류로 끝난다(창은 건드리지 않는다)', async () => {
  const port = await cdp.freePort();
  const t0 = Date.now();
  await assert.rejects(cdp.attach({ port, connectTimeoutMs: 400 }), /DevTools 접속 실패/);
  assert.ok(Date.now() - t0 < 5000);
  await assert.rejects(cdp.attach({ port: 0 }), /포트/);
});

// ---- 1-c) 가짜 DevTools 서버(진짜 WebSocket) ---------------------------------
// cdp.attach 가 /json/version 을 읽고 WebSocket 으로 붙어 CDP 메서드를 주고받는지
// 실제 프로토콜로 확인한다(크롬은 없지만 붙는 길 자체는 진짜다).
const http = require('node:http');
const crypto = require('node:crypto');

function wsAccept(key) {
  return crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
}
function wsFrame(text) {
  const payload = Buffer.from(text);
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}
function readFrames(state, chunk) {
  state.buf = Buffer.concat([state.buf, chunk]);
  const out = [];
  for (;;) {
    const b = state.buf;
    if (b.length < 2) break;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;
    if (len === 126) { if (b.length < 4) break; len = b.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (b.length < 10) break; len = Number(b.readBigUInt64BE(2)); off = 10; }
    let mask = null;
    if (masked) { if (b.length < off + 4) break; mask = b.subarray(off, off + 4); off += 4; }
    if (b.length < off + len) break;
    let payload = Buffer.from(b.subarray(off, off + len));
    if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
    state.buf = b.subarray(off + len);
    out.push({ opcode, text: payload.toString('utf8') });
  }
  return out;
}

function startMockCdp({ inputs = LOGIN_INPUTS, refuseId = false } = {}) {
  const sent = [];
  const dom = { idValue: '', pw: '' };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    if (req.url === '/json/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ Browser: 'Mock/1.0', webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/browser/mock` }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${wsAccept(req.headers['sec-websocket-key'])}\r\n\r\n`);
    const state = { buf: Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      for (const f of readFrames(state, chunk)) {
        if (f.opcode === 8) { try { socket.end(); } catch (_) { /* 무시 */ } continue; }
        if (f.opcode !== 1) continue;
        let msg;
        try { msg = JSON.parse(f.text); } catch (_) { continue; }
        sent.push({ method: msg.method, params: msg.params || {}, sessionId: msg.sessionId || null });
        let value;
        if (msg.method === 'Target.getTargets') value = { targetInfos: [{ type: 'page', targetId: 'T1', url: 'https://partner.example/login' }] };
        else if (msg.method === 'Target.attachToTarget') value = { sessionId: 'S1' };
        else if (msg.method === 'Runtime.evaluate') {
          const e = String(msg.params.expression);
          if (e === 'document.readyState') value = { result: { value: 'complete' } };
          else if (e.includes("document.querySelectorAll('input')") && e.includes('readOnly:')) value = { result: { value: inputs } };
          else if (e.includes('__s.setValue(idEl')) {
            const id = JSON.parse(/__s\.setValue\(idEl, (".*?")/.exec(e)[1]);
            const pw = JSON.parse(/__s\.setValue\(pwEl, (".*?")/.exec(e)[1]);
            dom.idValue = refuseId ? '' : id;
            dom.pw = String(pw);
            value = { result: { value: { idValue: dom.idValue, idName: 'uid', idPlaceholder: '아이디', pwLength: dom.pw.length } } };
          } else value = { result: { value: true } };
        } else value = {};
        try { socket.write(wsFrame(JSON.stringify({ id: msg.id, result: value }))); } catch (_) { /* 닫힘 */ }
      }
    });
    socket.on('error', () => { /* 무시 */ });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port, sent, dom,
      close: () => new Promise((done) => {
        for (const s of sockets) { try { s.destroy(); } catch (_) { /* 무시 */ } }
        server.close(() => done());
      }),
    }));
  });
}

test('cdp.attach ↔ 가짜 DevTools: 실제 WebSocket 으로 붙어 입력칸을 읽고 값을 넣는다', async () => {
  const mock = await startMockCdp();
  try {
    const page = await cdp.attach({ port: mock.port, connectTimeoutMs: 3000 });
    const r = await ml.autofillLogin(page, { loginId: 'haemil-id', password: 'pw-e2e-77' });
    assert.equal(r.status, 'filled', JSON.stringify(r));
    assert.equal(mock.dom.idValue, 'haemil-id');
    assert.equal(mock.dom.pw, 'pw-e2e-77');
    const methods = mock.sent.map((m) => m.method);
    assert.ok(methods.includes('Target.attachToTarget'), methods.join(','));
    assert.ok(methods.includes('Runtime.evaluate'), methods.join(','));
    // 창(탭)을 닫거나 화면을 이동시키거나 버튼을 누르지 않는다.
    for (const m of methods) assert.ok(!/Page\.close|Page\.navigate|Input\./.test(m), `하면 안 되는 CDP 호출: ${m}`);
    await page.detach();
    assert.equal(r.idName, 'uid');
  } finally {
    await mock.close();
  }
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
  // 저장된 계정이 없는 테스트 서버 — 자동 입력은 조용히 건너뛰고 창은 열린다.
  assert.equal(started.body.autofill, 'no_credentials');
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
  // 캐시 버스트 — 예전 index.html 이 iframe 없는 화면을 계속 보여 주지 않게(하한만 본다).
  const appVer = /app\.js\?v=(\d{8}[a-z])/.exec(html);
  const cssVer = /style\.css\?v=(\d{8}[a-z])/.exec(html);
  assert.ok(appVer && appVer[1] >= '20261213c', 'app.js 캐시 버스트가 낡음');
  assert.ok(cssVer && cssVer[1] >= '20261213c', 'style.css 캐시 버스트가 낡음');
  assert.ok(!/\?v=20261212[uvwxy]/.test(html), '예전 캐시 버전이 남아 있으면 안 된다');
});

test('브리지 유닛 파일: 직접 로그인 화면용 Xvfb(:99) 를 문서화한다', () => {
  const unit = fs.readFileSync(path.join(ROOT, 'deploy', 'stayops-bridge.service'), 'utf8');
  assert.match(unit, /STAYOPS_VNC_DISPLAY/);
});
