#!/usr/bin/env node
// StayOps 브리지 실행기 — 대기 작업을 claim → 실행 → complete 한다.
//
//   node stayops/bridge/worker.js --once
//   node stayops/bridge/worker.js --interval 30 --bridge-id main-pc
//
// 무엇을 하는가
//  1) 30초(기본)마다 서버에 살아 있음을 알린다(POST /api/channels/bridge/heartbeat).
//  2) GET /api/channels/queue?status=pending_bridge 로 가져갈 작업을 본다.
//  3) 작업을 claim(lease)하고 heartbeat로 실행 중임을 알린 뒤,
//     드라이버가 있으면 그 드라이버로 실행하고, 없으면 "안전 모드"로 기록만 한다.
//     bulk-apply 작업은 plan.dates(날짜 배열) + plan.rules(타입별 open/price/allotment)를
//     실행기(드라이버)가 읽어 파트너센터 달력에서 날짜별로 반영한다.
//  3-b) 사장님이 원격 화면에서 '직접 로그인'(/api/channels/manual-login) 중이면
//     그 창이 브리지와 **같은 크롬 프로필**을 쓰고 있으므로 새 작업을 claim하지 않고 쉰다.
//     (창을 닫으면 서버가 브리지를 다시 재개한다.)
//  4) POST /api/channels/jobs/:id/complete 에 결과와 evidence를 보낸다.
//
// 안전 기본값 — 외부 채널 사이트는 건드리지 않는다
//  - 이 워커에는 브라우저·쿠키가 없다. 기본값은 `-안전 모드-`로,
//    close-today / open-today / bulk-apply(한 달 캘린더 일괄 적용) 같은
//    "실제 마감·열기" 작업은 **claim조차 하지 않고** 큐에 그대로 둔다(다른 실행기가 가져가야 한다).
//  - sync(읽기 전용) 작업만 가져가 "브라우저 세션이 없어 읽지 못했다"는 evidence로 완료한다.
//  - 실제 클릭은 --allow-live **그리고** --driver <모듈> 이 둘 다 있을 때만 일어난다.
//    드라이버는 이 저장소 밖(브라우저 프로필을 가진 실행기)에서 구현한다.
//    이름에서 알 수 있듯, `--allow-live` 없이는 어떤 외부 사이트도 열지 않는다.
//
// 환경변수
//  STAYOPS_URL            기본 http://127.0.0.1:3000
//  STAYOPS_BRIDGE_TOKEN   브리지 토큰 (없으면 --token-file)
//  STAYOPS_BRIDGE_SESSIONS  예: "agoda=1,yeogi=1,nol=0" (채널별 로그인 세션 보유 여부)
//  STAYOPS_BRIDGE_ALLOW_LIVE=1  --allow-live 와 같다.
//
// 드라이버(bridge/driver-local.js) 쪽 환경변수 — 2026-12-12 추가
//  STAYOPS_HEADLESS=0        헤드리스 대신 화면 있는 크롬. X 서버가 없으면 xvfb-run 으로:
//                              xvfb-run -a node bridge/worker.js --allow-live --driver bridge/driver-local.js
//  STAYOPS_STORAGE_STATE=…   외부 PC에서 로그인해 빼낸 쿠키/storageState JSON(파일 또는 디렉터리).
//                              디렉터리면 <채널>.json. 기본 data/sessions/<채널>.json
//                              (Cloudflare Turnstile 이 실행기를 막을 때 세션 재사용 경로)
//  STAYOPS_BRIDGE_VERBOSE=1  드라이버 진행 로그 보기
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const VERSION = '1.0.0';

function parseArgs(argv) {
  const out = { once: false, interval: 30, limit: 5, bridgeId: null, token: null, tokenFile: null,
    allowLive: false, driver: null, sessions: null, quiet: false, help: false, status: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--once') out.once = true;
    else if (a === '--interval') out.interval = Number(next());
    else if (a === '--limit') out.limit = Number(next());
    else if (a === '--bridge-id') out.bridgeId = next();
    else if (a === '--token') out.token = next();
    else if (a === '--token-file') out.tokenFile = next();
    else if (a === '--allow-live') out.allowLive = true;
    else if (a === '--driver') out.driver = next();
    else if (a === '--sessions') out.sessions = next();
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--status') out.status = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--version') { console.log(VERSION); process.exit(0); }
    else { console.error(`알 수 없는 인자: ${a}`); process.exit(2); }
  }
  return out;
}

function loadToken(opts) {
  if (opts.token) return String(opts.token).trim();
  if (process.env.STAYOPS_BRIDGE_TOKEN) return String(process.env.STAYOPS_BRIDGE_TOKEN).trim();
  const file = opts.tokenFile || process.env.STAYOPS_BRIDGE_TOKEN_FILE || '/workspace/.secrets/stayops-bridge-token';
  try { return fs.readFileSync(file, 'utf8').trim(); } catch (_) { return ''; }
}

function parseSessions(s) {
  const out = {};
  for (const part of String(s || '').split(',')) {
    const [k, v] = part.split('=').map(x => (x || '').trim());
    if (k) out[k] = v === '1' || v === 'true' || v === 'yes';
  }
  return out;
}

// data/sessions/<채널>.json (또는 STAYOPS_STORAGE_STATE 디렉터리) 이 있으면
// 그 채널은 '세션 있음'으로 서버에 보고한다 — 외부 PC에서 로그인해 넣어 둔 쿠키를 재사용하는 경로.
// (지정한 채널이 없을 때만 자동 감지: --sessions 로 명시하면 그쪽이 우선)
function detectStoredSessions(dir) {
  const out = {};
  const base = dir || path.resolve(__dirname, '..', 'data', 'sessions');
  let names = [];
  try { names = fs.readdirSync(base); } catch (_) { return out; }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    try {
      const st = fs.statSync(path.join(base, name));
      if (st.size > 2) out[id] = true;
    } catch (_) { /* 무시 */ }
  }
  return out;
}

function log(opts, ...args) { if (!opts.quiet) console.log(...args); }

// 작업 하나를 실행해도 되는지 먼저 본다(claim 전).
//  - skip:true  → 이 실행기는 처리하지 않는다(claim조차 하지 않는다). 예: 세션 없는 채널.
//  - ok:false   → 작업 자체가 잘못됐다. claim은 하되 '실패 + 이유'로 닫는다.
//    (큐에 영원히 매달려 다른 실행기를 계속 막는 일을 막는다.)
function validateJob(job, sessions = {}) {
  if (!job || !job.id) return { ok: false, code: 'bad_job', error: '작업 정보가 없습니다.' };
  const actions = ['close-today', 'open-today', 'sync', 'bulk-apply'];
  if (!actions.includes(job.action)) {
    return { ok: false, code: 'unknown_action', error: `알 수 없는 작업입니다: ${job.action || '(없음)'} (${actions.join(' / ')})` };
  }
  const isYmd = (s) => {
    const v = String(s || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const y = Number(v.slice(0, 4)), m = Number(v.slice(5, 7)), d = Number(v.slice(8, 10));
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  };
  if (!isYmd(job.date)) return { ok: false, code: 'bad_date', error: `작업 날짜가 올바르지 않습니다: ${job.date || '(없음)'}` };
  if (job.action === 'bulk-apply') {
    const dates = Array.isArray(job.dates) ? job.dates : [];
    if (!dates.length) return { ok: false, code: 'bad_plan', error: 'bulk-apply 작업에 날짜(dates)가 없습니다 — 서버에서 다시 만들어 주세요.' };
    const bad = dates.find((d) => !isYmd(d));
    if (bad) return { ok: false, code: 'bad_date', error: `bulk-apply 날짜가 올바르지 않습니다: ${bad}` };
    const rules = job.roomRules || {};
    if (!Object.keys(rules).length) return { ok: false, code: 'bad_plan', error: 'bulk-apply 작업에 객실 타입 규칙(roomRules)이 없습니다.' };
  }
  // --sessions 로 '없다'고 명시한 채널은 가져가지 않는다 — 다른 실행기가 해야 한다.
  if (sessions && sessions[job.channel] === false) {
    return { ok: false, skip: true, code: 'no_session', error: `이 실행기는 ${job.channel} 로그인 세션이 없다고 보고했습니다 — 세션이 있는 다른 실행기가 처리해야 합니다.` };
  }
  return { ok: true };
}

function makeApi({ baseUrl, token }) {
  return async function api(p, { method = 'GET', body = null, timeoutMs = 15000 } = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(baseUrl.replace(/\/$/, '') + p, {
        method,
        headers: { 'content-type': 'application/json', 'x-stayops-bridge': token },
        body: body == null ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch (_) { data = { raw: text }; }
      if (!res.ok) {
        const err = new Error((data && (data.error || data.message)) || `HTTP ${res.status}`);
        err.status = res.status; err.code = data && data.code; err.data = data;
        throw err;
      }
      return data;
    } finally { clearTimeout(t); }
  };
}

// 실행 단계 — 드라이버가 있으면 드라이버, 없으면 안전 모드(아무 것도 누르지 않음).
async function executeJob(job, { allowLive, driver, sessions, log: logFn }) {
  if (job.action !== 'sync' && !allowLive) {
    // 호출 측이 이 작업을 claim 하지 않도록 여기까지 오면 안 된다(방어).
    return { ok: false, applied: false, error: '안전 모드: 실제 마감/열기는 --allow-live 없이 실행하지 않습니다.' };
  }
  if (!driver) {
    // 브라우저 세션이 없는 워커는 계획만 확인하고 "적용 안 함"으로 정직하게 기록한다.
    return {
      ok: true,
      applied: false,
      evidence: {
        applied: false,
        simulated: true,
        executor: `worker@${os.hostname()}`,
        mode: allowLive ? 'live-without-driver' : 'safe-readonly',
        reason: job.action === 'sync'
          ? '브리지 워커에 브라우저 세션이 없어 파트너센터를 읽지 않았습니다(외부 사이트 무접촉).'
          : '드라이버가 연결되지 않아 실행하지 않았습니다(외부 사이트 무접촉).',
        planUrl: job.plan && job.plan.url,
        planSteps: job.plan && Array.isArray(job.plan.steps) ? job.plan.steps.length : 0,
        sessionKnown: Object.keys(sessions).filter(k => sessions[k]),
        checkedAt: new Date().toISOString(),
      },
    };
  }
  logFn(`  → 드라이버 실행: ${job.channel} ${job.action} (${job.date})`);
  const result = await driver.execute(job, { sessions });
  return {
    ok: result && result.ok === true,
    applied: Boolean(result && result.applied),
    evidence: (result && result.evidence) || null,
    error: (result && result.error) || null,
  };
}

async function runOnce(opts, ctx = {}) {
  const api = ctx.api || makeApi({ baseUrl: ctx.baseUrl, token: ctx.token });
  const driver = ctx.driver || null;
  const sessions = ctx.sessions || {};
  const bridgeId = opts.bridgeId || `bridge@${os.hostname()}`;
  const allowLive = Boolean(opts.allowLive || process.env.STAYOPS_BRIDGE_ALLOW_LIVE === '1');
  const summary = { bridgeId, at: new Date().toISOString(), present: false, paused: false, seen: 0, claimed: 0,
    done: 0, failed: 0, skipped: [], errors: [] };

  // 1) 생존 보고 (채널별 세션 보유 여부 포함)
  try {
    await api('/api/channels/bridge/heartbeat', { method: 'POST', body: { bridgeId } });
    const chans = Object.keys(sessions);
    for (const ch of chans) {
      await api('/api/channels/bridge/heartbeat', { method: 'POST', body: { bridgeId, channel: ch, hasSession: sessions[ch] } });
    }
    summary.present = true;
  } catch (err) {
    summary.errors.push(`heartbeat: ${err.message}`);
    return summary; // 서버에 못 닿으면 큐도 건드리지 않는다
  }

  // 1-b) 직접 로그인(noVNC 원격 화면) 중이면 쉰다 — 같은 크롬 프로필을 두 번 열면 안 된다.
  //      판단은 서버(state.bridgePaused)가 한다. 상태를 못 읽으면 예전처럼 그대로 진행한다.
  try {
    const ml = await api('/api/channels/manual-login/status');
    if (ml && ml.active) {
      summary.paused = true;
      summary.manualLogin = { channelId: ml.channelId || null, startedAt: ml.startedAt || null, pid: ml.pid || null };
      summary.skipped.push({
        channel: ml.channelId || null,
        reason: `manual-login: ${ml.channelId || '?'} 직접 로그인 창이 열려 있어 새 작업을 가져가지 않습니다.`,
      });
      return summary;
    }
  } catch (_) { /* 상태 API를 못 읽으면 큐 확인을 막지 않는다 */ }

  // 2) 대기 작업 확인
  let jobs = [];
  try {
    const q = await api(`/api/channels/queue?status=pending_bridge&limit=${Number(opts.limit) || 5}`);
    jobs = Array.isArray(q && q.jobs) ? q.jobs : [];
  } catch (err) {
    summary.errors.push(`queue: ${err.message}`);
    return summary;
  }
  summary.seen = jobs.length;

  for (const job of jobs) {
    if (job.action !== 'sync' && !allowLive) {
      summary.skipped.push({ id: job.id, channel: job.channel, action: job.action, reason: 'safe-mode: 실제 마감/열기는 사람이 붙은 실행기에서만' });
      continue;
    }
    const check = validateJob(job, sessions);
    if (!check.ok && check.skip) {
      summary.skipped.push({ id: job.id, channel: job.channel, action: job.action, reason: `no-session: ${check.error}` });
      continue;
    }
    let lease;
    try {
      lease = await api(`/api/channels/jobs/${encodeURIComponent(job.id)}/claim`, { method: 'POST', body: { bridgeId, leaseMs: 120000 } });
    } catch (err) {
      // 직접 로그인이 방금 시작됐으면 claim 이 409 bridge_paused 로 막힌다 — 오류가 아니라 '쉼'이다.
      if (err.code === 'bridge_paused') {
        summary.paused = true;
        summary.skipped.push({ id: job.id, channel: job.channel, action: job.action, reason: `manual-login: ${err.message}` });
        break;
      }
      summary.errors.push(`claim ${job.id}: ${err.message}`);
      continue;
    }
    summary.claimed += 1;
    const jobId = lease.jobId || job.id;
    const leased = {
      ...job,
      plan: lease.plan || job.plan,
      dates: lease.dates || job.dates,
      roomRules: lease.roomRules || job.roomRules,
      remaining: lease.remaining == null ? job.remaining : lease.remaining,
    };
    const finish = (body) => api(`/api/channels/jobs/${encodeURIComponent(jobId)}/complete`, { method: 'POST', body });
    if (!check.ok) {
      // 작업 자체가 잘못됨 — 사이트를 건드리지 않고 실패로 닫는다.
      summary.failed += 1;
      summary.errors.push(`job ${jobId}: ${check.error}`);
      try { await finish({ leaseToken: lease.leaseToken, ok: false, applied: false, error: check.error, evidence: { code: check.code, jobId, channel: job.channel } }); } catch (err) { summary.errors.push(`complete ${jobId}: ${err.message}`); }
      continue;
    }
    try {
      await api(`/api/channels/jobs/${encodeURIComponent(jobId)}/heartbeat`, { method: 'POST', body: { leaseToken: lease.leaseToken } });
      const result = await executeJob(leased, { allowLive, driver, sessions, log: (m) => log(opts, m) });
      await finish({
        leaseToken: lease.leaseToken,
        ok: result.ok === true,
        applied: result.applied === true,
        evidence: result.evidence || null,
        error: result.error || null,
      });
      if (result.ok) summary.done += 1; else summary.failed += 1;
    } catch (err) {
      // 드라이버가 던진 오류도 '실패'로 큐에 닫는다 — lease 만료까지 매달리지 않게.
      summary.failed += 1;
      summary.errors.push(`job ${jobId}: ${err.message}`);
      try {
        await finish({
          leaseToken: lease.leaseToken, ok: false, applied: false,
          error: String(err.message || err).slice(0, 300),
          evidence: { code: err.timeout ? 'timeout' : 'driver_error', jobId, channel: job.channel },
        });
      } catch (e2) { summary.errors.push(`complete ${jobId}: ${e2.message}`); }
    }
  }
  return summary;
}

async function showStatus(opts, ctx) {
  const api = ctx.api || makeApi({ baseUrl: ctx.baseUrl, token: ctx.token });
  const st = await api('/api/channels/status');
  const q = await api('/api/channels/queue?status=pending_bridge&limit=20');
  console.log(JSON.stringify({ status: st, pending: q.jobs }, null, 2));
}

function printHelp() {
  console.log(`StayOps 브리지 실행기 v${VERSION}

사용법:
  node stayops/bridge/worker.js --once [옵션]
  node stayops/bridge/worker.js --interval 30 [옵션]
  node stayops/bridge/worker.js --status [옵션]

옵션:
  --once                 한 번만 돌고 끝난다.
  --interval <초>        반복 주기(기본 30초).
  --limit <n>            한 번에 볼 작업 수(기본 5).
  --bridge-id <이름>     서버에 보고할 실행기 이름.
  --token <토큰>         브리지 토큰(기본: STAYOPS_BRIDGE_TOKEN 또는 --token-file).
  --token-file <경로>    토큰 파일(기본 /workspace/.secrets/stayops-bridge-token).
  --sessions a=1,b=0     채널별 로그인 세션 보유 여부 보고.
  --allow-live           실제 마감/열기 작업까지 가져간다(드라이버 없으면 기록만).
  --driver <모듈경로>    실제 브라우저 조작 드라이버(이 저장소 밖). --allow-live 필요.
  --status               채널 상태·대기 작업을 출력하고 끝난다.
  --quiet
  --help

안전 기본값:
  기본은 안전 모드다. close-today/open-today 작업은 claim하지 않고 큐에 그대로 둔다.
  외부 채널 사이트의 만실/마감 버튼은 이 워커가 절대 누르지 않는다.
  사장님이 원격 화면에서 '직접 로그인' 중이면(서버 /api/channels/manual-login)
  같은 크롬 프로필을 쓰므로 새 작업을 claim하지 않고 쉰다 — 창을 닫으면 다시 시작한다.

드라이버 환경변수(로그인 막힘 대응):
  STAYOPS_HEADLESS=0        헤드풀 크롬(xvfb-run 과 함께) — Cloudflare 로봇 검사 완화
  STAYOPS_STORAGE_STATE=…   외부 PC에서 로그인해 빼낸 쿠키(storageState JSON) 경로/디렉터리
  STAYOPS_CHROME=…          크롬 실행 파일 / STAYOPS_CHROME_EXTRA_ARGS 추가 인자
  STAYOPS_USER_AGENT / STAYOPS_LOCALE  UA·언어
  STAYOPS_BRIDGE_VERBOSE=1  드라이버 로그 보기`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { printHelp(); return; }
  const token = loadToken(opts);
  if (!token) {
    console.error('브리지 토큰이 없습니다. STAYOPS_BRIDGE_TOKEN 또는 --token-file 을 확인하세요.');
    process.exit(2);
  }
  const baseUrl = process.env.STAYOPS_URL || 'http://127.0.0.1:3000';
  const explicitSessions = opts.sessions != null ? parseSessions(opts.sessions) : parseSessions(process.env.STAYOPS_BRIDGE_SESSIONS || '');
  const sessions = Object.keys(explicitSessions).length
    ? explicitSessions
    : detectStoredSessions(process.env.STAYOPS_STORAGE_STATE || '');
  let driver = null;
  if (opts.driver) {
    if (!opts.allowLive && process.env.STAYOPS_BRIDGE_ALLOW_LIVE !== '1') {
      console.error('--driver 를 쓰려면 --allow-live 도 필요합니다.');
      process.exit(2);
    }
    driver = require(path.resolve(process.cwd(), opts.driver));
  }
  const ctx = { baseUrl, token, driver, sessions };

  if (opts.status) { await showStatus(opts, ctx); return; }

  if (opts.once) {
    const summary = await runOnce(opts, ctx);
    log(opts, JSON.stringify(summary, null, 2));
    process.exitCode = summary.errors.length && !summary.present ? 1 : 0;
    return;
  }

  log(opts, `브리지 시작: ${baseUrl} · ${opts.bridgeId || `bridge@${os.hostname()}`} · ${opts.interval}s · ${opts.allowLive ? 'LIVE' : '안전 모드'}`);
  let stopping = false;
  const stop = () => { stopping = true; };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  while (!stopping) {
    try {
      const summary = await runOnce(opts, ctx);
      log(opts, `[${summary.at}] 대기 ${summary.seen} · 가져감 ${summary.claimed} · 완료 ${summary.done} · 실패 ${summary.failed}` +
        (summary.paused ? ' · 직접 로그인 중이라 쉼' : '') +
        (summary.skipped.length ? ` · 건너뜀 ${summary.skipped.length}` : '') +
        (summary.errors.length ? ` · 오류 ${summary.errors.join(' | ')}` : ''));
    } catch (err) {
      console.error(`반복 중 오류: ${err.message}`);
    }
    const until = Date.now() + Math.max(5, Number(opts.interval) || 30) * 1000;
    while (!stopping && Date.now() < until) await new Promise(r => setTimeout(r, 1000));
  }
  log(opts, '브리지 종료');
}

if (require.main === module) {
  main().catch(err => { console.error(err && err.stack ? err.stack : String(err)); process.exit(1); });
}

module.exports = { runOnce, makeApi, parseArgs, parseSessions, detectStoredSessions, loadToken, validateJob, VERSION };
