// StayOps — 채널 파트너센터 '직접 로그인' 창(원격 화면 noVNC).
//
// 왜 필요한가
//  놀·네이버·여기어때는 데이터센터 IP·자동화 브라우저에서 봇 검사(Cloudflare)나 2차 인증이 떠서
//  저장된 아이디/비밀번호로는 로그인이 막힌다. 사장이 **원격 화면을 보면서 직접** 로그인하면
//  그 세션(쿠키)이 브리지와 **같은 크롬 프로필**에 남아, 이후 실행기 작업이 그 세션을 그대로 쓴다.
//
// 핵심 규칙
//  1) 브리지(worker.js)와 **같은 userDataDir** 을 쓴다 — lib/channels/executor 의 profileDir() 과
//     100% 같은 경로(data/browser/<채널>). 그래야 직접 로그인한 쿠키를 브리지가 이어받는다.
//  2) 같은 프로필을 두 크롬이 동시에 쓰면 안 된다(Chromium SingletonLock). 그래서
//     서버가 state.bridgePaused 를 세워 브리지가 새 작업을 claim하지 못하게 한 뒤,
//     잠금이 풀리기를 잠깐 기다렸다가 창을 연다. 남은 잠금이 **죽은 프로세스**의 것이면 지운다.
//  3) 화면은 Xvfb 가상 디스플레이(STAYOPS_VNC_DISPLAY, 기본 :99)에 띄운다 — noVNC 가 그 화면을 보여 준다.
//     haemil 서버의 Xvfb 는 `xvfb-run` 으로 뜨기 때문에 X 인증 파일이 매번 새 폴더에 생긴다
//     (/tmp/xvfb-run.*/Xauthority). 그걸 가장 최근 것부터 찾아 XAUTHORITY 로 넘기지 않으면
//     크롬이 "Authorization required, but no authorization protocol specified" 로 죽는다.
//  4) 종료는 SIGTERM → 기다림(쿠키 flush) → 그래도 살아 있으면 SIGKILL.
//     종료 뒤 서버가 그 채널 sync 작업을 1건 큐에 넣어 새 세션을 바로 확인한다.
//
// 테스트
//  createManager({ spawn }) 로 크롬 실행/종료를 갈아 끼울 수 있다(createFakeSpawn 참고).
//  실서버에서 STAYOPS_MANUAL_LOGIN_FAKE=1 이면 서버도 가짜 spawn 을 쓴다(크롬 없이 API 검증).
'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const cdp = require('./executor/cdp');
const executor = require('./executor');

// 채널별 로그인 화면 — lib/channels 의 파트너 URL 과 같은 곳을 연다.
const LOGIN_URLS = {
  nol: 'https://partner.yanolja.com/',
  naver: 'https://nid.naver.com/nidlogin.login',
  agoda: 'https://portal.agoda.com/',
  yeogi: 'https://ad.goodchoice.kr/',
  kkulstay: 'https://pms.coolstay.co.kr/',
};
const LABELS = {
  nol: '놀 (NOL)',
  naver: '네이버',
  agoda: '아고다',
  yeogi: '여기어때',
  kkulstay: '꿀스테이',
};
const CHANNEL_IDS = Object.keys(LOGIN_URLS);
// noVNC 화면(같은 서버가 /vnc/ 로 서비스한다). autoconnect=1&resize=scale 로 바로 붙는다.
//  · reconnect=1 — 화면이 한 번 끊겨도(폰 잠금·탭 전환) 스스로 다시 붙는다.
//  · path=vnc/websockify — 프록시가 /vnc/ 아래로 websockify 를 넘겨 주는 구성이라,
//    noVNC 기본값(현재 페이지 기준 상대경로 websockify)으로는 주소가 어긋나 까만 화면이 된다.
const VNC_URL = '/vnc/vnc.html?autoconnect=1&resize=scale&reconnect=1&path=vnc/websockify';
const WINDOW_WIDTH = 1280;
const WINDOW_HEIGHT = 900;

function labelOf(channelId) { return LABELS[channelId] || channelId || '(없음)'; }

function isAlive(pid) {
  const n = Number(pid);
  if (!n || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (err) { return err && err.code === 'EPERM'; }
}

// 그 pid 가 정말 이 채널 프로필로 띄운 크롬인지(/proc/<pid>/cmdline).
//  - 서버가 다시 켜졌을 때 예전 pid 를 그대로 믿고 kill 하면, 그 사이 pid 가 재사용되어
//    엉뚱한 프로세스를 죽일 수 있다. 확인이 안 되는 환경(/proc 없음)에서는 보수적으로 '맞다'고 본다.
function pidUsesProfile(pid, profileDir) {
  try {
    const cmd = fs.readFileSync(`/proc/${Number(pid)}/cmdline`, 'utf8');
    if (!cmd) return false;
    return cmd.includes(`--user-data-dir=${profileDir}`);
  } catch (_) {
    return true;
  }
}

// X 인증 파일 찾기 — xvfb-run 은 /tmp/xvfb-run.XXXXXX/Xauthority 에 쿠키를 만든다.
//  우선순위: STAYOPS_XAUTHORITY/XAUTHORITY 환경변수 → /tmp/xvfb-run.*/Xauthority 중 가장 최근 것.
//  (서버를 다시 켜면 새 xvfb-run 폴더가 생기므로 시작할 때마다 다시 찾는다.)
function resolveXauthority({ dir = '/tmp', env = process.env } = {}) {
  const explicit = String(env.STAYOPS_XAUTHORITY || env.XAUTHORITY || '').trim();
  if (explicit) {
    try {
      if (fs.statSync(explicit).isFile()) return { path: explicit, source: 'env', candidates: 1 };
    } catch (_) { /* 없으면 동적 탐색으로 */ }
  }
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.startsWith('xvfb-run.')); } catch (_) { return { path: null, source: 'none', candidates: 0 }; }
  const found = [];
  for (const n of names) {
    const file = path.join(dir, n, 'Xauthority');
    try {
      const st = fs.statSync(file);
      if (st.isFile() && st.size > 0) found.push({ path: file, mtimeMs: st.mtimeMs });
    } catch (_) { /* 그 폴더에는 없음 */ }
  }
  if (!found.length) return { path: null, source: 'none', candidates: 0 };
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { path: found[0].path, source: 'xvfb-run', candidates: found.length };
}

function createManager(options = {}) {
  const spawn = options.spawn || require('child_process').spawn;
  const sleep = options.sleep || cdp.sleep;
  const now = options.now || (() => Date.now());
  const log = options.log || (() => {});
  const dataDir = options.dataDir || executor.defaultDataDir();
  const chromePath = options.chromePath || process.env.STAYOPS_CHROME || cdp.DEFAULT_CHROME;
  const display = options.display || process.env.STAYOPS_VNC_DISPLAY || ':99';
  const vncUrl = options.vncUrl || process.env.STAYOPS_VNC_URL || VNC_URL;
  const userAgent = options.userAgent || process.env.STAYOPS_USER_AGENT || cdp.DEFAULT_UA;
  const locale = options.locale || process.env.STAYOPS_LOCALE || 'ko-KR';
  // XAUTHORITY 를 명시하면 그걸 쓰고, 아니면 xvfb-run 이 만든 것 중 가장 최근 것을 쓴다.
  const xauthorityOption = options.xauthority != null ? String(options.xauthority) : null;
  // 프로필 잠금이 실제로 풀리기를 기다리는 시간(브리지 작업 1건이 보통 수십 초 안에 끝난다).
  const lockWaitMs = options.lockWaitMs == null ? 15000 : Number(options.lockWaitMs);
  // SIGTERM 뒤 쿠키를 디스크에 쓰고 스스로 끝날 때까지 기다리는 시간.
  const stopWaitMs = options.stopWaitMs == null ? 10000 : Number(options.stopWaitMs);
  // 크롬이 곧바로 죽는지(디스플레이 없음·실행 파일 없음) 확인하는 시간.
  const probeMs = options.probeMs == null
    ? Number(process.env.STAYOPS_MANUAL_LOGIN_PROBE_MS || 1200)
    : Number(options.probeMs);

  let current = null; // { channelId, pid, url, startedAt, proc|null, alive, exit, adopted }
  let lastExit = null;

  function profileFor(channelId) { return executor.profileDir(dataDir, channelId); }

  // XAUTHORITY 는 시작할 때마다 새로 찾는다(서버 재기동·xvfb-run 재실행으로 경로가 바뀐다).
  function xauthorityNow() {
    if (xauthorityOption === '') return { path: null, source: 'none', candidates: 0 };
    if (xauthorityOption) return { path: xauthorityOption, source: 'option', candidates: 1 };
    return resolveXauthority();
  }

  function lockInfo(channelId) {
    const file = path.join(profileFor(channelId), 'SingletonLock');
    try {
      const target = fs.readlinkSync(file); // 보통 'hostname-pid' 심볼릭 링크
      const m = String(target).match(/-(\d+)$/);
      const pid = m ? Number(m[1]) : null;
      return { locked: true, file, target: String(target), pid, alive: pid ? isAlive(pid) : null };
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        try { fs.accessSync(file); return { locked: true, file, target: null, pid: null, alive: null }; } catch (_) { /* 없음 */ }
      }
      return { locked: false, file, pid: null, alive: null };
    }
  }

  // 죽은 프로세스가 남긴 잠금 파일만 지운다(살아 있는 크롬의 잠금은 건드리지 않는다).
  function clearStaleLock(channelId) {
    const dir = profileFor(channelId);
    const removed = [];
    for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
      const file = path.join(dir, name);
      try { fs.unlinkSync(file); removed.push(name); } catch (_) { /* 없으면 그만 */ }
    }
    if (removed.length) log(`  ${channelId}: 죽은 크롬이 남긴 프로필 잠금을 지웠습니다 (${removed.join(', ')})`);
    return removed;
  }

  // 잠금이 풀릴 때까지 기다린다.
  //  - 살아 있는 크롬이 잡고 있으면 timeoutMs 까지만 기다린다(브리지 작업이 끝나기를 기다리는 것).
  //  - 주인 pid 가 이미 죽었으면 그 잠금만 지우고 바로 연다.
  //  - 누가 잡았는지 알 수 없는 잠금(심볼릭 링크가 아닌 파일)은 지우지 않는다 —
  //    살아 있는 크롬의 잠금을 지우면 프로필이 두 크롬에 동시에 열려 세션이 깨진다.
  async function waitForProfileFree(channelId, { timeoutMs = lockWaitMs } = {}) {
    const started = now();
    let info = lockInfo(channelId);
    let cleared = [];
    while (info.locked && info.pid != null && info.alive !== false && now() - started < timeoutMs) {
      await sleep(300);
      info = lockInfo(channelId);
    }
    if (info.locked && info.pid != null && info.alive === false) {
      cleared = clearStaleLock(channelId);
      info = lockInfo(channelId);
    }
    return { free: !info.locked, lock: info, cleared, waitedMs: now() - started };
  }

  function chromeArgs(profile, url) {
    return [
      '--start-maximized',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--no-sandbox',
      // --test-type 이 없으면 --no-sandbox 를 '지원하지 않는 플래그'로 보고 화면 위에
      // "You are using an unsupported command-line flag" 경고 띠를 띄운다(로그인 화면을 가린다).
      '--test-type',
      '--no-zygote',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-features=Translate,OptimizationHints,MediaRouter',
      '--password-store=basic',
      '--use-mock-keychain',
      // 브리지(cdp.js)와 같은 자동화 흔적 제거 — 봇 검사 화면이 덜 뜬다.
      '--disable-blink-features=AutomationControlled',
      '--disable-infobars',
      `--window-size=${WINDOW_WIDTH},${WINDOW_HEIGHT}`,
      '--window-position=0,0',
      `--lang=${locale}`,
      `--user-agent=${userAgent}`,
      url,
    ];
  }

  function statusOf() {
    if (current && current.alive === false) {
      lastExit = current.exit || { at: new Date().toISOString(), code: null, signal: null };
      current = null;
    }
    if (!current) {
      return {
        active: false, channelId: null, url: null, vncUrl, startedAt: null, pid: null,
        display, profile: null, xauthority: null, lastExit,
      };
    }
    return {
      active: true,
      channelId: current.channelId,
      label: labelOf(current.channelId),
      url: current.url,
      vncUrl,
      startedAt: current.startedAt,
      pid: current.pid,
      display,
      xauthority: current.xauthority || null,
      profile: current.profile,
      adopted: Boolean(current.adopted),
      lastExit: null,
    };
  }

  function forget() { current = null; }

  async function stop({ waitMs = stopWaitMs, reason = 'user' } = {}) {
    if (!current) return { ok: true, alreadyStopped: true, channelId: null, pid: null, flushed: true, waitedMs: 0 };
    const job = current;
    const started = now();
    const signal = (sig) => {
      try {
        if (job.proc && typeof job.proc.kill === 'function') job.proc.kill(sig);
        else process.kill(job.pid, sig);
        return true;
      } catch (_) { return false; }
    };
    const exited = async (ms) => {
      const deadline = now() + ms;
      while (now() < deadline) {
        if (job.alive === false || !isAlive(job.pid)) return true;
        await sleep(120);
      }
      return job.alive === false || !isAlive(job.pid);
    };

    signal('SIGTERM');
    let clean = await exited(waitMs);
    let forced = false;
    if (!clean) {
      forced = true;
      signal('SIGKILL');
      clean = await exited(2000);
    }
    current = null;
    lastExit = { at: new Date().toISOString(), code: null, signal: forced ? 'SIGKILL' : 'SIGTERM', reason };
    log(`  ${job.channelId}: 직접 로그인 창 종료(${forced ? '강제' : '정상'}, ${Math.round((now() - started) / 100) / 10}s)`);
    return {
      ok: true,
      channelId: job.channelId,
      pid: job.pid,
      exited: clean,
      forced,
      // 정상 종료(SIGTERM)만 쿠키가 디스크에 기록됐다고 본다.
      flushed: !forced,
      waitedMs: now() - started,
    };
  }

  async function start({ channelId, waitMs = lockWaitMs } = {}) {
    if (!LOGIN_URLS[channelId]) {
      return {
        ok: false, code: 'bad_channel',
        error: `직접 로그인을 열 수 없는 채널입니다: ${channelId || '(없음)'}`,
        channels: CHANNEL_IDS,
      };
    }
    // 같은 채널 창이 이미 떠 있으면 그대로 쓴다(프로필을 다시 잡지 않는다).
    if (current && current.alive !== false && current.channelId === channelId) {
      return { ok: true, reused: true, ...statusOf() };
    }
    // 다른 채널 창이 떠 있으면 정상 종료(쿠키 기록) 후 그 채널로 바꾼다.
    if (current) {
      const stopped = await stop({ reason: 'switch' });
      if (stopped.channelId && stopped.channelId !== channelId) log(`  ${stopped.channelId} 창을 닫고 ${channelId} 창을 엽니다`);
    }

    const profile = profileFor(channelId);
    const free = await waitForProfileFree(channelId, { timeoutMs: waitMs });
    if (!free.free) {
      return {
        ok: false, code: 'profile_locked',
        error: free.lock.pid
          ? `${labelOf(channelId)} 브라우저 프로필을 실행기 크롬이 아직 쓰고 있습니다(pid ${free.lock.pid}). 잠시 뒤 다시 눌러 주세요.`
          : `${labelOf(channelId)} 브라우저 프로필에 알 수 없는 잠금 파일이 있습니다(${free.lock.file}). 서버에서 직접 확인해 주세요.`,
        profile,
        lock: { pid: free.lock.pid || null, alive: free.lock.alive, file: free.lock.file || null },
        waitedMs: free.waitedMs,
      };
    }
    try { fs.mkdirSync(profile, { recursive: true }); } catch (err) {
      return { ok: false, code: 'profile_error', error: `프로필 폴더를 만들지 못했습니다: ${err.message}`, profile };
    }

    const url = LOGIN_URLS[channelId];
    const xauth = xauthorityNow();

    // 한 번 시도: 주어진 XAUTHORITY(또는 없음)로 크롬을 띄우고, 곧바로 죽는지(/디스플레이·인증 오류) 본다.
    const attempt = async (authPath) => {
      const env = { ...process.env, DISPLAY: display };
      if (authPath) env.XAUTHORITY = authPath;
      else delete env.XAUTHORITY;
      let proc;
      try {
        proc = spawn(chromePath, chromeArgs(profile, url), { env, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (err) {
        return { ok: false, reason: `크롬을 실행하지 못했습니다: ${err.message}` };
      }
      let stderr = '';
      let spawnError = null;
      if (proc.stderr && typeof proc.stderr.on === 'function') {
        proc.stderr.on('data', (d) => { stderr = (stderr + String(d)).slice(-2000); });
      }
      const entry = {
        channelId, pid: proc.pid || null, url, startedAt: new Date().toISOString(),
        proc, profile, alive: true, exit: null, adopted: false, xauthority: authPath || null,
      };
      current = entry;
      proc.on('exit', (code, signal) => {
        entry.alive = false;
        entry.exit = { at: new Date().toISOString(), code, signal };
      });
      proc.on('error', (err) => { spawnError = err && err.message ? err.message : String(err); entry.alive = false; });
      if (probeMs > 0) {
        const deadline = now() + probeMs;
        while (now() < deadline && entry.alive !== false) await sleep(100);
      }
      if (entry.alive === false) {
        current = null;
        lastExit = entry.exit;
        const why = spawnError || stderr.trim().split('\n').slice(-3).join(' / ');
        return { ok: false, reason: why, entry, stderr };
      }
      return { ok: true, entry };
    };

    let usedAuth = false;
    let res = await attempt(xauth.path);
    // X 인증 파일이 이 화면의 것이 아니어서 죽었을 수 있다 — 한 번만 인증 없이 다시 시도한다.
    if (!res.ok && xauth.path) {
      res = await attempt(null);
      usedAuth = res.ok;
      if (res.ok) log(`  ${channelId}: XAUTHORITY 없이 열렸습니다 (${xauth.path} 는 이 화면 것이 아니었음)`);
    }
    if (!res.ok) {
      return {
        ok: false, code: 'chrome_exit',
        error: `크롬이 바로 종료되었습니다${res.reason ? `: ${String(res.reason).slice(0, 400)}` : ''}`,
        hint: `DISPLAY=${display} · XAUTHORITY=${xauth.path || '(없음)'} · 크롬 실행 파일(${chromePath})과 X 서버(Xvfb)를 확인하세요.`,
        profile, display, xauthority: xauth.path || null,
      };
    }
    if (usedAuth) current.xauthority = null;
    log(`  ${channelId}: 직접 로그인 창 열림 (pid ${current.pid}, DISPLAY=${display}, XAUTHORITY=${current.xauthority || '없음'}, ${url})`);
    return { ok: true, reused: false, ...statusOf() };
  }

  // 서버를 다시 켰을 때: state.json 에 남은 pid 가 아직 그 프로필의 크롬이면 그대로 이어서 관리한다.
  function adopt(desc = {}) {
    if (!desc || desc.active !== true) return { active: false };
    const channelId = LOGIN_URLS[desc.channelId] ? desc.channelId : null;
    const pid = Number(desc.pid) || null;
    if (!channelId || !pid) return { active: false, reason: 'no_pid' };
    if (!isAlive(pid)) return { active: false, reason: 'gone', pid, channelId };
    if (!pidUsesProfile(pid, profileFor(channelId))) return { active: false, reason: 'pid_reused', pid, channelId };
    return {
      channelId, pid, url: LOGIN_URLS[channelId], startedAt: desc.startedAt || null,
      proc: null, profile: profileFor(channelId), alive: true, exit: null, adopted: true, xauthority: null,
    };
    return { active: true, ...statusOf() };
  }

  return {
    display, vncUrl, chromePath, dataDir, profileFor, resolveXauthority: xauthorityNow,
    start, stop, adopt, status: statusOf, lockInfo, waitForProfileFree, clearStaleLock, forget,
  };
}

// 크롬 없이 API·화면을 검증할 때 쓰는 가짜 spawn — kill 하면 exit 이벤트를 보낸다.
function createFakeSpawn({ pid = 46001, exitDelayMs = 5 } = {}) {
  let nextPid = Number(pid) || 46001;
  const calls = [];
  const spawnFn = (cmd, args, opts) => {
    const proc = new EventEmitter();
    proc.pid = nextPid++;
    proc.killed = false;
    proc.stderr = new EventEmitter();
    proc.kill = (signal = 'SIGTERM') => {
      calls.push({ pid: proc.pid, signal, args });
      if (proc.killed) return true;
      proc.killed = true;
      setTimeout(() => proc.emit('exit', signal === 'SIGKILL' ? null : 0, signal), exitDelayMs);
      return true;
    };
    calls.push({ cmd, args, env: (opts && opts.env) || {}, pid: proc.pid });
    return proc;
  };
  spawnFn.calls = calls;
  return spawnFn;
}

module.exports = {
  LOGIN_URLS, LABELS, CHANNEL_IDS, VNC_URL, WINDOW_WIDTH, WINDOW_HEIGHT,
  createManager, createFakeSpawn, labelOf, isAlive, pidUsesProfile, resolveXauthority,
};
