/**
 * 홈허브 HTTP 앱 — 라우팅, JSON 응답, 정적 파일, 릴레이 인증.
 * server.mjs가 http 서버를 만들어 이 handler를 붙인다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createStore } from './store.mjs';
import { createMascot, loadResponses } from './mascot.mjs';
import { createWeather } from './weather.mjs';
import { createOffice } from './office.mjs';
import { createHa } from './ha.mjs';
import { formatHaDeviceLines, formatHomebrainLines, validateHybridActions } from './ha-router.mjs';
import { AC_WIND_LABELS, acJobModeLabel, createThinq, describeState, powerCapability, summarizeState } from './thinq.mjs';
import { createWol } from './wol.mjs';
import { createWebos, TV_APPS } from './webos.mjs';
import { createSmartPlug } from './smartplug.mjs';
import { createCharge } from './charge.mjs';
import { createHomebrain } from './homebrain.mjs';
import { createRelay } from './relay.mjs';
import { createExecutor } from './commands.mjs';
import { parseVoice } from './voice-parser.mjs';
import { buildAlerts, snapshotTimers, TIMER_DEFS, TIMER_IDS } from './timers.mjs';
import { buildBabyStats } from './baby-stats.mjs';
import { buildTodayTimeline } from './today-timeline.mjs';
import { snapshotAgents, snapshotAppDevices, snapshotDevices, thinqCards } from './devices.mjs';
import {
  addDday,
  ddayLabel,
  ddayText,
  diffDaysFromToday,
  removeDday,
  snapshotDday,
  updateDday,
} from './dday.mjs';
import { removeEvent, snapshotDay, snapshotUpcoming, updateEvent } from './schedule.mjs';
import { addEventEverywhere } from './schedule-write.mjs';
import { createPhotoStore, detectImageType, PHOTO_TYPES } from './photos.mjs';
import { createTimeTree } from './timetree.mjs';
import { createRoutines, ROUTINE_LIMIT, ROUTINE_TARGETS } from './routines.mjs';
import { createMacroDroid } from './macrodroid.mjs';
import { createTts, TTS_MAX_CHARS } from './tts.mjs';
import {
  VOICE_AUDIO_MESSAGES,
  VOICE_AUDIO_MIME_TYPES,
  createAiChat,
  decodeAudioBase64,
  normalizeAudioMime,
} from './ai-chat.mjs';
import { iso } from './util.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const TIMER_ACTIONS = new Set(['start', 'pause', 'reset', 'log', 'backdate', 'undo', 'query']);

/**
 * 오디오 전사는 호출마다 비용이 든다 — 한 클라이언트가 1분에 부를 수 있는 횟수를 묶어 둔다.
 * (버그·반복 재시도로 비용이 새는 것을 막는 안전장치. 넘으면 429 + 브라우저 인식 폴백)
 */
const VOICE_AUDIO_RATE_LIMIT = 20;
const VOICE_AUDIO_RATE_WINDOW_MS = 60_000;

/**
 * API 인증 실패 제한 — 같은 IP에서 1분에 이만큼 틀리면 잠깐 429로 막는다(무차별 대입 완화).
 * 정상 화면은 키를 한 번 저장하면 틀릴 일이 없으므로 넉넉한 값이다.
 */
const AUTH_FAIL_LIMIT = 10;
const AUTH_FAIL_WINDOW_MS = 60_000;
/** 인증 쿠키 이름 — 사진 <img>·TTS <audio>처럼 헤더를 못 붙이는 요청용. 값은 키의 HMAC 파생값. */
const AUTH_COOKIE = 'homehub_api';
const AUTH_COOKIE_MAX_AGE_SEC = 30 * 24 * 60 * 60;

/** 프론트엔드(PR #1)가 쓰는 정적 파일만 서버 루트에서 내보낸다. 서버 코드·상태 파일·docs는 제외. */
const STATIC_NAMES = new Set(['/', '/index.html', '/style.css', '/app.js', '/lib/wake.mjs', '/favicon.ico']);

/**
 * 거실 무대(몬치치 2D) — `monchhichi-homehub/` 폴더만 따로 내보낸다.
 * 확장자는 화면에 필요한 것만 허용해 README·소스 메모 같은 파일은 열리지 않게 한다.
 */
const STAGE_PREFIX = '/monchhichi-homehub';
const STAGE_DIR = 'monchhichi-homehub';
const STAGE_EXTS = new Set([
  '.html', '.css', '.js', '.mjs', '.json', '.png', '.webp', '.jpg', '.jpeg', '.svg', '.ico', '.mp3', '.wav', '.woff2',
]);

function httpError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * 여러 비동기 작업을 limit개씩 나눠 실행하고, 들어온 순서대로 결과를 돌려준다.
 * ThinQ 전력 조회처럼 기기마다 LG를 여러 번 부르는 일은 줄을 세우면 15초를 넘긴다.
 */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export function createApp({ config, now = () => Date.now(), fetchImpl = globalThis.fetch, lookupImpl = undefined, icsHostAllowlist = [], ttsSynthesize = undefined }) {
  const store = createStore({ file: config.stateFile, now, timerIntervals: config.timerIntervals });
  const state = store.state;
  const mascot = createMascot({ responses: loadResponses(config.mascotFile), now });
  const weather = createWeather({ config, now, fetchImpl });
  const office = createOffice({ config, state, now });
  const ha = createHa({ config, fetchImpl, now });
  const thinq = createThinq({ config, fetchImpl, now });
  /**
   * 다산지앤지 홈브레인 — 세대 조명·콘센트·난방을 클라우드로 직접 제어한다.
   * 계정 환경변수가 없으면 configured:false로 아무 요청도 보내지 않는다.
   */
  const homebrain = createHomebrain({ config, fetchImpl, now });
  const wol = createWol({ config });
  /**
   * 거실 LG TV — 켜기는 WOL, 끄기·볼륨·앱은 webOS LAN 직결(`TV_IP` + `TV_WEBOS_KEY`).
   * 페어링 키는 서버 안에서만 쓰고 상태에는 여부(`paired`)만 내보낸다.
   */
  const webos = createWebos({ config });
  const relay = createRelay({ state, config, now, mascot, office, save: store.save });
  /**
   * 아이패드 충전 컷 — 배터리 보고를 받아 스마트 플러그를 끄고 켠다.
   * 플러그는 어댑터(`lib/smartplug.mjs`)로 조작하고, 어댑터가 없으면 기록만 남긴다.
   */
  const plug = createSmartPlug({ config, homebrain, relay });
  const charge = createCharge({ state, config, now, plug, save: store.save });
  /**
   * 매크로드로이드(MacroDroid Pro) 웹훅 — TV·조명·난방을 폰 매크로로도 실행한다.
   * Device ID·역방향 토큰은 data/macrodroid.json에만 두고 화면에는 마스킹만 보낸다.
   */
  const macrodroid = createMacroDroid({
    file: config.macrodroid.configFile,
    now,
    fetchImpl,
    timeoutMs: config.macrodroid.timeoutMs,
  });
  // 한국어 TTS — 테스트는 ttsSynthesize로 가짜 합성기를 넣어 인터넷 없이 돌린다.
  const tts = createTts({
    config,
    now,
    ...(ttsSynthesize ? { synthesizeImpl: ttsSynthesize } : {}),
  });
  /**
   * 하이브리드 AI 대화 — 파서가 못 읽은 자유 질문만 Gemini/OpenAI로 보낸다.
   * 키가 없으면 configured:false로 아무것도 하지 않고, 실패해도 던지지 않는다.
   */
  const aiChat = createAiChat({ config, fetchImpl });
  // 타임트리를 먼저 만들어 명령 실행기(음성 일정 등록)와 API가 같은 것을 쓴다.
  const timetree = createTimeTree({
    state,
    config,
    now,
    save: store.save,
    fetchImpl,
    ...(lookupImpl ? { lookupImpl } : {}),
    icsHostAllowlist,
  });
  /**
   * 시간 예약(루틴) — 서버가 시계를 보고 실행한다. 예약을 만드는 음성 명령("…예약")은
   * executor를 거치고, executor가 실행하는 예약도 다시 executor를 부른다. 서로를
   * 필요로 하므로 실행기는 나중에 채워 넣는다(선언만 먼저).
   */
  let executor = null;
  const routines = createRoutines({
    state,
    config,
    now,
    save: store.save,
    execute: (command) => (executor
      ? executor.execute(command)
      : Promise.resolve({ ok: false, message: '예약 실행기를 아직 준비하지 못했어요.' })),
  });
  executor = createExecutor({ state, config, now, ha, thinq, wol, webos, relay, weather, mascot, office, timetree, routines, macrodroid, homebrain, save: store.save });
  const photos = createPhotoStore({
    dir: config.frameDir,
    state,
    now,
    save: store.save,
    maxBytes: config.frameMaxBytes,
    limit: config.photoLimit,
  });
  // 예전 폴더(data/frame)에 남은 사진을 새 폴더로 옮긴 뒤, 파일이 사라진 사진만 목록에서 뺀다.
  photos.migrateFrom(config.frameLegacyDir);
  photos.pruneMissing();
  const startedAt = now();

  /**
   * 요청 하나에 대한 CORS 헤더.
   * 와일드카드(`*`)는 쓰지 않고, ALLOWED_ORIGINS에 있거나 같은 호스트일 때만 그 Origin을 돌려준다.
   */
  function corsHeadersFor(req) {
    const origin = headerValue(req, 'origin');
    if (!origin || !isAllowedOrigin(req, origin)) return {};
    return {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Homehub-Key, X-Mailbox-Key',
      'Access-Control-Max-Age': '86400',
    };
  }

  /** 허용 목록에 있거나, Origin의 호스트·포트가 접속한 Host 헤더와 같으면 허용. */
  function isAllowedOrigin(req, origin) {
    const value = String(origin).trim().replace(/\/+$/, '');
    if (!value || value.toLowerCase() === 'null') return false;
    if (config.allowedOrigins.includes(value)) return true;
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = headerValue(req, 'host').toLowerCase();
    return Boolean(host) && parsed.host.toLowerCase() === host;
  }

  function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
      Vary: 'Origin',
      ...(res.homehubCors || {}),
      ...(res.homehubSetCookie ? { 'Set-Cookie': res.homehubSetCookie } : {}),
    });
    res.end(body);
  }

  /** TTS MP3를 그대로 돌려준다. 화면(브라우저)이 같은 문장을 다시 부탁하면 캐시에서 바로 준다. */
  function sendAudio(res, audio, headers = {}) {
    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Content-Length': audio.length,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Origin',
      ...(res.homehubCors || {}),
      ...(res.homehubSetCookie ? { 'Set-Cookie': res.homehubSetCookie } : {}),
      ...headers,
    });
    res.end(audio);
  }

  function hasBody(req) {
    if (headerValue(req, 'transfer-encoding')) return true;
    const length = Number(headerValue(req, 'content-length') || '0');
    return Number.isFinite(length) && length > 0;
  }

  function isJsonContentType(value) {
    const type = String(value).split(';')[0].trim().toLowerCase();
    return type === 'application/json' || type.endsWith('+json');
  }

  /**
   * 상태를 바꾸는 요청(POST 등)의 출처·형식을 본다. 문제가 있으면 상태·메시지를 돌려준다.
   * - `Sec-Fetch-Site: cross-site` → 403 (LAN CSRF 차단)
   * - Origin이 있는데 허용 목록/같은 호스트가 아니면 → 403
   * - 본문이 있는데 Content-Type이 JSON이 아니면 → 415
   * Origin이 없는 curl·테스트 클라이언트와 same-origin/same-site/none은 허용한다.
   * 사진 업로드(`json: false`)는 JSON 대신 image/* 를 받으므로 형식 검사를 라우트에 맡긴다.
   */
  function checkWriteRequest(req, { json = true } = {}) {
    const fetchSite = headerValue(req, 'sec-fetch-site').toLowerCase();
    if (fetchSite === 'cross-site') {
      return { status: 403, message: '다른 사이트에서 보낸 요청은 받지 않아요.' };
    }
    const origin = headerValue(req, 'origin');
    if (origin && !isAllowedOrigin(req, origin)) {
      return { status: 403, message: '허용되지 않은 출처에서 보낸 요청이에요.' };
    }
    if (json && hasBody(req) && !isJsonContentType(headerValue(req, 'content-type'))) {
      return { status: 415, message: 'Content-Type이 application/json인 요청만 받아요.' };
    }
    return null;
  }

  /**
   * 요청 본문을 그대로 읽는다(사진 업로드·JSON 공통).
   * 한도를 넘으면 남은 스트림을 버리며 끝까지 읽어 연결 리셋 없이 413 응답이 도달하게 하고,
   * 버리는 양도 상한을 두어 무한 업로드는 끊는다.
   */
  function readRaw(req, { limit, tooLargeMessage }) {
    return new Promise((resolve, reject) => {
      const drainLimit = limit + 1024 * 1024;
      const chunks = [];
      let size = 0;
      let tooLarge = false;
      let settled = false;
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      const tooLargeError = () => httpError('too_large', tooLargeMessage());

      req.on('data', (chunk) => {
        size += chunk.length;
        if (tooLarge) {
          if (size > drainLimit) req.destroy();
          return;
        }
        if (size > limit) {
          tooLarge = true;
          chunks.length = 0;
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (tooLarge) return settle(reject, tooLargeError());
        settle(resolve, Buffer.concat(chunks));
      });
      req.on('error', (error) => {
        settle(reject, tooLarge ? tooLargeError() : error);
      });
      req.on('close', () => {
        if (!settled) settle(reject, httpError('aborted', '요청이 중간에 끊겼어요.'));
      });
    });
  }

  /**
   * JSON 본문을 읽는다. 기본 한도는 200KB이고, 음성 오디오처럼 큰 본문만 limit을 넘겨 받는다.
   * 한도를 넘으면 413.
   */
  function readJson(req, { limit = config.bodyLimit, tooLargeMessage = null } = {}) {
    return readRaw(req, {
      limit,
      tooLargeMessage: tooLargeMessage || (() => `요청이 너무 커요. (최대 ${Math.round(limit / 1024)}KB)`),
    }).then((buffer) => {
      if (!buffer.length) return {};
      try {
        const parsed = JSON.parse(buffer.toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw httpError('invalid_json', 'JSON 객체를 보내 주세요.');
        }
        return parsed;
      } catch (error) {
        if (error?.code === 'invalid_json') throw error;
        throw httpError('invalid_json', 'JSON을 읽지 못했어요.');
      }
    });
  }

  function headerValue(req, name) {
    const value = req.headers[name];
    return typeof value === 'string' ? value.trim() : '';
  }

  function bearerKey(req) {
    const auth = headerValue(req, 'authorization');
    return auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  }

  /**
   * 키 비교 — 길이가 달라도 같은 시간을 쓰도록 둘 다 해시한 뒤 timingSafeEqual로 본다.
   * 기대값이 비어 있으면(미설정) 절대 통과시키지 않는다(fail-closed의 기본).
   */
  function keyEquals(given, expected) {
    if (!given || !expected) return false;
    const a = createHash('sha256').update(String(given)).digest();
    const b = createHash('sha256').update(String(expected)).digest();
    return timingSafeEqual(a, b);
  }

  /** 인증 쿠키 값 — API 키 자체가 아니라 HMAC 파생값이라 쿠키가 새어도 키는 드러나지 않는다. */
  function authCookieValue() {
    return createHmac('sha256', config.apiKey).update('homehub-api-cookie-v1').digest('hex');
  }

  function cookieValue(req, name) {
    const raw = headerValue(req, 'cookie');
    if (!raw) return '';
    for (const part of raw.split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
    }
    return '';
  }

  /**
   * 화면/쓰기 API 인증. HOMEHUB_API_KEY가 없으면 기존처럼 연다(시작 로그 경고는 server.mjs).
   * 있으면 X-Homehub-Key/Bearer 헤더 또는 인증 쿠키(<img>·<audio>용) 중 하나가 맞아야 한다.
   * 돌려주는 값: 'open'(키 미설정) | 'header' | 'cookie' | null(거절).
   */
  function apiAuth(req) {
    if (!config.apiKey) return 'open';
    const given = headerValue(req, 'x-homehub-key') || bearerKey(req);
    if (keyEquals(given, config.apiKey)) return 'header';
    if (keyEquals(cookieValue(req, AUTH_COOKIE), authCookieValue())) return 'cookie';
    return null;
  }

  /**
   * 릴레이 인증 — HOMEHUB_RELAY_KEY가 없으면 무조건 거절한다(fail-closed).
   * 예전의 "키 없음 = 통과"는 같은 LAN 누구나 릴레이 큐를 읽고 결과를 위조할 수 있어 없앴다.
   */
  function relayAuthorized(req) {
    const given = headerValue(req, 'x-homehub-key') || bearerKey(req);
    return keyEquals(given, config.relayKey);
  }

  /** NORR 방 글은 방 열쇠(NORR_KEY) 또는 릴레이 키로 들어온다. 둘 다 없으면 거절(fail-closed). */
  function inboundAuthorized(req) {
    const given = headerValue(req, 'x-homehub-key') || headerValue(req, 'x-mailbox-key') || bearerKey(req);
    return keyEquals(given, config.relayKey) || keyEquals(given, config.norr.key);
  }

  const authFailures = new Map(); // ip → { count, resetAt }

  function authClientKey(req) {
    return String(req.socket?.remoteAddress || 'local');
  }

  /** 지금 이 IP가 실패 제한에 걸려 있으면 남은 초, 아니면 0. */
  function authRetryAfterSec(req) {
    const entry = authFailures.get(authClientKey(req));
    if (!entry || entry.count < AUTH_FAIL_LIMIT) return 0;
    const remainMs = entry.resetAt - now();
    return remainMs > 0 ? Math.ceil(remainMs / 1000) : 0;
  }

  function noteAuthFailure(req) {
    const t = now();
    const key = authClientKey(req);
    const entry = authFailures.get(key);
    if (!entry || t >= entry.resetAt) {
      authFailures.set(key, { count: 1, resetAt: t + AUTH_FAIL_WINDOW_MS });
    } else {
      entry.count += 1;
    }
    // 오래된 항목이 쌓이지 않게 가끔 청소한다.
    if (authFailures.size > 512) {
      for (const [k, v] of authFailures) if (t >= v.resetAt) authFailures.delete(k);
    }
  }

  /**
   * 인증이 필요한 라우트의 공통 관문. 통과하면 true.
   * 거절이면 401(또는 실패 반복 시 429)을 이미 보낸 상태로 false를 돌려준다.
   */
  function requireAuth(req, res, authorized, message) {
    const retryAfter = authRetryAfterSec(req);
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(retryAfter));
      sendJson(res, 429, { ok: false, code: 'auth_rate_limited', message: '키를 너무 많이 틀렸어요. 잠시 뒤 다시 시도해 주세요.' });
      return false;
    }
    if (authorized) {
      authFailures.delete(authClientKey(req));
      return true;
    }
    noteAuthFailure(req);
    sendJson(res, 401, { ok: false, code: 'unauthorized', message });
    return false;
  }

  /**
   * /api/* 전체 가드(한 곳). 예외는 각자 인증이 있는 라우트뿐이다.
   * - GET/HEAD /api/health: 공개(생존 확인)
   * - 릴레이 pending/result: 릴레이 키, NORR 수신: 방 키, 매크로 이벤트: 역방향 토큰
   * 헤더로 통과하면 인증 쿠키를 함께 내려 사진·음성처럼 헤더를 못 붙이는 요청도 이어지게 한다.
   */
  function checkApiAuth(req, res, pathname) {
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/health') return true;
    if (pathname === '/api/relay/pending' || pathname === '/api/relay/result') return true;
    if (pathname === '/api/norr/incoming' || pathname === '/api/macrodroid/event') return true;
    const auth = apiAuth(req);
    // 키 미설정(열린 모드)은 실패 기록을 건드리지 않는다 — 릴레이 실패 제한을 우회하지 못하게.
    if (auth === 'open') return true;
    if (auth === 'header' && !keyEquals(cookieValue(req, AUTH_COOKIE), authCookieValue())) {
      // LAN 평문 HTTP라 Secure는 붙이지 않는다(붙이면 http에서 쿠키가 버려진다).
      res.homehubSetCookie = `${AUTH_COOKIE}=${authCookieValue()}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${AUTH_COOKIE_MAX_AGE_SEC}`;
    }
    return requireAuth(req, res, Boolean(auth), '홈허브 키가 필요해요. 화면에서 키를 입력해 주세요.');
  }

  function timerPayload() {
    const t = now();
    const snap = snapshotTimers(state, t);
    const alerts = buildAlerts(state, { now: t, soonMinutes: config.soonMinutes });
    return {
      timers: snap.list,
      timersById: snap.byId,
      alerts: alerts.alerts,
      baby: buildBabyStats(state, { now: t, timeZone: config.timezone }),
      timeline: buildTodayTimeline(state, { now: t, timeZone: config.timezone }),
    };
  }

  function mascotPayload() {
    const t = now();
    const alerts = buildAlerts(state, { now: t, soonMinutes: config.soonMinutes }).alerts;
    return {
      mascot: mascot.view(state, alerts[0] || null),
      alerts,
      pendingRelayCount: relay.pendingCount(),
    };
  }

  /** 액자 사진 간격(초) — 저장된 값이 10~30초 안이면 그 값, 아니면 서버 기본값. */
  function frameIntervalSec() {
    const saved = Number(state.frame && state.frame.intervalSec);
    if (
      Number.isFinite(saved)
      && saved >= config.frameSlideshowMinSec
      && saved <= config.frameSlideshowMaxSec
    ) {
      return Math.round(saved);
    }
    return config.frameSlideshowSec;
  }

  function slideshowPayload() {
    return {
      intervalSec: frameIntervalSec(),
      minSec: config.frameSlideshowMinSec,
      maxSec: config.frameSlideshowMaxSec,
      count: photos.visible().length,
    };
  }

  /**
   * 하이브리드 라우팅 준비 — HA가 설정되어 있고 실제로 닿을 때만 켠다.
   * 기기 목록은 ha.devices()가 잠깐 캐시해 두므로 매 요청마다 HA를 부르지 않는다.
   * HA가 꺼져 있거나 연결되지 않으면 ready:false로 기존 홈브레인·AI 동작을 그대로 둔다.
   */
  async function prepareHybrid() {
    if (!ha.configured) return { ready: false, haDevices: [], homebrainSnapshot: null };
    const snap = await ha.devices();
    if (!snap || !snap.ok) return { ready: false, haDevices: [], homebrainSnapshot: null };
    const hb = homebrain.configured ? await homebrain.snapshot() : null;
    return { ready: true, haDevices: Array.isArray(snap.devices) ? snap.devices : [], homebrainSnapshot: hb };
  }

  /**
   * 자유 질문에 함께 보내는 안전한 요약 — 대구 날씨, 오늘 일정 제목, 켜진 가전, 육아 타이머.
   * hybrid.ready이면 AI가 고를 수 있는 HA·홈브레인 기기 목록도 곱들여 짧게 붙인다.
   * 기기 토큰·API 키·사람 이름 같은 값은 담지 않는다(AI로 나가는 것은 이 요약과 질문뿐).
   */
  async function aiContext(hybrid = null) {
    const t = now();
    const day = snapshotDay(state, { now: t, timeZone: config.timezone });
    const devices = snapshotDevices(state, t);
    const onDevices = [];
    if (devices.light && devices.light.on) onDevices.push('거실 조명');
    if (devices.tv && devices.tv.on) onDevices.push('TV');
    if (devices.ac && devices.ac.on) onDevices.push('에어컨');
    if (devices.washer && devices.washer.status === 'running') onDevices.push('세탁기');
    for (const item of snapshotAppDevices(state)) {
      // 가스밸브는 일부러 뺀다 — AI 대화 소재로 삼지 않는다. TV·거실 조명은 위에서 이미 셌다.
      if (!item || item.id === 'gas' || item.id === 'tv' || item.id === 'light.living') continue;
      if (item.state && item.state.on && item.label) onDevices.push(item.label);
    }
    const timers = snapshotTimers(state, t).list
      .filter((timer) => timer.status !== 'idle')
      .map((timer) => ({ label: timer.label, running: timer.running, elapsedMs: timer.elapsedMs }));
    const context = {
      at: t,
      timezone: config.timezone,
      date: day.date,
      weather: await weather.get(),
      events: day.events.map((event) => ({ title: event.title, time: event.time || null })),
      onDevices,
      timers,
    };
    if (hybrid && hybrid.ready) {
      context.homebrainDevices = formatHomebrainLines(hybrid.homebrainSnapshot);
      context.haDevices = formatHaDeviceLines(hybrid.haDevices);
    }
    return context;
  }

  const voiceAudioHits = new Map(); // client → { count, resetAt }

  /** 한 클라이언트의 오디오 전사 호출 수를 센다(1분에 VOICE_AUDIO_RATE_LIMIT번까지). */
  function voiceAudioRateOk(client) {
    const t = now();
    const key = String(client || 'local');
    const entry = voiceAudioHits.get(key);
    if (!entry || t >= entry.resetAt) {
      // 오래된 기록이 쌓이지 않게 가끔 청소한다.
      if (voiceAudioHits.size > 100) {
        for (const [k, value] of voiceAudioHits) if (t >= value.resetAt) voiceAudioHits.delete(k);
      }
      voiceAudioHits.set(key, { count: 1, resetAt: t + VOICE_AUDIO_RATE_WINDOW_MS });
      return true;
    }
    entry.count += 1;
    return entry.count <= VOICE_AUDIO_RATE_LIMIT;
  }

  /**
   * 파싱된 음성 명령을 기존 executor로 실행한다. /api/voice(텍스트)와
   * /api/voice-audio(Gemini 전사)가 같은 규칙으로 실행되도록 한군데로 모은다.
   */
  async function runVoiceCommands(parsed) {
    const results = [];
    for (const command of parsed.commands) results.push(await executor.execute(command));
    const failed = results.find((r) => !r.ok);
    const speech = results.map((r) => r.speech || r.message).filter(Boolean).join(' ');
    return { results, failed, speech };
  }

  /** /api/voice·/api/voice-audio가 함께 돌려주는 명령 실행 결과(화면이 그대로 그린다). */
  function voicePayload({ parsed, results, failed, speech, usedAi = false, mode = 'text', transcript = '', ai = null }) {
    const t = now();
    const timers = timerPayload();
    return {
      ok: !failed,
      handled: true,
      usedAi,
      mode,
      ...(ai ? { ai } : {}),
      ...(transcript ? { transcript, heard: transcript.slice(0, 120) } : {}),
      text: parsed.text,
      intents: parsed.intents,
      commands: parsed.commands,
      results: results.map((r) => ({
        ok: r.ok,
        message: r.message,
        speech: r.speech,
        code: r.code || null,
        pending: Boolean(r.pending),
        commandId: r.commandId || null,
      })),
      speech,
      devices: snapshotDevices(state, t),
      timers: timers.timers,
      timerAlerts: timers.alerts,
      baby: timers.baby,
      mascot: results[results.length - 1]?.mascot || mascot.get(state),
      /** "…예약"이라고 말해 만든 예약을 화면이 바로 그리도록 함께 보낸다. */
      routines: routines.list(t),
      ...(failed ? { message: failed.message } : {}),
    };
  }

  /**
   * 하이브리드 AI가 고른 동작을 검증해 실행한다.
   * HA는 ha.control, 홈브레인은 기존 실행기(executor)를 거져 안전 규칙·기록·말풍선을 그대로 탄다.
   */
  async function runHybridActions(rawActions, hybrid) {
    const verdict = validateHybridActions(rawActions, {
      haDevices: hybrid.haDevices,
      homebrainSnapshot: hybrid.homebrainSnapshot,
      haConfigured: ha.configured,
      homebrainConfigured: homebrain.configured,
    });
    const results = [];
    const commands = [];
    for (const item of verdict.accepted) {
      commands.push(item.command);
      if (item.route === 'ha') {
        const res = await ha.control({ entity_id: item.entity_id, action: item.action, ...item.params });
        results.push({
          ok: Boolean(res.ok),
          message: res.message || (res.ok ? 'Home Assistant 제어를 마쳤어요.' : 'Home Assistant 제어에 실패했어요.'),
          speech: res.ok ? (res.message || '') : '',
          code: res.code || null,
          route: 'ha',
          target: item.entity_id,
        });
      } else {
        const res = await executor.execute({ route: 'homebrain', target: item.command.target, action: item.action, params: item.params });
        results.push({
          ok: Boolean(res.ok),
          message: res.message || (res.ok ? '홈브레인 제어를 마쳤어요.' : '홈브레인 제어에 실패했어요.'),
          speech: res.speech || res.message || '',
          code: res.code || null,
          route: 'homebrain',
          target: item.command.target,
        });
      }
    }
    return { results, commands, rejected: verdict.rejected };
  }

  /** 하이브리드 라우팅 응답 — 기존 /api/voice 응답 모양에 actions·rejected를 더한다. */
  function hybridPayload({ parsedText, mode = 'text', transcript = '', aiReply, run }) {
    const { results, commands, rejected } = run;
    const rejectedSpeech = rejected.length
      ? `실행하지 못한 동작이 있어요: ${rejected.map((r) => r.message).filter(Boolean).slice(0, 2).join(' ')}`
      : '';
    const resultSpeech = results.map((r) => r.speech || r.message).filter(Boolean).join(' ');
    const speech = [resultSpeech, rejectedSpeech].filter(Boolean).join(' ') || aiReply.speech || '알겠어요.';
    const failedResult = results.find((r) => !r.ok);
    const hasIssue = Boolean(failedResult) || rejected.length > 0;
    const failed = hasIssue
      ? { message: failedResult?.message || rejectedSpeech || '일부 동작을 실행하지 못했어요.', speech }
      : null;
    mascot.set(state, hasIssue ? 'error' : 'completed', speech);
    store?.save?.();
    const base = voicePayload({
      parsed: { text: parsedText, intents: ['ai.command'], commands },
      results,
      failed,
      speech,
      usedAi: true,
      mode,
      ...(transcript ? { transcript } : {}),
      ai: { provider: aiReply.provider, model: aiReply.model },
    });
    return {
      ...base,
      hybrid: true,
      ...(rejected.length
        ? {
            rejected: rejected.map((r) => ({
              code: r.code,
              message: r.message,
              ...(r.entity_id ? { entity_id: r.entity_id } : {}),
            })),
          }
        : {}),
    };
  }

  /**
   * 일정 응답 — 오늘치(events, 기존 호환 그대로) + 오늘 포함 앞으로 7일(upcomingEvents).
   * upcomingEvents 항목에는 dayLabel('오늘'/'내일'/'12/13(일)')·dayOffset(D+0~D+6)이 붙는다.
   */
  function schedulePayload(t = now()) {
    const day = snapshotDay(state, { now: t, timeZone: config.timezone });
    const week = snapshotUpcoming(state, { now: t, timeZone: config.timezone });
    return {
      date: day.date,
      events: day.events,
      days: week.days,
      from: week.from,
      to: week.to,
      upcomingEvents: week.events,
    };
  }

  /** 대기 화면(D-day·오늘 일정·이번 주 일정·날씨·디지털 액자)이 한 번에 받는 상태. */
  async function standbySummary() {
    const t = now();
    const day = snapshotDay(state, { now: t, timeZone: config.timezone });
    return {
      date: day.date,
      dday: snapshotDday(state, { now: t, timeZone: config.timezone }),
      schedule: schedulePayload(t),
      photos: photos.list(),
      slideshow: slideshowPayload(),
      weather: await weather.get(),
      timetree: timetree.summary(),
      baby: buildBabyStats(state, { now: t, timeZone: config.timezone }),
    };
  }

  function ddayView(item) {
    const diffDays = diffDaysFromToday(item.date, now(), config.timezone);
    return { ...item, diffDays, label: ddayLabel(diffDays), daysText: ddayText(diffDays), isDday: diffDays === 0 };
  }

  function integrations() {
    const thinqState = thinq.status();
    const chargeState = charge.summary();
    return {
      ha: { configured: ha.configured, mode: ha.mode },
      thinq: {
        configured: thinq.configured,
        mode: thinq.mode,
        connected: thinqState.connected,
        count: thinqState.count,
        onlineCount: thinqState.onlineCount,
        syncedAt: thinqState.syncedAt,
        error: thinqState.error,
      },
      wol: { configured: wol.configured, mode: wol.configured ? 'live' : 'simulation' },
      /** TV — 켜기는 WOL(TV_MAC), 끄기·볼륨·앱은 webOS 직결(TV_IP + 페어링 키). */
      tv: {
        wol: { configured: Boolean(wol.tv && wol.tv.configured) },
        webos: webos.status(),
      },
      /** 아이패드 충전 컷 — 플러그 어댑터 종류·설정 여부(계정·키는 나가지 않는다). */
      ipadCharge: {
        enabled: chargeState.enabled,
        offAt: chargeState.offAt,
        onAt: chargeState.onAt,
        plug: plug.status(),
      },
      norr: { configured: relay.norrEnabled },
      macrodroid: { configured: macrodroid.configured() },
      homebrain: { configured: homebrain.configured, mode: homebrain.configured ? 'live' : 'off' },
      relayKeyRequired: Boolean(config.relayKey),
    };
  }

  async function statusPayload() {
    const t = now();
    const timers = timerPayload();
    const officeList = await office.list({ limit: config.officeLimit });
    const standby = await standbySummary();
    return {
      ok: true,
      time: iso(t),
      devices: snapshotDevices(state, t),
      agents: snapshotAgents(state),
      /** ThinQ 앱에만 있는 기기(TV·조명·난방·환기·가스밸브) — 링콩 릴레이로 조작. */
      appDevices: snapshotAppDevices(state),
      weather: await weather.get(),
      office: { messages: officeList.messages },
      timers: timers.timers,
      timersById: timers.timersById,
      timerAlerts: timers.alerts,
      baby: timers.baby,
      mascot: mascot.view(state, timers.alerts[0] || null),
      relay: { pending: relay.pendingCount() },
      standby,
      /** 오늘 포함 앞으로 7일 일정(대기 화면·앱이 한 번에 받는다). standby.schedule.upcomingEvents와 같은 값. */
      upcomingEvents: standby.schedule.upcomingEvents,
      timetree: timetree.summary(),
      thinq: thinq.status(),
      homebrain: homebrain.status(),
      /** 아이패드 충전 컷 — 지금 잔량·플러그·규칙(이력 제외). */
      ipadCharge: charge.summary(),
      /** TV 연결 — IP·포트·페어링 여부만, 키 값 없음. */
      tv: {
        ...webos.status(),
        wol: { configured: Boolean(wol.tv && wol.tv.configured) },
      },
      integrations: integrations(),
      /** 하이브리드 AI 대화 — 키 값 없이 { configured, provider, model }만. */
      ai: aiChat.publicInfo(),
      /** 시간 예약(루틴) — 화면이 처음 열릴 때 한 번에 그린다. */
      routines: routines.list(t),
    };
  }

  function staticFile(pathname) {
    if (STATIC_NAMES.has(pathname)) {
      const name = pathname === '/' ? 'index.html' : pathname.slice(1);
      return path.join(config.staticRoot, name);
    }
    if (pathname.startsWith('/assets/')) {
      const file = path.resolve(config.staticRoot, `.${pathname}`);
      const relative = path.relative(path.join(config.staticRoot, 'assets'), file);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
      return file;
    }
    if (pathname === STAGE_PREFIX || pathname.startsWith(`${STAGE_PREFIX}/`)) return stageFile(pathname);
    return null;
  }

  /**
   * 거실 무대 폴더 안의 파일만 돌려준다. `..`로 폴더를 벗어나는 주소는 null(404).
   * `/monchhichi-homehub/`(끝 슬래시)는 index.html이다 — `style.css`·`app.js` 같은
   * 상대 경로가 무대 폴더 안에서 풀리려면 끝 슬래시가 꼭 있어야 한다.
   */
  function stageFile(pathname) {
    const root = path.join(config.staticRoot, STAGE_DIR);
    let relative = pathname.slice(STAGE_PREFIX.length);
    if (!relative || relative === '/') relative = '/index.html';
    const file = path.resolve(root, `.${relative}`);
    const inside = path.relative(root, file);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null;
    if (!STAGE_EXTS.has(path.extname(file).toLowerCase())) return null;
    return file;
  }

  function serveStatic(res, pathname) {
    const file = staticFile(pathname);
    if (!file) return sendJson(res, 404, { ok: false, message: '찾지 못했어요.' });
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return sendJson(res, 404, { ok: false, message: '찾지 못했어요.' });
    }
    if (!stat.isFile()) return sendJson(res, 404, { ok: false, message: '찾지 못했어요.' });
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300',
      Vary: 'Origin',
      ...(res.homehubCors || {}),
    });
    fs.createReadStream(file).pipe(res);
  }

  async function handle(req, res) {
    // 본문을 다 읽기 전에 소켓이 끊기는 경우(413 드레인 중 등) 응답 오류로 프로세스가 죽지 않게 한다.
    res.on('error', () => {});
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeadersFor(req));
      res.end();
      return;
    }

    res.homehubCors = corsHeadersFor(req);

    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      return sendJson(res, 400, { ok: false, message: '주소를 읽지 못했어요.' });
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, { ok: false, message: '주소를 읽지 못했어요.' });
    }

    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    if (!isApi) {
      // `/monchhichi-homehub`(끝 슬래시 없음)는 상대 경로가 루트로 풀려 버린다 — 슬래시 쪽으로 보낸다.
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === STAGE_PREFIX) {
        res.writeHead(302, { Location: `${STAGE_PREFIX}/`, 'Cache-Control': 'no-store', ...(res.homehubCors || {}) });
        res.end();
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(res, pathname);
      return sendJson(res, 405, { ok: false, message: '지원하지 않는 메서드예요.' });
    }

    // 상태를 바꾸는 API 요청은 출처(CSRF)와 Content-Type을 먼저 본다.
    // 사진 업로드만 JSON 대신 image/* 원본을 받는다.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const photoUpload = req.method === 'POST' && (pathname === '/api/photos' || pathname === '/api/frame/photos');
      const blocked = checkWriteRequest(req, { json: !photoUpload });
      if (blocked) return sendJson(res, blocked.status, { ok: false, message: blocked.message });
    }

    // API 인증 가드 — 쓰기·읽기 모두 한 곳에서 본다(예외는 checkApiAuth 참고).
    if (!checkApiAuth(req, res, pathname)) return undefined;

    try {
      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          version: config.version,
          authRequired: Boolean(config.apiKey),
          uptimeMs: now() - startedAt,
          time: iso(now()),
        });
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        return sendJson(res, 200, await statusPayload());
      }

      if (req.method === 'GET' && pathname === '/api/config') {
        return sendJson(res, 200, {
          ok: true,
          version: config.version,
          timezone: config.timezone,
          integrations: integrations(),
          timerSoonMinutes: config.soonMinutes,
          timers: TIMER_DEFS.map((t) => ({
            id: t.id,
            label: t.label,
            short: t.short,
            icon: t.icon,
            intervalMinutes: config.timerIntervals[t.id] || t.intervalMinutes,
            ...(Array.isArray(t.amounts) ? { amounts: t.amounts } : {}),
          })),
          voice: {
            language: 'ko-KR',
            endpoint: '/api/voice',
            examples: [
              '분유 120ml 먹였어', '10분 전부터 잤어', '기저귀 응가 갈았어', '오늘 분유 몇 미리 먹었어?', '방금 거 취소해 줘',
              ...(homebrain.configured ? ['거실 불 켜줘', '방1 콘센트 꺼줘', '안방 난방 켜줘'] : []),
            ],
            chips: [
              '분유 120ml 먹였어', '모유 왼쪽 먹였어', '기저귀 소변 갈았어', '10분 전부터 잤어', '지금 깼어', '마지막 수유 언제야?', '오늘 얼마나 잤어?', '방금 거 취소해',
              /** 홈브레인 계정이 설정된 집에서만 — 조명·콘센트·난방을 말로 켜고 끈다. */
              ...(homebrain.configured ? ['거실 불 켜줘', '방1 콘센트 꺼줘', '안방 난방 22도', '거실 난방 꺼줘'] : []),
            ],
            /**
             * 2단계 — 호출어 뒤에 말한 목소리를 Gemini에 그대로 넘기는 통로.
             * 키가 없으면 enabled:false라서 화면은 녹음하지 않고 브라우저 인식(0원)만 쓴다.
             */
            audio: {
              endpoint: '/api/voice-audio',
              enabled: Boolean(aiChat.audioReady()),
              maxBytes: config.voiceAudio.maxBytes,
              maxSeconds: config.voiceAudio.maxSeconds,
              mimeTypes: VOICE_AUDIO_MIME_TYPES,
              minBytes: 256,
            },
          },
          nightMode: { startHour: 22, endHour: 6 },
          /** 하이브리드 AI 대화 — 키 값 없이 연결 여부와 모델 이름만. */
          ai: aiChat.publicInfo(),
          /** 읽어 주는 목소리 — 프론트가 설정 칸을 그릴 때 쓴다. */
          tts: {
            endpoint: '/api/tts',
            enabled: tts.settings.enabled,
            defaultVoice: tts.settings.voice,
            maxChars: tts.settings.maxChars,
            voices: tts.voices(),
          },
        });
      }

      if (req.method === 'POST' && pathname === '/api/command') {
        const body = await readJson(req);
        const result = await executor.execute(body);
        const { status, ...payload } = result;
        const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 200;
        /** 정해진 명령은 외부 AI를 부르지 않는다 — 화면이 구분할 수 있게 항상 표시. */
        return sendJson(res, httpStatus, { ...payload, usedAi: false });
      }

      if (req.method === 'POST' && pathname === '/api/voice') {
        const body = await readJson(req);
        const raw = typeof body.text === 'string' ? body.text : typeof body.query === 'string' ? body.query : typeof body.transcript === 'string' ? body.transcript : '';
        if (!raw.trim()) {
          return sendJson(res, 400, { ok: false, handled: false, message: 'text가 필요해요.', speech: '무슨 말인지 못 들었어요.' });
        }

        mascot.set(state, 'listening');
        const parsed = parseVoice(raw, { nowMs: now(), timeZone: config.timezone, homebrain: homebrain.configured });
        if (!parsed.ok) {
          /**
           * 하이브리드 AI 대화 — 파서가 못 읽은 자유 질문만 Gemini/OpenAI에 묻는다.
           * 정해진 명령은 위에서 이미 실행돼 여기 오지 않으므로 외부 호출은 0회다.
           * HA가 설정되어 실제로 닿을 때(hybrid.ready)만 HA·홈브레인 기기 목록을 곁들이고
           * AI가 고른 기기 동작(actions)을 검증해 실행한다. HA가 없거나 연결되지 않으면
           * 기존처럼 AI의 말만 돌려준다.
           */
          const hybrid = parsed.reason === 'unparsed' && aiChat.configured ? await prepareHybrid() : null;
          const aiReply = parsed.reason === 'unparsed' && aiChat.configured
            ? await aiChat.reply({
                text: raw,
                context: await aiContext(hybrid),
                hybrid: Boolean(hybrid && hybrid.ready),
              })
            : null;
          if (aiReply && aiReply.ok) {
            if (hybrid && hybrid.ready && Array.isArray(aiReply.actions) && aiReply.actions.length) {
              const run = await runHybridActions(aiReply.actions, hybrid);
              if (run.results.length || run.rejected.length) {
                return sendJson(res, 200, hybridPayload({
                  parsedText: parsed.text || raw.trim().slice(0, 120),
                  aiReply,
                  run,
                }));
              }
            }
            mascot.set(state, 'completed', aiReply.speech);
            store.save();
            const timers = timerPayload();
            return sendJson(res, 200, {
              ok: true,
              handled: true,
              usedAi: true,
              ai: { provider: aiReply.provider, model: aiReply.model },
              text: parsed.text,
              heard: raw.slice(0, 120),
              intents: ['ai.chat'],
              commands: [],
              results: [],
              speech: aiReply.speech,
              devices: snapshotDevices(state, now()),
              timers: timers.timers,
              timerAlerts: timers.alerts,
              baby: timers.baby,
              mascot: mascot.get(state),
              routines: routines.list(now()),
            });
          }

          mascot.set(state, 'unparsed');
          store.save();
          const t = now();
          const timers = timerPayload();
          return sendJson(res, 200, {
            ok: false,
            handled: false,
            usedAi: false,
            ...(aiReply && aiReply.code ? { aiCode: aiReply.code } : {}),
            reason: parsed.reason,
            text: parsed.text,
            heard: raw.slice(0, 120),
            speech: `무슨 말인지 못 알아들었어요. 다시 말씀해 주세요. (들은 말: ${raw.trim().slice(0, 40)})`,
            hint: '기기 이름이나 “분유 120ml”, “기저귀 소변”처럼 짧게 말해 주세요.',
            devices: snapshotDevices(state, t),
            timers: timers.timers,
            timerAlerts: timers.alerts,
            mascot: mascot.get(state),
          });
        }

        const { results, failed, speech } = await runVoiceCommands(parsed);
        return sendJson(res, 200, voicePayload({ parsed, results, failed, speech }));
      }

      /**
       * 2단계 음성 명령 — 호출어 뒤에 말한 목소리를 그대로 받아 Gemini에 넘긴다.
       * 전사(transcript)와 명령(command)을 한 번에 받고, 정해진 명령이면 기존 executor로
       * 바로 실행한다. 키가 없거나 실패하면 fallback:'voice'로 알려 화면이 브라우저 인식
       * (/api/voice)으로 안전하게 내려가게 한다. 호출은 명령할 때 한 번뿐이다.
       */
      if (req.method === 'POST' && pathname === '/api/voice-audio') {
        const maxBytes = config.voiceAudio.maxBytes;
        const body = await readJson(req, {
          // base64는 원본보다 약 33% 크다 — 그만큼 여유를 두고 읽고, 실제 크기는 아래에서 다시 본다.
          limit: Math.ceil((maxBytes * 4) / 3) + 64 * 1024,
          tooLargeMessage: () => `녹음이 너무 커요. (최대 ${Math.round(maxBytes / 1024)}KB)`,
        });

        const mimeType = normalizeAudioMime(body.mimeType);
        if (!mimeType) {
          return sendJson(res, 400, {
            ok: false,
            handled: false,
            usedAi: false,
            code: 'voice_audio_type',
            fallback: 'voice',
            message: VOICE_AUDIO_MESSAGES.badMime,
            speech: '',
          });
        }

        const decoded = decodeAudioBase64(body.audioBase64, { maxBytes });
        if (!decoded.ok) {
          return sendJson(res, decoded.status || 400, {
            ok: false,
            handled: false,
            usedAi: false,
            code: decoded.code,
            fallback: 'voice',
            message: decoded.message,
            speech: '',
          });
        }

        if (!voiceAudioRateOk(req.socket?.remoteAddress)) {
          res.setHeader('Retry-After', '60');
          return sendJson(res, 429, {
            ok: false,
            handled: false,
            usedAi: false,
            code: 'voice_audio_rate_limited',
            fallback: 'voice',
            message: '음성 인식을 너무 자주 부르고 있어요. 잠시 뒤 다시 말씀해 주세요.',
            speech: '',
          });
        }

        if (!aiChat.audioReady()) {
          return sendJson(res, 503, {
            ok: false,
            handled: false,
            usedAi: false,
            code: 'voice_audio_unconfigured',
            fallback: 'voice',
            message: VOICE_AUDIO_MESSAGES.unconfigured,
            speech: '',
          });
        }

        mascot.set(state, 'listening');
        const hybrid = await prepareHybrid();
        const understood = await aiChat.understandAudio({
          audioBase64: decoded.data,
          mimeType,
          context: await aiContext(hybrid),
          hybrid: Boolean(hybrid && hybrid.ready),
        });

        if (!understood.ok) {
          store.save();
          return sendJson(res, 200, {
            ok: false,
            handled: false,
            usedAi: false,
            code: understood.code,
            fallback: 'voice',
            message: VOICE_AUDIO_MESSAGES.failed,
            speech: '',
          });
        }

        const transcript = String(understood.transcript || '').trim();
        // 하이브리드 AI가 기기 동작을 골랐으면 그 동작을 먼저 검증해 실행한다.
        if (hybrid && hybrid.ready && Array.isArray(understood.actions) && understood.actions.length) {
          const run = await runHybridActions(understood.actions, hybrid);
          if (run.results.length || run.rejected.length) {
            return sendJson(res, 200, hybridPayload({
              parsedText: transcript,
              mode: 'audio',
              transcript,
              aiReply: { provider: understood.provider, model: understood.model, speech: understood.reply || '' },
              run,
            }));
          }
        }
        const spoken = String(understood.command || transcript).trim();
        const parsed = spoken
          ? parseVoice(spoken, { nowMs: now(), timeZone: config.timezone, homebrain: homebrain.configured })
          : { ok: false, text: '', commands: [], intents: [], reason: 'empty' };

        // 정해진 명령이면 AI는 전사만 맡고 실행은 기존 executor가 한다(위험 동작 규칙도 그대로).
        if (parsed.ok) {
          const { results, failed, speech } = await runVoiceCommands(parsed);
          return sendJson(res, 200, voicePayload({
            parsed: { ...parsed, text: parsed.text || transcript },
            results,
            failed,
            speech,
            usedAi: understood.usedAi,
            mode: 'audio',
            transcript,
            ai: { provider: understood.provider, model: understood.model },
          }));
        }

        // 명령이 아닌 질문·잡담이면 Gemini의 답을 그대로 읽어 준다.
        if (understood.reply) {
          mascot.set(state, 'completed', understood.reply);
          store.save();
          const timers = timerPayload();
          return sendJson(res, 200, {
            ok: true,
            handled: true,
            usedAi: true,
            mode: 'audio',
            transcript,
            heard: transcript.slice(0, 120),
            ai: { provider: understood.provider, model: understood.model },
            text: transcript,
            intents: ['ai.chat'],
            commands: [],
            results: [],
            speech: understood.reply,
            devices: snapshotDevices(state, now()),
            timers: timers.timers,
            timerAlerts: timers.alerts,
            baby: timers.baby,
            mascot: mascot.get(state),
            routines: routines.list(now()),
          });
        }

        // 소리는 받았지만 무슨 말인지 못 알아들은 경우 — 다시 말해 달라고 하고 화면 인식으로도 다시 들을 수 있게 한다.
        mascot.set(state, 'unparsed');
        store.save();
        return sendJson(res, 200, {
          ok: false,
          handled: false,
          usedAi: true,
          mode: 'audio',
          transcript,
          heard: transcript.slice(0, 120),
          ai: { provider: understood.provider, model: understood.model },
          code: 'voice_audio_unparsed',
          fallback: 'voice',
          message: VOICE_AUDIO_MESSAGES.failed,
          speech: transcript
            ? `무슨 말인지 못 알아들었어요. 다시 말씀해 주세요. (들은 말: ${transcript.slice(0, 40)})`
            : VOICE_AUDIO_MESSAGES.failed,
          hint: '기기 이름이나 “분유 120ml”, “기저귀 소변”처럼 짧게 말해 주세요.',
        });
      }

      if (pathname === '/api/tts' && (req.method === 'GET' || req.method === 'POST')) {
        // 같은 와이파이의 태블릿·폰이 부탁한다. POST 본문은 JSON(415) 규칙을 그대로 따른다.
        const body = req.method === 'POST' ? await readJson(req) : {};
        const text = req.method === 'POST'
          ? (typeof body.text === 'string' ? body.text : typeof body.speech === 'string' ? body.speech : '')
          : (url.searchParams.get('text') || '');
        const voice = req.method === 'POST' ? body.voice : url.searchParams.get('voice');
        const result = await tts.synthesize({
          text,
          voice,
          clientKey: req.socket?.remoteAddress || 'local',
        });
        return sendAudio(res, result.audio, {
          'X-TTS-Cache': result.cache,
          'X-TTS-Voice': result.voice,
        });
      }

      if (req.method === 'GET' && pathname === '/api/weather') {
        return sendJson(res, 200, { ok: true, ...(await weather.get({ refresh: url.searchParams.get('refresh') === '1' })) });
      }

      if (req.method === 'GET' && pathname === '/api/office') {
        const list = await office.list({ limit: config.officeLimit });
        return sendJson(res, 200, { ok: true, messages: list.messages, source: list.source });
      }

      if (req.method === 'GET' && pathname === '/api/mascot') {
        return sendJson(res, 200, { ok: true, ...mascotPayload() });
      }

      if (req.method === 'GET' && pathname === '/api/timers') {
        const t = now();
        const snap = snapshotTimers(state, t);
        const alerts = buildAlerts(state, { now: t, soonMinutes: config.soonMinutes });
        return sendJson(res, 200, {
          ok: true,
          timers: snap.list,
          timersById: snap.byId,
          alerts: alerts.alerts,
          baby: buildBabyStats(state, { now: t, timeZone: config.timezone }),
          timeline: buildTodayTimeline(state, { now: t, timeZone: config.timezone }),
        });
      }

      if (req.method === 'GET' && pathname === '/api/baby') {
        const t = now();
        const stats = buildBabyStats(state, { now: t, timeZone: config.timezone });
        return sendJson(res, 200, {
          ok: true,
          ...stats,
          timeline: buildTodayTimeline(state, { now: t, timeZone: config.timezone }),
        });
      }

      if (req.method === 'GET' && pathname === '/api/timers/alerts') {
        const t = now();
        const alerts = buildAlerts(state, { now: t, soonMinutes: config.soonMinutes });
        return sendJson(res, 200, {
          ok: true,
          count: alerts.count,
          alerts: alerts.alerts,
          mascot: mascot.view(state, alerts.alerts[0] || null),
          generatedAt: alerts.generatedAt,
        });
      }

      const timerMatch = pathname.match(/^\/api\/timers\/([^/]+)\/(start|pause|reset|log|backdate|undo|query)$/);
      if (timerMatch && req.method === 'POST') {
        const id = timerMatch[1];
        const action = timerMatch[2];
        const idOk = TIMER_IDS.includes(id) || ((action === 'undo' || action === 'query') && id === 'all');
        if (!idOk || !TIMER_ACTIONS.has(action)) {
          return sendJson(res, 404, { ok: false, message: '그 타이머 동작은 없어요.' });
        }
        const body = await readJson(req);
        const result = await executor.execute({ route: 'timer', target: id, action, params: body });
        const { status, ...payload } = result;
        const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 200;
        return sendJson(res, httpStatus, { ...payload, usedAi: false });
      }

      if (req.method === 'GET' && pathname === '/api/relay/pending') {
        if (!requireAuth(req, res, relayAuthorized(req), '릴레이 키가 필요해요.')) return undefined;
        const peek = url.searchParams.get('peek') === '1';
        const commands = relay.pending({ peek });
        if (!peek) store.save();
        return sendJson(res, 200, { ok: true, commands });
      }

      if (req.method === 'POST' && pathname === '/api/relay/result') {
        if (!requireAuth(req, res, relayAuthorized(req), '릴레이 키가 필요해요.')) return undefined;
        const body = await readJson(req);
        const id = typeof body.id === 'string' ? body.id : '';
        if (!id) return sendJson(res, 400, { ok: false, message: 'id가 필요해요.' });
        const result = relay.complete({ id, ok: body.ok, message: body.message, state: body.state });
        if (!result.ok) return sendJson(res, 404, { ok: false, message: '그 명령을 찾지 못했어요.', id });
        const t = now();
        const alerts = buildAlerts(state, { now: t, soonMinutes: config.soonMinutes }).alerts;
        return sendJson(res, 200, {
          ok: true,
          id,
          devices: snapshotDevices(state, t),
          agents: snapshotAgents(state),
          mascot: mascot.view(state, alerts[0] || null),
        });
      }

      if (req.method === 'POST' && pathname === '/api/norr/incoming') {
        if (!requireAuth(req, res, inboundAuthorized(req), '방 열쇠가 필요해요.')) return undefined;
        const body = await readJson(req);
        const texts = [];
        if (typeof body.text === 'string') texts.push(body.text);
        if (body.message && typeof body.message.text === 'string') texts.push(body.message.text);
        if (Array.isArray(body.messages)) {
          for (const message of body.messages) if (message && typeof message.text === 'string') texts.push(message.text);
        }
        if (!texts.length) return sendJson(res, 400, { ok: false, message: 'text가 필요해요.' });
        let applied = 0;
        let ignored = 0;
        const results = [];
        for (const text of texts) {
          const result = relay.handleIncoming(text);
          if (result.ok) applied += 1;
          else if (result.ignored) ignored += 1;
          results.push({ ok: Boolean(result.ok), id: result.id || result.command?.id || null, ignored: Boolean(result.ignored), code: result.code || null });
        }
        return sendJson(res, 200, { ok: true, applied, ignored, results });
      }

      if (req.method === 'GET' && pathname === '/api/devices') {
        return sendJson(res, 200, {
          ok: true,
          devices: snapshotDevices(state, now()),
          agents: snapshotAgents(state),
          haConnected: ha.configured,
          thinq: thinq.status(),
        });
      }

      /* ---------------------------------------------- LG ThinQ 공식 API (실기기) */

      if (req.method === 'GET' && (pathname === '/api/thinq' || pathname === '/api/thinq/devices')) {
        const snap = await thinq.snapshot({ refresh: url.searchParams.get('refresh') === '1' });
        return sendJson(res, 200, {
          ...snap,
          cards: thinqCards(snap),
          /** 공식 API에 없는 ThinQ 앱 기기 — 링콩 릴레이로 조작한다. */
          appDevices: snapshotAppDevices(state),
          message: snap.configured
            ? snap.ok
              ? `${snap.count}대 중 ${snap.onlineCount}대가 연결되어 있어요.`
              : snap.message
            : 'LG ThinQ 토큰이 아직 설정되지 않았어요.',
        });
      }

      if (req.method === 'GET' && pathname === '/api/app-devices') {
        return sendJson(res, 200, { ok: true, devices: snapshotAppDevices(state) });
      }

      /* ------------------------------------------- 다산지앤지 홈브레인 (조명·콘센트·난방) */

      if (req.method === 'GET' && pathname === '/api/homebrain') {
        const snap = await homebrain.snapshot({ refresh: url.searchParams.get('refresh') === '1' });
        return sendJson(res, 200, {
          ...snap,
          deviceCount: snap.lights.length + snap.sockets.length + snap.heating.length,
        });
      }

      /**
       * 홈브레인 제어 — 화면 카드가 직접 부른다.
       * 본문: { type:'light'|'socket'|'heating', room:'living'|'bedroom1'|2, unit?:1, action, params? }
       * 실제 쓰기는 실행기를 거쳐 명령 기록·말풍선·안전 규칙을 그대로 적용받는다.
       */
      if (req.method === 'POST' && pathname === '/api/homebrain/control') {
        const body = await readJson(req);
        const kind = String(body.type || body.kind || '').trim().toLowerCase();
        const room = body.room === undefined || body.room === null || body.room === '' ? 'living' : body.room;
        const result = await executor.execute({
          route: 'homebrain',
          target: `homebrain.${kind}.${room}`,
          action: body.action,
          params: { ...body, unit: body.unit },
        });
        const { status, ...payload } = result;
        const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 200;
        return sendJson(res, httpStatus, payload);
      }

      /* ------------------------------------------- Home Assistant (HA_BASE_URL · HA_TOKEN) */

      /** 연결 확인 — HA_BASE_URL·HA_TOKEN이 없으면 200에 configured:false를 돌려준다. */
      if (req.method === 'GET' && pathname === '/api/ha/health') {
        return sendJson(res, 200, await ha.health());
      }

      /** 기기 목록 — light·switch·climate·media_player·fan·cover·sensor·binary_sensor만 정리해 돌려준다. */
      if (req.method === 'GET' && pathname === '/api/ha/devices') {
        const snap = await ha.devices({ refresh: url.searchParams.get('refresh') === '1' });
        return sendJson(res, 200, snap);
      }

      /** HA 제어 — entity_id·action을 검증(허용 목록·숫자 범위)한 뒤에만 서비스를 부른다. */
      if (req.method === 'POST' && pathname === '/api/ha/control') {
        const body = await readJson(req);
        const result = await ha.control(body);
        const { status, ...payload } = result;
        const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 200;
        return sendJson(res, httpStatus, payload);
      }

      if (req.method === 'GET' && pathname === '/api/thinq/status') {
        return sendJson(res, 200, { ok: true, ...thinq.status() });
      }

      /* ------------------------------------------- 거실 LG TV (WOL + webOS LAN) */

      /** TV 연결 상태 — IP·포트·페어링 여부만. 키 값은 절대 나가지 않는다. */
      if (req.method === 'GET' && pathname === '/api/tv') {
        return sendJson(res, 200, {
          ok: true,
          tv: {
            ...webos.status(),
            wol: { configured: Boolean(wol.tv && wol.tv.configured) },
            state: { ...state.devices.tv },
            actions: ['turn_on', 'turn_off', 'volume_set', 'volume_step', 'volume_mute', 'select_source', 'launch_app'],
            apps: TV_APPS.map((app) => ({ id: app.id, label: app.label })),
          },
        });
      }

      /* ------------------------------------------- 아이패드 충전 컷 (배터리 · 스마트 플러그) */

      /**
       * 배터리 잔량 보고 — 아이패드 단축어·화면이 POST 한다.
       * 본문: { level: 0~100, charging?: boolean, source?: 'shortcut' }
       * 80% 이상이면 플러그를 끄고, 30% 이하이면 켜는 규칙을 바로 돌린다.
       */
      if (req.method === 'POST' && (pathname === '/api/ipad/battery' || pathname === '/api/charge/battery')) {
        const body = await readJson(req);
        const result = await charge.report(body);
        const { status, ...payload } = result;
        const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 200;
        return sendJson(res, httpStatus, payload);
      }

      /** 충전 컷 상태 — 지금 잔량·플러그·규칙·최근 이력. */
      if (req.method === 'GET' && (pathname === '/api/ipad/charge' || pathname === '/api/charge')) {
        return sendJson(res, 200, charge.snapshot());
      }

      /** 충전 컷 수동 조작·설정 — { action:'on'|'off'|'auto', offAt?, onAt?, enabled? } */
      if (req.method === 'POST' && (pathname === '/api/ipad/charge' || pathname === '/api/charge')) {
        const body = await readJson(req);
        const result = await charge.control(body);
        const { status, ...payload } = result;
        const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 200;
        return sendJson(res, httpStatus, payload);
      }

      /** 충전 컷 이력 — 오래된 것부터 보고 싶으면 ?order=asc. */
      if (req.method === 'GET' && (pathname === '/api/ipad/charge/history' || pathname === '/api/charge/history')) {
        const limit = Number(url.searchParams.get('limit'));
        const list = charge.history({ limit: Number.isFinite(limit) ? limit : 50 });
        return sendJson(res, 200, {
          ok: true,
          count: list.length,
          history: url.searchParams.get('order') === 'asc' ? [...list].reverse() : list,
        });
      }

      /** 완료 알림 이벤트 — 앱이 다시 열렸을 때도 놓치지 않게 따로 준다. */
      if (req.method === 'GET' && pathname === '/api/thinq/events') {
        return sendJson(res, 200, { ok: true, events: thinq.events(), syncedAt: iso(now()) });
      }

      /** 전력 사용량 — 지원하지 않는 기기는 조용히 빼고 알려 준다(화면에서 숨김). */
      if (req.method === 'GET' && pathname === '/api/thinq/energy') {
        if (!thinq.configured) {
          return sendJson(res, 200, { ok: true, configured: false, devices: [], unsupported: [], message: 'LG ThinQ 토큰이 아직 설정되지 않았어요.' });
        }
        const list = await thinq.listDevices();
        if (!list.ok) {
          return sendJson(res, 200, { ok: true, configured: true, devices: [], unsupported: [], message: list.message || 'LG ThinQ 목록을 불러오지 못했어요.' });
        }
        const devices = [];
        const unsupported = [];
        const refreshEnergy = url.searchParams.get('refresh') === '1';
        const results = await mapLimit(list.devices, 4, (device) => thinq.energy(device.deviceId, { refresh: refreshEnergy }));
        list.devices.forEach((device, index) => {
          const result = results[index];
          if (!result || !result.ok) {
            unsupported.push({ deviceId: device.deviceId, alias: device.alias, code: (result && result.code) || 'unsupported_feature' });
            return;
          }
          devices.push({
            deviceId: device.deviceId,
            alias: device.alias,
            kind: device.kind,
            typeLabel: device.typeLabel,
            yesterdayWh: result.yesterdayWh,
            thisMonthWh: result.thisMonthWh,
            yesterdayKwh: result.yesterdayKwh,
            thisMonthKwh: result.thisMonthKwh,
            syncedAt: result.syncedAt,
          });
        });
        return sendJson(res, 200, {
          ok: true,
          configured: true,
          devices,
          unsupported,
          message: devices.length ? `${devices.length}대의 전력 사용량을 읽었어요.` : '전력 사용량을 제공하는 기기가 없어요.',
        });
      }

      const thinqMatch = pathname.match(/^\/api\/thinq\/devices\/([A-Za-z0-9_-]{1,96})(?:\/(power|control|temperature|mode|wind|refrigeration|energy|events|course|profile))?$/);
      if (thinqMatch) {
        const deviceId = thinqMatch[1];
        const action = thinqMatch[2] || null;

        if (!action && req.method === 'GET') {
          const list = await thinq.listDevices();
          const device = list.ok ? list.devices.find((d) => d.deviceId === deviceId) : null;
          if (!device) return sendJson(res, 404, { ok: false, code: 'device_not_found', message: '그 기기를 찾지 못했어요.' });
          const state = await thinq.getState(deviceId);
          if (!state.ok) {
            return sendJson(res, 502, { ok: false, code: state.code, message: state.message, device });
          }
          return sendJson(res, 200, {
            ok: true,
            device,
            state: state.state,
            summary: summarizeState(device.deviceType, state.state),
            stateText: describeState(device.deviceType, summarizeState(device.deviceType, state.state)),
            power: powerCapability(device.deviceType),
          });
        }

        if (action === 'power' && req.method === 'POST') {
          const body = await readJson(req);
          const on = body && typeof body.on === 'boolean' ? body.on : null;
          if (on === null) return sendJson(res, 400, { ok: false, code: 'invalid_payload', message: 'on(켜기·끄기) 값을 true/false로 보내 주세요.' });
          const result = await thinq.setPower(deviceId, on);
          if (!result.ok) {
            const status = ['invalid_payload', 'unsupported_power', 'device_not_found'].includes(result.code) ? 400 : 502;
            return sendJson(res, status, { ok: false, code: result.code, message: result.message, device: result.device || null });
          }
          return sendJson(res, 200, {
            ok: true,
            device: { id: result.device.deviceId, alias: result.device.alias },
            powered: Boolean(result.powered),
            message: `${result.device.alias} 전원을 ${on ? '켰어요' : '껐어요'}.`,
          });
        }

        if (action === 'control' && req.method === 'POST') {
          const body = await readJson(req);
          const payload = body && typeof body.payload === 'object' && body.payload ? body.payload : body;
          const result = await thinq.control(deviceId, payload);
          if (!result.ok) {
            const status = result.code === 'invalid_payload' ? 400 : result.code === 'device_not_found' ? 404 : 502;
            return sendJson(res, status, { ok: false, code: result.code, message: result.message });
          }
          return sendJson(res, 200, { ok: true, sent: result.payload, message: 'LG ThinQ로 제어 명령을 보냈어요.' });
        }

        /** 기기 프로필에서 확인한 지원 코스 — 화면 드롭다운·음성 코스 선택이 같은 목록을 쓴다. */
        if (action === 'profile' && req.method === 'GET') {
          const list = await thinq.listDevices();
          const device = list.ok ? list.devices.find((d) => d.deviceId === deviceId) : null;
          if (!device) return sendJson(res, 404, { ok: false, code: 'device_not_found', message: '그 기기를 찾지 못했어요.' });
          const info = await thinq.profileCourses(deviceId, { refresh: url.searchParams.get('refresh') === '1' });
          return sendJson(res, 200, {
            ok: true,
            device: { id: device.deviceId, alias: device.alias, kind: device.kind },
            courses: info.courses,
            canStart: Boolean(info.start),
            message: info.courses.length ? `${info.courses.length}개의 코스를 찾았어요.` : `${device.alias}가 지원 코스를 알려주지 않았어요.`,
          });
        }

        /** 코스 실행 — { group, key, value } 또는 값·이름만({ value: '표준' }). */
        if (action === 'course' && req.method === 'POST') {
          const body = await readJson(req);
          const input = body && typeof body === 'object' ? body : {};
          const result = await thinq.setCourse(deviceId, {
            group: input.group,
            key: input.key,
            value: input.value ?? input.course,
            label: input.label,
            refresh: url.searchParams.get('refresh') === '1',
          });
          if (!result.ok) {
            const status = result.code === 'device_not_found' ? 404
              : result.code === 'invalid_payload' || result.code === 'unsupported_feature' ? 400
                : 502;
            const message = result.code === 'unsupported_feature'
              ? '그 기기에서 쓸 수 있는 코스를 찾지 못했어요.'
              : result.message;
            return sendJson(res, status, { ok: false, code: result.code, message, courses: result.courses || undefined });
          }
          const name = result.course ? result.course.label : null;
          return sendJson(res, 200, {
            ok: true,
            device: { id: result.device.deviceId, alias: result.device.alias },
            course: result.course,
            started: result.started,
            sent: result.sent,
            message: result.started
              ? (name ? `${result.device.alias}를 ${name} 코스로 시작했어요.` : `${result.device.alias}를 시작했어요.`)
              : `${result.device.alias}에 ${name || '고른'} 코스를 보냈어요.`,
          });
        }

        if (action === 'temperature' && req.method === 'POST') {
          const body = await readJson(req);
          const result = await thinq.setTemperature(deviceId, body && body.temperature);
          if (!result.ok) {
            const status = result.code === 'device_not_found' ? 404 : result.code === 'invalid_payload' || result.code === 'unsupported_feature' ? 400 : 502;
            const message = result.code === 'invalid_payload' ? '온도를 18~30도 사이로 보내 주세요.' : result.message;
            return sendJson(res, status, { ok: false, code: result.code, message });
          }
          return sendJson(res, 200, {
            ok: true,
            device: { id: result.device.deviceId, alias: result.device.alias },
            targetTemp: result.targetTemp,
            message: `${result.device.alias} 온도를 ${result.targetTemp}도로 맞췄어요.`,
          });
        }

        if (action === 'mode' && req.method === 'POST') {
          const body = await readJson(req);
          const result = await thinq.setJobMode(deviceId, body && body.mode);
          if (!result.ok) {
            const status = result.code === 'device_not_found' ? 404 : result.code === 'invalid_payload' || result.code === 'unsupported_feature' ? 400 : 502;
            const message = result.code === 'invalid_payload' ? '모드는 냉방·제습·송풍·자동 중 하나로 보내 주세요.' : result.message;
            return sendJson(res, status, { ok: false, code: result.code, message });
          }
          return sendJson(res, 200, {
            ok: true,
            device: { id: result.device.deviceId, alias: result.device.alias },
            mode: result.mode,
            message: `${result.device.alias}를 ${acJobModeLabel(result.mode)} 모드로 바꿨어요.`,
          });
        }

        if (action === 'wind' && req.method === 'POST') {
          const body = await readJson(req);
          const result = await thinq.setWindStrength(deviceId, body && (body.wind || body.strength));
          if (!result.ok) {
            const status = result.code === 'device_not_found' ? 404 : result.code === 'invalid_payload' || result.code === 'unsupported_feature' ? 400 : 502;
            const message = result.code === 'invalid_payload' ? '바람은 약·중·강·자동 중 하나로 보내 주세요.' : result.message;
            return sendJson(res, status, { ok: false, code: result.code, message });
          }
          return sendJson(res, 200, {
            ok: true,
            device: { id: result.device.deviceId, alias: result.device.alias },
            wind: result.wind,
            message: `${result.device.alias} 바람을 ${AC_WIND_LABELS[result.wind] || result.wind}으로 맞췄어요.`,
          });
        }

        if (action === 'refrigeration' && req.method === 'POST') {
          const body = await readJson(req);
          const result = await thinq.setRefrigerationTemperature(deviceId, body && (body.location || body.part), body && body.temperature);
          if (!result.ok) {
            const status = result.code === 'device_not_found' ? 404 : result.code === 'invalid_payload' || result.code === 'unsupported_feature' ? 400 : 502;
            const message = result.code === 'invalid_payload' ? '냉장실(1~7도)·냉동실(-23~-15도) 온도를 확인해 주세요.' : result.message;
            return sendJson(res, status, { ok: false, code: result.code, message });
          }
          const label = result.location === 'FREEZER' ? '냉동실' : '냉장실';
          return sendJson(res, 200, {
            ok: true,
            device: { id: result.device.deviceId, alias: result.device.alias },
            location: result.location,
            targetTemp: result.targetTemp,
            message: `${result.device.alias} ${label} 온도를 ${result.targetTemp}도로 맞췄어요.`,
          });
        }

        if (action === 'energy' && req.method === 'GET') {
          const list = await thinq.listDevices();
          const device = list.ok ? list.devices.find((d) => d.deviceId === deviceId) : null;
          if (!device) return sendJson(res, 404, { ok: false, code: 'device_not_found', message: '그 기기를 찾지 못했어요.' });
          const result = await thinq.energy(deviceId, { refresh: url.searchParams.get('refresh') === '1' });
          if (!result.ok) {
            if (result.code === 'unsupported_feature') {
              return sendJson(res, 200, { ok: true, supported: false, device: { id: device.deviceId, alias: device.alias }, message: `${device.alias}는 전력 사용량을 제공하지 않아요.` });
            }
            return sendJson(res, 502, { ok: false, code: result.code, message: result.message });
          }
          return sendJson(res, 200, { ok: true, supported: true, device: { id: device.deviceId, alias: device.alias }, ...result });
        }

        return sendJson(res, 405, { ok: false, message: '지원하지 않는 메서드예요.' });
      }

      /* ---------------------------------------------- 대기 화면 · 디지털 액자 */

      if (req.method === 'GET' && pathname === '/api/standby') {
        return sendJson(res, 200, { ok: true, time: iso(now()), ...(await standbySummary()) });
      }

      if (req.method === 'GET' && pathname === '/api/dday') {
        return sendJson(res, 200, { ok: true, items: snapshotDday(state, { now: now(), timeZone: config.timezone }) });
      }

      if (req.method === 'POST' && pathname === '/api/dday') {
        const body = await readJson(req);
        const result = addDday(state, body, { now: now() });
        if (!result.ok) return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
        store.save();
        return sendJson(res, 201, {
          ok: true,
          item: ddayView(result.item),
          items: snapshotDday(state, { now: now(), timeZone: config.timezone }),
          message: `D-day '${result.item.title}'을(를) 담았어요.`,
        });
      }

      const ddayMatch = pathname.match(/^\/api\/dday\/([A-Za-z0-9_-]{1,48})(\/delete)?$/);
      if (ddayMatch && req.method === 'POST') {
        const id = ddayMatch[1];
        if (ddayMatch[2]) {
          const result = removeDday(state, id);
          if (!result.ok) return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
          store.save();
          return sendJson(res, 200, { ok: true, id, items: snapshotDday(state, { now: now(), timeZone: config.timezone }), message: 'D-day를 지웠어요.' });
        }
        const body = await readJson(req);
        const result = updateDday(state, id, body, { now: now() });
        if (!result.ok) return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
        store.save();
        return sendJson(res, 200, {
          ok: true,
          item: ddayView(result.item),
          items: snapshotDday(state, { now: now(), timeZone: config.timezone }),
          message: 'D-day를 고쳤어요.',
        });
      }

      if (req.method === 'GET' && pathname === '/api/schedule') {
        const date = url.searchParams.get('date');
        // 날짜를 지정하면 그 하루치만, 비우면 오늘치 + 이번 주(upcomingEvents).
        if (date) {
          const day = snapshotDay(state, { date, now: now(), timeZone: config.timezone });
          return sendJson(res, 200, { ok: true, date: day.date, events: day.events });
        }
        return sendJson(res, 200, { ok: true, ...schedulePayload() });
      }

      if (req.method === 'POST' && pathname === '/api/schedule') {
        const body = await readJson(req);
        const result = await addEventEverywhere({ state, config, timetree, body, now });
        if (!result.ok) return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
        store.save();
        return sendJson(res, 201, {
          ok: true,
          item: result.item,
          ...schedulePayload(),
          message: result.message,
          warning: result.warning || null,
          timetree: result.timetree || null,
        });
      }

      /* --------------------------------------------- 타임트리(TimeTree) 연동 */

      if (req.method === 'GET' && pathname === '/api/timetree/status') {
        return sendJson(res, 200, { ok: true, ...timetree.status() });
      }

      if (req.method === 'POST' && pathname === '/api/timetree/config') {
        const body = await readJson(req);
        const saved = timetree.saveConfig(body);
        if (!saved.ok) {
          return sendJson(res, saved.status || 400, {
            ok: false,
            code: saved.code || null,
            message: saved.message,
            timetree: timetree.status(),
          });
        }
        let calendars = saved.calendars;
        let warning = null;
        if (saved.timetree.enabled && saved.timetree.mode === 'session' && saved.timetree.session.saved && body.syncNow !== true) {
          const refreshed = await timetree.refreshCalendars();
          if (refreshed.calendars) calendars = refreshed.calendars;
          if (!refreshed.ok) warning = refreshed.message;
        }
        let sync = null;
        if (body.syncNow === true && saved.timetree.enabled) {
          const result = await timetree.sync({ reason: 'config' });
          sync = { ok: result.ok, code: result.code || null, message: result.message || null, counts: result.counts || null };
        }
        return sendJson(res, 200, {
          ok: true,
          message: saved.message,
          warning,
          timetree: timetree.status(),
          calendars,
          sync,
          removedEvents: saved.removedEvents || 0,
          ...schedulePayload(),
        });
      }

      // 수동 새로고침 — `/api/schedule/sync`(금콩 요청 alias)와 `/api/timetree/sync` 둘 다 같은 동작.
      if (req.method === 'POST' && (pathname === '/api/timetree/sync' || pathname === '/api/schedule/sync')) {
        const result = await timetree.sync({ reason: 'manual' });
        const day = snapshotDay(state, { now: now(), timeZone: config.timezone });
        if (!result.ok) {
          return sendJson(res, 200, {
            ok: false,
            code: result.code || null,
            message: result.message,
            needsReconnect: Boolean(result.needsReconnect),
            timetree: result.timetree || timetree.status(),
            date: day.date,
            events: day.events,
            upcomingEvents: snapshotUpcoming(state, { now: now(), timeZone: config.timezone }).events,
          });
        }
        const c = result.counts || { added: 0, updated: 0, removed: 0, total: 0 };
        return sendJson(res, 200, {
          ok: true,
          message: `타임트리 일정을 맞췄어요. (새로 ${c.added} · 고침 ${c.updated} · 지움 ${c.removed})`,
          counts: c,
          warning: result.warning || null,
          timetree: result.timetree || timetree.status(),
          ...schedulePayload(),
        });
      }

      const eventMatch = pathname.match(/^\/api\/schedule\/([A-Za-z0-9_-]{1,48})(\/delete)?$/);
      if (eventMatch && req.method === 'POST') {
        const id = eventMatch[1];
        if (eventMatch[2]) {
          const result = removeEvent(state, id);
          if (!result.ok) return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
          store.save();
          return sendJson(res, 200, { ok: true, id, ...schedulePayload(), message: '일정을 지웠어요.' });
        }
        const body = await readJson(req);
        const result = updateEvent(state, id, body, { now: now() });
        if (!result.ok) return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
        store.save();
        return sendJson(res, 200, { ok: true, item: result.item, ...schedulePayload(), message: '일정을 고쳤어요.' });
      }

      /* ---------------------------------------------- 시간 예약(루틴) */

      /** 목록 응답 — 화면이 그리는 값(기기·동작 이름, 다음 실행 시각)까지 함께 준다. */
      const routinesView = (t = now()) => routines.list(t);
      const routineView = (id, t = now()) => routinesView(t).find((item) => item.id === id) || null;

      if (req.method === 'GET' && pathname === '/api/routines') {
        const t = now();
        return sendJson(res, 200, {
          ok: true,
          time: iso(t),
          timezone: config.timezone,
          routines: routinesView(t),
          targets: ROUTINE_TARGETS,
          limit: ROUTINE_LIMIT,
        });
      }

      if (req.method === 'POST' && pathname === '/api/routines') {
        const body = await readJson(req);
        const result = routines.add(body);
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
        }
        store.save();
        return sendJson(res, 201, {
          ok: true,
          item: routineView(result.item.id),
          routines: routinesView(),
          message: `'${result.item.name}' 예약을 만들었어요.`,
        });
      }

      const routineMatch = pathname.match(/^\/api\/routines\/([A-Za-z0-9_-]{1,48})(\/delete)?$/);
      if (routineMatch && (req.method === 'PATCH' || (req.method === 'POST' && !routineMatch[2]))) {
        const body = await readJson(req);
        const result = routines.update(routineMatch[1], body);
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
        }
        store.save();
        return sendJson(res, 200, {
          ok: true,
          item: routineView(result.item.id),
          routines: routinesView(),
          message: result.item.enabled ? `'${result.item.name}' 예약을 다시 켰어요.` : `'${result.item.name}' 예약을 일시정지했어요.`,
        });
      }

      // 지우기는 DELETE(정식)와 POST …/delete(예전 프런트·DELETE를 못 보내는 브라우저) 둘 다 받는다.
      if (routineMatch && (req.method === 'DELETE' || routineMatch[2])) {
        const result = routines.remove(routineMatch[1]);
        if (!result.ok) {
          return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
        }
        store.save();
        return sendJson(res, 200, { ok: true, id: result.id, routines: routinesView(), message: '예약을 지웠어요.' });
      }

      /* ------------------------------------- 매크로드로이드(MacroDroid Pro) 웹훅 */

      /** 화면이 그릴 설정 — Device ID·토큰 원문은 나가지 않는다(마스킹만). */
      if (req.method === 'GET' && pathname === '/api/macrodroid/config') {
        return sendJson(res, 200, { ok: true, ...macrodroid.publicInfo() });
      }

      if (req.method === 'POST' && pathname === '/api/macrodroid/config') {
        const body = await readJson(req);
        const result = macrodroid.updateConfig(body);
        if (!result.ok) {
          return sendJson(res, 400, { ok: false, code: result.code || null, message: result.message, problems: result.problems || [] });
        }
        office.add('[매크로] 매크로드로이드 설정을 저장했어요.');
        store.save();
        return sendJson(res, 200, {
          ok: true,
          ...result.info,
          message: result.message,
          /** 새로 만든 역방향 토큰만 이 응답에서 한 번 보여 준다. */
          ...(result.secret ? { webhookSecretValue: result.secret } : {}),
        });
      }

      /** 특정 매크로 한 번 쏘아 보기 — 폰에 매크로가 잘 닿는지 확인할 때 쓴다. */
      if (req.method === 'POST' && pathname === '/api/macrodroid/test') {
        const body = await readJson(req);
        const key = typeof body.key === 'string' ? body.key.trim() : '';
        const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : '';
        const params = body.params && typeof body.params === 'object' ? body.params : {};
        if (!key && !identifier) return sendJson(res, 400, { ok: false, message: 'key 또는 identifier가 필요해요.' });
        const result = await macrodroid.test({ key, identifier, params });
        if (result.code === 'not_configured') {
          return sendJson(res, 400, { ok: false, code: result.code, message: result.message, ...macrodroid.publicInfo() });
        }
        if (result.code === 'unknown_macro' || result.code === 'invalid_identifier' || result.code === 'no_identifier') {
          return sendJson(res, 400, { ok: false, code: result.code, message: result.message, ...macrodroid.publicInfo() });
        }
        if (result.ok) office.add(`[매크로] ${result.identifier} 테스트 신호를 보냈어요.`);
        return sendJson(res, 200, {
          ok: Boolean(result.ok),
          status: result.status || 0,
          identifier: result.identifier || '',
          message: result.message,
          ...(result.info || {}),
        });
      }

      /**
       * 폰 → 홈허브 (귀가·알림 같은 역방향 이벤트).
       * 토큰이 없거나 틀리면 아무것도 기록하지 않는다 — 열린 입구를 만들지 않는다.
       */
      if (req.method === 'POST' && pathname === '/api/macrodroid/event') {
        const check = macrodroid.verifyEventSecret(headerValue(req, 'x-macrodroid-secret'));
        if (check !== 'ok') {
          return sendJson(res, 401, {
            ok: false,
            code: check,
            message: check === 'missing_secret'
              ? '역방향 이벤트 토큰이 아직 없어요. 제어판에서 먼저 만들어 주세요.'
              : '토큰이 맞지 않아요.',
          });
        }
        const body = await readJson(req);
        const event = macrodroid.acceptEvent(body);
        const label = event.event || '이벤트';
        office.add(`[매크로] 폰에서 ${label}${event.value ? ` · ${event.value}` : ''}`);
        store.save();
        return sendJson(res, 200, { ok: true, event, receivedAt: iso(now()) });
      }

      /* ------------------------------------- 디지털 액자 사진 · 액자 설정 */
      // `/api/frame/photos`가 정식 이름이고, PR #7의 `/api/photos`도 그대로 받는다.
      if (req.method === 'GET' && (pathname === '/api/frame/photos' || pathname === '/api/photos')) {
        return sendJson(res, 200, {
          ok: true,
          photos: photos.list(),
          slideshow: slideshowPayload(),
          limit: config.photoLimit,
          maxBytes: config.frameMaxBytes,
        });
      }

      if (req.method === 'GET' && pathname === '/api/frame/settings') {
        return sendJson(res, 200, { ok: true, slideshow: slideshowPayload() });
      }

      if (req.method === 'POST' && pathname === '/api/frame/settings') {
        const body = await readJson(req);
        const wanted = Number(body.intervalSec);
        if (!Number.isFinite(wanted)) {
          return sendJson(res, 400, {
            ok: false,
            code: 'invalid_interval',
            message: `사진 넘기는 간격은 ${config.frameSlideshowMinSec}~${config.frameSlideshowMaxSec}초 사이 숫자로 보내 주세요.`,
          });
        }
        const sec = Math.min(config.frameSlideshowMaxSec, Math.max(config.frameSlideshowMinSec, Math.round(wanted)));
        state.frame = { ...(state.frame || {}), intervalSec: sec };
        store.save();
        return sendJson(res, 200, {
          ok: true,
          slideshow: slideshowPayload(),
          message: `사진을 ${sec}초마다 넘겨요.`,
        });
      }

      if (req.method === 'POST' && (pathname === '/api/frame/photos' || pathname === '/api/photos')) {
        const mime = headerValue(req, 'content-type').split(';')[0].trim().toLowerCase();
        if (!PHOTO_TYPES.includes(mime)) {
          return sendJson(res, 415, { ok: false, message: '사진은 image/jpeg · image/png · image/webp 형식만 올릴 수 있어요.' });
        }
        if (!hasBody(req)) return sendJson(res, 400, { ok: false, message: '사진 데이터가 비어 있어요.' });
        const buffer = await readRaw(req, {
          limit: config.frameMaxBytes,
          tooLargeMessage: () => `사진이 너무 커요. (최대 ${Math.round(config.frameMaxBytes / (1024 * 1024))}MB)`,
        });
        if (!detectImageType(buffer)) {
          return sendJson(res, 415, { ok: false, message: '사진 파일이 아니에요. JPG · PNG · WebP만 올릴 수 있어요.' });
        }
        const name = url.searchParams.get('name') || '';
        const result = photos.add({ buffer, mime, name });
        if (!result.ok) return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
        return sendJson(res, 201, {
          ok: true,
          photo: result.photo,
          photos: photos.list(),
          slideshow: slideshowPayload(),
          message: '사진을 디지털 액자에 올렸어요.',
        });
      }

      const photoFileMatch = pathname.match(/^\/api\/(?:frame\/)?photos\/([A-Za-z0-9_-]{1,48})\/file$/);
      if (photoFileMatch && (req.method === 'GET' || req.method === 'HEAD')) {
        const found = photos.open(photoFileMatch[1]);
        if (!found) return sendJson(res, 404, { ok: false, message: '그 사진을 찾지 못했어요.' });
        res.writeHead(200, {
          'Content-Type': found.mime,
          'Content-Length': found.size,
          'Cache-Control': 'private, max-age=300',
          Vary: 'Origin',
          ...(res.homehubCors || {}),
          ...(res.homehubSetCookie ? { 'Set-Cookie': res.homehubSetCookie } : {}),
        });
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(found.file).pipe(res);
        return undefined;
      }

      // 지우기는 DELETE(정식)와 POST …/delete(예전 프런트·DELETE를 못 보내는 브라우저) 둘 다 받는다.
      const photoDeleteMatch = pathname.match(/^\/api\/(?:frame\/)?photos\/([A-Za-z0-9_-]{1,48})(\/delete)?$/);
      if (photoDeleteMatch && (req.method === 'DELETE' || photoDeleteMatch[2])) {
        const result = photos.remove(photoDeleteMatch[1]);
        if (!result.ok) return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
        return sendJson(res, 200, {
          ok: true,
          id: result.id,
          photos: photos.list(),
          slideshow: slideshowPayload(),
          message: '사진을 지웠어요.',
        });
      }

      const photoMatch = pathname.match(/^\/api\/(?:frame\/)?photos\/([A-Za-z0-9_-]{1,48})$/);
      if (photoMatch && req.method === 'POST') {
        const body = await readJson(req);
        const result = photos.update(photoMatch[1], body);
        if (!result.ok) return sendJson(res, result.status || 400, { ok: false, code: result.code || null, message: result.message });
        return sendJson(res, 200, {
          ok: true,
          photo: result.photo,
          photos: photos.list(),
          slideshow: slideshowPayload(),
          message: '사진을 바꿨어요.',
        });
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { ok: false, message: '그 API는 없어요.' });
      }
      return sendJson(res, 404, { ok: false, message: '찾지 못했어요.' });
    } catch (error) {
      if (error?.code === 'invalid_json') return sendJson(res, 400, { ok: false, message: error.message });
      if (error?.code === 'too_large') return sendJson(res, 413, { ok: false, message: error.message });
      if (error?.code === 'aborted') return sendJson(res, 400, { ok: false, message: error.message });
      // TTS — 화면은 503을 받으면 브라우저 음성으로 조용히 내려간다.
      if (error?.code === 'tts_text_required' || error?.code === 'tts_voice_invalid' || error?.code === 'tts_bad_endpoint') {
        return sendJson(res, 400, { ok: false, code: error.code, message: error.message });
      }
      if (error?.code === 'tts_text_too_long') {
        return sendJson(res, 413, { ok: false, code: error.code, message: error.message, maxChars: tts.settings.maxChars || TTS_MAX_CHARS });
      }
      if (error?.code === 'tts_rate_limited') {
        res.setHeader('Retry-After', '60');
        return sendJson(res, 429, { ok: false, code: error.code, message: error.message });
      }
      if (typeof error?.code === 'string' && error.code.startsWith('tts_')) {
        return sendJson(res, 503, { ok: false, code: error.code, message: error.message });
      }
      return sendJson(res, 500, { ok: false, message: `서버에서 문제가 생겼어요. (${error?.message || 'unknown'})` });
    }
  }

  return {
    handler: (req, res) => {
      handle(req, res).catch((error) => {
        try {
          sendJson(res, 500, { ok: false, message: `서버에서 문제가 생겼어요. (${error?.message || 'unknown'})` });
        } catch {
          res.destroy();
        }
      });
    },
    store,
    state,
    mascot,
    weather,
    office,
    ha,
    wol,
    relay,
    executor,
    routines,
    photos,
    timetree,
    thinq,
    tts,
    aiChat,
    macrodroid,
    webos,
    plug,
    charge,
  };
}
