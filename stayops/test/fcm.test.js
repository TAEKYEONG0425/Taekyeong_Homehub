// StayOps — 새 예약 푸시(FCM HTTP v1) 테스트.
// Node 내장만 쓴다. 실제 Firebase·구글 OAuth에는 절대 붙지 않는다:
//  · 서비스 계정은 테스트가 만든 가짜 키(로컬 RSA),
//  · 토큰 엔드포인트·FCM API 는 이 프로세스의 목 서버로 돌린다(FCM_TOKEN_URI·FCM_API_BASE).
//  · 서버는 임시 STATE_FILE·PUSH_TOKENS_FILE 로 띄운다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fcm = require('../lib/fcm');

const PORT = 3492;
const BASE = `http://127.0.0.1:${PORT}`;
const MOCK_PORT = 3493;
const MOCK_BASE = `http://127.0.0.1:${MOCK_PORT}`;
const PROJECT_ID = 'haemil-test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-fcm-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
const TOKENS_FILE = path.join(tmpDir, 'push-tokens.json');
const SA_FILE = path.join(tmpDir, 'firebase-sa.json');

// ---- 가짜 서비스 계정(RSA 키는 테스트가 만든다) ---------------------------
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

// ---- 목 Google OAuth2 + FCM 서버 ------------------------------------------
const sentMessages = [];
let tokenRequests = 0;
let unregisteredTokens = new Set();
let mockServer;
let proc;

function startMock() {
  mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/token') {
        tokenRequests += 1;
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ access_token: 'ya29.test-token', expires_in: 3600, token_type: 'Bearer' }));
      }
      if (req.method === 'POST' && req.url === `/v1/projects/${PROJECT_ID}/messages:send`) {
        const auth = req.headers.authorization || '';
        let body = {};
        try { body = JSON.parse(raw); } catch (_) { body = {}; }
        const message = body.message || {};
        if (unregisteredTokens.has(message.token)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({
            error: {
              code: 404,
              message: 'Requested entity was not found.',
              status: 'NOT_FOUND',
              details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }],
            },
          }));
        }
        sentMessages.push({ auth, message, at: Date.now() });
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ name: `projects/${PROJECT_ID}/messages/${sentMessages.length}` }));
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return new Promise((r) => mockServer.listen(MOCK_PORT, '127.0.0.1', r));
}

async function waitFor(fn, timeoutMs = 6000, stepMs = 100) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, stepMs));
  }
  return null;
}
const countMessages = () => sentMessages.length;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}

async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

// ---- 준비 -----------------------------------------------------------------
before(async () => {
  fs.writeFileSync(SA_FILE, JSON.stringify({
    type: 'service_account',
    project_id: PROJECT_ID,
    private_key_id: 'test-key-id',
    private_key: privateKey,
    client_email: `stayops-push@${PROJECT_ID}.iam.gserviceaccount.com`,
    client_id: '1234567890',
    token_uri: `${MOCK_BASE}/token`,
  }, null, 2));
  await startMock();
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      STATE_FILE,
      PUSH_TOKENS_FILE: TOKENS_FILE,
      FIREBASE_SA_PATH: SA_FILE,
      FCM_TOKEN_URI: `${MOCK_BASE}/token`,
      FCM_API_BASE: MOCK_BASE,
    },
    stdio: 'pipe',
  });
  await waitUp();
});

after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); proc = null; }
  if (mockServer) await new Promise(r => mockServer.close(r));
});

// ---- 단위: 알림 내용 --------------------------------------------------------
test('알림 문구: 숙박 예약은 날짜·박수·호실·손님·채널이 한눈에 보인다', () => {
  const msg = fcm.buildBookingMessage({
    id: 'B0001', roomId: 'R302', kind: 'stay', channel: 'agoda',
    guestName: '홍길동', checkIn: '2027-01-05', checkOut: '2027-01-07', source: 'calendar',
  }, {
    motelName: '해밀스테이',
    rooms: [{ id: 'R302', number: '302' }],
    channels: [{ id: 'agoda', name: '아고다' }],
  });
  assert.equal(msg.title, '새 예약 · 해밀스테이');
  assert.equal(msg.body, '01-05~01-07 · 2박 · 302호 · 홍길동 · 아고다');
  // 앱이 눌렀을 때 그 날짜로 이동할 수 있게 예약 id·날짜가 data 에 들어간다.
  assert.equal(msg.data.type, 'booking-created');
  assert.equal(msg.data.bookingId, 'B0001');
  assert.equal(msg.data.date, '2027-01-05');
  assert.equal(msg.data.openDate, '2027-01-05');
  assert.equal(msg.data.roomNumber, '302');
  assert.equal(msg.data.kind, 'stay');
  // FCM 은 data 값을 문자열로만 받는다.
  for (const [k, v] of Object.entries(msg.payload.data)) assert.equal(typeof v, 'string', `${k} 는 문자열`);
  assert.equal(msg.payload.notification.title, msg.title);
  assert.equal(msg.payload.android.notification.channel_id, 'haemil_booking');
  assert.equal(msg.payload.android.priority, 'HIGH');
});

test('알림 문구: 대실·미배정 예약도 구분된다', () => {
  const dayuse = fcm.buildBookingMessage({
    id: 'B0002', roomId: null, kind: 'dayuse', channel: 'naver',
    guestName: '전혜수', checkIn: '2027-01-05', checkOut: '2027-01-05',
    timeRange: { startHour: 15, endHour: 20 }, source: 'manual',
  }, { rooms: [], channels: [{ id: 'naver', name: '네이버' }] });
  assert.equal(dayuse.body, '01-05 · 대실 15:00~20:00 · 미배정 · 전혜수 · 네이버');
  assert.equal(dayuse.data.room, '미배정');
  assert.equal(dayuse.data.kind, 'dayuse');
  assert.equal(dayuse.data.sourceLabel, '수기');
});

// ---- 단위: 기기 토큰 저장소 --------------------------------------------------
test('토큰 저장: 중복 없이 쌓이고 지울 수 있으며 파일은 600', () => {
  const file = path.join(tmpDir, 'tokens-unit.json');
  const store = fcm.createTokenStore(file);
  assert.equal(store.count(), 0);
  const tokenA = 'AAAA' + 'x'.repeat(140);
  const tokenB = 'BBBB' + 'y'.repeat(140);
  assert.deepEqual(store.add(tokenA, { deviceName: '태경 폴드7' }), { added: true, token: tokenA, count: 1 });
  assert.equal(store.add(tokenA).added, false, '같은 토큰은 중복 저장하지 않는다');
  assert.equal(store.add(tokenB, { deviceName: '규리 폰' }).count, 2);
  const mode = fs.statSync(file).mode & 0o777;
  assert.equal(mode, 0o600, '기기 토큰 파일은 600 이어야 한다');
  assert.equal(store.list()[0].deviceName, '태경 폴드7');
  assert.equal(store.remove(tokenA).removed, true);
  assert.equal(store.count(), 1);
  assert.throws(() => store.add('short'), /FCM 등록 토큰/);
});

// ---- 단위: JWT 서명 · 토큰 · 발송 -------------------------------------------
test('FCM 클라이언트: RS256 JWT 로 토큰을 받고 messages:send 로 보낸다', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/token')) return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok-1', expires_in: 3600 }) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ name: 'projects/p/messages/1' }) };
  };
  const client = fcm.createClient({
    enabled: true, projectId: 'p', clientEmail: 'sa@p.iam.gserviceaccount.com',
    privateKey, tokenUri: 'http://mock/token', apiBase: 'http://mock',
  }, { fetchImpl });
  const token = await client.getAccessToken();
  assert.equal(token, 'tok-1');
  // 두 번째는 캐시에서 바로
  assert.equal(await client.getAccessToken(), 'tok-1');
  assert.equal(calls.length, 1);

  const body = new URLSearchParams(calls[0].init.body);
  const assertion = body.get('assertion');
  const [h, c, s] = assertion.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
  assert.equal(header.alg, 'RS256');
  assert.equal(claims.iss, 'sa@p.iam.gserviceaccount.com');
  assert.equal(claims.scope, fcm.SCOPE);
  assert.equal(claims.aud, 'http://mock/token');
  const ok = crypto.createVerify('RSA-SHA256').update(h + '.' + c).verify(publicKey, Buffer.from(s, 'base64url'));
  assert.equal(ok, true, 'JWT 서명이 공개키로 검증돼야 한다');

  const out = await client.sendToToken('device-token', { notification: { title: 't', body: 'b' } });
  assert.equal(out.ok, true);
  assert.equal(calls[1].url, 'http://mock/v1/projects/p/messages:send');
  assert.equal(calls[1].init.headers.Authorization, 'Bearer tok-1');
  assert.equal(JSON.parse(calls[1].init.body).message.token, 'device-token');
});

test('FCM 클라이언트: UNREGISTERED 응답은 만료 토큰으로 표시한다', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/token')) return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 't', expires_in: 3600 }) };
    return {
      ok: false, status: 404, text: async () => JSON.stringify({
        error: { status: 'NOT_FOUND', message: 'Requested entity was not found.', details: [{ errorCode: 'UNREGISTERED' }] },
      }),
    };
  };
  const client = fcm.createClient({
    enabled: true, projectId: 'p', clientEmail: 'sa@p', privateKey, tokenUri: 'http://mock/token', apiBase: 'http://mock',
  }, { fetchImpl });
  const out = await client.sendToToken('dead-token-value-1234567890', {});
  assert.equal(out.ok, false);
  assert.equal(out.invalidToken, true);
});

test('설정: 서비스 계정 파일이 없으면 꺼진 상태로 조용히 돈다', () => {
  const cfg = fcm.loadConfig({ saPath: path.join(tmpDir, 'nope.json'), env: {} });
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.reason, 'missing_sa');
  const d = fcm.describe(cfg);
  assert.equal(d.enabled, false);
  assert.equal(JSON.stringify(d).includes('private_key'), false);
});

// ---- 서버 통합 --------------------------------------------------------------
test('기기 등록 API: 토큰을 저장하고 같은 토큰은 중복 저장하지 않는다', async () => {
  const token = 'fcm_' + 'a'.repeat(150);
  const first = await api('/api/push/register', json({ token, deviceName: '태경 폴드7' }));
  assert.equal(first.status, 201);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.added, true);
  assert.equal(first.body.devices, 1);
  assert.match(first.body.token, /…/, '응답에는 토큰을 마스킹해서 준다');
  assert.equal(first.body.fcm.enabled, true);
  assert.equal(first.body.fcm.projectId, PROJECT_ID);

  const again = await api('/api/push/register', json({ token }));
  assert.equal(again.status, 200);
  assert.equal(again.body.added, false);
  assert.equal(again.body.devices, 1);

  const stored = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
  assert.equal(stored.tokens.length, 1);
  assert.equal(stored.tokens[0].token, token);

  const bad = await api('/api/push/register', json({ token: 'short' }));
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'bad_token');
});

test('수기 예약을 추가하면 새 예약 푸시가 한 번 나간다', async () => {
  const before = countMessages();
  const { status, body } = await api('/api/bookings', json({
    checkIn: '2027-02-01', checkOut: '2027-02-03', typeId: 'DLX',
    guestName: '테스트손님', channel: 'agoda', noAutoAssign: true,
  }));
  assert.equal(status, 201);
  const arrived = await waitFor(() => (countMessages() > before ? sentMessages[sentMessages.length - 1] : null));
  assert.ok(arrived, '푸시가 도착해야 한다');
  assert.equal(arrived.message.notification.title, '새 예약 · 해밀스테이');
  assert.match(arrived.message.notification.body, /02-01~02-03 · 2박 · 미배정 · 테스트손님 · 아고다/);
  assert.equal(arrived.message.data.bookingId, body.id);
  assert.equal(arrived.message.data.date, '2027-02-01');
  assert.equal(arrived.message.data.type, 'booking-created');
  assert.match(arrived.auth, /^Bearer /);
});

test('같은 캘린더 일정을 다시 가져와도 푸시는 새 예약에만 나간다', async () => {
  const events = [{ id: 'evt-push-1', title: '306디럭스-황선민(때)도', start: '2027-02-10', end: '2027-02-11' }];
  let before = countMessages();
  const first = await api('/api/import/calendar', json({ events }));
  assert.equal(first.body.imported, 1);
  const arrived = await waitFor(() => (countMessages() > before ? sentMessages[sentMessages.length - 1] : null));
  assert.ok(arrived, '캘린더 유입 예약도 푸시가 나가야 한다');
  assert.match(arrived.message.notification.body, /306호 · 황선민 · 여기어때/);

  before = countMessages();
  const again = await api('/api/import/calendar', json({ events }));
  assert.equal(again.body.imported, 0);
  await new Promise(r => setTimeout(r, 700));
  assert.equal(countMessages(), before, '중복 가져오기에는 푸시가 나가지 않는다');
});

test('예약이 아니라 수정·조회에서는 울리지 않는다', async () => {
  const list = await api('/api/bookings');
  assert.equal(list.status, 200);
  const target = list.body.find(b => b.guestName === '테스트손님');
  const before = countMessages();
  const patched = await api(`/api/bookings/${target.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guestName: '테스트손님2' }),
  });
  assert.ok([200, 201, 204].includes(patched.status), `PATCH 응답 ${patched.status}`);
  await new Promise(r => setTimeout(r, 700));
  assert.equal(countMessages(), before, '수정에는 새 예약 푸시가 나가지 않는다');
});

test('없는 기기(UNREGISTERED)는 자동으로 지운다', async () => {
  const dead = 'fcm_dead_' + 'z'.repeat(140);
  const live = 'fcm_live_' + 'y'.repeat(140);
  await api('/api/push/register', json({ token: dead, deviceName: '죽은 기기' }));
  await api('/api/push/register', json({ token: live, deviceName: '산 기기' }));
  unregisteredTokens.add(dead);

  const { status } = await api('/api/bookings', json({
    checkIn: '2027-03-01', checkOut: '2027-03-02', typeId: 'MINI',
    guestName: '정리테스트', channel: 'card', noAutoAssign: true,
  }));
  assert.equal(status, 201);

  const pruned = await waitFor(async () => {
    const st = await api('/api/push/status');
    return st.body.devices <= 2 ? st.body : null; // 처음 등록한 기기 + live
  });
  assert.ok(pruned, '만료 토큰이 정리돼 기기 수가 줄어야 한다');
  const stored = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
  assert.equal(stored.tokens.some(t => t.token === dead), false, '죽은 토큰은 저장소에서 빠진다');
  assert.equal(stored.tokens.some(t => t.token === live), true);
  unregisteredTokens.delete(dead);
});

test('상태 API·/api/status 에 푸시 상태가 보인다(비밀값 없음)', async () => {
  const push = await api('/api/push/status');
  assert.equal(push.status, 200);
  assert.equal(push.body.enabled, true);
  assert.equal(push.body.projectId, PROJECT_ID);
  assert.ok(push.body.sentTotal >= 3, '지금까지 보낸 알림 수가 쌓인다');
  assert.equal(JSON.stringify(push.body).includes('PRIVATE KEY'), false);

  const status = await api('/api/status');
  assert.equal(status.body.push.enabled, true);
  assert.equal(status.body.push.reason, null);
  assert.ok(status.body.push.devices >= 1);
});
