// StayOps — 집 PC 원격 CDP '역터널' 허브.
//
// 그림
//   [집 PC]  Chrome(127.0.0.1:원격 디버깅 포트)  ←  home-pc-agent.mjs
//                                                     │  아웃바운드 WSS (집 PC → 서버, 공유기·방화벽 통과)
//                                                     ▼
//   [StayOps 서버]  /api/home-agent/ws  →  이 허브  →  /api/home-agent/json/*, /api/home-agent/devtools/*
//                                                     ▲
//                                    실행기(cdp.attachRemote)·화면(상태 배지)
//
// 원칙
//  · 토큰(STAYOPS_HOME_AGENT_TOKEN)이 없으면 터널을 **열지 않는다**(공개 중계가 되면 안 된다).
//  · 에이전트는 아웃바운드만 연다 — 집 PC 에 들어오는 포트를 새로 열지 않는다.
//  · 허브가 집 PC 에 시키는 일은 두 가지뿐: ⑴ /json/version·/json/list 읽기 ⑵ 탭 하나의 CDP 중계.
//    그 밖의 경로(파일·셸·다른 포트)는 허용 목록에서 거절한다.
//  · 연결·끊김은 이벤트('change')로 알린다 → 서버가 SSE 로 화면에 바로 알린다.
'use strict';
const crypto = require('crypto');
const { EventEmitter } = require('events');
const ws = require('./ws');

const AGENT_PROTOCOL = 'stayops-agent-v1';
const TOKEN_PROTOCOL_PREFIX = 'stayops-token-';
// 집 PC 크롬에서 읽어도 되는 HTTP 경로(그 외는 403).
const ALLOWED_HTTP = new Set(['/json', '/json/version', '/json/list']);
// 중계해도 되는 WebSocket 경로(탭·브라우저·페이지 DevTools 만).
const DEVTOOLS_PREFIX = '/devtools/';

function sameToken(a, b) {
  const x = Buffer.from(String(a == null ? '' : a));
  const y = Buffer.from(String(b == null ? '' : b));
  if (!x.length || x.length !== y.length) return false;
  try { return crypto.timingSafeEqual(x, y); } catch (_) { return false; }
}

// 토큰을 받는 네 가지 길 — Windows 더블클릭 배치에서 헤더를 못 넣어도 되게.
//  ① Authorization: Bearer <token>  ② x-stayops-home-agent-token: <token>
//  ③ ?token=<token>                ④ Sec-WebSocket-Protocol: stayops-agent-v1, stayops-token-<token>
function readToken(req) {
  if (!req || !req.headers) return '';
  const auth = String(req.headers.authorization || '');
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (m) return m[1].trim();
  const header = req.headers['x-stayops-home-agent-token'];
  if (header) return String(header).trim();
  try {
    const u = new URL(req.url, 'http://localhost');
    const q = u.searchParams.get('token');
    if (q) return String(q).trim();
  } catch (_) { /* 이상한 URL 은 무시 */ }
  for (const p of ws.parseProtocols(req.headers['sec-websocket-protocol'])) {
    if (p.startsWith(TOKEN_PROTOCOL_PREFIX)) return p.slice(TOKEN_PROTOCOL_PREFIX.length).trim();
  }
  return '';
}

// 중계되는 탭 하나 — 서버 쪽 끝. cdp.js 의 Conn 이 쓰는 socket 모양(addEventListener/send/close)과
//  비슷하게 맞춰 두면, 원격 CDP 도 같은 코드로 다룰 수 있다.
class ProxyConnection {
  constructor(hub, { openId, path }) {
    this.hub = hub;
    this.openId = openId;
    this.path = path;
    this.closed = false;
    this.messageCb = null;
    this.closeCb = null;
  }

  _deliver(data) {
    if (this.closed) return;
    if (this.messageCb) { try { this.messageCb(String(data)); } catch (_) { /* 무시 */ } }
  }

  _closed(info) {
    if (this.closed) return;
    this.closed = true;
    this.hub.proxies.delete(this.openId);
    if (this.closeCb) { try { this.closeCb(info || { code: 1000, reason: '' }); } catch (_) { /* 무시 */ } }
  }

  send(data) {
    const agent = this.hub.agent;
    if (!agent || this.closed) return false;
    try {
      agent.conn.send(JSON.stringify({ type: 'ws-send', openId: this.openId, data: String(data) }));
      return true;
    } catch (_) {
      this._closed({ code: 1006, reason: 'agent_error' });
      return false;
    }
  }

  close(code = 1000, reason = '') {
    const agent = this.hub.agent;
    if (agent && !this.closed) {
      try { agent.conn.send(JSON.stringify({ type: 'ws-close', openId: this.openId, code })); } catch (_) { /* 무시 */ }
    }
    this._closed({ code, reason });
  }

  onMessage(cb) { this.messageCb = cb; return this; }

  onClose(cb) { this.closeCb = cb; return this; }
}

class HomeAgentHub extends EventEmitter {
  constructor({
    token = '', log = () => {}, now = () => Date.now(),
    requestTimeoutMs = 8000, openTimeoutMs = 8000,
    heartbeatMs = 25000, staleMs = 90000, setIntervalFn = setInterval, clearIntervalFn = clearInterval,
  } = {}) {
    super();
    this.token = String(token || '').trim();
    this.log = log;
    this.now = now;
    this.requestTimeoutMs = requestTimeoutMs;
    this.openTimeoutMs = openTimeoutMs;
    this.heartbeatMs = heartbeatMs;
    this.staleMs = staleMs;
    this.setIntervalFn = setIntervalFn;
    this.clearIntervalFn = clearIntervalFn;
    this.agent = null;
    this.seq = 0;
    this.pending = new Map();
    this.proxies = new Map();
    this.heartbeatTimer = null;
    this.connections = 0; // 지금까지 붙은 횟수(테스트·진단용)
  }

  get configured() { return Boolean(this.token); }

  authorize(req) {
    if (!this.token) return false;
    return sameToken(readToken(req), this.token);
  }

  // HTTP 업그레이드 처리. 성공하면 연결, 실패하면 null(이미 거절 응답을 썼다).
  handleUpgrade(req, socket, head) {
    if (!this.token) {
      this.log('  집 PC 터널 거절: STAYOPS_HOME_AGENT_TOKEN 이 설정되지 않았습니다.');
      ws.reject(socket, 503, 'home agent token is not configured');
      return null;
    }
    if (!this.authorize(req)) {
      this.log('  집 PC 터널 거절: 토큰이 맞지 않습니다.');
      ws.reject(socket, 401, 'unauthorized');
      return null;
    }
    const conn = ws.accept(req, socket, head, { protocols: [AGENT_PROTOCOL] });
    if (!conn) return null;
    this._bindAgent(conn, req);
    return conn;
  }

  _bindAgent(conn, req) {
    // 같은 집 PC 가 다시 붙으면(재시작·중복 실행) 예전 연결은 정리한다.
    const previous = this.agent;
    this.seq += 1;
    const agent = {
      id: this.seq,
      conn,
      connectedAt: this.now(),
      lastSeenAt: this.now(),
      hostname: null, platform: null, chromePort: null, version: null, hello: false,
      remoteAddress: (req && req.socket && req.socket.remoteAddress) || null,
      protocol: conn.protocol || null,
    };
    this.agent = agent;
    this.connections += 1;
    if (previous) {
      this._failPending('replaced');
      this._closeProxies({ code: 1000, reason: 'agent_replaced' });
      try { previous.conn.close(1000, 'replaced'); } catch (_) { /* 무시 */ }
    }
    conn.on('message', (msg) => this._onMessage(agent, msg && msg.data));
    conn.on('close', () => {
      if (this.agent !== agent) return;
      this.agent = null;
      this._failPending('agent_closed');
      this._closeProxies({ code: 1006, reason: 'agent_closed' });
      this.log('  집 PC 연결이 끊겼습니다.');
      this.emit('change', { connected: false, reason: 'agent_closed' });
    });
    conn.on('pong', () => { agent.lastSeenAt = this.now(); });
    try {
      conn.send(JSON.stringify({ type: 'hello-ack', serverTime: new Date(this.now()).toISOString(), heartbeatMs: this.heartbeatMs }));
    } catch (_) { /* 무시 */ }
    this._ensureHeartbeat();
    this.log(`  집 PC 가 연결되었습니다 (id ${agent.id}, ${agent.remoteAddress || '?'}).`);
    this.emit('change', { connected: true, agentId: agent.id });
  }

  _ensureHeartbeat() {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = this.setIntervalFn(() => this._beat(), this.heartbeatMs);
    if (this.heartbeatTimer && this.heartbeatTimer.unref) this.heartbeatTimer.unref();
  }

  _beat() {
    const agent = this.agent;
    if (!agent) {
      if (this.heartbeatTimer) { this.clearIntervalFn(this.heartbeatTimer); this.heartbeatTimer = null; }
      return;
    }
    if (this.now() - agent.lastSeenAt > this.staleMs) {
      this.log('  집 PC 가 오랫동안 응답이 없어 연결을 닫습니다.');
      try { agent.conn.close(1001, 'stale'); } catch (_) { /* 무시 */ }
      return;
    }
    try { agent.conn.ping('stayops'); } catch (_) { /* 무시 */ }
    // 응용 계층 핑도 보낸다 — 집 PC 에이전트는 '메시지'가 와야 연결이 살아 있다고 본다
    //  (웹소켓 프로토콜 ping 은 undici WebSocket 이 자동으로 pong 만 하고 메시지로 안 보인다).
    try { agent.conn.send(JSON.stringify({ type: 'ping', at: this.now() })); } catch (_) { /* 무시 */ }
  }

  _onMessage(agent, msg) {
    if (this.agent !== agent || !msg || typeof msg !== 'object') return;
    agent.lastSeenAt = this.now();
    switch (msg.type) {
      case 'hello': {
        agent.hostname = msg.hostname ? String(msg.hostname).slice(0, 80) : null;
        agent.platform = msg.platform ? String(msg.platform).slice(0, 60) : null;
        agent.chromePort = Number(msg.chromePort) || null;
        agent.version = msg.version ? String(msg.version).slice(0, 40) : null;
        agent.hello = true;
        this.emit('change', this.status());
        break;
      }
      case 'pong':
        break;
      case 'http-res': {
        const job = this.pending.get(msg.id);
        if (!job) break;
        clearTimeout(job.timer);
        this.pending.delete(msg.id);
        job.resolve({ status: Number(msg.status) || 502, body: msg.body == null ? '' : String(msg.body) });
        break;
      }
      case 'ws-opened': {
        const job = this.pending.get(msg.id);
        if (!job) break;
        clearTimeout(job.timer);
        this.pending.delete(msg.id);
        const proxy = (msg.openId && this.proxies.get(String(msg.openId))) || null;
        if (!proxy) { job.reject(new Error('중계 연결을 찾지 못했습니다.')); break; }
        job.resolve(proxy);
        break;
      }
      case 'ws-error': {
        const job = this.pending.get(msg.id);
        if (!job) break;
        clearTimeout(job.timer);
        this.pending.delete(msg.id);
        if (msg.openId) this.proxies.delete(String(msg.openId));
        job.reject(new Error(msg.error ? String(msg.error).slice(0, 200) : '집 PC 가 DevTools 연결을 열지 못했습니다.'));
        break;
      }
      case 'ws-message': {
        const proxy = this.proxies.get(String(msg.openId || ''));
        if (proxy) proxy._deliver(msg.data == null ? '' : msg.data);
        break;
      }
      case 'ws-closed': {
        const proxy = this.proxies.get(String(msg.openId || ''));
        if (proxy) proxy._closed({ code: Number(msg.code) || 1000, reason: 'agent' });
        break;
      }
      default:
        break;
    }
  }

  _failPending(reason) {
    for (const [id, job] of [...this.pending.entries()]) {
      clearTimeout(job.timer);
      this.pending.delete(id);
      try { job.reject(new Error(`집 PC 연결이 끝났습니다(${reason}).`)); } catch (_) { /* 무시 */ }
    }
  }

  _closeProxies(info) {
    for (const proxy of [...this.proxies.values()]) {
      try { proxy._closed(info); } catch (_) { /* 무시 */ }
    }
  }

  status() {
    const agent = this.agent;
    return {
      ok: true,
      connected: Boolean(agent),
      tokenConfigured: Boolean(this.token),
      connectedAt: agent ? new Date(agent.connectedAt).toISOString() : null,
      lastSeenAt: agent ? new Date(agent.lastSeenAt).toISOString() : null,
      agent: agent ? {
        id: agent.id,
        hostname: agent.hostname,
        platform: agent.platform,
        chromePort: agent.chromePort,
        version: agent.version,
        hello: agent.hello,
        remoteAddress: agent.remoteAddress,
        protocol: agent.protocol,
      } : null,
      connections: this.connections,
      pendingRequests: this.pending.size,
      openProxies: this.proxies.size,
    };
  }

  // 집 PC 크롬의 /json/version · /json/list 를 읽는다. 반환 { status, body }.
  requestHttp(path, { timeoutMs = this.requestTimeoutMs } = {}) {
    const agent = this.agent;
    if (!agent) return Promise.reject(new Error('집 PC 가 연결되어 있지 않습니다.'));
    if (!ALLOWED_HTTP.has(path)) return Promise.reject(new Error(`집 PC 에서 허용하지 않는 경로입니다: ${path}`));
    const id = this.seq += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('집 PC 응답이 없습니다(시간 초과).'));
      }, timeoutMs);
      if (timer.unref) timer.unref();
      this.pending.set(id, { resolve, reject, timer, type: 'http' });
      try {
        agent.conn.send(JSON.stringify({ type: 'http', id, method: 'GET', path }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  // 집 PC 크롬의 DevTools WebSocket 하나를 중계한다.
  async openProxy(path, { timeoutMs = this.openTimeoutMs } = {}) {
    const agent = this.agent;
    if (!agent) throw new Error('집 PC 가 연결되어 있지 않습니다.');
    if (!String(path || '').startsWith(DEVTOOLS_PREFIX)) throw new Error(`중계할 수 없는 경로입니다: ${path}`);
    const id = this.seq += 1;
    const openId = `ws${id}`;
    const proxy = new ProxyConnection(this, { openId, path });
    this.proxies.set(openId, proxy);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.proxies.delete(openId);
        reject(new Error('집 PC 가 DevTools 연결을 열지 못했습니다(시간 초과).'));
      }, timeoutMs);
      if (timer.unref) timer.unref();
      this.pending.set(id, { resolve, reject, timer, type: 'ws' });
      try {
        agent.conn.send(JSON.stringify({ type: 'ws-open', id, openId, path }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        this.proxies.delete(openId);
        reject(err);
      }
    });
  }

  // 진단·테스트: 지금 연결을 서버 쪽에서 끊는다(에이전트는 스스로 다시 붙는다).
  drop(reason = 'drop') {
    const agent = this.agent;
    if (!agent) return false;
    try { agent.conn.close(1001, reason); } catch (_) { /* 무시 */ }
    return true;
  }

  close() {
    if (this.heartbeatTimer) { this.clearIntervalFn(this.heartbeatTimer); this.heartbeatTimer = null; }
    this._failPending('hub_closed');
    this._closeProxies({ code: 1001, reason: 'hub_closed' });
    const agent = this.agent;
    this.agent = null;
    if (agent) { try { agent.conn.close(1001, 'hub_closed'); } catch (_) { /* 무시 */ } }
  }
}

function createHub(options = {}) { return new HomeAgentHub(options); }

module.exports = {
  createHub, HomeAgentHub, ProxyConnection, readToken, sameToken,
  AGENT_PROTOCOL, TOKEN_PROTOCOL_PREFIX, ALLOWED_HTTP, DEVTOOLS_PREFIX,
};
