// StayOps — Firebase Cloud Messaging(FCM HTTP v1) 새 예약 푸시.
//
// 왜 이 모듈인가:
//   '해밀' 안드로이드 앱(com.taekyeong.haemil)이 카톡처럼 '새 예약' 알림을 받게 한다.
//   서버(haemil)는 외부 패키지를 쓰지 않는다 — Node 표준 모듈(crypto·fetch)만으로
//   서비스 계정 JSON 으로 RS256 JWT 를 서명해 Google OAuth2 토큰을 받고,
//   FCM HTTP v1(messages:send)로 보낸다.
//
// 설정:
//   FIREBASE_SA_PATH        서비스 계정 JSON 경로 (기본 /home/ubuntu/stayops/.secrets/firebase-sa.json)
//   FCM_TOKEN_URI           OAuth2 토큰 엔드포인트 재정의(테스트용)
//   FCM_API_BASE            FCM API 베이스 재정의(테스트용, 기본 https://fcm.googleapis.com)
//   FCM_DISABLED=1          모든 설정을 무시하고 끈다(점검용)
//   비밀값(private_key 등)은 로그·API 응답에 절대 그대로 나가지 않는다(describe()는 마스킹만 준다).
//
// 기기 토큰:
//   data/push-tokens.json (state.json 옆, gitignore 된 data/ 안, chmod 600).
//   { tokens: [ { token, deviceName, platform, appVersion, createdAt, updatedAt } ] }
//   만료·UNREGISTERED 응답이 온 토큰은 저장소에서 지운다.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_SA_PATH = '/home/ubuntu/stayops/.secrets/firebase-sa.json';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const DEFAULT_API_BASE = 'https://fcm.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_TTL_MARGIN_MS = 60 * 1000; // 만료 1분 전에 새 토큰을 받는다.
const MAX_TOKENS = 50;                 // 기기(가족 폰)가 늘어도 이 정도면 충분하다.
const MIN_TOKEN_LEN = 20;
const MAX_TOKEN_LEN = 4096;

// ---- 작은 도우미 -------------------------------------------------------------
function b64url(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function maskToken(token) {
  const s = String(token || '');
  if (s.length <= 14) return s ? s.slice(0, 4) + '…' : '';
  return s.slice(0, 8) + '…' + s.slice(-4);
}

// 'YYYY-MM-DD' → 'MM-DD'
function md(ymd) {
  const s = String(ymd || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.slice(5) : s;
}

function nightsBetween(checkIn, checkOut) {
  const a = Date.parse(String(checkIn || '').slice(0, 10) + 'T00:00:00Z');
  const b = Date.parse(String(checkOut || '').slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 0;
  return Math.round((b - a) / 86400000);
}

function isUsableToken(token) {
  const s = String(token || '').trim();
  return s.length >= MIN_TOKEN_LEN && s.length <= MAX_TOKEN_LEN && !/\s/.test(s);
}

// ---- 서비스 계정 -------------------------------------------------------------
// 파일을 읽어 설정만 돌려준다. 비밀키(privateKey)는 이 객체 안에만 있고
// describe() 로 밖에 나가지 않는다.
function loadConfig(opts = {}) {
  const env = opts.env || process.env;
  const file = opts.saPath || env.FIREBASE_SA_PATH || DEFAULT_SA_PATH;
  if (String(env.FCM_DISABLED || '') === '1') {
    return { enabled: false, reason: 'disabled_by_env', path: file };
  }
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { enabled: false, reason: err && err.code === 'ENOENT' ? 'missing_sa' : 'unreadable_sa', path: file };
  }
  let sa;
  try { sa = JSON.parse(raw); } catch (_) { return { enabled: false, reason: 'bad_sa_json', path: file }; }
  const projectId = sa && sa.project_id ? String(sa.project_id) : '';
  const clientEmail = sa && sa.client_email ? String(sa.client_email) : '';
  const privateKey = sa && sa.private_key ? String(sa.private_key) : '';
  if (!projectId || !clientEmail || !privateKey) {
    return { enabled: false, reason: 'incomplete_sa', path: file, projectId: projectId || null };
  }
  return {
    enabled: true,
    source: 'service_account_file',
    path: file,
    projectId,
    clientEmail,
    privateKey,
    tokenUri: opts.tokenUri || env.FCM_TOKEN_URI || (sa.token_uri ? String(sa.token_uri) : DEFAULT_TOKEN_URI),
    apiBase: (opts.apiBase || env.FCM_API_BASE || DEFAULT_API_BASE).replace(/\/+$/, ''),
  };
}

// 밖으로 보여 줄 요약 — 비밀값 없음.
function describe(config, extra = {}) {
  const c = config || { enabled: false, reason: 'not_loaded' };
  return {
    enabled: Boolean(c.enabled),
    reason: c.enabled ? null : (c.reason || null),
    projectId: c.projectId || null,
    serviceAccount: c.path || null,
    tokenUri: c.tokenUri || DEFAULT_TOKEN_URI,
    ...extra,
  };
}

// ---- FCM 클라이언트 ----------------------------------------------------------
// fetchImpl 을 주면 테스트에서 가짜 서버로 바꿀 수 있다.
function createClient(config, deps = {}) {
  if (!config || !config.enabled) throw new Error('FCM 설정이 없습니다: ' + ((config && config.reason) || 'unknown'));
  const fetchImpl = deps.fetchImpl || ((...a) => fetch(...a));
  const now = deps.now || (() => Date.now());
  let cached = { token: null, expAt: 0 };

  async function getAccessToken() {
    const t = now();
    if (cached.token && cached.expAt - TOKEN_TTL_MARGIN_MS > t) return cached.token;
    const iat = Math.floor(t / 1000);
    const header = { alg: 'RS256', typ: 'JWT' };
    const claims = { iss: config.clientEmail, scope: SCOPE, aud: config.tokenUri, iat, exp: iat + 3600 };
    const signingInput = b64url(JSON.stringify(header)) + '.' + b64url(JSON.stringify(claims));
    const signature = crypto.createSign('RSA-SHA256').update(signingInput).sign(config.privateKey);
    const assertion = signingInput + '.' + b64url(signature);
    const res = await fetchImpl(config.tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')
        + '&assertion=' + encodeURIComponent(assertion),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* 아래에서 처리 */ }
    if (!res.ok || !json || !json.access_token) {
      const err = new Error('OAuth2 토큰 발급 실패: HTTP ' + res.status
        + (json && json.error ? ' ' + (json.error_description || json.error) : ''));
      err.code = 'token_request_failed';
      err.status = res.status;
      throw err;
    }
    const ttl = Number(json.expires_in) > 0 ? Number(json.expires_in) * 1000 : 3600 * 1000;
    cached = { token: json.access_token, expAt: t + ttl };
    return cached.token;
  }

  // 한 기기로 보낸다. FCM 이 '이 토큰은 없다'고 하면 invalidToken: true.
  async function sendToToken(token, payload) {
    const accessToken = await getAccessToken();
    const url = config.apiBase + '/v1/projects/' + encodeURIComponent(config.projectId) + '/messages:send';
    const message = { token, ...payload };
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* 아래에서 처리 */ }
    if (res.ok) {
      return { ok: true, status: res.status, messageId: (json && json.name) || null, token };
    }
    const errObj = (json && json.error) || {};
    const code = (errObj.details || []).map(d => d && d.errorCode).filter(Boolean)[0] || errObj.status || null;
    const reason = errObj.message || text.slice(0, 200) || ('HTTP ' + res.status);
    const invalidToken = code === 'UNREGISTERED' || code === 'INVALID_ARGUMENT'
      || /not a valid FCM registration token|Requested entity was not found|registration token is not/i.test(reason);
    return {
      ok: false,
      status: res.status,
      code,
      error: String(reason).slice(0, 300),
      invalidToken,
      token,
    };
  }

  // 여러 기기로 같은 알림을 보낸다. 토큰 단위 결과를 돌려준다.
  async function sendToTokens(tokens, payload) {
    const list = (tokens || []).filter(isUsableToken);
    const results = [];
    for (const token of list) {
      try {
        results.push(await sendToToken(token, payload));
      } catch (err) {
        results.push({ ok: false, status: 0, code: 'send_failed', error: err.message, invalidToken: false, token });
      }
    }
    const sent = results.filter(r => r.ok).length;
    return {
      ok: sent > 0,
      sent,
      failed: results.length - sent,
      results,
      invalidTokens: results.filter(r => r.invalidToken).map(r => r.token),
    };
  }

  return { config, getAccessToken, sendToToken, sendToTokens };
}

// ---- 기기 토큰 저장소 --------------------------------------------------------
// data/push-tokens.json — state.json 과 같은 폴더. 절대 git 에 올리지 않는다(.gitignore data/).
function createTokenStore(file) {
  const target = path.resolve(file);

  function readDoc() {
    try {
      const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
      const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.tokens) ? raw.tokens : []);
      return { tokens: list.filter(t => t && isUsableToken(t.token)) };
    } catch (_) {
      return { tokens: [] };
    }
  }

  function writeDoc(doc) {
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = target + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, target);
    try { fs.chmodSync(target, 0o600); } catch (_) { /* 무시 */ }
  }

  function list() { return readDoc().tokens; }

  function add(token, meta = {}) {
    const value = String(token || '').trim();
    if (!isUsableToken(value)) {
      const err = new Error('FCM 등록 토큰이 올바르지 않습니다.');
      err.code = 'bad_token';
      throw err;
    }
    const doc = readDoc();
    const at = new Date().toISOString();
    const found = doc.tokens.find(t => t.token === value);
    if (found) {
      found.updatedAt = at;
      if (meta.deviceName) found.deviceName = String(meta.deviceName).slice(0, 80);
      if (meta.appVersion) found.appVersion = String(meta.appVersion).slice(0, 40);
      writeDoc(doc);
      return { added: false, token: value, count: doc.tokens.length };
    }
    doc.tokens.push({
      token: value,
      deviceName: meta.deviceName ? String(meta.deviceName).slice(0, 80) : null,
      platform: meta.platform ? String(meta.platform).slice(0, 20) : 'android',
      appVersion: meta.appVersion ? String(meta.appVersion).slice(0, 40) : null,
      createdAt: at,
      updatedAt: at,
    });
    // 오래된 것부터 정리 — 가족 폰 몇 대면 넘칠 일은 없지만 파일이 무한정 커지지 않게.
    if (doc.tokens.length > MAX_TOKENS) doc.tokens = doc.tokens.slice(-MAX_TOKENS);
    writeDoc(doc);
    return { added: true, token: value, count: doc.tokens.length };
  }

  function remove(token) {
    const value = String(token || '').trim();
    const doc = readDoc();
    const before = doc.tokens.length;
    doc.tokens = doc.tokens.filter(t => t.token !== value);
    const removed = doc.tokens.length !== before;
    if (removed) writeDoc(doc);
    return { removed, count: doc.tokens.length };
  }

  function removeMany(tokens) {
    const set = new Set((tokens || []).map(t => String(t)));
    if (!set.size) return { removed: 0, count: list().length };
    const doc = readDoc();
    const before = doc.tokens.length;
    doc.tokens = doc.tokens.filter(t => !set.has(t.token));
    const removed = before - doc.tokens.length;
    if (removed) writeDoc(doc);
    return { removed, count: doc.tokens.length };
  }

  return { file: target, read: list, list, add, remove, removeMany, count: () => list().length };
}

// ---- 알림 내용 ---------------------------------------------------------------
// 제목 '새 예약 · 해밀스테이', 본문 '12-20~12-22 · 2박 · 302호 · 홍길동 · 아고다'
// data 에 예약 id·날짜를 넣어 앱이 눌렀을 때 그 날짜로 이동할 수 있게 한다.
function buildBookingMessage(booking, ctx = {}) {
  const b = booking || {};
  const motelName = ctx.motelName || '해밀스테이';
  const rooms = ctx.rooms || [];
  const channels = ctx.channels || [];
  const roomNumber = b.roomId ? ((rooms.find(r => r.id === b.roomId) || {}).number || String(b.roomId).replace(/^R/, '')) : null;
  const channel = channels.find(c => c.id === b.channel);
  const channelName = channel ? channel.name : (b.channel || '');
  const isDayuse = b.kind === 'dayuse';

  const parts = [];
  if (isDayuse) {
    parts.push(md(b.checkIn));
    const tr = b.timeRange && (b.timeRange.startHour != null)
      ? String(b.timeRange.startHour).padStart(2, '0') + ':' + String(b.timeRange.startMin || 0).padStart(2, '0')
        + '~' + String(b.timeRange.endHour != null ? b.timeRange.endHour : '').padStart(2, '0') + ':' + String(b.timeRange.endMin || 0).padStart(2, '0')
      : null;
    parts.push(tr ? '대실 ' + tr : '대실');
  } else {
    const nights = nightsBetween(b.checkIn, b.checkOut);
    parts.push(nights > 1 ? md(b.checkIn) + '~' + md(b.checkOut) : md(b.checkIn));
    if (nights > 1) parts.push(nights + '박');
  }
  parts.push(roomNumber ? roomNumber + '호' : '미배정');
  if (b.guestName) parts.push(String(b.guestName).slice(0, 24));
  if (channelName) parts.push(channelName);

  const sourceLabel = { manual: '수기', calendar: '캘린더', ics: '캘린더', mock: '샘플' }[b.source] || b.source || '';
  const title = '새 예약 · ' + motelName;
  const body = parts.filter(Boolean).join(' · ');

  const data = {
    type: 'booking-created',
    bookingId: String(b.id || ''),
    date: String(b.checkIn || '').slice(0, 10),
    openDate: String(b.checkIn || '').slice(0, 10),
    checkOut: String(b.checkOut || '').slice(0, 10),
    kind: isDayuse ? 'dayuse' : 'stay',
    roomId: b.roomId ? String(b.roomId) : '',
    roomNumber: roomNumber ? String(roomNumber) : '',
    room: roomNumber ? roomNumber + '호' : '미배정',
    guestName: String(b.guestName || '').slice(0, 40),
    channel: String(b.channel || ''),
    channelName: String(channelName || ''),
    source: String(b.source || ''),
    sourceLabel: String(sourceLabel || ''),
    title,
    body,
    sentAt: new Date().toISOString(),
  };

  return {
    title,
    body,
    data,
    // FCM message 페이로드(토큰 제외) — 앱이 화면에 띄우는 알림 + 탭 시 이동용 데이터.
    payload: {
      notification: { title, body },
      data,
      android: {
        priority: 'HIGH',
        notification: {
          channel_id: 'haemil_booking',
          sound: 'default',
          default_vibrate_timings: true,
          notification_priority: 'PRIORITY_HIGH',
          visibility: 'PUBLIC',
        },
      },
    },
  };
}

// ---- 발송기 -----------------------------------------------------------------
// 새로 만들어진 예약만 보낸다(같은 예약 id 는 프로세스당 한 번) — 재시작·초기 로드·
// 기존 예약 수정에서는 울리지 않는다. 실패는 던지지 않고 결과로 돌려준다.
function createNotifier({ config, store, deps = {} } = {}) {
  const client = deps.client || (config && config.enabled ? createClient(config, deps) : null);
  const log = deps.log || (() => {});
  const seen = new Set();
  const MAX_SEEN = 5000;
  const state = {
    enabled: Boolean(client),
    lastAt: null,
    lastReason: null,
    lastBookingIds: [],
    lastSent: 0,
    lastFailed: 0,
    lastError: null,
    sentTotal: 0,
  };

  async function notify(bookings, reason) {
    const list = (bookings || []).filter(b => b && b.id);
    if (!client) return { skipped: 'fcm_disabled', sent: 0 };
    const fresh = [];
    for (const b of list) {
      if (seen.has(b.id)) continue;
      seen.add(b.id);
      fresh.push(b);
    }
    if (!fresh.length) return { skipped: 'already_notified', sent: 0 };
    // 예약 id 가 무한정 쌓이지 않게 — 오래된 것부터 버린다(재시작하면 다시 비어 있다).
    if (seen.size > MAX_SEEN) {
      const keep = Array.from(seen).slice(-Math.floor(MAX_SEEN / 2));
      seen.clear();
      for (const id of keep) seen.add(id);
    }
    const tokens = store ? store.list().map(t => t.token) : [];
    if (!tokens.length) {
      state.lastError = 'no_devices';
      state.lastAt = new Date().toISOString();
      state.lastReason = reason || null;
      state.lastBookingIds = fresh.map(b => b.id);
      return { skipped: 'no_devices', sent: 0 };
    }
    let sent = 0, failed = 0;
    const errors = [];
    const invalid = [];
    for (const b of fresh) {
      const msg = buildBookingMessage(b, { motelName: deps.motelName, rooms: deps.rooms, channels: deps.channels });
      let out;
      try {
        out = await client.sendToTokens(tokens, msg.payload);
      } catch (err) {
        out = { sent: 0, failed: tokens.length, results: [], invalidTokens: [], error: err.message };
      }
      sent += out.sent || 0;
      failed += out.failed || 0;
      if (out.error) errors.push(out.error);
      for (const r of (out.results || [])) if (!r.ok && r.error) errors.push(r.error);
      invalid.push(...(out.invalidTokens || []));
      log('push:', b.id, 'sent=' + (out.sent || 0), 'failed=' + (out.failed || 0));
    }
    if (invalid.length && store) {
      const pruned = store.removeMany(invalid);
      log('push: 만료된 기기 토큰 정리', pruned.removed);
    }
    state.lastAt = new Date().toISOString();
    state.lastReason = reason || null;
    state.lastBookingIds = fresh.map(b => b.id);
    state.lastSent = sent;
    state.lastFailed = failed;
    state.lastError = errors.length ? String(errors[0]).slice(0, 200) : null;
    state.sentTotal += sent;
    return { sent, failed, invalidTokens: invalid.length, errors };
  }

  return { notify, state, client, seen };
}

module.exports = {
  DEFAULT_SA_PATH,
  DEFAULT_TOKEN_URI,
  DEFAULT_API_BASE,
  SCOPE,
  loadConfig,
  describe,
  createClient,
  createTokenStore,
  createNotifier,
  buildBookingMessage,
  maskToken,
  isUsableToken,
  nightsBetween,
};
