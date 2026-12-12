// StayOps — 채널 실행기(executor).
//
// 하는 일: 큐의 작업 1건을 받아 → 그 채널의 파트너센터를 headless Chrome 으로 열고 →
//          (필요하면 저장된 계정으로 로그인) → 읽기(sync) 또는 열기/닫기·금액·객실 수(bulk-apply 등)를 실행 →
//          결과를 evidence 로 돌려준다.
//
// 원칙
//  - 세션이 없으면 절대 추측하지 않고 code:'session_expired' 로 멈춘다(화면이 재로그인을 안내).
//  - 쓰기는 사이트가 실제로 바뀐 것을 재조회로 확인한 경우에만 applied:true.
//  - 브라우저는 작업마다 새로 띄우고 닫는다(haemil 1GB 메모리 보호).
'use strict';
const fs = require('fs');
const path = require('path');
const cdp = require('./cdp');
const pageAgent = require('./page-agent');
const guards = require('./guards');
const sites = require('./sites');

const TYPES = ['deluxe', 'mini', 'dayuse'];

function defaultDataDir() {
  return process.env.STAYOPS_DATA_DIR
    ? path.resolve(process.env.STAYOPS_DATA_DIR)
    : path.resolve(__dirname, '..', '..', '..', 'data');
}

function readSecrets(dataDir) {
  const file = process.env.CHANNEL_SECRETS_FILE
    ? path.resolve(process.env.CHANNEL_SECRETS_FILE)
    : path.join(dataDir, 'channel-secrets.json');
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { return {}; }
}

function profileDir(dataDir, channelId) {
  return path.join(dataDir, 'browser', channelId);
}

function screenshotDir(dataDir) {
  return path.join(dataDir, 'evidence');
}

// 작업 → 타입별 규칙
function rulesForJob(job, site) {
  if (job.action === 'bulk-apply') return job.roomRules || {};
  const caps = (site && site.capabilities) || {};
  if (job.action === 'close-today') {
    const out = {};
    for (const t of TYPES) {
      // 대실을 다룰 수 없는 채널(아고다·네이버)에 대실 규칙을 넣으면 숙박 버튼을 눌러 버린다 — 빼고 보낸다.
      if (t === 'dayuse' && caps.dayuse === false) continue;
      out[t] = { open: false };
    }
    return out;
  }
  if (job.action === 'open-today') {
    const out = {};
    for (const t of TYPES) {
      if (t === 'dayuse' && caps.dayuse === false) continue;
      out[t] = { open: true, allotment: job.remaining == null ? 1 : job.remaining };
    }
    return out;
  }
  return {};
}

// 실행 능력이 없는 항목을 골라낸다 — 안 되는 일은 저장 전에 막고 이유를 남긴다.
function blockedTypes(site, rules) {
  const caps = (site && site.capabilities) || {};
  const out = [];
  for (const [type, rule] of Object.entries(rules || {})) {
    // 대실 상품이 없는 채널에 대실 규칙이 오면 '아무 일도 안 일어남'이 아니라 이유 있는 차단.
    if (type === 'dayuse' && caps.dayuse === false) { out.push({ type, need: 'dayuse' }); continue; }
    if (rule.price != null && !caps.price) { out.push({ type, need: 'price' }); continue; }
    if (rule.allotment != null && !caps.allotment) { out.push({ type, need: 'allotment' }); continue; }
    if (rule.open === false && !caps.close) { out.push({ type, need: 'close' }); continue; }
    if (rule.open === true && !caps.open) { out.push({ type, need: 'open' }); continue; }
  }
  return out;
}

// 읽기만 하는데 로그인 없이도 되는 채널(네이버 공개 예약 달력)은 세션 확인을 건너뛴다.
// 쓰기는 언제나 세션이 필요하다.
function needsLogin(site, action) {
  if (!site) return true;
  if (action === 'sync' && site.publicRead) return false;
  return true;
}

// 세션 파일(쿠키/storageState) 경로 — 외부 PC에서 로그인해 빼낸 세션을 재사용하는 길.
//  우선순위: opts.storageStatePath → STAYOPS_STORAGE_STATE → data/sessions/<채널>.json
//  디렉터리를 주면 그 안의 <채널>.json 을 본다.
function storageStatePath(dataDir, channelId, opts = {}) {
  const raw = opts.storageStatePath || process.env.STAYOPS_STORAGE_STATE || null;
  if (raw) {
    const p = path.resolve(String(raw));
    try { if (fs.statSync(p).isDirectory()) return path.join(p, `${channelId}.json`); } catch (_) { /* 없는 파일이면 그대로 */ }
    return p;
  }
  return path.join(dataDir, 'sessions', `${channelId}.json`);
}

// 읽어서 개수만 확인한다(값은 밖으로 내보내지 않는다).
function loadStorageState(dataDir, channelId, opts = {}) {
  const file = storageStatePath(dataDir, channelId, opts);
  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    const norm = cdp.normalizeStorageState(json);
    if (!norm.cookies.length && !norm.origins.length) return null;
    return { file, state: json, cookies: norm.cookies.length, origins: norm.origins.length };
  } catch (_) {
    return null;
  }
}

// 집 PC 원격 크롬을 쓸지 고른다(2026-12-12 추가).
//  · STAYOPS_HOME_AGENT_ENABLED=1|true|auto → 집 PC 가 붙어 있으면 그 크롬, 아니면 로컬 크롬
//  · =require|only                      → 집 PC 만(끊겨 있으면 그 작업은 오류로 끝난다)
//  · 그 밖(미설정·0)                     → 지금까지처럼 서버 로컬 크롬
//  집 PC 크롬은 사장님 집 회선·실제 프로필이라 봇 검사(Cloudflare)에 덜 막힌다.
function homeAgentOptions(opts = {}) {
  const cfg = (opts && opts.homeAgent) || {};
  const raw = cfg.enabled != null ? cfg.enabled : process.env.STAYOPS_HOME_AGENT_ENABLED;
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  const require = s === 'require' || s === 'only';
  const enabled = require || cfg.enabled === true || ['1', 'true', 'yes', 'on', 'auto'].includes(s);
  return {
    enabled,
    require,
    baseUrl: cfg.baseUrl || process.env.STAYOPS_SERVER_URL || `http://127.0.0.1:${process.env.PORT || 3000}`,
    token: cfg.token || process.env.STAYOPS_HOME_AGENT_EXEC_TOKEN || '',
    timeoutMs: Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 6000,
  };
}

// 크롬을 하나 연다 — 집 PC 원격이 우선(설정에 따라)이고, 못 쓰면 로컬로 간다.
async function openPage(channelId, opts = {}) {
  const dataDir = opts.dataDir || defaultDataDir();
  const log = opts.log || (() => {});
  const remote = homeAgentOptions(opts);
  if (remote.enabled) {
    try {
      const page = await cdp.attachRemote({
        baseUrl: remote.baseUrl, token: remote.token, log, httpTimeoutMs: remote.timeoutMs, timezone: 'Asia/Seoul', locale: opts.locale || 'ko-KR',
      });
      log(`  ${channelId}: 집 PC 원격 크롬을 씁니다 (${remote.baseUrl})`);
      return { page, remote: true };
    } catch (err) {
      if (remote.require) {
        throw new Error(`집 PC 원격 크롬이 필요하지만 쓸 수 없습니다: ${err && err.message ? err.message : err}`);
      }
      log(`  ${channelId}: 집 PC 원격 크롬을 쓰지 못해 로컬 크롬으로 갑니다 — ${err && err.message ? err.message : err}`);
    }
  }
  const page = await cdp.launch({
    executablePath: opts.chromePath,
    userDataDir: profileDir(dataDir, channelId),
    headless: opts.headless !== false,
    extraArgs: Array.isArray(opts.extraArgs) ? opts.extraArgs : [],
    userAgent: opts.userAgent || undefined,
    locale: opts.locale || undefined,
    stealth: opts.stealth !== false,
    log,
  });
  return { page, remote: false };
}

async function withPage(channelId, opts, fn) {
  const dataDir = opts.dataDir || defaultDataDir();
  const log = opts.log || (() => {});
  const { page, remote } = await openPage(channelId, opts);
  try {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: pageAgent.SOURCE });
    await page.eval(pageAgent.SOURCE);
    // 외부 PC에서 로그인해 둔 세션(쿠키/storageState)이 있으면 먼저 넣는다.
    //  - Cloudflare(Turnstile) 로그인 차단을 세션 재사용으로 피하는 경로.
    const stored = loadStorageState(dataDir, channelId, opts);
    if (stored) {
      const applied = await cdp.applyStorageState(page, stored.state, { log });
      log(`  ${channelId}: 세션 파일 ${path.basename(stored.file)} 사용 — 쿠키 ${applied.cookies}/${stored.cookies}개`);
    }
    return await fn(page);
  } finally {
    // 원격(집 PC)이든 로컬이든 이 작업 전용 탭(크롬)만 닫는다 — 집 PC 의 다른 탭은 건드리지 않는다.
    try { await page.close(); } catch (_) { /* ignore */ }
    if (remote) log(`  ${channelId}: 집 PC 원격 탭을 닫았습니다`);
  }
}

// 로그인 보장: 세션이 죽었으면 저장된 계정으로 1회 시도.
//  - 캡차·2단계 인증·계정 잠김 화면이면 아이디/비밀번호를 넣지 않고 그 이유를 돌려준다.
//  - 실패하면 페이지 글자를 다시 읽어 captcha_required / otp_required / bad_credentials
//    같은 구체적인 코드를 남긴다(단순 session_expired 로 뭉개지 않는다).
async function ensureSession(page, site, opts) {
  // 먼저 파트너센터로 들어가서 세션이 살아 있는지 본다.
  // (안 들어가고 isLoggedIn을 부르면 about:blank를 보고 '세션 없음'으로 잘못 판단한다.)
  try { await page.goto(site.partnerUrl, { settleMs: 2000 }); } catch (err) { /* 아래 판단에서 걸러진다 */ }
  const first = await site.isLoggedIn(page);
  if (first.ok) return { ok: true, loggedIn: false, url: first.url };
  const state = await guards.readLoginState(page);
  const pre = guards.classifyLoginPage(state, site.name);
  // 자동으로 풀면 안 되는 관문(캡차·2단계·잠금)은 시도조차 하지 않는다.
  if (pre.code === 'captcha_required' || pre.code === 'otp_required' || pre.code === 'account_locked' || pre.code === 'bot_challenge') {
    return { ok: false, code: pre.code, error: pre.error, hint: pre.hint, url: state.url };
  }
  const secrets = (opts.secrets || {})[site.id] || {};
  if (!secrets.loginId || !secrets.password) {
    return {
      ok: false, code: pre.code === 'login_failed' ? 'session_expired' : pre.code,
      error: first.reason || pre.error,
      hint: pre.hint || 'StayOps 설정 → 채널 파트너 계정에 아이디/비밀번호를 넣어 주세요.',
    };
  }
  let login = null;
  try {
    login = await site.login(page, { loginId: secrets.loginId, password: secrets.password });
  } catch (err) {
    const why = await guards.explainLoginFailure(page, site.name, {
      code: err.timeout ? 'login_timeout' : null,
      reason: `${site.name}: 로그인 중 오류 — ${err.message}`,
    });
    return { ok: false, code: why.code, error: why.error, hint: why.hint, login: null };
  }
  if (!login || !login.ok) {
    const why = await guards.explainLoginFailure(page, site.name, login);
    // 어댑터가 남긴 깔끔한 증거(clicked/afterUrl/errorText)만 그대로 옮긴다(본문 덤프 없음).
    return { ok: false, code: why.code, error: why.error || first.reason || '로그인에 실패했습니다.', hint: why.hint, login: (login && login.evidence) || null };
  }
  return { ok: true, loggedIn: true, url: login.url };
}

// 한 채널의 세션 상태만 확인(로그인 시도 없음)
async function checkSession(channelId, opts = {}) {
  const site = sites.byId(channelId);
  if (!site) return { channel: channelId, ok: false, error: '알 수 없는 채널' };
  try {
    return await withPage(channelId, opts, async (page) => {
      await page.goto(site.partnerUrl, { settleMs: 2500 });
      const r = await site.isLoggedIn(page);
      return { channel: channelId, name: site.name, ok: Boolean(r.ok), error: r.ok ? null : r.reason, url: r.url || (await page.url()) };
    });
  } catch (err) {
    return { channel: channelId, name: site.name, ok: false, error: `브라우저 실행 실패: ${err.message}` };
  }
}

async function runJob(job, opts = {}) {
  const site = sites.byId(job.channel);
  if (!site) return { ok: false, applied: false, error: `알 수 없는 채널입니다: ${job.channel}`, code: 'unknown_channel' };
  const dataDir = opts.dataDir || defaultDataDir();
  const secrets = opts.secrets || readSecrets(dataDir);
  const month = String((job.dates && job.dates[0]) || job.date || '').slice(0, 7);
  const startedAt = new Date().toISOString();
  if (!/^\d{4}-\d{2}$/.test(month)) return { ok: false, applied: false, error: '날짜가 없습니다.', code: 'bad_date' };

  let shot = null;
  try {
    return await withPage(job.channel, { ...opts, dataDir }, async (page) => {
      const login = needsLogin(site, job.action);
      const session = login
        ? await ensureSession(page, site, { ...opts, secrets })
        : { ok: true, loggedIn: false, public: true, url: site.publicUrl || site.partnerUrl };
      const baseEvidence = {
        executor: `executor@${require('os').hostname()}`,
        channel: site.id,
        action: job.action,
        startedAt,
        checkedAt: new Date().toISOString(),
        session: { ok: Boolean(session.ok), loggedIn: Boolean(session.loggedIn), code: session.code || null, public: Boolean(session.public) },
      };

      if (!session.ok) {
        // 화면이 다 그려진 뒤에 증거를 남긴다(빈 흰 화면 캡처 방지).
        try { await page.waitFor('document.body.innerText.trim().length > 100', { timeoutMs: 6000 }); } catch (_) { /* 무시 */ }
        await cdp.sleep(1200);
        shot = await page.screenshot(path.join(screenshotDir(dataDir), `${job.id || 'job'}-${site.id}-session.png`)).catch(() => null);
        const code = session.code || 'session_expired';
        return {
          ok: false, applied: false, code,
          error: `${site.name}: ${session.error}`,
          // 로그인 실패 증거는 clicked(누른 버튼)·afterUrl(클릭 후 주소)·errorText(오류 요소 글자)만.
          evidence: { ...baseEvidence, code, hint: session.hint || null, login: session.login || null, screenshot: shot },
        };
      }

      // ---- 읽기 전용 동기화 ------------------------------------------------
      if (job.action === 'sync') {
        // 저장된 아이디/비밀번호를 함께 넘긴다 — 네이버 공개 달력이 로그인 화면으로 넘어가면
        // readMonth 가 실제 로그인을 한 번 시도한다(2026-12-12 금콩 요청 #4).
        const read = await site.readMonth(page, { month, date: job.date, login: (secrets && secrets[site.id]) || {} });
        shot = await page.screenshot(path.join(screenshotDir(dataDir), `${job.id || 'job'}-${site.id}-read.png`)).catch(() => null);
        if (!read.ok) {
          return { ok: false, applied: false, code: read.code || 'read_failed', error: read.error || '읽기 실패', evidence: { ...baseEvidence, code: read.code || 'read_failed', url: read.url || null, detail: read.detail || null, login: read.evidence || null, screenshot: shot } };
        }
        return {
          ok: true, applied: false,
          evidence: {
            ...baseEvidence, url: read.url, source: read.source || 'executor', readOnly: true, screenshot: shot,
            // read.loggedIn — 네이버 공개 달력이 로그인으로 넘어갔다가 저장된 계정으로 다시 들어간 경우.
            live: { month: read.month, days: read.days, url: read.url, source: read.source || 'executor', session: { ok: true, at: baseEvidence.checkedAt, loggedIn: read.loggedIn === true || undefined } },
            summary: `${site.name} ${month} ${Object.keys(read.days).length}일 상태를 읽었습니다.`,
          },
        };
      }

      // ---- 쓰기(마감/열기/금액/객실 수) ------------------------------------
      if (!opts.allowWrite) {
        return { ok: false, applied: false, code: 'not_allowed', error: '쓰기 허용이 없는 실행기입니다.', evidence: baseEvidence };
      }
      const rules = rulesForJob(job, site);
      const blocked = blockedTypes(site, rules);
      if (blocked.length) {
        const label = { deluxe: '디럭스', mini: '미니룸', dayuse: '대실' };
        const need = { open: '열기', close: '닫기', price: '금액', allotment: '객실 수', dayuse: '대실' };
        return {
          ok: false, applied: false, code: 'not_supported',
          error: `${site.name}에서는 ${blocked.map((b) => `${label[b.type] || b.type} ${need[b.need] || b.need}`).join('·')} 자동 반영이 아직 지원되지 않습니다.`,
          evidence: { ...baseEvidence, code: 'not_supported', capabilities: site.capabilities, blocked },
        };
      }
      const result = await site.apply(page, { dates: job.dates || [job.date], rules, allowWrite: true, month, login: (secrets && secrets[site.id]) || {} });
      shot = await page.screenshot(path.join(screenshotDir(dataDir), `${job.id || 'job'}-${site.id}-write.png`)).catch(() => null);
      if (!result.ok) {
        return { ok: false, applied: false, code: result.code || 'apply_failed', error: result.error || '적용 실패', evidence: { ...baseEvidence, code: result.code || 'apply_failed', screenshot: shot, partial: result.partial || null } };
      }
      return {
        ok: true, applied: Boolean(result.applied),
        evidence: { ...baseEvidence, ...result.evidence, screenshot: shot, url: (result.evidence && result.evidence.live && result.evidence.live.url) || site.partnerUrl },
      };
    });
  } catch (err) {
    return {
      ok: false, applied: false, code: err.timeout ? 'timeout' : 'executor_error',
      error: `${site.name}: ${err.message}`,
      evidence: { executor: `executor@${require('os').hostname()}`, channel: site.id, action: job.action, startedAt, checkedAt: new Date().toISOString(), code: err.timeout ? 'timeout' : 'executor_error', detail: String(err.stack || err.message).slice(0, 800) },
    };
  }
}

module.exports = { runJob, ensureSession, checkSession, rulesForJob, blockedTypes, needsLogin, defaultDataDir, profileDir, readSecrets, loadStorageState, storageStatePath, homeAgentOptions, openPage, withPage, TYPES };
