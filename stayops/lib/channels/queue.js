// StayOps — 채널 실행 작업 큐.
//
// 서버는 "무엇을 해야 하는지"(작업)만 만들어 두고, 실제 외부 사이트 조작은
// 세션을 가진 금콩 브라우저 브리지가 claim → 실행 → complete 로 끝낸다.
//   needs_approval : 사람이 버튼으로 승인해야 실행되는 작업 (자동 생성분)
//   pending_bridge : 브리지가 가져갈 수 있는 작업
//   claimed        : 브리지가 가져감(lease). lease가 만료되면 다시 pending_bridge
//   running        : 브리지가 실행 중(heartbeat로 유지)
//   done / failed  : 결과 기록 완료
// dryRun 작업은 브리지로 넘기지 않고 즉시 done(applied:false)으로 기록한다.
const crypto = require('crypto');

// bulk-apply: 채널 관리 한 달 캘린더에서 날짜 여럿 × 객실 타입 3종을 한 번에 바꾸는 작업.
// date(첫 날짜) 하나 + dates(날짜 배열) + rules(타입별 open/price/allotment)를 함께 담는다.
const ACTIONS = ['close-today', 'open-today', 'sync', 'bulk-apply'];
const STATUSES = ['needs_approval', 'pending_bridge', 'claimed', 'running', 'done', 'failed', 'expired'];
const LEASE_MS = 120000;

let counter = 0;
function newId(now = Date.now()) {
  counter = (counter + 1) % 1000;
  return `J${now.toString(36)}${counter.toString(36).padStart(2, '0')}`;
}

function ensureState(state) {
  if (!Array.isArray(state.channelJobs)) state.channelJobs = [];
  if (!state.bridge || typeof state.bridge !== 'object') state.bridge = { bridgeId: null, lastSeenAt: null, channels: {} };
  if (!state.bridge.channels) state.bridge.channels = {};
  return state;
}

function jobFor(state, id) { return (state.channelJobs || []).find((j) => j.id === id) || null; }

// 같은 날짜·같은 채널·같은 동작의 미완료 작업이 있으면 중복 생성하지 않는다.
// bulk-apply는 날짜 배열까지 같아야 같은 작업으로 본다.
function hasOpenDuplicate(state, { channel, action, date, dates, rules }) {
  return (state.channelJobs || []).some((j) => {
    if (j.channel !== channel || j.action !== action || j.date !== date) return false;
    if (!['needs_approval', 'pending_bridge', 'claimed', 'running'].includes(j.status)) return false;
    if (action !== 'bulk-apply') return true;
    if (String((j.dates || []).join(',')) !== String((dates || []).join(','))) return false;
    // 같은 날짜라도 바꾸려는 값(판매/금액/객실 수)이 다르면 다른 작업이다 —
    // 예전에는 날짜만 같으면 중복으로 봐서, [-]/[+]로 두 번째부터 바꾼 값이
    // 실행기에 전달되지 않았다(2026-12-12 수정).
    return JSON.stringify(j.roomRules || null) === JSON.stringify(rules || null);
  });
}

function createJobs(state, { channels = [], action, date, dates = null, rules = null, remaining = null, dryRun = false, approved = false, requestedBy = 'ui', note = null }) {
  ensureState(state);
  if (!ACTIONS.includes(action)) throw new Error(`알 수 없는 작업입니다: ${action}`);
  if (!date) throw new Error('date가 필요합니다.');
  const created = [];
  const skipped = [];
  const now = Date.now();
  for (const adapter of channels) {
    // 채널별 공통 입력 검증 — 잘못된 날짜·규칙은 작업을 만들지 않고 이유를 남긴다.
    // (5개 어댑터가 lib/channels/validate.js 한 곳의 같은 규칙을 쓴다.)
    const input = adapter.validate
      ? adapter.validate(action, { date, dates, rules, remaining })
      : { ok: true };
    if (input.ok === false) {
      skipped.push({ channel: adapter.id, reason: 'invalid', code: input.code || 'invalid', error: input.error || '입력이 올바르지 않습니다.' });
      continue;
    }
    if (hasOpenDuplicate(state, { channel: adapter.id, action, date, dates, rules })) { skipped.push({ channel: adapter.id, reason: 'duplicate' }); continue; }
    const plan = adapter.plan(action, { date, dates, rules });
    if (!plan) { skipped.push({ channel: adapter.id, reason: 'no-plan' }); continue; }
    const status = dryRun ? 'done' : (approved ? 'pending_bridge' : 'needs_approval');
    const job = {
      id: newId(now),
      channel: adapter.id,
      channelName: adapter.name,
      action,
      date,
      // bulk-apply 전용 — 날짜 배열과 타입별 규칙(다른 동작이면 null).
      dates: Array.isArray(dates) && dates.length ? dates.slice() : null,
      roomRules: action === 'bulk-apply' ? (rules || null) : null,
      // open-today 전용 — 열어 둘 객실 수(없으면 실행기가 1로 본다).
      remaining: remaining == null ? null : Number(remaining),
      dryRun: Boolean(dryRun),
      approved: Boolean(approved),
      status,
      plan: { url: plan.url, steps: plan.steps, confirmation: plan.confirmation },
      attempts: 0,
      leaseToken: null,
      leaseUntil: null,
      requestedBy,
      note,
      evidence: dryRun ? { applied: false, simulated: true } : null,
      error: null,
      applied: dryRun ? false : null,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    };
    state.channelJobs.push(job);
    created.push(job);
  }
  // 오래된 작업은 200건까지만 남긴다.
  if (state.channelJobs.length > 200) state.channelJobs = state.channelJobs.slice(-200);
  return { created, skipped };
}

function listJobs(state, { status, channel, limit = 20 } = {}) {
  ensureState(state);
  let list = state.channelJobs.slice();
  if (status) {
    const want = String(status).split(',').map((s) => s.trim()).filter(Boolean);
    list = list.filter((j) => want.includes(j.status));
  } else {
    // 상태를 지정하지 않은 기본 목록(화면·브리지 폴링)에는 정리된 지난 작업을 넣지 않는다.
    list = list.filter((j) => j.status !== 'expired');
  }
  if (channel) list = list.filter((j) => j.channel === channel);
  list.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
  const n = Math.max(1, Math.min(200, Number(limit) || 20));
  return list.slice(0, n);
}

// lease 만료된 claimed/running 작업을 다시 pending_bridge로 돌린다.
function expireLeases(state, now = Date.now()) {
  ensureState(state);
  const changed = [];
  for (const j of state.channelJobs) {
    if ((j.status === 'claimed' || j.status === 'running') && j.leaseUntil && j.leaseUntil < now) {
      j.status = 'pending_bridge'; j.leaseToken = null; j.leaseUntil = null;
      j.updatedAt = new Date(now).toISOString();
      j.note = `lease 만료로 재대기 (시도 ${j.attempts}회)`;
      changed.push(j.id);
    }
  }
  return changed;
}

function claimJob(state, id, { bridgeId = null, leaseMs = LEASE_MS, now = Date.now() } = {}) {
  ensureState(state);
  expireLeases(state, now);
  const job = jobFor(state, id);
  if (!job) { const e = new Error('없는 작업입니다.'); e.code = 'no_job'; throw e; }
  if (job.status !== 'pending_bridge') { const e = new Error(`가져갈 수 없는 상태입니다: ${job.status}`); e.code = 'bad_state'; throw e; }
  if (job.attempts >= 3) { const e = new Error('재시도 횟수를 초과한 작업입니다.'); e.code = 'too_many_attempts'; throw e; }
  job.status = 'claimed';
  job.leaseToken = crypto.randomBytes(12).toString('hex');
  job.leaseUntil = now + leaseMs;
  job.claimedBy = bridgeId;
  job.attempts += 1;
  job.updatedAt = new Date(now).toISOString();
  return { jobId: job.id, channel: job.channel, action: job.action, date: job.date, dryRun: job.dryRun, plan: job.plan, dates: job.dates || null, roomRules: job.roomRules || null, remaining: job.remaining == null ? null : job.remaining, leaseToken: job.leaseToken, leaseUntil: job.leaseUntil, attempts: job.attempts };
}

function heartbeatJob(state, id, { leaseToken, leaseMs = LEASE_MS, now = Date.now() } = {}) {
  ensureState(state);
  const job = jobFor(state, id);
  if (!job) { const e = new Error('없는 작업입니다.'); e.code = 'no_job'; throw e; }
  if (!leaseToken || job.leaseToken !== leaseToken) { const e = new Error('leaseToken이 맞지 않습니다.'); e.code = 'bad_lease'; throw e; }
  if (!['claimed', 'running'].includes(job.status)) { const e = new Error(`진행 중인 작업이 아닙니다: ${job.status}`); e.code = 'bad_state'; throw e; }
  job.status = 'running';
  job.leaseUntil = now + leaseMs;
  job.updatedAt = new Date(now).toISOString();
  return { ok: true, jobId: job.id, status: job.status, leaseUntil: job.leaseUntil };
}

function completeJob(state, id, { leaseToken, ok = false, applied = false, evidence = null, error = null, now = Date.now() } = {}) {
  ensureState(state);
  const job = jobFor(state, id);
  if (!job) { const e = new Error('없는 작업입니다.'); e.code = 'no_job'; throw e; }
  if (!leaseToken || job.leaseToken !== leaseToken) { const e = new Error('leaseToken이 맞지 않습니다.'); e.code = 'bad_lease'; throw e; }
  job.status = ok ? 'done' : 'failed';
  job.applied = Boolean(ok && applied);
  job.evidence = evidence || null;
  job.error = ok ? null : (error || '실행 실패');
  job.leaseToken = null;
  job.leaseUntil = null;
  job.updatedAt = new Date(now).toISOString();
  if (job.status === 'done') {
    const b = state.bridge.channels[job.channel] || (state.bridge.channels[job.channel] = {});
    b.lastSyncAt = job.updatedAt;
    b.lastAppliedAt = job.applied ? job.updatedAt : b.lastAppliedAt || null;
    b.lastError = null;
  } else {
    const b = state.bridge.channels[job.channel] || (state.bridge.channels[job.channel] = {});
    b.lastError = job.error;
  }
  return { ok: true, job };
}

// 15실 자동 마감 규칙(rule-5)이 만든 '승인 대기' 마감 작업을 브리지 대기로 올린다.
// 설정에서 자동 마감(autoCloseChannels)을 켜면, 그 전에 이미 15실이 되어 승인 대기로
// 쌓여 있던 날짜의 마감 작업도 바로 실행되게 하려는 것(태경 님 2026-12-12).
//  - 오늘(영업일) 이후 날짜만, 아직 실행·만료되지 않은 needs_approval 작업만.
//  - 같은 날짜·채널에 이미 브리지 대기 작업이 있으면 건드리지 않는다(중복 방지).
function promoteAutoCloseJobs(state, { today = null, now = Date.now() } = {}) {
  ensureState(state);
  const promoted = [];
  for (const j of state.channelJobs) {
    if (j.status !== 'needs_approval' || j.action !== 'close-today' || j.requestedBy !== 'rule-5') continue;
    if (today && j.date && j.date < today) continue;
    if ((state.channelJobs || []).some((o) => o !== j && o.channel === j.channel && o.action === j.action
      && o.date === j.date && ['pending_bridge', 'claimed', 'running'].includes(o.status))) continue;
    j.status = 'pending_bridge';
    j.approved = true;
    j.updatedAt = new Date(now).toISOString();
    j.note = `${j.note || '15실 자동 마감'} — 자동 마감 켜짐으로 브리지 대기`;
    promoted.push(j.id);
  }
  return promoted;
}

// 브리지 생존·세션 보유 보고.
function bridgeSeen(state, { bridgeId = null, channel = null, hasSession = null, lastSyncAt = null, now = Date.now() } = {}) {
  ensureState(state);
  state.bridge.bridgeId = bridgeId || state.bridge.bridgeId;
  state.bridge.lastSeenAt = new Date(now).toISOString();
  if (channel) {
    const b = state.bridge.channels[channel] || (state.bridge.channels[channel] = {});
    if (hasSession != null) b.hasSession = Boolean(hasSession);
    if (lastSyncAt) b.lastSyncAt = lastSyncAt;
    b.seenAt = state.bridge.lastSeenAt;
  }
  return { ok: true, bridge: state.bridge };
}

// 채널별 상태(대시보드 배지용).
function channelStatus(state, channelId, { today } = {}) {
  ensureState(state);
  const b = state.bridge.channels[channelId] || {};
  const jobs = state.channelJobs.filter((j) => j.channel === channelId);
  const pending = jobs.filter((j) => ['pending_bridge', 'claimed', 'running', 'needs_approval'].includes(j.status));
  const lastSync = jobs.filter((j) => j.action === 'sync' && j.status === 'done').sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt)))[0];
  // 오늘 마감 여부: 오늘 날짜의 마지막 성공한 close/open 적용 결과로 판단한다.
  const applied = jobs.filter((j) => j.date === today && j.status === 'done' && j.applied
    && (j.action === 'close-today' || j.action === 'open-today'))
    .sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt)))[0];
  return {
    hasSession: Boolean(b.hasSession),
    lastSyncAt: b.lastSyncAt || (lastSync ? lastSync.updatedAt : null),
    todayClosed: applied ? applied.action === 'close-today' : false,
    pendingJobs: pending.length,
    needsApproval: pending.filter((j) => j.status === 'needs_approval').length,
    lastError: b.lastError || null,
    lastJobAt: jobs.length ? jobs.map((j) => j.updatedAt).sort().slice(-1)[0] : null,
  };
}

module.exports = { ACTIONS, STATUSES, LEASE_MS, createJobs, listJobs, claimJob, heartbeatJob, completeJob, bridgeSeen, channelStatus, expireLeases, promoteAutoCloseJobs, jobFor, newId };
