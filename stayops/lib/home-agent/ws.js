// StayOps — 집 PC 역터널용 아주 작은 WebSocket **서버** (Node 내장 모듈만).
//
// 왜 직접 만드나
//  · Node 22 내장 WebSocket 은 '접속하는 쪽(client)'만 있다. 집 PC 에이전트가 붙어 오는
//    쪽(서버)은 프레임을 직접 읽고 써야 한다.
//  · haemil 서버는 메모리 1GB 라서 ws/socket.io 같은 라이브러리를 올리지 않는다(RFC6455 최소 구현).
//
// 하는 일
//  · HTTP Upgrade 요청을 101 Switching Protocols 로 받아 준다(Sec-WebSocket-Accept 계산).
//  · 클라이언트가 보내는 **마스크된** 텍스트 프레임을 풀어 JSON 으로 넘긴다.
//  · 서버가 보내는 프레임은 마스크 없이 쓴다(RFC6455 5.1).
//  · ping/pong·close·연속(continuation) 프레임을 최소한으로 처리한다.
//  · 프로토콜 확장(permessage-deflate)은 쓰지 않는다 → RSV 비트가 서면 1002 로 닫는다.
'use strict';
const crypto = require('crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
// CDP 메시지는 보통 수 KB 다. 8MB 를 넘는 프레임은 받지 않는다(메모리 보호).
const MAX_MESSAGE = 8 * 1024 * 1024;

const OPCODE = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xA };

function isWebSocketUpgrade(req) {
  if (!req || !req.headers) return false;
  if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket') return false;
  return /(^|,)\s*upgrade\s*(,|$)/i.test(String(req.headers.connection || ''));
}

function acceptKey(key) {
  return crypto.createHash('sha1').update(`${String(key || '')}${GUID}`).digest('base64');
}

function parseProtocols(header) {
  return String(header || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function encodeFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload == null ? '' : payload), 'utf8');
  const len = body.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | (opcode & 0x0f); // FIN=1
  return Buffer.concat([header, body]);
}

function statusText(status) {
  const map = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 426: 'Upgrade Required', 503: 'Service Unavailable' };
  return map[Number(status)] || 'Error';
}

// 손도장(핸드셰이크) 전에 거절한다 — 이때는 아직 WebSocket 이 아니다(그냥 HTTP 응답 + 닫기).
function reject(socket, status = 401, message = 'unauthorized') {
  const body = `${String(message || 'error')}\n`;
  const head = [
    `HTTP/1.1 ${Number(status)} ${statusText(status)}`,
    'Connection: close',
    'Content-Type: text/plain; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Cache-Control: no-store',
    '',
    body,
  ].join('\r\n');
  try { socket.write(head); } catch (_) { /* 이미 닫힘 */ }
  try { socket.destroy(); } catch (_) { /* 무시 */ }
}

class WsConnection {
  constructor(socket, { protocol = null } = {}) {
    this.socket = socket;
    this.protocol = protocol;
    this.closed = false;
    this.buf = Buffer.alloc(0);
    this.fragOpcode = 0;
    this.fragments = [];
    this.listeners = { message: [], close: [], pong: [], error: [] };
    try { socket.setNoDelay(true); } catch (_) { /* 무시 */ }
    socket.on('data', (chunk) => { try { this._feed(chunk); } catch (_) { this.close(1011, 'internal'); } });
    socket.on('close', () => this._markClosed(1006, ''));
    socket.on('error', (err) => { this._emit('error', err); this._markClosed(1006, ''); });
    socket.on('end', () => this._markClosed(1000, ''));
  }

  on(event, cb) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(cb);
    return this;
  }

  _emit(event, payload) {
    for (const cb of this.listeners[event] || []) {
      try { cb(payload); } catch (_) { /* 한 리스너의 오류가 연결을 막지 않게 */ }
    }
  }

  _markClosed(code, reason) {
    if (this.closed) return;
    this.closed = true;
    this._emit('close', { code, reason });
  }

  send(text) {
    if (this.closed) return false;
    return this._write(OPCODE.text, text);
  }

  ping(payload = '') {
    if (this.closed) return false;
    return this._write(OPCODE.ping, payload);
  }

  _write(opcode, payload) {
    try {
      this.socket.write(encodeFrame(opcode, payload));
      return true;
    } catch (_) {
      this._markClosed(1006, '');
      return false;
    }
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const b = Buffer.alloc(2);
    b.writeUInt16BE(Number(code) || 1000, 0);
    this._write(OPCODE.close, Buffer.concat([b, Buffer.from(String(reason || ''), 'utf8')]));
    this._markClosed(Number(code) || 1000, String(reason || ''));
    try { this.socket.end(); } catch (_) { /* 무시 */ }
  }

  _feed(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const rsv = b[0] & 0x70;
      const opcode = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) { this.close(1009, 'too-big'); return; }
        len = Number(big);
        off = 10;
      }
      if (len > MAX_MESSAGE) { this.close(1009, 'too-big'); return; }
      let mask = null;
      if (masked) {
        if (b.length < off + 4) return;
        mask = b.subarray(off, off + 4);
        off += 4;
      }
      if (b.length < off + len) return;
      const payload = Buffer.from(b.subarray(off, off + len));
      if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
      this.buf = b.subarray(off + len);
      if (rsv) { this.close(1002, 'rsv'); return; }

      if (opcode === OPCODE.close) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        this.close(code === 1005 ? 1000 : code, reason);
        return;
      }
      if (opcode === OPCODE.ping) { this._write(OPCODE.pong, payload); continue; }
      if (opcode === OPCODE.pong) { this._emit('pong', payload); continue; }
      if (opcode === OPCODE.text || opcode === OPCODE.binary) {
        if (!fin) { this.fragments = [payload]; this.fragOpcode = opcode; continue; }
        this._message(opcode, payload);
        continue;
      }
      if (opcode === OPCODE.continuation) {
        if (!this.fragments.length) { this.close(1002, 'continuation'); return; }
        this.fragments.push(payload);
        if (!fin) continue;
        const all = Buffer.concat(this.fragments);
        const op = this.fragOpcode;
        this.fragments = [];
        this.fragOpcode = 0;
        this._message(op, all);
        continue;
      }
      this.close(1002, 'opcode');
      return;
    }
  }

  _message(opcode, payload) {
    const text = payload.toString('utf8');
    if (opcode === OPCODE.binary) {
      this._emit('message', { data: null, text, binary: true });
      return;
    }
    let data = null;
    try { data = JSON.parse(text); } catch (_) { this.close(1007, 'json'); return; }
    this._emit('message', { data, text });
  }
}

// upgrade 이벤트의 socket 을 WebSocket 연결로 바꾼다. 실패하면 null.
function accept(req, socket, head, { protocols = [], selectProtocol = null } = {}) {
  if (!isWebSocketUpgrade(req)) { reject(socket, 426, 'websocket upgrade required'); return null; }
  const key = req.headers['sec-websocket-key'];
  if (!key) { reject(socket, 400, 'missing sec-websocket-key'); return null; }
  const requested = parseProtocols(req.headers['sec-websocket-protocol']);
  let protocol = null;
  if (typeof selectProtocol === 'function') protocol = selectProtocol(requested) || null;
  else protocol = requested.find((p) => protocols.includes(p)) || null;
  const lines = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
    ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
    '',
    '',
  ].join('\r\n');
  try { socket.write(lines); } catch (_) { return null; }
  const conn = new WsConnection(socket, { protocol });
  if (head && head.length) conn._feed(head);
  return conn;
}

module.exports = {
  MAX_MESSAGE, OPCODE, isWebSocketUpgrade, acceptKey, parseProtocols, encodeFrame, accept, reject, WsConnection,
};
