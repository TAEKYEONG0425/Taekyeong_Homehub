// StayOps — 채널 작업 큐 (lib/channels/queue.js).
// 채널 작업(마감/오픈/동기화)을 큐에 넣고 순차 처리한다.
// - dry-run 작업은 서버 안의 워커가 바로 처리한다 (실제 적용 없음).
// - live 작업(dryRun:false)은 외부 실행기(모텔 PC / haemil 서버)가
//   claim → complete로 가져가서 수행한다. 서버가 임의로 실행하지 않는다.
// - 재시도: 일시적 오류(네트워크 등)만 최대 3회까지 다시 시도한다.
//   세션 미설정(NotConfiguredError)처럼 다시 시도해도 안 되는 오류는
//   재시도하지 않고 바로 실패로 기록한다.
// - 작업 기록에는 세션/쿠키/비밀번호 값을 절대 남기지 않는다.
//   payload에는 loginId(아이디)까지만 들어간다.
const { NotConfiguredError, TransientError } = require('./base');

let jobSeq = 0;

// 브리지 상태머신 (브리지가 보는 작업 상태):
//   needs_approval → queued → pending_bridge → claimed → running → done|failed
// - needs_approval: 승인 대기. requireApproval:true로 만든 작업만 이 상태로
//   시작하고, approve()로만 queued로 넘어간다.
// - queued: 서버 큐 대기 중. dry-run 작업은 서버 워커가 처리한다.
// - pending_bridge: live 작업이 브리지 claim을 기다리는 상태.
//   live 작업은 enqueue 직후 이 상태가 된다 (서버가 임의로 실행하지 않음).
// - claimed/running: 브리지가 claim/heartbeat으로 가져가 수행 중.
// - done/failed: 완료/실패 (종단).
// status(서버 내부 상태: queued/claimed/running/done/failed)는 기존 동작과
// 테스트를 유지하려고 그대로 두고, bridgeStatus를 별도 필드로 둔다.
const BRIDGE_STATUSES = ['needs_approval', 'queued', 'pending_bridge', 'claimed', 'running', 'done', 'failed'];

class ChannelJobQueue {
  constructor({ adapters, onJobDone, maxAttempts = 3, retryDelayMs = 50 } = {}) {
    this.adapters = adapters || {};
    this.onJobDone = typeof onJobDone === 'function' ? onJobDone : null;
    this.maxAttempts = maxAttempts;
    this.retryDelayMs = retryDelayMs;
    this.jobs = [];
    this._running = false;
    this._timer = null;
    this._stopped = false;
  }

  enqueue({ type, channel, date, reason, dryRun = true, payload = {}, handler, record = true, requireApproval = false } = {}) {
    if (!['close', 'open', 'sync'].includes(type)) throw new Error(`알 수 없는 작업 종류: ${type}`);
    if (!this.adapters[channel]) throw new Error(`없는 채널입니다: ${channel}`);
    const job = {
      id: `job-${Date.now().toString(36)}-${++jobSeq}`,
      type, channel, date: date || null,
      reason: reason || '',
      dryRun: Boolean(dryRun),
      payload: { ...payload }, // loginId까지만. 비밀번호·세션·쿠키 금지.
      status: requireApproval ? 'needs_approval' : 'queued',
      bridgeStatus: requireApproval ? 'needs_approval' : (dryRun ? 'queued' : 'pending_bridge'),
      attempts: 0,
      claimedBy: null,
      claimedAt: null,
      lastHeartbeatAt: null,
      heartbeats: 0,
      result: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (typeof handler === 'function') job._handler = handler;
    job._record = record;
    this.jobs.push(job);
    if (this._running) this._kick();
    return this._public(job);
  }

  // 같은 키의 대기/진행 중 작업이 있으면 새로 넣지 않고 기존 작업을 돌려준다.
  enqueueIfAbsent(key, spec) {
    const found = this.jobs.find(
      (j) => j._key === key && ['needs_approval', 'queued', 'pending_bridge', 'running', 'claimed'].includes(j.status),
    );
    if (found) return { job: this._public(found), created: false };
    const job = this.enqueue(spec);
    const stored = this.jobs.find((j) => j.id === job.id);
    stored._key = key;
    return { job: this._public(stored), created: true };
  }

  get(id) {
    const job = this.jobs.find((j) => j.id === id);
    return job ? this._public(job) : null;
  }
  list() { return this.jobs.map((j) => this._public(j)); }
  // 브리지 상태로 필터한 목록 (브리지 폴링용). status 인자는
  // bridgeStatus와 내부 status 중 어느 쪽이든 일치하면 포함한다.
  listByBridgeStatus(status, limit = 20) {
    const n = Math.min(Math.max(Number(limit) || 20, 1), 100);
    return this.jobs
      .filter((j) => !status || j.bridgeStatus === status || j.status === status)
      .slice(0, n)
      .map((j) => this._public(j));
  }
  stats() {
    const counts = { queued: 0, running: 0, claimed: 0, done: 0, failed: 0, needs_approval: 0 };
    const bridge = { needs_approval: 0, queued: 0, pending_bridge: 0, claimed: 0, running: 0, done: 0, failed: 0 };
    for (const j of this.jobs) {
      counts[j.status] = (counts[j.status] || 0) + 1;
      bridge[j.bridgeStatus] = (bridge[j.bridgeStatus] || 0) + 1;
    }
    return { total: this.jobs.length, ...counts, bridge };
  }

  // 승인 대기 작업을 큐로 넘긴다 (needs_approval → queued / pending_bridge).
  approve(id) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) throw new Error(`없는 작업입니다: ${id}`);
    if (job.status !== 'needs_approval') throw new Error(`승인할 수 없는 상태입니다: ${job.status}`);
    job.status = 'queued';
    job.bridgeStatus = job.dryRun ? 'queued' : 'pending_bridge';
    job.updatedAt = new Date().toISOString();
    if (this._running) this._kick();
    return this._public(job);
  }

  // 외부 실행기가 live 작업을 가져간다. dry-run 작업은 서버 워커가 처리하므로
  // claim 대상이 아니다.
  claim(id, worker) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) throw new Error(`없는 작업입니다: ${id}`);
    if (job.dryRun) throw new Error('dry-run 작업은 claim 대상이 아닙니다 (서버 워커가 처리합니다)');
    if (job.status === 'needs_approval') throw new Error('승인 대기 중인 작업입니다. 먼저 approve해 주세요');
    if (job.status !== 'queued') throw new Error(`claim할 수 없는 상태입니다: ${job.status}`);
    job.status = 'claimed';
    job.bridgeStatus = 'claimed';
    job.claimedBy = worker || 'executor';
    job.claimedAt = new Date().toISOString();
    job.updatedAt = job.claimedAt;
    return this._public(job);
  }

  // 브리지가 수행 중인 작업의 생존 신호. 첫 heartbeat에서
  // claimed → running으로 넘어간다.
  heartbeat(id, worker) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) throw new Error(`없는 작업입니다: ${id}`);
    if (!['claimed', 'running'].includes(job.status)) {
      throw new Error(`heartbeat할 수 없는 상태입니다: ${job.status}`);
    }
    if (worker && job.claimedBy && job.claimedBy !== worker) {
      throw new Error(`다른 실행기가 가져간 작업입니다: ${job.claimedBy}`);
    }
    job.status = 'running';
    job.bridgeStatus = 'running';
    job.heartbeats += 1;
    job.lastHeartbeatAt = new Date().toISOString();
    job.updatedAt = job.lastHeartbeatAt;
    return this._public(job);
  }

  // 외부 실행기가 작업 결과를 보고한다.
  complete(id, result = {}) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) throw new Error(`없는 작업입니다: ${id}`);
    if (!['claimed', 'running'].includes(job.status)) {
      throw new Error(`complete할 수 없는 상태입니다: ${job.status}`);
    }
    if (result.error) {
      job.status = 'failed';
      job.bridgeStatus = 'failed';
      job.error = String(result.error).slice(0, 500);
    } else {
      job.status = 'done';
      job.bridgeStatus = 'done';
      job.result = {
        applied: Boolean(result.applied),
        note: result.note || '',
        at: new Date().toISOString(),
      };
    }
    job.updatedAt = new Date().toISOString();
    this._finish(job);
    return this._public(job);
  }

  // 백그라운드 워커: 대기 중인 dry-run 작업을 순차 처리한다.
  start() {
    if (this._running) return;
    this._running = true;
    this._stopped = false;
    this._kick();
  }
  stop() {
    this._stopped = true;
    this._running = false;
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
  }
  _kick() {
    if (!this._running || this._stopped) return;
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this._pump().catch(() => {});
    }, 0);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }
  async _pump() {
    if (!this._running || this._stopped) return;
    const job = this.jobs.find((j) => j.status === 'queued' && j.dryRun);
    if (!job) return; // live 작업은 외부 claim을 기다린다
    await this._run(job);
    this._kick();
  }

  // 대기 중인 dry-run 작업을 모두 순차 처리한다 (테스트·수동 실행용).
  async drain() {
    const results = [];
    for (;;) {
      const job = this.jobs.find((j) => j.status === 'queued' && j.dryRun);
      if (!job) break;
      results.push(await this._run(job));
    }
    return results;
  }

  async _run(job) {
    job.status = 'running';
    job.bridgeStatus = 'running';
    job.attempts += 1;
    job.updatedAt = new Date().toISOString();
    try {
      const result = await this._execute(job);
      job.status = 'done';
      job.bridgeStatus = 'done';
      job.result = {
        applied: Boolean(result && result.applied),
        dryRun: true,
        note: (result && result.note) || '',
        at: new Date().toISOString(),
      };
      job.updatedAt = job.result.at;
      this._finish(job);
      return this._public(job);
    } catch (err) {
      // 세션 미설정 등 영구 오류는 재시도하지 않는다.
      const permanent = err instanceof NotConfiguredError || err.name === 'NotConfiguredError';
      if (!permanent && job.attempts < this.maxAttempts) {
        job.status = 'queued';
        job.bridgeStatus = 'queued';
        job.error = String(err.message || err).slice(0, 500);
        job.updatedAt = new Date().toISOString();
        await new Promise((r) => setTimeout(r, this.retryDelayMs * job.attempts));
        return this._run(job);
      }
      job.status = 'failed';
      job.bridgeStatus = 'failed';
      job.error = String(err.message || err).slice(0, 500);
      job.updatedAt = new Date().toISOString();
      this._finish(job);
      return this._public(job);
    }
  }

  async _execute(job) {
    if (typeof job._handler === 'function') return job._handler(job);
    const ad = this.adapters[job.channel];
    const opts = { dryRun: true, account: job.payload && job.payload.loginId ? { loginId: job.payload.loginId } : null };
    if (job.type === 'close') return ad.closeChannel(opts);
    if (job.type === 'open') return ad.openChannel(opts);
    return ad.sync({ dryRun: true });
  }

  _finish(job) {
    if (job._record && this.onJobDone) {
      try {
        this.onJobDone({
          jobId: job.id, type: job.type, channel: job.channel, date: job.date,
          reason: job.reason, status: job.status, attempts: job.attempts,
          dryRun: job.dryRun, applied: Boolean(job.result && job.result.applied),
          error: job.error, at: job.updatedAt,
        });
      } catch (_) { /* 기록 실패가 큐를 멈추게 하지 않는다 */ }
    }
  }

  _public(job) {
    const { _handler, _key, _record, ...rest } = job;
    return { ...rest };
  }
}

module.exports = { ChannelJobQueue, NotConfiguredError, TransientError, BRIDGE_STATUSES };
