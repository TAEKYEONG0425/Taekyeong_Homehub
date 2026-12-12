// StayOps — '직접 로그인' 자동 입력 보완(2026-12-12 PR #116 후속) 테스트.
//
// 실서버 실측에서 확인된 세 가지를 실제 프로토콜(WebSocket)로 검증한다.
//  ① 12초 예산 초과가 'CDP 실패'로 오해되던 문제 → 예산 기본 20초·넘기면 status:'timeout'
//  ② cdp.attach 로 붙은 창에서 __s 가 사라져 `ReferenceError: __s is not defined` 나던 문제
//     → 새 문서마다 주입 + 없으면 재주입 후 재시도
//  ③ 사용자 화면에 영문 내부 오류문(ReferenceError·스택)이 노출되던 문제 → 한글 안내만
//
// 실제 크롬·실제 사이트는 열지 않는다. 로컬의 가짜 DevTools 서버만 쓴다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cdp = require('../lib/channels/executor/cdp');
const helpers = require('../lib/channels/executor/sites/helpers');
const pageAgent = require('../lib/channels/executor/page-agent');
const ml = require('../lib/channels/manual-login');

const LOGIN_INPUTS = [
  { index: 0, type: 'text', name: 'uid', placeholder: '아이디를 입력해주세요', ariaLabel: '', visible: true, disabled: false, readOnly: false },
  { index: 1, type: 'password', name: 'upw', placeholder: '비밀번호', ariaLabel: '', visible: true, disabled: false, readOnly: false },
];

// ---- 가짜 DevTools 서버 ------------------------------------------------------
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
    const payload = Buffer.from(b.subarray(off, off + len));
    if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
    state.buf = b.subarray(off + len);
    out.push({ opcode, text: payload.toString('utf8') });
  }
  return out;
}

// 페이지 도구(__s)를 '잃어버리는' 실제 사고를 흉내내는 DevTools 서버.
//  · evaluateResetOnFirstUse: 첫 __s 사용 스크립트에서 '페이지가 다시 그려진 것'처럼 __s 를 지우고
//    ReferenceError 를 돌려준다(실서버에서 난 바로 그 오류).
function startFlakyCdp({ inputs = LOGIN_INPUTS, evaluateResetOnFirstUse = true, alwaysMissing = false } = {}) {
  const state = { injected: false, evalCount: 0, referencedS: 0, fills: [], sent: [], resetPending: evaluateResetOnFirstUse };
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
    const buf = { buf: Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      for (const f of readFrames(buf, chunk)) {
        if (f.opcode === 8) { try { socket.end(); } catch (_) { /* 무시 */ } continue; }
        if (f.opcode !== 1) continue;
        let msg;
        try { msg = JSON.parse(f.text); } catch (_) { continue; }
        state.sent.push({ method: msg.method, params: msg.params || {} });
        let value;
        if (msg.method === 'Target.getTargets') value = { targetInfos: [{ type: 'page', targetId: 'T1', url: 'https://partner.example/login' }] };
        else if (msg.method === 'Target.attachToTarget') value = { sessionId: 'S1' };
        else if (msg.method === 'Page.addScriptToEvaluateOnNewDocument') value = { identifier: 'A1' };
        else if (msg.method === 'Runtime.evaluate') {
          const e = String(msg.params.expression);
          state.evalCount += 1;
          const missing = { result: { type: 'object' }, exceptionDetails: { text: 'Uncaught', exception: { description: 'ReferenceError: __s is not defined\n    at fillLogin (<anonymous>:3:5)' } } };
          if (e.includes('typeof window.__s')) {
            value = { result: { value: state.injected } };
          } else if (e.trim().startsWith(pageAgent.SOURCE.trim())) {
            // 페이지 도구 주입
            state.injected = true;
            value = { result: { value: true } };
          } else if (e.includes('__s')) {
            state.referencedS += 1;
            if (alwaysMissing || !state.injected) {
              value = missing;
            } else if (state.resetPending) {
              // 페이지가 다시 그려져 페이지 도구가 사라진 순간 — 실제 사고와 같은 조건.
              state.resetPending = false;
              state.injected = false;
              value = missing;
            } else if (e.includes("document.querySelectorAll('input')") && e.includes('readOnly:')) {
              value = { result: { value: inputs } };
            } else if (e.includes('__s.setValue(idEl')) {
              const id = JSON.parse(/__s\.setValue\(idEl, (".*?")/.exec(e)[1]);
              const pw = JSON.parse(/__s\.setValue\(pwEl, (".*?")/.exec(e)[1]);
              state.fills.push({ id, pwLength: String(pw).length });
              value = { result: { value: { idValue: id, idName: 'uid', idPlaceholder: '아이디를 입력해주세요', pwLength: String(pw).length } } };
            } else {
              value = { result: { value: true } };
            }
          } else if (e === 'document.readyState') {
            value = { result: { value: 'complete' } };
          } else {
            value = { result: { value: true } };
          }
        } else value = {};
        try { socket.write(wsFrame(JSON.stringify({ id: msg.id, result: value }))); } catch (_) { /* 닫힘 */ }
      }
    });
    socket.on('error', () => { /* 무시 */ });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      state,
      close: () => new Promise((done) => {
        for (const s of sockets) { try { s.destroy(); } catch (_) { /* 무시 */ } }
        server.close(() => done());
      }),
    }));
  });
}

// ---- ② __s 재주입 ------------------------------------------------------------
test('자동 입력 보완: cdp.attach 는 새 문서마다 __s 를 넣고, 페이지가 다시 그려져 빠지면 재주입해 채운다', async () => {
  const mock = await startFlakyCdp({ evaluateResetOnFirstUse: true });
  try {
    const page = await cdp.attach({ port: mock.port, connectTimeoutMs: 3000 });
    // 붙는 순간 '앞으로 열리는 모든 문서'에 페이지 도구를 넣어 둔다(새 문서에 자동 주입).
    const methods = mock.state.sent.map((m) => m.method);
    assert.ok(methods.includes('Page.addScriptToEvaluateOnNewDocument'), `새 문서 주입이 없다: ${methods.join(',')}`);
    assert.equal(mock.state.injected, true, '붙을 때 지금 문서에도 넣는다');

    // 첫 __s 사용에서 페이지가 다시 그려진 것처럼 __s 가 사라진다 → 재주입 후 성공해야 한다.
    const r = await ml.autofillLogin(page, { loginId: 'haemil-id', password: 'pw-reset-31' });
    assert.equal(r.status, 'filled', JSON.stringify(r));
    assert.equal(mock.state.fills.length, 1);
    assert.equal(mock.state.fills[0].id, 'haemil-id');
    assert.equal(mock.state.fills[0].pwLength, 'pw-reset-31'.length);
    assert.ok(mock.state.referencedS >= 2, '한 번 실패하고 다시 시도해야 한다');
    await page.detach();
  } finally {
    await mock.close();
  }
});

test('자동 입력 보완: fillLogin 은 __s 가 없어도(ReferenceError) 스스로 넣고 다시 시도한다', async () => {
  const mock = await startFlakyCdp({ evaluateResetOnFirstUse: false });
  try {
    const page = await cdp.attach({ port: mock.port, connectTimeoutMs: 3000, injectAgent: false });
    // attach 가 넣지 않게 한 상태 — 페이지 도구가 없는 화면(예전 cdp.attach 경로)과 같은 조건.
    mock.state.injected = false;
    const r = await helpers.fillLogin(page, { loginId: 'haemil-id', password: 'pw-2' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(mock.state.fills.length, 1);
    await page.detach();
  } finally {
    await mock.close();
  }
});

// ---- ① 예산 -----------------------------------------------------------------
function fakePage({ inputs = LOGIN_INPUTS, readyState = 'complete' } = {}) {
  const state = { idValue: '', pwLength: 0, detached: 0, evals: 0, injected: true };
  return {
    state,
    async eval(expr) {
      state.evals += 1;
      if (expr === 'document.readyState') return readyState;
      if (expr.includes('typeof window.__s')) return state.injected;
      if (expr.trim().startsWith(pageAgent.SOURCE.trim())) { state.injected = true; return true; }
      if (expr.includes("document.querySelectorAll('input')") && expr.includes('readOnly:')) return inputs;
      if (expr.includes('__s.setValue(idEl')) {
        const id = JSON.parse(/__s\.setValue\(idEl, (".*?")/.exec(expr)[1]);
        const pw = JSON.parse(/__s\.setValue\(pwEl, (".*?")/.exec(expr)[1]);
        state.idValue = id;
        state.pwLength = String(pw).length;
        return { idValue: id, idName: 'uid', idPlaceholder: '아이디', pwLength: state.pwLength };
      }
      return true;
    },
    async detach() { state.detached += 1; },
  };
}

function managerWith({ connect, page, creds = { nol: { loginId: 'haemil-id', password: 'pw-x1' } }, extra = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-fix-'));
  if (creds) fs.writeFileSync(path.join(dir, 'channel-secrets.json'), JSON.stringify(creds));
  const fake = ml.createFakeSpawn({});
  const logs = [];
  const manager = ml.createManager({
    spawn: fake, dataDir: dir, probeMs: 5, lockWaitMs: 20, stopWaitMs: 200,
    xauthority: '', sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    log: (m) => logs.push(String(m)),
    autofillReadyWaitMs: 0, autofillFieldWaitMs: 40,
    connect: connect || (async () => page || fakePage()),
    ...extra,
  });
  return { dir, fake, manager, logs };
}

test('자동 입력 보완: 기본 예산은 20초(12초 오탐 방지) — 조금 느린 연결도 filled 로 끝난다', async () => {
  const page = fakePage();
  const { manager } = managerWith({
    page,
    // DevTools 가 늦게 뜨는 상황(연결 600ms) — 예전 기본 예산(12초)에서는 여유가 없었다.
    connect: async () => { await new Promise((r) => setTimeout(r, 600)); return page; },
  });
  const started = Date.now();
  const r = await manager.start({ channelId: 'nol' });
  assert.equal(r.autofill, 'filled', JSON.stringify(r));
  assert.equal(page.state.idValue, 'haemil-id');
  assert.ok(Date.now() - started >= 500);
  assert.equal(r.autofillNote, ml.AUTOFILL_NOTE.filled);
});

test('자동 입력 보완: 예산을 넘기면 cdp_unavailable 이 아니라 timeout + 한글 안내로 알린다', async () => {
  const { manager } = managerWith({
    connect: () => new Promise(() => {}),  // 영원히 안 끝나는 연결
    extra: { autofillBudgetMs: 250 },
  });
  const started = Date.now();
  const r = await manager.start({ channelId: 'nol' });
  assert.equal(r.ok, true, '자동 입력이 늦어도 창은 열린다');
  assert.equal(r.autofill, 'timeout', JSON.stringify(r));
  assert.equal(r.autofillNote, ml.AUTOFILL_NOTE.timeout);
  assert.match(r.autofillNote, /직접 입력/);
  assert.ok(Date.now() - started < 3000, `예산을 넘겨 너무 늦다: ${Date.now() - started}ms`);
  assert.equal(manager.status().active, true);
});

// ---- ③ 영문 내부 오류문 마스킹 ------------------------------------------------
test('자동 입력 보완: CDP 연결 오류의 영문 스택은 화면·응답에 나오지 않는다', async () => {
  const password = 'pw-leak-7777';
  const { manager, logs } = managerWith({
    creds: { naver: { loginId: 'haemil-id', password } },
    connect: async () => { throw new Error('ReferenceError: __s is not defined\n    at fillLogin (/srv/stayops/lib/channels/executor/sites/helpers.js:120:11)'); },
  });
  const r = await manager.start({ channelId: 'naver' });
  assert.equal(r.autofill, 'cdp_unavailable', JSON.stringify(r));
  const note = String(r.autofillNote || '');
  assert.equal(/(ReferenceError|__s|helpers\.js|at fillLogin|Error)/.test(note), false, `영문 내부 오류문이 샜다: ${note}`);
  assert.match(note, /[가-힣]/, '한글 안내가 있어야 한다');
  assert.equal(note.includes(password), false);
  // 진단은 서버 로그에 남는다(사장님 화면에는 안 보인다).
  assert.ok(logs.some((l) => l.includes('ReferenceError')), '서버 로그에는 원인이 남아야 한다');
  // 응답 전체에도 영문 오류문이 없어야 한다.
  assert.equal(/ReferenceError|__s is not defined/.test(JSON.stringify(r)), false);
});

test('자동 입력 보완: 페이지 오류(failed) 안내에도 영문 오류문이 없고, 재주입해도 계속 없으면 실패로 끝난다', async () => {
  const { manager } = managerWith({
    creds: { nol: { loginId: 'haemil-id', password: 'pw-3' } },
    extra: { autofillFieldWaitMs: 30 },
    connect: async () => ({
      // 계속 __s 가 없어 페이지 오류를 던지는 페이지(재주입도 안 먹히는 화면)
      async eval(expr) {
        if (expr === 'document.readyState') return 'complete';
        if (expr.includes('typeof window.__s')) return false;
        if (expr.trim().startsWith(pageAgent.SOURCE.trim())) return true;
        throw Object.assign(new Error('ReferenceError: __s is not defined'), { pageError: true });
      },
      async detach() { /* 무시 */ },
    }),
  });
  const r = await manager.start({ channelId: 'nol' });
  assert.equal(r.autofill, 'failed', JSON.stringify(r));
  assert.equal(/(ReferenceError|__s|Error)/.test(String(r.autofillNote || '')), false, r.autofillNote);
  assert.match(r.autofillNote, /직접 입력/);
});

test('자동 입력 보완: sanitizeNote — 내부 오류문·스택은 지우고 한글 안내만 남긴다', () => {
  assert.equal(
    ml.sanitizeNote('자동 입력이 되지 않아 건너뛰었습니다 (ReferenceError: __s is not defined)', '기본 안내'),
    '자동 입력이 되지 않아 건너뛰었습니다',
  );
  assert.equal(
    ml.sanitizeNote('원격 화면 연결(CDP)이 되지 않아 건너뛰었습니다 (DevTools WebSocket 오류: ECONNREFUSED)', '기본 안내'),
    '원격 화면 연결(CDP)이 되지 않아 건너뛰었습니다',
  );
  // 한글이 전혀 없으면 기본 안내로 돌아간다.
  assert.equal(ml.sanitizeNote('TypeError: Cannot read properties of undefined', '화면에서 직접 입력해 주세요.'), '화면에서 직접 입력해 주세요.');
  // 정상 한글 안내는 그대로 둔다.
  assert.equal(ml.sanitizeNote(ml.AUTOFILL_NOTE.filled, 'x'), ml.AUTOFILL_NOTE.filled);
  // 괄호 안이 한글이면 살린다.
  assert.equal(ml.sanitizeNote('자동 입력 결과(성공) 입니다', 'x'), '자동 입력 결과(성공) 입니다');
});
