// StayOps — 프런트 PC '객실 화면 보기' 역터널 허브.
//
// 그림
//   [프런트 PC]  1번 창(SMP 객실 현황판)  2번 창(JWC CMS 6-3F CCTV)
//                     │  HaemilViewer.exe (Windows 단일 실행 파일)
//                     │  아웃바운드 WSS 한 줄 (프런트 PC → 서버, 공유기·방화벽 통과)
//                     ▼
//   [StayOps 서버]  /api/front-viewer/ws  →  이 허브  →  /front-viewer/ · /cctv/bright/ 화면
//                     ├─ GET  /api/front-viewer/status          (연결 여부·창 제목·해상도·프레임 시각·시청 상태)
//                     ├─ GET  /api/front-viewer/stream/<slot>   (MJPEG 실시간 화면)
//                     ├─ GET  /api/front-viewer/frame/<slot>.jpg (한 장 스냅숏)
//                     ├─ POST /api/front-viewer/watch            (2번 창 온디맨드 송출 start/stop)
//                     └─ POST /api/front-viewer/control         (1번 창에만 터치·클릭 — 2번 창은 403)
//
// 원칙
//  · 토큰(STAYOPS_FRONT_VIEWER_TOKEN)이 없으면 터널을 **열지 않는다**(공개 중계가 되면 안 된다).
//  · 프런트 PC 는 아웃바운드만 연다 — 프런트 PC 에 들어오는 포트를 새로 열지 않는다.
//  · 2번 창(밝히는 CCTV)은 **읽기 전용**이다. 허브 자체가 2번 창 제어를 거부한다(화면·API 둘 다).
//  · 2번 창은 **온디맨드** — 보는 사람이 없을 때는 프런트 PC 가 프레임을 찍지 않는다(평소 0fps).
//  · 외부 npm 의존성 0개 — lib/home-agent/ws.js 의 RFC6455 서버 유틸을 그대로 재사용한다.
'use strict';
const crypto = require('crypto');
const { EventEmitter } = require('events');
const ws = require('../home-agent/ws');

const AGENT_PROTOCOL = 'stayops-front-viewer-v1';
const TOKEN_PROTOCOL_PREFIX = 'stayops-token-';

// 두 개의 창(슬롯). 1번 창만 손으로 만질 수 있다.
const SLOTS = {
  smp: {
    id: 'smp', n: 1, label: '1번 창 · 객실 화면(SMP)', short: '객실 화면',
    interactive: true, path: '/front-viewer/',
    note: '객실 현황판을 보면서 그대로 터치·클릭할 수 있습니다.',
  },
  cctv: {
    id: 'cctv', n: 2, label: '2번 창 · 밝히는 CCTV(6-3F)', short: '밝히는 CCTV',
    interactive: false, path: '/cctv/bright/',
    // 온디맨드 — 보는 사람이 있을 때만 프런트 PC 가 이 창을 찍는다(평소 0fps).
    onDemand: true,
    note: '보기 전용입니다 — 이 창에는 터치·클릭을 보내지 않습니다.',
  },
};
const SLOT_IDS = ['smp', 'cctv'];

// 허용하는 제어 동작 — 화면(public/front-viewer/index.html)이 보내는 것만 통과시킨다.
const CONTROL_ACTIONS = {
  click: ['x', 'y'],
  dblclick: ['x', 'y'],
  move: ['x', 'y'],
  down: ['x', 'y'],
  up: ['x', 'y'],
  scroll: ['x', 'y', 'dy', 'dx'],
  key: ['key'],
  text: ['text'],
  hold: ['x', 'y', 'ms'],
};

const DEFAULT_MAX_FRAME_BYTES = 3 * 1024 * 1024;
// base64 는 원본의 약 4/3 이다 — 문자열 길이 제한은 그만큼 넉넉히.
const DEFAULT_MAX_FRAME_CHARS = Math.ceil((DEFAULT_MAX_FRAME_BYTES * 4) / 3) + 1024;

function sameToken(a, b) {
  const x = Buffer.from(String(a == null ? '' : a));
  const y = Buffer.from(String(b == null ? '' : b));
  if (!x.length || x.length !== y.length) return false;
  try { return crypto.timingSafeEqual(x, y); } catch (_) { return false; }
}

// 토큰을 받는 네 가지 길 — Windows 실행 파일에서 헤더를 못 넣어도 되게.
//  ① Authorization: Bearer <token>  ② x-stayops-front-viewer-token: <token>
//  ③ ?token=<token>                ④ Sec-WebSocket-Protocol: stayops-front-viewer-v1, stayops-token-<token>
function readToken(req) {
  if (!req || !req.headers) return '';
  const auth = String(req.headers.authorization || '');
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (m) return m[1].trim();
  const header = req.headers['x-stayops-front-viewer-token'];
  if (header) return String(header).trim();
  try {
    const u = new URL(req.url || '/api/front-viewer/ws', 'http://localhost');
    const q = u.searchParams.get('token');
    if (q) return String(q).trim();
  } catch (_) { /* 이상한 URL 은 무시 */ }
  for (const p of ws.parseProtocols(req.headers['sec-websocket-protocol'])) {
    if (p.startsWith(TOKEN_PROTOCOL_PREFIX)) return p.slice(TOKEN_PROTOCOL_PREFIX.length).trim();
  }
  return '';
}

// 창 제목을 화면에 그대로 쓰지 않고 다듬는다(제어문자·과한 길이 제거).
function cleanText(value, max = 200) {
  const s = String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : '';
}

function kstHms(ms) {
  if (!ms) return null;
  try {
    return new Date(ms + 9 * 3600 * 1000).toISOString().slice(11, 19);
  } catch (_) {
    return null;
  }
}

function emptySlot(id) {
  return {
    id,
    selected: false,
    note: null,
    title: null,
    url: null,
    width: null,
    height: null,
    at: null,          // 서버가 프레임을 받은 시각(ms) — live 판정 기준
    clientAt: null,    // 프런트 PC 가 보낸 원래 시각(ms) — 참고용(시계 오차 진단)
    bytes: 0,
    seq: 0,
    frames: 0,
    jpeg: null,
    window: null,
    stamps: [],
  };
}

class FrontViewerHub extends EventEmitter {
  constructor({
    token = '', log = () => {}, now = () => Date.now(),
    heartbeatMs = 20000, staleMs = 70000,
    maxFrameBytes = DEFAULT_MAX_FRAME_BYTES,
    maxFrameChars = 0,
    staleFrameMs = 8000,
    // 온디맨드(2번 창) — 시청자가 0명이 된 뒤 이만큼 기다렸다가도 0명이면 송출을 멈춘다.
    watchGraceMs = 7000,
    setIntervalFn = setInterval, clearIntervalFn = clearInterval,
    setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout,
  } = {}) {
    super();
    this.token = String(token || '').trim();
    this.log = log;
    this.now = now;
    this.heartbeatMs = heartbeatMs;
    this.staleMs = staleMs;
    this.maxFrameBytes = Math.max(64 * 1024, Number(maxFrameBytes) || DEFAULT_MAX_FRAME_BYTES);
    this.maxFrameChars = Number(maxFrameChars) > 0 ? Number(maxFrameChars) : DEFAULT_MAX_FRAME_CHARS;
    this.staleFrameMs = staleFrameMs;
    this.watchGraceMs = Math.max(200, Number(watchGraceMs) || 7000);
    this.setIntervalFn = setIntervalFn;
    this.clearIntervalFn = clearIntervalFn;
    this.setTimeoutFn = setTimeoutFn;
    this.clearTimeoutFn = clearTimeoutFn;
    this.agent = null;
    this.seq = 0;
    this.heartbeatTimer = null;
    this.connections = 0;
    this.rejectedFrames = 0;
    this.slots = {};
    this.watches = {};
    for (const id of SLOT_IDS) {
      this.slots[id] = emptySlot(id);
      // 온디맨드 슬롯(2번 창)만 시청자 수를 센다 — 1번 창은 늘 흐른다.
      if (SLOTS[id].onDemand) this.watches[id] = { id, streams: 0, active: false, since: null, timer: null };
    }
  }

  get configured() { return Boolean(this.token); }

  authorize(req) {
    if (!this.token) return false;
    return sameToken(readToken(req), this.token);
  }

  // HTTP 업그레이드 처리. 성공하면 연결, 실패하면 null(이미 거절 응답을 썼다).
  handleUpgrade(req, socket, head) {
    if (!this.token) {
      this.log('  프런트 PC 뷰어 거절: STAYOPS_FRONT_VIEWER_TOKEN 이 설정되지 않았습니다.');
      ws.reject(socket, 503, 'front viewer token is not configured');
      return null;
    }
    if (!this.authorize(req)) {
      this.log('  프런트 PC 뷰어 거절: 토큰이 맞지 않습니다.');
      ws.reject(socket, 401, 'unauthorized');
      return null;
    }
    const conn = ws.accept(req, socket, head, { protocols: [AGENT_PROTOCOL] });
    if (!conn) return null;
    this._bindAgent(conn, req);
    return conn;
  }

  _bindAgent(conn, req) {
    const previous = this.agent;
    this.seq += 1;
    const agent = {
      id: this.seq,
      conn,
      connectedAt: this.now(),
      lastSeenAt: this.now(),
      hostname: null, platform: null, version: null, hello: false,
      remoteAddress: (req && req.socket && req.socket.remoteAddress) || null,
      protocol: conn.protocol || null,
    };
    this.agent = agent;
    this.connections += 1;
    if (previous) {
      try { previous.conn.close(1000, 'replaced'); } catch (_) { /* 무시 */ }
    }
    conn.on('message', (msg) => this._onMessage(agent, msg && msg.data));
    conn.on('close', () => {
      if (this.agent !== agent) return;
      this.agent = null;
      for (const id of SLOT_IDS) {
        // 창 정보는 남기되 '실시간'은 끝났다 — 화면은 대기 안내로 바뀐다.
        this.slots[id].jpeg = null;
      }
      // PC 가 사라졌으니 시청 상태도 초기화한다(다시 붙을 때 _syncWatch 가 다시 내려 준다).
      for (const id of Object.keys(this.watches)) {
        const w = this.watches[id];
        if (w.timer) { this.clearTimeoutFn(w.timer); w.timer = null; }
        w.active = false;
        w.since = null;
      }
      this.log('  프런트 PC 뷰어 연결이 끊겼습니다.');
      this.emit('change', { connected: false, reason: 'agent_closed' });
    });
    conn.on('pong', () => { agent.lastSeenAt = this.now(); });
    try {
      conn.send(JSON.stringify({ type: 'hello-ack', serverTime: new Date(this.now()).toISOString(), heartbeatMs: this.heartbeatMs, slots: SLOT_IDS }));
    } catch (_) { /* 무시 */ }
    // 새로 붙은 PC 는 모든 창을 대기 상태로 시작한다 — 지금 시청 중인 온디맨드 창만 켠다.
    this._syncWatch(agent);
    this._ensureHeartbeat();
    this.log(`  프런트 PC 뷰어가 연결되었습니다 (id ${agent.id}, ${agent.remoteAddress || '?'}).`);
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
      this.log('  프런트 PC 뷰어가 오랫동안 응답이 없어 연결을 닫습니다.');
      try { agent.conn.close(1001, 'stale'); } catch (_) { /* 무시 */ }
      return;
    }
    try { agent.conn.ping('stayops'); } catch (_) { /* 무시 */ }
    // 응용 계층 핑 — 실행 파일은 '메시지'가 와야 연결이 살아 있다고 본다.
    try { agent.conn.send(JSON.stringify({ type: 'ping', at: this.now() })); } catch (_) { /* 무시 */ }
  }

  _onMessage(agent, msg) {
    if (this.agent !== agent || !msg || typeof msg !== 'object') return;
    agent.lastSeenAt = this.now();
    switch (msg.type) {
      case 'hello': {
        agent.hostname = cleanText(msg.hostname, 80) || null;
        agent.platform = cleanText(msg.platform, 60) || null;
        agent.version = cleanText(msg.version, 40) || null;
        agent.hello = true;
        this.emit('change', { connected: true, reason: 'hello' });
        break;
      }
      case 'pong':
        break;
      case 'slot': {
        // 창 선택 상태 — 프레임이 아직 없어도 '어떤 창을 잡았는지'를 화면에 보여 준다.
        const s = this.slots[String(msg.slot || '')];
        if (!s) break;
        s.selected = msg.selected !== false;
        s.note = cleanText(msg.note, 200) || null;
        s.title = cleanText(msg.title, 200) || null;
        s.url = cleanText(msg.url, 300) || null;
        if (msg.width) s.width = Number(msg.width) || s.width;
        if (msg.height) s.height = Number(msg.height) || s.height;
        if (msg.window && typeof msg.window === 'object') {
          s.window = {
            hwnd: msg.window.hwnd == null ? null : String(msg.window.hwnd),
            pid: Number(msg.window.pid) || null,
            process: cleanText(msg.window.process, 60) || null,
          };
        }
        this.emit('change', { connected: true, reason: 'slot', slot: s.id });
        break;
      }
      case 'frame':
        this._onFrame(agent, msg);
        break;
      case 'control-result': {
        this.emit('control-result', {
          slot: cleanText(msg.slot, 20),
          action: cleanText(msg.action, 20),
          ok: msg.ok !== false,
          error: cleanText(msg.error, 200) || null,
        });
        break;
      }
      default:
        break;
    }
  }

  _onFrame(agent, msg) {
    const id = String(msg.slot || '');
    const slot = this.slots[id];
    if (!slot) return;
    // 온디맨드 창은 시청 중일 때만 받는다 — 중단 직후 날아온 늦은 프레임을 화면에 올리지 않는다.
    const w = this.watches[id];
    if (w && !w.active) return;
    const data = typeof msg.data === 'string' ? msg.data : '';
    if (!data || data.length > this.maxFrameChars) {
      this.rejectedFrames += 1;
      return;
    }
    let jpeg;
    try {
      jpeg = Buffer.from(data, 'base64');
    } catch (_) {
      this.rejectedFrames += 1;
      return;
    }
    // JPEG 시작(FF D8)·끝(FF D9) 확인 — 깨진 데이터를 화면에 밀어 넣지 않는다.
    if (jpeg.length < 128 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[jpeg.length - 2] !== 0xff || jpeg[jpeg.length - 1] !== 0xd9) {
      this.rejectedFrames += 1;
      return;
    }
    // 프런트 PC 의 시계가 서버보다 몇 분 느리면 PC 가 보낸 at 은 과거가 되어
    // ageMs > staleFrameMs → live:false 로 오판한다. live 판정·표시 시각은
    // 항상 **서버가 실제로 받은 시각**을 쓰고, PC 가 보낸 at 은 참고용(clientAt)으로만 남긴다.
    const receivedAtMs = this.now();
    const clientAt = msg.at ? Date.parse(msg.at) : NaN;
    slot.selected = true;
    slot.jpeg = jpeg;
    slot.at = receivedAtMs;
    slot.clientAt = Number.isFinite(clientAt) ? clientAt : null;
    slot.bytes = jpeg.length;
    slot.width = Number(msg.width) || slot.width;
    slot.height = Number(msg.height) || slot.height;
    slot.title = cleanText(msg.title, 200) || slot.title;
    slot.url = cleanText(msg.url, 300) || slot.url;
    slot.note = null;
    slot.seq = Number(msg.seq) || slot.seq + 1;
    slot.frames += 1;
    slot.stamps.push(receivedAtMs);
    if (slot.stamps.length > 16) slot.stamps.shift();
    this.emit('frame', { slot: id, jpeg, meta: this.slotView(id) });
  }

  _fps(slot) {
    const stamps = slot.stamps;
    if (stamps.length < 2) return 0;
    const span = (stamps[stamps.length - 1] - stamps[0]) / 1000;
    if (span <= 0) return 0;
    return Math.round(((stamps.length - 1) / span) * 10) / 10;
  }

  // ---- 온디맨드 송출 (2번 창) -------------------------------------------------
  //  그림
  //   [화면] [▶ CCTV 보기] → POST /api/front-viewer/watch { action: 'start' }
  //                        → MJPEG 스트림 연결(/api/front-viewer/stream/cctv)
  //   [서버] 스트림 수(시청자) > 0 → 프런트 PC 로 { type:'watch', slot:'cctv', active:{true} }
  //          시청자 0명 → watchGraceMs(기본 7초) 기다렸다가도 0명이면 active:false
  //   [프런트 PC] active:true 일 때만 2번 창을 찍어 보낸다 — 평소에는 대기(0fps).
  watchInfo(id) {
    const w = this.watches[String(id || '')];
    if (!w) return null;
    return {
      slot: w.id,
      active: Boolean(w.active),
      watchers: w.streams,
      graceMs: this.watchGraceMs,
      stopping: Boolean(w.timer),
      since: w.since ? new Date(w.since).toISOString() : null,
    };
  }

  // 지금 상태(active)를 프런트 PC 에 그대로 알린다.
  _pushWatch(agent, id) {
    const w = this.watches[id];
    if (!w || !agent || !agent.conn) return false;
    try {
      return agent.conn.send(JSON.stringify({
        type: 'watch', slot: id, active: Boolean(w.active), at: new Date(this.now()).toISOString(),
      }));
    } catch (_) {
      return false;
    }
  }

  // 새 연결(또는 재연결)에 현재 시청 상태를 맞춘다 — 시청 중이면 즉시 active:true.
  _syncWatch(agent) {
    for (const id of Object.keys(this.watches)) {
      const w = this.watches[id];
      if (w.timer) { this.clearTimeoutFn(w.timer); w.timer = null; }
      w.active = w.streams > 0;
      w.since = w.active ? this.now() : null;
      this._pushWatch(agent, id);
    }
  }

  _watchOn(id, reason) {
    const w = this.watches[id];
    if (!w) return false;
    if (w.timer) { this.clearTimeoutFn(w.timer); w.timer = null; }
    if (w.active) return false;
    w.active = true;
    w.since = this.now();
    this._pushWatch(this.agent, id);
    this.log(`  2번 창(CCTV) 송출 시작 — 시청자 ${w.streams}명 (${reason}).`);
    this.emit('change', { connected: Boolean(this.agent), reason: 'watch', slot: id, active: true });
    return true;
  }

  // 시청자 0명 → 유예 뒤에도 0명이면 송출 중단.
  _scheduleWatchOff(id) {
    const w = this.watches[id];
    if (!w || w.timer || !w.active) return false;
    w.timer = this.setTimeoutFn(() => {
      w.timer = null;
      if (w.streams > 0) return;                 // 그 사이 다시 보기 시작했다
      w.active = false;
      w.since = null;
      const s = this.slots[id];
      if (s) { s.jpeg = null; s.stamps = []; s.at = null; s.bytes = 0; }
      this._pushWatch(this.agent, id);
      this.log(`  2번 창(CCTV) 송출 중단 — 시청자 0명이 ${Math.round(this.watchGraceMs / 1000)}초 넘게 유지.`);
      this.emit('change', { connected: Boolean(this.agent), reason: 'watch', slot: id, active: false });
    }, this.watchGraceMs);
    if (w.timer && w.timer.unref) w.timer.unref();
    return true;
  }

  // MJPEG 스트림이 열렸다 — 시청자 +1, 곧바로 송출 시작.
  watchStreamOpen(id) {
    const w = this.watches[String(id || '')];
    if (!w) return false;
    w.streams += 1;
    this._watchOn(w.id, '스트림 연결');
    return true;
  }

  // 스트림이 끊겼다 — 시청자 -1, 0명이면 유예 뒤 송출 중단.
  watchStreamClose(id) {
    const w = this.watches[String(id || '')];
    if (!w) return false;
    w.streams = Math.max(0, w.streams - 1);
    if (w.streams === 0) this._scheduleWatchOff(w.id);
    return true;
  }

  // 화면의 [▶ CCTV 보기] — 스트림이 붙기 전에 먼저 송출을 켠다(첫 화면이 빨리 뜬다).
  watchStart(id) {
    const w = this.watches[String(id || '')];
    if (!w) {
      return { ok: false, status: 400, code: 'not_on_demand', error: '이 창은 온디맨드 송출 대상이 아닙니다(slot: cctv).' };
    }
    this._watchOn(w.id, '시청 시작');
    // 스트림이 따라 붙지 않으면(화면이 닫히는 등) 유예 뒤 다시 끈다.
    if (w.streams === 0) this._scheduleWatchOff(w.id);
    return { ok: true, status: 200, slot: w.id, watch: this.watchInfo(w.id) };
  }

  // 화면의 [■ 그만 보기]·페이지 이탈 — 시청자가 0명이면 유예 뒤 송출 중단.
  watchStop(id) {
    const w = this.watches[String(id || '')];
    if (!w) {
      return { ok: false, status: 400, code: 'not_on_demand', error: '이 창은 온디맨드 송출 대상이 아닙니다(slot: cctv).' };
    }
    if (w.streams === 0) this._scheduleWatchOff(w.id);
    return { ok: true, status: 200, slot: w.id, watch: this.watchInfo(w.id) };
  }

  slotView(id) {
    const meta = SLOTS[id];
    const s = this.slots[id];
    if (!meta || !s) return null;
    const agent = this.agent;
    const ageMs = s.at ? Math.max(0, this.now() - s.at) : null;
    const live = Boolean(agent && s.jpeg && ageMs != null && ageMs <= this.staleFrameMs);
    return {
      id,
      slot: id,
      n: meta.n,
      label: meta.label,
      short: meta.short,
      interactive: meta.interactive,
      readOnly: !meta.interactive,
      path: meta.path,
      streamPath: `/api/front-viewer/stream/${id}`,
      framePath: `/api/front-viewer/frame/${id}.jpg`,
      live,
      selected: Boolean(s.selected),
      // 온디맨드 창(2번 창)의 현재 시청 상태 — false 면 프런트 PC 가 일부러 보내지 않는 것이다.
      onDemand: Boolean(meta.onDemand),
      watching: this.watches[id] ? Boolean(this.watches[id].active) : null,
      watchers: this.watches[id] ? this.watches[id].streams : null,
      // 창을 아직 고르지 않았으면 화면이 '창을 고르세요'를 띄운다.
      waiting: Boolean(agent) && !s.selected,
      note: s.note || (agent ? null : '프런트 PC 뷰어가 연결되어 있지 않습니다. 프런트 PC 에서 HaemilViewer.exe 를 실행해 주세요.'),
      title: s.title || null,
      url: s.url || null,
      window: s.window || null,
      width: s.width || null,
      height: s.height || null,
      at: s.at ? new Date(s.at).toISOString() : null,
      atKst: kstHms(s.at),
      clientAt: s.clientAt ? new Date(s.clientAt).toISOString() : null,
      ageMs,
      bytes: s.bytes || 0,
      seq: s.seq || 0,
      frames: s.frames || 0,
      fps: this._fps(s),
    };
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
        version: agent.version,
        hello: agent.hello,
        remoteAddress: agent.remoteAddress,
        protocol: agent.protocol,
      } : null,
      slots: {
        smp: this.slotView('smp'),
        cctv: this.slotView('cctv'),
      },
      // 2번 창은 화면을 볼 때만 송출된다 — 화면이 이 값을 보고 [▶ CCTV 보기] 를 띄운다.
      watch: this.watchInfo('cctv'),
      connections: this.connections,
      rejectedFrames: this.rejectedFrames,
      label: agent ? '프런트 화면 연결됨' : '프런트 화면 끊김',
    };
  }

  // 한 장 스냅숏(JPEG). 없으면 null.
  snapshot(id) {
    const s = this.slots[String(id || '')];
    if (!s || !s.jpeg) return null;
    return { jpeg: s.jpeg, meta: this.slotView(String(id)) };
  }

  // 1번 창으로 제어를 보낸다. 2번 창(읽기 전용)은 여기서 거부한다.
  //  반환: { ok, status, code, error, forwarded }
  control(id, payload = {}) {
    const meta = SLOTS[String(id || '')];
    if (!meta) {
      return { ok: false, status: 400, code: 'bad_slot', error: '알 수 없는 창입니다. slot 은 smp(1번 창) 또는 cctv(2번 창) 입니다.' };
    }
    if (!meta.interactive) {
      return {
        ok: false, status: 403, code: 'read_only',
        error: '2번 창(밝히는 CCTV)은 보기 전용입니다 — 터치·클릭을 보낼 수 없습니다.',
      };
    }
    const action = String(payload.action || '').trim();
    if (!CONTROL_ACTIONS[action]) {
      return { ok: false, status: 400, code: 'bad_action', error: `지원하지 않는 동작입니다: ${action || '(비어 있음)'}` };
    }
    const agent = this.agent;
    if (!agent) {
      return { ok: false, status: 409, code: 'front_viewer_offline', error: '프런트 PC 뷰어가 연결되어 있지 않습니다. 프런트 PC 에서 HaemilViewer.exe 를 실행해 주세요.' };
    }
    const out = { type: 'control', slot: meta.id, action, at: new Date(this.now()).toISOString() };
    for (const key of CONTROL_ACTIONS[action]) {
      if (key === 'x' || key === 'y') {
        const v = Number(payload[key]);
        if (!Number.isFinite(v)) {
          return { ok: false, status: 400, code: 'bad_point', error: `${key} 좌표가 필요합니다(0~1 비율).` };
        }
        out[key] = Math.min(1, Math.max(0, v));
      } else if (key === 'dy' || key === 'dx') {
        const v = Number(payload[key]);
        out[key] = Number.isFinite(v) ? Math.max(-5000, Math.min(5000, v)) : 0;
      } else if (key === 'ms') {
        const v = Number(payload[key]);
        out[key] = Number.isFinite(v) ? Math.max(0, Math.min(2000, v)) : 60;
      } else if (key === 'key') {
        const v = cleanText(payload.key, 30);
        if (!v) return { ok: false, status: 400, code: 'bad_key', error: '보낼 키 이름이 필요합니다.' };
        out.key = v;
      } else if (key === 'text') {
        const v = String(payload.text == null ? '' : payload.text).slice(0, 200);
        if (!v) return { ok: false, status: 400, code: 'bad_text', error: '보낼 글자가 필요합니다.' };
        out.text = v;
      }
    }
    try {
      const sent = agent.conn.send(JSON.stringify(out));
      if (!sent) throw new Error('write failed');
    } catch (_) {
      return { ok: false, status: 502, code: 'front_viewer_send_failed', error: '프런트 PC 로 제어를 보내지 못했습니다.' };
    }
    return { ok: true, status: 200, forwarded: true, slot: meta.id, action };
  }

  // 창을 다시 고르게 한다(프런트 PC 화면에 선택 창을 띄운다).
  requestSelect(id) {
    const meta = SLOTS[String(id || '')];
    const agent = this.agent;
    if (!meta || !agent) return false;
    try { return agent.conn.send(JSON.stringify({ type: 'select', slot: meta.id })); } catch (_) { return false; }
  }

  // 진단·테스트: 지금 연결을 서버 쪽에서 끊는다(프런트 PC 는 스스로 다시 붙는다).
  drop(reason = 'drop') {
    const agent = this.agent;
    if (!agent) return false;
    try { agent.conn.close(1001, reason); } catch (_) { /* 무시 */ }
    return true;
  }

  close() {
    if (this.heartbeatTimer) { this.clearIntervalFn(this.heartbeatTimer); this.heartbeatTimer = null; }
    for (const id of Object.keys(this.watches)) {
      const w = this.watches[id];
      if (w.timer) { this.clearTimeoutFn(w.timer); w.timer = null; }
      w.active = false;
      w.streams = 0;
    }
    const agent = this.agent;
    this.agent = null;
    if (agent) { try { agent.conn.close(1001, 'hub_closed'); } catch (_) { /* 무시 */ } }
  }
}

function createHub(options = {}) { return new FrontViewerHub(options); }

module.exports = {
  createHub, FrontViewerHub, readToken, sameToken, kstHms, cleanText,
  AGENT_PROTOCOL, TOKEN_PROTOCOL_PREFIX, SLOT_IDS, SLOTS, CONTROL_ACTIONS,
  DEFAULT_MAX_FRAME_BYTES,
};
