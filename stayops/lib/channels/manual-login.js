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
//     (2026-12-12 보완) 자동 입력은 통 예산(기본 20초) 안에서만 기다리고, 넘기면 status:'timeout'.
//  4-b) **[로그인 완료 · 닫기] 를 누르지 않고 창이 사라진 경우**(사장님이 noVNC 안 크롬의 X 를 눌렀거나
//     크롬이 스스로 죽음)에는 브리지가 멈춘 채로 남으면 안 된다. 그래서 exit/close 이벤트가 오는 즉시
//     (그리고 상태를 볼 때마다 이어받은 창의 pid 생존을 확인해) 서버에 onExit 로 알린다 —
//     서버는 state.bridgePaused=false·state.manualLogin=null 로 되돌리고 persist()+SSE(state-changed)를 보낸다.
//     우리가 stop()/switch 로 죽인 것은 '스스로 닫힌 것'이 아니므로 알리지 않는다.
//  5) 저장된 계정(data/channel-secrets.json 의 loginId/password)이 있으면, 창이 로그인 화면을 연 뒤
//     CDP 로 **아이디·비밀번호 입력칸만** 미리 채워 둔다(자동 제출 금지 — 사장님이 캡차·인증만 풀고
//     직접 [로그인]을 누른다). 이미 로그인된 화면·계정 없음·CDP 실패는 조용히 건너뛰고 창은 그대로 둔다.
//     비밀번호는 로그·응답 어디에도 남기지 않는다(상태 문자열만).
//
// 테스트
//  createManager({ spawn }) 로 크롬 실행/종료를 갈아 끼울 수 있다(createFakeSpawn 참고).
//  createManager({ connect }) 로 CDP 붙는 부분도 갈아 끼울 수 있다 — 실제 크롬 없이 자동 입력을 검증한다.
//  실서버에서 STAYOPS_MANUAL_LOGIN_FAKE=1 이면 서버도 가짜 spawn 을 쓴다(크롬 없이 API 검증).
'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const cdp = require('./executor/cdp');
const executor = require('./executor');
const helpers = require('./executor/sites/helpers');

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

// ---- 저장 계정 자동 입력 ----------------------------------------------------
// 상태 문자열은 화면·API 가 그대로 보여 준다(비밀번호는 절대 넣지 않는다).
const AUTOFILL_NOTE = {
  filled: '저장된 계정으로 아이디·비밀번호를 채워 두었습니다. 캡차·인증만 풀고 [로그인]을 눌러 주세요.',
  no_fields: '로그인 입력칸이 없어(이미 로그인된 화면) 자동 입력을 건너뛰었습니다.',
  no_credentials: '저장된 계정이 없어 자동 입력을 건너뛰었습니다. 화면에서 직접 입력해 주세요.',
  cdp_unavailable: '원격 화면 연결(CDP)이 되지 않아 자동 입력을 건너뛰었습니다. 화면에서 직접 입력해 주세요.',
  timeout: '시간이 모자라 자동 입력을 마치지 못했습니다. 왼쪽 원격 화면에서 직접 입력해 주세요.',
  failed: '자동 입력이 되지 않아 건너뛰었습니다. 화면에서 직접 입력해 주세요.',
  skipped: '자동 입력을 껐습니다.',
};

// 오류 문구에 비밀번호가 섞일 가능성을 막는다(로그·응답에는 상태만 남긴다).
function redact(text, secret) {
  const s = String(text == null ? '' : text);
  const clean = secret ? s.split(String(secret)).join('***') : s;
  return clean.slice(0, 300);
}

// 사용자 화면·API 응답에 영문 내부 오류문(ReferenceError·스택·ECONNREFUSED·WebSocket …)을
//  내보내지 않는다(2026-12-12 실서버: 자동 입력 실패 안내에 `ReferenceError: __s is not defined`
//  가 그대로 노출됐다). 내부 오류문이 시작되는 곳부터 잘라 버리고 앞의 한글 안내만 남긴다.
//  한글이 하나도 안 남으면 기본 안내로 돌아간다. (안내 속 'CDP' 같은 우리말 문구는 살린다.)
const INTERNAL_ERROR_RE = /(?:ReferenceError|TypeError|RangeError|SyntaxError|EvalError|URIError|\bError\b|\bWebSocket\b|\bDevTools\b|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|fetch failed|AbortError|TimeoutError|spawn error|net::|__s is not defined)/;
function stripInternal(text) {
  let s = String(text == null ? '' : text).replace(/\r/g, ' ');
  // 스택 줄(at …)은 버린다.
  s = s.split('\n').filter((line) => !/^\s+at\s/.test(line)).join(' ');
  // 내부 오류문이 시작되는 곳부터는 통째로 버린다 — 앞의 한글 안내만 남긴다.
  //  (\"원격 화면 연결(CDP)…\" 처럼 CDP 자체는 안내 문구에 쓰이므로 자르지 않는다.)
  const hit = INTERNAL_ERROR_RE.exec(s);
  if (hit) s = s.slice(0, hit.index);
  s = s.replace(/[(\[:\-·,\s]+$/g, '').replace(/[ \t]{2,}/g, ' ').trim();
  return s;
}
function sanitizeNote(text, fallback = '') {
  const clean = stripInternal(text);
  if (!clean || !/[가-힣]/.test(clean)) return String(fallback || '').trim();
  return clean.slice(0, 200);
}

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

// 로그인 화면의 아이디·비밀번호 칸만 채운다 — **제출(로그인 버튼)은 절대 누르지 않는다**.
//  기존 실행기의 입력칸 고르기(login-form.pickLoginFields)와 채우기(helpers.fillLogin)를 그대로 쓴다.
//  반환: { status, note, ... } — status 는 'filled'|'no_fields'|'failed' (자격 증명 판단은 부르는 쪽).
//  페이지가 아직 안 그려졌을 수 있으므로(SPA·느린 망) 조금씩 다시 시도한다.
async function autofillLogin(page, { loginId, password } = {}, {
  readyTimeoutMs = 6000, fieldTimeoutMs = 8000, sleep = cdp.sleep, now = () => Date.now(), deadline = null,
} = {}) {
  if (!loginId || !password) return { status: 'no_credentials', note: AUTOFILL_NOTE.no_credentials };
  // 통 시간 예산(deadline)을 넘기면 더 기다리지 않고 돌려준다 — 예산 초과를 'CDP 실패'로 오해하지 않게.
  const limit = () => (deadline == null ? Infinity : deadline);
  // 1) 페이지가 다 그려질 때까지 기다린다(이미 끝났으면 바로 넘어간다).
  //    'interactive' 도 충분하다 — 예전에는 'complete' 만 기다려서 느린 파트너센터에서 시간을 다 썼다.
  const readyBy = Math.min(now() + readyTimeoutMs, limit());
  while (now() < readyBy) {
    try {
      const st = await page.eval('document.readyState');
      if (st === 'complete' || st === 'interactive') break;
    } catch (_) { /* 로딩 중 */ }
    await sleep(250);
  }
  // 2) 입력칸이 나타날 때까지 조금 기다리며 채운다. 아이디가 안 들어가면 그 자리에서 멈춘다.
  const by = Math.min(now() + fieldTimeoutMs, limit());
  let last = null;
  let lastError = null;
  do {
    try {
      last = await helpers.fillLogin(page, { loginId, password });
      lastError = null;
    } catch (err) {
      last = null;
      lastError = err;
    }
    if (last && last.ok) {
      return {
        status: 'filled', note: AUTOFILL_NOTE.filled,
        // 이름·placeholder·길이만 — 값은 돌려주지 않는다.
        idName: last.idName || null, idPlaceholder: last.idPlaceholder || null, why: last.why || null,
      };
    }
    if (last && last.code === 'id_not_filled') {
      return { status: 'failed', note: AUTOFILL_NOTE.failed, code: 'id_not_filled' };
    }
    await sleep(400);
  } while (now() < by);
  if (last == null && lastError) {
    // 내부 오류문(ReferenceError·스택)은 화면에 절대 내보내지 않는다 — 한글 안내만.
    return { status: 'failed', note: sanitizeNote(`${AUTOFILL_NOTE.failed} (${lastError.message})`, AUTOFILL_NOTE.failed), code: 'page_error' };
  }
  if (deadline != null && now() >= deadline) {
    return { status: 'timeout', note: AUTOFILL_NOTE.timeout, code: 'autofill_timeout' };
  }
  return { status: 'no_fields', note: AUTOFILL_NOTE.no_fields };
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
  // 창이 스스로 닫혔을 때 서버에 알리는 콜백(서버가 브리지 일시 중지를 풀고 SSE 를 보낸다).
  const onExit = typeof options.onExit === 'function' ? options.onExit : null;
  // 저장 계정 자동 입력 — 기본 켜짐. 테스트는 connect/readSecrets 를 갈아 끼운다.
  const autofillEnabled = options.autofill !== false;
  const connect = options.connect || cdp.attach;
  const readSecrets = options.readSecrets || ((dir) => executor.readSecrets(dir));
  // CDP 연결·입력에 통으로 쓰는 시간(이 시간을 넘기면 조용히 건너뛰고 창은 그대로 둔다).
  //  2026-12-12 실서버: 12초는 크롬이 막 뜬 느린 파트너센터에 모자라, 마치 'CDP 실패'처럼 보였다.
  //  → 예산을 늘리고(기본 20초, STAYOPS_MANUAL_LOGIN_AUTOFILL_BUDGET_MS) 넘기면 status:'timeout' 으로 알린다.
  const envBudget = Number(process.env.STAYOPS_MANUAL_LOGIN_AUTOFILL_BUDGET_MS);
  const autofillBudgetMs = options.autofillBudgetMs == null
    ? (Number.isFinite(envBudget) && envBudget > 0 ? envBudget : 20000)
    : Number(options.autofillBudgetMs);
  const autofillReadyWaitMs = options.autofillReadyWaitMs == null ? 6000 : Number(options.autofillReadyWaitMs);
  const autofillFieldWaitMs = options.autofillFieldWaitMs == null ? 8000 : Number(options.autofillFieldWaitMs);
  // DevTools 포트가 열리기를 기다리는 시간 — 통 예산 안에서만 기다린다.
  const autofillConnectMs = options.autofillConnectMs == null
    ? Math.max(2000, Math.min(8000, Math.round(autofillBudgetMs / 2)))
    : Number(options.autofillConnectMs);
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

  // 창이 **스스로** 닫혔을 때(사장님이 X 를 눌렀거나 크롬이 죽었을 때) 한 번만 서버에 알린다.
  //  - stop()/switch 로 우리가 죽인 것(entry.stopping)은 알리지 않는다.
  //  - 열려던 순간(probe)에 곧바로 죽은 것(entry.starting)은 start 실패라 서버가 따로 정리한다.
  //  - 콜백이 던져도 창 상태 정리는 그대로 끝낸다(서버는 다음 상태 조회에서도 같은 정리를 한다).
  function notifyExit(entry, { code = null, signal = null, reason = 'window_closed' } = {}) {
    if (!entry || entry.notified) return false;
    if (entry.stopping || entry.starting) return false;
    entry.notified = true;
    const at = (entry.exit && entry.exit.at) || new Date().toISOString();
    lastExit = { ...(entry.exit || {}), at, code, signal, reason, unexpected: true };
    if (current === entry) current = null;
    log(`  ${entry.channelId}: 직접 로그인 창이 스스로 닫혔습니다 (${reason}${code != null ? `, code ${code}` : ''}${signal ? `, ${signal}` : ''}) — 브리지를 다시 재개합니다`);
    if (onExit) {
      try { onExit({ channelId: entry.channelId, pid: entry.pid || null, code, signal, at, reason, alive: false }); } catch (_) { /* 알림 실패는 무시 */ }
    }
    return true;
  }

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

  function chromeArgs(profile, url, debugPort = null) {
    return [
      '--start-maximized',
      // DevTools 포트 — 자동 입력(CDP)으로 아이디·비번 칸을 채우는 길.
      //  127.0.0.1 에만 열리고, 이 창이 떠 있는 동안만 열린다(종료하면 같이 사라진다).
      ...(debugPort ? [`--remote-debugging-port=${debugPort}`] : []),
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
    // 서버를 다시 켠 뒤 이어받은(adopt) 창은 exit 이벤트를 받을 프로세스 핸들이 없다 —
    //  상태를 볼 때마다 pid 가 살아 있는지 직접 확인해(process.kill(pid, 0)) 죽었으면 그 자리에서 해제한다.
    //  (브리지가 몇 초마다 이 상태를 읽으므로, 창이 사라지면 브리지도 곧 다시 움직인다.)
    if (current && current.alive !== false && current.adopted && !isAlive(current.pid)) {
      current.alive = false;
      current.exit = { at: new Date().toISOString(), code: null, signal: null, reason: 'pid_gone', unexpected: true };
    }
    if (current && current.alive === false) {
      const dead = current;
      lastExit = current.exit || { at: new Date().toISOString(), code: null, signal: null };
      current = null;
      notifyExit(dead, {
        code: (dead.exit && dead.exit.code) || null,
        signal: (dead.exit && dead.exit.signal) || null,
        reason: (dead.exit && dead.exit.reason) || 'window_closed',
      });
    }
    if (!current) {
      return {
        active: false, channelId: null, url: null, vncUrl, startedAt: null, pid: null,
        display, profile: null, xauthority: null, lastExit, autofill: null, autofillNote: null,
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
      // 자동 입력 결과 — 'filled' | 'no_credentials' | 'no_fields' | 'cdp_unavailable' | 'failed' | 'skipped'
      autofill: current.autofill || null,
      autofillNote: current.autofillNote || null,
      lastExit: null,
    };
  }

  function forget() { current = null; }

  // 저장된 계정으로 아이디·비밀번호를 미리 채운다.
  //  - 어떤 오류도 밖으로 던지지 않는다 — 실패는 상태 문자열(autoFill)로만 돌려주고 창은 그대로 둔다.
  //  - 비밀번호는 로그·반환값·오류 문구에 남기지 않는다.
  //  - 내부 오류문(영문 스택·ReferenceError)은 서버 로그에만 남기고 화면에는 한글 안내만 돌려준다.
  async function runAutofill({ channelId, port }) {
    if (!autofillEnabled) return { status: 'skipped', note: AUTOFILL_NOTE.skipped };
    let creds = null;
    try { creds = (readSecrets(dataDir) || {})[channelId] || null; } catch (_) { creds = null; }
    if (!creds || !creds.loginId || !creds.password) {
      return { status: 'no_credentials', note: AUTOFILL_NOTE.no_credentials };
    }
    if (!port) return { status: 'cdp_unavailable', note: AUTOFILL_NOTE.cdp_unavailable };

    const deadline = now() + autofillBudgetMs;
    let finished = false;
    const task = (async () => {
      const page = await connect({
        port,
        // 크롬이 이미 죽었으면 기다리지 않고 바로 포기한다.
        isAlive: () => Boolean(current && current.alive !== false),
        log,
        // 크롬이 막 뜰 때를 넣어 주되, 통 예산을 넘지 않게 한다.
        connectTimeoutMs: autofillConnectMs,
        wsTimeoutMs: Math.max(1500, autofillConnectMs),
      });
      try {
        if (finished) return { status: 'skipped', note: AUTOFILL_NOTE.skipped };
        // 실행기와 같은 페이지 도구(__s.isVisible·__s.setValue)를 먼저 넣는다.
        //  페이지가 다시 그려져 빠졌으면 여기서 분명히 다시 넣는다(cdp.attach 경로의 사고).
        try { await helpers.ensureAgent(page); } catch (_) { /* 무시 — fillLogin 이 한 번 더 넣는다 */ }
        return await autofillLogin(page, creds, {
          readyTimeoutMs: autofillReadyWaitMs, fieldTimeoutMs: autofillFieldWaitMs, sleep, deadline,
        });
      } finally {
        // 창(탭)은 그대로 두고 DevTools 연결만 끊는다.
        try { await page.detach(); } catch (_) { /* 무시 */ }
      }
    })().catch((err) => {
      // 영문 내부 오류문은 서버 로그에만 남긴다(화면에는 한글 안내).
      log(`  자동 입력 내부 오류: ${redact(err && err.message, creds.password)}`);
      return { status: 'cdp_unavailable', note: AUTOFILL_NOTE.cdp_unavailable };
    });

    let timer = null;
    const budget = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ status: 'timeout', note: AUTOFILL_NOTE.timeout, timedOut: true }), autofillBudgetMs);
    });
    try {
      return await Promise.race([task, budget]);
    } finally {
      finished = true;
      clearTimeout(timer);
    }
  }

  async function stop({ waitMs = stopWaitMs, reason = 'user' } = {}) {
    if (!current) return { ok: true, alreadyStopped: true, channelId: null, pid: null, flushed: true, waitedMs: 0 };
    const job = current;
    // 우리가 닫는 중이라는 표시 — exit 이벤트가 와도 '스스로 닫힘'으로 서버에 알리지 않는다.
    job.stopping = true;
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
      return { ok: false, code: 'profile_error', error: sanitizeNote(`프로필 폴더를 만들지 못했습니다 (${err.message})`, '프로필 폴더를 만들지 못했습니다. 서버에서 data/browser 폴더 권한을 확인해 주세요.'), profile };
    }

    const url = LOGIN_URLS[channelId];
    const xauth = xauthorityNow();
    // DevTools 포트를 하나 먼저 비워 둔다 — 크롬이 이 포트로만 디버거를 연다(자동 입력용).
    let debugPort = null;
    if (autofillEnabled) {
      try { debugPort = await cdp.freePort(); } catch (_) { debugPort = null; }
    }

    // 한 번 시도: 주어진 XAUTHORITY(또는 없음)로 크롬을 띄우고, 곧바로 죽는지(/디스플레이·인증 오류) 본다.
    const attempt = async (authPath) => {
      const env = { ...process.env, DISPLAY: display };
      if (authPath) env.XAUTHORITY = authPath;
      else delete env.XAUTHORITY;
      let proc;
      try {
        proc = spawn(chromePath, chromeArgs(profile, url, debugPort), { env, stdio: ['ignore', 'ignore', 'pipe'] });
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
        // 시작 확인(probe) 중 / 우리가 닫는 중에는 '스스로 닫힘'으로 보지 않는다.
        starting: true, stopping: false, notified: false,
      };
      current = entry;
      // exit·close 어느 쪽이 먼저 와도 한 번만 처리한다 — 창이 사라지면 즉시 브리지를 재개한다.
      const onGone = (code, signal) => {
        if (entry.alive !== false) {
          entry.alive = false;
          entry.exit = { at: new Date().toISOString(), code, signal };
        }
        notifyExit(entry, { code, signal });
      };
      proc.on('exit', onGone);
      proc.on('close', onGone);
      proc.on('error', (err) => { spawnError = err && err.message ? err.message : String(err); entry.alive = false; });
      if (probeMs > 0) {
        const deadline = now() + probeMs;
        while (now() < deadline && entry.alive !== false) await sleep(100);
      }
      entry.starting = false;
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
      // 영어 stderr·스택은 서버 로그에만 남기고, 화면에는 한글 안내와 점검 항목만 보낸다.
      log(`  ${channelId}: 크롬이 바로 종료되었습니다 — ${redact(res.reason || res.stderr, null)}`);
      return {
        ok: false, code: 'chrome_exit',
        error: '크롬이 바로 종료되었습니다. 원격 화면(X 서버·DISPLAY·크롬 설치) 설정을 확인해 주세요.',
        hint: `DISPLAY=${display} · XAUTHORITY=${xauth.path || '(없음)'} · 크롬 실행 파일(${chromePath})을 확인하세요.`,
        profile, display, xauthority: xauth.path || null,
      };
    }
    if (usedAuth) current.xauthority = null;
    // 저장된 계정이 있으면 아이디·비번 칸만 채워 둔다(로그인 버튼은 사장님이 누른다).
    const entry = current;
    const auto = await runAutofill({ channelId, port: debugPort });
    if (entry) { entry.autofill = auto.status; entry.autofillNote = auto.note || null; }
    log(`  ${channelId}: 직접 로그인 창 열림 (pid ${entry ? entry.pid : '-'}, DISPLAY=${display}, XAUTHORITY=${(entry && entry.xauthority) || '없음'}, ${url}) · 자동 입력 ${auto.status}`);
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
    // 이어받은 창도 '관리 중인 창'으로 올린다 — status() 가 pid 생존을 확인해, 죽었으면 즉시 해제한다.
    current = {
      channelId, pid, url: LOGIN_URLS[channelId], startedAt: desc.startedAt || null,
      proc: null, profile: profileFor(channelId), alive: true, exit: null, adopted: true, xauthority: null,
      starting: false, stopping: false, notified: false,
      autofill: desc.autofill || null, autofillNote: desc.autofillNote || null,
    };
    return statusOf();
  }

  return {
    display, vncUrl, chromePath, dataDir, profileFor, resolveXauthority: xauthorityNow,
    start, stop, adopt, status: statusOf, lockInfo, waitForProfileFree, clearStaleLock, forget,
  };
}

// 크롬 없이 API·화면을 검증할 때 쓰는 가짜 spawn — kill 하면 exit 이벤트를 보낸다.
//  autoExitMs 를 주면 띄운 지 그 시간 뒤에 스스로 exit 한다 — '사장님이 창 X 를 눌러 닫은' 경우를
//  실제 서버(API·SSE)에서 검증하기 위한 것이다(우리가 kill 한 것이 아니다).
function createFakeSpawn({ pid = 46001, exitDelayMs = 5, autoExitMs = 0 } = {}) {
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
    if (Number(autoExitMs) > 0) {
      const t = setTimeout(() => {
        if (proc.killed) return;
        proc.killed = true;
        proc.emit('exit', 0, null);
      }, Number(autoExitMs));
      if (t.unref) t.unref();
    }
    return proc;
  };
  spawnFn.calls = calls;
  return spawnFn;
}

module.exports = {
  LOGIN_URLS, LABELS, CHANNEL_IDS, VNC_URL, WINDOW_WIDTH, WINDOW_HEIGHT, AUTOFILL_NOTE,
  createManager, createFakeSpawn, autofillLogin, labelOf, isAlive, isPidAlive: isAlive, pidUsesProfile, resolveXauthority,
  sanitizeNote, stripInternal, redact,
};
