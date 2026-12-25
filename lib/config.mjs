/**
 * 환경변수 → 설정. 비밀값(HA 토큰, 방 열쇠)은 절대 코드·응답에 담지 않고
 * 여기서 읽어 서버 안에서만 쓴다.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 육아 타이머 기본 간격(분) — 신생아 사용 빈도에 맞춘 프리셋. TIMER_SOLID_MINUTES처럼 하나씩 바꿀 수 있다.
const TIMER_DEFAULTS = { feeding: 180, sleep: 150, diaper: 120, solid: 180, bath: 1440 };
const WEATHER_ICONS = new Set(['clear', 'partly', 'cloudy', 'rain', 'snow']);

function str(value) {
  if (typeof value === 'string') return value.trim();
  if (value === 0) return '0';
  return '';
}

function stripSlash(value) {
  return str(value).replace(/\/+$/, '');
}

function numberOrNull(value) {
  if (value === undefined || value === null) return null;
  const raw = str(value);
  if (raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function numberOr(value, fallback) {
  const n = numberOrNull(value);
  return n === null ? fallback : n;
}

/** 숫자를 min..max로 자른다(숫자가 아니면 min). */
function clampRange(value, min, max) {
  const n = typeof value === 'number' ? value : numberOrNull(value);
  if (n === null || !Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function boolOr(value, fallback = false) {
  const raw = str(value).toLowerCase();
  if (['1', 'true', 'yes', 'on', 'y'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off', 'n'].includes(raw)) return false;
  return fallback;
}

/**
 * CORS 허용 오리진. 더 이상 `*`는 쓰지 않는다.
 * ALLOWED_ORIGINS(권장)와 예전 이름 HOMEHUB_CORS_ORIGIN을 쉼표로 합쳐 읽는다.
 * 같은 호스트에서 온 요청은 목록에 없어도 허용된다(app.mjs).
 */
function parseAllowedOrigins(env) {
  const raw = [str(env.ALLOWED_ORIGINS), str(env.HOMEHUB_CORS_ORIGIN)].filter(Boolean).join(',');
  const list = [];
  for (const chunk of raw.split(',')) {
    const value = chunk.trim().replace(/\/+$/, '');
    if (!value || value === '*') continue;
    if (!list.includes(value)) list.push(value);
  }
  return list;
}

/** 'feeding=180,sleep=150' 같은 문자열과 개별 환경변수를 합친다. */
function parseTimerIntervals(env) {
  const intervals = { ...TIMER_DEFAULTS };
  const bulk = str(env.TIMER_INTERVALS);
  if (bulk) {
    for (const chunk of bulk.split(',')) {
      const [key, value] = chunk.split('=');
      const id = str(key).toLowerCase();
      const minutes = numberOrNull(value);
      if (id in intervals && minutes !== null && minutes > 0) intervals[id] = Math.round(minutes);
    }
  }
  for (const id of Object.keys(intervals)) {
    const single = numberOrNull(env[`TIMER_${id.toUpperCase()}_MINUTES`]);
    if (single !== null && single > 0) intervals[id] = Math.round(single);
  }
  return intervals;
}

/**
 * 설정을 만든다.
 * @param {Record<string, string|undefined>} env
 */
export function loadConfig(env = process.env) {
  const dataDir = path.resolve(ROOT, str(env.HOMEHUB_DATA_DIR) || 'data');
  const stateFile = str(env.HOMEHUB_STATE_FILE)
    ? path.resolve(ROOT, str(env.HOMEHUB_STATE_FILE))
    : path.join(dataDir, 'state.json');
  const icon = str(env.WEATHER_ICON).toLowerCase();
  // 충전 컷 기준 — 끄는 선이 켜는 선보다 반드시 위에 있어야 한다(아니면 규칙이 진동한다).
  const chargeOffAt = clampRange(numberOr(env.IPAD_CHARGE_OFF_AT, 80), 20, 100);
  const chargeOnAtRaw = clampRange(numberOr(env.IPAD_CHARGE_ON_AT, 30), 0, 95);
  const chargeOnAt = chargeOnAtRaw < chargeOffAt ? chargeOnAtRaw : Math.max(0, chargeOffAt - 10);
  const chargePlugRaw = str(env.IPAD_CHARGE_PLUG).toLowerCase();
  const chargePlug = ['homebrain', 'relay', 'none'].includes(chargePlugRaw) ? chargePlugRaw : 'none';

  return {
    root: ROOT,
    version: '0.1.0',
    timezone: str(env.HOMEHUB_TIMEZONE) || 'Asia/Seoul',
    port: numberOr(env.PORT, 8787),
    host: str(env.HOST) || '0.0.0.0',
    dataDir,
    stateFile,
    staticRoot: ROOT,
    mascotFile: path.join(ROOT, 'monchhichi-responses.json'),
    bodyLimit: 200 * 1024,
    /** 대기 화면 디지털 액자 — 사진은 JSON이 아니라 원본 바이트로 받는다. */
    frameDir: path.join(dataDir, 'frame-photos'),
    /** 예전(PR #7) 사진 폴더 — 있으면 data/frame-photos로 옮겨 이어 쓴다. */
    frameLegacyDir: path.join(dataDir, 'frame'),
    frameMaxBytes: numberOr(env.HOMEHUB_PHOTO_MAX_KB, 5 * 1024) * 1024,
    photoLimit: numberOr(env.HOMEHUB_PHOTO_LIMIT, 60),
    /** 사진이 여러 장일 때 넘기는 간격(초). 10~30초 사이로만 둔다. */
    frameSlideshowSec: clampRange(numberOr(env.HOMEHUB_FRAME_SLIDESHOW_SEC, 12), 10, 30),
    frameSlideshowMinSec: 10,
    frameSlideshowMaxSec: 30,
    /** 타임트리 연동 — 설정·세션 파일은 data/ 안에만 둔다(git 제외). */
    timetreeConfigFile: path.resolve(ROOT, str(env.HOMEHUB_TIMETREE_CONFIG_FILE) || path.join(dataDir, 'timetree-config.json')),
    timetreeSessionFile: path.resolve(ROOT, str(env.HOMEHUB_TIMETREE_SESSION_FILE) || path.join(dataDir, 'timetree-session.json')),
    timetreeUploadFile: path.resolve(ROOT, str(env.HOMEHUB_TIMETREE_ICS_FILE) || path.join(dataDir, 'timetree-upload.ics')),
    /** 매크로드로이드 웹훅 설정 — Device ID·역방향 토큰은 data/ 안에만 둔다(git 제외). */
    macrodroid: {
      configFile: path.resolve(ROOT, str(env.HOMEHUB_MACRODROID_CONFIG_FILE) || path.join(dataDir, 'macrodroid.json')),
      timeoutMs: clampRange(numberOr(env.HOMEHUB_MACRODROID_TIMEOUT_MS, 6000), 1000, 20000),
    },
    timetree: {
      apiBase: stripSlash(env.TIMETREE_API_BASE) || 'https://timetreeapp.com/api',
      timeoutMs: numberOr(env.TIMETREE_TIMEOUT_MS, 12000),
      syncOnStart: boolOr(env.TIMETREE_SYNC_ON_START, true),
    },
    officeLimit: numberOr(env.HOMEHUB_OFFICE_LIMIT, 12),
    soonMinutes: numberOr(env.TIMER_SOON_MINUTES, 15),
    pcBootMs: numberOr(env.PC_BOOT_MS, 8000),
    timerIntervals: parseTimerIntervals(env),
    /**
     * Home Assistant REST API — HA_BASE_URL(예전 HA_URL도 받는다) + HA_TOKEN이 있으면
     * 기기 상태 조회·제어를 실제로 하고, 없으면 configured:false로 아무 요청도 보내지 않는다.
     * 주소 끝의 `/`는 여기서 떼어 낸다.
     */
    ha: {
      url: stripSlash(env.HA_BASE_URL) || stripSlash(env.HA_URL),
      token: str(env.HA_TOKEN),
      timeoutMs: clampRange(numberOr(env.HA_TIMEOUT_MS, 4000), 500, 15000),
      /** 기기 목록·상태 캐시(1초~2분, 기본 10초) — AI·화면이 매번 HA를 부르지 않게 한다. */
      ttlMs: clampRange(numberOr(env.HA_CACHE_TTL_MS, 10_000), 1000, 120_000),
    },
    /** LG ThinQ Connect 공식 API — THINQ_TOKEN(PAT)이 있으면 실제 기기를 조회·제어한다. */
    thinq: {
      url: stripSlash(env.THINQ_URL) || 'https://api-kic.lgthinq.com',
      /** 예전 방식(홈허브→홈허브 프록시)을 쓸 때만 지정. 비우면 공식 API로 직접 보낸다. */
      proxyUrl: stripSlash(env.THINQ_PROXY_URL),
      token: str(env.THINQ_TOKEN),
      country: str(env.THINQ_COUNTRY) || 'KR',
      clientId: str(env.THINQ_CLIENT_ID) || 'taekyeong-homehub',
      /** 비밀값 아님 — LG가 공개한 ThinQ Connect 클라이언트 키. 바뀌면 env로 덮어쓴다. */
      apiKey: str(env.THINQ_API_KEY) || '',
      timeoutMs: numberOr(env.THINQ_TIMEOUT_MS, 8000),
      /** 기기 목록·상태 캐시(밀리초). 화면 폴링이 LG 쪽 요청을 몰리게 하지 않도록 둔다. */
      deviceTtlMs: numberOr(env.THINQ_DEVICE_TTL_MS, 120_000),
      snapshotTtlMs: numberOr(env.THINQ_SNAPSHOT_TTL_MS, 20_000),
      /** 전력 사용량 캐시(기본 6시간 — LG가 하루 한 번 갱신한다). */
      energyTtlMs: numberOr(env.THINQ_ENERGY_TTL_MS, 6 * 60 * 60_000),
      /** 완료 알림을 남길 시간(기본 30분). */
      eventTtlMs: numberOr(env.THINQ_EVENT_TTL_MS, 30 * 60_000),
    },
    /**
     * 다산지앤지 홈브레인 — 세대 조명·콘센트·난방을 클라우드로 직접 조회·제어한다.
     * 계정·비밀번호·단지 코드는 환경변수로만 받는다(응답·로그·화면에는 내보내지 않는다).
     * 비밀번호는 앱과 같이 SHA-256 hex로 만들어 보내고, 평문은 여기서만 쓴다.
     */
    homebrain: {
      apiBase: stripSlash(env.HOMEBRAIN_API_BASE) || 'https://api.dasangng.co.kr',
      account: str(env.HOMEBRAIN_ACCOUNT),
      password: str(env.HOMEBRAIN_PASSWORD),
      /** 이미 만들어 둔 SHA-256 hex를 넣어도 된다(있으면 평문보다 우선). */
      passwordSha256: str(env.HOMEBRAIN_PASSWORD_SHA256).toLowerCase(),
      aptNum: str(env.HOMEBRAIN_APT_NUM),
      /** 동·호수를 함께 보내야 하는 단지용(없으면 빼고 보낸다). */
      dong: str(env.HOMEBRAIN_DONG),
      ho: str(env.HOMEBRAIN_HO),
      profileNum: clampRange(numberOr(env.HOMEBRAIN_PROFILE_NUM, 0), 0, 9),
      /** 앱이 고정으로 보내는 User-Agent. 서버가 막을 때만 바꾼다. */
      userAgent: str(env.HOMEBRAIN_USER_AGENT) || 'Android_109',
      timeoutMs: clampRange(numberOr(env.HOMEBRAIN_TIMEOUT_MS, 8000), 1000, 30000),
      /** 화면 폴링이 홈브레인 쪽을 몰리게 하지 않도록 상태 캐시를 둔다(5초~5분, 기본 15초). */
      ttlMs: clampRange(numberOr(env.HOMEBRAIN_CACHE_TTL_MS, 15000), 5000, 300000),
    },
    wol: {
      mac: str(env.WOL_MAC),
      broadcast: str(env.WOL_BROADCAST) || '255.255.255.255',
      port: numberOr(env.WOL_PORT, 9),
      timeoutMs: numberOr(env.WOL_TIMEOUT_MS, 2000),
    },
    /**
     * 거실 LG TV — 켜기는 WOL(TV_MAC), 끄기·볼륨·앱 실행은 webOS LAN 직결(TV_IP).
     * `TV_WEBOS_KEY`는 TV가 허용해 준 페어링 키(비밀값) — 응답·로그·화면에 내보내지 않는다.
     */
    tv: {
      mac: str(env.TV_MAC),
      ip: str(env.TV_IP),
      /** 따로 두지 않으면 PC WOL과 같은 브로드캐스트·포트를 쓴다(같은 공유기). */
      broadcast: str(env.TV_WOL_BROADCAST) || str(env.WOL_BROADCAST) || '255.255.255.255',
      port: numberOr(env.TV_WOL_PORT, numberOr(env.WOL_PORT, 9)),
      timeoutMs: numberOr(env.TV_WOL_TIMEOUT_MS, numberOr(env.WOL_TIMEOUT_MS, 2000)),
      webos: {
        enabled: boolOr(env.TV_WEBOS, true),
        port: clampRange(numberOr(env.TV_WEBOS_PORT, 3001), 1, 65535),
        /** TLS(`wss://`)로 열어 둔 TV만 true. 기본은 평문 ws(집 안 LAN). */
        secure: boolOr(env.TV_WEBOS_SECURE, false),
        key: str(env.TV_WEBOS_KEY),
        timeoutMs: clampRange(numberOr(env.TV_WEBOS_TIMEOUT_MS, 4000), 500, 15000),
      },
    },
    /**
     * 아이패드 홈허브 충전 컷 — 배터리가 offAt(기본 80%) 이상이면 플러그를 끄고,
     * onAt(기본 30%) 이하이면 다시 켠다. 플러그는 어댑터(IPAD_CHARGE_PLUG)로 조작한다.
     */
    charge: {
      enabled: boolOr(env.IPAD_CHARGE_ENABLED, true),
      offAt: chargeOffAt,
      onAt: chargeOnAt,
      plug: {
        /** none(모름·기록만) | homebrain(홈브레인 콘센트) | relay(링콩 → LG ThinQ 앱) */
        type: chargePlug,
        room: str(env.IPAD_CHARGE_PLUG_ROOM) || 'living',
        unit: numberOrNull(env.IPAD_CHARGE_PLUG_UNIT),
        name: str(env.IPAD_CHARGE_PLUG_NAME) || '아이패드 충전 플러그',
      },
    },
    weather: {
      place: str(env.WEATHER_PLACE) || null,
      temp: numberOrNull(env.WEATHER_TEMP),
      cond: str(env.WEATHER_COND) || null,
      icon: WEATHER_ICONS.has(icon) ? icon : null,
      dust: str(env.WEATHER_DUST) || null,
      high: numberOrNull(env.WEATHER_HIGH),
      low: numberOrNull(env.WEATHER_LOW),
      /** 실시간(Open-Meteo) 조회. 값을 직접 지정했거나 0이면 통신하지 않는다. */
      live: boolOr(env.WEATHER_LIVE, true),
      /** 기본 좌표 — 대구 동구 신암동(태경 님 집). */
      lat: numberOr(env.WEATHER_LAT, 35.887),
      lon: numberOr(env.WEATHER_LON, 128.626),
      timeoutMs: numberOr(env.WEATHER_TIMEOUT_MS, 3500),
      /** 15~30분 캐시(기본 20분). */
      ttlMs: clampRange(numberOr(env.WEATHER_CACHE_TTL_MINUTES, 20), 5, 60) * 60_000,
    },
    norr: {
      url: stripSlash(env.NORR_URL),
      room: str(env.NORR_ROOM),
      key: str(env.NORR_KEY),
      timeoutMs: numberOr(env.NORR_TIMEOUT_MS, 3000),
    },
    /**
     * 한국어 TTS — Edge 신경망 음성으로 MP3를 만들어 준다.
     * `HOMEHUB_TTS_ENDPOINT`는 테스트·자체 프록시용으로만 바꾼다(사용자 입력으로 바뀌지 않는다).
     */
    tts: {
      enabled: boolOr(env.HOMEHUB_TTS, true),
      endpoint: str(env.HOMEHUB_TTS_ENDPOINT) || 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1',
      /**
       * Edge가 요구하는 클라이언트 버전 — 앞의 `2-`가 토큰 형식을 정한다(2026-10부터 v2만 허용).
       * 뒤의 번호는 서버가 보지 않으므로 버전이 올라가도 그대로 둬도 된다.
       */
      gecVersion: str(env.HOMEHUB_TTS_GEC_VERSION) || '2-143.0.3650.75',
      voice: str(env.HOMEHUB_TTS_VOICE) || 'ko-KR-SunHiNeural',
      /** 한 번에 읽을 글자 수(기본 300자) — 길수록 합성이 느리고 VM이 바쁘다. */
      maxChars: clampRange(numberOr(env.HOMEHUB_TTS_MAX_CHARS, 300), 40, 600),
      timeoutMs: clampRange(numberOr(env.HOMEHUB_TTS_TIMEOUT_MS, 6000), 1000, 20000),
      /** 짧은 문장 LRU 캐시 — 개수와 유지 시간(분). */
      cacheLimit: clampRange(numberOr(env.HOMEHUB_TTS_CACHE, 60), 0, 500),
      cacheTtlMs: clampRange(numberOr(env.HOMEHUB_TTS_CACHE_TTL_MINUTES, 30), 1, 24 * 60) * 60_000,
      /** 한 클라이언트가 1분에 부탁할 수 있는 횟수(0이면 제한 없음). */
      ratePerMinute: clampRange(numberOr(env.HOMEHUB_TTS_RATE_PER_MINUTE, 60), 0, 600),
    },
    /**
     * 화면/쓰기 API 키 — 설정하면 /api/*(health·릴레이·NORR·매크로 이벤트 제외) 전체가
     * X-Homehub-Key 헤더(또는 인증 쿠키)를 요구한다. 릴레이 키와 분리해 따로 바꾼다.
     * 비우면 기존처럼 열리되 시작 로그에 경고가 남는다(server.mjs).
     */
    apiKey: str(env.HOMEHUB_API_KEY),
    /** 릴레이 전용 키 — 비우면 릴레이 라우트는 401로 닫힌다(fail-closed). */
    relayKey: str(env.HOMEHUB_RELAY_KEY),
    relayTtlMs: numberOr(env.HOMEHUB_RELAY_TTL_MINUTES, 30) * 60_000,
    /** 시간 예약(루틴) — 몇 초마다 도래를 확인할지(5초~5분, 기본 30초). */
    routineTickMs: clampRange(numberOr(env.HOMEHUB_ROUTINE_TICK_MS, 30_000), 5000, 300_000),
    /** 예약 시각이 지난 뒤 이만큼까지 실행한다(기본 2분 — 서버가 잠깐 멈췄다 와도 한 번은 실행). */
    routineGraceMs: clampRange(numberOr(env.HOMEHUB_ROUTINE_GRACE_MS, 120_000), 30_000, 900_000),
    /**
     * 하이브리드 AI 대화 — 파서가 못 읽은 자유 질문만 Gemini/OpenAI로 보낸다.
     * 키는 서버 안에서만 쓰고 응답·로그에는 { configured, provider, model }만 내보낸다.
     */
    ai: {
      enabled: boolOr(env.HOMEHUB_AI_CHAT, true),
      /** auto(기본) | gemini | openai — 모르는 값은 auto. */
      provider: str(env.HOMEHUB_AI_PROVIDER).toLowerCase() || 'auto',
      geminiKey: str(env.HOMEHUB_GEMINI_API_KEY) || str(env.GEMINI_API_KEY),
      openaiKey: str(env.HOMEHUB_OPENAI_API_KEY) || str(env.OPENAI_API_KEY),
      geminiModel: str(env.HOMEHUB_GEMINI_MODEL) || 'gemini-3.5-flash-lite',
      openaiModel: str(env.HOMEHUB_OPENAI_MODEL) || 'gpt-4o-mini',
      /** 자유 질문 한 건의 제한 시간(200ms~20초, 기본 8초). */
      timeoutMs: clampRange(numberOr(env.HOMEHUB_AI_TIMEOUT_MS, 8000), 200, 20000),
    },
    /**
     * 음성 명령 오디오 직통(/api/voice-audio) — 호출어 뒤에 말한 목소리를 Gemini에 그대로 넘긴다.
     * 평소 대기(호출어 듣기)는 브라우저 무료 인식 그대로이고, 명령할 때 한 번만 부른다.
     * 크기 상한은 원본 바이트 기준(기본 4MB), 응답 제한 시간은 오디오가 커서 넉넉히 둔다.
     */
    voiceAudio: {
      maxBytes: clampRange(numberOr(env.HOMEHUB_VOICE_AUDIO_MAX_KB, 4096), 256, 8192) * 1024,
      timeoutMs: clampRange(numberOr(env.HOMEHUB_VOICE_AUDIO_TIMEOUT_MS, 15000), 2000, 30000),
      /** 화면이 녹음을 멈추는 최대 시간(초, 3~5초). 말이 끝나면 더 일찍 멈춘다. */
      maxSeconds: clampRange(numberOr(env.HOMEHUB_VOICE_AUDIO_MAX_SECONDS, 5), 3, 5),
    },
    allowedOrigins: parseAllowedOrigins(env),
    debug: boolOr(env.HOMEHUB_DEBUG, false),
  };
}

/** 테스트에서 설정 두 개가 같은지 비교할 때 쓴다. */
export function sameConfig(a, b) {
  return isDeepStrictEqual(a, b);
}
