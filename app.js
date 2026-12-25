'use strict';

/* ==========================================================================
   태경 홈허브 · app.js
   - 백엔드(/api/status, /api/command, /api/timers, /api/voice, /api/weather, /api/office) 연동 훅
   - 육아 타이머: 실시간 경과·남은 시간, 시작/일시정지/기록/리셋, 임박 알림
   - 한국어 음성 인식(ko-KR) + /api/voice + speechSynthesis TTS, 텍스트 입력 폴백
   - 백엔드가 없으면 데모 모드로 자연스럽게 동작 (로컬 상태 시뮬레이션)
   - 키·토큰은 이 파일에 넣지 않습니다.
   ========================================================================== */

/* ------------------------------------------------------------------ 설정 */

const CONFIG = {
  // 같은 오리진에서 섭빙하면 빈 문자열 그대로 두세요.
  // 백엔드가 다른 주소라면 예: 'http://192.168.0.x:8080'
  apiBase: '',
  endpoints: {
    status: '/api/status',
    command: '/api/command',
    weather: '/api/weather',
    office: '/api/office',
    timers: '/api/timers',
    timerAlerts: '/api/timers/alerts',
    baby: '/api/baby',
    voice: '/api/voice',
    /** 2단계 — 호출어 뒤에 말한 목소리를 그대로 보내는 통로(Gemini 전사). */
    voiceAudio: '/api/voice-audio',
    config: '/api/config',
    tts: '/api/tts',
    mascot: '/api/mascot',
    standby: '/api/standby',
    dday: '/api/dday',
    schedule: '/api/schedule',
    photos: '/api/frame/photos',
    framePhotos: '/api/frame/photos',
    frameSettings: '/api/frame/settings',
    timetreeStatus: '/api/timetree/status',
    timetreeConfig: '/api/timetree/config',
    timetreeSync: '/api/schedule/sync',
    thinq: '/api/thinq',
    thinqEnergy: '/api/thinq/energy',
    thinqEvents: '/api/thinq/events',
    homebrain: '/api/homebrain',
    haHealth: '/api/ha/health',
    haDevices: '/api/ha/devices',
    haControl: '/api/ha/control',
    routines: '/api/routines',
    macrodroidConfig: '/api/macrodroid/config',
    macrodroidTest: '/api/macrodroid/test',
  },
  targets: {
    light: 'light.living_room',
    tv: 'media_player.living_tv',
    ac: 'climate.living_aircon',
    washer: 'sensor.living_washer',
    pc: 'switch.desk_pc',
    car: 'vehicle.primary',
  },
  timeoutMs: 4500,
  /** 음성 명령 — 서버가 못 알아들은 자유 질문을 AI에 물으면 8초까지 걸릴 수 있어 조금 더 기다린다. */
  voiceTimeoutMs: 9000,
  /** 오디오 전사 — 녹음 업로드 + Gemini 응답이라 넉넉히 기다린다(서버 제한 15초). */
  voiceAudioTimeoutMs: 20000,
  /** 오디오 원본 상한 — 서버 /api/config가 알려 주는 값으로 덮어쓴다. */
  voiceAudioMaxBytes: 4 * 1024 * 1024,
  statusPollMs: 60000,
  /** ThinQ 가전 상태·완료 감지 — 남은 시간과 완료 알림이 빨리 뜨도록 더 자주 읽는다. */
  thinqPollMs: 30000,
  /** 홈브레인 조명·콘센트·난방 — 서버가 15초 캐시를 두므로 20초에 한 번이면 충분하다. */
  homebrainPollMs: 20000,
  /** Home Assistant — 서버가 10초 캐시를 두므로 30초에 한 번만 읽는다(설정된 경우에만). */
  haPollMs: 30000,
  /** 전력 사용량 — LG도 하루 한 번만 갱신하므로 한 시간에 한 번만 본다. */
  thinqEnergyPollMs: 3600000,
  officePollMs: 30000,
  timerPollMs: 30000,
  timerTickMs: 1000,
  relayPollMs: 5000,
  relayTimeoutMs: 5 * 60000,
  soonMinutes: 15,
  /** 대기 화면 — 조작이 없으면 이만큼 뒤 제어판을 닫고 액자로 돌아갑니다. */
  idleReturnMs: 60000,
  /** 디지털 액자 — 사진이 여러 장이면 이 간격으로 넘깁니다(서버 설정 10~30초). */
  frameRotateMs: 12000,
  frameSlideshowSec: 12,
  frameMaxBytes: 5 * 1024 * 1024,
  frameShrinkEdge: 1600,
  standbyPollMs: 120000,
  /** 시간 예약(루틴) — 마지막 실행 결과를 가끔 다시 읽는다. */
  routinePollMs: 60000,
  /** 야간 저자극 모드 — 이 시간(로컬)에는 자동으로 어두운 톤. */
  night: { startHour: 22, endHour: 6 },
  /** 음성 인식 신뢰도가 이보다 낮으면 바로 실행하지 않고 한 번 더 묻습니다. */
  minConfidence: 0.45,
  /** 마이크가 없는 브라우저에서도 누를 수 있는 빠른 명령. */
  voiceChips: [
    '분유 120ml 먹였어',
    '모유 왼쪽 먹였어',
    '기저귀 소변 갈았어',
    '10분 전부터 잤어',
    '지금 깼어',
    '마지막 수유 언제야?',
    '오늘 얼마나 잤어?',
    '방금 거 취소해',
  ],
};

const AGENTS = [
  {
    id: 'homebrain',
    name: '홈브레인',
    match: '홈브레인',
    desc: '집안 살림을 도맡아 처리하는 홈브레인.',
  },
  {
    id: 'imaju',
    name: '이마주',
    match: '이마주',
    desc: '부탁한 일을 대신 실행해 주는 이마주.',
  },
  {
    id: 'nocktown',
    name: '노크타운',
    match: '노크타운',
    desc: '현관과 방문 소식을 챙기는 노크타운.',
  },
];

const SCENES = {
  living: { label: '거실', hint: '조명 70% · TV 켜기', apply() {
    state.light.on = true; state.light.brightness = 70;
    state.tv.on = true;
  } },
  bedroom: { label: '안방', hint: '조명 30% · TV 끄기', apply() {
    state.light.on = true; state.light.brightness = 30;
    state.tv.on = false; state.ac.on = false;
  } },
  entry: { label: '현관', hint: '현관 조명 · 도어 확인', apply() {
    /* 현관 조명·도어는 백엔드 씬에서 처리합니다. */
  } },
  away: { label: '외출', hint: '모든 기기 끄기 · 차량 잠금', apply() {
    state.light.on = false; state.tv.on = false; state.ac.on = false;
    state.car.engine = false; state.car.climate = false; state.car.locked = true;
  } },
  car: { label: '차량', hint: '공조 22° 준비', apply() {
    state.car.climate = true; state.car.temp = 22;
  } },
};

/* ------------------------------------------------------- 육아 타이머 정의 */

// 서버(lib/timers.mjs)의 TIMER_DEFS와 같은 id·라벨·기본 간격을 씁니다.
// 순서는 실제 사용 빈도순(수유 → 수면 → 기저귀 → 유축·이유식 → 목욕)이고,
// amounts 가 있는 타이머만 기록 시트에 분량(ml) 칩을 보여 줍니다.
const TIMER_DEFS = [
  { id: 'feeding', label: '수유', short: '수유', icon: '🍼', intervalMinutes: 180, amounts: [40, 60, 80, 100, 120, 160] },
  { id: 'sleep', label: '수면', short: '수면', icon: '😴', intervalMinutes: 150 },
  { id: 'diaper', label: '기저귀', short: '기저귀', icon: '🧷', intervalMinutes: 120 },
  { id: 'solid', label: '유축·이유식', short: '유축', icon: '🥛', intervalMinutes: 180, amounts: [30, 50, 80, 100, 120] },
  { id: 'bath', label: '목욕', short: '목욕', icon: '🛁', intervalMinutes: 1440 },
];
const MINUTE_MS = 60000;

function emptyTimers() {
  const out = {};
  for (const def of TIMER_DEFS) {
    out[def.id] = {
      id: def.id,
      label: def.label,
      short: def.short,
      icon: def.icon,
      intervalMinutes: def.intervalMinutes,
      running: false,
      startedAt: null,
      elapsedMs: 0,
      lastRecordedAt: null,
      nextDueAt: null,
      undoable: false,
      history: [],
    };
  }
  return out;
}

/* ---------------------------------------------------------------- 상태 */

const state = {
  backend: 'unknown', // unknown | live | demo
  mode: null,
  weather: {
    place: '대구',
    temp: 3,
    feels: 1,
    cond: '맑음',
    icon: 'clear',
    dust: '보통',
    pm10: null,
    pm25: null,
    pm10Grade: null,
    pm25Grade: null,
    high: 8,
    low: -2,
    updatedAt: null,
    stale: false,
  },
  office: { messages: [] },
  light: { on: true, brightness: 70 },
  tv: { on: true, volume: 18, muted: false, input: 'HDMI 1' },
  ac: { on: false, temp: 24, mode: '냉방' },
  washer: { status: 'idle', progress: 0 },
  pc: { status: 'off' }, // off | booting | online
  car: { engine: false, locked: true, climate: false, temp: 22 },
  timers: emptyTimers(),
  timerAlerts: [],
  /** 오늘 포함 앞으로 7일 일정 — 서버 upcomingEvents 또는 화면 계산(state.events와 합친다). */
  upcomingEvents: [],
  baby: null,
  nightOverride: null,
  relayPendingCount: 0,
  /** 대기 화면 — panel은 'standby'(액자) 또는 'control'(제어판). */
  panel: 'standby',
  standbyTab: 'clock',
  standbyDate: null,
  dday: [],
  events: [],
  photos: [],
  timetree: null,
  /** LG ThinQ 실기기 — 서버가 정리한 카드 목록(토큰·원본 상태 없음). */
  thinq: {
    configured: false, known: false, connected: false, error: null, count: 0, onlineCount: 0,
    syncedAt: null, devices: [], busy: false,
    /** 기기별 전력 사용량(지원 기기만) — { deviceId: { yesterdayKwh, thisMonthKwh } } */
    energy: {},
    energyKnown: false,
    /** 이미 띄운 완료 알림 id — 다시 그려도 같은 알림을 두 번 울리지 않는다. */
    eventIds: [],
    eventsPrimed: false,
  },
  /**
   * ThinQ 앱에만 있는 기기(TV·조명·난방·환기·가스밸브). 공식 API에 없어
   * 링콩(폰)이 LG ThinQ 앱을 눌러 조작한다. 서버가 설명+상태를 함께 보낸다.
   */
  appDevices: [],
  /**
   * 다산지앤지 홈브레인 — 세대 조명·콘센트·난방을 클라우드로 직접 제어한다.
   * 서버가 방·기기 목록과 지금 상태를 함께 준다(계정·토큰은 오지 않는다).
   */
  homebrain: {
    configured: false, known: false, connected: false, busy: false,
    aptName: '', syncedAt: null, message: '',
    rooms: [], lights: [], sockets: [], heating: [],
    capabilities: { light: 0, wall_socket: 0, heating: 0, cooling: 0 },
  },
  /**
   * Home Assistant — HA_BASE_URL·HA_TOKEN이 설정되면 기기 카드를 도메인별로 보여 준다.
   * 설정 전·연결 끊김·제어 오류를 각각 구분해 상태 배지·안내·오류 칸에 보여 준다.
   */
  ha: {
    configured: false, known: false, reachable: false, busy: false,
    devices: [], count: 0, syncedAt: null, message: '', error: '',
    health: null,
  },
  /** 시간 예약(루틴) — 서버가 들고 있는 예약 목록과 예약할 수 있는 기기 목록. */
  routines: [],
  routineTargets: [],
  /** 매크로드로이드 웹훅 설정 — 서버가 준 모습(Device ID·토큰은 마스킹만). */
  macrodroid: null,
  /** 새 예약 폼에서 고른 요일(0=일 … 6=토). 기본은 평일. */
  routineDraftDays: [1, 2, 3, 4, 5],
  /** Home Assistant 연결 여부 — 모르면 true로 두어 "이미 됐다"고 단정하지 않는다. */
  haConfigured: true,
  slideshowSec: 12,
  frameIndex: 0,
  /** 지금 보여 주는 몬치치 포즈 id(base·water·read·…). */
  mascotPose: 'base',
  /** 대기 화면 초상 상황 id — baby(육아 타이머)·laundry·night·day. */
  mascotSituation: 'day',
  standbyLoadedAt: 0,
  agents: {
    homebrain: { online: true, last: null },
    imaju: { online: true, last: null },
    nocktown: { online: true, last: null },
  },
};

const DEMO_OFFICE = [
  { text: '[taekyeong-homehub] 홈허브 프론트엔드 구현을 시작했어요.', time: '23:35' },
  { text: '홈허브 웹 UI 시안 2종 전달 완료 · 후보 A(모던 클린 화이트) 확정.', time: '23:14' },
  { text: '태경비서방 실시간 알림은 백엔드 /api/office 연결 시 표시됩니다.', time: '—' },
];

/* ---------------------------------------------------------------- 유틸 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const pad2 = (n) => String(n).padStart(2, '0');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clockText(date = new Date()) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/* ---------------------------------------------------------------- 아이콘 */

const ICONS = {
  bulb: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.5.4.8 1 .9 1.6l.1 1.1h5.2l.1-1.1c.1-.6.4-1.2.9-1.6A6 6 0 0 0 12 3z"/></svg>`,
  tv: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.8" y="4.2" width="18.4" height="12.2" rx="2.2"/><path d="M8.5 20.2h7"/><path d="M12 16.4v3.8"/></svg>`,
  snow: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.8v18.4"/><path d="M4 7.4l16 9.2"/><path d="M20 7.4L4 16.6"/><path d="M9.2 4.6 12 7.4l2.8-2.8"/><path d="M9.2 19.4 12 16.6l2.8 2.8"/></svg>`,
  washer: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4.2" y="2.8" width="15.6" height="18.4" rx="2.4"/><circle cx="12" cy="13.4" r="4.4"/><path d="M7.2 6.4h1.6"/><path d="M11.4 6.4h1.4"/></svg>`,
  pc: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.8" y="4" width="18.4" height="12" rx="2"/><path d="M9 20h6"/><path d="M12 16v4"/></svg>`,
  car: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.4 16.4h15.2v-3.2l-1.7-4.2a2.4 2.4 0 0 0-2.2-1.5H8.3a2.4 2.4 0 0 0-2.2 1.5L4.4 13.2z"/><path d="M4.4 13.2h15.2"/><circle cx="7.6" cy="17.6" r="1.5"/><circle cx="16.4" cy="17.6" r="1.5"/><path d="M6 6.4 7.6 4h8.8L18 6.4"/></svg>`,
  bot: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="7.6" width="16" height="11.6" rx="3.4"/><path d="M12 3.4v4.2"/><circle cx="12" cy="2.9" r="1.1"/><circle cx="9" cy="13" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="13" r="1.2" fill="currentColor" stroke="none"/><path d="M9.6 16.4h4.8"/></svg>`,
  power: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.6v8"/><path d="M7.2 6.4a7.2 7.2 0 1 0 9.6 0"/></svg>`,
};

const WEATHER_ICONS = {
  clear: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="4.4" fill="currentColor" stroke="none"/><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6"/></svg>`,
  partly: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="8.6" cy="8.4" r="3.1" fill="currentColor" stroke="none"/><path d="M8.6 2.6v1.6M3.4 4.4l1.1 1.1M2.6 9.6h1.6"/><path d="M8.8 19.4h8.4a3.4 3.4 0 0 0 .3-6.8 4.6 4.6 0 0 0-8.7.9 3 3 0 0 0 0 5.9z" fill="#fff"/></svg>`,
  cloudy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7.2 18.4h10a3.6 3.6 0 0 0 .3-7.2 5 5 0 0 0-9.5 1 3.2 3.2 0 0 0-.8 6.2z"/></svg>`,
  rain: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7.2 14.6h10a3.6 3.6 0 0 0 .3-7.2 5 5 0 0 0-9.5 1 3.2 3.2 0 0 0-.8 6.2z"/><path d="M8.6 17.6l-.8 2.6M12.4 17.6l-.8 2.6M16.2 17.6l-.8 2.6"/></svg>`,
  snow: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7.2 13.6h10a3.6 3.6 0 0 0 .3-7.2 5 5 0 0 0-9.5 1 3.2 3.2 0 0 0-.8 6.2z"/><path d="M8.4 17.4h.01M12 19.6h.01M15.6 17.4h.01"/></svg>`,
};

function weatherIconFor(cond, icon) {
  if (icon && WEATHER_ICONS[icon]) return WEATHER_ICONS[icon];
  const c = String(cond || '');
  if (c.includes('비')) return WEATHER_ICONS.rain;
  if (c.includes('눈')) return WEATHER_ICONS.snow;
  if (c.includes('흐림')) return WEATHER_ICONS.cloudy;
  if (c.includes('구름')) return WEATHER_ICONS.partly;
  return WEATHER_ICONS.clear;
}

/* ---------------------------------------------------------------- API */

/**
 * 홈허브 키(HOMEHUB_API_KEY) — 처음 한 번 입력받아 localStorage에만 보관하고
 * 모든 API 요청에 X-Homehub-Key 헤더로 붙인다. 키 값은 코드에 넣지 않는다.
 * 서버에 키가 없으면(열린 모드) 입력 없이 그대로 동작한다.
 */
const API_KEY_STORE = 'homehub.apiKey';
let apiKeyPromptAt = 0;

function storedApiKey() {
  try { return window.localStorage.getItem(API_KEY_STORE) || ''; } catch (_) { return ''; }
}

function saveApiKey(value) {
  try {
    if (value) window.localStorage.setItem(API_KEY_STORE, value);
    else window.localStorage.removeItem(API_KEY_STORE);
  } catch (_) { /* 저장소 없음 — 이번 세션만 못 이어 간다 */ }
}

function apiKeyHeaders(extra) {
  const headers = { ...(extra || {}) };
  const key = storedApiKey();
  if (key) headers['X-Homehub-Key'] = key;
  return headers;
}

/** 401을 받았을 때 키를 묻는다. 폴링이 몰려도 30초에 한 번만 묻는다. */
function askApiKey() {
  const t = Date.now();
  if (t - apiKeyPromptAt < 30_000) return '';
  if (typeof window === 'undefined' || typeof window.prompt !== 'function') return '';
  apiKeyPromptAt = t;
  const entered = window.prompt('홈허브 키를 입력해 주세요. (서버 HOMEHUB_API_KEY와 같은 값, 이 기기에만 저장돼요)');
  const key = typeof entered === 'string' ? entered.trim() : '';
  if (key) saveApiKey(key);
  return key;
}

async function request(method, path, payload, timeoutMs, retried) {
  const url = /^https?:/.test(path) ? path : CONFIG.apiBase + path;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || CONFIG.timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: apiKeyHeaders(payload ? { 'Content-Type': 'application/json' } : undefined),
      body: payload ? JSON.stringify(payload) : undefined,
      signal: controller.signal,
      cache: 'no-store',
    });
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    // 키가 없거나 틀리면 한 번 묻고 같은 요청을 다시 보낸다.
    if (res.status === 401 && !retried && String(path).includes('/api/')) {
      if (askApiKey()) return request(method, path, payload, timeoutMs, true);
      toast('홈허브 키가 필요해요. 키를 입력해야 연결돼요', 'warn');
    } else if (res.status === 401 && retried) {
      saveApiKey('');
      toast('홈허브 키가 맞지 않아요. 다시 입력해 주세요', 'warn');
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function detectBackend() {
  try {
    const res = await request('GET', CONFIG.endpoints.status);
    if (res.ok && res.data && typeof res.data === 'object') {
      setBackend('live');
      const ignore = new Set([...relayPending.values()].map((item) => item.key));
      applyRemoteStatus(res.data, { ignore });
      return true;
    }
    throw new Error('status unavailable');
  } catch (_) {
    setBackend('demo');
    return false;
  }
}

function setBackend(kind) {
  if (state.backend === kind) return;
  state.backend = kind;
  const badge = $('#link-badge');
  const text = $('#link-text');
  if (!badge || !text) return;
  if (kind === 'live') {
    badge.dataset.state = 'live';
    text.textContent = '연결됨';
    $('#page-note').textContent = '백엔드에 연결되어 실제 기기로 명령을 보냅니다.';
  } else if (kind === 'demo') {
    badge.dataset.state = 'demo';
    text.textContent = '데모 모드';
    $('#page-note').textContent = '백엔드가 연결되지 않아 데모 모드로 동작합니다. /api/status 연결 시 실제 기기로 전환됩니다.';
    if (!state.office.messages.length) state.office.messages = DEMO_OFFICE.slice();
  }
  renderWeather();
  renderOffice();
  const standbyStatus = $('#standby-status');
  if (standbyStatus) {
    standbyStatus.textContent = kind === 'live' ? '연결됨 · 실시간' : kind === 'demo' ? '데모 모드 · 샘플' : '연결 확인 중';
    standbyStatus.dataset.state = kind;
  }
}

function applyRemoteStatus(data, opts = {}) {
  const ignore = opts.ignore instanceof Set ? opts.ignore : new Set();
  if (data.integrations && typeof data.integrations === 'object') {
    const ha = data.integrations.ha;
    if (ha && typeof ha.configured === 'boolean') state.haConfigured = ha.configured;
  }
  if (Array.isArray(data.appDevices)) applyAppDevices(data.appDevices, ignore);
  if (Array.isArray(data.routines)) applyRoutines({ routines: data.routines });
  if (data.devices && typeof data.devices === 'object') applyRemoteDevices(data.devices, ignore);
  if (data.weather && typeof data.weather === 'object') applyWeather(data.weather);
  if (data.office) applyOffice(data.office);
  if (data.agents && typeof data.agents === 'object') applyAgents(data.agents, ignore);
  if (Array.isArray(data.timers)) {
    applyTimers({ timers: data.timers, alerts: data.timerAlerts || data.alerts });
  }
  const relayCount = Number(data.relay && data.relay.pending);
  if (Number.isFinite(relayCount)) state.relayPendingCount = relayCount;
  if (data.standby && typeof data.standby === 'object') applyStandby(data.standby);
  if (data.timetree && typeof data.timetree === 'object') {
    state.timetree = data.timetree;
    renderTimetree();
    renderTodaySource();
  }
  if (data.thinq && typeof data.thinq === 'object') {
    const t = data.thinq;
    // 상태 응답이 새로고침 전에 계산되어 늦게 도착하면 'syncing'이 섞여 온다.
    // 이미 목록을 그리고 있으면 그 값을 버려 화면이 비지 않게 한다.
    const keep = t.error === 'syncing' && state.thinq.devices.length > 0;
    if (!keep) {
      state.thinq = {
        ...state.thinq,
        known: true,
        configured: typeof t.configured === 'boolean' ? t.configured : state.thinq.configured,
        connected: Boolean(t.connected),
        count: Number(t.count || 0),
        onlineCount: Number(t.onlineCount || 0),
        error: t.error || null,
        syncedAt: t.syncedAt || state.thinq.syncedAt,
      };
      renderThinq();
    }
  }
  if (data.homebrain && typeof data.homebrain === 'object') {
    const h = data.homebrain;
    state.homebrain = {
      ...state.homebrain,
      known: true,
      configured: typeof h.configured === 'boolean' ? h.configured : state.homebrain.configured,
      aptName: h.aptName || state.homebrain.aptName,
      syncedAt: h.syncedAt || state.homebrain.syncedAt,
    };
    renderHomebrain();
  }
  syncAll();
}

function applyAgents(agents, ignore = new Set()) {
  if (!agents || typeof agents !== 'object') return;
  Object.keys(state.agents).forEach((id) => {
    const remote = agents[id];
    if (!remote || ignore.has(`agent-${id}`)) return;
    if (typeof remote.online === 'boolean') state.agents[id].online = remote.online;
    if (remote.last) state.agents[id].last = remote.last;
  });
}

function applyRemoteDevices(devices, ignore = new Set()) {
  if (!devices || typeof devices !== 'object') return;
  if (devices.light && !ignore.has('light')) {
    if (typeof devices.light.on === 'boolean') state.light.on = devices.light.on;
    if (Number.isFinite(devices.light.brightness)) state.light.brightness = clamp(Math.round(devices.light.brightness), 0, 100);
  }
  if (devices.tv && !ignore.has('tv')) {
    if (typeof devices.tv.on === 'boolean') state.tv.on = devices.tv.on;
    if (Number.isFinite(devices.tv.volume)) state.tv.volume = clamp(Math.round(devices.tv.volume), 0, 100);
    if (typeof devices.tv.muted === 'boolean') state.tv.muted = devices.tv.muted;
    if (typeof devices.tv.input === 'string') state.tv.input = devices.tv.input;
  }
  if (devices.ac) {
    if (typeof devices.ac.on === 'boolean') state.ac.on = devices.ac.on;
    if (Number.isFinite(devices.ac.temp)) state.ac.temp = clamp(Math.round(devices.ac.temp), 16, 30);
    if (typeof devices.ac.mode === 'string') state.ac.mode = devices.ac.mode;
  }
  if (devices.washer) {
    const s = devices.washer;
    if (typeof s.status === 'string') state.washer.status = s.status;
    if (Number.isFinite(s.progress)) state.washer.progress = clamp(Math.round(s.progress), 0, 100);
  }
  if (devices.pc && typeof devices.pc.status === 'string') state.pc.status = devices.pc.status;
  if (devices.car && !ignore.has('car')) {
    const c = devices.car;
    if (typeof c.engine === 'boolean') state.car.engine = c.engine;
    if (typeof c.locked === 'boolean') state.car.locked = c.locked;
    if (typeof c.climate === 'boolean') state.car.climate = c.climate;
    if (Number.isFinite(c.temp)) state.car.temp = clamp(Math.round(c.temp), 16, 30);
  }
}

function applyWeather(weather) {
  if (!weather || typeof weather !== 'object') return;
  if (weather.place) state.weather.place = String(weather.place);
  if (Number.isFinite(weather.temp)) state.weather.temp = weather.temp;
  if (weather.cond || weather.condition) state.weather.cond = String(weather.cond || weather.condition);
  if (weather.icon) state.weather.icon = String(weather.icon);
  if (weather.dust) state.weather.dust = String(weather.dust);
  if (Number.isFinite(Number(weather.high))) state.weather.high = Number(weather.high);
  if (Number.isFinite(Number(weather.low))) state.weather.low = Number(weather.low);
  state.weather.pm10 = Number.isFinite(Number(weather.pm10)) ? Number(weather.pm10) : state.weather.pm10;
  state.weather.pm25 = Number.isFinite(Number(weather.pm25)) ? Number(weather.pm25) : state.weather.pm25;
  if (weather.pm10Grade) state.weather.pm10Grade = String(weather.pm10Grade);
  if (weather.pm25Grade) state.weather.pm25Grade = String(weather.pm25Grade);
  if (weather.updatedAt) state.weather.updatedAt = String(weather.updatedAt);
  state.weather.stale = Boolean(weather.stale);
  renderWeather();
}

function applyOffice(office) {
  let raw = office;
  if (office && !Array.isArray(office)) raw = office.messages || office.items || [];
  if (!Array.isArray(raw)) return;
  state.office.messages = raw.slice(0, 12).map((item) => {
    if (typeof item === 'string') return { text: item, time: '' };
    return {
      text: item.text || item.message || '',
      time: item.time || item.at || '',
    };
  }).filter((m) => m.text);
  renderOffice();
}

/* ---------------------------------------------------------------- 명령 */

let busyCount = 0;

/**
 * 모든 기기 조작은 이 함수를 거칩니다.
 * - 로컬 상태는 호출부에서 먼저 바꿉니다(즉시 반응).
 * - live: POST /api/command → 응답의 devices 로 상태 보정
 * - demo: 잠깐 기다렸다가 완료 처리
 */
async function dispatch(command, label) {
  const name = label || command.label || '명령';
  busyCount += 1;
  setBubble('running', `${name} 실행 중이에요…`);
  document.querySelector('.mascot-card')?.classList.add('is-running');

  try {
    if (state.backend === 'live') {
      try {
        const res = await request('POST', CONFIG.endpoints.command, command);
        const body = res.data || {};
        if (!res.ok || body.ok === false) throw new Error(body.message || `HTTP ${res.status}`);

        // 링콩 릴레이로 넘어간 명령은 결과가 올 때까지 카드를 대기 상태로 붙잡아 둡니다.
        const pendingItems = [];
        if (body.pending === true && body.commandId) {
          pendingItems.push({ id: body.commandId, command });
        } else if (Array.isArray(body.pending) && body.pending.length) {
          const guessTarget = command.route === 'scene'
            ? (command.scene === 'away' || command.scene === 'car' ? 'vehicle.primary' : '')
            : (command.agent || command.target || '');
          for (const id of body.pending) pendingItems.push({ id, command: { ...command, target: guessTarget } });
        }
        const ignore = new Set(pendingItems.map((p) => pendingKeyForCommand(p.command)).filter(Boolean));
        if (pendingItems.length) markRelayPending(pendingItems);

        if (body.devices) applyRemoteDevices(body.devices, ignore);
        if (body.state) applyRemoteDevices(body.state, ignore);
        if (body.agents) applyAgents(body.agents, ignore);
        if (Array.isArray(body.timers)) applyTimers({ timers: body.timers, alerts: body.timerAlerts });
        syncAll();

        const pending = pendingItems.length > 0;
        const bubbleText = (body.mascot && body.mascot.text) || body.message || `${name} 완료!`;
        setBubble(pending ? 'running' : 'done', String(bubbleText), pending ? 9000 : 5200);
        if (body.speech) TTS.speak(body.speech);
        toast(pending ? `${name} · 링콩 처리 대기` : `${name} 완료`);
        return true;
      } catch (err) {
        setBackend('demo');
        syncAll();
        setBubble('error', '백엔드 연결이 끊겨 데모로 실행했어요.');
        toast('백엔드 응답이 없어 데모 모드로 전환했어요', 'warn');
        return false;
      }
    }

    await delay(420 + Math.random() * 260);
    if (state.pc.status === 'booting') {
      setBubble('done', 'PC를 깨우는 중이에요. 잠시만 기다려 주세요!');
    } else {
      setBubble('done', `${name} 완료!`);
    }
    toast(`${name} · 데모`);
    return true;
  } finally {
    busyCount = Math.max(0, busyCount - 1);
    if (busyCount === 0) document.querySelector('.mascot-card')?.classList.remove('is-running');
  }
}

/* ---------------------------------------------------------------- 말풍선 */

const BUBBLE_LABEL = {
  idle: '대기',
  listening: '듣는 중',
  running: '실행 중',
  done: '완료',
  error: '오류',
  alert: '알림',
};

let bubbleTimer = null;

function idleLine() {
  const h = new Date().getHours();
  let pool;
  if (h < 6) pool = ['늦은 밤이에요. 필요하면 불러 주세요.', '조용히 지키고 있을게요.'];
  else if (h < 12) pool = ['좋은 아침이에요! 무엇을 도와드릴까요?', '아침 준비, 말씀만 하세요.'];
  else if (h < 18) pool = ['안녕하세요! 거실은 제가 지킬게요.', '필요한 게 있으면 말씀해 주세요.'];
  else pool = ['편안한 저녁 보내세요!', '오늘 하루도 수고 많으셨어요.', '불 끄고 잘 준비, 도와드릴까요?'];
  return pool[Math.floor(Math.random() * pool.length)];
}

function setBubble(kind, text, holdMs) {
  const bubble = $('#bubble');
  if (!bubble) return;
  clearTimeout(bubbleTimer);
  bubble.dataset.state = kind;
  $('#bubble-state').textContent = BUBBLE_LABEL[kind] || '대기';
  if (kind === 'idle') {
    $('#bubble-text').textContent = text || idleLine();
    return;
  }
  if (text) $('#bubble-text').textContent = text;
  if (kind === 'done' || kind === 'error') {
    bubbleTimer = setTimeout(() => setBubble('idle'), holdMs || 5200);
  }
}

/* ---------------------------------------------------------------- 토스트 */

function toast(message, kind) {
  const stack = $('#toasts');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = 'toast';
  if (kind) el.dataset.kind = kind;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 220);
  }, 3000);
}

/* ---------------------------------------------------------------- 렌더 */

function renderAll() {
  renderDirectGrid();
  $('#grid-agent').innerHTML = [carCard(), ...AGENTS.map(agentCard)].join('');
  renderModes();
  renderTimers();
  renderAppDevices();
  renderHomebrain();
  renderRoutineDevices();
  renderRoutines();
  renderMacrodroid();
  syncAll();
}

/**
 * LG ThinQ 실기기가 연결돼 있는지 — 이때는 '직접 제어'의 가상 에어컨·세탁기 카드와
 * 실제 가전 카드가 같은 기기를 두 번 보여 주므로 가상 카드를 뺸다.
 * 데모 모드·ThinQ 미연결에서는 예전과 똑같이 다 보여 준다.
 */
function thinqHasDevices() {
  const t = state.thinq;
  return Boolean(t && t.configured && Array.isArray(t.devices) && t.devices.length > 0);
}

/** '직접 제어' 그리드에 깔 카드 — 조명·TV·PC는 늘, 가상 에어컨·세탁기는 ThinQ 미연결 때만. */
function directCards() {
  return thinqHasDevices()
    ? [lightCard(), tvCard(), pcCard()]
    : [lightCard(), tvCard(), acCard(), washerCard(), pcCard()];
}

function renderDirectGrid() {
  const grid = $('#grid-direct');
  if (!grid) return;
  grid.innerHTML = directCards().join('');
  grid.dataset.layer = thinqHasDevices() ? 'thinq' : 'virtual';
}

function deviceOn(id, on) {
  return `data-device="${id}" data-on="${on}" class="card device${on ? ' is-on' : ' is-off'}"`;
}

function lightCard() {
  const s = state.light;
  return `
  <article ${deviceOn('light', s.on)}>
    <header class="device-head">
      <span class="device-icon" aria-hidden="true">${ICONS.bulb}</span>
      <div class="device-titles">
        <h3>거실 조명</h3>
        <p>Living Room · <span id="light-source">Home Assistant</span></p>
      </div>
      <button class="switch" type="button" role="switch" aria-checked="${s.on}" aria-label="거실 조명 전원" data-act="light:toggle">
        <span class="switch-knob"></span>
      </button>
    </header>
    <div class="device-body">
      <div class="big-readout">
        <span id="light-pct">${s.brightness}</span><span class="unit">%</span>
        <span class="spacer"></span>
        <span class="state-chip" id="light-state" data-on="${s.on}">${s.on ? '켜짐' : '꺼짐'}</span>
      </div>
      <input class="slider" id="light-slider" type="range" min="0" max="100" step="5"
             value="${s.brightness}" style="--fill:${s.brightness}%"
             aria-label="거실 조명 밝기" data-act="light:brightness">
      <div class="quick-row">
        <button class="chip" type="button" data-act="light:preset" data-value="30">30%</button>
        <button class="chip" type="button" data-act="light:preset" data-value="60">60%</button>
        <button class="chip" type="button" data-act="light:preset" data-value="100">100%</button>
      </div>
    </div>
  </article>`;
}

function tvCard() {
  const s = state.tv;
  const inputs = ['HDMI 1', 'HDMI 2', 'Netflix', 'YouTube'];
  return `
  <article ${deviceOn('tv', s.on)}>
    <header class="device-head">
      <span class="device-icon" aria-hidden="true">${ICONS.tv}</span>
      <div class="device-titles">
        <h3>LG webOS TV</h3>
        <p>거실 · <span id="tv-source">webOS</span></p>
      </div>
      <button class="switch" type="button" role="switch" aria-checked="${s.on}" aria-label="TV 전원" data-act="tv:toggle">
        <span class="switch-knob"></span>
      </button>
    </header>
    <div class="device-body">
      <div class="vol-row">
        <button class="round-btn" type="button" data-act="tv:voldown" aria-label="볼륨 줄이기">−</button>
        <div class="vol-display"><strong id="tv-vol">${s.volume}</strong><small>${s.muted ? '음소거됨' : '볼륨'}</small></div>
        <button class="round-btn" type="button" data-act="tv:volup" aria-label="볼륨 올리기">+</button>
      </div>
      <div class="chip-row" id="tv-inputs">
        <button class="chip" type="button" id="tv-mute" aria-pressed="${s.muted}" data-act="tv:mute">음소거</button>
        ${inputs.map((input) => `
          <button class="chip" type="button" data-act="tv:input" data-value="${input}"
                  aria-pressed="${s.input === input}">${input}</button>`).join('')}
      </div>
    </div>
  </article>`;
}

function acCard() {
  const s = state.ac;
  const modes = ['냉방', '제습', '송풍', '자동'];
  return `
  <article ${deviceOn('ac', s.on)}>
    <header class="device-head">
      <span class="device-icon" aria-hidden="true">${ICONS.snow}</span>
      <div class="device-titles">
        <h3>거실 에어컨</h3>
        <p>LG ThinQ · 에어컨</p>
      </div>
      <button class="switch" type="button" role="switch" aria-checked="${s.on}" aria-label="에어컨 전원" data-act="ac:toggle">
        <span class="switch-knob"></span>
      </button>
    </header>
    <div class="device-body">
      <div class="stepper">
        <button class="round-btn" type="button" data-act="ac:tempdown" aria-label="온도 낮추기">−</button>
        <div class="stepper-readout"><strong id="ac-temp">${s.temp}</strong><span>°C</span></div>
        <button class="round-btn" type="button" data-act="ac:tempup" aria-label="온도 높이기">+</button>
      </div>
      <div class="chip-row" id="ac-modes">
        ${modes.map((mode) => `
          <button class="chip" type="button" data-act="ac:mode" data-value="${mode}"
                  aria-pressed="${s.mode === mode}">${mode}</button>`).join('')}
      </div>
    </div>
  </article>`;
}

const WASHER_LABEL = {
  idle: '대기 중',
  running: '세탁 중',
  paused: '일시정지',
  done: '완료',
};

function washerCard() {
  const s = state.washer;
  return `
  <article class="card device${s.status === 'running' ? ' is-on' : ''}" data-device="washer" data-on="${s.status === 'running'}">
    <header class="device-head">
      <span class="device-icon" aria-hidden="true">${ICONS.washer}</span>
      <div class="device-titles">
        <h3>세탁기</h3>
        <p>LG ThinQ · 드럼</p>
      </div>
      <span class="state-chip" id="washer-state" data-on="${s.status === 'running'}">${WASHER_LABEL[s.status] || '대기 중'}</span>
    </header>
    <div class="device-body">
      <div class="washer-line">
        <span class="washer-left" id="washer-left">${washerLeftText()}</span>
        <span class="washer-left" id="washer-pct">${s.progress}%</span>
      </div>
      <div class="progress"><span id="washer-bar" style="width:${s.progress}%"></span></div>
      <div class="quick-row">
        <button class="primary-btn" type="button" data-act="washer:start" style="flex:1">
          ${s.status === 'paused' ? '계속하기' : '세탁 시작'}
        </button>
        <button class="ghost-btn" type="button" data-act="washer:stop" ${s.status === 'running' ? '' : 'disabled'}>멈춤</button>
      </div>
    </div>
  </article>`;
}

function washerLeftText() {
  const s = state.washer;
  if (s.status === 'running') {
    const left = Math.max(1, Math.ceil(((100 - s.progress) / 100) * 45));
    return `약 ${left}분 남음`;
  }
  if (s.status === 'paused') return '잠시 멈춰 있음';
  if (s.status === 'done') return '세탁이 끝났어요';
  return '세탁물 없음 · 대기';
}

function pcCard() {
  const s = state.pc;
  const label = { off: '오프라인', booting: '부팅 중…', online: '온라인' }[s.status] || '오프라인';
  return `
  <article class="card device${s.status === 'online' ? ' is-on' : ''}" data-device="pc" data-on="${s.status === 'online'}">
    <header class="device-head">
      <span class="device-icon" aria-hidden="true">${ICONS.pc}</span>
      <div class="device-titles">
        <h3>데스크톱 PC</h3>
        <p>WOL · 유선 네트워크</p>
      </div>
      <span class="state-chip" id="pc-chip" data-on="${s.status === 'online'}">${label}</span>
    </header>
    <div class="device-body">
      <div class="pc-line">
        <span class="status-dot" id="pc-dot" data-state="${s.status}"></span>
        <span id="pc-text">${label}</span>
      </div>
      <button class="primary-btn" type="button" id="pc-btn" data-act="pc:wol"
              ${s.status === 'off' ? '' : 'disabled'}>
        ${s.status === 'booting' ? '깨우는 중…' : s.status === 'online' ? '이미 켜져 있음' : 'WOL 켜기'}
      </button>
      <p class="note">같은 네트워크에서만 깨울 수 있어요.</p>
    </div>
  </article>`;
}

function carCard() {
  const s = state.car;
  return `
  <article class="card device${s.engine ? ' is-on' : ''}" data-device="car" data-on="${s.engine}">
    <header class="device-head">
      <span class="device-icon" aria-hidden="true">${ICONS.car}</span>
      <div class="device-titles">
        <h3>현대차</h3>
        <p>링콩 경유 · Bluelink</p>
      </div>
      <span class="state-chip" id="car-status" data-on="${s.engine}">${s.engine ? '시동 중' : '주차 중'}</span>
    </header>
    <div class="device-body">
      <button class="primary-btn" type="button" id="car-engine" data-act="car:engine">
        ${s.engine ? '시동 끄기' : '시동 걸기'}
      </button>
      <div class="chip-row">
        <button class="chip" type="button" id="car-climate" data-act="car:climate"
                aria-pressed="${s.climate}">공조 ${s.temp}°</button>
        <button class="chip" type="button" id="car-lock" data-act="car:lock"
                aria-pressed="${s.locked}">${s.locked ? '문 잠김' : '문 열림'}</button>
      </div>
      <p class="note">시동·공조·문잠금은 링콩이 차량 API로 대신 실행합니다.</p>
    </div>
  </article>`;
}

function agentCard(agent) {
  const s = state.agents[agent.id];
  return `
  <article class="card device agent-card" data-device="agent-${agent.id}" data-on="false">
    <header class="device-head">
      <span class="device-icon" aria-hidden="true">${ICONS.bot}</span>
      <div class="device-titles">
        <h3>${esc(agent.name)}</h3>
        <p>에이전트 · 링콩 경유</p>
      </div>
      <span class="state-chip" id="agent-${agent.id}-state" data-on="${s.online}">${s.online ? '온라인' : '대기'}</span>
    </header>
    <div class="device-body">
      <p class="agent-desc">${esc(agent.desc)}</p>
      <div class="quick-row">
        <button class="chip" type="button" data-act="agent:call" data-agent="${agent.id}">호출하기</button>
        <button class="chip" type="button" data-act="agent:status" data-agent="${agent.id}">상태 확인</button>
      </div>
      <p class="agent-last" id="agent-${agent.id}-last">${s.last ? esc(s.last) : '최근 활동 없음'}</p>
    </div>
  </article>`;
}

function renderModes() {
  const wrap = $('#mode-chips');
  if (!wrap) return;
  wrap.innerHTML = Object.entries(SCENES).map(([id, scene]) => `
    <button class="mode-chip" type="button" data-act="scene" data-scene="${id}"
            aria-pressed="${state.mode === id}">${esc(scene.label)}</button>`).join('');
}

/* ---------------------------------------------------------------- 동기화 */

function syncAll() {
  syncLight();
  syncTv();
  syncAc();
  syncWasher();
  syncPc();
  syncCar();
  AGENTS.forEach(syncAgent);
  syncModes();
  syncAppDevices();
  applyPendingUI();
}

function deviceEl(id) {
  return document.querySelector(`.device[data-device="${id}"]`);
}

function setDeviceStateClass(el, on) {
  if (!el) return;
  el.dataset.on = String(on);
  el.classList.toggle('is-on', on);
  el.classList.toggle('is-off', !on);
}

/* 조명·TV·에어컨처럼 "꺼짐" 상태에서 조작부를 흐리게 하는 카드용과 달리,
   세탁기·PC·차량은 대기 상태에서도 버튼이 또렷해야 하므로 is-off 를 쓰지 않습니다. */
function setOnClass(el, on) {
  if (!el) return;
  el.dataset.on = String(on);
  el.classList.toggle('is-on', on);
}

function syncLight() {
  const el = deviceEl('light');
  if (!el) return;
  const s = state.light;
  const source = $('#light-source');
  if (source) source.textContent = state.haConfigured ? 'Home Assistant' : 'LG ThinQ 일반조명 4개';
  setDeviceStateClass(el, s.on);
  el.querySelector('.switch')?.setAttribute('aria-checked', String(s.on));
  const pct = $('#light-pct');
  if (pct) pct.textContent = String(s.brightness);
  const chip = $('#light-state');
  if (chip) {
    chip.dataset.on = String(s.on);
    chip.textContent = s.on ? '켜짐' : '꺼짐';
  }
  const slider = $('#light-slider');
  if (slider) {
    if (document.activeElement !== slider) slider.value = String(s.brightness);
    slider.style.setProperty('--fill', `${s.brightness}%`);
  }
}

function syncTv() {
  const el = deviceEl('tv');
  if (!el) return;
  const s = state.tv;
  const source = $('#tv-source');
  if (source) source.textContent = state.haConfigured ? 'webOS' : 'LG ThinQ · 링콩 릴레이';
  setDeviceStateClass(el, s.on);
  el.querySelector('.switch')?.setAttribute('aria-checked', String(s.on));
  const vol = $('#tv-vol');
  if (vol) vol.textContent = String(s.volume);
  const mute = $('#tv-mute');
  if (mute) mute.setAttribute('aria-pressed', String(s.muted));
  const volLabel = el.querySelector('.vol-display small');
  if (volLabel) volLabel.textContent = s.muted ? '음소거됨' : '볼륨';
  $$('#tv-inputs .chip[data-value]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.value === s.input));
  });
}

function syncAc() {
  const el = deviceEl('ac');
  if (!el) return;
  const s = state.ac;
  setDeviceStateClass(el, s.on);
  el.querySelector('.switch')?.setAttribute('aria-checked', String(s.on));
  const temp = $('#ac-temp');
  if (temp) temp.textContent = String(s.temp);
  $$('#ac-modes .chip').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.value === s.mode));
  });
}

function syncWasher() {
  const el = deviceEl('washer');
  if (!el) return;
  const s = state.washer;
  setOnClass(el, s.status === 'running');
  const chip = $('#washer-state');
  if (chip) {
    chip.textContent = WASHER_LABEL[s.status] || '대기 중';
    chip.dataset.on = String(s.status === 'running');
    chip.dataset.tone = s.status === 'done' ? 'warn' : '';
  }
  const left = $('#washer-left');
  if (left) left.textContent = washerLeftText();
  const pct = $('#washer-pct');
  if (pct) pct.textContent = `${s.progress}%`;
  const bar = $('#washer-bar');
  if (bar) bar.style.width = `${s.progress}%`;
  const stopBtn = el.querySelector('[data-act="washer:stop"]');
  if (stopBtn) stopBtn.disabled = s.status !== 'running';
  const startBtn = el.querySelector('[data-act="washer:start"]');
  if (startBtn) startBtn.textContent = s.status === 'paused' ? '계속하기' : s.status === 'done' ? '다시 세탁' : '세탁 시작';
}

function syncPc() {
  const el = deviceEl('pc');
  if (!el) return;
  const s = state.pc;
  setOnClass(el, s.status === 'online');
  const label = { off: '오프라인', booting: '부팅 중…', online: '온라인' }[s.status] || '오프라인';
  const chip = $('#pc-chip');
  if (chip) {
    chip.textContent = label;
    chip.dataset.on = String(s.status === 'online');
  }
  const dot = $('#pc-dot');
  if (dot) dot.dataset.state = s.status;
  const text = $('#pc-text');
  if (text) text.textContent = label;
  const btn = $('#pc-btn');
  if (btn) {
    btn.disabled = s.status !== 'off';
    btn.textContent = s.status === 'booting' ? '깨우는 중…' : s.status === 'online' ? '이미 켜져 있음' : 'WOL 켜기';
  }
}

function syncCar() {
  const el = deviceEl('car');
  if (!el) return;
  const s = state.car;
  setOnClass(el, s.engine);
  const chip = $('#car-status');
  if (chip) {
    chip.textContent = s.engine ? '시동 중' : '주차 중';
    chip.dataset.on = String(s.engine);
  }
  const engine = $('#car-engine');
  if (engine) engine.textContent = s.engine ? '시동 끄기' : '시동 걸기';
  const climate = $('#car-climate');
  if (climate) {
    climate.setAttribute('aria-pressed', String(s.climate));
    climate.textContent = `공조 ${s.temp}°`;
  }
  const lock = $('#car-lock');
  if (lock) {
    lock.setAttribute('aria-pressed', String(s.locked));
    lock.textContent = s.locked ? '문 잠김' : '문 열림';
  }
}

function syncAgent(agent) {
  const s = state.agents[agent.id];
  const chip = $(`#agent-${agent.id}-state`);
  if (chip) {
    chip.textContent = s.online ? '온라인' : '대기';
    chip.dataset.on = String(s.online);
  }
  const last = $(`#agent-${agent.id}-last`);
  if (last) last.textContent = s.last || '최근 활동 없음';
}

function syncModes() {
  $$('#mode-chips .mode-chip').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.scene === state.mode));
  });
}

/* ---------------------------------------------------------------- 액션 */

let washerTimer = null;
let pcBootTimer = null;

function stopWasherTimer() {
  if (washerTimer) clearInterval(washerTimer);
  washerTimer = null;
}

function startWasherTimer() {
  stopWasherTimer();
  washerTimer = setInterval(() => {
    if (state.washer.status !== 'running') return;
    state.washer.progress = clamp(state.washer.progress + 2, 0, 100);
    if (state.washer.progress >= 100) {
      state.washer.status = 'done';
      stopWasherTimer();
      setBubble('done', '세탁이 끝났어요! 건조대 챙겨 주세요.');
      toast('세탁 완료', 'ok');
    }
    syncWasher();
  }, 2000);
}

const sendVolume = debounce((label) => {
  dispatch({
    route: 'ha',
    target: CONFIG.targets.tv,
    action: state.tv.muted ? 'volume_mute' : 'volume_set',
    params: { volume_level: state.tv.volume / 100, muted: state.tv.muted },
  }, label);
}, 450);

const sendBrightness = debounce((label) => {
  dispatch({
    route: 'ha',
    target: CONFIG.targets.light,
    action: state.light.on ? 'turn_on' : 'turn_off',
    params: { brightness_pct: state.light.brightness },
  }, label);
}, 450);

const sendAcTemp = debounce((label) => {
  dispatch({
    route: 'thinq',
    target: CONFIG.targets.ac,
    action: 'set_temperature',
    params: { temperature: state.ac.temp, mode: state.ac.mode },
  }, label);
}, 450);

async function toggleLight() {
  state.light.on = !state.light.on;
  if (state.light.on && state.light.brightness === 0) state.light.brightness = 60;
  syncLight();
  await dispatch({
    route: 'ha',
    target: CONFIG.targets.light,
    action: state.light.on ? 'turn_on' : 'turn_off',
    params: { brightness_pct: state.light.brightness },
  }, state.light.on ? '거실 조명 켜기' : '거실 조명 끄기');
}

async function setBrightness(value) {
  const pct = clamp(Math.round(value), 0, 100);
  state.light.brightness = pct;
  state.light.on = pct > 0;
  syncLight();
  await dispatch({
    route: 'ha',
    target: CONFIG.targets.light,
    action: pct > 0 ? 'turn_on' : 'turn_off',
    params: { brightness_pct: pct },
  }, `조명 밝기 ${pct}%`);
}

async function setTvPower(on) {
  state.tv.on = on;
  syncTv();
  await dispatch({
    route: 'ha',
    target: CONFIG.targets.tv,
    action: on ? 'turn_on' : 'turn_off',
  }, on ? 'TV 켜기' : 'TV 끄기');
}

async function toggleTv() {
  return setTvPower(!state.tv.on);
}

function changeVolume(delta) {
  state.tv.volume = clamp(state.tv.volume + delta, 0, 100);
  state.tv.muted = false;
  syncTv();
  sendVolume(`TV 볼륨 ${state.tv.volume}`);
}

function toggleMute() {
  state.tv.muted = !state.tv.muted;
  syncTv();
  dispatch({
    route: 'ha',
    target: CONFIG.targets.tv,
    action: 'volume_mute',
    params: { muted: state.tv.muted },
  }, state.tv.muted ? 'TV 음소거' : 'TV 소리 켜기');
}

async function selectInput(input) {
  state.tv.input = input;
  syncTv();
  await dispatch({
    route: 'ha',
    target: CONFIG.targets.tv,
    action: 'select_source',
    params: { source: input },
  }, `TV 입력 ${input}`);
}

async function toggleAc() {
  state.ac.on = !state.ac.on;
  syncAc();
  await dispatch({
    route: 'thinq',
    target: CONFIG.targets.ac,
    action: state.ac.on ? 'turn_on' : 'turn_off',
    params: { temperature: state.ac.temp, mode: state.ac.mode },
  }, state.ac.on ? '에어컨 켜기' : '에어컨 끄기');
}

function changeAcTemp(delta) {
  state.ac.temp = clamp(state.ac.temp + delta, 16, 30);
  syncAc();
  sendAcTemp(`에어컨 ${state.ac.temp}도`);
}

async function setAcMode(mode) {
  state.ac.mode = mode;
  syncAc();
  await dispatch({
    route: 'thinq',
    target: CONFIG.targets.ac,
    action: 'set_hvac_mode',
    params: { mode, temperature: state.ac.temp },
  }, `에어컨 ${mode}`);
}

async function startWasher() {
  state.washer.status = 'running';
  if (state.washer.progress >= 100) state.washer.progress = 0;
  syncWasher();
  if (state.backend === 'demo') startWasherTimer();
  await dispatch({
    route: 'thinq',
    target: CONFIG.targets.washer,
    action: 'start',
  }, '세탁 시작');
}

async function stopWasher() {
  state.washer.status = 'paused';
  stopWasherTimer();
  syncWasher();
  await dispatch({
    route: 'thinq',
    target: CONFIG.targets.washer,
    action: 'pause',
  }, '세탁 일시정지');
}

async function wakePc() {
  state.pc.status = 'booting';
  syncPc();
  if (pcBootTimer) clearTimeout(pcBootTimer);
  if (state.backend === 'demo') {
    pcBootTimer = setTimeout(() => {
      if (state.pc.status === 'booting') {
        state.pc.status = 'online';
        syncPc();
        setBubble('done', 'PC가 켜졌어요. 원격 접속 준비됐습니다!');
        toast('PC 온라인', 'ok');
      }
    }, 7000);
  }
  await dispatch({
    route: 'wol',
    target: CONFIG.targets.pc,
    action: 'wake',
  }, 'PC 깨우기');
}

async function toggleCarEngine() {
  state.car.engine = !state.car.engine;
  if (!state.car.engine) state.car.climate = false;
  syncCar();
  await dispatch({
    route: 'agent',
    agent: 'hyundai',
    target: CONFIG.targets.car,
    action: state.car.engine ? 'engine_start' : 'engine_stop',
  }, state.car.engine ? '차량 시동 걸기' : '차량 시동 끄기');
}

async function toggleCarClimate() {
  state.car.climate = !state.car.climate;
  syncCar();
  await dispatch({
    route: 'agent',
    agent: 'hyundai',
    target: CONFIG.targets.car,
    action: state.car.climate ? 'climate_on' : 'climate_off',
    params: { temperature: state.car.temp },
  }, state.car.climate ? `차량 공조 ${state.car.temp}°` : '차량 공조 끄기');
}

async function toggleCarLock() {
  state.car.locked = !state.car.locked;
  syncCar();
  await dispatch({
    route: 'agent',
    agent: 'hyundai',
    target: CONFIG.targets.car,
    action: state.car.locked ? 'lock' : 'unlock',
  }, state.car.locked ? '차량 문 잠금' : '차량 문 열기');
}

async function callAgent(id, mode) {
  const agent = AGENTS.find((a) => a.id === id);
  if (!agent) return;
  const action = mode === 'status' ? 'status' : 'call';
  const label = mode === 'status' ? `${agent.name} 상태 확인` : `${agent.name} 호출`;
  state.agents[id].last = `${mode === 'status' ? '상태 확인' : '호출'} · ${clockText()}`;
  syncAgent(agent);
  await dispatch({
    route: 'agent',
    agent: id,
    action,
  }, label);
}

async function applyScene(id) {
  const scene = SCENES[id];
  if (!scene) return;
  scene.apply();
  state.mode = id;
  syncAll();
  const hint = $('#mode-hint');
  if (hint) {
    hint.textContent = `${scene.label} 모드 · ${scene.hint}`;
    clearTimeout(applyScene._hintTimer);
    applyScene._hintTimer = setTimeout(() => {
      hint.textContent = '한 번 누르면 집 전체가 그 모드로 바뀌어요';
    }, 7000);
  }
  await dispatch({ route: 'scene', scene: id, params: {} }, `${scene.label} 모드`);
}

async function handleAction(act, el) {
  switch (act) {
    case 'light:toggle': return toggleLight();
    case 'light:preset': return setBrightness(Number(el.dataset.value));
    case 'light:brightness': return; // input 이벤트에서 처리
    case 'tv:toggle': return toggleTv();
    case 'tv:volup': return changeVolume(2);
    case 'tv:voldown': return changeVolume(-2);
    case 'tv:mute': return toggleMute();
    case 'tv:input': return selectInput(el.dataset.value);
    case 'ac:toggle': return toggleAc();
    case 'ac:tempup': return changeAcTemp(1);
    case 'ac:tempdown': return changeAcTemp(-1);
    case 'ac:mode': return setAcMode(el.dataset.value);
    case 'washer:start': return startWasher();
    case 'washer:stop': return stopWasher();
    case 'pc:wol': return wakePc();
    case 'car:engine': return toggleCarEngine();
    case 'car:climate': return toggleCarClimate();
    case 'car:lock': return toggleCarLock();
    case 'agent:call': return callAgent(el.dataset.agent, 'call');
    case 'agent:status': return callAgent(el.dataset.agent, 'status');
    case 'app:power': return appPower(el.dataset.id, el.dataset.on === 'true');
    case 'routine:add': return routineAdd();
    case 'routine:toggle': return routineToggle(el.dataset.id);
    case 'routine:delete': return routineDelete(el.dataset.id);
    case 'routine:day': return routineDayToggle(el.dataset.day);
    case 'scene': return applyScene(el.dataset.scene);
    case 'timer:start': return timerAction(el.dataset.timer, 'start');
    case 'timer:pause': return timerAction(el.dataset.timer, 'pause');
    case 'timer:log': return logTimerNow(el.dataset.timer);
    case 'timer:reset': return resetTimerNow(el);
    case 'timer:undo': return undoTimerNow(el && el.dataset ? el.dataset.timer : 'all');
    case 'timer:backdate': return backdateTimer(el.dataset.timer, Number(el.dataset.minutes));
    case 'night:toggle': return toggleNightMode();
    case 'voice:chip': return handleText(el.dataset.text);
    case 'tts:test': return TTS.preview();
    case 'panel:control': return setPanel('control');
    case 'panel:standby': return setPanel('standby');
    case 'standby:tab': return setStandbyTab(el.dataset.tab);
    case 'dday:add': return openStandbyForm('dday');
    case 'dday:edit': return openStandbyForm('dday', el.dataset.id);
    case 'event:add': return openStandbyForm('event');
    case 'event:edit': return openStandbyForm('event', el.dataset.id);
    case 'frame:add': return pickFrameFile();
    case 'frame:prev': return stepFrame(-1);
    case 'frame:next': return stepFrame(1);
    case 'frame:open-control': return setPanel('control');
    case 'frame:edit': return openFrameEditor();
    case 'frame:view': return openFrameView();
    case 'photo:visible': return setPhotoVisible(el.dataset.id, el.dataset.visible !== 'true');
    case 'photo:delete': return removePhoto(el.dataset.id);
    case 'timetree:save': return saveTimetreeSettings();
    case 'timetree:sync': return syncTimetreeNow();
    case 'macrodroid:save': return saveMacrodroid();
    case 'macrodroid:clear': return clearMacrodroid();
    case 'macrodroid:secret': return rotateMacrodroidSecret();
    case 'macrodroid:test': return testMacrodroid(el.dataset.key, el);
    case 'macrodroid:copy': return copyMacroIdentifier(el.dataset.text);
    case 'thinq:power': return thinqPower(el.dataset.id, el.dataset.on === 'true');
    case 'thinq:temp': return thinqTemperature(el.dataset.id, Number(el.dataset.delta));
    case 'thinq:temp-set': return thinqTemperatureSet(el);
    case 'thinq:mode': return thinqMode(el.dataset.id, el.dataset.mode);
    case 'thinq:wind': return thinqWind(el.dataset.id, el.dataset.wind);
    case 'thinq:course': return thinqCourse(el.dataset.id);
    case 'thinq:fridge': return thinqFridgeTemperature(el.dataset.id, el.dataset.location, Number(el.dataset.delta));
    case 'thinq:energy': return loadThinqEnergy({ refresh: true, quiet: false });
    case 'thinq:banner-close': return hideThinqBanner();
    case 'thinq:refresh': return loadThinq({ refresh: true, quiet: false }).then(() => loadThinqEnergy({ quiet: true }));
    case 'hb:refresh': return loadHomebrain({ refresh: true, quiet: false });
    case 'hb:power': return hbPower(el);
    case 'hb:temp': return hbTemperature(el);
    case 'hb:mode': return hbMode(el);
    case 'ha:health': return checkHAHealth();
    case 'ha:refresh': return loadHA({ refresh: true, quiet: false });
    case 'ha:power': return haPower(el);
    case 'ha:temp': return haTemperature(el);
    case 'ha:mode': return haMode(el);
    case 'ha:brightness': return haBrightness(el);
    case 'ha:fan': return haFanPercentage(el);
    case 'ha:volume': return haVolume(el);
    case 'ha:mute': return haMute(el);
    case 'ha:media': return haMedia(el);
    case 'ha:cover': return haCover(el);
    default: return undefined;
  }
}

/* ---------------------------------------------------------------- 육아 타이머 */

function timerList() {
  return TIMER_DEFS.map((def) => state.timers[def.id]).filter(Boolean);
}

function timerElapsedMs(t, now = Date.now()) {
  const base = Math.max(0, Number(t.elapsedMs) || 0);
  if (!t.running || !t.startedAt) return base;
  const started = Date.parse(t.startedAt);
  if (Number.isNaN(started)) return base;
  return base + Math.max(0, now - started);
}

/**
 * 서버 snapshot은 elapsedMs에 이미 진행 중인 구간(now - startedAt)까지 더해서 내려준다.
 * 화면은 elapsedMs를 '기준 누적값'으로 두고 timerElapsedMs에서 구간을 한 번만 더하므로,
 * 저장 전에 서버 값에서 구간을 빼서 기준값만 남긴다. 서버·브라우저 시각 차이와 전송 지연은
 * 0 클램프로 흡수한다(다음 폴링에서 서버 값으로 다시 맞춰지므로 오차가 쌓이지 않는다).
 */
function baseElapsedMsOf(item, now = Date.now()) {
  const reported = Math.max(0, Number(item.elapsedMs) || 0);
  if (!item.running || typeof item.startedAt !== 'string') return reported;
  const started = Date.parse(item.startedAt);
  if (Number.isNaN(started)) return reported;
  const base = Math.max(0, reported - Math.max(0, now - started));
  // 서버 snapshot을 만든 시각과 브라우저가 받은 시각의 1초 미만 차이를 흡수해
  // '55분'이 '54분'으로 깎여 보이는 경계 오차를 막는다.
  return Math.round(base / 1000) * 1000;
}

function timerDueMs(t, now = Date.now()) {
  if (!t || !t.nextDueAt) return null;
  const due = Date.parse(t.nextDueAt);
  return Number.isNaN(due) ? null : due - now;
}

function timerLevelOf(t, now = Date.now()) {
  const due = timerDueMs(t, now);
  if (due === null) return null;
  if (due <= -5 * MINUTE_MS) return 'overdue';
  if (due <= 0) return 'due';
  if (due <= CONFIG.soonMinutes * MINUTE_MS) return 'soon';
  return null;
}

/** '1시간 12분'처럼 읽기 쉬운 시간. ceil은 남은 시간, floor는 지난 시간에 씁니다. */
function fmtSpan(ms, mode = 'floor') {
  const raw = Math.max(0, Number(ms) || 0);
  if (raw < MINUTE_MS) return mode === 'ceil' ? '1분' : '방금';
  const total = mode === 'ceil' ? Math.ceil(raw / MINUTE_MS) : Math.floor(raw / MINUTE_MS);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h}시간 ${m}분`;
  if (h) return `${h}시간`;
  return `${m}분`;
}

function fmtClock(iso) {
  const at = Date.parse(iso || '');
  if (Number.isNaN(at)) return '';
  return clockText(new Date(at));
}

function intervalLabel(minutes) {
  const n = Math.max(1, Number(minutes) || 0);
  if (n % 1440 === 0) return n === 1440 ? '하루마다' : `${n / 1440}일마다`;
  if (n % 60 === 0) return `${n / 60}시간마다`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return h ? `${h}시간 ${m}분마다` : `${n}분마다`;
}

function lastEntryOf(t) {
  const list = Array.isArray(t.history) ? t.history : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const item = list[i];
    if (item && (item.kind === 'log' || item.kind === 'record')) return item;
  }
  return null;
}

/** 기록 한 건을 짧게 — "02:55 · 분유 120ml", "02:55 · 모유 왼쪽", "02:55 · 대변". */
function entryShortText(entry) {
  if (!entry) return '';
  const bits = [];
  if (entry.mode === 'formula') bits.push('분유');
  else if (entry.mode === 'pumped') bits.push('유축');
  else if (entry.mode === 'breast') bits.push(entry.side === 'left' ? '모유 왼쪽' : entry.side === 'right' ? '모유 오른쪽' : '모유');
  if (entry.amountMl != null) bits.push(`${entry.amountMl}ml`);
  if (entry.diaper === 'pee') bits.push('소변');
  else if (entry.diaper === 'poop') bits.push('대변');
  else if (entry.diaper === 'both') bits.push('소변·대변');
  if (!bits.length && entry.note) bits.push(String(entry.note).slice(0, 24));
  return `${fmtClock(entry.at)}${bits.length ? ` · ${bits.join(' ')}` : ''}`.trim();
}

function dueParts(due) {
  if (due > 0) return { main: fmtSpan(due, 'ceil'), unit: '남음' };
  if (due > -MINUTE_MS) return { main: '지금', unit: '' };
  return { main: fmtSpan(-due, 'floor'), unit: '지남' };
}

function timerView(t, now = Date.now()) {
  const running = Boolean(t.running);
  const elapsed = timerElapsedMs(t, now);
  const due = timerDueMs(t, now);
  const level = timerLevelOf(t, now);
  const last = lastEntryOf(t);
  const lastText = entryShortText(last);

  let main = '—';
  let unit = '';
  let sub = '아직 기록이 없어요 · 시작을 눌러 주세요';
  let chip = running ? '돌아가는 중' : elapsed > 0 ? '일시정지' : '대기';

  if (level === 'overdue') chip = '늦었어요';
  else if (level === 'due') chip = '지금!';
  else if (level === 'soon') chip = '곧';

  if (running) {
    if (due !== null) {
      const parts = dueParts(due);
      main = parts.main;
      unit = parts.unit;
    } else {
      main = fmtSpan(elapsed, 'floor');
      unit = '경과';
    }
    sub = elapsed < MINUTE_MS
      ? `방금 시작${t.nextDueAt ? ` · ${fmtClock(t.nextDueAt)} 예정` : ''}`
      : `${fmtSpan(elapsed, 'floor')} 경과${t.nextDueAt ? ` · ${fmtClock(t.nextDueAt)} 예정` : ''}`;
  } else if (elapsed > 0) {
    main = fmtSpan(elapsed, 'floor');
    unit = '경과';
    sub = lastText ? `${lastText} · 일시정지` : '일시정지 · 계속을 눌러 이어서 재요';
  } else if (lastText) {
    if (due !== null) {
      const parts = dueParts(due);
      main = parts.main;
      unit = parts.unit;
    } else {
      // 리셋된 타이머 — 다음 예정이 없으니 경과 시간 0:00을 그대로 보여 준다.
      main = '00:00';
      unit = '경과';
    }
    sub = `마지막 ${lastText}${t.nextDueAt ? ` · ${fmtClock(t.nextDueAt)} 예정` : ' · 리셋됨'}`;
  }

  const interval = Math.max(1, Number(t.intervalMinutes) || 0) * MINUTE_MS;
  const pct = due !== null
    ? ((interval - Math.max(0, due)) / interval) * 100
    : (elapsed / interval) * 100;

  const clampedPct = clamp(Number.isFinite(pct) ? pct : 0, 0, 100);

  return {
    main, unit, sub, chip, level,
    status: running ? 'running' : elapsed > 0 ? 'paused' : 'idle',
    pct: clampedPct,
  };
}

function timerTile(def) {
  const interval = state.timers[def.id] ? state.timers[def.id].intervalMinutes : def.intervalMinutes;
  return `
  <article class="timer-tile" data-timer="${def.id}" data-status="idle" data-level="">
    <header class="timer-head">
      <span class="timer-icon" aria-hidden="true">${def.icon}</span>
      <div class="timer-titles">
        <h3>${esc(def.label)}</h3>
        <p>${intervalLabel(interval)}</p>
      </div>
      <span class="timer-chip" id="timer-${def.id}-chip" data-level="">대기</span>
    </header>
    <div class="timer-readout">
      <span class="timer-main" id="timer-${def.id}-main">—</span>
      <span class="timer-unit" id="timer-${def.id}-unit"></span>
    </div>
    <p class="timer-sub" id="timer-${def.id}-sub">불러오는 중…</p>
    <div class="timer-track" aria-hidden="true"><span id="timer-${def.id}-bar"></span></div>
    <div class="timer-actions">
      <button class="timer-btn is-primary" type="button" id="timer-${def.id}-toggle"
              data-act="timer:start" data-timer="${def.id}">시작</button>
      <button class="timer-btn" type="button" id="timer-${def.id}-log"
              data-act="timer:log" data-timer="${def.id}">기록</button>
      <button class="timer-btn" type="button" id="timer-${def.id}-reset"
              data-act="timer:reset" data-timer="${def.id}">리셋</button>
    </div>
    <div class="timer-backdate" id="timer-${def.id}-backdate" hidden>
      <span class="timer-backdate-label">전부터</span>
      <button class="backdate-chip" type="button" data-act="timer:backdate" data-timer="${def.id}" data-minutes="5">5분 전</button>
      <button class="backdate-chip" type="button" data-act="timer:backdate" data-timer="${def.id}" data-minutes="10">10분 전</button>
      <button class="backdate-chip" type="button" data-act="timer:backdate" data-timer="${def.id}" data-minutes="15">15분 전</button>
    </div>
  </article>`;
}

function renderTimers() {
  const grid = $('#timer-grid');
  if (!grid) return;
  if (!grid.childElementCount || grid.children.length !== TIMER_DEFS.length) {
    grid.innerHTML = TIMER_DEFS.map(timerTile).join('');
  }
  updateTimerTiles();
  updateTimerSummary(Array.isArray(state.timerAlerts) ? state.timerAlerts : localAlerts());
}

function updateTimerTiles() {
  const now = Date.now();
  for (const def of TIMER_DEFS) {
    const t = state.timers[def.id];
    const tile = document.querySelector(`.timer-tile[data-timer="${def.id}"]`);
    if (!t || !tile) continue;
    const v = timerView(t, now);
    tile.dataset.status = v.status;
    tile.dataset.level = v.level || '';

    const main = document.getElementById(`timer-${def.id}-main`);
    if (main) main.textContent = v.main;
    const unit = document.getElementById(`timer-${def.id}-unit`);
    if (unit) unit.textContent = v.unit;
    const sub = document.getElementById(`timer-${def.id}-sub`);
    if (sub) sub.textContent = v.sub;

    const chip = document.getElementById(`timer-${def.id}-chip`);
    if (chip) {
      chip.textContent = v.chip;
      chip.dataset.on = String(Boolean(t.running));
      chip.dataset.level = v.level || '';
    }

    const bar = document.getElementById(`timer-${def.id}-bar`);
    if (bar) bar.style.width = `${v.pct.toFixed(1)}%`;

    const toggle = document.getElementById(`timer-${def.id}-toggle`);
    if (toggle) {
      toggle.dataset.act = t.running ? 'timer:pause' : 'timer:start';
      toggle.textContent = t.running ? '멈춤' : (Number(t.elapsedMs) > 0 ? '계속' : '시작');
    }

    const reset = document.getElementById(`timer-${def.id}-reset`);
    if (reset) {
      reset.textContent = '리셋';
      const dirty = Boolean(t.running) || Number(t.elapsedMs) > 0;
      reset.setAttribute('aria-label', `${def.label} 타이머 리셋${dirty ? ' — 지금까지 시간을 지우고 0:00으로' : ''}`);
    }
    const backdate = document.getElementById(`timer-${def.id}-backdate`);
    if (backdate) backdate.hidden = !t.running;
  }
}

function updateTimerSummary(alerts = localAlerts()) {
  const el = $('#timer-summary');
  if (!el) return;
  const now = Date.now();
  const parts = [];
  let level = '';

  if (alerts.length) {
    level = alerts[0].level || '';
    parts.push(String(alerts[0].message || '').replace(/\.$/, ''));
  } else {
    const next = timerList()
      .map((t) => ({ t, due: timerDueMs(t, now) }))
      .filter((x) => x.due !== null && x.due > 0)
      .sort((a, b) => a.due - b.due)[0];
    if (next) parts.push(`다음 ${next.t.short} ${fmtSpan(next.due, 'ceil')} 뒤`);
    else parts.push(state.backend === 'live' ? '다음 알림 없음' : state.backend === 'demo' ? '데모 타이머예요' : '다음 알림을 계산 중…');
  }

  const running = timerList().filter((t) => t.running);
  if (running.length) {
    parts.push(running.map((t) => `${t.short} ${fmtSpan(timerElapsedMs(t, now), 'floor')}째`).join(' · '));
  }

  el.textContent = parts.filter(Boolean).join(' · ');
  el.dataset.level = level;
}

function localAlerts(now = Date.now()) {
  const out = [];
  for (const t of timerList()) {
    const due = timerDueMs(t, now);
    if (due === null) continue;
    let level = null;
    if (due <= -5 * MINUTE_MS) level = 'overdue';
    else if (due <= 0) level = 'due';
    else if (due <= CONFIG.soonMinutes * MINUTE_MS) level = 'soon';
    if (!level) continue;

    const minutes = level === 'overdue' ? Math.max(1, Math.floor(-due / MINUTE_MS)) : Math.max(1, Math.ceil(due / MINUTE_MS));
    const short = t.short || t.label;
    let copy;
    if (level === 'soon') {
      copy = {
        message: `${t.label} 시간이 ${minutes}분 남았어요.`,
        speech: `곧 ${short} 시간이에요. ${minutes}분 남았어요.`,
        mascot: `${short} 시간이 곧 와요! ${minutes}분 남았어 ${t.icon}`,
      };
    } else if (level === 'due') {
      copy = {
        message: `${t.label} 시간이 됐어요.`,
        speech: `${short} 시간이 됐어요!`,
        mascot: `${short} 시간이야! 지금 챙겨 줄까? ${t.icon}`,
      };
    } else {
      copy = {
        message: `${t.label} 시간이 ${minutes}분 지났어요.`,
        speech: `${short} 시간이 ${minutes}분 지났어요.`,
        mascot: `${short} 시간이 ${minutes}분 지났어. 괜찮아? ${t.icon}`,
      };
    }
    out.push({
      id: t.id, label: t.label, icon: t.icon, level,
      minutes: level === 'overdue' ? -minutes : minutes,
      nextDueAt: t.nextDueAt,
      ...copy,
      mascotSituation: `timer_${level}`,
    });
  }
  const order = { overdue: 0, due: 1, soon: 2 };
  out.sort((a, b) => order[a.level] - order[b.level] || Math.abs(a.minutes) - Math.abs(b.minutes));
  return out;
}

let announcedAlertKey = '';

function syncAlertState(alerts) {
  state.timerAlerts = Array.isArray(alerts) ? alerts : [];
  const top = state.timerAlerts[0] || null;
  updateTimerSummary(state.timerAlerts);

  const key = top ? `${top.id}:${top.level}:${top.nextDueAt}` : '';
  if (key && key !== announcedAlertKey) {
    announcedAlertKey = key;
    setBubble('alert', top.mascot || top.message, 9000);
    TTS.speak(top.speech || top.message);
  } else if (!key) {
    const had = Boolean(announcedAlertKey);
    announcedAlertKey = '';
    if (had && $('#bubble') && $('#bubble').dataset.state === 'alert') setBubble('idle');
  }
}

function applyTimers(payload) {
  if (!payload || !Array.isArray(payload.timers)) return false;
  if (payload.baby && typeof payload.baby === 'object') state.baby = payload.baby;
  for (const item of payload.timers) {
    const def = TIMER_DEFS.find((d) => d.id === item.id);
    if (!def || !item || typeof item !== 'object') continue;
    const cur = state.timers[def.id];
    state.timers[def.id] = {
      id: def.id,
      label: typeof item.label === 'string' && item.label ? item.label : cur.label,
      short: typeof item.short === 'string' && item.short ? item.short : cur.short,
      icon: typeof item.icon === 'string' && item.icon ? item.icon : cur.icon,
      intervalMinutes: Number(item.intervalMinutes) > 0 ? Number(item.intervalMinutes) : cur.intervalMinutes,
      running: Boolean(item.running),
      startedAt: typeof item.startedAt === 'string' ? item.startedAt : null,
      elapsedMs: Number.isFinite(Number(item.elapsedMs)) ? baseElapsedMsOf(item) : cur.elapsedMs,
      lastRecordedAt: typeof item.lastRecordedAt === 'string' ? item.lastRecordedAt : null,
      nextDueAt: typeof item.nextDueAt === 'string' ? item.nextDueAt : null,
      undoable: Boolean(item.undoable),
      history: Array.isArray(item.history) ? item.history.slice(-10) : cur.history,
      // 데모 모드의 리셋 되돌리기 스냅샷(서버 스냅샷에는 없는 값).
      resetUndo: item.resetUndo ?? null,
    };
  }

  const grid = $('#timer-grid');
  if (grid && (!grid.childElementCount || grid.children.length !== TIMER_DEFS.length)) {
    grid.innerHTML = TIMER_DEFS.map(timerTile).join('');
  }
  updateTimerTiles();

  const alerts = Array.isArray(payload.alerts)
    ? payload.alerts
    : Array.isArray(payload.timerAlerts)
      ? payload.timerAlerts
      : localAlerts();
  syncAlertState(alerts);
  renderBabySummary();
  applyNightMode();
  return true;
}

function tickTimers() {
  if (document.hidden) return;
  updateTimerTiles();
  renderBabySummary();
  applyNightMode();
  syncAlertState(localAlerts());
  if (state.panel === 'standby') {
    // 타이머·야간 모드가 바뀌면 대기 화면 초상도 따라 바뀐다.
    const before = state.mascotSituation;
    applyMascotLook();
    if (state.mascotSituation !== before) setStandbyBubble();
  }
}

async function refreshTimers() {
  if (state.backend !== 'live') return false;
  try {
    const res = await request('GET', CONFIG.endpoints.timers);
    if (!res.ok || !res.data || !Array.isArray(res.data.timers)) return false;
    return applyTimers({ timers: res.data.timers, alerts: res.data.alerts });
  } catch (_) {
    return false;
  }
}

async function timerAction(id, action, payload = {}) {
  const t = state.timers[id];
  if (!t) return null;
  if (state.backend !== 'live') return demoTimerAction(id, action, payload);

  const url = `${CONFIG.endpoints.timers}/${encodeURIComponent(id)}/${action}`;
  try {
    const res = await request('POST', url, payload || {});
    const body = res.data || {};
    if (!res.ok || body.ok === false) throw new Error(body.message || `HTTP ${res.status}`);

    if (Array.isArray(body.timers)) applyTimers({ timers: body.timers, alerts: body.timerAlerts });
    else if (body.timer) applyTimers({ timers: [body.timer], alerts: body.timerAlerts });
    if (body.devices) applyRemoteDevices(body.devices);
    syncAll();

    const message = body.message || `${t.label} 완료`;
    setBubble('done', (body.mascot && body.mascot.text) || message, 5200);
    if (body.speech) TTS.speak(body.speech);
    toast(message);
    return body;
  } catch (err) {
    toast(`타이머 기록을 보내지 못했어요 (${err.message})`, 'warn');
    setBubble('error', '타이머 서버 응답이 없어요. 화면 새로고침 후 다시 시도해 주세요.', 6000);
    return null;
  }
}

function demoTimerAction(id, action, payload = {}) {
  const t = state.timers[id];
  if (!t) return null;
  const now = Date.now();
  const at = new Date(now).toISOString();
  const interval = Math.max(1, Number(t.intervalMinutes) || 0) * MINUTE_MS;
  const elapsed = timerElapsedMs(t, now);
  const history = Array.isArray(t.history) ? t.history.slice() : [];
  let message = '';

  if (action === 'start') {
    if (t.running) {
      toast(`${t.label} 타이머는 이미 돌고 있어요`);
      return null;
    }
    t.running = true;
    t.startedAt = at;
    t.resetUndo = null;
    history.push({ kind: 'start', at, durationMs: null, note: null, amountMl: null });
    const base = t.lastRecordedAt ? Date.parse(t.lastRecordedAt) : now;
    t.nextDueAt = new Date(base + interval).toISOString();
    message = `${t.label} 타이머를 시작했어요.`;
  } else if (action === 'pause') {
    t.elapsedMs = elapsed;
    t.running = false;
    t.startedAt = null;
    t.resetUndo = null;
    history.push({ kind: 'pause', at, durationMs: elapsed, note: null, amountMl: null });
    message = `${t.label} 타이머를 잠깐 멈췄어요.`;
  } else if (action === 'log') {
    const rawAmount = payload.amountMl;
    const amount = rawAmount === null || rawAmount === undefined || rawAmount === '' ? null : Number(rawAmount);
    const back = Math.max(0, Math.min(720, Number(payload.backdateMinutes) || 0));
    const loggedAt = now - back * MINUTE_MS;
    const loggedIso = new Date(loggedAt).toISOString();
    t.running = false;
    t.startedAt = null;
    t.elapsedMs = 0;
    t.lastRecordedAt = loggedIso;
    t.nextDueAt = new Date(loggedAt + interval).toISOString();
    t.undoable = true;
    t.resetUndo = null;
    history.push({
      kind: 'log',
      at: loggedIso,
      durationMs: elapsed > 0 ? elapsed : null,
      note: payload.note || null,
      amountMl: Number.isFinite(amount) ? amount : null,
      mode: payload.mode || null,
      side: payload.side || null,
      diaper: payload.diaper || null,
    });
    const amountText = Number.isFinite(amount) ? ` ${amount}ml` : '';
    const modeText = payload.mode === 'breast' ? ` 모유${payload.side === 'left' ? ' 왼쪽' : payload.side === 'right' ? ' 오른쪽' : ''}` : payload.mode === 'formula' ? ' 분유' : payload.mode === 'pumped' ? ' 유축' : '';
    const diaperText = payload.diaper === 'pee' ? ' 소변' : payload.diaper === 'poop' ? ' 대변' : payload.diaper === 'both' ? ' 소변·대변' : '';
    message = `${t.label}${amountText || modeText}${diaperText} 기록을 남겼어요.${back ? ` (${back}분 전)` : ''}`;
  } else if (action === 'reset') {
    // 되돌리기용 — 데모에는 서버 undo가 없으므로 리셋 직전 상태를 타이머에 남긴다.
    t.resetUndo = {
      ms: now,
      prev: {
        running: Boolean(t.running),
        startedAt: t.startedAt || null,
        elapsedMs: Math.max(0, Number(t.elapsedMs) || 0),
        lastRecordedAt: t.lastRecordedAt || null,
        nextDueAt: t.nextDueAt || null,
      },
      history: history.slice(),
    };
    t.running = false;
    t.startedAt = null;
    t.elapsedMs = 0;
    if (payload.record) {
      t.lastRecordedAt = at;
      t.nextDueAt = new Date(now + interval).toISOString();
    } else {
      // 실제 서버와 같은 규칙 — 기록 시각까지 지워야 초과·예정 알림이 되살아나지 않는다.
      t.lastRecordedAt = null;
      t.nextDueAt = null;
    }
    t.undoable = true;
    message = `${t.label} 타이머를 ${payload.record ? '기록하고 ' : ''}리셋했어요.`;
  } else {
    return null;
  }

  t.history = history.slice(-10);
  applyTimers({ timers: timerList() });
  setBubble('done', message, 4600);
  TTS.speak(message);
  toast(`${message} · 데모`);
  return { ok: true, message };
}

/**
 * 리셋 — 이제 한 번만 누르면 바로 0:00으로 돌아간다.
 * 예전에는 '리셋?' 확인을 위해 3.5초 안에 두 번 눌러야 해서, 한 번 누른 대표님은
 * 리셋이 안 된 것으로 느꼈다(버튼 문구만 잠깐 바뀌고 타이머는 그대로).
 * 실수로 눌렀을 때는 부모 요약의 `방금 취소`(서버 undo)로 그대로 되돌릴 수 있다.
 */
function resetTimerNow(el) {
  const id = el && el.dataset ? el.dataset.timer : null;
  if (!id) return undefined;
  const t = state.timers[id];
  const wasDirty = Boolean(t && (t.running || Number(t.elapsedMs) > 0));
  const result = timerAction(id, 'reset', { record: false });
  if (wasDirty) flagUndo();
  return result;
}

/** 방금 리셋을 되돌릴 수 있다는 것을 버튼으로 보여 준다(6초). */
let undoFlagTimer = null;
function flagUndo() {
  const btn = $('#baby-undo');
  if (!btn || !btn.classList) return;
  btn.classList.add('is-fresh');
  btn.disabled = false;
  btn.setAttribute('aria-disabled', 'false');
  clearTimeout(undoFlagTimer);
  undoFlagTimer = setTimeout(() => btn.classList.remove('is-fresh'), 6000);
}

let logTargetId = null;
let logAmount = null;
let logMode = null;
let logSide = null;
let logDiaper = null;
let logBackdate = 0;

/** 수유·이유식은 분량과 방식, 기저귀는 구분을 고르는 시트를 열고, 나머지는 한 번에 기록합니다. */
function logTimerNow(id) {
  const def = TIMER_DEFS.find((d) => d.id === id);
  if (!def) return undefined;
  if (def.amounts || id === 'diaper') return openLogSheet(id);
  return timerAction(id, 'log', {});
}

function syncLogChips(container, attr, value) {
  if (!container) return;
  $$('.amount-chip', container).forEach((chip) => chip.setAttribute('aria-pressed', String(chip.dataset[attr] === value)));
}

function openLogSheet(id) {
  const t = state.timers[id];
  const def = TIMER_DEFS.find((d) => d.id === id);
  if (!t || !def) return undefined;
  const sheet = $('#log-sheet');
  if (!sheet) return undefined;

  logTargetId = id;
  logAmount = null;
  logMode = null;
  logSide = null;
  logDiaper = null;
  logBackdate = 0;

  const title = $('#log-sheet-title');
  if (title) title.textContent = `${t.label} 기록`;
  const hint = $('#log-sheet-hint');
  if (hint) {
    hint.textContent = id === 'diaper'
      ? '소변·대변을 고르고 기록하면 다음 알림이 새로 잡혀요.'
      : id === 'feeding'
        ? '모유는 방향까지, 분유·유축은 ml까지 고르면 오늘 요약에 바로 반영돼요.'
        : def.amounts ? '분량을 고르고 기록하면 다음 알림이 새로 잡혀요.' : '메모를 남기고 기록하면 다음 알림이 새로 잡혀요.';
  }

  const feedMode = $('#log-feed-mode');
  // 모유·분유는 수유 카드에서만 고른다. 유축·이유식은 분량만 남기면 유축으로 기록된다.
  if (feedMode) feedMode.hidden = id !== 'feeding';
  const feedSide = $('#log-feed-side');
  if (feedSide) feedSide.hidden = id !== 'feeding';
  const diaperKind = $('#log-diaper-kind');
  if (diaperKind) diaperKind.hidden = id !== 'diaper';
  const backdateRow = $('#log-backdate');
  if (backdateRow) backdateRow.hidden = false;

  syncLogChips(feedMode, 'mode', logMode);
  syncLogChips(feedSide, 'side', logSide);
  syncLogChips(diaperKind, 'diaper', logDiaper);
  syncLogChips(backdateRow, 'backdate', String(logBackdate));

  const amounts = $('#log-amounts');
  if (amounts) {
    amounts.hidden = !def.amounts;
    amounts.innerHTML = def.amounts
      ? def.amounts.map((n) => `<button class="amount-chip" type="button" data-amount="${n}" aria-pressed="${logAmount === n}">${n}ml</button>`).join('')
      : '';
  }
  const amountField = $('#log-amount-field');
  if (amountField) amountField.hidden = !def.amounts;
  const amountInput = $('#log-amount');
  if (amountInput) amountInput.value = logAmount == null ? '' : String(logAmount);
  const noteInput = $('#log-note');
  if (noteInput) noteInput.value = '';

  sheet.hidden = false;
  document.body.classList.add('sheet-open');
  return undefined;
}

function closeLogSheet() {
  const sheet = $('#log-sheet');
  if (sheet) sheet.hidden = true;
  document.body.classList.remove('sheet-open');
  logTargetId = null;
  logAmount = null;
  logMode = null;
  logSide = null;
  logDiaper = null;
  logBackdate = 0;
}

function initLogSheet() {
  const sheet = $('#log-sheet');
  if (!sheet) return;
  const amounts = $('#log-amounts');
  if (amounts) {
    amounts.addEventListener('click', (event) => {
      const btn = event.target.closest('.amount-chip');
      if (!btn) return;
      logAmount = Number(btn.dataset.amount);
      $$('.amount-chip', amounts).forEach((chip) => chip.setAttribute('aria-pressed', String(chip === btn)));
      const amountInput = $('#log-amount');
      if (amountInput) amountInput.value = String(logAmount);
    });
  }
  $('#log-amount')?.addEventListener('input', (event) => {
    const value = Number(event.target.value);
    logAmount = Number.isFinite(value) ? value : null;
    if (amounts) $$('.amount-chip', amounts).forEach((chip) => chip.setAttribute('aria-pressed', String(Number(chip.dataset.amount) === logAmount)));
  });

  [['log-feed-mode', 'mode', (v) => { logMode = v; }],
    ['log-feed-side', 'side', (v) => { logSide = v; if (v && !logMode) logMode = 'breast'; }],
    ['log-diaper-kind', 'diaper', (v) => { logDiaper = v; }],
    ['log-backdate', 'backdate', (v) => { logBackdate = Number(v) || 0; }]].forEach(([id, attr, set]) => {
    const row = $(`#${id}`);
    if (!row) return;
    row.addEventListener('click', (event) => {
      const btn = event.target.closest('.amount-chip');
      if (!btn || !(attr in btn.dataset)) return;
      set(btn.dataset[attr]);
      syncLogChips(row, attr, String(btn.dataset[attr]));
      if (attr === 'side' && logSide) {
        const modeRow = $('#log-feed-mode');
        syncLogChips(modeRow, 'mode', logMode);
      }
    });
  });

  $('#log-cancel')?.addEventListener('click', closeLogSheet);
  $('#log-sheet-close')?.addEventListener('click', closeLogSheet);
  sheet.addEventListener('click', (event) => {
    if (event.target === sheet) closeLogSheet();
  });
  $('#log-save')?.addEventListener('click', () => {
    const id = logTargetId;
    if (!id) { closeLogSheet(); return; }
    const def = TIMER_DEFS.find((d) => d.id === id);
    const amountInput = $('#log-amount');
    const noteInput = $('#log-note');
    const amountText = amountInput && !$('#log-amount-field')?.hidden ? amountInput.value.trim() : '';
    const payload = {
      amountMl: amountText === '' ? null : Number(amountText),
      note: noteInput && noteInput.value.trim() ? noteInput.value.trim() : null,
    };
    if (!def || !Number.isFinite(payload.amountMl)) payload.amountMl = null;
    if (id === 'feeding') {
      payload.mode = logMode;
      payload.side = logMode === 'breast' ? logSide : null;
    }
    if (id === 'solid') {
      // 유축은 분량만 남긴다 — 모드를 붙이면 이름이 '유축 유축'처럼 겹친다.
      payload.mode = null;
      payload.side = null;
    }
    if (id === 'diaper') payload.diaper = logDiaper;
    if (logBackdate > 0) payload.backdateMinutes = logBackdate;
    closeLogSheet();
    timerAction(id, 'log', payload);
  });
}

/* ------------------------------------------------- 부모 요약 · 야간 모드 */

/** 화면에서 바로 쓰는 부모 요약 — 서버(lib/baby-stats.mjs)와 같은 규칙, 같은 모양. */
function localBabyStats(now = Date.now()) {
  const dayOf = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  };
  const today = dayOf(now);
  const logsOf = (t) => (Array.isArray(t && t.history) ? t.history : [])
    .filter((e) => e && (e.kind === 'log' || e.kind === 'record') && typeof e.at === 'string')
    .map((e) => ({ ...e, ms: Date.parse(e.at) }))
    .filter((e) => Number.isFinite(e.ms))
    .sort((a, b) => a.ms - b.ms);
  const lastOf = (list) => (list.length ? list[list.length - 1] : null);
  const sumMl = (list) => list.reduce((s, e) => (Number.isFinite(Number(e.amountMl)) ? s + Number(e.amountMl) : s), 0);
  const since = (ms) => (Number.isFinite(ms) ? Math.max(0, now - ms) : null);

  const sleepTimer = state.timers.sleep;
  const sleepLogs = logsOf(sleepTimer);
  const lastSleep = lastOf(sleepLogs);
  const sleeping = Boolean(sleepTimer && sleepTimer.running);
  const awakeMs = sleeping ? 0 : lastSleep ? since(lastSleep.ms) : null;

  const feedingTimer = state.timers.feeding;
  const feedingLogs = logsOf(feedingTimer);
  const lastFeed = lastOf(feedingLogs);
  const diaperTimer = state.timers.diaper;
  const diaperLogs = logsOf(diaperTimer);
  const lastDiaper = lastOf(diaperLogs);

  const todayLogs = (list) => list.filter((e) => dayOf(e.ms) === today);
  const feedToday = todayLogs(feedingLogs);
  const sleepToday = todayLogs(sleepLogs);
  const diaperToday = todayLogs(diaperLogs);
  const breastToday = feedToday.filter((e) => e.mode === 'breast' || (!e.mode && e.amountMl == null));
  const sleepTotal = sleepToday.reduce((s, e) => s + (Number.isFinite(Number(e.durationMs)) ? Number(e.durationMs) : 0), 0);

  const feedingText = (entry) => {
    if (!entry) return '';
    const amount = entry.amountMl != null ? `${Number(entry.amountMl)}ml` : '';
    if (entry.mode === 'formula') return `분유 ${amount}`.trim();
    if (entry.mode === 'pumped') return `유축 ${amount}`.trim();
    if (entry.mode === 'breast') return `모유 ${entry.side === 'left' ? '왼쪽' : entry.side === 'right' ? '오른쪽' : ''}`.trim();
    return `수유 ${amount}`.trim();
  };
  const diaperText = (kind) => (kind === 'pee' ? '소변' : kind === 'poop' ? '대변' : kind === 'both' ? '소변·대변' : '기저귀');

  const awakeText = sleeping
    ? `자는 중${sleepTimer && sleepTimer.startedAt ? ` · ${fmtSpan(timerElapsedMs(sleepTimer, now), 'floor')}째` : ''}`
    : awakeMs === null ? '수면 기록 없음' : `깬 지 ${fmtSpan(awakeMs, 'floor')}`;

  const parts = [];
  if (sleeping) parts.push(awakeText);
  else if (awakeMs !== null) parts.push(`깬 지 ${fmtSpan(awakeMs, 'floor')}`);
  if (lastFeed) parts.push(`마지막 수유 ${fmtSpan(since(lastFeed.ms), 'floor')} 전`);
  if (feedToday.length) parts.push(`오늘 분유·유축 ${sumMl(feedToday)}ml`);
  if (diaperToday.length) parts.push(`기저귀 ${diaperToday.length}번`);
  if (!parts.length) parts.push('오늘 기록이 아직 없어요');

  return {
    now,
    date: today,
    awake: { sleeping, awakeMs, text: awakeText },
    lastFeeding: {
      at: lastFeed ? lastFeed.at : null,
      agoMs: lastFeed ? since(lastFeed.ms) : null,
      amountMl: lastFeed && lastFeed.amountMl != null ? Number(lastFeed.amountMl) : null,
      mode: lastFeed?.mode || null,
      side: lastFeed?.side || null,
      text: lastFeed ? `${feedingText(lastFeed)} · ${fmtSpan(since(lastFeed.ms), 'floor')} 전` : '수유 기록 없음',
    },
    lastDiaper: {
      at: lastDiaper ? lastDiaper.at : null,
      agoMs: lastDiaper ? since(lastDiaper.ms) : null,
      kind: lastDiaper?.diaper || null,
      text: lastDiaper ? `${diaperText(lastDiaper.diaper)} · ${fmtSpan(since(lastDiaper.ms), 'floor')} 전` : '기저귀 기록 없음',
    },
    today: {
      date: today,
      feeding: {
        count: feedToday.length,
        totalMl: sumMl(feedToday),
        breastCount: breastToday.length,
        leftCount: breastToday.filter((e) => e.side === 'left').length,
        rightCount: breastToday.filter((e) => e.side === 'right').length,
      },
      sleep: { count: sleepToday.length, totalMs: sleepTotal },
      diaper: {
        total: diaperToday.length,
        pee: diaperToday.filter((e) => e.diaper === 'pee' || e.diaper === 'both').length,
        poop: diaperToday.filter((e) => e.diaper === 'poop' || e.diaper === 'both').length,
      },
    },
    summary: parts.join(' · '),
  };
}

function renderBabySummary(now = Date.now()) {
  const b = localBabyStats(now);
  state.baby = b;  const awake = $('#baby-awake');
  if (awake) awake.textContent = b.awake.text;
  const lastFeed = $('#baby-last-feeding');
  if (lastFeed) lastFeed.textContent = b.lastFeeding.at ? `마지막 수유 ${b.lastFeeding.text}` : '마지막 수유 기록 없어요';
  const lastDiaper = $('#baby-last-diaper');
  if (lastDiaper) lastDiaper.textContent = b.lastDiaper.at ? `마지막 기저귀 ${b.lastDiaper.text}` : '마지막 기저귀 기록 없어요';

  const f = b.today.feeding;
  const d = b.today.diaper;
  const todayParts = [];
  const feedBits = [];
  if (f.totalMl) feedBits.push(`분유·유축 ${f.totalMl}ml`);
  if (f.breastCount) feedBits.push(`모유 ${f.breastCount}번`);
  todayParts.push(feedBits.length ? `오늘 ${feedBits.join(' · ')}` : '오늘 수유 기록 없음');
  todayParts.push(b.today.sleep.count ? `수면 ${fmtSpan(b.today.sleep.totalMs, 'floor')}` : '수면 기록 없음');
  todayParts.push(d.total ? `기저귀 ${d.total}번(소변 ${d.pee}·대변 ${d.poop})` : '기저귀 기록 없음');
  const today = $('#baby-today');
  if (today) today.textContent = todayParts.join(' · ');

  const undo = $('#baby-undo');
  if (undo) {
    const any = timerList().some((t) => t.undoable);
    undo.disabled = !any;
    undo.setAttribute('aria-disabled', String(!any));
  }

  renderTodayTimeline(now);
}

/* ------------------------------------------------- 오늘의 실행 기록(타임라인) */

/** '00:00' 형식의 시각 — 기록·눈금에 쓴다. */
function hhmm(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 길이를 '1시간 30분'으로. */
function durText(ms) {
  const total = Math.floor(Math.max(0, Number(ms) || 0) / MINUTE_MS);
  if (total <= 0) return '';
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h}시간 ${m}분`;
  if (h) return `${h}시간`;
  return `${m}분`;
}

/**
 * 오늘의 실행 기록 — 서버(lib/today-timeline.mjs)와 같은 모양·같은 규칙.
 * 화면 기록(state.timers)만으로 그리므로 데모 모드에서도 그대로 보인다.
 * 수면·목욕처럼 durationMs가 있는 기록은 막대, 나머지는 점으로 찍는다.
 */
function localTodayTimeline(now = Date.now()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const dayStartMs = start.getTime();
  const dayEndMs = dayStartMs + 24 * 60 * MINUTE_MS;
  const rows = [];

  for (const def of TIMER_DEFS) {
    const t = state.timers[def.id];
    const history = Array.isArray(t && t.history) ? t.history : [];
    const points = [];
    const spans = [];
    let totalMs = 0;
    let totalMl = 0;
    let breast = 0;
    let pee = 0;
    let poop = 0;

    for (const entry of history) {
      if (!entry || (entry.kind !== 'log' && entry.kind !== 'record') || typeof entry.at !== 'string') continue;
      const ms = Date.parse(entry.at);
      if (!Number.isFinite(ms) || ms < dayStartMs || ms >= dayEndMs) continue;
      const durationMs = Number.isFinite(Number(entry.durationMs)) ? Math.max(0, Number(entry.durationMs)) : 0;
      // entryShortText는 앞에 시각이 붙으므로 점 설명에는 내용만 쓴다.
      const text = entryShortText(entry).replace(/^\d{1,2}:\d{2}\s*·?\s*/, '').trim() || def.short;
      points.push({ ms, label: hhmm(ms), text });
      if (durationMs > 0) {
        totalMs += durationMs;
        spans.push({
          startMs: Math.max(dayStartMs, ms - durationMs),
          endMs: Math.min(ms, dayEndMs),
          ongoing: false,
          text: `${durText(durationMs)} · ${hhmm(ms - durationMs)}~${hhmm(ms)}`,
        });
      }
      if (entry.amountMl != null && Number.isFinite(Number(entry.amountMl))) totalMl += Number(entry.amountMl);
      if (entry.mode === 'breast') breast += 1;
      if (entry.diaper === 'pee' || entry.diaper === 'both') pee += 1;
      if (entry.diaper === 'poop' || entry.diaper === 'both') poop += 1;
    }

    if (t && t.running && typeof t.startedAt === 'string') {
      const startedMs = Date.parse(t.startedAt);
      if (Number.isFinite(startedMs) && startedMs >= dayStartMs && startedMs < dayEndMs) {
        spans.push({
          startMs: startedMs,
          endMs: Math.min(now, dayEndMs),
          ongoing: true,
          text: `${durText(now - startedMs) || '방금'}째 진행 중`,
        });
      }
    }

    if (!points.length && !spans.length) continue;
    const count = points.length;
    const parts = [];
    if (count) parts.push(`${count}번`);
    if (totalMl) parts.push(`${totalMl}ml`);
    if (totalMs) parts.push(durText(totalMs));
    if (def.id === 'feeding' && breast) parts.push(`모유 ${breast}`);
    if (def.id === 'diaper' && count) parts.push(`소변 ${pee} · 대변 ${poop}`);
    if (!parts.length && spans.length) parts.push('진행 중');
    rows.push({
      id: def.id,
      label: def.label,
      short: def.short,
      icon: def.icon,
      count,
      totalMs,
      totalMl,
      detail: parts.join(' · '),
      points,
      spans,
      lastMs: points.length ? points[points.length - 1].ms : null,
    });
  }

  const count = rows.reduce((sum, row) => sum + row.count, 0);
  return { dayStartMs, dayEndMs, nowMs: now, rows, count, empty: rows.length === 0 };
}

function pctOf(ms, start, end) {
  const span = Math.max(1, end - start);
  return clamp(((ms - start) / span) * 100, 0, 100);
}

function todayRowHtml(row, tl) {
  const bars = row.spans.map((s) => {
    const left = pctOf(s.startMs, tl.dayStartMs, tl.dayEndMs);
    const width = Math.max(0.6, pctOf(s.endMs, tl.dayStartMs, tl.dayEndMs) - left);
    return `<span class="daylog-bar${s.ongoing ? ' is-ongoing' : ''}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%" title="${esc(s.text)}"></span>`;
  }).join('');
  const dots = row.points.map((p) => {
    const left = pctOf(p.ms, tl.dayStartMs, tl.dayEndMs);
    return `<span class="daylog-dot" style="left:${left.toFixed(2)}%" title="${esc(p.label)} · ${esc(p.text)}"></span>`;
  }).join('');
  const nowPct = pctOf(tl.nowMs, tl.dayStartMs, tl.dayEndMs);
  return `
    <div class="daylog-row" data-id="${row.id}" style="--row: var(--today-${row.id}, var(--accent))">
      <div class="daylog-row-head">
        <span class="daylog-icon" aria-hidden="true">${row.icon}</span>
        <span class="daylog-label">${esc(row.short)}</span>
      </div>
      <div class="daylog-track" role="img"
           aria-label="${esc(row.label)} 오늘 ${esc(row.detail || `기록 ${row.count}건`)}">
        <span class="daylog-grid" aria-hidden="true"></span>
        ${bars}
        ${dots}
        <span class="daylog-now" style="left:${nowPct.toFixed(2)}%" aria-hidden="true"></span>
      </div>
      <div class="daylog-row-meta" title="${esc(row.detail || `${row.count}번`)}">${esc(row.detail || `${row.count}번`)}</div>
    </div>`;
}

function renderTodayTimeline(now = Date.now()) {
  const wrap = $('#daylog-rows');
  if (!wrap) return null;
  const tl = localTodayTimeline(now);
  state.timeline = tl;

  const badge = $('#baby-daylog-count');
  if (badge) badge.textContent = `${tl.count}건`;

  const sub = $('#baby-daylog-sub');
  if (sub) {
    if (tl.empty) sub.textContent = '오늘 기록이 아직 없어요';
    else {
      const parts = tl.rows.map((row) => `${row.short} ${row.count ? `${row.count}번` : durText(row.totalMs)}`);
      sub.textContent = `오늘 ${parts.join(' · ')}`;
    }
  }

  const empty = $('#daylog-empty');
  if (empty) empty.hidden = !tl.empty;

  wrap.innerHTML = tl.rows.map((row) => todayRowHtml(row, tl)).join('');

  const tbody = $('#daylog-table-body');
  if (tbody) {
    tbody.innerHTML = tl.empty
      ? '<tr><td colspan="4" class="daylog-table-empty">오늘 기록 없음</td></tr>'
      : tl.rows.map((row) => `
        <tr>
          <th scope="row"><span class="daylog-table-icon" aria-hidden="true">${row.icon}</span>${esc(row.short)}</th>
          <td>${row.count ? `${row.count}번` : '—'}</td>
          <td>${esc(row.detail.replace(/^\d+번 ?·? ?/, '') || '—') || '—'}</td>
          <td class="daylog-table-last">${row.lastMs ? hhmm(row.lastMs) : '—'}</td>
        </tr>`).join('');
  }
  return tl;
}

const NIGHT_KEY = 'homehub.nightOverride';

function loadNightOverride() {
  try {
    const saved = localStorage.getItem(NIGHT_KEY);
    if (saved === 'on') return true;
    if (saved === 'off') return false;
  } catch (_) { /* 저장소 없음 */ }
  return null;
}

/** 수면 타이머가 돌거나 밤 시간대(기본 22:00~06:00)면 야간 저자극 모드. */
function nightModeOn(now = new Date()) {
  if (state.nightOverride === true) return true;
  if (state.nightOverride === false) return false;
  if (state.timers.sleep && state.timers.sleep.running) return true;
  const hour = now.getHours();
  const { startHour, endHour } = CONFIG.night;
  return startHour > endHour ? hour >= startHour || hour < endHour : hour >= startHour && hour < endHour;
}

function applyNightMode() {
  const on = nightModeOn();
  if (document.body && document.body.classList) document.body.classList.toggle('night', on);
  const btn = $('#night-btn');
  if (btn) {
    btn.setAttribute('aria-pressed', String(on));
    btn.dataset.override = state.nightOverride === null ? 'auto' : state.nightOverride ? 'on' : 'off';
    const label = state.nightOverride === null ? (on ? '야간 모드 (자동으로 켜짐)' : '야간 모드 (자동)') : state.nightOverride ? '야간 모드 켜짐' : '야간 모드 꺼짐';
    btn.title = label;
    btn.setAttribute('aria-label', on ? '야간 모드 끄기' : '야간 모드 켜기');
  }
  return on;
}

function toggleNightMode() {
  const on = nightModeOn();
  state.nightOverride = !on;
  try { localStorage.setItem(NIGHT_KEY, state.nightOverride ? 'on' : 'off'); } catch (_) { /* 저장소 없음 */ }
  applyNightMode();
  if (state.panel === 'standby') {
    applyMascotLook();
    setStandbyBubble();
  }
  toast(state.nightOverride ? '야간 모드를 켰어요 · 화면을 어둡게 줄였어요' : '야간 모드를 껐어요');
}

/** 방금 기록 한 번 취소 — 서버면 /api/timers/all/undo, 데모면 화면 기록을 직접 되돌린다. */
async function undoTimerNow(id = 'all') {
  if (state.backend !== 'live') return demoUndoTimer(id);
  try {
    const res = await request('POST', `${CONFIG.endpoints.timers}/${encodeURIComponent(id)}/undo`, {});
    const body = res.data || {};
    if (!res.ok || body.ok === false) {
      toast(body.message || '되돌릴 기록이 없어요', 'warn');
      return null;
    }
    if (Array.isArray(body.timers)) applyTimers({ timers: body.timers, alerts: body.timerAlerts, baby: body.baby });
    else if (body.timer) applyTimers({ timers: [body.timer], alerts: body.timerAlerts, baby: body.baby });
    syncAll();
    setBubble('done', (body.mascot && body.mascot.text) || body.message, 5200);
    if (body.speech) TTS.speak(body.speech);
    toast(body.message);
    return body;
  } catch (err) {
    toast(`되돌리지 못했어요 (${err.message})`, 'warn');
    return null;
  }
}

function demoUndoTimer(id = 'all') {
  // 방금 누른 리셋이 있으면 그것부터 되돌린다(서버 undo와 같은 순서).
  const resetTarget = (id === 'all' ? timerList() : [state.timers[id]])
    .filter((t) => t && t.resetUndo)
    .sort((a, b) => (b.resetUndo.ms || 0) - (a.resetUndo.ms || 0))[0];
  if (resetTarget) {
    const t = resetTarget;
    const snap = t.resetUndo;
    t.running = Boolean(snap.prev.running);
    t.startedAt = snap.prev.startedAt;
    t.elapsedMs = Math.max(0, Number(snap.prev.elapsedMs) || 0);
    t.lastRecordedAt = snap.prev.lastRecordedAt;
    t.nextDueAt = snap.prev.nextDueAt;
    if (Array.isArray(snap.history)) t.history = snap.history.slice(-10);
    t.resetUndo = null;
    t.undoable = false;
    const message = `${t.label} 리셋을 되돌렸어요. (데모)`;
    applyTimers({ timers: timerList() });
    setBubble('done', message, 4800);
    TTS.speak(message);
    toast(message);
    return { ok: true, message };
  }

  const candidates = (id === 'all' ? timerList() : [state.timers[id]]).filter(Boolean)
    .map((t) => {
      const history = Array.isArray(t.history) ? t.history : [];
      const last = history[history.length - 1];
      return last && last.at && (last.kind === 'log' || last.kind === 'record') ? { t, last, ms: Date.parse(last.at) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (Number.isFinite(b.ms) ? b.ms : 0) - (Number.isFinite(a.ms) ? a.ms : 0));
  const target = candidates[0];
  if (!target) {
    toast('되돌릴 기록이 없어요', 'warn');
    return null;
  }
  const { t } = target;
  const history = t.history.slice(0, -1);
  const lastLog = [...history].reverse().find((e) => e && (e.kind === 'log' || e.kind === 'record') && e.at);
  t.history = history;
  t.running = false;
  t.startedAt = null;
  t.elapsedMs = 0;
  t.lastRecordedAt = lastLog ? lastLog.at : null;
  t.nextDueAt = lastLog ? new Date(Date.parse(lastLog.at) + Math.max(1, Number(t.intervalMinutes) || 0) * MINUTE_MS).toISOString() : null;
  const message = `${t.label} 방금 기록을 취소했어요. (데모)`;
  applyTimers({ timers: timerList() });
  setBubble('done', message, 4800);
  TTS.speak(message);
  toast(message);
  return { ok: true, message };
}

/** 돌고 있는 타이머를 "N분 전부터"로 당긴다. */
async function backdateTimer(id, minutes = 5) {
  const t = state.timers[id];
  if (!t) return null;
  const value = Math.max(1, Math.min(120, Number(minutes) || 5));
  if (state.backend !== 'live') {
    if (!t.running || !t.startedAt) { toast(`${t.label} 타이머가 돌고 있지 않아요`, 'warn'); return null; }
    t.startedAt = new Date(Date.parse(t.startedAt) - value * MINUTE_MS).toISOString();
    applyTimers({ timers: timerList() });
    const message = `${t.label} 시작을 ${value}분 앞당겼어요. (데모)`;
    setBubble('done', message, 4600);
    toast(message);
    return { ok: true, message };
  }
  try {
    const res = await request('POST', `${CONFIG.endpoints.timers}/${encodeURIComponent(id)}/backdate`, { minutes: value });
    const body = res.data || {};
    if (!res.ok || body.ok === false) {
      toast(body.message || '시간을 보정하지 못했어요', 'warn');
      return null;
    }
    if (Array.isArray(body.timers)) applyTimers({ timers: body.timers, alerts: body.timerAlerts, baby: body.baby });
    else if (body.timer) applyTimers({ timers: [body.timer], alerts: body.timerAlerts, baby: body.baby });
    syncAll();
    setBubble('done', body.message, 4600);
    if (body.speech) TTS.speak(body.speech);
    toast(body.message);
    return body;
  } catch (err) {
    toast(`시간을 보정하지 못했어요 (${err.message})`, 'warn');
    return null;
  }
}

/* ---------------------------------------------------------------- 대기 화면 */
/*
   대기(스탠드바이) 화면 = 디지털 액자.
   - 왼쪽: 시계·대구 날씨·D-day·오늘 일정·돌아가는 육아 타이머 요약
   - 오른쪽: 몬치치 (asidedml .mascot-card 그대로 — 모드를 바꿔도 자리를 뜨지 않는다)
   - 왼쪽을 한 번 터치하거나 안내 바를 누르면 왼쪽만 제어판으로 펼쳐지고,
     60초 동안 조작이 없거나 '액자 모드'를 누르면 다시 대기 화면으로 돌아온다.

   시간은 화면 틱에 기대지 않는다. 타이머는 서버가 저장한 startedAt·lastRecordedAt에서
   매번 다시 계산하고(timerElapsedMs), 화면이 돌아오면 즉시 서버 상태와 맞춘다(resumeSync).
*/

const WEEKDAY_FULL = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
const DAY_MS = 86400000;

let idleReturnTimer = null;
let frameTimer = null;
let standbyForm = { kind: null, id: null };

const DEMO_DDAY = [
  { title: '금콩이 만나는 날', date: '2027-05-31', note: '2027년 5월 31일' },
  { title: '가족 여행', daysFromNow: 51, note: '샘플' },
];
const DEMO_EVENTS = [
  { title: '디지털 리뷰 미팅', time: '16:00' },
  { title: '저녁 약속', time: '19:00' },
  { title: '산부인과 정기검진', daysFromNow: 2, time: '10:30' },
  { title: '금콩이 방 정리', daysFromNow: 4, time: null },
];

function isoDateLocal(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 'YYYY-MM-DD'가 오늘로부터 며칠인지(기기 시간대). 서버 라벨이 없을 때만 씀. */
function diffDaysLocal(dateOnly, now = Date.now()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateOnly || ''));
  if (!match) return null;
  const target = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const today = new Date(now);
  const base = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target - base) / DAY_MS);
}

function labelForDiff(diff) {
  if (!Number.isFinite(diff)) return '';
  if (diff === 0) return 'D-DAY';
  return diff > 0 ? `D-${diff}` : `D+${-diff}`;
}

function ddayLabelOf(item, now = Date.now()) {
  if (!item) return '';
  const reported = Number(item.diffDays);
  if (Number.isFinite(reported) && item.label) return String(item.label);
  if (Number.isFinite(reported)) return labelForDiff(reported);
  return labelForDiff(diffDaysLocal(item.date, now));
}

function ddayToneOf(item, now = Date.now()) {
  const diff = Number.isFinite(Number(item && item.diffDays)) ? Number(item.diffDays) : diffDaysLocal(item && item.date, now);
  if (!Number.isFinite(diff)) return '';
  if (diff < 0) return 'past';
  if (diff === 0) return 'today';
  if (diff <= 7) return 'soon';
  return 'future';
}

function monthDayText(dateOnly) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateOnly || ''));
  if (!match) return '';
  return `${Number(match[2])}월 ${Number(match[3])}일`;
}

function sortDdayItems(list, now = Date.now()) {
  const withDiff = list.map((item) => ({
    item,
    diff: Number.isFinite(Number(item.diffDays)) ? Number(item.diffDays) : diffDaysLocal(item.date, now),
  }));
  withDiff.sort((a, b) => {
    const aPast = !(a.diff >= 0);
    const bPast = !(b.diff >= 0);
    if (aPast !== bPast) return aPast ? 1 : -1;
    if (a.diff !== b.diff) return aPast ? b.diff - a.diff : a.diff - b.diff;
    return String(a.item.title).localeCompare(String(b.item.title), 'ko');
  });
  return withDiff.map((entry) => entry.item);
}

function updateStandbyClock(now = new Date()) {
  const hm = $('#standby-clock-hm');
  if (hm) hm.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const sec = $('#standby-clock-sec');
  if (sec) sec.textContent = pad2(now.getSeconds());
  const dateText = `${now.getMonth() + 1}월 ${now.getDate()}일 ${WEEKDAY_FULL[now.getDay()]}`;
  const date = $('#standby-date');
  if (date) date.textContent = dateText;
  // 사진 액자 하단 바의 시계 — 사진 아래에서 작게 지금 시각만 보여 준다.
  const frameClock = $('#frame-clock');
  if (frameClock) frameClock.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const frameDate = $('#frame-date');
  if (frameDate) frameDate.textContent = dateText;
}

/**
 * 대기 화면 날씨 위젯 — 기온·하늘·오늘 최저/최고·미세먼지 등급.
 * 서버가 값을 못 받아 와도 마지막 값을 그대로 두고, 값이 아예 없을 때만 조용히 숨긴다.
 */
function renderStandbyWeather() {
  const w = state.weather || {};
  const wrap = $('#standby-weather');
  const temp = $('#standby-weather-temp');
  const place = $('#standby-weather-place');
  const cond = $('#standby-weather-cond');
  const extra = $('#standby-weather-extra');
  const icon = $('#standby-weather-icon');
  const tempNumber = w.temp === null || w.temp === undefined || w.temp === '' ? NaN : Number(w.temp);
  const rounded = Math.round(tempNumber);
  const hasTemp = Number.isFinite(rounded);
  if (wrap) {
    wrap.hidden = !hasTemp;
    wrap.dataset.stale = String(Boolean(w.stale));
    wrap.title = w.stale ? '마지막으로 받은 날씨예요' : '';
  }
  if (temp) temp.textContent = hasTemp ? String(rounded) : '–';
  if (place) place.textContent = w.place || '대구';
  if (cond) cond.textContent = w.cond || '맑음';
  if (extra) {
    const parts = [];
    if (Number.isFinite(Number(w.low)) && Number.isFinite(Number(w.high))) {
      parts.push(`최저 ${Math.round(Number(w.low))}° · 최고 ${Math.round(Number(w.high))}°`);
    }
    if (w.dust) parts.push(`미세먼지 ${w.dust}`);
    if (w.pm25Grade && w.pm25Grade !== w.dust) parts.push(`초미세 ${w.pm25Grade}`);
    extra.textContent = parts.join(' · ') || '날씨를 불러오는 중';
  }
  if (icon) icon.innerHTML = weatherIconFor(w.cond, w.icon);
  // 날씨가 바뀌면 제어판 몬치치 포즈·대기 화면 말풍선도 따라 바뀐다.
  applyMascotLook();
}

function renderDday(now = Date.now()) {
  const list = $('#dday-list');
  if (!list) return;
  const items = sortDdayItems(Array.isArray(state.dday) ? state.dday : [], now);
  list.innerHTML = items.map((item) => {
    const tone = ddayToneOf(item, now);
    const diff = Number.isFinite(Number(item.diffDays)) ? Number(item.diffDays) : diffDaysLocal(item.date, now);
    const sub = item.note ? String(item.note) : diff === 0 ? '오늘' : diff > 0 ? `${diff}일 남음` : `${-diff}일 지남`;
    return `
    <li class="dday-item" data-act="dday:edit" data-id="${esc(item.id)}" data-tone="${tone}">
      <span class="dday-label">${esc(ddayLabelOf(item, now))}</span>
      <span class="dday-body">
        <strong>${esc(item.title)}</strong>
        <small>${esc(monthDayText(item.date))}${sub ? ` · ${esc(sub)}` : ''}</small>
      </span>
      ${item.icon ? `<span class="dday-emoji" aria-hidden="true">${esc(item.icon)}</span>` : ''}
    </li>`;
  }).join('');
  const empty = $('#dday-empty');
  if (empty) empty.hidden = items.length > 0;
  const card = $('#dday-card');
  if (card) card.dataset.count = String(items.length);
}

/** 오늘 일정 — 서버가 오늘자만 주지만, 데모·오프라인에서는 화면에서도 한 번 걸러 준다. 여러 날 일정은 오늘도 보인다. */
function todayEvents(now = Date.now()) {
  const today = isoDateLocal(new Date(now));
  const list = (Array.isArray(state.events) ? state.events : []).filter((event) => {
    if (!event || !event.date) return true;
    if (event.date === today) return true;
    return Boolean(event.endDate) && event.date <= today && today <= event.endDate;
  });
  return list.slice().sort((a, b) => {
    if (a.time && b.time) return a.time.localeCompare(b.time);
    if (a.time) return -1;
    if (b.time) return 1;
    return String(a.title).localeCompare(String(b.title), 'ko');
  });
}

/* --------------------------------------------- 이번 주(오늘 포함 앞으로 7일) */

const WEEK_DAYS = 7;
const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];

/** 'YYYY-MM-DD'에 일수를 더한다(달력 날짜 계산). */
function addDaysLocal(dateOnly, days = 0) {
  const at = Date.parse(`${dateOnly}T00:00:00Z`);
  if (!Number.isFinite(at)) return null;
  const n = Number.isFinite(Number(days)) ? Math.round(Number(days)) : 0;
  return new Date(at + n * DAY_MS).toISOString().slice(0, 10);
}

/** 두 날짜(YYYY-MM-DD)의 차이 — a - b (일). */
function daysBetweenLocal(a, b) {
  const left = Date.parse(`${a}T00:00:00Z`);
  const right = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
  return Math.round((left - right) / DAY_MS);
}

/** 날짜 배지 — '오늘' · '내일' · '12/13(일)'. */
function weekDayLabelLocal(dateOnly, today) {
  const diff = daysBetweenLocal(dateOnly, today);
  if (diff === null) return '';
  if (diff === 0) return '오늘';
  if (diff === 1) return '내일';
  const [, month, day] = String(dateOnly).split('-').map(Number);
  const weekday = WEEKDAY_KO[new Date(`${dateOnly}T00:00:00Z`).getUTCDay()] || '';
  return `${month}/${day}(${weekday})`;
}

/** 서버가 준 이번 주 목록과 화면이 들고 있는 오늘치를 id로 합친다(화면에서 방금 고친 것 우선). */
function knownWeekEvents() {
  const byId = new Map();
  for (const event of Array.isArray(state.upcomingEvents) ? state.upcomingEvents : []) {
    if (event && event.id) byId.set(event.id, event);
  }
  for (const event of Array.isArray(state.events) ? state.events : []) {
    if (!event) continue;
    byId.set(event.id || `${event.date}|${event.title}`, event);
  }
  return [...byId.values()];
}

/**
 * 오늘(D+0)부터 앞으로 7일(D+6) 일정 — 날짜순, 같은 날은 시각순(종일 뒤).
 * 서버(/api/status·/api/schedule)의 upcomingEvents와 같은 규칙이고, 오프라인·데모에서는 화면이 직접 계산한다.
 * 각 항목에 dayDate·dayOffset(0~6)·dayLabel을 붙인다.
 */
function upcomingEvents(now = Date.now(), days = WEEK_DAYS) {
  const today = isoDateLocal(new Date(now));
  const last = addDaysLocal(today, days - 1);
  if (!last) return [];
  const list = knownWeekEvents().filter((event) => {
    if (!event || !event.date) return false;
    const end = event.endDate && event.endDate > event.date ? event.endDate : event.date;
    return end >= today && event.date <= last;
  });
  const items = list.map((event) => {
    const dayDate = event.date < today ? today : event.date;
    const dayOffset = daysBetweenLocal(dayDate, today) ?? 0;
    // 서버가 붙인 날짜 배지가 같은 날이면 그대로 쓴다(기기 시간대와 달라도 서버 기준 유지).
    const dayLabel = event.dayDate === dayDate && event.dayLabel ? event.dayLabel : weekDayLabelLocal(dayDate, today);
    return { ...event, dayDate, dayOffset, dayLabel };
  });
  const timeKey = (event) => event.time || '99:99';
  items.sort((a, b) => a.dayOffset - b.dayOffset
    || timeKey(a).localeCompare(timeKey(b))
    || String(a.title).localeCompare(String(b.title), 'ko'));
  return items;
}

function isTimetreeEvent(event) {
  return Boolean(event && event.source === 'timetree');
}

function eventRangeText(event) {
  if (!event) return '';
  if (event.endDate) {
    const end = monthDayText(event.endDate);
    return end ? `~ ${end}` : '';
  }
  if (event.endTime && event.endTime !== event.time) return `~ ${event.endTime}`;
  return '';
}

function renderToday(now = Date.now()) {
  const list = $('#today-list');
  if (!list) return;
  const events = todayEvents(now);
  list.innerHTML = events.map((event) => {
    const badge = isTimetreeEvent(event) ? '<span class="today-tag" title="타임트리에서 가져온 일정">TimeTree</span>' : '';
    const range = eventRangeText(event);
    return `
    <li class="today-item" data-act="event:edit" data-id="${esc(event.id)}" data-source="${isTimetreeEvent(event) ? 'timetree' : 'manual'}">
      <span class="today-time" data-allday="${event.time ? 'false' : 'true'}">${event.time ? esc(event.time) : '종일'}</span>
      <span class="today-title">${esc(event.title)}${range ? `<small class="today-range">${esc(range)}</small>` : ''}</span>
      ${badge}
    </li>`;
  }).join('');
  const empty = $('#today-empty');
  if (empty) empty.hidden = events.length > 0;
  const count = $('#today-count');
  if (count) count.textContent = String(events.length);
  renderTodaySource();
}

/** 이번 주 일정 — 내일부터 D+6까지, 날짜 배지와 함께. 오늘치는 위 '오늘의 일정'에 이미 있다. */
function renderWeek(now = Date.now()) {
  const block = $('#week-block');
  const list = $('#week-list');
  if (!block || !list) return;
  const events = upcomingEvents(now).filter((event) => event.dayOffset > 0);
  block.hidden = events.length === 0;
  const count = $('#week-count');
  if (count) count.textContent = String(events.length);
  list.innerHTML = events.map((event) => {
    const range = eventRangeText(event);
    const badge = isTimetreeEvent(event) ? '<span class="today-tag" title="타임트리에서 가져온 일정">TimeTree</span>' : '';
    const when = event.time ? `${event.dayLabel} ${event.time}` : `${event.dayLabel} · 종일`;
    return `
    <li class="today-item week-item" data-act="event:edit" data-id="${esc(event.id)}" data-day="${event.dayOffset}" data-source="${isTimetreeEvent(event) ? 'timetree' : 'manual'}">
      <span class="today-day" data-allday="${event.time ? 'false' : 'true'}">${esc(when)}</span>
      <span class="today-title">${esc(event.title)}${range ? `<small class="today-range">${esc(range)}</small>` : ''}</span>
      ${badge}
    </li>`;
  }).join('');
}

/** 오늘치와 이번 주를 함께 다시 그린다. */
function renderSchedule(now = Date.now()) {
  renderToday(now);
  renderWeek(now);
}

/** 오늘 일정 카드 머리에 타임트리 동기화 상태를 조용히 한 줄로. */
function renderTodaySource() {
  const el = $('#today-source');
  if (!el) return;
  const tt = state.timetree && typeof state.timetree === 'object' ? state.timetree : null;
  if (!tt || !tt.enabled) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  let text;
  let kind = 'ok';
  if (tt.needsReconnect) {
    text = 'TimeTree · 재연결 필요';
    kind = 'warn';
  } else if (tt.lastError) {
    text = 'TimeTree · 연결 확인 필요';
    kind = 'warn';
  } else if (tt.lastSyncText) {
    text = `TimeTree · ${tt.lastSyncText} 동기화`;
  } else {
    text = 'TimeTree · 동기화 전';
  }
  el.textContent = text;
  el.dataset.state = kind;
  el.hidden = false;
}

/** 돌아가는(또는 잠깐 멈춘) 육아 타이머 요약. 경과·남은 시간은 매번 다시 계산한다. */
function standbyTimerBadges(now = Date.now()) {
  const all = timerList().map((timer) => {
    const elapsedMs = timerElapsedMs(timer, now);
    const dueInMs = timerDueMs(timer, now);
    const level = timerLevelOf(timer, now);
    let main = '';
    let sub = '';
    if (timer.running) {
      main = `${fmtSpan(elapsedMs, 'floor')}째`;
      sub = dueInMs === null ? '기록 없음' : dueInMs > 0 ? `${fmtSpan(dueInMs, 'ceil')} 남음` : '지금 챙길 시간';
    } else if (elapsedMs > 0) {
      main = `${fmtSpan(elapsedMs, 'floor')} 경과`;
      sub = '잠깐 멈춤';
    } else if (dueInMs !== null) {
      main = dueInMs > 0 ? `${fmtSpan(dueInMs, 'ceil')} 남음` : `${fmtSpan(-dueInMs, 'floor')} 지남`;
      sub = '마지막 기록 기준';
    }
    return { id: timer.id, short: timer.short || timer.label, icon: timer.icon, running: Boolean(timer.running), level, main, sub };
  });
  const running = all.filter((badge) => badge.running);
  const shown = running.length ? running : all.filter((badge) => badge.main && badge.main !== '기록 없음' && badge.sub !== '마지막 기록 기준');
  return shown;
}

function renderStandbyTimers(now = Date.now(), { rebuild = false } = {}) {
  const badges = standbyTimerBadges(now);
  const wrap = $('#standby-timers');
  if (wrap) wrap.hidden = badges.length === 0;
  const list = $('#standby-timer-list');
  if (!list) return;
  const signature = badges.map((badge) => badge.id).join(',');
  if (rebuild || list.dataset.signature !== signature || !list.childElementCount) {
    list.dataset.signature = signature;
    list.innerHTML = badges.map((badge) => `
      <li class="standby-timer" data-act="panel:control" data-level="${badge.level || ''}">
        <span class="standby-timer-icon" aria-hidden="true">${esc(badge.icon)}</span>
        <span class="standby-timer-name">${esc(badge.short)}</span>
        <strong class="standby-timer-main" id="standby-timer-${esc(badge.id)}-main">${esc(badge.main)}</strong>
        <small class="standby-timer-sub" id="standby-timer-${esc(badge.id)}-sub">${esc(badge.sub)}</small>
      </li>`).join('');
    return;
  }
  for (const badge of badges) {
    const main = $(`#standby-timer-${badge.id}-main`);
    if (main) main.textContent = badge.main;
    const sub = $(`#standby-timer-${badge.id}-sub`);
    if (sub) sub.textContent = badge.sub;
  }
}

/* ------------------------------------------------------- 디지털 액자 사진 */

function framePhotos() {
  return (Array.isArray(state.photos) ? state.photos : []).filter((photo) => photo && photo.visible !== false && photo.src);
}

function nextPhotoIndex(current, count) {
  const total = Number(count) || 0;
  if (total <= 0) return 0;
  const index = Number(current) || 0;
  return ((index % total) + total + 1) % total;
}

function prevPhotoIndex(current, count) {
  const total = Number(count) || 0;
  if (total <= 0) return 0;
  const index = Number(current) || 0;
  return ((index % total) + total - 1) % total;
}

function currentPhoto() {
  const photos = framePhotos();
  if (!photos.length) return null;
  const index = ((Number(state.frameIndex) || 0) % photos.length + photos.length) % photos.length;
  return photos[index];
}

/**
 * 이번에 읽지 못한 사진 주소 — 서버에서 파일이 지워졌거나 중간에 끊긴 사진은
 * 액자에 빈 칸/깨진 그림으로 남기지 않고 다음 사진으로 넘어간다.
 * 새로 올린 사진은 주소가 새로 생기므로 다시 시도된다.
 */
const brokenFrameSrcs = new Set();

/** 깨진 사진을 빼고 다음에 보여 줄 사진 위치. 다 깨졌으면 지금 위치 그대로. */
function nextUsablePhotoIndex(from, photos) {
  const total = photos.length;
  if (!total) return 0;
  const start = Number(from) || 0;
  for (let step = 1; step <= total; step += 1) {
    const index = ((start + step) % total + total) % total;
    if (!brokenFrameSrcs.has(String(photos[index] && photos[index].src || ''))) return index;
  }
  return ((start % total) + total) % total;
}

/** 다음 사진들을 미리 받아 둔다 — 넘길 때 빈 화면이나 반쯤 그려진 사진이 보이지 않게. */
const preloadedFrameSrcs = new Set();
function preloadFramePhotos(count = 2) {
  if (typeof Image !== 'function') return;
  const photos = framePhotos();
  if (photos.length < 2) return;
  const current = ((Number(state.frameIndex) || 0) % photos.length + photos.length) % photos.length;
  for (let step = 1; step <= Math.min(count, photos.length - 1); step += 1) {
    const photo = photos[(current + step) % photos.length];
    const src = String(photo && photo.src || '');
    if (!src || preloadedFrameSrcs.has(src) || brokenFrameSrcs.has(src)) continue;
    preloadedFrameSrcs.add(src);
    try {
      const image = new Image();
      image.src = src;
    } catch (_) {
      preloadedFrameSrcs.delete(src);
    }
  }
}

/** 액자 사진 한 장을 읽지 못했을 때(파일이 지워짐·끊긴 업로드) — 다음 사진으로 넘어간다. */
function framePhotoFailed(src) {
  const failed = String(src || ($('#frame-photo') && $('#frame-photo').getAttribute('src')) || '');
  if (!failed) return undefined;
  const first = !brokenFrameSrcs.has(failed);
  brokenFrameSrcs.add(failed);
  const photos = framePhotos();
  if (photos.length > 1) {
    state.frameIndex = nextUsablePhotoIndex(state.frameIndex, photos);
  }
  renderFrame();
  if (first && photos.length > 1) toast('사진 한 장을 읽지 못해 건너뛰었어요. 그 사진은 다시 올려 주세요', 'warn');
  return undefined;
}

function renderFrame() {
  const photos = framePhotos();
  let photo = currentPhoto();
  // 깨진 사진은 건너뛴다 — 사진이 한 장뿐이면 빈 액자 대신 그대로 둔다.
  if (photo && photos.length > 1 && brokenFrameSrcs.has(String(photo.src || ''))) {
    state.frameIndex = nextUsablePhotoIndex(state.frameIndex, photos);
    photo = currentPhoto();
  }
  const img = $('#frame-photo');
  const backdrop = $('#frame-backdrop');
  const empty = $('#frame-empty');
  const caption = $('#frame-caption');
  const dots = $('#frame-dots');
  if (img) {
    if (photo) {
      const src = String(photo.src || '');
      if (img.getAttribute('src') !== src) img.setAttribute('src', src);
      img.hidden = false;
      img.alt = photo.name ? `${photo.name} 사진` : '디지털 액자 사진';
    } else {
      img.hidden = true;
    }
  }
  // 남는 자리(세로 사진을 액자 모드에서 볼 때 양옆)를 같은 사진의 흐린 배경으로 채운다.
  if (backdrop) {
    const src = photo ? String(photo.src || '') : '';
    if (src && backdrop.style) {
      const wanted = `url("${src}")`;
      if (backdrop.style.backgroundImage !== wanted) backdrop.style.backgroundImage = wanted;
      if (backdrop.classList) backdrop.classList.add('is-on');
    } else if (backdrop.style) {
      backdrop.style.backgroundImage = 'none';
      if (backdrop.classList) backdrop.classList.remove('is-on');
    }
  }
  if (empty) empty.hidden = Boolean(photo);
  if (caption) caption.textContent = photo ? (photo.name || '') : '';
  if (dots) {
    dots.innerHTML = photos.length > 1
      ? photos.map((item, index) => `<span class="frame-dot${item === photo ? ' is-active' : ''}"></span>`).join('')
      : '';
  }
  // 사진이 한 장뿐이면 좌우 화살표는 자리를 비워 준다.
  const prev = $('#frame-prev');
  const next = $('#frame-next');
  if (prev) prev.hidden = photos.length < 2;
  if (next) next.hidden = photos.length < 2;
  // 다음 사진을 미리 받아 두면 넘길 때 빈 화면 없이 바로 뜨다.
  preloadFramePhotos();
}

/**
 * 사진 아래 한 줄 바에 올릴 활성 알림 — 챙길 때가 된 타이머가 먼저, 그다음 돌아가는 타이머.
 * 알림이 없으면 빈 배열이라 바가 자리를 차지하지 않는다.
 */
function frameAlerts(now = Date.now()) {
  const alerts = Array.isArray(state.timerAlerts) ? state.timerAlerts : [];
  const chips = alerts.slice(0, 2).map((alert) => {
    const level = alert.level || '';
    const minutes = Math.abs(Number(alert.minutes) || 0);
    const when = level === 'overdue' ? `${Math.max(1, minutes)}분 지남` : level === 'due' ? '지금' : `${Math.max(1, minutes)}분 뒤`;
    return { icon: alert.icon || '', label: alert.short || alert.label || '', when, level };
  });
  const alerted = new Set(alerts.map((alert) => alert.id));
  for (const badge of standbyTimerBadges(now)) {
    if (chips.length >= 3) break;
    if (!badge.running || alerted.has(badge.id)) continue;
    const main = String(badge.main || '').replace(/^방금째$/, '방금 시작');
    chips.push({ icon: badge.icon || '', label: badge.short || '', when: main, level: badge.level || '' });
  }
  return chips;
}

/**
 * 사진 액자 하단 바 — 시계 옆에 오늘 일정 1~2줄과 활성 알림만 짧게.
 * 1초마다 불려도 내용이 같으면 DOM을 다시 그리지 않는다(사진 위에서 깜박임 방지).
 */
function renderFrameBrief(now = Date.now()) {
  const agenda = $('#frame-agenda');
  if (agenda) {
    const events = todayEvents(now);
    const shown = events.slice(0, 2);
    const rest = events.length - shown.length;
    const rows = shown.length
      ? shown.map((event) => `<li class="frame-agenda-item"><span class="frame-agenda-time">${event.time ? esc(event.time) : '종일'}</span><span class="frame-agenda-title">${esc(event.title)}</span></li>`).join('')
      : '<li class="frame-agenda-item frame-agenda-empty">오늘은 일정이 없어요</li>';
    // 남은 일정은 세 번째 줄을 만들지 않고 마지막 줄 끝에 '외 N개'로 붙인다(최대 1~2줄 유지).
    const withMore = rest > 0
      ? rows.replace(/<\/li>$/, `<span class="frame-agenda-more">외 ${rest}개</span></li>`)
      : rows;
    const signature = withMore;
    if (agenda.dataset.signature !== signature) {
      agenda.dataset.signature = signature;
      agenda.innerHTML = withMore;
    }
  }

  const wrap = $('#frame-alerts');
  if (wrap) {
    const chips = frameAlerts(now);
    const signature = chips.map((chip) => `${chip.icon}${chip.label}${chip.when}${chip.level}`).join('|');
    if (wrap.dataset.signature !== signature) {
      wrap.dataset.signature = signature;
      wrap.innerHTML = chips.map((chip) => `<button class="frame-alert" type="button" data-act="panel:control" data-level="${esc(chip.level)}">`
        + `<span class="frame-alert-icon" aria-hidden="true">${esc(chip.icon)}</span>`
        + `<span class="frame-alert-label">${esc(chip.label)}</span>`
        + `<strong class="frame-alert-when">${esc(chip.when)}</strong></button>`).join('');
      wrap.hidden = chips.length === 0;
    }
  }
}

function renderFrameManage() {
  const list = $('#frame-list');
  if (!list) return;
  const photos = Array.isArray(state.photos) ? state.photos : [];
  list.innerHTML = photos.map((photo) => {
    const visible = photo.visible !== false;
    return `
    <li class="frame-item" data-visible="${visible}">
      <img class="frame-thumb" src="${esc(photo.src)}" alt="" loading="lazy" decoding="async">
      <span class="frame-item-name">${esc(photo.name || '사진')}</span>
      <button class="mini-btn" type="button" data-act="photo:visible" data-id="${esc(photo.id)}" data-visible="${visible}" aria-pressed="${visible}">${visible ? '보임' : '숨김'}</button>
      <button class="ghost-btn frame-delete" type="button" data-act="photo:delete" data-id="${esc(photo.id)}">삭제</button>
    </li>`;
  }).join('');
  const empty = $('#frame-list-empty');
  if (empty) empty.hidden = photos.length > 0;
  syncFrameInterval();
}

/** 사진 넘기는 간격 선택상자에 지금 값을 보여 준다. */
function syncFrameInterval() {
  const select = $('#frame-interval');
  if (!select) return;
  const seconds = Math.round(Number(state.slideshowSec) || CONFIG.frameSlideshowSec);
  select.value = String(seconds);
}

/** 넘기는 간격을 서버에 저장하고 바로 적용한다(10~30초). */
async function setFrameInterval(seconds) {
  const value = Math.round(Number(seconds));
  if (!Number.isFinite(value)) return;
  const clamped = Math.max(10, Math.min(30, value));
  state.slideshowSec = clamped;
  startFrameRotation();
  if (state.backend !== 'live') {
    syncFrameInterval();
    toast(`사진을 ${clamped}초마다 넘겨요 (데모)`);
    return;
  }
  try {
    const res = await request('POST', CONFIG.endpoints.frameSettings, { intervalSec: clamped });
    const body = res.data || {};
    if (!res.ok || body.ok === false) {
      toast(body.message || '간격을 저장하지 못했어요.', 'warn');
      return;
    }
    if (body.slideshow && Number(body.slideshow.intervalSec) > 0) state.slideshowSec = Number(body.slideshow.intervalSec);
    syncFrameInterval();
    startFrameRotation();
    toast(body.message || `사진을 ${state.slideshowSec}초마다 넘겨요`);
  } catch (_) {
    toast('간격을 저장하지 못했어요. 연결을 확인해 주세요.', 'warn');
  }
}

function stopFrameRotation() {
  if (frameTimer) {
    clearInterval(frameTimer);
    frameTimer = null;
  }
}

function startFrameRotation() {
  stopFrameRotation();
  if (state.panel !== 'standby' || state.standbyTab !== 'photo') return;
  const count = framePhotos().length;
  if (count < 2) return;
  const seconds = Number(state.slideshowSec) || CONFIG.frameSlideshowSec;
  const ms = Math.max(3000, Math.min(60000, seconds * 1000));
  frameTimer = setInterval(() => {
    state.frameIndex = nextPhotoIndex(state.frameIndex, framePhotos().length);
    renderFrame();
  }, ms);
}

function stepFrame(direction) {
  const count = framePhotos().length;
  if (!count) return undefined;
  state.frameIndex = direction < 0 ? prevPhotoIndex(state.frameIndex, count) : nextPhotoIndex(state.frameIndex, count);
  renderFrame();
  startFrameRotation();
  return undefined;
}


/** 액자 사진을 바로 띄운다(제어판의 ‘액자로 보기’). */
function openFrameView() {
  state.standbyTab = 'photo';
  setPanel('standby');
  setStandbyTab('photo');
  return undefined;
}

/**
 * 액자 화면 왼쪽 위의 '사진 수정' — 제어판의 액자 사진 섹션으로 데려간다.
 * 사진 올리기·보임/숨김·삭제·넘기는 간격이 모두 그 섹션에 있어서, 액자를 보다가
 * 한 번 눌러 바로 사진을 더하거나 뺄 수 있다. 버튼은 사진 전체를 덮은
 * .frame-open(z-index: 1)보다 위(z-index: 3)에 있고 형제라서 사진 터치와 겹치지 않는다.
 */
function openFrameEditor() {
  setPanel('control');
  const section = $('#frame-control');
  if (!section) return undefined;
  if (typeof section.scrollIntoView === 'function') {
    // 제어판 위에는 상단 바(.topbar)가 붙어 있어(scroll-margin-top: 20px만으로는 모자란다)
    // 섹션 제목과 '사진 올리기'가 그 뒤로 숨어 버린다. 상단 바 높이는 화면 폭에 따라
    // 달라지므로(좁은 폭에서 두 줄) 지금 높이를 재어 그만큼 띄우고 스크롤한다.
    const topbar = $('.topbar');
    const barHeight = topbar && typeof topbar.getBoundingClientRect === 'function'
      ? Number(topbar.getBoundingClientRect().height) || 0
      : 0;
    if (barHeight > 0 && section.style) section.style.scrollMarginTop = `${Math.round(barHeight + 14)}px`;
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  // 바로 사진을 올릴 수 있게 '사진 올리기'에 초점을 준다
  // (preventScroll — 초점 이동이 부드러운 스크롤을 끊지 않게).
  const target = $('#frame-add') || section;
  if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
  return undefined;
}

/**
 * 사진 액자 모드는 화면 전체를 사진에 내준다 — 왼쪽 패널 폭 제한과 몬치치 자리를
 * 풀어야 사진이 액자답게 커진다. 지금 보기 상태를 #app·body에 표시해 CSS가 따라간다.
 */
function syncFrameMode() {
  const app = $('#app');
  if (app && app.dataset) app.dataset.standbyTab = state.standbyTab;
  if (document.body && document.body.classList) {
    document.body.classList.toggle('frame-photo', state.panel === 'standby' && state.standbyTab === 'photo');
  }
}

function setStandbyTab(tab) {
  const next = tab === 'photo' ? 'photo' : 'clock';
  state.standbyTab = next;
  syncFrameMode();
  const clockTab = $('#standby-tab-clock');
  const photoTab = $('#standby-tab-photo');
  if (clockTab) {
    clockTab.classList.toggle('is-active', next === 'clock');
    clockTab.setAttribute('aria-selected', String(next === 'clock'));
  }
  if (photoTab) {
    photoTab.classList.toggle('is-active', next === 'photo');
    photoTab.setAttribute('aria-selected', String(next === 'photo'));
  }
  const clockView = $('#standby-clock');
  const photoView = $('#standby-photo');
  // 왼쪽 패널이 스크롤되므로, 탭을 바꾸면 그 보기의 처음부터 보여 준다.
  const leftPanel = $('#standby-left');
  if (leftPanel) {
    if (typeof leftPanel.scrollTo === 'function') leftPanel.scrollTo({ top: 0, behavior: 'auto' });
    else leftPanel.scrollTop = 0;
  }
  if (clockView) {
    clockView.hidden = next !== 'clock';
    clockView.classList.toggle('is-active', next === 'clock');
  }
  if (photoView) {
    photoView.hidden = next !== 'photo';
    photoView.classList.toggle('is-active', next === 'photo');
  }
  if (next === 'photo') {
    renderFrame();
    renderFrameBrief();
    startFrameRotation();
  } else {
    stopFrameRotation();
  }
}

/* ------------------------------------------------------------ 모드 전환 */

function scheduleIdleReturn() {
  if (idleReturnTimer) clearTimeout(idleReturnTimer);
  idleReturnTimer = setTimeout(() => {
    idleReturnTimer = null;
    if (state.panel === 'control') {
      setPanel('standby');
      toast('잠시 조작이 없어 액자 모드로 돌아왔어요');
    }
  }, CONFIG.idleReturnMs);
}

function noteActivity() {
  if (state.panel === 'control') scheduleIdleReturn();
}

function setPanel(mode) {
  const next = mode === 'control' ? 'control' : 'standby';
  state.panel = next;
  const app = $('#app');
  if (app) app.dataset.panel = next;
  if (document.body && document.body.classList) {
    document.body.classList.toggle('panel-standby', next === 'standby');
    document.body.classList.toggle('panel-control', next === 'control');
  }
  const standby = $('#standby');
  const control = $('#control');
  if (standby) standby.hidden = next !== 'standby';
  if (control) control.hidden = next !== 'control';
  syncFrameMode();

  if (next === 'control') {
    stopFrameRotation();
    updateTimerTiles();
    // 제어판 안의 ‘액자 사진’ 목록도 지금 사진과 맞춘다.
    renderFrameManage();
    syncAll();
    scheduleIdleReturn();
    return undefined;
  }
  if (idleReturnTimer) {
    clearTimeout(idleReturnTimer);
    idleReturnTimer = null;
  }
  if (listening) stopListening();
  updateStandbyClock();
  renderStandby();
  setStandbyBubble();
  startFrameRotation();
  return undefined;
}

/** 대기 화면 말풍선 — 지금 초상에 맞춘 문구, 단 육아 알림이 있으면 알림이 먼저다. */
function setStandbyBubble(now = Date.now()) {
  if (state.panel !== 'standby') return;
  const sit = applyStandbySituation(now);
  const alerts = Array.isArray(state.timerAlerts) ? state.timerAlerts : [];
  if (alerts.length) {
    setBubble('alert', alerts[0].mascot || alerts[0].message || '');
    return;
  }
  setBubble(sit.state === 'running' ? 'running' : 'idle', sit.bubble);
}

/** 시간대·타이머·날씨에 따라 몬치치 방 분위기를 바꾼다(낮/밤/알림). */
function syncMascotMood(now = new Date()) {
  const app = $('#app');
  if (!app) return;
  const hour = now.getHours();
  const alerts = Array.isArray(state.timerAlerts) ? state.timerAlerts : [];
  app.dataset.mood = alerts.length ? 'alert' : hour >= 22 || hour < 6 ? 'night' : 'day';
}

function renderStandby(now = Date.now()) {
  updateStandbyClock(new Date(now));
  renderStandbyWeather();
  renderDday(now);
  renderSchedule(now);
  renderTimetree();
  renderStandbyTimers(now, { rebuild: true });
  renderFrame();
  renderFrameBrief(now);
  renderFrameManage();
  applyMascotLook(now);
  syncMascotMood(new Date(now));
}

/* ------------------------------------------------------- 타임트리 연동 설정 */

let pendingIcsText = '';
/** 사용자가 제어판에서 아직 저장하지 않은 입력이 있으면 자동 새로고침이 양식을 덮어쓰지 않는다. */
let timetreeDirty = false;

function timetreeView() {
  return state.timetree && typeof state.timetree === 'object' ? state.timetree : null;
}

function syncTimetreePanes() {
  const select = $('#timetree-mode');
  const mode = select ? String(select.value || 'off') : 'off';
  const session = $('#timetree-pane-session');
  const ics = $('#timetree-pane-ics');
  if (session) session.hidden = mode !== 'session';
  if (ics) ics.hidden = mode !== 'ics';
}

/** 캘린더 선택 체크박스 — 화면에 없으면(아직 목록을 못 읽었으면) null. */
function selectedTimetreeCalendars() {
  const nodes = document.querySelectorAll('#timetree-calendars input[data-calendar]');
  if (!nodes || !nodes.length) return null;
  return Array.from(nodes)
    .filter((node) => node.checked)
    .map((node) => String(node.dataset.calendar || ''))
    .filter(Boolean);
}

/** 연동 상태를 화면에 반영한다. 쿠키·주소 원문은 서버가 주지 않으므로 여기에도 없다. */
function renderTimetree() {
  const tt = timetreeView();
  const badge = $('#timetree-badge');
  const statusEl = $('#timetree-status');
  const summary = $('#timetree-summary');
  const errorEl = $('#timetree-error');
  const nextEl = $('#timetree-next');
  const modeSelect = $('#timetree-mode');
  const intervalInput = $('#timetree-interval');
  const sessionState = $('#timetree-session-state');
  const icsState = $('#timetree-ics-state');
  const icsUrlInput = $('#timetree-ics-url');
  const active = document.activeElement;

  if (!tt) {
    if (badge) {
      badge.textContent = '연동 안 함';
      badge.dataset.state = 'off';
    }
    if (statusEl) statusEl.textContent = '타임트리 일정을 자동으로 받아 오려면 연동 방식을 골라 주세요.';
    if (modeSelect && active !== modeSelect) modeSelect.value = 'off';
    syncTimetreePanes();
    return;
  }

  const enabled = Boolean(tt.enabled);
  const label = tt.label || (enabled ? '연동됨' : '연동 안 함');
  if (badge) {
    badge.textContent = label;
    badge.dataset.state = !enabled ? 'off' : tt.needsReconnect || tt.lastError ? 'warn' : 'ok';
  }
  if (statusEl) {
    statusEl.textContent = !enabled
      ? '타임트리 일정을 자동으로 받아 오려면 연동 방식을 골라 주세요.'
      : tt.needsReconnect
        ? '타임트리 로그인이 만료됐어요. 쿠키를 다시 넣으면 이어져요. 기존 일정은 그대로 보여요.'
        : `${tt.intervalMinutes}분마다 자동으로 맞춰요.`;
  }
  if (modeSelect && active !== modeSelect && !timetreeDirty) modeSelect.value = tt.mode || 'off';
  if (intervalInput && active !== intervalInput && !timetreeDirty) intervalInput.value = String(tt.intervalMinutes || 15);
  if (summary) {
    const count = Number(tt.count) || 0;
    summary.textContent = !enabled
      ? '지금은 타임트리 일정을 받아 오지 않아요.'
      : tt.lastSyncText
        ? `마지막 동기화 ${tt.lastSyncText} · 타임트리 일정 ${count}개 보관 중`
        : '아직 동기화하지 않았어요. ‘지금 동기화’를 눌러 주세요.';
  }
  if (errorEl) {
    const message = tt.lastError && tt.lastError.message ? String(tt.lastError.message) : '';
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }
  if (nextEl) {
    const list = Array.isArray(tt.next) ? tt.next : [];
    nextEl.innerHTML = list.length
      ? `<strong>다가오는 일정</strong> ${list.map((item) => {
          const diff = Number(item.diffDays);
          const when = Number.isFinite(diff) ? labelForDiff(diff) : monthDayText(item.date);
          return `<span class="timetree-next-item">${esc(when)} · ${esc(item.title)}</span>`;
        }).join('')}`
      : '';
    nextEl.hidden = !list.length;
  }
  if (sessionState) {
    const saved = tt.session && tt.session.saved;
    sessionState.textContent = saved
      ? `세션이 저장돼 있어요. (${esc(tt.session.masked || '_session_id=••••')}) 다시 넣지 않아도 돼요.`
      : '로그인 쿠키를 저장하면 서버의 data/timetree-session.json에만 보관되고, 화면에는 다시 보이지 않아요.';
  }
  if (icsState) {
    const ics = tt.ics || {};
    icsState.textContent = ics.configured
      ? `ICS ${ics.kind === 'upload' ? '파일' : '주소'}가 저장돼 있어요.${ics.urlMasked ? ` (${ics.urlMasked})` : ''}`
      : '타임트리에서 내보낸 .ics 파일을 올리거나 ICS 주소를 넣어 주세요.';
  }
  const calWrap = $('#timetree-calendars');
  if (calWrap) {
    const list = Array.isArray(tt.calendars) ? tt.calendars : [];
    calWrap.innerHTML = list.length
      ? list.map((item) => `<label class="timetree-calendar"><input type="checkbox" data-calendar="${esc(item.id)}"${item.selected ? ' checked' : ''}> ${esc(item.name)}</label>`).join('')
      : '<span class="timetree-hint">쿠키를 저장하면 캘린더 목록이 여기에 보여요.</span>';
  }
  // 일정을 올릴 달력 — 비우면 '자동'(고른 달력 중 첫 번째 = 1번 공유 달력).
  const writeSelect = $('#timetree-write-calendar');
  const writeState = $('#timetree-write-state');
  if (writeSelect) {
    const list = Array.isArray(tt.calendars) ? tt.calendars : [];
    const selectedId = String((tt.write && tt.write.calendarId) || '');
    const options = [`<option value="">자동 — 첫 번째 달력</option>`]
      .concat(list.map((item) => `<option value="${esc(item.id)}"${item.id === selectedId ? ' selected' : ''}>${esc(item.name)} (${esc(item.id)})</option>`));
    const html = options.join('');
    if (writeSelect.innerHTML !== html) writeSelect.innerHTML = html;
    if (active !== writeSelect && !timetreeDirty) writeSelect.value = tt.write && tt.write.auto === false ? selectedId : '';
  }
  if (writeState) {
    const ready = Boolean(tt.write && tt.write.ready);
    const name = tt.write && tt.write.calendarName ? String(tt.write.calendarName) : '첫 번째 달력';
    writeState.textContent = !enabled
      ? '타임트리 로그인 연동을 켜면 홈허브에서 만든 일정이 타임트리에도 종일 일정으로 올라가요.'
      : ready
        ? `지금은 '${name}'에 종일 일정으로 올라가요.`
        : '타임트리 로그인 쿠키를 저장하면 홈허브에서 만든 일정이 타임트리에도 종일 일정으로 올라가요.';
  }
  if (icsUrlInput && active !== icsUrlInput && tt.ics && tt.ics.urlMasked && !icsUrlInput.value) {
    icsUrlInput.placeholder = `${tt.ics.urlMasked} (저장됨 · 바꿀 때만 새로 입력)`;
  }
  syncTimetreePanes();
}

function timetreeFormPayload() {
  const modeSelect = $('#timetree-mode');
  const intervalInput = $('#timetree-interval');
  const mode = modeSelect ? String(modeSelect.value || 'off') : 'off';
  const payload = {
    mode,
    intervalMinutes: Number(intervalInput && intervalInput.value) || 15,
  };
  if (mode === 'session') {
    const cookieInput = $('#timetree-cookie');
    const cookie = String(cookieInput && cookieInput.value ? cookieInput.value : '').trim();
    if (cookie) payload.sessionCookie = cookie;
    else if (!(timetreeView()?.session?.saved)) return { ok: false, message: '타임트리 로그인 쿠키를 붙여 넣어 주세요.' };
    const chosen = selectedTimetreeCalendars();
    if (chosen) payload.calendars = chosen;
    const writeSelect = $('#timetree-write-calendar');
    if (writeSelect) payload.writeCalendar = String(writeSelect.value || '');
  }
  if (mode === 'ics') {
    const icsUrlInput = $('#timetree-ics-url');
    const url = String(icsUrlInput && icsUrlInput.value ? icsUrlInput.value : '').trim();
    if (url) payload.icsUrl = url;
    if (pendingIcsText) payload.icsText = pendingIcsText;
    if (!url && !pendingIcsText && !(timetreeView()?.ics?.configured)) return { ok: false, message: 'ICS 주소를 넣거나 .ics 파일을 올려 주세요.' };
  }
  return { ok: true, payload };
}

async function saveTimetreeSettings() {
  const form = timetreeFormPayload();
  if (!form.ok) {
    toast(form.message, 'warn');
    return;
  }
  const payload = form.payload;
  const button = $('#timetree-save');
  if (button) button.disabled = true;
  try {
    if (payload.mode === 'session') payload.syncNow = true; // 쿠키를 새로 넣었으면 바로 한 번 맞춰 본다
    const res = await request('POST', CONFIG.endpoints.timetreeConfig, payload);
    const body = res.data || {};
    if (!res.ok || body.ok === false) {
      toast(body.message || '타임트리 설정을 저장하지 못했어요.', 'warn');
      return;
    }
    if (body.timetree) state.timetree = body.timetree;
    if (Array.isArray(body.events)) {
      state.events = body.events;
      state.standbyDate = body.date || state.standbyDate;
    }
    if (Array.isArray(body.upcomingEvents)) state.upcomingEvents = body.upcomingEvents;
    pendingIcsText = '';
    timetreeDirty = false;
    const fileInput = $('#timetree-ics-file');
    if (fileInput) fileInput.value = '';
    renderTimetree();
    renderSchedule();
    toast(body.message || '타임트리 설정을 저장했어요');
    if (body.warning) toast(body.warning, 'warn');
    if (body.sync && body.sync.ok === false) toast(body.sync.message || '타임트리 동기화에 실패했어요. 기존 일정은 그대로예요.', 'warn');
  } catch (_) {
    toast('타임트리 설정을 저장하지 못했어요. 연결을 확인해 주세요.', 'warn');
  } finally {
    if (button) button.disabled = false;
  }
}

async function syncTimetreeNow() {
  const button = $('#timetree-sync');
  if (button) {
    button.disabled = true;
    button.textContent = '동기화 중…';
  }
  try {
    const res = await request('POST', CONFIG.endpoints.timetreeSync);
    const body = res.data || {};
    if (body.timetree) state.timetree = body.timetree;
    if (Array.isArray(body.events)) {
      state.events = body.events;
      state.standbyDate = body.date || state.standbyDate;
    }
    if (Array.isArray(body.upcomingEvents)) state.upcomingEvents = body.upcomingEvents;
    renderTimetree();
    renderSchedule();
    if (res.ok && body.ok) toast(body.warning || body.message || '타임트리 일정을 맞췄어요');
    else toast(body.message || '타임트리 동기화에 실패했어요. 기존 일정은 그대로예요.', 'warn');
  } catch (_) {
    toast('타임트리 동기화에 실패했어요. 연결을 확인해 주세요.', 'warn');
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = '지금 동기화';
    }
  }
}

/* --------------------------------------------------- 매크로드로이드 연동 */

function macrodroidView() {
  return state.macrodroid && typeof state.macrodroid === 'object' ? state.macrodroid : null;
}

/** 서버가 준 연동 상태를 화면에 그린다. Device ID·토큰 원문은 서버가 주지 않으므로 여기에도 없다. */
function renderMacrodroid() {
  const view = macrodroidView();
  const configured = Boolean(view && view.configured);
  const badge = $('#macrodroid-badge');
  const status = $('#macrodroid-status');
  const deviceState = $('#macrodroid-device-state');
  const secretState = $('#macrodroid-secret-state');
  const list = $('#macrodroid-macros');

  if (badge) {
    badge.textContent = configured ? '설정됨' : '미설정';
    badge.dataset.state = configured ? 'ok' : 'off';
  }
  if (status) {
    if (state.backend === 'demo') status.textContent = '백엔드에 연결되면 폰 매크로로 신호를 보낼 수 있어요.';
    else if (!view) status.textContent = '연동 상태를 확인하는 중…';
    else if (!configured) status.textContent = 'Device ID를 넣으면 TV·조명·난방 명령을 폰 매크로로도 실행해요.';
    else status.textContent = `연결됨 ${view.deviceIdMasked || '••••'} · 켜기·끄기 명령에 함께 신호를 보내요.`;
  }
  if (deviceState) {
    deviceState.textContent = configured
      ? `저장된 Device ID ${view.deviceIdMasked} · 바꿀 때만 새로 입력해 주세요.`
      : 'Device ID는 서버(data/macrodroid.json)에만 저장되고, 화면에는 다시 보이지 않아요.';
  }
  if (secretState) {
    const secret = view && view.webhookSecret;
    secretState.textContent = secret && secret.configured
      ? `토큰이 저장돼 있어요. (${secret.masked}) 새로 만들면 폰에 넣은 값도 같이 바꿔 주세요.`
      : '폰에서 홈허브로 알리려면 토큰을 만들어 MacroDroid HTTP 요청의 X-Macrodroid-Secret 헤더에 넣어 주세요.';
  }
  if (list) {
    const macros = view && Array.isArray(view.macros) ? view.macros : [];
    list.innerHTML = macros.length
      ? macros.map((macro) => `
      <li class="macrodroid-macro" data-key="${esc(macro.key)}">
        <span class="macrodroid-macro-label"><strong>${esc(macro.label)}</strong><small>${esc(macro.action || '')}</small></span>
        <input class="macrodroid-macro-id" type="text" data-macro="${esc(macro.key)}" value="${esc(macro.identifier)}"
               maxlength="64" spellcheck="false" autocomplete="off" aria-label="${esc(macro.label)} 매크로 식별자">
        <span class="macrodroid-macro-actions">
          <button class="mini-btn" type="button" data-act="macrodroid:test" data-key="${esc(macro.key)}">테스트 쏘기</button>
          <button class="mini-btn" type="button" data-act="macrodroid:copy" data-text="${esc(macro.identifier)}" aria-label="${esc(macro.label)} 매크로 이름 복사">복사</button>
        </span>
      </li>`).join('')
      : '<li class="macrodroid-empty">서버에 연결되면 기본 매크로 목록이 여기에 보여요.</li>';
  }
}

async function loadMacrodroid() {
  if (state.backend !== 'live') {
    renderMacrodroid();
    return false;
  }
  try {
    const res = await request('GET', CONFIG.endpoints.macrodroidConfig);
    if (res && res.ok && res.data && res.data.ok) {
      state.macrodroid = res.data;
      renderMacrodroid();
      return true;
    }
  } catch (_) {
    /* 서버가 아직 없으면 조용히 둔다. */
  }
  renderMacrodroid();
  return false;
}

/** 설정 저장·해제·토큰 만들기가 같은 길을 쓴다. 성공하면 서버가 준 모습으로 다시 그린다. */
async function patchMacrodroid(payload) {
  if (state.backend !== 'live') {
    toast('백엔드에 연결되면 매크로드로이드 설정을 저장할 수 있어요.', 'warn');
    return null;
  }
  const button = $('#macrodroid-save');
  if (button) button.disabled = true;
  try {
    const res = await request('POST', CONFIG.endpoints.macrodroidConfig, payload);
    const body = (res && res.data) || {};
    if (!res || !res.ok || body.ok === false) {
      toast(body.message || '매크로드로이드 설정을 저장하지 못했어요.', 'warn');
      return null;
    }
    state.macrodroid = body;
    renderMacrodroid();
    return body;
  } catch (_) {
    toast('매크로드로이드 설정을 저장하지 못했어요. 연결을 확인해 주세요.', 'warn');
    return null;
  } finally {
    if (button) button.disabled = false;
  }
}

function macrodroidFormPayload() {
  const payload = {};
  const input = $('#macrodroid-device-id');
  const deviceId = String(input && input.value ? input.value : '').trim();
  if (deviceId) payload.deviceId = deviceId;
  const macros = {};
  $$('#macrodroid-macros input[data-macro]').forEach((node) => {
    macros[node.dataset.macro] = String(node.value || '').trim();
  });
  if (Object.keys(macros).length) payload.macros = macros;
  return payload;
}

async function saveMacrodroid() {
  const payload = macrodroidFormPayload();
  if (!Object.keys(payload).length) {
    toast('저장할 내용이 없어요. Device ID를 넣어 주세요.', 'warn');
    return;
  }
  const body = await patchMacrodroid(payload);
  if (!body) return;
  const input = $('#macrodroid-device-id');
  if (input && payload.deviceId) input.value = '';
  if (body.webhookSecretValue) showMacrodroidSecret(body.webhookSecretValue);
  toast(body.message || '매크로드로이드 설정을 저장했어요');
}

async function clearMacrodroid() {
  const body = await patchMacrodroid({ deviceId: '' });
  if (!body) return;
  const input = $('#macrodroid-device-id');
  if (input) input.value = '';
  toast(body.message || '매크로드로이드 연결을 해제했어요');
}

/** 역방향 이벤트 토큰 — 새로 만든 값만 이 화면에 한 번 보여 준다. */
async function rotateMacrodroidSecret() {
  const body = await patchMacrodroid({ rotateSecret: true });
  if (!body) return;
  if (body.webhookSecretValue) showMacrodroidSecret(body.webhookSecretValue);
  toast('역방향 이벤트 토큰을 만들었어요. 이 값은 지금만 보여요.');
}

function showMacrodroidSecret(value) {
  const shown = $('#macrodroid-secret-value');
  if (!shown) return;
  shown.value = String(value || '');
  shown.hidden = false;
  try {
    shown.focus();
    shown.select();
  } catch (_) {
    /* 선택까지는 못 해도 값은 보인다. */
  }
}

async function testMacrodroid(key, el) {
  if (state.backend !== 'live') {
    toast('백엔드에 연결되면 매크로를 테스트할 수 있어요.', 'warn');
    return;
  }
  if (!key) return;
  if (el) el.disabled = true;
  try {
    const res = await request('POST', CONFIG.endpoints.macrodroidTest, { key });
    const body = (res && res.data) || {};
    if (body && typeof body.configured === 'boolean') state.macrodroid = body;
    renderMacrodroid();
    if (!res || !res.ok || body.ok === false) {
      toast(body.message || '테스트 신호를 보내지 못했어요.', 'warn');
      return;
    }
    toast(body.message || '테스트 신호를 보냈어요');
  } catch (_) {
    toast('테스트 신호를 보내지 못했어요. 연결을 확인해 주세요.', 'warn');
  } finally {
    if (el) el.disabled = false;
  }
}

/** 매크로 이름을 복사한다 — 폰 MacroDroid 트리거의 식별자 칸에 붙여 넣는다. */
async function copyMacroIdentifier(text) {
  const value = String(text || '').trim();
  if (!value) {
    toast('복사할 매크로 이름이 없어요.', 'warn');
    return;
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      toast(`${value} 를 복사했어요`);
      return;
    }
  } catch (_) {
    /* 클립보드가 막혔으면 아래 안내로 내려간다. */
  }
  toast(`${value} — 길게 눌러 복사해 주세요`, 'warn');
}

/* ------------------------------------------------------ LG ThinQ 실기기 */

const THINQ_BADGE = {
  unknown: { state: 'off', text: 'ThinQ: 확인 중' },
  off: { state: 'off', text: 'ThinQ: 미연동' },
  connected: { state: 'ok', text: 'ThinQ: 연결' },
  error: { state: 'warn', text: 'ThinQ: 오류' },
};

/** 서버 `/api/thinq` 응답을 화면 상태로 옮긴다. */
async function loadThinq({ refresh = false, quiet = true } = {}) {
  if (state.thinq.busy) return false;
  state.thinq.busy = true;
  const hadDevices = thinqHasDevices();
  try {
    const path = refresh ? `${CONFIG.endpoints.thinq}?refresh=1` : CONFIG.endpoints.thinq;
    const res = await request('GET', path, null, 12000);
    const body = (res && res.data) || {};
    if (!res || !res.ok) {
      state.thinq = { ...state.thinq, known: true, connected: false, error: body.error || 'network', message: body.message || 'LG ThinQ 목록을 불러오지 못했어요.' };
    } else {
      const first = !state.thinq.eventsPrimed;
      state.thinq = {
        ...state.thinq,
        configured: Boolean(body.configured),
        known: true,
        connected: Boolean(body.connected),
        error: body.error || null,
        count: Number(body.count || 0),
        onlineCount: Number(body.onlineCount || 0),
        syncedAt: body.syncedAt || null,
        message: body.message || '',
        devices: Array.isArray(body.cards) ? body.cards : [],
        eventsPrimed: true,
        busy: false,
      };
      if (Array.isArray(body.appDevices)) applyAppDevices(body.appDevices);
      handleThinqEvents(body.events, { first });
    }
  } catch (_) {
    state.thinq = { ...state.thinq, known: true, connected: false, error: 'network', message: 'LG ThinQ 목록을 불러오지 못했어요.' };
  } finally {
    state.thinq.busy = false;
  }
  renderThinq();
  // 세탁·건조 상태가 바뀌면 대기 화면 말풍선도 따라 바꾼다.
  if (state.panel === 'standby') {
    applyMascotLook();
    setStandbyBubble();
  }
  // ThinQ 연결 여부가 바뀌면 '직접 제어'에서 가상 에어컨·세탁기를 빼거나 되돌립니다.
  if (thinqHasDevices() !== hadDevices) renderDirectGrid();
  if (refresh && !quiet) toast(state.thinq.message || 'LG ThinQ 상태를 새로 읽었어요');
  return state.thinq.connected;
}

/** 기기별 전력 사용량 — 서버가 지원 기기만 돌려준다. 실패해도 화면은 그대로 둔다. */
async function loadThinqEnergy({ refresh = false, quiet = true } = {}) {
  if (state.backend !== 'live') return false;
  try {
    const path = refresh ? `${CONFIG.endpoints.thinqEnergy}?refresh=1` : CONFIG.endpoints.thinqEnergy;
    const res = await request('GET', path, null, 40000);
    const body = (res && res.data) || {};
    if (!res || !res.ok) return false;
    const map = {};
    for (const item of Array.isArray(body.devices) ? body.devices : []) {
      if (item && typeof item.deviceId === 'string') map[item.deviceId] = item;
    }
    state.thinq = { ...state.thinq, energy: map, energyKnown: true };
    renderThinq();
    if (refresh && !quiet) toast(body.message || '전력 사용량을 새로 읽었어요');
    return true;
  } catch (_) {
    return false;
  }
}

function thinqSyncedText(value) {
  const at = Date.parse(value || '');
  if (!at) return '기준 시각 없음';
  const diff = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (diff < 60) return `방금 기준`;
  if (diff < 3600) return `${Math.round(diff / 60)}분 전 기준`;
  return `${clockText(new Date(at))} 기준`;
}

function renderThinq() {
  const badge = $('#thinq-badge');
  const statusEl = $('#thinq-status');
  const list = $('#thinq-list');
  const t = state.thinq;
  if (!badge) return;

  const key = !t.known || t.error === 'syncing' ? 'unknown' : !t.configured ? 'off' : t.connected ? 'connected' : 'error';
  badge.dataset.state = THINQ_BADGE[key].state;
  badge.textContent = THINQ_BADGE[key].text;

  if (statusEl) {
    if (!t.known || t.error === 'syncing') statusEl.textContent = 'LG ThinQ 상태를 읽는 중…';
    else if (!t.configured) statusEl.textContent = '서버에 LG ThinQ 토큰(THINQ_TOKEN)이 아직 없어요.';
    else if (!t.connected && t.error) statusEl.textContent = t.message || 'LG ThinQ 상태를 읽지 못했어요.';
    else statusEl.textContent = `${t.count}대 중 ${t.onlineCount}대 연결 · ${thinqSyncedText(t.syncedAt)}`;
  }

  if (!list) return;
  if (!t.configured) {
    list.innerHTML = '<p class="thinq-empty">서버에 THINQ_TOKEN을 넣으면 집 안 LG 가전이 여기에 보입니다.</p>';
    return;
  }
  if (!t.devices.length) {
    const loading = t.error === 'syncing' || (!t.known && !t.error);
    list.innerHTML = `<p class="thinq-empty">${loading ? 'LG ThinQ 가전 목록을 불러오는 중…' : esc(t.message || 'LG ThinQ 가전을 찾지 못했어요.')}</p>`;
    return;
  }
  list.innerHTML = t.devices.map(thinqCard).join('');
}

const THINQ_MODE_CHOICES = [
  { value: 'COOL', label: '냉방' },
  { value: 'AIR_DRY', label: '제습' },
  { value: 'FAN', label: '송풍' },
  { value: 'AUTO', label: '자동' },
];
const THINQ_WIND_CHOICES = [
  { value: 'LOW', label: '약' },
  { value: 'MID', label: '중' },
  { value: 'HIGH', label: '강' },
  { value: 'AUTO', label: '자동' },
];
const THINQ_LAUNDRY_KINDS = new Set(['washer', 'dryer', 'dishwasher', 'styler']);
/** 코스 드롭다운을 다는 기기 — 스타일러·세탁기·건조기. */
const THINQ_COURSE_KINDS = new Set(['washer', 'dryer', 'styler']);
const THINQ_AC_MIN = 18;
const THINQ_AC_MAX = 30;
const THINQ_FRIDGE_RANGE = { 냉장실: { min: 1, max: 7 }, 냉동실: { min: -23, max: -15 } };

/** 남은 시간을 사람이 읽는 말로. */
function thinqRemainText(ms) {
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return '곧 끝나요';
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}시간 ${m}분 남음`;
  if (m > 0) return `${m}분 ${String(s).padStart(2, '0')}초 남음`;
  return `${s}초 남음`;
}

/** 운전 중인 기기의 남은 시간 요소 — 1초마다 renderThinqCountdowns가 글자를 바꾼다. */
function thinqRemainBlock(summary, syncedAt) {
  if (!summary || !summary.running || !Number.isFinite(summary.remainMinutes)) return '';
  const base = Date.parse(syncedAt || '') || Date.now();
  const at = base + summary.remainMinutes * 60000;
  return `<span class="thinq-remain" data-remain-at="${at}">${thinqRemainText(at - Date.now())}</span>`;
}

/** 1초마다 남은 시간 글자만 다시 쓴다(카드를 다시 그리지 않는다). */
function renderThinqCountdowns() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  const nodes = document.querySelectorAll('[data-remain-at]');
  for (const node of nodes) {
    const at = Number(node.dataset && node.dataset.remainAt);
    if (!Number.isFinite(at)) continue;
    const text = thinqRemainText(at - Date.now());
    if (node.textContent !== text) node.textContent = text;
  }
}

function thinqAirconDetail(device, summary) {
  const target = Number.isFinite(summary.targetTemp) ? Math.round(summary.targetTemp) : 24;
  const current = Number.isFinite(summary.currentTemp) ? `${summary.currentTemp}°C` : '–';
  const humidity = Number.isFinite(summary.humidity) ? ` · 습도 ${summary.humidity}%` : '';
  const modeChips = THINQ_MODE_CHOICES.map((choice) => {
    const on = String(summary.mode || '').toUpperCase() === choice.value;
    return `<button class="chip thinq-chip" type="button" data-act="thinq:mode" data-id="${esc(device.id)}" data-mode="${choice.value}" aria-pressed="${on}">${choice.label}</button>`;
  }).join('');
  const windChips = THINQ_WIND_CHOICES.map((choice) => {
    const on = String(summary.wind || '').toUpperCase() === choice.value;
    return `<button class="chip thinq-chip" type="button" data-act="thinq:wind" data-id="${esc(device.id)}" data-wind="${choice.value}" aria-pressed="${on}">${choice.label}</button>`;
  }).join('');
  return `
    <div class="thinq-detail thinq-ac">
      <p class="thinq-reading"><span>현재 ${esc(current)}${esc(humidity)}</span><span>목표 <strong>${target}°C</strong></span></p>
      <div class="thinq-temp">
        <button class="thinq-step" type="button" data-act="thinq:temp" data-id="${esc(device.id)}" data-delta="-1" aria-label="목표 온도 1도 내리기">−</button>
        <span class="thinq-temp-value">${target}°C</span>
        <button class="thinq-step" type="button" data-act="thinq:temp" data-id="${esc(device.id)}" data-delta="1" aria-label="목표 온도 1도 올리기">＋</button>
        <span class="thinq-temp-set">
          <input class="thinq-input" type="number" min="${THINQ_AC_MIN}" max="${THINQ_AC_MAX}" step="1" value="${target}" inputmode="numeric" aria-label="목표 온도 직접 입력(18~30도)">
          <button class="chip" type="button" data-act="thinq:temp-set" data-id="${esc(device.id)}">설정</button>
        </span>
      </div>
      <div class="chip-row thinq-modes" role="group" aria-label="운전 모드">${modeChips}</div>
      <div class="chip-row thinq-winds" role="group" aria-label="바람 세기">${windChips}</div>
    </div>`;
}

function thinqLaundryDetail(device, summary) {
  const bits = [];
  if (summary.courseLabel) bits.push(`<span class="thinq-course">${esc(summary.courseLabel)}</span>`);
  if (summary.doorOpen) bits.push('<span class="thinq-door-warn">문 열림</span>');
  const remain = thinqRemainBlock(summary, state.thinq.syncedAt);
  const picker = thinqCoursePicker(device, summary);
  if (!bits.length && !remain && !picker) return '';
  return `<div class="thinq-detail thinq-laundry">${bits.join('')}${remain}</div>${picker}`;
}

/**
 * 코스 드롭다운 + 적용 버튼 한 쌍.
 * 지원 코스가 없거나 원격 제어가 꺼져 있으면 드롭다운을 늘이지 않고 상태 문구만 남긴다.
 */
function thinqCoursePicker(device, summary) {
  if (!THINQ_COURSE_KINDS.has(String(device.kind || ''))) return '';
  if (!device.online) return '';
  const courses = Array.isArray(device.courses) ? device.courses : [];
  if (!courses.length) return '';
  if (summary && summary.remoteEnabled === false) {
    return '<p class="thinq-course-off">원격 제어가 꺼져 있어요 · LG ThinQ 앱에서 켜 주세요</p>';
  }
  const current = String(summary && summary.course ? summary.course : '').toUpperCase();
  const seen = new Set();
  const options = [];
  for (const course of courses) {
    if (!course || typeof course.group !== 'string' || typeof course.key !== 'string' || typeof course.value !== 'string') continue;
    const token = `${course.group}|${course.key}|${course.value}`;
    if (seen.has(token)) continue;
    seen.add(token);
    const selected = current && String(course.value).toUpperCase() === current ? ' selected' : '';
    options.push(`<option value="${esc(token)}"${selected}>${esc(course.label || course.value)}</option>`);
  }
  if (!options.length) return '';
  const action = device.courseStart ? '시작' : '적용';
  return `
    <div class="thinq-course-pick">
      <label class="thinq-course-pick-label" for="course-sel-${esc(device.id)}">코스</label>
      <select class="thinq-select" id="course-sel-${esc(device.id)}" aria-label="${esc(device.alias || '가전')} 코스 선택">${options.join('')}</select>
      <button class="chip thinq-apply" type="button" data-act="thinq:course" data-id="${esc(device.id)}">${action}</button>
    </div>`;
}

/** 드롭다운에서 고른 코스를 서버로 보낸다 — 서버가 프로필과 대조해 확인된 값만 LG로 넘긴다. */
async function thinqCourse(id) {
  const device = state.thinq.devices.find((d) => d.id === id);
  const label = device ? device.alias : 'LG 가전';
  if (state.backend !== 'live') {
    toast('백엔드에 연결되면 실제 가전으로 보낼 수 있어요.', 'warn');
    return;
  }
  const select = typeof document !== 'undefined' && typeof document.getElementById === 'function'
    ? document.getElementById('course-sel-' + id)
    : null;
  const raw = select && typeof select.value === 'string' ? select.value : '';
  const [group, key, value] = raw.split('|');
  if (!group || !key || !value) {
    toast('코스를 골라 주세요.', 'warn');
    return;
  }
  setBubble('running', `${label} 코스를 보내는 중이에요…`);
  try {
    const res = await request('POST', `${CONFIG.endpoints.thinq}/devices/${encodeURIComponent(id)}/course`, { group, key, value }, 12000);
    const body = (res && res.data) || {};
    if (!res || !res.ok || body.ok === false) {
      setBubble('error', body.message || '코스를 보내지 못했어요.');
      toast(body.message || '코스를 보내지 못했어요.', 'warn');
      return;
    }
    setBubble('done', body.message || `${label} 코스를 보냈어요.`);
    toast(body.message || `${label} 코스를 보냈어요.`);
  } catch (_) {
    setBubble('error', '코스를 보내지 못했어요.');
    toast('코스를 보내지 못했어요. 연결을 확인해 주세요.', 'warn');
  } finally {
    await loadThinq({ refresh: true, quiet: true });
  }
}

function thinqFridgePart(deviceId, label, location, current, target) {
  if (!Number.isFinite(target)) return '';
  const now = Number.isFinite(current) ? `현재 ${current}°` : '';
  return `
    <div class="thinq-fridge-part" data-location="${location}">
      <span class="thinq-fridge-label">${label}</span>
      <span class="thinq-fridge-now">${now}</span>
      <button class="thinq-step" type="button" data-act="thinq:fridge" data-location="${location}" data-id="${esc(deviceId)}" data-delta="-1" aria-label="${label} 온도 내리기">−</button>
      <span class="thinq-fridge-temp">${target}°</span>
      <button class="thinq-step" type="button" data-act="thinq:fridge" data-location="${location}" data-id="${esc(deviceId)}" data-delta="1" aria-label="${label} 온도 올리기">＋</button>
    </div>`;
}

function thinqFridgeDetail(device, summary) {
  const rows = [
    thinqFridgePart(device.id, '냉장', '냉장실', summary.fridgeCurrent, summary.fridgeTemp),
    thinqFridgePart(device.id, '냉동', '냉동실', summary.freezerCurrent, summary.freezerTemp),
  ].join('');
  const door = summary.doorOpen
    ? '<p class="thinq-door-warn">⚠️ 문이 열려 있어요</p>'
    : '';
  if (!rows && !door) return '';
  return `<div class="thinq-detail thinq-fridge">${rows}${door}</div>`;
}

function thinqEnergyLine(device) {
  const energy = state.thinq.energy && state.thinq.energy[device.id];
  if (!energy) return '';
  const bits = [];
  if (Number.isFinite(energy.yesterdayKwh)) bits.push(`어제 ${energy.yesterdayKwh}kWh`);
  if (Number.isFinite(energy.thisMonthKwh)) bits.push(`이번 달 ${energy.thisMonthKwh}kWh`);
  if (!bits.length) return '';
  return `<p class="thinq-energy">⚡ 전력 ${bits.join(' · ')}</p>`;
}

function thinqCard(device) {
  const power = device.power || {};
  const canOn = Boolean(power.canOn);
  const canOff = Boolean(power.canOff);
  const buttons = [];
  if (canOn) {
    buttons.push(`<button class="chip" type="button" data-act="thinq:power" data-id="${esc(device.id)}" data-on="true">켜기</button>`);
  }
  if (canOff) {
    buttons.push(`<button class="chip" type="button" data-act="thinq:power" data-id="${esc(device.id)}" data-on="false">끄기</button>`);
  }
  const controls = buttons.length
    ? `<div class="chip-row thinq-actions">${buttons.join('')}</div>`
    : '<span class="thinq-readonly">조회 전용</span>';
  const online = Boolean(device.online);
  const summary = device.summary || {};
  const kind = device.kind || 'etc';
  let detail = '';
  if (online && kind === 'aircon') detail = thinqAirconDetail(device, summary);
  else if (online && THINQ_LAUNDRY_KINDS.has(kind)) detail = thinqLaundryDetail(device, summary);
  else if (online && kind === 'refrigerator') detail = thinqFridgeDetail(device, summary);
  return `
  <article class="thinq-card" role="listitem" data-kind="${esc(kind)}" data-online="${online}">
    <header class="thinq-head">
      <span class="thinq-icon" aria-hidden="true">${esc(device.icon || '🔌')}</span>
      <div class="thinq-titles">
        <h3>${esc(device.alias || 'LG 가전')}</h3>
        <p>${esc(device.typeLabel || 'LG 가전')}${device.modelName ? ` · ${esc(device.modelName)}` : ''}</p>
      </div>
      <span class="state-chip" data-on="${online && (summary.powered !== false)}">${esc(online ? device.stateText : '연결 끊김')}</span>
    </header>
    <div class="thinq-body">
      ${detail}
      ${controls}
      ${thinqEnergyLine(device)}
    </div>
  </article>`;
}

async function thinqPower(id, on) {
  const device = state.thinq.devices.find((d) => d.id === id);
  const label = device ? device.alias : 'LG 가전';
  if (state.backend !== 'live') {
    toast('백엔드에 연결되면 실제 가전으로 보낼 수 있어요.', 'warn');
    return;
  }
  setBubble('running', `${label} ${on ? '켜는' : '끄는'} 중이에요…`);
  try {
    const res = await request('POST', `${CONFIG.endpoints.thinq}/devices/${encodeURIComponent(id)}/power`, { on }, 12000);
    const body = (res && res.data) || {};
    if (!res || !res.ok || body.ok === false) {
      setBubble('error', body.message || 'LG ThinQ 제어에 실패했어요.');
      toast(body.message || 'LG ThinQ 제어에 실패했어요.', 'warn');
      return;
    }
    setBubble('done', body.message || `${label} 전원을 ${on ? '켰어요' : '껐어요'}.`);
    toast(body.message || `${label} 전원을 ${on ? '켰어요' : '껐어요'}.`);
  } catch (_) {
    setBubble('error', 'LG ThinQ 제어에 실패했어요.');
    toast('LG ThinQ 제어에 실패했어요. 연결을 확인해 주세요.', 'warn');
  } finally {
    await loadThinq({ refresh: true, quiet: true });
  }
}

/* ----------------------------------------- ThinQ 완료 알림(배너·알림음·TTS)
   세탁기·건조기·식기세척기·스타일러가 '작동 중'에서 끝나면 서버가 이벤트를 남기고,
   이 화면이 30초마다 가져와 배너·몬치치 말풍선·알림음·한국어 음성으로 알린다.
   자동 재생이 막혀 소리가 나지 않아도 배너와 말풍선은 반드시 보인다.
*/

let thinqBannerTimer = 0;

/** 알림음 — 짧은 세 음 차임. 브라우저가 막으면 조용히 넘어간다. */
const THINQ_SOUND = (() => {
  let ctx = null;
  function AudioCtor() {
    if (typeof window === 'undefined') return null;
    return window.AudioContext || window.webkitAudioContext || null;
  }
  function ensure() {
    if (ctx) return ctx;
    const Ctor = AudioCtor();
    if (!Ctor) return null;
    try { ctx = new Ctor(); } catch (_) { ctx = null; }
    return ctx;
  }
  /** 첫 터치에서 오디오를 깨워 둔다(iPad·iPhone 자동 재생 차단 대응). */
  function unlock() {
    const c = ensure();
    if (!c) return false;
    try { if (c.state === 'suspended') c.resume().catch(() => {}); } catch (_) { /* noop */ }
    return true;
  }
  function chime() {
    const c = ensure();
    if (!c) return false;
    try {
      if (c.state === 'suspended') c.resume().catch(() => {});
      const t0 = c.currentTime + 0.02;
      const notes = [[880, 0], [1174.66, 0.18], [1567.98, 0.36]];
      for (const [freq, offset] of notes) {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0 + offset);
        gain.gain.exponentialRampToValueAtTime(0.2, t0 + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + 0.36);
        osc.connect(gain);
        gain.connect(c.destination);
        osc.start(t0 + offset);
        osc.stop(t0 + offset + 0.42);
      }
      return true;
    } catch (_) {
      return false;
    }
  }
  return { unlock, chime };
})();

function showThinqBanner(event) {
  const el = $('#thinq-banner');
  if (!el) return;
  const title = $('#thinq-banner-title');
  const text = $('#thinq-banner-text');
  const icon = $('#thinq-banner-icon');
  el.hidden = false;
  el.dataset.kind = event.kind || 'etc';
  if (icon) icon.textContent = (THINQ_ICON_FALLBACK[event.kind] || '✅');
  if (title) title.textContent = event.message || `${event.alias || '가전'} 운전이 끝났어요!`;
  if (text) {
    const at = Date.parse(event.at || '');
    text.textContent = `${event.alias || 'LG 가전'}${at ? ` · ${clockText(new Date(at))}` : ''}`;
  }
  clearTimeout(thinqBannerTimer);
  thinqBannerTimer = setTimeout(hideThinqBanner, 120000);
}

function hideThinqBanner() {
  clearTimeout(thinqBannerTimer);
  const el = $('#thinq-banner');
  if (el) el.hidden = true;
}

const THINQ_ICON_FALLBACK = { washer: '🧺', dryer: '🌀', dishwasher: '🍽️', styler: '👔', refrigerator: '🧊', aircon: '❄️' };

/** 새 완료 이벤트만 골라 배너·소리·음성으로 알린다. */
function handleThinqEvents(events, options = {}) {
  if (!Array.isArray(events) || !events.length) return 0;
  const seen = new Set(Array.isArray(state.thinq.eventIds) ? state.thinq.eventIds : []);
  const fresh = events.filter((event) => event && typeof event.id === 'string' && !seen.has(event.id));
  if (!fresh.length) return 0;
  // 서버는 최신부터 준다 — 오래된 것부터 차례로 알린다.
  const ordered = fresh.slice().sort((a, b) => (Date.parse(a.at || '') || 0) - (Date.parse(b.at || '') || 0));
  let announced = 0;
  for (const event of ordered) {
    // 화면을 처음 열었을 때는 오래된 소식까지 울리지 않는다(10분 안 것만).
    const at = Date.parse(event.at || '') || 0;
    const recent = !options.first || (at && Date.now() - at < 10 * 60000);
    if (recent) {
      announced += 1;
      showThinqBanner(event);
      setBubble('done', event.message || '가전 운전이 끝났어요!', 12000);
      THINQ_SOUND.chime();
      TTS.speak(event.speech || event.message || '가전 운전이 끝났어요.');
      // 세탁기·건조기가 방금 끝났으면 대기 화면 몬치치가 빨래 완료를 알린다.
      if (LAUNDRY_KINDS.has(String(event.kind || ''))) {
        state.thinq = {
          ...state.thinq,
          lastLaundryDoneAt: Date.parse(event.at || '') || Date.now(),
          lastLaundryKind: String(event.kind),
          lastLaundryName: event.alias || (event.kind === 'dryer' ? '건조기' : '세탁기'),
        };
      }
    }
  }
  state.thinq = {
    ...state.thinq,
    eventIds: [...seen, ...ordered.map((event) => event.id)].slice(-60),
  };
  return announced;
}

/** 제어 공통 — 서버로 보내고, 결과를 말풍선·토스트로 알린 뒤 상태를 다시 읽는다. */
async function thinqControl(path, payload, fallbackMessage) {
  if (state.backend !== 'live') {
    toast('백엔드에 연결되면 실제 가전으로 보낼 수 있어요.', 'warn');
    return false;
  }
  setBubble('running', 'LG 가전에 명령을 보내는 중이에요…');
  try {
    const res = await request('POST', `${CONFIG.endpoints.thinq}${path}`, payload, 12000);
    const body = (res && res.data) || {};
    if (!res || !res.ok || body.ok === false) {
      const message = body.message || 'LG ThinQ 제어에 실패했어요.';
      setBubble('error', message);
      toast(message, 'warn');
      return false;
    }
    const message = body.message || fallbackMessage;
    setBubble('done', message);
    toast(message);
    return true;
  } catch (_) {
    setBubble('error', 'LG ThinQ 제어에 실패했어요.');
    toast('LG ThinQ 제어에 실패했어요. 연결을 확인해 주세요.', 'warn');
    return false;
  } finally {
    await loadThinq({ refresh: true, quiet: true });
  }
}

function thinqDeviceOf(id) {
  return state.thinq.devices.find((d) => d.id === id) || null;
}

/** 에어컨 목표 온도 ±1℃ — 지금 목표(없으면 현재)에서 한 도 움직인다. */
async function thinqTemperature(id, delta) {
  const device = thinqDeviceOf(id);
  const summary = (device && device.summary) || {};
  const base = Number.isFinite(summary.targetTemp) ? summary.targetTemp
    : Number.isFinite(summary.currentTemp) ? summary.currentTemp : 24;
  const next = clamp(Math.round(base) + (Number(delta) || 0), THINQ_AC_MIN, THINQ_AC_MAX);
  if (next === Math.round(base)) {
    toast(`온도는 ${THINQ_AC_MIN}~${THINQ_AC_MAX}도 사이로 맞출 수 있어요.`, 'warn');
    return false;
  }
  return thinqControl(`/devices/${encodeURIComponent(id)}/temperature`, { temperature: next }, `온도를 ${next}도로 맞췄어요.`);
}

/** 에어컨 목표 온도 직접 설정(18~30℃). */
async function thinqTemperatureSet(button) {
  const id = button && button.dataset ? button.dataset.id : '';
  const holder = button && typeof button.closest === 'function' ? button.closest('.thinq-temp-set') : null;
  const input = holder && typeof holder.querySelector === 'function' ? holder.querySelector('input') : null;
  const raw = input ? Number(input.value) : NaN;
  if (!Number.isFinite(raw) || raw < THINQ_AC_MIN || raw > THINQ_AC_MAX) {
    toast(`온도는 ${THINQ_AC_MIN}~${THINQ_AC_MAX}도 사이로 넣어 주세요.`, 'warn');
    return false;
  }
  const next = Math.round(raw);
  return thinqControl(`/devices/${encodeURIComponent(id)}/temperature`, { temperature: next }, `온도를 ${next}도로 맞췄어요.`);
}

function thinqMode(id, mode) {
  const label = (THINQ_MODE_CHOICES.find((c) => c.value === mode) || {}).label || mode;
  return thinqControl(`/devices/${encodeURIComponent(id)}/mode`, { mode }, `${label} 모드로 바꿨어요.`);
}

function thinqWind(id, wind) {
  const label = (THINQ_WIND_CHOICES.find((c) => c.value === wind) || {}).label || wind;
  return thinqControl(`/devices/${encodeURIComponent(id)}/wind`, { wind }, `바람을 ${label}으로 맞췄어요.`);
}

/** 냉장고 냉장실·냉동실 목표 온도 ±1℃. */
async function thinqFridgeTemperature(id, location, delta) {
  const device = thinqDeviceOf(id);
  const summary = (device && device.summary) || {};
  const isFreezer = location === '냉동실';
  const base = isFreezer ? summary.freezerTemp : summary.fridgeTemp;
  const range = THINQ_FRIDGE_RANGE[location] || THINQ_FRIDGE_RANGE['냉장실'];
  if (!Number.isFinite(base)) {
    toast('냉장고 온도를 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.', 'warn');
    return false;
  }
  const next = clamp(Math.round(base) + (Number(delta) || 0), range.min, range.max);
  if (next === Math.round(base)) {
    toast(`${location} 온도는 ${range.min}~${range.max}도 사이로 맞출 수 있어요.`, 'warn');
    return false;
  }
  return thinqControl(
    `/devices/${encodeURIComponent(id)}/refrigeration`,
    { location: isFreezer ? '냉동실' : '냉장실', temperature: next },
    `${location} 온도를 ${next}도로 맞췄어요.`,
  );
}

/* ---------------------------------------- ThinQ 앱 기기 (링콩 릴레이)
   TV·조명·난방·환기·가스밸브는 LG ThinQ Connect 공식 API 목록에 없다.
   누르면 홈허브가 릴레이 큐에 넣고, 폰의 링콩이 LG ThinQ 앱을 열어 그 이름을 눌러 준다.
*/

function applyAppDevices(list, ignore = new Set()) {
  if (!Array.isArray(list)) return;
  const prev = new Map((state.appDevices || []).map((d) => [d.id, d]));
  state.appDevices = list.map((device) => {
    const incoming = device && typeof device === 'object' ? device : {};
    const before = prev.get(incoming.id);
    const keep = before && ignore.has(incoming.id);
    return {
      ...incoming,
      state: keep ? { ...before.state } : { ...(incoming.state || {}) },
    };
  });
  renderAppDevices();
}

function appDeviceOf(id) {
  return (state.appDevices || []).find((d) => d.id === id) || null;
}

function appDeviceCard(device) {
  const on = Boolean(device.state && device.state.on);
  const closeOnly = Boolean(device.closeOnly);
  const stateText = closeOnly ? (on ? '열림' : '잠김') : on ? '켜짐' : '꺼짐';
  const actions = closeOnly
    ? `<button class="chip" type="button" data-act="app:power" data-id="${esc(device.id)}" data-on="false">잠그기</button>
       <span class="app-safety">열기는 막혀 있어요</span>`
    : `<button class="chip" type="button" data-act="app:power" data-id="${esc(device.id)}" data-on="true" aria-pressed="${on}">켜기</button>
       <button class="chip" type="button" data-act="app:power" data-id="${esc(device.id)}" data-on="false" aria-pressed="${!on}">끄기</button>`;
  return `
  <article class="thinq-card app-card" role="listitem" data-device="${esc(device.id)}" data-on="${on}" data-kind="${esc(device.kind || 'etc')}">
    <header class="thinq-head">
      <span class="thinq-icon" aria-hidden="true">${esc(device.icon || '🔌')}</span>
      <div class="thinq-titles">
        <h3>${esc(device.label || 'ThinQ 기기')}</h3>
        <p>${esc((device.names || []).join(' · '))}</p>
      </div>
      <span class="state-chip" data-on="${on}">${stateText}</span>
    </header>
    <div class="thinq-body">
      <div class="chip-row thinq-actions">${actions}</div>
    </div>
  </article>`;
}

function renderAppDevices() {
  const list = $('#app-list');
  if (!list) return;
  if (!state.appDevices.length) {
    list.innerHTML = '<p class="thinq-empty">ThinQ 앱 기기를 불러오는 중…</p>';
    return;
  }
  list.innerHTML = state.appDevices.map(appDeviceCard).join('');
}

/** 카드가 새로 그려지면 대기 표시를 다시 입힌다(다시 그리면 data-pending이 사라진다). */
function syncAppDevices() {
  const list = $('#app-list');
  if (!list || !state.appDevices.length) return;
  const rendered = list.querySelectorAll('[data-device]').length;
  if (rendered !== state.appDevices.length) {
    renderAppDevices();
    return;
  }
  for (const device of state.appDevices) {
    const el = list.querySelector(`[data-device="${device.id}"]`);
    if (!el) continue;
    const on = Boolean(device.state && device.state.on);
    const closeOnly = Boolean(device.closeOnly);
    el.dataset.on = String(on);
    const chip = el.querySelector('.state-chip');
    if (chip && !el.dataset.pending) {
      chip.dataset.on = String(on);
      chip.textContent = closeOnly ? (on ? '열림' : '잠김') : on ? '켜짐' : '꺼짐';
    }
    el.querySelectorAll('[data-act="app:power"]').forEach((btn) => {
      if (btn.dataset.on === 'true') btn.setAttribute('aria-pressed', String(on));
      if (btn.dataset.on === 'false') btn.setAttribute('aria-pressed', String(!on));
    });
  }
}

/** ThinQ 앱 기기 전원 — 서버가 릴레이 큐에 넣고, 폰이 LG ThinQ 앱에서 누른다. */
async function appPower(id, on) {
  const device = appDeviceOf(id);
  const label = device ? device.label : 'ThinQ 기기';
  const closeOnly = Boolean(device && device.closeOnly);
  if (state.backend !== 'live') {
    toast('백엔드에 연결되면 링콩에게 부탁할 수 있어요.', 'warn');
    return;
  }
  await dispatch(
    { route: 'thinqapp', target: id, action: on ? 'turn_on' : 'turn_off' },
    closeOnly ? `${label} 잠그기` : `${label} ${on ? '켜기' : '끄기'}`,
  );
}

/* ---------------------------------------------------------------- 홈브레인 (조명·콘센트·난방)
   다산지앤지 홈브레인 클라우드로 세대 조명·콘센트·난방을 직접 켜고 끈다.
   서버가 방·기기 목록과 지금 상태만 내려 주고, 계정·토큰은 화면에 오지 않는다.
*/

const HOMEBRAIN_MODE_CHOICES = [
  { value: 'away', label: '외출' },
  { value: 'schedule', label: '예약' },
  { value: 'hotwater', label: '온수' },
];

function homebrainKindLabel(kind) {
  return kind === 'light' ? '조명' : kind === 'socket' ? '콘센트' : '난방';
}

/** 종류별 아이콘 — 카드 머리에 쓴다. */
const HOMEBRAIN_ICONS = { light: '💡', socket: '🔌', heating: '🔥' };

/** 이 집의 방 — 서버가 다른 이름을 주면 그 이름을 쓰고, 없으면 이 기본 이름. */
const HOMEBRAIN_ROOMS = [
  { key: 'living', name: '거실' },
  { key: 'bedroom1', name: '방1' },
  { key: 'bedroom2', name: '방2' },
  { key: 'bedroom3', name: '방3' },
];
const HOMEBRAIN_KINDS = ['light', 'socket', 'heating'];

/** 기기 항목이 어느 방인지 — 서버가 준 key가 우선, 없으면 이름·방 번호로 읽는다. */
function homebrainRoomKey(entry) {
  const key = entry && typeof entry.key === 'string' ? String(entry.key).trim() : '';
  if (key) return key;
  const name = String((entry && entry.name) || '');
  const named = name.match(/(?:침실|방)\s*([123])/);
  if (named) return `bedroom${named[1]}`;
  if (/(?:안방|부부방|큰방)/.test(name)) return 'bedroom2';
  if (/거실/.test(name)) return 'living';
  const num = Number(entry && entry.room);
  return Number.isFinite(num) ? `room${num}` : '';
}

/**
 * 홈브레인 12칸 — 거실·방1~3 × 조명·콘센트·난방.
 * 홈브레인에 없는 칸도 '미등록'으로 남겨, 어느 방의 무엇이 비었는지 한눈에 보이게 한다.
 * 12칸 밖의 기기(서재·주방처럼 이름이 다른 방)는 extra로 모아 따로 보여 준다.
 */
function homebrainSlots() {
  const h = state.homebrain || {};
  const lists = {
    light: Array.isArray(h.lights) ? h.lights : [],
    socket: Array.isArray(h.sockets) ? h.sockets : [],
    heating: Array.isArray(h.heating) ? h.heating : [],
  };
  const used = { light: new Set(), socket: new Set(), heating: new Set() };
  const slots = [];
  for (const room of HOMEBRAIN_ROOMS) {
    for (const kind of HOMEBRAIN_KINDS) {
      const items = lists[kind].filter((entry) => homebrainRoomKey(entry) === room.key);
      for (const entry of items) used[kind].add(entry);
      slots.push({
        kind,
        room: room.key,
        name: (items[0] && String(items[0].name || '').trim()) || room.name,
        present: items.length > 0,
        items,
      });
    }
  }
  const extra = [];
  for (const kind of HOMEBRAIN_KINDS) {
    for (const entry of lists[kind]) {
      if (used[kind].has(entry)) continue;
      extra.push({
        kind,
        room: homebrainRoomKey(entry) || `room${entry.room}`,
        name: String(entry.name || '').trim() || `${entry.room}번 방`,
        present: true,
        items: [entry],
        extra: true,
      });
    }
  }
  return { slots, extra };
}

/** 슬롯의 방 이름 — 제어 문구("방1 조명 켜기")에 쓴다. */
function homebrainRoomName(roomKey) {
  const { slots, extra } = homebrainSlots();
  const found = [...slots, ...extra].find((slot) => slot.present && String(slot.room) === String(roomKey));
  if (found) return found.name;
  const room = HOMEBRAIN_ROOMS.find((item) => item.key === String(roomKey));
  return room ? room.name : String(roomKey);
}

/**
 * 켜기·끄기 스위치 — 지금 상태(aria-checked)와 누르면 갈 상태(data-on)를 함께 담는다.
 * data-act="hb:power"라서 기존 handleAction 분기를 그대로 탄다.
 */
function hbSwitchHtml({ kind, room, unit, on, label }) {
  const unitAttr = Number.isFinite(unit) ? ` data-unit="${Number(unit)}"` : '';
  return `<button class="hb-switch" type="button" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${esc(label)}" data-act="hb:power" data-kind="${kind}" data-room="${esc(String(room))}"${unitAttr} data-on="${on ? 'false' : 'true'}"><span class="hb-knob" aria-hidden="true"></span></button>`;
}

/** 슬롯 머리 — 방 이름·종류·지금 상태. */
function hbSlotHead({ kind, name, state }) {
  return `<header class="thinq-head">
      <span class="thinq-icon" aria-hidden="true">${HOMEBRAIN_ICONS[kind]}</span>
      <div class="thinq-titles">
        <h3>${esc(name)} ${homebrainKindLabel(kind)}</h3>
        <p>${esc(state)}</p>
      </div>
    </header>`;
}

/** 홈브레인에 등록되지 않은 칸 — 누를 것 없이 자리만 지킨다. */
function hbMissingCard(slot) {
  return `
  <article class="thinq-card hb-card hb-slot" role="listitem" data-kind="${slot.kind}" data-room="${esc(String(slot.room))}" data-present="false" data-on="false">
    ${hbSlotHead({ kind: slot.kind, name: slot.name, state: '홈브레인에 등록되지 않음' })}
  </article>`;
}

function hbLightCard(slot) {
  const room = slot.items[0] || {};
  const on = Boolean(room.on);
  const units = Array.isArray(room.units) ? room.units : [];
  const onCount = units.filter((item) => item.on).length;
  const state = units.length > 1 ? `전등 ${units.length}개 · ${onCount}개 켜짐` : on ? '켜짐' : '꺼짐';
  // 전등이 여러 개면 방 전체 스위치(서버가 방 경로로 보냄)와 전등별 스위치를 함께 둔다.
  const unitRows = units.length > 1
    ? `<div class="hb-units">${units.map((item) => `
        <div class="hb-line">
          <span class="hb-line-label">${Number.isFinite(Number(item.unit)) ? `${item.unit}번` : '전등'}</span>
          ${hbSwitchHtml({ kind: 'light', room: slot.room, unit: Number(item.unit), on: Boolean(item.on), label: `${slot.name} 조명 ${item.unit}번 ${item.on ? '끄기' : '켜기'}` })}
        </div>`).join('')}</div>`
    : '';
  return `
  <article class="thinq-card hb-card hb-slot" role="listitem" data-kind="light" data-room="${esc(String(slot.room))}" data-present="true" data-on="${on}">
    ${hbSlotHead({ kind: 'light', name: slot.name, state })}
    <div class="thinq-body hb-body">
      <div class="hb-line">
        <span class="hb-line-label">${units.length > 1 ? '전체' : '전원'}</span>
        ${hbSwitchHtml({ kind: 'light', room: slot.room, unit: NaN, on, label: `${slot.name} 조명 ${on ? '끄기' : '켜기'}` })}
      </div>
      ${unitRows}
    </div>
  </article>`;
}

function hbSocketCard(slot) {
  const room = slot.items[0] || {};
  const units = Array.isArray(room.units) && room.units.length ? room.units : [{ unit: NaN, on: Boolean(room.on) }];
  const onCount = units.filter((item) => item.on).length;
  const state = units.length > 1 ? `콘센트 ${units.length}개 · ${onCount}개 켜짐` : units[0].on ? '켜짐' : '꺼짐';
  const rows = units.map((item) => {
    // 유닛 번호가 없거나 0이면 번호를 보내지 않는다(서버가 방 전체로 처리).
    const unit = Number(item.unit) > 0 ? Number(item.unit) : NaN;
    return `
      <div class="hb-line">
        <span class="hb-line-label">${units.length > 1 && Number.isFinite(unit) ? `${unit}번` : '전원'}</span>
        ${hbSwitchHtml({ kind: 'socket', room: slot.room, unit, on: Boolean(item.on), label: `${slot.name} 콘센트 ${Number.isFinite(unit) && units.length > 1 ? `${unit}번 ` : ''}${item.on ? '끄기' : '켜기'}` })}
      </div>`;
  }).join('');
  return `
  <article class="thinq-card hb-card hb-slot" role="listitem" data-kind="socket" data-room="${esc(String(slot.room))}" data-present="true" data-on="${onCount > 0}">
    ${hbSlotHead({ kind: 'socket', name: slot.name, state })}
    <div class="thinq-body hb-body">${rows}</div>
  </article>`;
}

function hbHeatingCard(slot) {
  const rows = slot.items.map((item) => {
    const unit = Number(item.unit) > 0 ? Number(item.unit) : NaN;
    const unitAttr = Number.isFinite(unit) ? ` data-unit="${unit}"` : '';
    const on = Boolean(item.on);
    const temp = Number.isFinite(item.target) ? item.target : null;
    const current = Number.isFinite(item.current) ? `현재 ${item.current}℃ · ` : '';
    const modeChips = HOMEBRAIN_MODE_CHOICES.map((choice) => `<button class="chip thinq-chip" type="button" data-act="hb:mode" data-room="${esc(String(slot.room))}"${unitAttr} data-mode="${choice.value}" aria-pressed="${item.modeName === choice.value}">${choice.label}</button>`).join('');
    const unitLabel = slot.items.length > 1 && Number.isFinite(unit) ? `${unit}번 난방 · ` : '';
    return `
      <div class="hb-heat">
        <div class="hb-temp">
          <button class="round-btn" type="button" data-act="hb:temp" data-room="${esc(String(slot.room))}"${unitAttr} data-delta="-1" aria-label="${esc(slot.name)} 난방 온도 낮추기">−</button>
          <span class="hb-temp-value">${temp === null ? '–' : `${temp}℃`}</span>
          <button class="round-btn" type="button" data-act="hb:temp" data-room="${esc(String(slot.room))}"${unitAttr} data-delta="1" aria-label="${esc(slot.name)} 난방 온도 높이기">+</button>
          ${hbSwitchHtml({ kind: 'heating', room: slot.room, unit, on, label: `${slot.name} 난방 ${on ? '끄기' : '켜기'}` })}
        </div>
        <p class="hb-sub">${unitLabel}${current}${esc(item.modeLabel || '상태 확인 중')}</p>
        <div class="chip-row hb-modes">${modeChips}</div>
      </div>`;
  }).join('');
  const on = slot.items.some((item) => item.on);
  const state = slot.items.length > 1 ? `난방기 ${slot.items.length}대` : on ? '켜짐' : '꺼짐';
  return `
  <article class="thinq-card hb-card hb-slot" role="listitem" data-kind="heating" data-room="${esc(String(slot.room))}" data-present="true" data-on="${on}">
    ${hbSlotHead({ kind: 'heating', name: slot.name, state })}
    <div class="thinq-body hb-body">${rows}</div>
  </article>`;
}

/** 12칸 중 한 칸 — 종류에 맞는 카드. 없는 기기는 '미등록'. */
function hbSlotCard(slot) {
  if (!slot.present) return hbMissingCard(slot);
  if (slot.kind === 'light') return hbLightCard(slot);
  if (slot.kind === 'socket') return hbSocketCard(slot);
  return hbHeatingCard(slot);
}

function renderHomebrain() {
  const list = $('#homebrain-list');
  const badge = $('#homebrain-badge');
  const statusEl = $('#homebrain-status');
  const h = state.homebrain;
  if (!badge) return;
  badge.dataset.state = !h.known ? 'unknown' : !h.configured ? 'off' : h.connected ? 'connected' : 'error';
  badge.textContent = !h.known ? '홈브레인: 확인 중' : !h.configured ? '홈브레인: 미설정' : h.connected ? '홈브레인: 연결됨' : '홈브레인: 확인 필요';

  const { slots, extra } = homebrainSlots();
  const registered = slots.filter((slot) => slot.present).length;
  const onCount = slots.filter((slot) => slot.present && slot.items.some((item) => item.on)).length;

  if (statusEl) {
    if (!h.known) statusEl.textContent = '홈브레인 상태를 읽는 중…';
    else if (!h.configured) statusEl.textContent = '서버에 홈브레인 계정(HOMEBRAIN_ACCOUNT · HOMEBRAIN_PASSWORD · HOMEBRAIN_APT_NUM)이 아직 없어요.';
    else if (!h.connected) statusEl.textContent = h.message || '홈브레인 상태를 읽지 못했어요.';
    else statusEl.textContent = `${h.aptName ? `${h.aptName} · ` : ''}12칸 중 ${registered}칸 등록 · ${onCount}칸 켜짐`;
  }

  if (!list) return;
  if (!h.configured) {
    list.innerHTML = '<p class="thinq-empty">서버에 홈브레인 계정을 넣으면 거실·방1~3의 조명·콘센트·난방 12칸이 여기에 보입니다.</p>';
    return;
  }
  if (!h.known) {
    list.innerHTML = '<p class="thinq-empty">홈브레인 기기를 불러오는 중…</p>';
    return;
  }

  // 방마다 한 묶음 — 조명·콘센트·난방 세 칸이 늘 같은 순서로 놓인다.
  const groups = HOMEBRAIN_ROOMS.map((room) => {
    const roomSlots = slots.filter((slot) => slot.room === room.key);
    const roomOn = roomSlots.filter((slot) => slot.present && slot.items.some((item) => item.on)).length;
    const roomRegistered = roomSlots.filter((slot) => slot.present).length;
    const name = (roomSlots[0] && roomSlots[0].name) || room.name;
    return `
    <section class="hb-room" data-room="${esc(room.key)}" role="group" aria-label="${esc(name)}">
      <div class="hb-room-head">
        <h3>${esc(name)}</h3>
        <span class="hb-room-count">${roomRegistered}/3 등록 · ${roomOn} 켜짐</span>
      </div>
      <div class="hb-room-grid">${roomSlots.map(hbSlotCard).join('')}</div>
    </section>`;
  }).join('');

  const extraGroup = extra.length
    ? `
    <section class="hb-room hb-room-extra" role="group" aria-label="그 밖의 홈브레인 기기">
      <div class="hb-room-head">
        <h3>그 밖의 기기</h3>
        <span class="hb-room-count">${extra.length}개</span>
      </div>
      <div class="hb-room-grid">${extra.map(hbSlotCard).join('')}</div>
    </section>`
    : '';

  list.innerHTML = groups + extraGroup;
}

/** 홈브레인 상태 읽기 — 서버가 15초 캐시를 두므로 화면은 20초에 한 번만 부른다. */
async function loadHomebrain({ refresh = false, quiet = true } = {}) {
  if (state.backend !== 'live') {
    state.homebrain = { ...state.homebrain, known: true };
    renderHomebrain();
    return false;
  }
  try {
    const path = refresh ? `${CONFIG.endpoints.homebrain}?refresh=1` : CONFIG.endpoints.homebrain;
    const res = await request('GET', path, null, 15000);
    const body = (res && res.data) || {};
    if (!res || !res.ok) throw new Error(body.message || `HTTP ${res && res.status}`);
    state.homebrain = {
      ...state.homebrain,
      configured: Boolean(body.configured),
      known: true,
      connected: Boolean(body.ok),
      aptName: body.aptName || '',
      syncedAt: body.syncedAt || null,
      message: body.message || '',
      rooms: Array.isArray(body.rooms) ? body.rooms : [],
      lights: Array.isArray(body.lights) ? body.lights : [],
      sockets: Array.isArray(body.sockets) ? body.sockets : [],
      heating: Array.isArray(body.heating) ? body.heating : [],
      capabilities: body.capabilities || state.homebrain.capabilities,
    };
    renderHomebrain();
    if (refresh && !quiet) toast(body.ok ? '홈브레인 상태를 새로 읽었어요' : body.message || '홈브레인 상태를 읽지 못했어요', body.ok ? undefined : 'warn');
    return Boolean(body.ok);
  } catch (error) {
    state.homebrain = { ...state.homebrain, known: true, connected: false, message: '홈브레인 상태를 불러오지 못했어요.' };
    renderHomebrain();
    if (refresh && !quiet) toast('홈브레인 상태를 불러오지 못했어요.', 'warn');
    return false;
  }
}

/** 홈브레인 제어 — 서버 실행기를 거쳐 실제 기기로 보내고, 읽은 상태로 카드를 다시 그린다. */
async function homebrainControl(payload, label) {
  if (state.backend !== 'live') {
    toast('백엔드에 연결되면 홈브레인을 제어할 수 있어요.', 'warn');
    return false;
  }
  const target = `homebrain.${payload.kind}.${payload.room}`;
  const ok = await dispatch({ route: 'homebrain', target, action: payload.action, params: payload }, label);
  if (ok) await loadHomebrain({ refresh: true, quiet: true });
  return ok;
}

function hbPower(el) {
  const kind = el.dataset.kind;
  const room = el.dataset.room;
  const unit = el.dataset.unit === undefined ? undefined : Number(el.dataset.unit);
  const on = el.dataset.on === 'true';
  const name = homebrainRoomName(room);
  return homebrainControl(
    { kind, room, unit, action: on ? 'turn_on' : 'turn_off' },
    `${name} ${homebrainKindLabel(kind)} ${on ? '켜기' : '끄기'}`,
  );
}

/** 12칸에서 이 방의 난방 슬롯을 찾는다(온도·모드 제어가 같은 카드를 본다). */
function homebrainHeatingSlot(room, unit) {
  const { slots, extra } = homebrainSlots();
  const slot = [...slots, ...extra].find((item) => item.kind === 'heating' && item.present && String(item.room) === String(room));
  if (!slot) return null;
  if (!Number.isFinite(unit)) return slot.items[0] || null;
  return slot.items.find((item) => Number(item.unit) === unit) || slot.items[0] || null;
}

function hbTemperature(el) {
  const room = el.dataset.room;
  const unit = el.dataset.unit === undefined ? undefined : Number(el.dataset.unit);
  const delta = Number(el.dataset.delta) || 0;
  const item = homebrainHeatingSlot(room, unit);
  const base = item && Number.isFinite(item.target) ? item.target : 22;
  const next = clamp(base + delta, 5, 40);
  return homebrainControl(
    { kind: 'heating', room, unit: Number.isFinite(unit) ? unit : undefined, action: 'set_temperature', temperature: next },
    `${homebrainRoomName(room)} 난방 ${next}도`,
  );
}

function hbMode(el) {
  const room = el.dataset.room;
  const unit = el.dataset.unit === undefined ? undefined : Number(el.dataset.unit);
  const mode = el.dataset.mode;
  return homebrainControl(
    { kind: 'heating', room, unit: Number.isFinite(unit) ? unit : undefined, action: 'set_mode', mode },
    `${homebrainRoomName(room)} 난방 ${homebrainKindLabel('heating')} 모드`,
  );
}

/* ---------------------------------------------------------------- Home Assistant (HA)
   HA_BASE_URL·HA_TOKEN이 설정된 서버에서 기기 목록을 받아 도메인별로 보여 준다.
   설정 전·연결 끊김·제어 오류를 각각 구분해 배지·안내·오류 칸에 표시한다.
*/

const HA_DOMAIN_ORDER = ['light', 'switch', 'climate', 'media_player', 'fan', 'cover', 'sensor', 'binary_sensor'];
const HA_DOMAIN_LABELS = {
  light: '조명', switch: '스위치', climate: '공조', media_player: '미디어',
  fan: '선풍기', cover: '커버', sensor: '센서', binary_sensor: '이진 센서',
};
const HA_DOMAIN_ICONS = { light: '💡', switch: '🔌', climate: '🌡️', media_player: '📺', fan: '🌀', cover: '🪟', sensor: '📟', binary_sensor: '📟' };
const HA_HVAC_LABELS = { off: '꺼짐', heat: '난방', cool: '냉방', heat_cool: '자동', auto: '자동', dry: '제습', fan_only: '송풍' };
const HA_HVAC_MODES = ['off', 'heat', 'cool', 'heat_cool', 'auto', 'dry', 'fan_only'];

function haDeviceById(entityId) {
  return (state.ha.devices || []).find((item) => item && String(item.entity_id) === String(entityId)) || null;
}

function haAttrs(device) {
  return device && device.attributes && typeof device.attributes === 'object' ? device.attributes : {};
}

function haDomainLabel(domain) {
  return HA_DOMAIN_LABELS[domain] || String(domain || '기기');
}

function haIsOn(device) {
  const s = String((device && device.state) || '');
  if (!s || s === 'off' || s === 'unavailable' || s === 'unknown') return false;
  if (device && device.domain === 'cover') return s === 'open' || s === 'opening';
  if (device && device.domain === 'media_player') return !['standby'].includes(s);
  if (device && (device.domain === 'sensor' || device.domain === 'binary_sensor')) return false;
  return true;
}

function haStateLabel(device) {
  const s = String((device && device.state) || 'unknown');
  const a = haAttrs(device);
  const domain = device && device.domain;
  if (s === 'unavailable') return '연결 안 됨';
  if (s === 'unknown') return '알 수 없음';
  if (domain === 'climate') {
    const mode = HA_HVAC_LABELS[s] || s;
    const parts = [];
    if (Number.isFinite(Number(a.current_temperature))) parts.push(`현재 ${a.current_temperature}℃`);
    if (Number.isFinite(Number(a.temperature))) parts.push(`목표 ${a.temperature}℃`);
    return parts.length ? `${mode} · ${parts.join(' · ')}` : mode;
  }
  if (domain === 'media_player') {
    return { playing: '재생 중', paused: '일시정지', idle: '대기', off: '꺼짐', on: '켜짐', standby: '대기', buffering: '불러오는 중' }[s] || s;
  }
  if (domain === 'cover') {
    const base = { open: '열림', closed: '닫힘', opening: '여는 중', closing: '닫는 중' }[s] || s;
    return Number.isFinite(Number(a.current_position)) ? `${base} · 위치 ${a.current_position}%` : base;
  }
  if (domain === 'sensor') {
    return `${s}${a.unit_of_measurement ? ` ${a.unit_of_measurement}` : ''}`;
  }
  if (domain === 'light') {
    if (s === 'on' && Number.isFinite(Number(a.brightness_pct))) return `켜짐 · 밝기 ${a.brightness_pct}%`;
  }
  if (domain === 'fan') {
    if (s === 'on' && Number.isFinite(Number(a.percentage))) return `켜짐 · 세기 ${a.percentage}%`;
  }
  if (domain === 'binary_sensor') return s === 'on' ? '감지됨' : s === 'off' ? '없음' : s;
  return s === 'on' ? '켜짐' : s === 'off' ? '꺼짐' : s;
}

function haSwitchHtml(device) {
  const on = haIsOn(device);
  const label = `${device.name || device.entity_id} ${on ? '끄기' : '켜기'}`;
  return `<button class="hb-switch" type="button" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${esc(label)}" data-act="ha:power" data-entity="${esc(device.entity_id)}" data-on="${on ? 'false' : 'true'}"><span class="hb-knob" aria-hidden="true"></span></button>`;
}

/** HA 기기 카드 하나 — 도메인에 맞는 조작 버튼을 붙이고 센서는 읽기 전용으로 둔다. */
function haCard(device) {
  const domain = device.domain;
  const attrs = haAttrs(device);
  const on = haIsOn(device);
  const entity = esc(device.entity_id);
  const name = device.name || device.entity_id;
  const controls = [];
  if (device.controllable) {
    if (domain === 'light') {
      controls.push(`<div class="ha-line"><span class="ha-line-label">전원</span>${haSwitchHtml(device)}</div>`);
      controls.push(`<div class="chip-row ha-chips">${[30, 60, 100].map((value) => `<button class="chip thinq-chip" type="button" data-act="ha:brightness" data-entity="${entity}" data-value="${value}">${value}%</button>`).join('')}</div>`);
    } else if (domain === 'switch') {
      controls.push(`<div class="ha-line"><span class="ha-line-label">전원</span>${haSwitchHtml(device)}</div>`);
    } else if (domain === 'climate') {
      const temp = Number.isFinite(Number(attrs.temperature)) ? Number(attrs.temperature) : null;
      controls.push(`<div class="ha-temp">
        <button class="round-btn" type="button" data-act="ha:temp" data-entity="${entity}" data-delta="-1" aria-label="${esc(name)} 온도 낮추기">−</button>
        <span class="ha-temp-value">${temp === null ? '–' : `${temp}℃`}</span>
        <button class="round-btn" type="button" data-act="ha:temp" data-entity="${entity}" data-delta="1" aria-label="${esc(name)} 온도 높이기">+</button>
        ${haSwitchHtml(device)}
      </div>`);
      const modes = (Array.isArray(attrs.hvac_modes) ? attrs.hvac_modes : []).filter((mode) => HA_HVAC_MODES.includes(mode));
      if (modes.length) {
        controls.push(`<div class="chip-row ha-chips">${modes.map((mode) => `<button class="chip thinq-chip" type="button" data-act="ha:mode" data-entity="${entity}" data-mode="${esc(mode)}" aria-pressed="${String(device.state) === mode}">${esc(HA_HVAC_LABELS[mode] || mode)}</button>`).join('')}</div>`);
      }
    } else if (domain === 'media_player') {
      controls.push(`<div class="ha-line"><span class="ha-line-label">전원</span>${haSwitchHtml(device)}</div>`);
      const volume = Number.isFinite(Number(attrs.volume_level)) ? Number(attrs.volume_level) : null;
      if (volume !== null) {
        controls.push(`<div class="ha-temp">
          <button class="round-btn" type="button" data-act="ha:volume" data-entity="${entity}" data-delta="-0.1" aria-label="${esc(name)} 볼륨 줄이기">−</button>
          <span class="ha-temp-value">${Math.round(volume * 100)}%</span>
          <button class="round-btn" type="button" data-act="ha:volume" data-entity="${entity}" data-delta="0.1" aria-label="${esc(name)} 볼륨 올리기">+</button>
          <button class="chip thinq-chip" type="button" data-act="ha:mute" data-entity="${entity}" data-muted="${attrs.is_volume_muted ? 'true' : 'false'}" aria-pressed="${attrs.is_volume_muted ? 'true' : 'false'}">${attrs.is_volume_muted ? '음소거 해제' : '음소거'}</button>
        </div>`);
      }
      controls.push(`<div class="chip-row ha-chips"><button class="chip thinq-chip" type="button" data-act="ha:media" data-entity="${entity}" data-action="media_play_pause">재생/일시정지</button></div>`);
    } else if (domain === 'fan') {
      controls.push(`<div class="ha-line"><span class="ha-line-label">전원</span>${haSwitchHtml(device)}</div>`);
      controls.push(`<div class="chip-row ha-chips">${[30, 60, 100].map((value) => `<button class="chip thinq-chip" type="button" data-act="ha:fan" data-entity="${entity}" data-value="${value}">${value}%</button>`).join('')}</div>`);
    } else if (domain === 'cover') {
      controls.push(`<div class="chip-row ha-chips">
        <button class="chip thinq-chip" type="button" data-act="ha:cover" data-entity="${entity}" data-action="open_cover">열기</button>
        <button class="chip thinq-chip" type="button" data-act="ha:cover" data-entity="${entity}" data-action="stop_cover">정지</button>
        <button class="chip thinq-chip" type="button" data-act="ha:cover" data-entity="${entity}" data-action="close_cover">닫기</button>
      </div>`);
    }
  }
  const body = controls.length
    ? `<div class="thinq-body ha-body">${controls.join('')}</div>`
    : '<div class="thinq-body ha-body"><span class="thinq-readonly">읽기 전용</span></div>';
  return `
  <article class="thinq-card ha-card" role="listitem" data-entity="${entity}" data-domain="${esc(domain)}" data-on="${on ? 'true' : 'false'}">
    <header class="thinq-head">
      <span class="thinq-icon" aria-hidden="true">${HA_DOMAIN_ICONS[domain] || '🏠'}</span>
      <div class="thinq-titles">
        <h3>${esc(name)}</h3>
        <p><span class="ha-state">${esc(haStateLabel(device))}</span> · ${entity}</p>
      </div>
    </header>
    ${body}
  </article>`;
}

function renderHA() {
  const list = $('#ha-list');
  const badge = $('#ha-badge');
  const statusEl = $('#ha-status');
  const errEl = $('#ha-error');
  const h = state.ha || {};
  if (badge) {
    badge.dataset.state = !h.known ? 'unknown' : !h.configured ? 'off' : h.reachable ? 'connected' : 'error';
    badge.textContent = !h.known ? '확인 중' : !h.configured ? '설정 전' : h.reachable ? 'HA 연결됨' : '연결 끊김';
  }
  if (statusEl) {
    const synced = h.syncedAt ? new Date(h.syncedAt) : null;
    const syncedText = synced && !Number.isNaN(synced.getTime()) ? ` · ${clockText(synced)} 기준` : '';
    if (!h.known) statusEl.textContent = 'Home Assistant 상태를 확인하는 중…';
    else if (!h.configured) statusEl.textContent = '서버에 HA_BASE_URL · HA_TOKEN이 아직 설정되지 않았어요.';
    else if (!h.reachable) statusEl.textContent = h.message || 'Home Assistant에 연결하지 못했어요.';
    else statusEl.textContent = `${Number.isFinite(Number(h.count)) ? h.count : (h.devices || []).length}개 기기 연결됨${syncedText}`;
  }
  if (errEl) {
    errEl.hidden = !h.error;
    errEl.textContent = h.error || '';
  }
  if (!list) return;
  if (!h.known) {
    list.innerHTML = '<p class="thinq-empty">Home Assistant 상태를 확인하는 중…</p>';
    return;
  }
  if (!h.configured) {
    list.innerHTML = '<p class="thinq-empty">설정 전 — <code>HA_BASE_URL</code> · <code>HA_TOKEN</code> 설정 시 기기 자동 표시</p>';
    return;
  }
  if (!h.reachable) {
    list.innerHTML = `<p class="thinq-empty">${esc(h.message || 'Home Assistant에 연결하지 못했어요.')}</p>`;
    return;
  }
  const devices = Array.isArray(h.devices) ? h.devices : [];
  if (!devices.length) {
    list.innerHTML = '<p class="thinq-empty">Home Assistant에 표시할 기기가 없어요.</p>';
    return;
  }
  const domains = [...HA_DOMAIN_ORDER];
  for (const device of devices) {
    if (device && device.domain && !domains.includes(device.domain)) domains.push(device.domain);
  }
  list.innerHTML = domains.map((domain) => {
    const items = devices.filter((device) => device && device.domain === domain);
    if (!items.length) return '';
    return `
    <section class="ha-group" data-domain="${esc(domain)}" role="group" aria-label="${esc(haDomainLabel(domain))}">
      <div class="ha-group-head">
        <h3>${HA_DOMAIN_ICONS[domain] || '🏠'} ${esc(haDomainLabel(domain))}</h3>
        <span class="ha-group-count">${items.length}개</span>
      </div>
      <div class="ha-group-grid">${items.map(haCard).join('')}</div>
    </section>`;
  }).join('');
}

/** HA 기기·상태 읽기 — 서버가 10초 캐시를 두므로 화면은 30초에 한 번만 부른다. */
async function loadHA({ refresh = false, quiet = true } = {}) {
  if (state.backend !== 'live') {
    state.ha = { ...state.ha, known: true };
    renderHA();
    return false;
  }
  try {
    const path = refresh ? `${CONFIG.endpoints.haDevices}?refresh=1` : CONFIG.endpoints.haDevices;
    const res = await request('GET', path, null, 10000);
    const body = (res && res.data) || {};
    if (!res || !res.ok) throw new Error(body.message || `HTTP ${res && res.status}`);
    const devices = Array.isArray(body.devices) ? body.devices : [];
    state.ha = {
      ...state.ha,
      known: true,
      configured: Boolean(body.configured),
      reachable: Boolean(body.ok),
      devices,
      count: Number.isFinite(Number(body.count)) ? Number(body.count) : devices.length,
      syncedAt: body.syncedAt || state.ha.syncedAt || null,
      message: body.message || '',
    };
    renderHA();
    if (refresh && !quiet) toast(body.ok ? 'Home Assistant 상태를 새로 읽었어요' : body.message || 'Home Assistant에 연결하지 못했어요', body.ok ? undefined : 'warn');
    return Boolean(body.ok);
  } catch (error) {
    state.ha = { ...state.ha, known: true, reachable: false, message: 'Home Assistant 상태를 불러오지 못했어요.' };
    renderHA();
    if (refresh && !quiet) toast('Home Assistant 상태를 불러오지 못했어요.', 'warn');
    return false;
  }
}

/** '연결 확인' 버튼 — GET /api/ha/health로 실제 연결을 확인하고, 되면 기기 목록을 새로 읽는다. */
async function checkHAHealth({ quiet = false } = {}) {
  if (state.backend !== 'live') {
    if (!quiet) toast('백엔드에 연결되면 Home Assistant를 확인할 수 있어요.', 'warn');
    return false;
  }
  try {
    const res = await request('GET', CONFIG.endpoints.haHealth, null, 10000);
    const body = (res && res.data) || {};
    if (!res || !res.ok) throw new Error(body.message || `HTTP ${res && res.status}`);
    state.ha = {
      ...state.ha,
      known: true,
      configured: Boolean(body.configured),
      reachable: Boolean(body.reachable),
      message: body.ok ? '' : (body.message || ''),
      health: body,
      error: body.ok ? '' : state.ha.error,
    };
    if (body.configured && body.reachable) {
      await loadHA({ refresh: true, quiet: true });
      if (!quiet) toast('Home Assistant 연결됨');
      return true;
    }
    renderHA();
    if (!quiet) toast(body.message || (body.configured ? 'Home Assistant에 연결하지 못했어요.' : 'Home Assistant 설정 전이에요.'), body.configured ? 'warn' : undefined);
    return false;
  } catch (error) {
    state.ha = { ...state.ha, known: true, reachable: false, message: 'Home Assistant 연결을 확인하지 못했어요.' };
    renderHA();
    if (!quiet) toast('Home Assistant 연결을 확인하지 못했어요.', 'warn');
    return false;
  }
}

/** HA 제어 — POST /api/ha/control로 보내고 성공하면 카드를 다시 읽는다. 실패는 #ha-error에 남긴다. */
async function haControl(entityId, action, params = {}, label) {
  if (state.backend !== 'live') {
    toast('백엔드에 연결되면 Home Assistant를 제어할 수 있어요.', 'warn');
    return false;
  }
  if (state.ha.busy) return false;
  const device = haDeviceById(entityId);
  const name = (device && device.name) || entityId;
  state.ha = { ...state.ha, busy: true, error: '' };
  renderHA();
  try {
    const res = await request('POST', CONFIG.endpoints.haControl, { entity_id: entityId, action, ...params }, 10000);
    const body = (res && res.data) || {};
    if (!res || !res.ok || body.ok === false) throw new Error(body.message || `HTTP ${res && res.status}`);
    state.ha = { ...state.ha, busy: false, error: '' };
    toast(body.message || `${label || name} 완료`);
    setBubble('done', String(body.message || `${label || name} 완료`), 4200);
    await loadHA({ refresh: true, quiet: true });
    return true;
  } catch (error) {
    const message = (error && error.message) ? error.message : `${label || name} 제어에 실패했어요.`;
    state.ha = { ...state.ha, busy: false, error: message };
    renderHA();
    toast(message, 'warn');
    return false;
  }
}

function haPower(el) {
  const entity = el.dataset.entity;
  const nextOn = el.dataset.on === 'true';
  const device = haDeviceById(entity);
  return haControl(entity, nextOn ? 'turn_on' : 'turn_off', {}, `${(device && device.name) || entity} ${nextOn ? '켜기' : '끄기'}`);
}

function haTemperature(el) {
  const entity = el.dataset.entity;
  const delta = Number(el.dataset.delta) || 0;
  const device = haDeviceById(entity);
  const attrs = haAttrs(device);
  const base = Number.isFinite(Number(attrs.temperature)) ? Number(attrs.temperature) : 22;
  const lo = Math.max(5, Number.isFinite(Number(attrs.min_temp)) ? Number(attrs.min_temp) : 5);
  const hi = Math.min(40, Number.isFinite(Number(attrs.max_temp)) ? Number(attrs.max_temp) : 40);
  const next = Math.round(clamp(base + delta, lo, hi) * 10) / 10;
  return haControl(entity, 'set_temperature', { temperature: next }, `${(device && device.name) || entity} ${next}℃`);
}

function haMode(el) {
  const entity = el.dataset.entity;
  const mode = el.dataset.mode;
  const device = haDeviceById(entity);
  return haControl(entity, 'set_hvac_mode', { hvac_mode: mode }, `${(device && device.name) || entity} ${HA_HVAC_LABELS[mode] || mode}`);
}

function haBrightness(el) {
  const entity = el.dataset.entity;
  const pct = Number(el.dataset.value) || 0;
  const device = haDeviceById(entity);
  return haControl(entity, 'set_brightness', { brightness_pct: pct }, `${(device && device.name) || entity} 밝기 ${pct}%`);
}

function haFanPercentage(el) {
  const entity = el.dataset.entity;
  const pct = Number(el.dataset.value) || 0;
  const device = haDeviceById(entity);
  return haControl(entity, 'set_percentage', { percentage: pct }, `${(device && device.name) || entity} 세기 ${pct}%`);
}

function haVolume(el) {
  const entity = el.dataset.entity;
  const delta = Number(el.dataset.delta) || 0;
  const device = haDeviceById(entity);
  const attrs = haAttrs(device);
  const base = Number.isFinite(Number(attrs.volume_level)) ? Number(attrs.volume_level) : 0.5;
  const next = Math.round(clamp(base + delta, 0, 1) * 100) / 100;
  return haControl(entity, 'volume_set', { volume_level: next }, `${(device && device.name) || entity} 볼륨 ${Math.round(next * 100)}%`);
}

function haMute(el) {
  const entity = el.dataset.entity;
  const next = el.dataset.muted !== 'true';
  const device = haDeviceById(entity);
  return haControl(entity, 'volume_mute', { muted: next }, `${(device && device.name) || entity} ${next ? '음소거' : '음소거 해제'}`);
}

function haMedia(el) {
  const entity = el.dataset.entity;
  const action = el.dataset.action || 'media_play_pause';
  const device = haDeviceById(entity);
  return haControl(entity, action, {}, `${(device && device.name) || entity} 재생 제어`);
}

function haCover(el) {
  const entity = el.dataset.entity;
  const action = el.dataset.action || 'open_cover';
  const device = haDeviceById(entity);
  return haControl(entity, action, {}, `${(device && device.name) || entity} 커버 제어`);
}

/* ---------------------------------------------------------------- 시간 예약(루틴) */

function routineTargetList() {
  return Array.isArray(state.routineTargets) ? state.routineTargets : [];
}

function routineDateStamp(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 고른 기기(route|target) — 예약할 수 있는 기기 목록에서 찾는다. */
function selectedRoutineTarget() {
  const select = $('#routine-device');
  if (!select) return null;
  const list = routineTargetList();
  const value = String(select.value || '') || (list[0] ? `${list[0].route}|${list[0].target}` : '');
  return list.find((item) => `${item.route}|${item.target}` === value) || list[0] || null;
}

function selectedRoutineAction() {
  const target = selectedRoutineTarget();
  const select = $('#routine-action');
  if (!target) return null;
  const actions = Array.isArray(target.actions) ? target.actions : [];
  const value = select ? String(select.value || '') : '';
  return actions.find((item) => item.action === value) || actions[0] || null;
}

/** 기기 선택 목록 — 공식 ThinQ와 ThinQ 앱(링콩) 기기를 묶어 보여 준다. */
function renderRoutineDevices() {
  const select = $('#routine-device');
  if (!select) return;
  const list = routineTargetList();
  if (!list.length) {
    select.innerHTML = '<option value="">기기를 불러오는 중…</option>';
    return;
  }
  const before = select.value;
  const groups = new Map();
  for (const item of list) {
    const key = item.route === 'thinq' ? '공식 ThinQ 기기' : 'ThinQ 앱 기기 (링콩)';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  let html = '';
  for (const [name, items] of groups) {
    html += `<optgroup label="${esc(name)}">`;
    html += items.map((item) => `<option value="${esc(item.route)}|${esc(item.target)}">${esc(item.icon || '🔌')} ${esc(item.label)}</option>`).join('');
    html += '</optgroup>';
  }
  select.innerHTML = html;
  if (before && list.some((item) => `${item.route}|${item.target}` === before)) select.value = before;
  else if (list[0]) select.value = `${list[0].route}|${list[0].target}`;
  renderRoutineActions();
}

/** 고른 기기가 할 수 있는 동작만 보여 준다(가스밸브는 '잠그기'뿐). */
function renderRoutineActions() {
  const select = $('#routine-action');
  const target = selectedRoutineTarget();
  if (!select) return;
  const actions = target && Array.isArray(target.actions) ? target.actions : [];
  const before = select.value;
  select.innerHTML = actions.map((item) => `<option value="${esc(item.action)}">${esc(item.label)}</option>`).join('');
  if (before && actions.some((item) => item.action === before)) select.value = before;
  else if (actions[0]) select.value = actions[0].action;
  syncRoutineForm();
}

/** 반복(날짜·요일)과 동작별 값(온도·모드·바람) 칸을 보이거나 숨긴다. */
function syncRoutineForm() {
  const repeat = $('#routine-repeat');
  const type = repeat ? repeat.value : 'daily';
  const dateField = $('#routine-date-field');
  if (dateField) dateField.hidden = type !== 'once';
  const daysBox = $('#routine-days');
  if (daysBox) daysBox.hidden = type !== 'weekdays';
  const dateInput = $('#routine-date');
  if (dateInput && !dateInput.value) dateInput.value = routineDateStamp();

  const action = selectedRoutineAction();
  const options = action && Array.isArray(action.options) ? action.options : [];
  const showTemp = options.includes('temperature');
  const showMode = options.includes('mode');
  const showWind = options.includes('wind');
  const paramsBox = $('#routine-params');
  if (paramsBox) paramsBox.hidden = !(showTemp || showMode || showWind);
  const tempField = $('#routine-temp-field');
  if (tempField) tempField.hidden = !showTemp;
  const modeField = $('#routine-mode-field');
  if (modeField) modeField.hidden = !showMode;
  const windField = $('#routine-wind-field');
  if (windField) windField.hidden = !showWind;

  routineSyncDays();
}

function routineSyncDays() {
  const box = $('#routine-days');
  if (!box) return;
  for (const button of Array.from(box.querySelectorAll('[data-day]'))) {
    button.setAttribute('aria-pressed', String(state.routineDraftDays.includes(Number(button.dataset.day))));
  }
}

function routineDayToggle(day) {
  const n = Number(day);
  if (!Number.isInteger(n) || n < 0 || n > 6) return;
  const set = new Set(state.routineDraftDays);
  if (set.has(n)) set.delete(n);
  else set.add(n);
  state.routineDraftDays = [...set].sort((a, b) => a - b);
  routineSyncDays();
}

function routineFormPayload() {
  const target = selectedRoutineTarget();
  const action = selectedRoutineAction();
  if (!target || !action) return null;
  const repeatSelect = $('#routine-repeat');
  const type = (repeatSelect && repeatSelect.value) || 'daily';
  const payload = {
    route: target.route,
    target: target.target,
    action: action.action,
    type,
    time: String(($('#routine-time') || {}).value || ''),
  };
  const options = Array.isArray(action.options) ? action.options : [];
  const params = {};
  if (options.includes('temperature')) {
    const raw = String(($('#routine-temp') || {}).value ?? '').trim();
    const temp = Number(raw);
    if (raw !== '' && Number.isFinite(temp)) params.temperature = temp;
  }
  if (options.includes('mode')) {
    const mode = ($('#routine-mode') || {}).value;
    if (mode) params.mode = String(mode);
  }
  if (options.includes('wind')) {
    const wind = ($('#routine-wind') || {}).value;
    if (wind) params.wind = String(wind);
  }
  if (Object.keys(params).length) payload.params = params;
  if (type === 'once') payload.date = String(($('#routine-date') || {}).value || '');
  if (type === 'weekdays') payload.days = state.routineDraftDays.slice();
  const name = String(($('#routine-name') || {}).value || '').trim();
  if (name) payload.name = name;
  return payload;
}

function routineWhenText(value) {
  const at = Date.parse(value || '');
  if (Number.isNaN(at)) return '—';
  const d = new Date(at);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${clockText(d)}`;
}

function routineItemHtml(item) {
  const enabled = item.enabled !== false;
  const params = item.params && typeof item.params === 'object' ? item.params : {};
  const detail = [
    params.temperature !== undefined ? `${params.temperature}도` : '',
    params.mode || '',
    params.wind ? `바람 ${params.wind}` : '',
  ].filter(Boolean).join(' · ');
  const last = item.lastResult
    ? `마지막 실행 ${routineWhenText(item.lastRunAt)} · ${item.lastResult.ok ? '성공' : '실패'}${item.lastResult.message ? ` (${esc(item.lastResult.message)})` : ''}`
    : '아직 실행한 적 없어요';
  return `
  <li class="routine-item" data-id="${esc(item.id)}" data-enabled="${enabled}">
    <div class="routine-main">
      <strong class="routine-when">${esc(item.repeatText || item.time || '')}</strong>
      <span class="routine-what">${esc(item.targetLabel || item.target)} · ${esc(item.actionLabel || item.action)}${detail ? ` (${esc(detail)})` : ''}</span>
      <small class="routine-last">${last}</small>
    </div>
    <div class="routine-item-actions">
      <button class="mini-btn" type="button" data-act="routine:toggle" data-id="${esc(item.id)}" aria-pressed="${enabled}">${enabled ? '일시정지' : '다시 켜기'}</button>
      <button class="mini-btn routine-del" type="button" data-act="routine:delete" data-id="${esc(item.id)}">삭제</button>
    </div>
  </li>`;
}

function nextRoutineText(items) {
  let best = null;
  for (const item of items) {
    if (item.enabled === false) continue;
    const at = Date.parse(item.nextRunAt || '');
    if (Number.isNaN(at)) continue;
    if (best === null || at < best) best = at;
  }
  return best === null ? '없음' : routineWhenText(new Date(best).toISOString());
}

function renderRoutines() {
  const items = Array.isArray(state.routines) ? state.routines : [];
  const badge = $('#routines-badge');
  if (badge) {
    const active = items.filter((item) => item.enabled !== false).length;
    badge.textContent = items.length ? `${active}/${items.length}개 켜짐` : '0개';
    badge.dataset.state = !items.length ? 'off' : active ? 'ok' : 'warn';
  }
  const status = $('#routines-status');
  if (status) {
    if (state.backend === 'demo') status.textContent = '백엔드에 연결되면 예약이 실제로 실행돼요.';
    else if (!items.length) status.textContent = '아직 예약이 없어요. 아래에서 첫 예약을 만들어 보세요.';
    else status.textContent = `예약 ${items.length}개 · 다음 실행 ${nextRoutineText(items)}`;
  }
  const list = $('#routine-list');
  if (!list) return;
  if (!items.length) {
    list.innerHTML = '<li class="routine-empty">아직 예약이 없어요.</li>';
    return;
  }
  list.innerHTML = items.map(routineItemHtml).join('');
}

function applyRoutines(payload) {
  if (!payload || typeof payload !== 'object') return;
  if (Array.isArray(payload.routines)) state.routines = payload.routines;
  if (Array.isArray(payload.targets)) state.routineTargets = payload.targets;
  renderRoutineDevices();
  renderRoutines();
}

async function loadRoutines() {
  if (state.backend !== 'live') {
    renderRoutines();
    return false;
  }
  try {
    const res = await request('GET', CONFIG.endpoints.routines);
    if (res.ok && res.data && res.data.ok) {
      applyRoutines(res.data);
      return true;
    }
  } catch (_) {
    /* 서버가 아직 없으면 조용히 둔다. */
  }
  renderRoutines();
  return false;
}

async function routineAdd() {
  if (state.backend !== 'live') {
    toast('백엔드에 연결되면 예약을 만들 수 있어요.', 'warn');
    return;
  }
  const payload = routineFormPayload();
  if (!payload) {
    toast('예약할 기기와 동작을 먼저 골라 주세요.', 'warn');
    return;
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(payload.time)) {
    toast('시각을 골라 주세요.', 'warn');
    return;
  }
  if (payload.params && payload.params.temperature !== undefined
    && (payload.params.temperature < 16 || payload.params.temperature > 30)) {
    toast('온도는 16~30도 사이로 정해 주세요.', 'warn');
    return;
  }
  if (payload.type === 'weekdays' && (!Array.isArray(payload.days) || !payload.days.length)) {
    toast('요일을 하나 이상 골라 주세요.', 'warn');
    return;
  }
  if (payload.type === 'once' && !payload.date) {
    toast('날짜를 골라 주세요.', 'warn');
    return;
  }
  const res = await request('POST', CONFIG.endpoints.routines, payload);  if (!res.ok || !res.data || !res.data.ok) {
    toast((res.data && res.data.message) || '예약을 만들지 못했어요.', 'warn');
    return;
  }
  applyRoutines(res.data);
  const nameInput = $('#routine-name');
  if (nameInput) nameInput.value = '';
  toast(res.data.message || '예약을 만들었어요.');
}

async function routineToggle(id) {
  const item = (state.routines || []).find((routine) => routine.id === id);
  if (!item) return;
  if (state.backend !== 'live') {
    toast('백엔드에 연결되면 예약을 바꿀 수 있어요.', 'warn');
    return;
  }
  const res = await request('PATCH', `${CONFIG.endpoints.routines}/${encodeURIComponent(id)}`, { enabled: item.enabled === false });
  if (!res.ok || !res.data || !res.data.ok) {
    toast((res.data && res.data.message) || '예약을 바꾸지 못했어요.', 'warn');
    return;
  }
  applyRoutines(res.data);
  toast(res.data.message || '예약을 바꿨어요.');
}

async function routineDelete(id) {
  const item = (state.routines || []).find((routine) => routine.id === id);
  if (state.backend !== 'live') {
    toast('백엔드에 연결되면 예약을 지울 수 있어요.', 'warn');
    return;
  }
  const res = await request('DELETE', `${CONFIG.endpoints.routines}/${encodeURIComponent(id)}`);
  if (!res.ok || !res.data || !res.data.ok) {
    toast((res.data && res.data.message) || '예약을 지우지 못했어요.', 'warn');
    return;
  }
  applyRoutines(res.data);
  toast(item ? `'${item.name}' 예약을 지웠어요.` : '예약을 지웠어요.');
}

function loadTimetreeStatus() {
  if (state.backend !== 'live') {
    renderTimetree();
    return Promise.resolve(false);
  }
  return request('GET', CONFIG.endpoints.timetreeStatus)
    .then((res) => {
      if (res.ok && res.data) {
        state.timetree = res.data;
        renderTimetree();
        renderTodaySource();
        return true;
      }
      return false;
    })
    .catch(() => false);
}

/* ------------------------------------------------------ 대기 화면 데이터 */

function ensureDemoStandby() {
  if (!Array.isArray(state.dday) || !state.dday.length) {
    state.dday = DEMO_DDAY.map((item, index) => ({
      id: `demo_dday_${index + 1}`,
      title: item.title,
      date: item.date || isoDateLocal(new Date(Date.now() + item.daysFromNow * DAY_MS)),
      note: item.note,
      icon: null,
    }));
  }
  if (!Array.isArray(state.events) || !state.events.length) {
    state.events = DEMO_EVENTS.map((item, index) => ({
      id: `demo_evt_${index + 1}`,
      date: isoDateLocal(new Date(Date.now() + (item.daysFromNow || 0) * DAY_MS)),
      time: item.time || null,
      title: item.title,
      note: null,
      icon: null,
    }));
  }
}

function applyStandby(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (Array.isArray(payload.dday)) state.dday = payload.dday;
  if (payload.schedule && Array.isArray(payload.schedule.events)) {
    state.events = payload.schedule.events;
    state.standbyDate = payload.schedule.date || null;
    state.upcomingEvents = Array.isArray(payload.schedule.upcomingEvents) ? payload.schedule.upcomingEvents : [];
  } else if (Array.isArray(payload.events)) {
    state.events = payload.events;
    if (Array.isArray(payload.upcomingEvents)) state.upcomingEvents = payload.upcomingEvents;
  }
  // /api/status처럼 이번 주 목록을 바깥에 한 번 더 주는 응답도 받는다.
  if (Array.isArray(payload.upcomingEvents)) state.upcomingEvents = payload.upcomingEvents;
  if (Array.isArray(payload.photos)) state.photos = payload.photos;
  if (payload.weather && typeof payload.weather === 'object') applyWeather(payload.weather);
  if (payload.timetree && typeof payload.timetree === 'object') state.timetree = payload.timetree;
  if (payload.slideshow && Number(payload.slideshow.intervalSec) > 0) state.slideshowSec = Number(payload.slideshow.intervalSec);
  state.standbyLoadedAt = Date.now();
  renderStandby();
  startFrameRotation();
  return true;
}

async function loadStandby() {
  if (state.backend === 'live') {
    try {
      const res = await request('GET', CONFIG.endpoints.standby);
      if (res.ok && res.data) {
        applyStandby(res.data);
        return true;
      }
    } catch (_) {
      /* 데모 값 유지 */
    }
  }
  ensureDemoStandby();
  renderStandby();
  return false;
}

async function saveDdayRemote(payload, id = null) {
  const path = id ? `${CONFIG.endpoints.dday}/${encodeURIComponent(id)}` : CONFIG.endpoints.dday;
  const res = await request('POST', path, payload);
  const body = res.data || {};
  if (!res.ok || body.ok === false) return { ok: false, message: body.message || 'D-day를 저장하지 못했어요.' };
  if (Array.isArray(body.items)) state.dday = body.items;
  return { ok: true, message: body.message || 'D-day를 저장했어요.' };
}

async function saveDday(payload, id = null) {
  try {
    if (state.backend === 'live') {
      const result = await saveDdayRemote(payload, id);
      if (!result.ok) {
        toast(result.message, 'warn');
        return null;
      }
      renderDday();
      toast(result.message);
      return result;
    }
    if (id) {
      state.dday = state.dday.map((item) => (item.id === id ? { ...item, ...payload, updatedAt: new Date().toISOString() } : item));
    } else {
      state.dday = state.dday.concat([{ id: `demo_dday_${Date.now()}`, ...payload, createdAt: new Date().toISOString() }]);
    }
    renderDday();
    toast(id ? 'D-day를 고쳤어요 · 데모' : 'D-day를 담았어요 · 데모');
    return { ok: true };
  } catch (_) {
    toast('D-day를 저장하지 못했어요. 연결을 확인해 주세요.', 'warn');
    return null;
  }
}

async function removeDdayItem(id) {
  if (!id) return;
  try {
    if (state.backend === 'live') {
      const res = await request('POST', `${CONFIG.endpoints.dday}/${encodeURIComponent(id)}/delete`);
      const body = res.data || {};
      if (!res.ok || body.ok === false) {
        toast(body.message || 'D-day를 지우지 못했어요.', 'warn');
        return;
      }
      if (Array.isArray(body.items)) state.dday = body.items;
    } else {
      state.dday = state.dday.filter((item) => item.id !== id);
    }
    renderDday();
    toast('D-day를 지웠어요');
  } catch (_) {
    toast('D-day를 지우지 못했어요. 연결을 확인해 주세요.', 'warn');
  }
}

async function saveEvent(payload, id = null) {
  try {
    if (state.backend === 'live') {
      const path = id ? `${CONFIG.endpoints.schedule}/${encodeURIComponent(id)}` : CONFIG.endpoints.schedule;
      const res = await request('POST', path, payload);
      const body = res.data || {};
      if (!res.ok || body.ok === false) {
        toast(body.message || '일정을 저장하지 못했어요.', 'warn');
        return null;
      }
      if (Array.isArray(body.events)) {
        state.events = body.events;
        state.standbyDate = body.date || state.standbyDate;
      }
      if (Array.isArray(body.upcomingEvents)) state.upcomingEvents = body.upcomingEvents;
      renderSchedule();
      renderStandbyTimers(Date.now(), { rebuild: true });
      toast(body.message || '일정을 저장했어요');
      if (body.warning) toast(body.warning, 'warn');
      return body;
    }
    if (id) {
      state.events = state.events.map((item) => (item.id === id ? { ...item, ...payload, updatedAt: new Date().toISOString() } : item));
    } else {
      state.events = state.events.concat([{ id: `demo_evt_${Date.now()}`, date: isoDateLocal(new Date()), ...payload, createdAt: new Date().toISOString() }]);
    }
    state.upcomingEvents = [];
    renderSchedule();
    toast(id ? '일정을 고쳤어요 · 데모' : '일정을 담았어요 · 데모');
    return { ok: true };
  } catch (_) {
    toast('일정을 저장하지 못했어요. 연결을 확인해 주세요.', 'warn');
    return null;
  }
}

async function removeEventItem(id) {
  if (!id) return;
  try {
    if (state.backend === 'live') {
      const res = await request('POST', `${CONFIG.endpoints.schedule}/${encodeURIComponent(id)}/delete`);
      const body = res.data || {};
      if (!res.ok || body.ok === false) {
        toast(body.message || '일정을 지우지 못했어요.', 'warn');
        return;
      }
      if (Array.isArray(body.events)) state.events = body.events;
      if (Array.isArray(body.upcomingEvents)) state.upcomingEvents = body.upcomingEvents;
    } else {
      state.events = state.events.filter((item) => item.id !== id);
      state.upcomingEvents = [];
    }
    renderSchedule();
    toast('일정을 지웠어요');
  } catch (_) {
    toast('일정을 지우지 못했어요. 연결을 확인해 주세요.', 'warn');
  }
}

/* ------------------------------------------------------------- 입력 시트 */

function openStandbyForm(kind, id = null) {
  const sheet = $('#standby-sheet');
  if (!sheet) return undefined;
  const isDday = kind === 'dday';
  // 오늘치뿐 아니라 이번 주(앞으로 7일) 목록에 있는 일정도 고칠 수 있어야 한다.
  const source = isDday ? state.dday : knownWeekEvents();
  const item = id ? (Array.isArray(source) ? source.find((entry) => entry.id === id) : null) : null;
  if (item && item.source === 'timetree') {
    toast('타임트리에서 가져온 일정이에요. 타임트리 앱에서 고쳐 주세요.', 'warn');
    return undefined;
  }
  standbyForm = { kind: isDday ? 'dday' : 'event', id: item ? item.id : null };

  const title = $('#standby-sheet-title');
  if (title) title.textContent = `${isDday ? 'D-day' : '일정'} ${item ? '수정' : '추가'}`;
  const hint = $('#standby-sheet-hint');
  if (hint) {
    const tt = timetreeView();
    const willPush = Boolean(tt && tt.enabled && tt.write && tt.write.ready);
    hint.textContent = isDday
      ? '다가오는 날을 담아 두면 대기 화면에 보여요.'
      : willPush
        ? '오늘 일정 카드에 바로 보이고, 타임트리에도 종일 일정으로 올라가요.'
        : '오늘 일정 카드에 바로 보여요.';
  }

  const titleInput = $('#standby-form-title');
  if (titleInput) titleInput.value = item ? String(item.title || '') : '';
  const dateInput = $('#standby-form-date');
  if (dateInput) dateInput.value = item && item.date ? String(item.date) : isoDateLocal(new Date());
  const timeField = $('#standby-form-time-field');
  if (timeField) timeField.hidden = isDday;
  const timeInput = $('#standby-form-time');
  if (timeInput) timeInput.value = item && item.time ? String(item.time) : '';
  const noteInput = $('#standby-form-note');
  if (noteInput) noteInput.value = item && item.note ? String(item.note) : '';
  const del = $('#standby-form-delete');
  if (del) del.hidden = !item;

  sheet.hidden = false;
  if (document.body && document.body.classList) document.body.classList.add('sheet-open');
  return undefined;
}

function closeStandbyForm() {
  const sheet = $('#standby-sheet');
  if (sheet) sheet.hidden = true;
  if (document.body && document.body.classList) document.body.classList.remove('sheet-open');
  standbyForm = { kind: null, id: null };
}

async function submitStandbyForm() {
  const kind = standbyForm.kind;
  const id = standbyForm.id;
  if (!kind) return;
  const titleInput = $('#standby-form-title');
  const dateInput = $('#standby-form-date');
  const timeInput = $('#standby-form-time');
  const noteInput = $('#standby-form-note');
  const title = String(titleInput && titleInput.value ? titleInput.value : '').trim();
  const date = String(dateInput && dateInput.value ? dateInput.value : '').trim();
  const time = String(timeInput && timeInput.value ? timeInput.value : '').trim();
  const note = String(noteInput && noteInput.value ? noteInput.value : '').trim();

  if (!title) {
    toast('이름을 넣어 주세요', 'warn');
    return;
  }
  if (!date) {
    toast('날짜를 골라 주세요', 'warn');
    return;
  }

  closeStandbyForm();
  if (kind === 'dday') {
    await saveDday({ title, date, note: note || null }, id);
    return;
  }
  await saveEvent({ title, date, time: time || null, note: note || null }, id);
}

async function deleteStandbyFormItem() {
  const kind = standbyForm.kind;
  const id = standbyForm.id;
  if (!kind || !id) return;
  closeStandbyForm();
  if (kind === 'dday') await removeDdayItem(id);
  else await removeEventItem(id);
}

function initStandbyForm() {
  const sheet = $('#standby-sheet');
  if (!sheet) return;
  $('#standby-form-cancel')?.addEventListener('click', closeStandbyForm);
  $('#standby-sheet-close')?.addEventListener('click', closeStandbyForm);
  $('#standby-form-save')?.addEventListener('click', () => { submitStandbyForm(); });
  $('#standby-form-delete')?.addEventListener('click', () => { deleteStandbyFormItem(); });
  sheet.addEventListener('click', (event) => {
    if (event.target === sheet) closeStandbyForm();
  });
}

/* ------------------------------------------------------------- 사진 올리기 */

function pickFrameFile() {
  const input = $('#frame-file');
  if (!input || typeof input.click !== 'function') {
    toast('이 화면에서는 사진 고르기를 열 수 없어요', 'warn');
    return undefined;
  }
  input.click();
  return undefined;
}

/** 큰 사진은 화면에서 줄여 올린다(태블릿 사진은 몇 MB가 넘는다). */
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    try {
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') throw new Error('no canvas');
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') throw new Error('no object url');
      if (typeof Image !== 'function') throw new Error('no image');
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        try {
          const width = Number(image.naturalWidth || image.width) || 0;
          const height = Number(image.naturalHeight || image.height) || 0;
          const edge = Math.max(width, height);
          const scale = edge > 0 ? Math.min(1, CONFIG.frameShrinkEdge / edge) : 1;
          if (scale >= 1 && Number(file.size) <= CONFIG.frameMaxBytes * 0.7) {
            URL.revokeObjectURL(url);
            resolve(file);
            return;
          }
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(height * scale));
          const ctx = canvas.getContext ? canvas.getContext('2d') : null;
          if (!ctx || typeof canvas.toBlob !== 'function') throw new Error('no canvas context');
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((blob) => {
            URL.revokeObjectURL(url);
            if (blob) resolve(blob);
            else reject(new Error('no blob'));
          }, 'image/jpeg', 0.82);
        } catch (error) {
          URL.revokeObjectURL(url);
          reject(error);
        }
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('decode failed'));
      };
      image.src = url;
    } catch (error) {
      reject(error);
    }
  });
}

async function uploadPhotoFile(file) {
  if (!file) return null;
  const type = String(file.type || '').toLowerCase();
  const name = String(file.name || '');
  if (type && !/^image\//.test(type)) {
    toast('사진 파일만 올릴 수 있어요', 'warn');
    return null;
  }
  if (Number(file.size) > CONFIG.frameMaxBytes * 6) {
    toast(`사진이 너무 커요. ${Math.round(CONFIG.frameMaxBytes / (1024 * 1024))}MB 이하 사진을 골라 주세요`, 'warn');
    return null;
  }

  let blob = file;
  try {
    blob = await shrinkPhoto(file);
  } catch (_) {
    blob = file;
  }

  // 화면에서 열지 못한 사진(아이폰 HEIC 등)은 서버도 받지 못한다 — 무엇을 하면 되는지 알려 준다.
  const outType = String(blob && blob.type || '').toLowerCase();
  if (outType && !['image/jpeg', 'image/png', 'image/webp'].includes(outType)) {
    const heic = /^image\/hei[cf]/.test(outType) || /^image\/hei[cf]/.test(type) || /\.(heic|heif)$/i.test(name);
    toast(heic
      ? '아이폰 HEIC 사진은 이 화면에서 열 수 없어요. 사진 앱에서 JPG로 저장(공유 → 사진 복사)한 뒤 올려 주세요'
      : 'JPG · PNG · WebP 사진만 올릴 수 있어요', 'warn');
    return null;
  }

  if (state.backend !== 'live') {
    const url = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : '';
    const photo = { id: `demo_photo_${Date.now()}`, name: file.name || '사진', visible: true, src: url, local: true };
    state.photos = state.photos.concat([photo]);
    state.frameIndex = Math.max(0, framePhotos().length - 1);
    renderFrame();
    renderFrameManage();
    toast('데모 모드에서는 이 화면에서만 보여요');
    return photo;
  }

  if (Number(blob.size) > CONFIG.frameMaxBytes) {
    toast(`사진이 너무 커요. (최대 ${Math.round(CONFIG.frameMaxBytes / (1024 * 1024))}MB)`, 'warn');
    return null;
  }

  try {
    const query = file.name ? `?name=${encodeURIComponent(String(file.name).slice(0, 80))}` : '';
    const upload = () => fetch(CONFIG.apiBase + CONFIG.endpoints.photos + query, {
      method: 'POST',
      headers: apiKeyHeaders({ 'Content-Type': blob.type || 'image/jpeg' }),
      body: blob,
      cache: 'no-store',
    });
    let res = await upload();
    if (res.status === 401 && askApiKey()) res = await upload();
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || body.ok === false) {
      toast((body && body.message) || '사진을 올리지 못했어요', 'warn');
      return null;
    }
    if (Array.isArray(body.photos)) state.photos = body.photos;
    const uploadedId = body.photo && body.photo.id;
    const index = framePhotos().findIndex((photo) => photo.id === uploadedId);
    state.frameIndex = index >= 0 ? index : 0;
    renderFrame();
    renderFrameManage();
    startFrameRotation();
    toast(body.message || '사진을 올렸어요');
    return body.photo || null;
  } catch (_) {
    toast('사진을 올리지 못했어요. 연결을 확인해 주세요.', 'warn');
    return null;
  }
}

async function removePhoto(id) {
  if (!id) return;
  try {
    if (state.backend === 'live') {
      const res = await request('DELETE', `${CONFIG.endpoints.photos}/${encodeURIComponent(id)}`);
      const body = res.data || {};
      if (!res.ok || body.ok === false) {
        toast(body.message || '사진을 지우지 못했어요.', 'warn');
        return;
      }
      state.photos = Array.isArray(body.photos) ? body.photos : state.photos.filter((photo) => photo.id !== id);
    } else {
      state.photos = state.photos.filter((photo) => photo.id !== id);
    }
    state.frameIndex = 0;
    renderFrame();
    renderFrameManage();
    startFrameRotation();
    toast('사진을 지웠어요');
  } catch (_) {
    toast('사진을 지우지 못했어요. 연결을 확인해 주세요.', 'warn');
  }
}

async function setPhotoVisible(id, visible) {
  if (!id) return;
  try {
    if (state.backend === 'live') {
      const res = await request('POST', `${CONFIG.endpoints.photos}/${encodeURIComponent(id)}`, { visible });
      const body = res.data || {};
      if (!res.ok || body.ok === false) {
        toast(body.message || '사진을 바꾸지 못했어요.', 'warn');
        return;
      }
      state.photos = Array.isArray(body.photos) ? body.photos : state.photos.map((photo) => (photo.id === id ? { ...photo, visible } : photo));
    } else {
      state.photos = state.photos.map((photo) => (photo.id === id ? { ...photo, visible } : photo));
    }
    renderFrame();
    renderFrameManage();
    startFrameRotation();
  } catch (_) {
    toast('사진을 바꾸지 못했어요. 연결을 확인해 주세요.', 'warn');
  }
}

/* --------------------------------------------- 화면 복귀(사파리 백그라운드) */

/**
 * 탭/화면이 다시 보이면 서버 상태로 즉시 맞춘다.
 * Safari는 백그라운드에서 setInterval을 멈추고 Date도 늦게 깨우므로,
 * 화면 틱을 믿지 않고 저장된 시작·마지막 기록 시각에서 다시 계산한다.
 */
async function resumeSync() {
  const now = Date.now();
  // 화면·네트워크가 돌아오면 못 읽었던 사진을 다시 시도한다(잠깐 끊겨서 실패한 경우).
  brokenFrameSrcs.clear();
  updateStandbyClock(new Date(now));
  updateTimerTiles();
  syncAlertState(localAlerts(now));
  renderStandby(now);
  if (state.panel === 'control') scheduleIdleReturn();
  startFrameRotation();
  const live = await detectBackend();
  if (!live) {
    ensureDemoStandby();
    renderStandby();
  }
  await loadOffice();
  setStandbyBubble();
}

/* ---------------------------------------------------------------- 음성/명령 */

function runTimerIntent(intent) {
  const now = Date.now();
  const t = intent.id ? state.timers[intent.id] : null;

  if (intent.action === 'undo') return undoTimerNow(intent.id || 'all');

  if (intent.action === 'status' || !t) {
    const parts = timerList().map((x) => {
      const due = timerDueMs(x, now);
      if (x.running) return `${x.short} ${fmtSpan(timerElapsedMs(x, now), 'floor')}째`;
      if (due !== null && due > 0) return `${x.short} ${fmtSpan(due, 'ceil')} 뒤`;
      if (due !== null) return `${x.short} ${fmtSpan(-due, 'floor')} 지남`;
      return `${x.short} 기록 없음`;
    });
    const line = parts.join(' · ');
    toast(line);
    setBubble('done', line, 6500);
    TTS.speak(parts.slice(0, 2).join('. '));
    return undefined;
  }

  if (intent.action === 'log') return timerAction(intent.id, 'log', {
    amountMl: intent.amount ?? null,
    mode: intent.mode || null,
    side: intent.side || null,
    diaper: intent.diaper || null,
    note: null,
  });
  if (intent.action === 'start' || intent.action === 'pause' || intent.action === 'reset') {
    return timerAction(intent.id, intent.action, {});
  }
  return undefined;
}

const TIMER_WORDS = [
  { id: 'feeding', re: /수유|분유|모유|젖병|우유|부뉴|분뉴/ },
  { id: 'sleep', re: /낮잠|밤잠|수면|잠들|잠잤|잤어|잤|재웠|재워|깼|깨서|수연/ },
  { id: 'diaper', re: /기저귀|기저기|응가|응아|오줌|소변|대변/ },
  { id: 'bath', re: /목욕|모욕/ },
  { id: 'solid', re: /이유식|유축|유측/ },
];

function parseCommand(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const t = text.replace(/\s+/g, ' ');
  const numAfter = (re) => {
    const m = t.match(re);
    return m ? Number(m[1]) : null;
  };

  // 육아 타이머 — 데모 모드에서도 말로 시작·기록·조회가 되게 합니다.
  if (/(?:취소|되돌려)/.test(t) && /(?:방금|마지막|거)/.test(t)) return { type: 'timer', action: 'undo', id: null };
  const timerWord = TIMER_WORDS.find((word) => word.re.test(t));
  if (timerWord) {
    if (/리셋|초기화|지워/.test(t)) return { type: 'timer', action: 'reset', id: timerWord.id };
    if (/멈|정지|중지|일시/.test(t)) return { type: 'timer', action: 'pause', id: timerWord.id };
    const amount = numAfter(/(\d{1,3})\s*(?:ml|미리|밀리리터)/i);
    if (/먹였|먹어|먹음|갔|갈았|했어|기록|마쳤|마셨|잤|잔|잠들|잠잤|깼/.test(t)) {
      const mode = /유축/.test(t) ? 'pumped' : /분유/.test(t) ? 'formula' : /모유/.test(t) ? 'breast' : null;
      const side = /왼쪽/.test(t) ? 'left' : /오른쪽/.test(t) ? 'right' : null;
      const diaper = /둘\s*다/.test(t) ? 'both' : /대변|응가/.test(t) ? 'poop' : /소변|쉬|오줌/.test(t) ? 'pee' : null;
      return { type: 'timer', action: 'log', id: timerWord.id, amount, mode, side, diaper };
    }
    if (/시작|재워|재웠|돌려|켜/.test(t)) return { type: 'timer', action: 'start', id: timerWord.id };
    if (/상태|알려|언제|남았|얼마/.test(t)) return { type: 'timer', action: 'status', id: timerWord.id };
    return { type: 'timer', action: 'status', id: timerWord.id };
  }
  if (/타이머|육아/.test(t) && /상태|알려|요약/.test(t)) return { type: 'timer', action: 'status', id: null };

  const agent = AGENTS.find((a) => t.includes(a.match));

  if (agent) {
    return { type: 'agent', agent: agent.id, mode: /상태|확인/.test(t) ? 'status' : 'call' };
  }

  if (/(거실|안방|현관|외출|차량)\s*모드/.test(t) || /^(거실|안방|현관|외출|차량)$/.test(t)) {
    const m = t.match(/(거실|안방|현관|외출|차량)/);
    const map = { 거실: 'living', 안방: 'bedroom', 현관: 'entry', 외출: 'away', 차량: 'car' };
    return { type: 'scene', scene: map[m[1]] };
  }

  if (/현대차|차량|자동차|시동|공조|문\s*(잠|열)/.test(t)) {
    if (/시동/.test(t) && /(꺼|끄|오프|정지)/.test(t)) return { type: 'car', action: 'engine-off' };
    if (/시동/.test(t)) return { type: 'car', action: 'engine-on' };
    if (/문/.test(t) && /(열|풀|해)/.test(t)) return { type: 'car', action: 'unlock' };
    if (/문/.test(t)) return { type: 'car', action: 'lock' };
    if (/공조|에어컨|히터|온도/.test(t)) {
      return { type: 'car', action: 'climate', temp: numAfter(/공조\s*(\d{2})\s*도/) ?? numAfter(/(\d{2})\s*도/) };
    }
    return { type: 'car', action: 'status' };
  }

  if (/\bpc\b|컴퓨터|데스크톱/i.test(t)) {
    return { type: 'pc' };
  }

  if (/tv|티비|텔레비전|텔레비/i.test(t)) {
    if (/(꺼|끄|오프)/.test(t)) return { type: 'tv', action: 'off' };
    if (/(켜|온)/.test(t)) return { type: 'tv', action: 'on' };
    if (/음소거|무음/.test(t)) return { type: 'tv', action: 'mute' };
    const v = numAfter(/볼륨\s*(\d{1,3})/) ?? numAfter(/(\d{1,3})\s*(?:으로|로)?\s*(?:볼륨|소리)/);
    if (/볼륨|소리/.test(t) || v !== null) {
      if (v !== null) return { type: 'tv', action: 'volume', value: v };
      if (/(올려|크게|높)/.test(t)) return { type: 'tv', action: 'volume-up' };
      if (/(줄여|작게|낮)/.test(t)) return { type: 'tv', action: 'volume-down' };
    }
    if (/hdmi/i.test(t)) {
      const n = t.match(/hdmi\s*(\d)/i);
      return { type: 'tv', action: 'input', value: n ? `HDMI ${n[1]}` : 'HDMI 1' };
    }
    if (/넷플릭스/.test(t)) return { type: 'tv', action: 'input', value: 'Netflix' };
    if (/유튜브/.test(t)) return { type: 'tv', action: 'input', value: 'YouTube' };
    return { type: 'tv', action: 'toggle' };
  }

  if (/조명|불|전등|밝기/.test(t)) {
    if (/(꺼|끄|오프|어둡게)/.test(t)) return { type: 'light', action: 'off' };
    const p = numAfter(/(\d{1,3})\s*(?:%|퍼센트|프로)/) ?? numAfter(/밝기\s*(\d{1,3})/);
    if (p !== null) return { type: 'light', action: 'level', value: p };
    if (/(켜|온|밝게)/.test(t)) return { type: 'light', action: 'on' };
    return { type: 'light', action: 'toggle' };
  }

  if (/에어컨|에어콘|냉방|제습|송풍/.test(t)) {
    if (/(꺼|끄|오프)/.test(t)) return { type: 'ac', action: 'off' };
    const temp = numAfter(/(\d{2})\s*도/);
    if (temp !== null) return { type: 'ac', action: 'temp', value: temp };
    if (/제습/.test(t)) return { type: 'ac', action: 'mode', value: '제습' };
    if (/송풍/.test(t)) return { type: 'ac', action: 'mode', value: '송풍' };
    if (/자동/.test(t)) return { type: 'ac', action: 'mode', value: '자동' };
    if (/켜|온/.test(t)) return { type: 'ac', action: 'on' };
    return { type: 'ac', action: 'toggle' };
  }

  if (/세탁/.test(t)) {
    if (/(멈|정지|중지|일시)/.test(t)) return { type: 'washer', action: 'stop' };
    return { type: 'washer', action: 'start' };
  }

  return { type: 'unknown' };
}

async function runText(raw) {
  const intent = parseCommand(raw);
  if (!intent || intent.type === 'unknown') {
    setBubble('error', '잘 못 알아들었어요. "분유 타이머 시작해"나 "거실 조명 켜줘"처럼 말해 주세요.');
    toast('명령을 이해하지 못했어요. 예: "기저귀 갈았어" · "TV 볼륨 20"', 'warn');
    return;
  }

  switch (intent.type) {
    case 'timer':
      return runTimerIntent(intent);
    case 'light':
      if (intent.action === 'off') return setBrightness(0);
      if (intent.action === 'on') {
        if (state.light.on) { toast('조명은 이미 켜져 있어요'); return undefined; }
        return setLightOnFixed(70);
      }
      if (intent.action === 'level') return setBrightness(intent.value);
      return toggleLight();
    case 'tv':
      // 가상 상태로 "이미 켜져/꺼져 있어요"라고 막지 않는다 — HA가 없으면 서버가
      // 링콩 릴레이로 LG ThinQ 앱에 보내고, 실제 상태는 결과가 알려 준다.
      if (intent.action === 'on') return setTvPower(true);
      if (intent.action === 'off') return setTvPower(false);
      if (intent.action === 'toggle') return toggleTv();
      if (intent.action === 'mute') return toggleMute();
      if (intent.action === 'volume-up') return changeVolume(2);
      if (intent.action === 'volume-down') return changeVolume(-2);
      if (intent.action === 'volume') {
        state.tv.volume = clamp(intent.value, 0, 100);
        state.tv.muted = false;
        syncTv();
        return sendVolume(`TV 볼륨 ${state.tv.volume}`);
      }
      if (intent.action === 'input') return selectInput(intent.value);
      return undefined;
    case 'ac':
      if (intent.action === 'off') { if (state.ac.on) return toggleAc(); toast('에어컨은 이미 꺼져 있어요'); return; }
      if (intent.action === 'on') { if (!state.ac.on) { state.ac.on = true; syncAc(); return dispatch({ route: 'thinq', target: CONFIG.targets.ac, action: 'turn_on', params: { temperature: state.ac.temp, mode: state.ac.mode } }, '에어컨 켜기'); } toast('에어컨은 이미 켜져 있어요'); return; }
      if (intent.action === 'toggle') return toggleAc();
      if (intent.action === 'temp') {
        const wasOff = !state.ac.on;
        state.ac.on = true;
        state.ac.temp = clamp(intent.value, 16, 30);
        syncAc();
        return dispatch({ route: 'thinq', target: CONFIG.targets.ac, action: 'turn_on', params: { temperature: state.ac.temp, mode: state.ac.mode } }, wasOff ? `에어컨 ${state.ac.temp}도로 켜기` : `에어컨 ${state.ac.temp}도`);
      }
      if (intent.action === 'mode') return setAcMode(intent.value);
      return undefined;
    case 'washer':
      if (intent.action === 'stop') return stopWasher();
      return startWasher();
    case 'pc':
      if (state.pc.status === 'off') return wakePc();
      toast(state.pc.status === 'online' ? 'PC는 이미 켜져 있어요' : 'PC를 깨우는 중이에요');
      return undefined;
    case 'car':
      if (intent.action === 'engine-on') { if (state.car.engine) { toast('이미 시동이 걸려 있어요'); return; } return toggleCarEngine(); }
      if (intent.action === 'engine-off') { if (!state.car.engine) { toast('시동이 꺼져 있어요'); return; } return toggleCarEngine(); }
      if (intent.action === 'lock') { if (state.car.locked) { toast('이미 잠겨 있어요'); return; } return toggleCarLock(); }
      if (intent.action === 'unlock') { if (!state.car.locked) { toast('이미 열려 있어요'); return; } return toggleCarLock(); }
      if (intent.action === 'climate') {
        if (Number.isFinite(intent.temp)) state.car.temp = clamp(intent.temp, 16, 30);
        state.car.climate = true;
        syncCar();
        return dispatch({ route: 'agent', agent: 'hyundai', target: CONFIG.targets.car, action: 'climate_on', params: { temperature: state.car.temp } }, `차량 공조 ${state.car.temp}°`);
      }
      if (intent.action === 'status') {
        toast(`차량 · ${state.car.engine ? '시동 중' : '주차 중'} · ${state.car.locked ? '문 잠김' : '문 열림'} · 공조 ${state.car.climate ? '켜짐' : '꺼짐'}`);
        setBubble('done', `차량은 ${state.car.engine ? '시동이 걸려 있고' : '주차 중이고'}, 문은 ${state.car.locked ? '잠겨 있어요' : '열려 있어요'}.`);
        return undefined;
      }
      return undefined;
    case 'agent':
      return callAgent(intent.agent, intent.mode);
    case 'scene':
      return applyScene(intent.scene);
    default:
      return undefined;
  }
}

async function setLightOnFixed(pct) {
  state.light.on = true;
  state.light.brightness = clamp(pct, 0, 100);
  syncLight();
  return dispatch({ route: 'ha', target: CONFIG.targets.light, action: 'turn_on', params: { brightness_pct: state.light.brightness } }, '거실 조명 켜기');
}

/* ---------------------------------------------------------------- 음성 인식 */

/* 몬치치 TTS — 짧은 안내를 한국어로 읽어 준다.
 *
 * 1) 서버(/api/tts)가 만든 자연스러운 신경망 음성(MP3)을 먼저 재생하고,
 * 2) 통신이 막히거나 서버가 503을 주면 브라우저 speechSynthesis로 조용히 내려간다.
 * 목소리 선택과 음소거 토글은 localStorage에 기억한다. */
const TTS = (() => {
  const hasSynth = typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
  /** 서버가 지원하는 목소리 — index.html 선택 칸과 같은 값. */
  const EDGE_VOICES = ['ko-KR-SunHiNeural', 'ko-KR-InJoonNeural'];
  const VOICE_LABELS = { 'ko-KR-SunHiNeural': '선희(여성)', 'ko-KR-InJoonNeural': '인준(남성)', browser: '브라우저 기본' };
  const DEFAULT_VOICE = 'ko-KR-SunHiNeural';
  /** 한 번에 보낼 글자 수 — 서버 상한(300자)보다 조금 짧게. */
  const MAX_CHARS = 300;
  // iPad·아이패드에서 첫 터치에 오디오를 열어 두기 위한 20ms 무음 WAV.
  const SILENT_WAV = 'data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YaAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA';

  let audioEl = null;
  if (typeof Audio !== 'undefined') {
    try { audioEl = new Audio(); } catch (_) { audioEl = null; }
  }
  const supported = hasSynth || Boolean(audioEl);

  let muted = false;
  try { muted = localStorage.getItem('homehub.tts') === 'off'; } catch (_) { /* 저장소 없음 */ }
  let voice = normalizeVoice((() => { try { return localStorage.getItem('homehub.ttsVoice'); } catch (_) { return null; } })());
  let browserVoice = null;
  /** 연속 말하기에서 앞 재생을 끊었는지 구분하려고 매번 올린다. */
  let token = 0;
  let unlocked = false;
  /** 지금 실제로 소리를 내고 있는지 — 상시 호출이 내 목소리를 다시 듣지 않게 알린다. */
  let speakingActive = false;
  const speakingListeners = new Set();

  function normalizeVoice(value) {
    const name = String(value == null ? '' : value).trim();
    if (name === 'browser') return 'browser';
    return EDGE_VOICES.includes(name) ? name : DEFAULT_VOICE;
  }

  function pickVoice() {
    if (!hasSynth) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    const korean = (v) => /^ko([-_]KR)?$/i.test(v.lang || '');
    return voices.find((v) => korean(v) && /Yuna|Sora|Google|Samsung|Natural|Neural|Premium|Korean/i.test(v.name || ''))
      || voices.find(korean)
      || null;
  }
  function refresh() { browserVoice = pickVoice(); }
  if (hasSynth) {
    refresh();
    try { window.speechSynthesis.addEventListener('voiceschanged', refresh); } catch (_) { /* noop */ }
  }

  function markSpeaking(on) {
    const card = document.querySelector('.mascot-card');
    if (card) card.classList[on ? 'add' : 'remove']('is-speaking');
    // play()가 앞 소리를 끊을 때 오는 false는 알리지 않는다(실제 발화가 시작되기 전).
    if (on === speakingActive) return;
    speakingActive = on;
    for (const fn of speakingListeners) {
      try { fn(on); } catch (_) { /* 구독자 오류는 음성 안내를 막지 않는다 */ }
    }
  }

  function stopSpeech() {
    if (!hasSynth) return;
    try { window.speechSynthesis.cancel(); } catch (_) { /* noop */ }
  }

  function stopAudio() {
    if (!audioEl) return;
    audioEl.onplaying = null;
    audioEl.onended = null;
    audioEl.onerror = null;
    try { audioEl.pause(); } catch (_) { /* noop */ }
    try {
      if (typeof audioEl.removeAttribute === 'function') audioEl.removeAttribute('src');
      if (typeof audioEl.load === 'function') audioEl.load();
    } catch (_) { /* noop */ }
  }

  /** 지금 나오는 소리를 모두 끊는다(겹쳐 읽지 않게). */
  function stop() {
    token += 1;
    stopAudio();
    stopSpeech();
    markSpeaking(false);
  }

  function speakBrowser(text) {
    if (!hasSynth) return false;
    try {
      stopSpeech();
      const utter = new SpeechSynthesisUtterance(String(text).slice(0, 240));
      utter.lang = 'ko-KR';
      utter.rate = 1.02;
      utter.pitch = 1.04;
      if (!browserVoice) refresh();
      if (browserVoice) utter.voice = browserVoice;
      utter.onstart = () => markSpeaking(true);
      utter.onend = () => markSpeaking(false);
      utter.onerror = () => markSpeaking(false);
      window.speechSynthesis.speak(utter);
      return true;
    } catch (_) {
      return false;
    }
  }

  function serverUrl(text) {
    return `${CONFIG.apiBase}${CONFIG.endpoints.tts}?text=${encodeURIComponent(text.slice(0, MAX_CHARS))}`
      + `&voice=${encodeURIComponent(voice)}`;
  }

  /** 서버 음성 재생. 실패하면(오류·거절·자동재생 차단) 브라우저 음성으로 넘어간다. */
  function speakServer(text, mine) {
    if (!audioEl) return speakBrowser(text);
    let fellBack = false;
    const fallback = () => {
      if (fellBack || mine !== token) return;
      fellBack = true;
      stopAudio();
      markSpeaking(false);
      speakBrowser(text);
    };
    audioEl.onplaying = () => { if (mine === token) markSpeaking(true); };
    audioEl.onended = () => { if (mine === token) markSpeaking(false); };
    audioEl.onerror = fallback;
    try {
      audioEl.src = serverUrl(text);
      const played = audioEl.play();
      if (played && typeof played.catch === 'function') played.catch(fallback);
      return true;
    } catch (_) {
      fallback();
      return false;
    }
  }

  function play(text) {
    const clean = String(text == null ? '' : text).trim();
    if (!clean) return false;
    stop();
    const mine = token;
    if (voice === 'browser' || !audioEl) return speakBrowser(clean);
    return speakServer(clean, mine);
  }

  function speak(text) {
    if (muted) return false;
    return play(text);
  }

  /** 설정의 ‘테스트’ — 음소거와 상관없이 지금 고른 목소리로 한 문장 읽어 준다. */
  function preview() {
    if (!supported) { toast('이 브라우저는 음성 읽기를 지원하지 않아요', 'warn'); return false; }
    if (muted) setMuted(false);
    const ok = play('안녕하세요. 이 목소리로 안내해 드릴게요.');
    if (ok) toast(`${VOICE_LABELS[voice] || voice} 목소리로 읽어 볼게요`);
    return ok;
  }

  function syncButton() {
    const btn = $('#tts-btn');
    if (!btn) return;
    btn.disabled = !supported;
    btn.dataset.muted = String(muted);
    btn.setAttribute('aria-pressed', String(!muted));
    btn.setAttribute('aria-label', muted ? '몬치치 음성 안내 꺼져 있음' : '몬치치 음성 안내 켜져 있음');
    btn.title = muted ? '음성 안내 꺼짐 — 눌러서 켜기' : '음성 안내 켜짐 — 눌러서 끄기';
  }

  /** 제어판의 목소리 선택 칸을 현재 값에 맞춘다. */
  function syncSettings() {
    const select = $('#tts-voice');
    if (select) select.value = voice;
    const hint = $('#tts-voice-state');
    if (hint) {
      hint.textContent = voice === 'browser'
        ? '브라우저 기본 음성으로 읽어요. (서버 음성은 쓰지 않아요)'
        : `${VOICE_LABELS[voice]} 신경망 음성으로 읽어요.`;
    }
    const test = $('#tts-test');
    if (test) test.disabled = !supported;
  }

  function setVoice(next) {
    voice = normalizeVoice(next);
    try { localStorage.setItem('homehub.ttsVoice', voice); } catch (_) { /* noop */ }
    syncSettings();
    return voice;
  }

  function setMuted(next) {
    muted = Boolean(next);
    try { localStorage.setItem('homehub.tts', muted ? 'off' : 'on'); } catch (_) { /* noop */ }
    if (muted) stop();
    syncButton();
  }

  function toggle() {
    if (!supported) { toast('이 브라우저는 음성 읽기를 지원하지 않아요', 'warn'); return; }
    setMuted(!muted);
    toast(muted ? '음성 안내를 껐어요' : '음성 안내를 켰어요');
  }

  /** iOS·iPadOS는 사용자 제스처 뒤에야 소리를 열어 줍니다. 첫 터치에서 미리 깨워 둡니다. */
  function unlock() {
    if (hasSynth) {
      try {
        const utter = new SpeechSynthesisUtterance(' ');
        utter.volume = 0;
        utter.lang = 'ko-KR';
        window.speechSynthesis.speak(utter);
      } catch (_) { /* noop */ }
    }
    if (audioEl && !unlocked) {
      unlocked = true;
      try {
        audioEl.src = SILENT_WAV;
        const played = audioEl.play();
        if (played && typeof played.catch === 'function') played.catch(() => { /* 다음 재생에서 다시 시도 */ });
      } catch (_) { /* noop */ }
    }
  }

  /** 발화 시작/끝을 구독한다(상시 호출의 에코 방지). 해지 함수를 돌려준다. */
  function onSpeaking(fn) {
    if (typeof fn !== 'function') return () => {};
    speakingListeners.add(fn);
    return () => speakingListeners.delete(fn);
  }

  return {
    supported,
    speak,
    play,
    preview,
    stop,
    toggle,
    onSpeaking,
    syncButton,
    syncSettings,
    setVoice,
    unlock,
    get voice() { return voice; },
    get muted() { return muted; },
  };
})();

/** 말·글로 온 명령. 실기기 모드에서는 서버(/api/voice)가 파싱과 실행을 한 번에 맡습니다. */
async function handleText(text) {
  const clean = String(text || '').trim();
  if (!clean) return undefined;
  if (state.backend !== 'live') return runText(clean);
  return sendVoice(clean);
}

async function sendVoice(text) {
  const form = $('#voice-form');
  if (form) form.classList.add('is-busy');
  setBubble('running', '말씀하신 내용을 확인하고 있어요…');

  try {
    const res = await request('POST', CONFIG.endpoints.voice, { text }, CONFIG.voiceTimeoutMs);
    const body = res.data || {};
    if (!res.ok && !body.speech) throw new Error(body.message || `HTTP ${res.status}`);
    applyVoiceResponse(body, { text });
    return body;
  } catch (err) {
    toast('음성 서버에 연결하지 못해 화면에서 처리했어요', 'warn');
    return runText(text);
  } finally {
    if (form) form.classList.remove('is-busy');
  }
}

/**
 * 서버가 돌려준 음성 결과를 화면에 반영한다.
 * `/api/voice`(브라우저 인식 글자)와 `/api/voice-audio`(Gemini 전사)가 같은 모양이라 함께 쓴다.
 */
function applyVoiceResponse(body, { text = '' } = {}) {
  const commands = Array.isArray(body.commands) ? body.commands : [];
  const results = Array.isArray(body.results) ? body.results : [];

  // 링콩 릴레이로 넘어간 명령은 결과가 올 때까지 그 카드를 대기 상태로 잡아 둡니다.
  const pendingItems = [];
  results.forEach((result, index) => {
    if (result && result.pending) pendingItems.push({ id: result.commandId || null, command: commands[index] || null });
  });
  const ignore = new Set(pendingItems.map((p) => pendingKeyForCommand(p.command)).filter(Boolean));

  if (body.devices && typeof body.devices === 'object') applyRemoteDevices(body.devices, ignore);
  if (body.agents && typeof body.agents === 'object') applyAgents(body.agents, ignore);
  if (Array.isArray(body.timers)) applyTimers({ timers: body.timers, alerts: body.timerAlerts });
  if (Array.isArray(body.routines)) applyRoutines({ routines: body.routines });
  syncAll();
  if (pendingItems.length) markRelayPending(pendingItems);

  const speech = body.speech || body.message || '';
  if (body.handled === false) {
    const heard = String(body.heard || body.text || text || '').slice(0, 60);
    const line = `다시 말씀해 주세요. (들은 말: ${heard})`;
    setBubble('error', line, 7000);
    toast(body.hint || '예: “분유 120ml 먹였어”, “기저귀 소변 갈았어”, “10분 전부터 잤어”', 'warn');
    showVoiceLive(line, lastConfidence);
  } else {
    const bubbleText = (body.mascot && body.mascot.text) || speech || '완료했어요!';
    const kind = body.ok === false ? 'error' : pendingItems.length ? 'running' : 'done';
    setBubble(kind, bubbleText, pendingItems.length ? 9000 : 7000);
    if (body.ok === false && body.message) toast(body.message, 'warn');
  }
  if (speech) TTS.speak(speech);
  return body;
}

/* ------------------------------------------- 들린 글자(디버그 1줄) */

/**
 * 브라우저가 실제로 받아쓴 글자를 작게 보여 준다.
 * 아이패드 Safari·Chrome에서 "금콩아"가 무엇으로 찍히는지 바로 확인하려는 것이다.
 * 제어판의 토글(기본 켜짐, localStorage `homehub.heard`)로 끌 수 있다.
 */
const Heard = (() => {
  const STORE_KEY = 'homehub.heard';
  const MAX_CHARS = 80;
  let on = readStored();
  let latest = '';

  function readStored() {
    try {
      return window.localStorage.getItem(STORE_KEY) !== 'off';
    } catch (_) {
      return true;
    }
  }

  function el(id) {
    return document.getElementById ? document.getElementById(id) : null;
  }

  function render() {
    const line = el('heard-line');
    if (line) line.hidden = !on;
    const toggle = el('heard-toggle');
    if (toggle) {
      toggle.checked = on;
      toggle.setAttribute('aria-checked', String(on));
    }
  }

  /** 받아쓴 글자 — 중간 결과·확정 결과 모두. 빈 값이면 '—'. */
  function set(text) {
    const value = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
    latest = value;
    const box = el('heard-line-text');
    if (box) box.textContent = value || '—';
    const line = el('heard-line');
    if (line) {
      line.dataset.state = value ? 'heard' : 'empty';
      line.title = value ? `브라우저가 받아쓴 글자: ${value}` : '아직 들린 말이 없어요';
    }
  }

  function setOn(next) {
    on = Boolean(next);
    try { window.localStorage.setItem(STORE_KEY, on ? 'on' : 'off'); } catch (_) { /* noop */ }
    render();
    return on;
  }

  function toggle() {
    setOn(!on);
    return on;
  }

  function init() {
    render();
    el('heard-toggle')?.addEventListener('change', (event) => {
      setOn(event && event.target ? event.target.checked : !on);
    });
  }

  return {
    init,
    set,
    setOn,
    toggle,
    get on() { return on; },
    get latest() { return latest; },
  };
})();

/* ------------------------------------------- 명령 오디오(Gemini 직통, 2단계) */

/**
 * 호출어로 부른 뒤 "네, 말씀하세요"가 끝나면 그 명령만 녹음해 서버로 보낸다.
 * 서버가 Gemini로 받아쓰고 의도까지 파악하므로 사투리·주변 소음에도 훨씬 잘 듣는다.
 *
 * 원칙
 *  - 평소 대기(호출어 듣기)는 지금처럼 브라우저 무료 인식이다. 오디오는 명령할 때 한 번만 보낸다.
 *  - MediaRecorder·마이크가 없거나 서버에 Gemini 키가 없으면(설정 enabled:false) 아무것도 하지 않고
 *    기존 브라우저 인식 + /api/voice로 그대로 간다.
 *  - 녹음·전송이 실패해도 조용히 폴백한다 — 화면이 멈추지 않는다.
 */
const VoiceAudio = (() => {
  /** 녹음은 최대 5초, 말이 끝나고 1.1초쯤 조용하면 일찍 멈춘다. */
  const MAX_RECORD_MS = 5000;
  const MIN_RECORD_MS = 700;
  const SILENCE_MS = 1100;
  const SILENCE_LEVEL = 0.012;
  const TICK_MS = 120;
  const MIN_BYTES = 1200;
  /** Chrome은 webm(Opus), iOS Safari는 mp4를 만든다 — 되는 첫 형식부터 쓴다. */
  const CANDIDATE_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

  let serverEnabled = false;
  let maxBytes = CONFIG.voiceAudioMaxBytes;

  function recorderCtor() {
    return typeof window !== 'undefined' ? (window.MediaRecorder || null) : null;
  }

  function mediaDevices() {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
    return md && typeof md.getUserMedia === 'function' ? md : null;
  }

  /** 브라우저가 지원하는 첫 녹음 형식. 하나도 없으면 ''(브라우저 기본 형식). */
  function pickMime() {
    const Rec = recorderCtor();
    if (!Rec) return '';
    const canCheck = typeof Rec.isTypeSupported === 'function';
    for (const type of CANDIDATE_TYPES) {
      if (!canCheck || Rec.isTypeSupported(type)) return type;
    }
    return '';
  }

  function supported() {
    return Boolean(recorderCtor() && mediaDevices());
  }

  /** 서버가 Gemini 오디오를 받을 준비가 됐고, 이 브라우저가 녹음할 수 있는 상태. */
  function ready() {
    return Boolean(serverEnabled && supported());
  }

  function setServerInfo(info) {
    serverEnabled = Boolean(info && info.enabled);
    if (info && Number(info.maxBytes) > 0) maxBytes = Number(info.maxBytes);
    return serverEnabled;
  }

  /** 서버 /api/config의 voice.audio — 키가 없으면 enabled:false라서 녹음하지 않는다. */
  async function load() {
    try {
      const res = await request('GET', CONFIG.endpoints.config);
      const info = res.data && res.data.voice && res.data.voice.audio;
      return setServerInfo(info);
    } catch (_) {
      serverEnabled = false;
      return false;
    }
  }

  function stopStream(stream) {
    try {
      (stream.getTracks ? stream.getTracks() : []).forEach((track) => track.stop());
    } catch (_) { /* noop */ }
  }

  /** 소리 크기 재기 — 말이 끝났는지(무음) 판단에만 쓴다. 없으면 5초까지 녹음한다. */
  function levelMeter(stream) {
    const AC = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
    if (!AC) return null;
    try {
      const ctx = new AC();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      const buffer = new Float32Array(analyser.fftSize);
      return {
        level() {
          try {
            analyser.getFloatTimeDomainData(buffer);
            let sum = 0;
            for (let i = 0; i < buffer.length; i += 1) sum += buffer[i] * buffer[i];
            return Math.sqrt(sum / buffer.length);
          } catch (_) {
            return 0;
          }
        },
        close() {
          try { source.disconnect(); ctx.close(); } catch (_) { /* noop */ }
        },
      };
    } catch (_) {
      return null;
    }
  }

  /** Blob → base64 — FileReader 없이 바이트를 직접 옮겨 iOS Safari에서도 안전하게. */
  async function blobToBase64(blob) {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return { audioBase64: btoa(binary), bytes: bytes.length };
  }

  /**
   * 명령 한 번을 녹음해 보낸다.
   * @returns {Promise<object|null>} 서버 응답(/api/voice와 같은 모양 + transcript), 실패하면 null.
   */
  async function listenOnce() {
    if (!ready()) return null;
    let stream = null;
    try {
      stream = await mediaDevices().getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (_) {
      return null; // 마이크 재오픈 실패 — 화면은 브라우저 인식으로 계속한다.
    }

    const Rec = recorderCtor();
    const mime = pickMime();
    let recorder = null;
    try {
      recorder = mime ? new Rec(stream, { mimeType: mime }) : new Rec(stream);
    } catch (_) {
      stopStream(stream);
      return null;
    }

    const meter = levelMeter(stream);
    const chunks = [];

    return new Promise((resolve) => {
      let settled = false;
      let maxTimer = null;
      let tickTimer = null;

      const cleanup = () => {
        if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
        if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
        if (meter) meter.close();
        stopStream(stream);
      };

      const settle = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };

      const stop = () => {
        try { recorder.stop(); } catch (_) { settle(null); }
      };

      recorder.ondataavailable = (event) => {
        const data = event && event.data;
        if (data && data.size) chunks.push(data);
      };
      recorder.onerror = () => settle(null);
      recorder.onstop = async () => {
        try {
          const blob = new Blob(chunks, { type: mime || 'audio/webm' });
          if (!blob.size || blob.size < MIN_BYTES) { settle(null); return; }
          if (blob.size > maxBytes) { settle({ fallback: 'voice', code: 'voice_audio_too_large' }); return; }
          const { audioBase64 } = await blobToBase64(blob);
          const res = await request('POST', CONFIG.endpoints.voiceAudio, {
            audioBase64,
            mimeType: blob.type || mime || 'audio/webm',
          }, CONFIG.voiceAudioTimeoutMs);
          settle(res.data || null);
        } catch (_) {
          settle(null);
        }
      };

      const startedAt = Date.now();
      try {
        recorder.start();
      } catch (_) {
        settle(null);
        return;
      }

      maxTimer = setTimeout(stop, MAX_RECORD_MS);
      if (meter) {
        let speechAt = 0;
        let quietSince = 0;
        tickTimer = setInterval(() => {
          const at = Date.now();
          if (meter.level() >= SILENCE_LEVEL) {
            speechAt = at;
            quietSince = 0;
            return;
          }
          if (!speechAt) return; // 아직 아무 말도 없으면 그대로 기다린다.
          if (!quietSince) { quietSince = at; return; }
          if (at - quietSince >= SILENCE_MS && at - startedAt >= MIN_RECORD_MS) stop();
        }, TICK_MS);
      }
    });
  }

  return {
    ready,
    load,
    setServerInfo,
    pickMime,
    listenOnce,
    blobToBase64,
    get supported() { return supported(); },
    get serverEnabled() { return serverEnabled; },
    get maxBytes() { return maxBytes; },
  };
})();

/* ------------------------------------------------------- 링콩 릴레이 pending */

const relayPending = new Map(); // commandId → { key, at }
let relayTimer = null;

function pendingKeyForCommand(command) {
  if (!command) return null;
  const target = command.target || command.agent || '';
  if (target === 'vehicle.primary' || target === 'car') return 'car';
  if (target === 'media_player.living_tv' || target === 'tv') return 'tv';
  if (target === 'light.living_room' || target === 'light.living') return 'light';
  if (target === 'homebrain' || target === 'imaju' || target === 'nocktown') return `agent-${target}`;
  // 나머지 ThinQ 앱 기기(침실 조명·난방·환기·가스밸브)는 자기 카드를 그대로 잡는다.
  if (/^(?:light|heat)\./.test(target) || target === 'vent' || target === 'gas') return target;
  return null;
}

function pendingCardEl(key) {
  if (key === 'car') return deviceEl('car');
  if (key && key.startsWith('agent-')) return document.querySelector(`.device[data-device="${key}"]`);
  if (key === 'light' || key === 'tv') return deviceEl(key);
  return document.querySelector(`[data-device="${key}"]`);
}

function markRelayPending(items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return;
  const now = Date.now();
  for (const item of list) {
    const key = pendingKeyForCommand(item.command);
    if (!key) continue;
    const id = item.id || `local-${now}-${Math.random().toString(36).slice(2, 7)}`;
    relayPending.set(id, { key, at: now });
  }
  if (!relayPending.size) return;
  applyPendingUI();
  toast('링콩이 처리 중이에요 · 결과가 오면 화면에 알려 드릴게요');
  startRelayPolling();
}

function applyPendingUI() {
  $$('[data-pending="true"]').forEach((el) => {
    delete el.dataset.pending;
    el.removeAttribute('aria-busy');
    el.querySelector('.pending-note')?.remove();
    const chip = el.querySelector('.state-chip');
    if (chip) delete chip.dataset.tone;
  });

  const keys = new Set();
  for (const item of relayPending.values()) keys.add(item.key);

  for (const key of keys) {
    const el = pendingCardEl(key);
    if (!el) continue;
    el.dataset.pending = 'true';
    el.setAttribute('aria-busy', 'true');
    const chip = el.querySelector('.state-chip');
    if (chip) {
      chip.dataset.tone = 'warn';
      chip.textContent = '링콩 대기 중';
    }
    const body = el.querySelector('.device-body');
    if (body && !body.querySelector('.pending-note')) {
      const note = document.createElement('p');
      note.className = 'note pending-note';
      note.textContent = '링콩이 LG ThinQ 앱에서 실행하고 있어요. 결과가 오면 이 카드가 바로 바뀌어요.';
      body.appendChild(note);
    }
  }
}

function clearRelayPending() {
  if (!relayPending.size) return false;
  relayPending.clear();
  if (relayTimer) {
    clearInterval(relayTimer);
    relayTimer = null;
  }
  applyPendingUI();
  syncAll();
  return true;
}

function startRelayPolling() {
  if (relayTimer) return;
  relayTimer = setInterval(checkRelayPending, CONFIG.relayPollMs);
}

function stopRelayPolling() {
  if (relayTimer) {
    clearInterval(relayTimer);
    relayTimer = null;
  }
}

async function checkRelayPending() {
  if (!relayPending.size) { stopRelayPolling(); return; }
  if (document.hidden) return;

  const now = Date.now();
  for (const [id, item] of relayPending) {
    if (now - item.at > CONFIG.relayTimeoutMs) relayPending.delete(id);
  }
  if (!relayPending.size) {
    stopRelayPolling();
    applyPendingUI();
    syncAll();
    setBubble('error', '링콩 응답을 아직 못 받았어요. 잠시 뒤 상태를 다시 확인해 주세요.', 7000);
    toast('링콩 응답을 아직 못 받았어요. 잠시 뒤 상태를 다시 확인해 주세요.', 'warn');
    return;
  }

  try {
    const res = await request('GET', CONFIG.endpoints.status);
    const body = res.data || {};
    if (!res.ok || !body || typeof body !== 'object') return;

    const beforeOffice = (state.office.messages || []).map((m) => m.text);
    const ignore = new Set([...relayPending.values()].map((p) => p.key));
    applyRemoteStatus(body, { ignore });

    const relayOfficeArrived = (state.office.messages || []).some((m) => /^\[링콩/.test(m.text) && !beforeOffice.includes(m.text));
    const serverLeft = Number(body.relay && body.relay.pending);
    const allDone = Number.isFinite(serverLeft) ? serverLeft === 0 : true;

    if (relayOfficeArrived || allDone) {
      clearRelayPending();
      applyRemoteStatus(body); // 링콩 결과가 반영된 확정 상태로 다시 맞춥니다.
      toast('링콩 결과가 도착했어요');
      if (body.mascot && body.mascot.text) {
        setBubble(body.mascot.state === 'error' || body.mascot.situation === 'error' ? 'error' : 'done', body.mascot.text, 8000);
        TTS.speak(body.mascot.text);
      }
    }
  } catch (_) {
    /* 다음 주기에 다시 */
  }
}

/* ------------------------------------------------------------ 음성 인식 초기화 */

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let listening = false;
let lastConfidence = null;
let voiceLiveTimer = null;

/** 마이크가 없거나 권한이 막혀도 누를 수 있는 빠른 명령 버튼. */
function renderVoiceChips() {
  const wrap = $('#voice-chips');
  if (!wrap) return;
  const chips = Array.isArray(CONFIG.voiceChips) ? CONFIG.voiceChips : [];
  wrap.innerHTML = chips
    .map((text) => `<button class="voice-chip" type="button" data-act="voice:chip" data-text="${esc(text)}">${esc(text)}</button>`)
    .join('');
}

function showVoiceLive(text, confidence = null) {
  const box = $('#voice-live');
  const label = $('#voice-live-text');
  const conf = $('#voice-live-conf');
  if (!box || !label) return;
  if (voiceLiveTimer) { clearTimeout(voiceLiveTimer); voiceLiveTimer = null; }
  box.hidden = false;
  label.textContent = text;
  if (conf) {
    const value = Number(confidence);
    const known = Number.isFinite(value) && value > 0;
    conf.hidden = !known;
    if (known) {
      conf.textContent = `인식 ${Math.round(value * 100)}%`;
      conf.dataset.level = value < CONFIG.minConfidence ? 'low' : value < 0.7 ? 'mid' : 'high';
    }
  }
}

function hideVoiceLive(delayMs = 2200) {
  const box = $('#voice-live');
  if (!box) return;
  if (voiceLiveTimer) clearTimeout(voiceLiveTimer);
  voiceLiveTimer = setTimeout(() => {
    voiceLiveTimer = null;
    box.hidden = true;
  }, delayMs);
}

function initVoice() {
  const mic = $('#mic-btn');
  const form = $('#voice-form');
  const input = $('#voice-input');
  // 목소리 설정 칸은 마이크가 없어도 지금 값에 맞춰 두고 바로 쓸 수 있게 한다.
  TTS.syncButton();
  TTS.syncSettings();
  $('#tts-voice')?.addEventListener('change', (event) => {
    TTS.setVoice(event && event.target ? event.target.value : TTS.voice);
  });
  if (!mic || !form || !input) return;

  renderVoiceChips();
  $('#tts-btn')?.addEventListener('click', () => TTS.toggle());
  document.addEventListener('pointerdown', () => TTS.unlock(), { once: true, passive: true });
  document.addEventListener('pointerdown', () => THINQ_SOUND.unlock(), { once: true, passive: true });

  if (SpeechRecognition) {
    try {
      recognition = new SpeechRecognition();
    } catch (_) {
      recognition = null;
    }
  }

  if (!recognition) {
    mic.disabled = true;
    mic.setAttribute('aria-label', '이 브라우저는 음성 인식을 지원하지 않습니다. 글로 입력해 주세요.');
    mic.title = '이 브라우저는 음성 인식을 지원하지 않아요. 글로 입력해 주세요.';
    input.placeholder = '음성 인식이 안 되는 환경이에요 · 아래 빠른 명령을 누르거나 글로 입력하세요';
    showVoiceLive('이 브라우저(iOS Safari 등)는 음성 인식을 지원하지 않아요. 아래 빠른 명령을 누르거나 글로 입력해 주세요.', null);
  } else {
    recognition.lang = 'ko-KR';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      listening = true;
      lastConfidence = null;
      mic.setAttribute('aria-pressed', 'true');
      showVoiceLive('듣고 있어요… 말씀해 주세요!', null);
      setBubble('listening', '듣고 있어요… 말씀해 주세요!');
    };

    recognition.onresult = (event) => {
      let interim = '';
      let finalText = '';
      let confidence = null;
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const alternative = result[0] || {};
        const value = Number(alternative.confidence);
        if (Number.isFinite(value) && value > 0) confidence = value;
        if (result.isFinal) finalText += alternative.transcript || '';
        else interim += alternative.transcript || '';
      }
      if (confidence !== null) lastConfidence = confidence;
      if (interim || finalText) Heard.set(`${finalText} ${interim}`.trim());
      if (interim) {
        input.value = interim;
        showVoiceLive(interim, confidence);
      }
      if (finalText) {
        const clean = finalText.trim();
        input.value = clean;
        const conf = confidence !== null ? confidence : lastConfidence;
        const unsure = Number.isFinite(conf) && conf > 0 && conf < CONFIG.minConfidence;
        stopListening();
        if (unsure) {
          showVoiceLive(`다시 말씀해 주세요 (들은 말: ${clean})`, conf);
          setBubble('error', `잘 못 들었어요. 다시 말씀해 주세요. (들은 말: ${clean})`, 6000);
          toast('인식이 흐릿해요. 글로 고쳐 보내거나 한 번 더 말해 주세요', 'warn');
          input.focus();
          return;
        }
        showVoiceLive(`들은 말: ${clean}`, conf);
        handleText(clean).then((result) => {
          const heard = result && result.heard ? `다시 말씀해 주세요 (들은 말: ${result.heard})` : null;
          if (result && result.handled === false && heard) showVoiceLive(heard, conf);
          else hideVoiceLive(2600);
          setTimeout(() => { input.value = ''; }, 1200);
        });
      }
    };

    recognition.onerror = (event) => {
      const code = event.error;
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        showVoiceLive('마이크 권한이 필요해요. 브라우저 주소창의 마이크 권한을 허용해 주세요.', null);
        setBubble('error', '마이크 권한이 필요해요. 브라우저 설정을 확인해 주세요.');
        toast('마이크 권한을 허용해 주세요', 'warn');
      } else if (code === 'no-speech') {
        showVoiceLive('못 들었어요. 한 번 더 말씀해 주세요.', null);
        setBubble('idle', '못 들었어요. 한 번 더 말씀해 주세요.');
      } else if (code === 'network') {
        showVoiceLive('음성 인식 네트워크가 불안해요. 아래 빠른 명령이나 글로 입력해 주세요.', null);
        setBubble('error', '음성 인식 네트워크가 불안해요. 글로 입력해 주세요.');
      } else if (code === 'aborted') {
        hideVoiceLive(600);
      } else if (code === 'not-supported') {
        showVoiceLive('이 브라우저는 음성 인식을 지원하지 않아요. 글로 입력해 주세요.', null);
        setBubble('error', '이 브라우저는 음성 인식을 지원하지 않아요. 글로 입력해 주세요.');
      } else {
        showVoiceLive('음성 인식에 문제가 생겼어요. 글로 입력해 주세요.', null);
        setBubble('error', '음성 인식에 문제가 생겼어요. 글로 입력해 주세요.');
      }
    };

    recognition.onend = () => {
      listening = false;
      mic.setAttribute('aria-pressed', 'false');
      if ($('#bubble') && $('#bubble').dataset.state === 'listening') setBubble('idle');
      const box = $('#voice-live');
      if (box && !box.hidden && /듣고 있어요/.test($('#voice-live-text')?.textContent || '')) hideVoiceLive(1200);
      // 직접 누른 듣기가 끝났으니 "금콩아" 상시 호출로 돌아간다.
      Wake.resume('manual');
    };

    mic.addEventListener('click', () => {
      TTS.unlock();
      if (listening) {
        stopListening();
        return;
      }
      // 마이크를 직접 누르면 상시 호출은 잠깐 쉬고, 이 듣기가 끝나면 다시 켜진다.
      Wake.pause('manual');
      try {
        input.value = '';
        recognition.start();
      } catch (_) {
        Wake.resume('manual');
        toast('음성 인식을 시작하지 못했어요. 잠시 후 다시 시도해 주세요', 'warn');
      }
    });
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    input.value = '';
    if (listening) stopListening();
    handleText(text);
  });
}

function stopListening() {
  if (recognition && listening) {
    try {
      recognition.stop();
    } catch (_) {
      /* noop */
    }
  }
}

/* ------------------------------------------------ "금콩아" 상시 호출 */

/**
 * 상시 듣기 엔진 — "금콩아"라고 부르면 "네, 말씀하세요"로 답하고, 이어지는 말을
 * 명령(또는 AI 대화)으로 바로 넘긴다. 호출어와 명령을 한 번에 말해도 된다.
 *
 * 브라우저 정책 때문에 다음을 지킨다.
 *  - 첫 터치(pointerdown) 전에는 마이크를 켜지 않는다(iOS·iPadOS Safari는 제스처가 필요).
 *  - 홈허브가 말하는 동안(TTS)에는 내 목소리를 다시 듣지 않도록 인식을 잠깐 끊는다.
 *  - 수동 마이크 버튼을 누르면 잠깐 멈추고, 그 듣기가 끝나면 다시 켠다.
 *  - 권한 거부·미지원은 스스로 되살리지 않고 안내만 남긴다(무한 재시작 금지).
 *  - 화면을 벗어나면 멈추고, 돌아오면 다시 켠다.
 *
 * 호출어 판별은 lib/wake.mjs(window.HomehubWake)가 맡는다 — 단위 테스트하는 그 규칙 그대로.
 */
const Wake = (() => {
  /**
   * 호출어 모듈(window.HomehubWake)은 그때그때 찾는다.
   * app.js가 defer로 실려 정상이라면 늘 있지만, 옛 index.html이 캐시에 남아 있거나
   * 모듈 로딩이 늦는 경우 app.js가 먼저 돌 수 있다. 그때 한 번만 캡처하면 core가
   * null로 굳어 supported()가 모든 브라우저에서 false가 된다("지원하지 않음" 버그).
   */
  function getCore() {
    return (typeof window !== 'undefined' && window.HomehubWake) || null;
  }
  const Rec = typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition)
    : null;
  const STORE_KEY = 'homehub.wake';
  const ANSWER_FALLBACK = '네, 말씀하세요.';
  const TIMEOUT_FALLBACK_MS = 11000;
  const RESTART_MS = 700;
  const MAX_RESTART_MS = 15000;
  /** TTS가 끝났다는 신호를 못 받아도 이 시간이 지나면 다시 듣는다. */
  const TTS_GUARD_MS = 20000;

  const LABELS = {
    off: '금콩아 꺼짐',
    starting: '금콩아 켜는 중…',
    idle: '금콩아 대기',
    awake: '듣는 중…',
    paused: '잠깐 멈춤',
    blocked: '마이크 권한 필요',
    unsupported: '음성 인식 없음',
  };

  const HINTS = {
    off: '켜 두면 "금콩아"라고 부를 때 "네, 말씀하세요" 하고 이어서 명령을 듣습니다.',
    starting: '마이크를 준비하고 있어요. 첫 화면을 한 번 터치하면 바로 들을 수 있어요.',
    idle: '"금콩아"라고 부르면 대답하고, 이어서 말하는 명령을 바로 실행해요.',
    awake: '듣고 있어요. 하고 싶은 말을 이어서 해 주세요.',
    paused: '음성 안내를 읽거나 직접 마이크를 쓰는 동안 잠깐 멈춰 있어요.',
    blocked: '마이크 권한이 막혀 있어요. 브라우저 주소창의 마이크를 허용한 뒤 다시 켜 주세요.',
    unsupported: '이 브라우저는 음성 인식을 지원하지 않아요. 아래 빠른 명령이나 글로 입력해 주세요.',
  };

  let rec = null;
  let on = readStoredOn();
  let wakeState = 'off';
  let running = false;
  let starting = false;
  let blocked = false;
  let awaiting = false;
  let sessionText = '';
  let handledAt = 0;
  let backoff = RESTART_MS;
  let restartTimer = null;
  let awaitTimer = null;
  let guardTimer = null;
  let pendingAfterSpeech = null;
  let touched = false;
  let visible = true;
  const pauseReasons = new Set();
  let lastCommand = '';

  function supported() {
    const core = getCore();
    return Boolean(Rec && core);
  }

  /** 모듈이 주는 대답 문구("네, 말씀하세요.") — 모듈이 아직 없으면 같은 기본값. */
  function wakeAnswer() {
    const core = getCore();
    return (core && core.WAKE_ANSWER) || ANSWER_FALLBACK;
  }

  /** 호출어만 들은 뒤 명령을 기다리는 시간 — 모듈값(11초)과 같게 둔다. */
  function wakeTimeoutMs() {
    const core = getCore();
    return (core && core.WAKE_TIMEOUT_MS) || TIMEOUT_FALLBACK_MS;
  }

  function readStoredOn() {
    try {
      return window.localStorage.getItem(STORE_KEY) !== 'off';
    } catch (_) {
      return true; // 저장소가 없어도 기본은 켜 두려고 시도한다.
    }
  }

  function store(next) {
    try { window.localStorage.setItem(STORE_KEY, next ? 'on' : 'off'); } catch (_) { /* noop */ }
  }

  function el(id) {
    return document.getElementById ? document.getElementById(id) : null;
  }

  function render() {
    const badge = el('wake-badge');
    const badgeText = el('wake-badge-text');
    const toggle = el('wake-toggle');
    const hint = el('wake-state');
    const live = Boolean(on && !blocked);
    if (badge) {
      badge.hidden = !supported();
      badge.dataset.state = wakeState;
      badge.setAttribute('aria-pressed', String(live));
      if (badgeText) badgeText.textContent = LABELS[wakeState] || LABELS.off;
      badge.setAttribute('aria-label', `${LABELS[wakeState] || LABELS.off} — 눌러서 "금콩아" 상시 호출을 켜고 끕니다`);
    }
    if (toggle) {
      toggle.setAttribute('aria-checked', String(live));
      toggle.dataset.state = wakeState;
    }
    if (hint) hint.textContent = HINTS[wakeState] || HINTS.off;
  }

  function setState(next) {
    if (wakeState === next) return;
    wakeState = next;
    render();
  }

  function clearRestart() {
    if (!restartTimer) return;
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  function clearAwaitTimer() {
    if (!awaitTimer) return;
    clearTimeout(awaitTimer);
    awaitTimer = null;
  }

  function clearGuard() {
    if (!guardTimer) return;
    clearTimeout(guardTimer);
    guardTimer = null;
  }

  /** 끝나면 잠시 뒤 다시 켠다. 실패가 거듭되면 간격을 늘려 브라우저를 괴롭히지 않는다. */
  function armRestart(delay) {
    if (!on || blocked || pauseReasons.size || restartTimer) return;
    if (!visible) return; // 화면을 벗어나 있으면 돌아올 때 한 번에 켠다.
    const wait = Math.max(250, Math.min(MAX_RESTART_MS, Number(delay) || backoff));
    restartTimer = setTimeout(() => {
      restartTimer = null;
      start();
    }, wait);
    backoff = Math.min(MAX_RESTART_MS, Math.max(RESTART_MS, wait * 2));
  }

  function start() {
    if (!on || !rec || running || starting || blocked || pauseReasons.size) return;
    if (!visible) return;
    clearRestart();
    starting = true;
    sessionText = '';
    try {
      rec.start();
    } catch (_) {
      starting = false;
      armRestart();
    }
  }

  function abort() {
    if (!rec) return;
    const was = running || starting;
    running = false;
    starting = false;
    sessionText = '';
    if (!was) return;
    try { rec.abort(); } catch (_) { /* noop */ }
  }

  function onStart() {
    starting = false;
    running = true;
    backoff = RESTART_MS;
    setState(awaiting ? 'awake' : 'idle');
  }

  function onEnd() {
    running = false;
    starting = false;
    if (!on || blocked || pauseReasons.size) return;
    setState(awaiting ? 'awake' : 'idle');
    armRestart(awaiting ? 300 : RESTART_MS);
  }

  function onError(event) {
    const code = (event && event.error) || 'unknown';
    starting = false;
    running = false;
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      // 권한은 스스로 풀 수 없다 — 켜 두었다고 계속 재시작하지 않는다.
      blocked = true;
      on = false;
      store(false);
      clearRestart();
      setState('blocked');
      setBubble('error', '마이크 권한이 필요해요. 브라우저 주소창의 마이크를 허용한 뒤 설정에서 다시 켜 주세요.');
      toast('마이크 권한을 허용한 뒤 "금콩아" 상시 호출을 다시 켜 주세요', 'warn');
      return;
    }
    if (code === 'audio-capture') {
      blocked = true;
      on = false;
      store(false);
      clearRestart();
      setState('blocked');
      toast('마이크를 찾지 못했어요. 기기 마이크를 확인한 뒤 다시 켜 주세요', 'warn');
      return;
    }
    if (code === 'aborted') {
      if (on && !blocked && !pauseReasons.size) armRestart(awaiting ? 200 : 400);
      return;
    }
    if (code === 'no-speech') {
      armRestart(awaiting ? 200 : 900);
      return;
    }
    if (code === 'network') {
      armRestart(4000);
      return;
    }
    if (code === 'not-supported') {
      blocked = true;
      on = false;
      store(false);
      clearRestart();
      setState('unsupported');
      return;
    }
    armRestart();
  }

  /** 인식 결과 — 확정된 문장을 이어 붙여 호출어를 본다. */
  function onResult(event) {
    if (!event || !event.results) return;
    let finalText = '';
    let interim = '';
    for (let i = event.resultIndex || 0; i < event.results.length; i += 1) {
      const result = event.results[i];
      if (!result) continue;
      const alternative = result[0] || {};
      const transcript = alternative.transcript || '';
      if (result.isFinal) finalText += transcript;
      else interim += transcript;
    }
    // 브라우저가 실제로 받아쓴 글자를 작게 보여 준다(어떻게 들리는지 눈으로 확인용).
    if (interim || finalText) Heard.set(`${sessionText} ${finalText} ${interim}`.trim());
    if (interim && awaiting) showVoiceLive(interim.trim(), null);
    if (!finalText.trim()) return;
    backoff = RESTART_MS;
    sessionText = `${sessionText} ${finalText.trim()}`.trim();
    decide(sessionText);
  }

  function decide(text) {
    const core = getCore();
    const found = core ? core.detectWake(text) : { woken: false, command: '' };
    if (awaiting) {
      // 명령 대기 중 — 다음 말은 호출어 없이도 그대로 명령으로 본다.
      const command = found.woken ? found.command : String(text || '').trim();
      if (!command) {
        armAwaitTimer(); // 또 "금콩아"만 부르면 대기 시간만 늘린다.
        return;
      }
      finishAwait();
      runCommand(command);
      return;
    }
    if (!found.woken) return;
    if (Date.now() - handledAt < 400) return;
    if (found.command) {
      runCommand(found.command);
      return;
    }
    beginAwait();
  }

  function runCommand(command) {
    const clean = String(command || '').trim();
    if (!clean) return;
    handledAt = Date.now();
    lastCommand = clean;
    sessionText = '';
    setState('idle');
    setBubble('running', '말씀하신 내용을 확인하고 있어요…');
    showVoiceLive(clean, null);
    abort();
    armRestart(400);
    try {
      Promise.resolve(handleText(clean)).catch(() => { /* handleText가 안에서 안내한다 */ });
    } catch (_) {
      toast('말씀하신 내용을 실행하지 못했어요', 'warn');
    }
  }

  function beginAwait() {
    handledAt = Date.now();
    awaiting = true;
    setState('awake');
    setBubble('listening', '네, 말씀하세요');
    showVoiceLive('네, 말씀하세요', null);
    sayAnswer(afterAnswer);
  }

  /**
   * "네, 말씀하세요"를 읽은 직후 — Gemini 오디오 직통이 준비돼 있으면 명령만 녹음해 보내고,
   * 아니면 지금처럼 브라우저 인식으로 명령을 기다린다(0원 폴백).
   */
  function afterAnswer() {
    if (!awaiting) return;
    if (!VoiceAudio.ready()) { armAwaitTimer(); return; }
    // 실패는 captureByAudio가 안에서 브라우저 인식으로 되돌린다 — 여기서 떠넘기지 않는다.
    Promise.resolve(captureByAudio()).catch(() => { /* noop */ });
  }

  /**
   * 2단계 — 명령 목소리만 녹음해 /api/voice-audio로 보낸다.
   * 전사·의도 파악을 Gemini가 한 번에 하고, 실패하면 브라우저 인식으로 조용히 되돌아간다.
   */
  async function captureByAudio() {
    pause('audio');
    setState('awake'); // 배지는 "듣는 중"으로 — 잠깐 멈춤으로 보이지 않게.
    setBubble('listening', '듣고 있어요. 말씀이 끝나면 알아서 멈춰요.');
    showVoiceLive('듣고 있어요… (Gemini가 듣는 중)', null);

    let body = null;
    try {
      body = await VoiceAudio.listenOnce();
    } catch (_) {
      body = null;
    }
    if (!awaiting) { resume('audio'); return; }

    // 녹음 실패·오프라인·키 없음 — 기존 브라우저 인식 + /api/voice로 그대로 이어 간다.
    if (!body || body.fallback === 'voice') {
      resume('audio');
      if (body && body.code === 'voice_audio_unconfigured') VoiceAudio.setServerInfo({ enabled: false });
      if (body && body.transcript) Heard.set(body.transcript);
      if (body && body.speech) {
        // 못 알아들었을 때는 소리로도 한 번 더 부탁한다(곧 브라우저 인식이 다시 듣는다).
        setBubble('error', body.speech, 7000);
        TTS.speak(body.speech);
      } else if (body && body.message) {
        toast(body.message, 'warn');
      }
      armAwaitTimer();
      return;
    }

    // 결과를 처리하는 동안에는 인식을 켜지 않는다 — 응답을 읽는 사이에 또 듣고 실행하지 않게.
    awaiting = false;
    clearAwaitTimer();
    setState('idle');
    endAudioPause();
    if (body.transcript) Heard.set(body.transcript);
    applyVoiceResponse(body, { text: body.transcript || '' });
  }

  /** 녹음하려고 잠깐 멈춘 인식을 푼다 — 응답을 읽지 않을 때는 곧 다시 듣는다. */
  function endAudioPause() {
    if (!pauseReasons.has('audio')) return;
    pauseReasons.delete('audio');
    if (pauseReasons.size) return; // 홈허브가 말하는 중이면 그 복귀(resume('tts'))에 맡긴다.
    clearGuard();
    if (!on || blocked) return;
    armRestart(400);
  }

  function finishAwait() {
    awaiting = false;
    clearAwaitTimer();
    hideVoiceLive(1600);
  }

  function armAwaitTimer() {
    clearAwaitTimer();
    awaitTimer = setTimeout(() => {
      awaitTimer = null;
      if (!awaiting) return;
      awaiting = false;
      hideVoiceLive(1200);
      setState(on ? 'idle' : 'off');
      setBubble('idle', '"금콩아"라고 부르면 바로 받을게요', 5000);
    }, wakeTimeoutMs());
  }

  /**
   * "네, 말씀하세요"를 읽는다. 읽는 동안에는 인식을 끊어(에코 방지)
   * 발화가 끝나면 다시 듣고, 그때 `after`(명령 대기 타이머)를 건다.
   */
  function sayAnswer(after) {
    pause('answer');
    pendingAfterSpeech = typeof after === 'function' ? after : null;
    const spoke = TTS.speak(wakeAnswer());
    if (!spoke) {
      // 음소거·미지원이면 소리 없이 바로 다음 말을 듣는다.
      resume('answer');
      return;
    }
    armGuard();
  }

  /** TTS가 끝났다는 신호를 못 받아도 이 시간이 지나면 다시 듣는다(무한 대기 방지). */
  function armGuard() {
    clearGuard();
    guardTimer = setTimeout(() => {
      guardTimer = null;
      pauseReasons.delete('answer');
      resume('tts');
    }, TTS_GUARD_MS);
  }

  function pause(reason) {
    pauseReasons.add(reason || 'manual');
    if (wakeState !== 'off' && wakeState !== 'blocked' && wakeState !== 'unsupported') setState('paused');
    abort();
  }

  function resume(reason) {
    const key = reason || 'manual';
    if (!pauseReasons.has(key)) return;
    pauseReasons.delete(key);
    if (pauseReasons.size) return;
    clearGuard();
    if (!on || blocked) return;
    const after = pendingAfterSpeech;
    pendingAfterSpeech = null;
    start();
    setState(awaiting ? 'awake' : 'idle');
    if (typeof after === 'function') after();
  }

  /**
   * 인식기를 만든다. init()이 모듈보다 먼저 돌아 건너뛰었어도,
   * enable()을 누르는 시점에 모듈이 붙어 있으면 여기서 다시 연다.
   */
  function openRec() {
    if (rec) return true;
    if (!supported()) return false;
    try {
      rec = new Rec();
      rec.lang = 'ko-KR';
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.onstart = onStart;
      rec.onresult = onResult;
      rec.onerror = onError;
      rec.onend = onEnd;
    } catch (_) {
      rec = null;
      return false;
    }
    return true;
  }

  function enable() {
    if (!supported() || !openRec()) {
      on = false;
      blocked = true;
      store(false);
      setState('unsupported');
      toast(getCore()
        ? '이 브라우저는 음성 인식을 지원하지 않아 "금콩아" 상시 호출을 켤 수 없어요'
        : '상시 호출 준비를 못 했어요. 화면을 새로 고친 뒤 다시 시도해 주세요', 'warn');
      return false;
    }
    blocked = false;
    on = true;
    store(true);
    setState('starting');
    start();
    toast('"금콩아"라고 부르면 대답할게요');
    return true;
  }

  function disable() {
    on = false;
    store(false);
    awaiting = false;
    clearAwaitTimer();
    clearRestart();
    clearGuard();
    abort();
    setState('off');
    hideVoiceLive(400);
    toast('"금콩아" 상시 호출을 껐어요');
  }

  function toggle() {
    const next = !on;
    if (next) enable();
    else disable();
    return next;
  }

  /** 첫 화면 터치 — 브라우저가 허락하는 바로 그 순간에 마이크를 연다. */
  function firstTouch() {
    if (touched) return;
    touched = true;
    if (!on || blocked) {
      render();
      return;
    }
    start();
  }

  function handleVisibility(hidden) {
    visible = !hidden;
    if (hidden) {
      clearRestart();
      abort();
      if (on && !blocked) setState('paused');
      return;
    }
    if (!on || blocked) return;
    if (pauseReasons.size) return;
    start();
    setState(awaiting ? 'awake' : 'starting');
  }

  function bind() {
    el('wake-toggle')?.addEventListener('click', () => { toggle(); });
    el('wake-badge')?.addEventListener('click', () => { toggle(); });
  }

  function init() {
    bind();
    // 홈허브가 말하는 동안에는 내 목소리를 다시 듣지 않는다.
    if (TTS && typeof TTS.onSpeaking === 'function') {
      TTS.onSpeaking((speaking) => {
        if (speaking) {
          pause('tts');
          armGuard();
          return;
        }
        // "네, 말씀하세요"를 마쳤다 — 그 사이에 걸어 둔 대기 타이머를 건다.
        pauseReasons.delete('answer');
        resume('tts');
      });
    }
    if (!supported()) {
      on = false;
      blocked = true;
      setState('unsupported');
      return;
    }
    if (!openRec()) {
      blocked = true;
      on = false;
      setState('unsupported');
      return;
    }
    visible = !document.hidden;
    document.addEventListener('pointerdown', firstTouch, { once: true, passive: true });
    // iOS Safari는 앱을 다녀오면 visibilitychange 없이 pageshow·focus만 오는 경우가 있다.
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      for (const name of ['pageshow', 'focus']) {
        window.addEventListener(name, () => handleVisibility(false));
      }
    }
    setState(on ? 'starting' : 'off');
    render();
  }

  return {
    init,
    enable,
    disable,
    toggle,
    pause,
    resume,
    handleVisibility,
    firstTouch,
    get on() { return on; },
    get state() { return wakeState; },
    get awaiting() { return awaiting; },
    get lastCommand() { return lastCommand; },
    get supported() { return supported(); },
  };
})();

function initWake() {
  Wake.init();
}

/* ---------------------------------------------------------------- 시계/날씨/알림 */

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

function startClock() {
  const tick = () => {
    const now = new Date();
    const hm = $('#clock-hm');
    const sec = $('#clock-sec');
    const date = $('#clock-date');
    if (hm) hm.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    if (sec) sec.textContent = pad2(now.getSeconds());
    if (date) date.textContent = `${now.getMonth() + 1}월 ${now.getDate()}일 ${WEEKDAYS[now.getDay()]}요일`;
    updateStandbyClock(now);
    if (state.panel === 'standby') {
      renderStandbyTimers(now.getTime());
      if (state.standbyTab === 'photo') renderFrameBrief(now.getTime());
    }
    renderThinqCountdowns();
  };
  tick();
  setInterval(tick, 1000);
}

function renderWeather() {
  const w = state.weather;
  const temp = $('#weather-temp');
  const place = $('#weather-place');
  const cond = $('#weather-cond');
  const extra = $('#weather-extra');
  const icon = $('#weather-icon');
  if (temp) {
    const n = w.temp === null || w.temp === undefined || w.temp === '' ? NaN : Number(w.temp);
    temp.textContent = Number.isFinite(n) ? String(Math.round(n)) : '–';
  }
  if (place) place.textContent = w.place || '대구';
  if (cond) cond.textContent = w.cond || '맑음';
  if (extra) {
    const dust = w.dust ? `미세먼지 ${w.dust}` : '쾌적';
    const fine = w.pm25Grade && w.pm25Grade !== w.dust ? ` · 초미세 ${w.pm25Grade}` : '';
    const mark = state.backend === 'live' ? '' : ' · 샘플';
    extra.textContent = `${dust}${fine}${mark}`;
  }
  if (icon) icon.innerHTML = weatherIconFor(w.cond, w.icon);
  renderStandbyWeather();
}

async function loadWeather() {
  if (state.backend === 'live') {
    try {
      const res = await request('GET', CONFIG.endpoints.weather);
      if (res.ok && res.data) applyWeather(res.data);
    } catch (_) {
      /* 데모 값 유지 */
    }
  }
  renderWeather();
}

function renderOffice() {
  const list = $('#office-list');
  const tag = $('#office-tag');
  if (!list) return;
  if (tag) {
    tag.textContent = state.backend === 'live' ? '실시간' : '데모';
    tag.dataset.state = state.backend === 'live' ? 'live' : 'demo';
  }
  const messages = state.office.messages || [];
  if (!messages.length) {
    list.innerHTML = '<li class="office-empty">아직 알림이 없어요.</li>';
    return;
  }
  list.innerHTML = messages.map((m) => `
    <li>${esc(m.text)}${m.time ? `<time>${esc(m.time)}</time>` : ''}</li>`).join('');
}

async function loadOffice() {
  if (state.backend !== 'live') {
    state.office.messages = DEMO_OFFICE.slice();
    renderOffice();
    return;
  }
  try {
    const res = await request('GET', CONFIG.endpoints.office);
    if (res.ok && res.data) applyOffice(res.data);
  } catch (_) {
    /* 유지 */
  }
}

/* ---------------------------------------------------------------- 시작 */

function initMascot() {
  const img = $('#mascot-img');
  const fallback = $('#mascot-fallback');
  if (!img || !fallback) return;
  const showFallback = () => {
    // 포즈·베비치치 사진을 못 받으면 기본 컷아웃으로, 그것도 안 되면 그림(SVG)으로 내려간다.
    const base = MONCH_POSES.base.src;
    if (img.getAttribute('src') && img.getAttribute('src') !== base) {
      img.setAttribute('src', base);
      img.setAttribute('data-pose', 'base');
      if (typeof img.removeAttribute === 'function') img.removeAttribute('data-situation');
      const stage = $('.mascot-stage');
      if (stage && stage.classList) stage.classList.remove('is-bebi');
      return;
    }
    img.hidden = true;
    if (img.style) img.style.display = 'none';
    fallback.hidden = false;
  };
  img.addEventListener('error', showFallback);
  if (img.complete && img.naturalWidth === 0) showFallback();
}

/* ------------------------------------------- 몬치치 시간대·날씨 포즈 */

/**
 * 금콩이 맞춰 준 몬치치 포즈 9장 — 하루 시간대와 날씨에 따라 자리를 바꾼다.
 * 기본(base)은 assets/monchhichi-cutout.png이고, assets/monchhichi.png는 원본 폴백으로 남긴다.
 */
const MONCH_POSES = {
  base: { src: 'assets/monchhichi-cutout.png', label: '기본' },
  water: { src: 'assets/poses/monchhichi-water.png', label: '물 마시기' },
  read: { src: 'assets/poses/monchhichi-read.png', label: '책 읽기' },
  lunch: { src: 'assets/poses/monchhichi-lunch.png', label: '점심 식사' },
  workout: { src: 'assets/poses/monchhichi-workout.png', label: '가벼운 운동' },
  dinner: { src: 'assets/poses/monchhichi-dinner.png', label: '저녁 식사' },
  relax: { src: 'assets/poses/monchhichi-relax.png', label: '누워서 쉬기' },
  sleep: { src: 'assets/poses/monchhichi-sleep.png', label: '이불 덮고 자기' },
  cold: { src: 'assets/poses/monchhichi-cold.png', label: '따뜻한 잠바' },
  rain: { src: 'assets/poses/monchhichi-rain.png', label: '우산' },
};

/** 포즈에 맞춘 추천 멘트 — 말풍선이 한가할 때 이 말을 건넨다. */
const POSE_ADVICE = {
  water: '물 한 잔 챙겨 마셔요 💧',
  read: '조용히 책 한 장 넘겨 볼까요 📖',
  lunch: '점심 맛있게 챙겨 드세요 🍚',
  workout: '가볍게 몸 좀 풀어 볼까요 🏃',
  dinner: '저녁 맛있게 챙겨 드세요 🍲',
  relax: '오늘도 수고했어요, 잠깐 쉬어 가요 🛋️',
  sleep: '잘 자요, 오늘도 수고했어요 🌙',
  cold: '오늘 꽤 추워요! 따뜻한 잠바 꼭 챙겨 입고 나가세요 🧥',
  rain: '밖에 비 오네요, 우산 챙겨서 나가세요 ☔',
};

/** 한국은 서머타임이 없어 고정 +9시간으로 정확하다(기기 시간대와 무관하게 서울 기준). */
const SEOUL_OFFSET_MS = 9 * 60 * 60 * 1000;

function seoulClock(now = Date.now()) {
  const d = new Date(Number(now) + SEOUL_OFFSET_MS);
  return { hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}

function minutesOfDaySeoul(now = Date.now()) {
  const { hour, minute } = seoulClock(now);
  return hour * 60 + minute;
}

/** 시간대별 기본 포즈 — 06~10 물, 10~12·14~16 책, 12~14 점심, 16~18 운동, 18~20 저녁, 20~23 쉬기, 나머지 자는 중. */
function poseIdForHour(hour) {
  const h = Number(hour);
  if (h >= 6 && h < 10) return 'water';
  if (h >= 10 && h < 12) return 'read';
  if (h >= 12 && h < 14) return 'lunch';
  if (h >= 14 && h < 16) return 'read';
  if (h >= 16 && h < 18) return 'workout';
  if (h >= 18 && h < 20) return 'dinner';
  if (h >= 20 && h < 23) return 'relax';
  return 'sleep';
}

/** 비·눈·이슬비·소나기·천둥이면 우산 포즈. */
function weatherIsWet(weather = state.weather || {}) {
  const icon = String(weather.icon || '');
  const cond = String(weather.cond || '');
  if (icon === 'rain' || icon === 'snow') return true;
  return /비|눈|소나기|이슬비|천둥/.test(cond);
}

/** 지금부터 withinMinutes 안에 시작하는 오늘 일정(시각이 있는 것만). */
function nextEventWithin(now = Date.now(), withinMinutes = 120) {
  const nowMin = minutesOfDaySeoul(now);
  let best = null;
  for (const event of todayEvents(now)) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(event.time || ''));
    if (!match) continue;
    const diff = Number(match[1]) * 60 + Number(match[2]) - nowMin;
    if (diff < 0 || diff > withinMinutes) continue;
    if (!best || diff < best.diff) best = { event, diff };
  }
  return best;
}

/**
 * 지금 보여 줄 포즈 — 비/눈이 먼저, 그다음 추위(≤ 10°C, 아침 06~11시·영하 권·곧 외출 일정이면 우선),
 * 날씨가 평범하면 시간대 포즈. 날씨를 아직 모르면 시간대만 본다.
 */
function monchPoseFor(now = Date.now()) {
  const { hour } = seoulClock(now);
  const weather = state.weather || {};
  const raw = weather.temp;
  const hasTemp = raw !== null && raw !== undefined && raw !== '' && Number.isFinite(Number(raw));
  const temp = Number(raw);
  let id;
  if (weatherIsWet(weather)) {
    id = 'rain';
  } else if (hasTemp && temp <= 10 && ((hour >= 6 && hour < 11) || temp <= 3 || Boolean(nextEventWithin(now, 120)))) {
    id = 'cold';
  } else {
    id = poseIdForHour(hour);
  }
  return { id, src: MONCH_POSES[id].src, label: MONCH_POSES[id].label, advice: POSE_ADVICE[id] || '' };
}

/** 지금 포즈를 화면에 적용한다(같은 파일이면 src를 건드리지 않아 깜박이지 않는다). */
function applyMascotPose(now = Date.now()) {
  const img = $('#mascot-img');
  const pose = monchPoseFor(now);
  state.mascotPose = pose.id;
  if (!img || typeof img.setAttribute !== 'function') return pose;
  if (img.getAttribute('src') !== pose.src) img.setAttribute('src', pose.src);
  img.setAttribute('data-pose', pose.id);
  img.alt = `몬치치 — ${pose.label}`;
  return pose;
}

/* -------------------- 대기 화면 초상 — 기본은 원래 몬치치, 육아 때만 베비치치 */

/**
 * 대기 화면 오른쪽 슬롯의 아기 몬치치(베비치치) — 육아 타이머가 돌 때만 쓰는 한 장.
 * 평소 낮·밤·세탁기 안내는 모두 원래 몬치치(assets/monchhichi-cutout.png)가 나온다.
 */
const BEBICHICHI = {
  baby: { src: 'assets/bebichhichi-baby.png', label: '아기 곁의 베비치치' },
};

/** 세탁기·건조기가 방금 끝났다는 소식은 이만큼 대기 화면에 들고 있는다. */
const LAUNDRY_DONE_HOLD_MS = 30 * MINUTE_MS;
const LAUNDRY_KINDS = new Set(['washer', 'dryer']);

/**
 * 세탁기·건조기 지금 상태 — LG ThinQ 기기와 데모용 가상 세탁기를 함께 본다.
 * 돌아가는 기기가 있으면 그것부터, 없으면 방금 끝난 기기를 알린다.
 */
function laundrySnapshot(now = Date.now()) {
  const running = [];
  const finished = [];
  const runningKinds = new Set();
  const devices = Array.isArray(state.thinq && state.thinq.devices) ? state.thinq.devices : [];
  for (const device of devices) {
    if (!device) continue;
    const kind = String(device.kind || '');
    if (!LAUNDRY_KINDS.has(kind)) continue;
    if (device.online === false) continue;
    const summary = device.summary || {};
    if (!summary.running) continue;
    runningKinds.add(kind);
    running.push({
      kind,
      name: device.alias || (kind === 'dryer' ? '건조기' : '세탁기'),
      remainMinutes: Number.isFinite(Number(summary.remainMinutes)) ? Number(summary.remainMinutes) : null,
    });
  }
  // 데모 모드의 가상 세탁기도 같은 규칙으로 본다(ThinQ 기기가 있으면 겹치지 않게 건너뛴다).
  if (!runningKinds.has('washer') && state.washer) {
    if (state.washer.status === 'running') {
      running.push({ kind: 'washer', name: '세탁기', remainMinutes: null });
      runningKinds.add('washer');
    } else if (state.washer.status === 'done') {
      finished.push({ kind: 'washer', name: '세탁기' });
      runningKinds.add('washer');
    }
  }
  const at = Number(state.thinq && state.thinq.lastLaundryDoneAt) || 0;
  if (at && now - at >= 0 && now - at < LAUNDRY_DONE_HOLD_MS) {
    const kind = String((state.thinq && state.thinq.lastLaundryKind) || 'washer');
    if (!runningKinds.has(kind)) {
      finished.push({
        kind,
        name: (state.thinq && state.thinq.lastLaundryName) || (kind === 'dryer' ? '건조기' : '세탁기'),
      });
    }
  }
  return { running, finished };
}

/** 세탁·건조 안내 말풍선 — 남은 시간이나 완료를 사람 말로. */
function laundryLine(snapshot) {
  const running = snapshot && Array.isArray(snapshot.running) ? snapshot.running[0] : null;
  const done = snapshot && Array.isArray(snapshot.finished) ? snapshot.finished[0] : null;
  const item = running || done;
  if (!item) return '';
  const dryer = item.kind === 'dryer';
  const icon = dryer ? '🌀' : '🧺';
  if (running) {
    const raw = item.remainMinutes;
    const remain = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    const left = Number.isFinite(remain)
      ? remain <= 0 ? '거의 다 됐어요' : `${Math.max(1, Math.round(remain))}분 남았어요`
      : '돌아가는 중이에요';
    return `${item.name} ${left} · 끝나면 알려 줄게요 ${icon}`;
  }
  return `${item.name} 끝났어요! ${dryer ? '보송보송한 빨래, 개어 둘까요?' : '빨래 널어 볼까요?'} ${icon}`;
}

/** 육아 타이머가 돌고 있으면 그 타이머에 맞춘 말풍선 — 없으면 빈 문자열. */
function babyCareLine(now = Date.now()) {
  const running = timerList().filter((timer) => timer && timer.running);
  if (!running.length) return '';
  const dueOf = (timer) => {
    const due = timerDueMs(timer, now);
    return due === null ? Number.POSITIVE_INFINITY : due;
  };
  const timer = running.slice().sort((a, b) => dueOf(a) - dueOf(b))[0];
  const due = timerDueMs(timer, now);
  const short = timer.short || timer.label || '육아';
  if (due !== null && due <= 0) return `${short} 시간이 지났어요! 지금 챙겨 줄까요 ${timer.icon}`;
  if (due !== null && due <= 30 * MINUTE_MS) return `${short} 시간이 ${fmtSpan(due, 'ceil')} 남았어요 · 같이 챙겨요 ${timer.icon}`;
  return `${short} 시간 재고 있어요 ${timer.icon} · ${fmtSpan(timerElapsedMs(timer, now), 'floor')}째 함께하는 중`;
}

/** 밤(22:00~06:30)·야간 모드인지 — 야간 모드를 직접 끄면 밤 인사도 쉰다. */
function standbyNightNow(now = Date.now()) {
  if (state.nightOverride === true) return true;
  if (state.nightOverride === false) return false;
  const minutes = minutesOfDaySeoul(now);
  return minutes >= 22 * 60 || minutes < 6 * 60 + 30;
}

/** 밤 인사 — 원래 몬치치의 밤 말풍선. */
function standbyNightLine() {
  return '밤이 늦었어요, 조용히 쉬세요 🌙';
}

/**
 * 낮 말풍선 — 두 시간 안 일정 → 오늘 D-day → 지금 포즈의 추천 멘트(비·추위·점심·책 등)
 * → 가까운 D-day → 날씨 순서로 원래 몬치치가 다정하게 말을 건넨다.
 */
function monchDayLine(now = Date.now()) {
  const soon = nextEventWithin(now, 120);
  if (soon) {
    const left = soon.diff <= 5 ? '곧' : `${soon.diff}분 뒤`;
    return `${left} ${soon.event.time} ${soon.event.title} 일정이 있어요 ⏰`;
  }
  const items = Array.isArray(state.dday) ? state.dday : [];
  let nearest = null;
  for (const item of items) {
    if (!item || !item.date) continue;
    const diff = Number.isFinite(Number(item.diffDays)) ? Number(item.diffDays) : diffDaysLocal(item.date, now);
    if (diff === 0) return `오늘은 ${item.title} 날이에요! 다 같이 축하해요 🎉`;
    if (diff > 0 && (!nearest || diff < nearest.diff)) nearest = { item, diff };
  }
  // 지금 포즈(비·추위·점심·책 등)에 맞춘 추천 멘트는 원래 몬치치의 대표 말풍선이다.
  const pose = monchPoseFor(now);
  if (pose.advice) return pose.advice;
  const weather = state.weather || {};
  const hasTemp = weather.temp !== null && weather.temp !== undefined && weather.temp !== '' && Number.isFinite(Number(weather.temp));
  const place = weather.place || '대구';
  const cond = weather.cond || '맑음';
  const temp = hasTemp ? `${Math.round(Number(weather.temp))}°` : '';
  if (nearest && nearest.diff <= 30) {
    return `${nearest.item.title} ${ddayLabelOf(nearest.item, now)} · 잊지 마세요 🧸`;
  }
  return `${place} ${cond} ${temp} · 오늘도 다정하게 함께할게요 🧸`;
}

/**
 * 지금 대기 화면에 보여 줄 초상과 말풍선.
 * 육아 타이머(수유·유축·이유식 등)가 돌 때만 베비치치, 그 밖의 세탁 안내·밤·낮은 원래 몬치치.
 */
function standbySituationFor(now = Date.now()) {
  const baby = babyCareLine(now);
  if (baby) {
    return { id: 'baby', src: BEBICHICHI.baby.src, label: BEBICHICHI.baby.label, bubble: baby, state: 'running' };
  }
  const laundry = laundrySnapshot(now);
  if (laundry.running.length || laundry.finished.length) {
    return {
      id: 'laundry',
      src: MONCH_POSES.base.src,
      label: '빨래 안내',
      bubble: laundryLine(laundry),
      state: laundry.running.length ? 'running' : 'done',
    };
  }
  if (standbyNightNow(now)) {
    return { id: 'night', src: MONCH_POSES.base.src, label: '밤', bubble: standbyNightLine(now), state: 'idle' };
  }
  return { id: 'day', src: MONCH_POSES.base.src, label: '기본', bubble: monchDayLine(now), state: 'idle' };
}

/**
 * 상황에 맞춰 사진과 말풍선을 바꾼다(같은 사진이면 src를 건드리지 않는다).
 * is-bebi(둥근 카드 초상 스타일)는 실제 아기 몬치치 사진이 뜰 때만 붙인다.
 */
function applyStandbySituation(now = Date.now()) {
  const sit = standbySituationFor(now);
  state.mascotSituation = sit.id;
  const isBebi = sit.id === 'baby';
  const stage = $('.mascot-stage');
  if (stage && stage.classList) stage.classList.toggle('is-bebi', isBebi);
  const img = $('#mascot-img');
  if (!img || typeof img.setAttribute !== 'function') return sit;
  if (img.getAttribute('src') !== sit.src) img.setAttribute('src', sit.src);
  img.setAttribute('data-pose', isBebi ? 'bebi-baby' : 'base');
  img.setAttribute('data-situation', sit.id);
  img.alt = isBebi ? `베비치치 — ${sit.label}` : `몬치치 — ${sit.label}`;
  img.hidden = false;
  if (img.style) img.style.display = '';
  return sit;
}

/** 대기 화면이면 상황별 초상(기본 몬치치·육아 때 베비치치), 제어판이면 기존 9가지 포즈. */
function applyMascotLook(now = Date.now()) {
  if (state.panel === 'standby') return applyStandbySituation(now);
  const img = $('#mascot-img');
  if (img && typeof img.removeAttribute === 'function') img.removeAttribute('data-situation');
  const stage = $('.mascot-stage');
  if (stage && stage.classList) stage.classList.remove('is-bebi');
  return applyMascotPose(now);
}

let mascotBoopTimer = null;
const MASCOT_BOOP_LINES = [
  '히히, 불렀어? 🙌',
  '오늘도 잘하고 있어요! ✨',
  '필요한 게 있으면 말로 부탁해요!',
  '몸 따뜻하게 하고 있어요 🧡',
];

/** 몬치치를 톡 치면 말풍선으로 반응하고, 잠시 뒤 지금 상황(포즈·베비치치)으로 돌아간다. */
function mascotBoop() {
  const line = MASCOT_BOOP_LINES[Math.floor(Math.random() * MASCOT_BOOP_LINES.length)];
  // 대기 화면에서는 지금 초상(몬치치·베비치치)을 그대로 두고 말풍선만 반응한다.
  if (state.panel !== 'standby') {
    const img = $('#mascot-img');
    state.mascotPose = 'base';
    if (img && typeof img.setAttribute === 'function') {
      img.setAttribute('src', MONCH_POSES.base.src);
      img.setAttribute('data-pose', 'base');
      img.hidden = false;
      if (img.style) img.style.display = '';
    }
  }
  setBubble('idle', line);
  if (mascotBoopTimer) clearTimeout(mascotBoopTimer);
  mascotBoopTimer = setTimeout(() => {
    mascotBoopTimer = null;
    applyMascotLook();
    setStandbyBubble();
  }, 5000);
  return undefined;
}

function bindEvents() {
  document.addEventListener('click', (event) => {
    const el = event.target.closest('[data-act]');
    if (!el) return;
    if (el.tagName === 'INPUT') return;
    const act = el.dataset.act;
    if (!act) return;
    event.preventDefault();
    handleAction(act, el);
  });
  document.addEventListener('input', (event) => {
    const target = event.target;
    if (target && target.id === 'light-slider') {
      const value = Number(target.value);
      state.light.brightness = value;
      state.light.on = value > 0;
      target.style.setProperty('--fill', `${value}%`);
      const pct = $('#light-pct');
      if (pct) pct.textContent = String(value);
      const chip = $('#light-state');
      if (chip) {
        chip.dataset.on = String(state.light.on);
        chip.textContent = state.light.on ? '켜짐' : '꺼짐';
      }
    }
  });

  document.addEventListener('change', (event) => {
    const target = event.target;
    if (target && target.id === 'light-slider') {
      setBrightness(Number(target.value));
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (listening) stopListening();
    if ($('#log-sheet') && !$('#log-sheet').hidden) closeLogSheet();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopListening();
      stopFrameRotation();
      Wake.handleVisibility(true);
      return;
    }
    Wake.handleVisibility(false);
    resumeSync();
  });

  // Safari는 탭을 오래 두었다가 돌아오면 setInterval을 멈춰 둔다. 돌아오는 길이 여러 가지라 모두 잡는다.
  for (const name of ['pageshow', 'focus', 'online']) {
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(name, () => { resumeSync(); });
    }
  }

  // 제어판에서 손을 떼고 60초가 지나면 액자로 돌아간다.
  document.addEventListener('pointerdown', noteActivity, { passive: true });
  document.addEventListener('keydown', noteActivity);
  document.addEventListener('input', noteActivity);

  $('#frame-file')?.addEventListener('change', async (event) => {
    const input = event && event.target ? event.target : null;
    const files = input && input.files ? Array.from(input.files) : [];
    if (input) input.value = '';
    if (!files.length) return;
    // 한 번에 여러 장을 골라도 차례로 올린다(서버는 한 장씩 받는다).
    let done = 0;
    for (const file of files) {
      const uploaded = await uploadPhotoFile(file);
      if (uploaded) done += 1;
    }
    if (files.length > 1) toast(`${files.length}장 중 ${done}장을 액자에 올렸어요`);
  });

  // 사진 고르기 창을 여는 click()은 화면의 빈 곳 터치가 아니라서 제어판을 열면 안 된다.
  // 이 신호가 #standby-left까지 버블링되어 제어판이 열리던 문제를 막는다.
  $('#frame-file')?.addEventListener('click', (event) => {
    if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
  });

  // 사진을 못 읽었을 때(파일이 지워짐·끊긴 업로드) 빈 칸 대신 다음 사진으로 넘어간다.
  $('#frame-photo')?.addEventListener('error', (event) => {
    const target = event && event.target ? event.target : null;
    const src = target && typeof target.getAttribute === 'function' ? target.getAttribute('src') : '';
    framePhotoFailed(src);
  });

  // 몬치치를 톡 치면 기본 포즈로 반응한다(5초 뒤 상황 포즈로 복귀).
  $('#mascot-card')?.addEventListener('click', () => mascotBoop());

  $('#frame-interval')?.addEventListener('change', (event) => {
    const target = event && event.target ? event.target : null;
    if (target) setFrameInterval(target.value);
  });

  $('#timetree-mode')?.addEventListener('change', () => {
    timetreeDirty = true;
    syncTimetreePanes();
  });

  $('#routine-device')?.addEventListener('change', () => renderRoutineActions());
  $('#routine-action')?.addEventListener('change', () => syncRoutineForm());
  $('#routine-repeat')?.addEventListener('change', () => syncRoutineForm());

  document.addEventListener('input', (event) => {
    const target = event && event.target ? event.target : null;
    if (target && ['timetree-cookie', 'timetree-ics-url', 'timetree-interval'].includes(target.id)) timetreeDirty = true;
  });

  $('#timetree-ics-file')?.addEventListener('change', async (event) => {
    const input = event && event.target ? event.target : null;
    const file = input && input.files && input.files[0] ? input.files[0] : null;
    if (!file) return;
    if (Number(file.size) > 200 * 1024) {
      toast('ICS 파일이 너무 커요. 200KB 이하 .ics 파일을 올려 주세요.', 'warn');
      return;
    }
    try {
      const text = await file.text();
      if (!text || !String(text).includes('BEGIN:VEVENT')) {
        toast('.ics 파일 내용이 아니에요. 타임트리에서 받은 .ics 파일을 올려 주세요.', 'warn');
        return;
      }
      pendingIcsText = text;
      timetreeDirty = true;
      const hint = $('#timetree-ics-state');
      if (hint) hint.textContent = `${file.name} 파일을 읽었어요. ‘설정 저장’을 누르면 서버에 저장하고 일정을 맞춰요.`;
    } catch (_) {
      toast('ICS 파일을 읽지 못했어요.', 'warn');
    }
  });

  // 대기 화면 왼쪽의 빈 곳·카드를 한 번 터치하면 제어판이 열린다.
  // 단, 버튼·입력·모달·액자 하단 바 같은 조작 요소에서는 열리지 않아야 한다
  // (사진 고르기 input의 click()이 버블링되어 제어판이 같이 열리던 문제의 재발 방지).
  $('#standby-left')?.addEventListener('click', (event) => {
    const target = event && event.target;
    if (!target || typeof target.closest !== 'function') return;
    if (event.defaultPrevented) return;
    if (target.closest('[data-act], [data-no-control], button, a, input, label, select, textarea, option')) return;
    if (target.closest('.frame-footer')) return;
    if (target.closest('.frame-manage')) return;
    // 사진 액자 모드에서는 하단 바 외의 빈 곳으로는 제어판을 열지 않는다(사진 자체만 연다).
    if (state.standbyTab === 'photo') return;
    setPanel('control');
  });
}

async function boot() {
  renderAll();
  startClock();
  initMascot();
  Heard.init();
  initVoice();
  initWake();
  initLogSheet();
  initStandbyForm();
  bindEvents();
  setPanel('standby');
  setBubble('idle');
  applyNightMode();
  renderBabySummary();

  setInterval(tickTimers, CONFIG.timerTickMs);

  await detectBackend();
  // 2단계 오디오 — 서버에 Gemini 키가 있는지 확인해 두고, 없으면 녹음하지 않고 브라우저 인식만 쓴다.
  VoiceAudio.load();
  renderWeather();
  await loadWeather();
  await loadOffice();
  await loadTimetreeStatus();
  await loadThinq();
  await loadHomebrain();
  await loadHA();
  await loadThinqEnergy({ quiet: true });
  await loadRoutines();
  await loadMacrodroid();
  await loadStandby();
  setStandbyBubble();

  setInterval(() => {
    if (!document.hidden) detectBackend();
  }, CONFIG.statusPollMs);

  setInterval(() => {
    if (!document.hidden) loadOffice();
  }, CONFIG.officePollMs);

  setInterval(() => {
    if (!document.hidden && !relayPending.size) refreshTimers();
  }, CONFIG.timerPollMs);

  setInterval(() => {
    if (!document.hidden) loadStandby();
  }, CONFIG.standbyPollMs);

  setInterval(() => {
    if (!document.hidden) loadTimetreeStatus();
  }, CONFIG.statusPollMs);

  setInterval(() => {
    if (!document.hidden) loadThinq();
  }, CONFIG.thinqPollMs);

  setInterval(() => {
    if (!document.hidden) loadHomebrain();
  }, CONFIG.homebrainPollMs);

  setInterval(() => {
    if (!document.hidden && state.ha.configured) loadHA();
  }, CONFIG.haPollMs);

  setInterval(() => {
    if (!document.hidden) loadThinqEnergy({ quiet: true });
  }, CONFIG.thinqEnergyPollMs);

  setInterval(() => {
    if (!document.hidden) loadRoutines();
  }, CONFIG.routinePollMs);

  setTimeout(() => {
    if (state.backend === 'demo') {
      toast('데모 모드예요. 왼쪽을 누르면 제어판이 열리고, 타이머를 눌러 보거나 말로 명령해 보세요!');
    }
  }, 1600);
}

window.HomeHub = {
  state,
  CONFIG,
  TTS,
  Wake,
  Heard,
  VoiceAudio,
  applyVoiceResponse,
  runText,
  parseCommand,
  handleText,
  handleAction,
  timerAction,
  timerView,
  localAlerts,
  applyTimers,
  applyBaby: renderBabySummary,
  localBabyStats,
  renderBabySummary,
  localTodayTimeline,
  renderTodayTimeline,
  nightModeOn,
  applyNightMode,
  toggleNightMode,
  undoTimerNow,
  demoUndoTimer,
  backdateTimer,
  logTimerNow,
  openLogSheet,
  closeLogSheet,
  renderVoiceChips,
  showVoiceLive,
  setPanel,
  setStandbyTab,
  applyStandby,
  loadStandby,
  renderStandby,
  ddayLabel: ddayLabelOf,
  diffDaysLocal,
  standbyTimerBadges,
  todayEvents,
  upcomingEvents,
  weekDayLabelLocal,
  renderWeek,
  renderSchedule,
  isTimetreeEvent,
  renderTimetree,
  renderTodaySource,
  loadTimetreeStatus,
  saveTimetreeSettings,
  syncTimetreeNow,
  syncTimetreePanes,
  loadThinq,
  renderThinq,
  loadHomebrain,
  renderHomebrain,
  homebrainControl,
  homebrainSlots,
  homebrainRoomName,
  loadHA,
  renderHA,
  checkHAHealth,
  haControl,
  haDeviceById,
  loadThinqEnergy,
  renderThinqCountdowns,
  handleThinqEvents,
  showThinqBanner,
  hideThinqBanner,
  thinqTemperature,
  thinqMode,
  thinqWind,
  thinqCourse,
  thinqFridgeTemperature,
  thinqPower,
  renderDirect: renderDirectGrid,
  directCards,
  thinqHasDevices,
  framePhotos,
  framePhotoFailed,
  nextUsablePhotoIndex,
  preloadFramePhotos,
  monchPoseFor,
  poseIdForHour,
  seoulClock,
  nextEventWithin,
  applyMascotPose,
  BEBICHICHI,
  standbySituationFor,
  applyStandbySituation,
  applyMascotLook,
  laundrySnapshot,
  laundryLine,
  babyCareLine,
  standbyNightNow,
  standbyNightLine,
  monchDayLine,
  mascotBoop,
  setStandbyBubble,
  openFrameView,
  renderStandbyWeather,
  syncFrameInterval,
  setFrameInterval,
  nextPhotoIndex,
  prevPhotoIndex,
  stepFrame,
  uploadPhotoFile,
  saveDday,
  saveEvent,
  removeDdayItem,
  removeEventItem,
  resumeSync,
  pendingKeyForCommand,
  applyAppDevices,
  appPower,
  applyRoutines,
  loadRoutines,
  renderRoutines,
  loadMacrodroid,
  renderMacrodroid,
  saveMacrodroid,
  clearMacrodroid,
  rotateMacrodroidSecret,
  testMacrodroid,
  copyMacroIdentifier,
  renderRoutineDevices,
  renderRoutineActions,
  syncRoutineForm,
  routineFormPayload,
  routineDayToggle,
  routineAdd,
  routineToggle,
  routineDelete,
  get panel() { return state.panel; },
  get pendingRelayCount() { return relayPending.size; },
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
