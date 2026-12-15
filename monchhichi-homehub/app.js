/* Monchhichi 2D living-room stage — pure static web, no build tools.
 *
 * 실제 홈허브 서버(lib/app.mjs)의 API에 그대로 붙는다. 주소는 모두 상대 경로라
 * 같은 서버에서 `/monchhichi-homehub/`로 열면 바로 살아난다.
 *
 *   GET  /api/status        기기(TV·에어컨·세탁기) 상태 · 육아 타이머 요약
 *   GET  /api/thinq         LG ThinQ 실기기 카드(세탁기·건조기 상태 문구)
 *   GET  /api/thinq/events  가전 운전 완료 알림(세탁기·건조기 → 무대 연출)
 *   POST /api/command       실제 기기 제어 { route, target, action, params }
 *   POST /api/voice         "몬치치에게 말 걸기" → speech(대답)
 *   POST /api/tts           대답을 소리로(실패하면 브라우저 음성)
 *
 * 서버에 닿지 않으면 화면은 조용히 연출만 하고, 아래 상태 줄에 그 사실만 적는다.
 * 개발자용 배너·로그 패널은 화면에 두지 않는다.
 */
'use strict';

/* ------------------------------------------------------------------ */
/* Motion registry — 캐릭터 PNG는 assets/motions/ 안에 있다.          */
/* A motion = { id, nameKo, trigger, target, image, steps[], voice }  */
/* steps: { at: 'washer'|'dryer'|'crib'|'tv'|'ac'|'center',            */
/*          pose: 'busy'|'happy'|'idle', image?, text, ms,             */
/*          show?: 'basket'…, hide?: 'basket'… }                       */
/* ------------------------------------------------------------------ */
const MOTIONS = {
  idle: {
    id: 'idle', nameKo: '대기 — 거실을 어슬렁', trigger: 'idle',
    target: 'center', image: 'assets/motions/idle.png', voice: '',
    steps: [{ at: 'center', pose: 'idle', text: '', ms: 1000 }],
  },
  washer_done: {
    id: 'washer_done', nameKo: '세탁기 종료 — 빨래 꺼내 건조기에 넣기',
    trigger: 'GET /api/thinq/events · kind:washer',
    target: 'washer', image: 'assets/motions/washer.png',
    voice: '세탁 다 됐어요! 빨래 꺼내서 건조기에 넣을게요.',
    steps: [
      { at: 'washer', pose: 'busy', text: '세탁기 문을 여는 중…', ms: 1400, show: 'basket' },
      { at: 'washer', pose: 'busy', text: '몬치치가 빨래를 꺼내고 있어요', ms: 1600 },
      { at: 'dryer', pose: 'busy', text: '건조기로 옮기는 중…', ms: 1400 },
      { at: 'dryer', pose: 'happy', text: '건조기에 쏙! 이제 말릴게요', ms: 1600, hide: 'basket' },
    ],
  },
  dryer_done: {
    id: 'dryer_done', nameKo: '건조기 종료 — 빨래 개기 + 완료 알림',
    trigger: 'GET /api/thinq/events · kind:dryer',
    target: 'dryer', image: 'assets/motions/dryer.png',
    voice: '건조 다 됐어요! 빨래를 개서 정리할게요.',
    steps: [
      { at: 'dryer', pose: 'busy', text: '건조기 문을 여는 중…', ms: 1400 },
      { at: 'dryer', pose: 'busy', text: '몬치치가 빨래를 개고 있어요', ms: 1800, show: 'folded' },
      { at: 'center', pose: 'happy', text: '다 개었어요! 완료 알림 보냈어요', ms: 1600 },
    ],
  },
  baby_feed: {
    id: 'baby_feed', nameKo: '아기 수유 / 이유식 — 베이비 몬치치에게 먹이기',
    trigger: 'GET /api/status · timerAlerts(feeding due)',
    target: 'crib', image: 'assets/motions/baby.png',
    voice: '베이비 몬치치 밥 먹을 시간! 분유 줄게요.',
    steps: [
      { at: 'crib', pose: 'busy', text: '분유를 준비하는 중…', ms: 1400, show: 'bottle' },
      { at: 'crib', pose: 'busy', text: '베이비 몬치치에게 분유를 주고 있어요', ms: 2000 },
      { at: 'crib', pose: 'happy', text: '냠냠! 잘 먹었어요', ms: 1600, hide: 'bottle' },
    ],
  },
  tv_on: {
    id: 'tv_on', nameKo: 'TV 조작 — 리모컨으로 켜기',
    trigger: 'POST /api/command · thinqapp tv toggle',
    target: 'tv', image: 'assets/motions/tv.png',
    voice: '리모컨으로 TV 켤게요.',
    steps: [
      { at: 'tv', pose: 'busy', text: '몬치치가 리모컨을 들고 있어요', ms: 1400, show: 'remote' },
      { at: 'tv', pose: 'happy', text: 'TV를 켰어요!', ms: 1400, hide: 'remote' },
    ],
  },
  ac_on: {
    id: 'ac_on', nameKo: '에어컨 — 시원한 바람 쐬기',
    trigger: 'POST /api/command · thinq climate.living_aircon turn_on',
    target: 'ac', image: 'assets/motions/ac.png',
    voice: '에어컨 켤게요. 시원하게 해 드릴게요!',
    steps: [
      { at: 'ac', pose: 'busy', text: '리모컨으로 에어컨을 켜는 중…', ms: 1400, show: 'remote' },
      { at: 'ac', pose: 'happy', text: '에어컨 바람 쐬는 중… 시원해요', ms: 1800, hide: 'remote' },
    ],
  },
};

/* 알림을 다시 연출하지 않기 위한 기억(새로 고침해도 유지). */
const SEEN_KEY = 'monchhichi.seen';
const SCENE_TEXT = { washer_done: '세탁 완료 — 건조기에 넣을게요', dryer_done: '건조 완료 — 빨래 개었어요', baby_feed: '수유 시간이에요' };

const $ = (selector) => document.querySelector(selector);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const stage = {
  status: null,
  thinq: null,
  seen: loadSeen(),
  running: false,
  online: null,
};

/* ---------------- 알림 기억 ---------------- */
function loadSeen() {
  try {
    const raw = window.localStorage.getItem(SEEN_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((v) => typeof v === 'string').slice(-40) : []);
  } catch (e) {
    return new Set();
  }
}
function remember(key) {
  stage.seen.add(key);
  try {
    window.localStorage.setItem(SEEN_KEY, JSON.stringify([...stage.seen].slice(-40)));
  } catch (e) { /* 저장을 못 해도 연출은 계속한다 */ }
}

/* ---------------- Character image ----------------
 * motions/*.png는 실제 몬치치 사진이다. 파일이 없거나 못 읽으면
 * 얼굴 없는 중립 도형만 보여 준다(그림을 대신 그리지 않는다).
 */
const charImg = $('#charImg');
const charFallback = $('#charFallback');
function setCharacterImage(src) {
  if (!src) { charImg.hidden = true; charFallback.hidden = false; return; }
  charFallback.hidden = true;
  charImg.hidden = false;
  if (charImg.getAttribute('src') !== src) charImg.src = src;
}
charImg.addEventListener('error', () => {
  charImg.hidden = true;
  charFallback.hidden = false;
});
charImg.addEventListener('load', () => {
  if (charImg.naturalWidth <= 1) { charImg.hidden = true; charFallback.hidden = false; }
  else { charFallback.hidden = true; }
});

/* ---------------- API client ---------------- */
/**
 * 홈허브 키 — 메인 화면과 같은 localStorage 칸(homehub.apiKey)을 쓴다.
 * 같은 오리진이라 메인 화면에서 한 번 입력하면 여기도 바로 이어진다.
 */
const API_KEY_STORE = 'homehub.apiKey';
let apiKeyPromptAt = 0;
function apiKeyHeaders(extra) {
  const headers = { ...(extra || {}) };
  try {
    const key = window.localStorage.getItem(API_KEY_STORE);
    if (key) headers['X-Homehub-Key'] = key;
  } catch (e) { /* 저장소 없음 */ }
  return headers;
}
function askApiKey() {
  const t = Date.now();
  if (t - apiKeyPromptAt < 30_000) return '';
  if (typeof window.prompt !== 'function') return '';
  apiKeyPromptAt = t;
  const entered = window.prompt('홈허브 키를 입력해 주세요. (서버 HOMEHUB_API_KEY와 같은 값, 이 기기에만 저장돼요)');
  const key = typeof entered === 'string' ? entered.trim() : '';
  if (key) {
    try { window.localStorage.setItem(API_KEY_STORE, key); } catch (e) { /* noop */ }
  }
  return key;
}
async function apiGet(path, retried) {
  try {
    const res = await fetch(path, { headers: apiKeyHeaders({ Accept: 'application/json' }) });
    if (res.status === 401 && !retried && askApiKey()) return apiGet(path, true);
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    return null;
  }
}
/** POST는 늘 JSON으로 보낸다(서버가 JSON만 받는다 — 415 방지). */
async function apiPost(path, body, retried) {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: apiKeyHeaders({ 'Content-Type': 'application/json', Accept: 'application/json' }),
      body: JSON.stringify(body || {}),
    });
    if (res.status === 401 && !retried && askApiKey()) return apiPost(path, body, true);
    const data = await res.json().catch(() => null);
    return { ok: res.ok && (!data || data.ok !== false), status: res.status, data };
  } catch (e) {
    return { ok: false, status: 0, data: null };
  }
}

/* ---------------- 화면 그리기 ---------------- */
function setStageStatus(text) {
  const el = $('#stageStatus');
  if (el) el.textContent = text;
}

function setTv(on) {
  const screen = $('#tvScreen');
  if (!screen) return;
  screen.textContent = on ? '몬치치 채널 방영 중' : '꺼짐';
  screen.classList.toggle('on', Boolean(on));
  const box = $('#tv');
  if (box) box.classList.toggle('on', Boolean(on));
}

function setAc(ac) {
  const on = Boolean(ac && ac.on);
  const temp = ac && ac.temp != null ? `${ac.temp}°C` : '—';
  const tempEl = $('#acTemp');
  if (tempEl) tempEl.textContent = temp;
  const modeEl = $('#acMode');
  if (modeEl) modeEl.textContent = on ? (ac.mode || '냉방') : '꺼짐';
  const wind = $('#wind');
  if (wind) wind.hidden = !on;
  const box = $('#ac');
  if (box) box.classList.toggle('on', on);
}

/** 세탁기·건조기 — 문 표시와 상태 문구. */
function setMachine(selector, labelId, { text, done, running }) {
  const box = $(selector);
  if (!box) return;
  const door = box.querySelector('.machine-door');
  if (door) {
    door.classList.toggle('done', Boolean(done));
    door.classList.toggle('running', Boolean(running));
  }
  const label = document.getElementById(labelId);
  if (label) label.textContent = text;
}

function renderDevices(devices) {
  devices = devices || {};
  setTv(Boolean(devices.tv && devices.tv.on));
  setAc(devices.ac || {});
  const washer = devices.washer || {};
  if (washer.status === 'running') {
    const pct = Number(washer.progress);
    setMachine('#washer', 'washerState', { text: Number.isFinite(pct) && pct > 0 ? `세탁 중 ${pct}%` : '세탁기 · 세탁 중', running: true });
  } else if (washer.status === 'done') {
    setMachine('#washer', 'washerState', { text: '세탁기 · 세탁 완료', done: true });
  } else {
    setMachine('#washer', 'washerState', { text: '세탁기 · 대기' });
  }
}

/** ThinQ 실기기 카드 — 세탁기·건조기의 진짜 상태 문구. */
function renderThinq(payload) {
  const cards = payload && Array.isArray(payload.cards) ? payload.cards
    : payload && Array.isArray(payload.devices) ? payload.devices : [];
  const configured = !payload || payload.configured !== false;
  const washer = cards.find((c) => c && c.kind === 'washer');
  const dryer = cards.find((c) => c && c.kind === 'dryer');

  if (washer) setMachine('#washer', 'washerState', machineView(washer));
  // ThinQ가 없으면 세탁기는 /api/status의 가상 상태를 그대로 둔다(덮어쓰지 않는다).

  if (dryer) setMachine('#dryer', 'dryerState', machineView(dryer));
  else setMachine('#dryer', 'dryerState', { text: configured ? '건조기 · 상태 없음' : '건조기 · ThinQ 미연결' });
}

function machineView(card) {
  const alias = card.alias || '기기';
  if (card.online === false) return { text: `${alias} 연결 끊김` };
  const summary = card.summary || {};
  const text = card.stateText || '상태 확인';
  return {
    text: `${alias} · ${text}`,
    done: Boolean(summary.finished) || text.includes('완료'),
    running: Boolean(summary.running),
  };
}

function renderBaby(baby) {
  const el = $('#cribState');
  if (!el) return;
  if (!baby) { el.textContent = '베이비 몬치치'; return; }
  const sleeping = Boolean(baby.awake && baby.awake.sleeping);
  const feeding = baby.lastFeeding && baby.lastFeeding.text ? baby.lastFeeding.text : '';
  el.textContent = sleeping ? '자는 중' : (feeding ? `수유 ${feeding}` : '베이비 몬치치');
}

/* ---------------- 서버 상태 받기 ----------------
 * /api/status 한 번이면 기기·타이머·아기 요약이 다 온다.
 */
async function refreshStatus() {
  const payload = await apiGet('/api/status');
  if (!payload || payload.ok === false) {
    stage.online = false;
    setStageStatus('서버에 닿지 않아요 — 화면 연출만 돼요');
    return;
  }
  stage.online = true;
  stage.status = payload;
  renderDevices(payload.devices || {});
  renderBaby(payload.baby);
  maybeFeedScene(payload.timerAlerts);
  setStageStatus('홈허브와 연결됨');
}

async function refreshThinq() {
  const payload = await apiGet('/api/thinq');
  if (!payload) return;
  stage.thinq = payload;
  renderThinq(payload);
}

/* 수유 시간이 되면(알림 due·overdue) 베이비 장면을 한 번만 연출한다. */
function maybeFeedScene(alerts) {
  const list = Array.isArray(alerts) ? alerts : [];
  const feed = list.find((a) => a && a.id === 'feeding' && (a.level === 'due' || a.level === 'overdue'));
  if (!feed) return;
  const key = `feeding:${feed.nextDueAt || feed.id}`;
  if (stage.seen.has(key)) return;
  remember(key);
  playScene('baby_feed');
}

/* 가전 운전 완료 알림 — /api/thinq/events 는 같은 알림을 계속 돌려주므로 id로 한 번만. */
async function pollThinqEvents() {
  const payload = await apiGet('/api/thinq/events');
  if (!payload || !Array.isArray(payload.events)) return;
  const now = Date.now();
  for (const event of payload.events) {
    if (!event || typeof event !== 'object') continue;
    const id = event.id || `${event.deviceId || event.kind}:${event.at || ''}`;
    if (stage.seen.has(id)) continue;
    remember(id);
    const at = Date.parse(event.at);
    if (Number.isFinite(at) && now - at > 30 * 60 * 1000) continue; // 오래된 알림은 다시 연출하지 않는다
    if (event.kind === 'washer') playScene('washer_done');
    else if (event.kind === 'dryer') playScene('dryer_done');
  }
}

/* ---------------- 목소리 ---------------- */
async function speak(text) {
  if (!text) return;
  try {
    const res = await fetch('/api/tts', {
      method: 'POST',
      headers: apiKeyHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ text }),
    });
    if (res.ok) {
      const blob = await res.blob();
      new Audio(URL.createObjectURL(blob)).play().catch(() => {});
      return;
    }
    throw new Error('HTTP ' + res.status);
  } catch (e) {
    if ('speechSynthesis' in window) {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'ko-KR';
      speechSynthesis.speak(utterance);
    }
  }
}

function showSpeech(text) {
  const el = $('#speech');
  if (!el) return;
  if (!text) { el.hidden = true; el.textContent = ''; return; }
  el.hidden = false; el.textContent = text;
}
let toastTimer = null;
function toast(text) {
  const el = $('#toast');
  if (!el) return;
  el.hidden = false; el.textContent = text;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3600);
}

/* ---------------- 장면 연출 ----------------
 * 모든 장면은 몬치치가 직접 움직인다(아이콘만 바뀌지 않는다).
 */
async function playScene(id) {
  const motion = MOTIONS[id];
  if (!motion || stage.running) return;
  stage.running = true;
  const mon = $('#monchhichi');
  setCharacterImage(motion.image);
  showSpeech(motion.voice);
  if (motion.voice) speak(motion.voice);

  for (const step of motion.steps) {
    if (step.image) setCharacterImage(step.image);
    if (mon) mon.className = 'monchhichi ' + (step.pose || 'idle') + ' at-' + step.at;
    if (step.show) {
      const prop = document.getElementById(step.show);
      if (prop) prop.hidden = false;
    }
    if (step.hide) {
      const prop = document.getElementById(step.hide);
      if (prop) prop.hidden = true;
    }
    if (step.text) showSpeech(step.text);
    if (id === 'tv_on' && step.text && step.text.includes('TV를 켰어요')) setTv(true);
    if (id === 'ac_on' && step.text && step.text.includes('시원해요')) {
      const wind = $('#wind');
      if (wind) wind.hidden = false;
      const box = $('#ac');
      if (box) box.classList.add('on');
    }
    await sleep(step.ms || 1200);
  }
  if (SCENE_TEXT[id]) toast(SCENE_TEXT[id]);
  await sleep(600);
  if (mon) mon.className = 'monchhichi idle';
  setCharacterImage(MOTIONS.idle.image);
  showSpeech('');
  stage.running = false;
}

/* ---------------- 실제 기기 조작 ----------------
 * 서버의 명령 규격은 { route, target, action, params } 이다(lib/commands.mjs).
 */
function acToggleCommand() {
  const ac = (stage.status && stage.status.devices && stage.status.devices.ac) || {};
  if (ac.on) return { route: 'thinq', target: 'climate.living_aircon', action: 'turn_off' };
  const temperature = Number(ac.temp);
  return {
    route: 'thinq',
    target: 'climate.living_aircon',
    action: 'turn_on',
    params: { temperature: Number.isFinite(temperature) && temperature >= 18 ? temperature : 24 },
  };
}

const COMMANDS = {
  'tv-toggle': () => ({ route: 'thinqapp', target: 'tv', action: 'toggle' }),
  'ac-toggle': acToggleCommand,
  'washer-start': () => ({ route: 'thinq', target: 'sensor.living_washer', action: 'start' }),
  'dryer-start': () => ({ route: 'thinq', target: 'sensor.living_dryer', action: 'start' }),
};

async function runCommand(kind) {
  const build = COMMANDS[kind];
  if (!build) return;
  const command = build();
  const result = await apiPost('/api/command', command);
  const data = result.data || {};
  // 서버가 보낸 문구를 그대로 보여 준다 — 됐다고 말하지 않고, 안 됐으면 이유를 적는다.
  const message = data.message || data.speech || (result.status === 0 ? '서버에 닿지 못했어요.' : '명령을 보냈어요.');
  toast(message);
  if (data.speech) speak(data.speech);

  const applied = result.ok && !data.pending;
  if (applied && (kind === 'tv-toggle' || kind === 'ac-toggle')) playScene(kind === 'tv-toggle' ? 'tv_on' : 'ac_on');
  refreshStatus();
  refreshThinq();
}

/* ---------------- Motion packs ---------------- */
async function loadMotionPacks() {
  try {
    const res = await fetch('assets/motions/motions.json');
    if (res.ok) {
      const extra = await res.json();
      const list = Array.isArray(extra) ? extra : (extra.motions || []);
      for (const motion of list) if (motion && motion.id && !MOTIONS[motion.id]) MOTIONS[motion.id] = motion;
    }
  } catch (e) { /* 내장 목록만으로도 돈다 */ }
}

/* ---------------- 연결 ---------------- */
function bindControls() {
  document.querySelectorAll('[data-scene]').forEach((button) => {
    button.addEventListener('click', () => playScene(button.dataset.scene));
  });
  document.querySelectorAll('[data-do]').forEach((button) => {
    button.addEventListener('click', () => runCommand(button.dataset.do));
  });
  const form = $('#voiceForm');
  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = $('#voiceInput');
      const text = input && input.value ? input.value.trim() : '';
      if (!text) return;
      const answer = $('#voiceAnswer');
      if (answer) answer.textContent = '생각 중…';
      const result = await apiPost('/api/voice', { text });
      const data = result.data || {};
      const reply = data.speech || data.message || (result.status === 0 ? '서버에 닿지 못했어요.' : '음… 지금은 대답을 못 들었어요.');
      if (answer) answer.textContent = reply;
      speak(reply);
      if (input) input.value = '';
      refreshStatus();
    });
  }
}

function boot() {
  setCharacterImage(MOTIONS.idle.image);
  bindControls();
  loadMotionPacks();
  setStageStatus('서버 상태 확인 중…');
  refreshStatus();
  refreshThinq();
  pollThinqEvents();
  setInterval(() => { pollThinqEvents(); }, 10000);
  // 상태는 30초마다, ThinQ 기기 목록은 LG를 덜 부르도록 60초마다.
  setInterval(() => { refreshStatus(); }, 30000);
  setInterval(() => { refreshThinq(); }, 60000);
}

boot();
