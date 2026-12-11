/* Monchhichi 2D living-room stage — pure static web, no build tools.
 * Calls the existing home-hub server with relative paths (/api/...) so the
 * same files can be dropped onto the hub and start working.
 * When the APIs are unreachable, it silently falls back to local data.
 * Nothing developer-facing is shown on screen.
 *
 * Character images: the real Monchhichi PNGs live in assets/motions/
 * (idle.png, washer.png, dryer.png, baby.png, tv.png, ac.png).
 * Each motion names its PNG in motions.json. If a PNG is missing, only a
 * or fails to load, shows only a plain neutral shape — never a drawing.
 */
'use strict';

/* ------------------------------------------------------------------ */
/* Motion registry — adding a pack to assets/motions/ registers a     */
/* new motion. motions.json is the pack manifest; MOTIONS below is     */
/* the built-in registry (same shape, loaded first).                  */
/* A motion = { id, nameKo, trigger, target, image, steps[], voice }  */
/* steps: { at: 'washer'|'dryer'|'crib'|'tv'|'ac'|'center',           */
/*          pose: 'busy'|'happy'|'idle', image?, text, ms,            */
/*          show?: 'basket'…, hide?: 'basket'… }                      */
/* ------------------------------------------------------------------ */
const MOTIONS = {
  idle: {
    id: 'idle', nameKo: '대기 — 거실을 어슬렁', trigger: 'idle',
    target: 'center', image: 'assets/motions/idle.png', voice: '',
    steps: [{ at: 'center', pose: 'idle', text: '', ms: 1000 }],
  },
  washer_done: {
    id: 'washer_done', nameKo: '세탁기 종료 — 빨래 꺼내 건조기에 넣기',
    trigger: 'GET /api/thinq/events · washer finished',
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
    trigger: 'GET /api/thinq/events · dryer finished',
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
    trigger: 'GET /api/baby · feeding timer due',
    target: 'crib', image: 'assets/motions/baby.png',
    voice: '베이비 몬치치 밥 먹을 시간! 분유 줄게요.',
    steps: [
      { at: 'crib', pose: 'busy', text: '분유를 준비하는 중…', ms: 1400, show: 'bottle' },
      { at: 'crib', pose: 'busy', text: '베이비 몬치치에게 분유를 주고 있어요', ms: 2000 },
      { at: 'crib', pose: 'happy', text: '냠냠! 잘 먹었어요', ms: 1600, hide: 'bottle' },
    ],
  },
  tv_ac: {
    id: 'tv_ac', nameKo: 'TV / 에어컨 조작 — 리모컨 + 바람 쐬기',
    trigger: 'POST /api/command · tv / ac',
    target: 'tv', image: 'assets/motions/tv.png',
    voice: '리모컨으로 TV를 켤게요. 에어컨 바람도 시원해요!',
    steps: [
      { at: 'tv', pose: 'busy', text: '몬치치가 리모컨을 들고 있어요', ms: 1400, show: 'remote' },
      { at: 'tv', pose: 'happy', text: 'TV를 켰어요!', ms: 1200, hide: 'remote' },
      { at: 'ac', pose: 'happy', text: '에어컨 바람 쐬는 중… 시원해요', ms: 1800, image: 'assets/motions/ac.png' },
    ],
  },
};

/* Local fallback state, used only when the hub APIs are unreachable. */
const MOCK_STATUS = {
  appliances: {
    washer: { state: 'done', remainingMin: 0 },
    dryer: { state: 'idle', remainingMin: 0 },
    tv: { power: 'off' },
    ac: { power: 'on', temp: 24, mode: 'cool' },
  },
  timers: [{ name: '수유', dueInMin: 30 }],
  baby: { lastFeed: '2시간 전', nextFeed: '30분 후', sleep: '낮잠 중' },
  monchhichi: { mood: 'happy', level: 3, xp: 120 },
};

let running = false;
const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- Character image ----------------
 * Loads the motion's PNG from assets/motions/. If the file is missing
 * or fails to load, shows only a plain neutral shape — never a drawing.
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
  // A fully transparent placeholder PNG has no visible pixels; the
  // neutral shape is the honest stand-in until real PNGs are dropped in.
  if (charImg.naturalWidth <= 1) { charImg.hidden = true; charFallback.hidden = false; }
  else { charFallback.hidden = true; }
});

/* ---------------- API client ----------------
 * All calls use relative paths, exactly as specified.
 * Assumptions about response fields are in README.md (unverified).
 * Failures are silent on screen; local data is used instead.
 */
async function apiGet(path) {
  try {
    const res = await fetch(path, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch (e) {
    return null;
  }
}
async function apiPost(path, body) {
  try {
    const res = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json().catch(() => ({}));
  } catch (e) {
    return null;
  }
}

/* ---------------- State rendering (stage only) ---------------- */
function renderState(s) {
  const a = s.appliances || {};
  const tv = $('#tvScreen');
  tv.textContent = a.tv && a.tv.power === 'on' ? '몬치치 채널 방영 중' : '꺼짐';
  tv.classList.toggle('on', !!(a.tv && a.tv.power === 'on'));
  $('#acTemp').textContent = a.ac && a.ac.temp != null ? a.ac.temp + '°C' : '—';
  $('#wind').hidden = !(a.ac && a.ac.power === 'on');
  document.querySelector('#washer .machine-door').classList.toggle('done', !!(a.washer && a.washer.state === 'done'));
  document.querySelector('#dryer .machine-door').classList.toggle('done', !!(a.dryer && a.dryer.state === 'done'));
}

async function refreshStatus() {
  const status = await apiGet('/api/status');
  renderState(status || MOCK_STATUS);
  await apiGet('/api/thinq');
  await apiGet('/api/timers');
  await apiGet('/api/baby');
}

/* Poll /api/thinq/events for completion events (silent fallback). */
async function pollEvents() {
  const events = await apiGet('/api/thinq/events');
  if (!events) return;
  const list = Array.isArray(events) ? events : (events.events || []);
  for (const ev of list) {
    if (ev.type === 'washer_done' || (ev.device === 'washer' && ev.event === 'done')) playScene('washer_done');
    if (ev.type === 'dryer_done' || (ev.device === 'dryer' && ev.event === 'done')) playScene('dryer_done');
  }
}

/* ---------------- Voice / TTS ---------------- */
async function speak(text) {
  if (!text) return;
  try {
    const res = await fetch('/api/tts?text=' + encodeURIComponent(text));
    if (res.ok) {
      const blob = await res.blob();
      new Audio(URL.createObjectURL(blob)).play().catch(() => {});
      return;
    }
    throw new Error('HTTP ' + res.status);
  } catch (e) {
    if ('speechSynthesis' in window) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ko-KR';
      speechSynthesis.speak(u);
    }
  }
}

function showSpeech(text) {
  const el = $('#speech');
  if (!text) { el.hidden = true; el.textContent = ''; return; }
  el.hidden = false; el.textContent = text;
}
function toast(text) {
  const el = $('#toast');
  el.hidden = false; el.textContent = text;
  setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------------- Scene player ----------------
 * Every scene moves Monchhichi himself (never just an icon).
 */
async function playScene(id) {
  const motion = MOTIONS[id];
  if (!motion || running) return;
  running = true;
  const mon = $('#monchhichi');
  setCharacterImage(motion.image);
  showSpeech(motion.voice);
  if (motion.voice) speak(motion.voice);

  for (const step of motion.steps) {
    if (step.image) setCharacterImage(step.image);
    mon.className = 'monchhichi ' + (step.pose || 'idle') + ' at-' + step.at;
    if (step.show) document.getElementById(step.show).hidden = false;
    if (step.hide) document.getElementById(step.hide).hidden = true;
    if (step.text) showSpeech(step.text);
    if (id === 'tv_ac' && step.text && step.text.includes('TV를 켰어요')) {
      $('#tvScreen').textContent = '몬치치 채널 방영 중';
      $('#tvScreen').classList.add('on');
    }
    await sleep(step.ms || 1200);
  }
  if (id === 'washer_done') toast('세탁 완료 → 건조기 가동');
  if (id === 'dryer_done') toast('건조 완료 알림을 보냈어요');
  if (id === 'baby_feed') toast('수유 기록을 저장했어요');
  await sleep(600);
  mon.className = 'monchhichi idle';
  setCharacterImage(MOTIONS.idle.image);
  showSpeech('');
  running = false;
}

/* ---------------- Motion packs ---------------- */
async function loadMotionPacks() {
  try {
    const res = await fetch('assets/motions/motions.json');
    if (res.ok) {
      const extra = await res.json();
      const list = Array.isArray(extra) ? extra : (extra.motions || []);
      for (const m of list) if (!MOTIONS[m.id]) MOTIONS[m.id] = m;
    }
  } catch (e) { /* built-in registry remains */ }
}

/* ---------------- Wiring ---------------- */
document.querySelectorAll('[data-scene]').forEach((b) =>
  b.addEventListener('click', () => playScene(b.dataset.scene)));
document.querySelectorAll('[data-command]').forEach((b) =>
  b.addEventListener('click', async () => {
    const cmd = JSON.parse(b.dataset.command);
    await apiPost('/api/command', cmd);
    if (cmd.device === 'tv' && cmd.action === 'toggle') playScene('tv_ac');
    if (cmd.device === 'ac') {
      const s = await apiGet('/api/status');
      renderState(s || MOCK_STATUS);
    }
    toast('명령을 보냈어요');
  }));
$('#voiceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#voiceInput').value.trim();
  if (!text) return;
  $('#voiceAnswer').textContent = '생각 중…';
  const res = await apiPost('/api/voice', { text });
  const answer = res && (res.answer || res.text)
    ? res.answer || res.text
    : '음… 지금은 대답을 못 들었어요.';
  $('#voiceAnswer').textContent = answer;
  speak(answer);
});

/* Boot */
loadMotionPacks();
setCharacterImage(MOTIONS.idle.image);
renderState(MOCK_STATUS);
refreshStatus();
setInterval(pollEvents, 15000);
setInterval(refreshStatus, 60000);
