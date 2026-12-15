/**
 * 기기·에이전트 상태 모델. 상태 객체는 store가 들고 있고,
 * 여기서는 응답용 스냅샷과 릴레이 결과 반영만 한다.
 */
import { clampNumber, iso } from './util.mjs';
import { APP_DEVICES, canonicalAction, deviceById, isAppDevice, publicDevice } from './thinq-app.mjs';

export const TV_SOURCES = {
  'hdmi 1': 'HDMI 1',
  'hdmi1': 'HDMI 1',
  'hdmi 2': 'HDMI 2',
  'hdmi2': 'HDMI 2',
  netflix: 'Netflix',
  넷플릭스: 'Netflix',
  youtube: 'YouTube',
  유튜브: 'YouTube',
  유투브: 'YouTube',
};

export const AC_MODES = ['냉방', '제습', '송풍', '자동', '난방'];

const WASHER_TOTAL_MS = 90 * 60_000;

export function createDefaultDevices() {
  return {
    light: { on: false, brightness: 70 },
    tv: { on: false, volume: 12, muted: false, input: 'HDMI 1' },
    ac: { on: false, temp: 24, mode: '냉방' },
    washer: { status: 'idle', progress: 0 },
    pc: { status: 'off' },
    car: { engine: false, locked: true, climate: false, temp: 24 },
    /**
     * ThinQ 앱에만 있는 기기들(빛·난방·환기·가스밸브)의 마지막 **확인된** 상태.
     * TV는 `tv`, 거실 조명은 `light`를 그대로 쓴다(기존 카드와 같은 곳).
     */
    app: createDefaultAppDevices(),
  };
}

/** `tv`·`light.living`을 뺀 나머지 앱 기기의 초기 상태(`on:false` = 꺼짐/잠김). */
export function createDefaultAppDevices() {
  const app = {};
  for (const device of APP_DEVICES) {
    if (device.id === 'tv' || device.id === 'light.living') continue;
    app[device.id] = { on: false };
  }
  return app;
}

/** 앱 기기 하나의 지금 상태. TV·거실 조명은 기존 기기 상태에서 가져온다. */
export function appDeviceState(state, id) {
  if (id === 'tv') return { on: Boolean(state.devices.tv.on) };
  if (id === 'light.living') {
    return { on: Boolean(state.devices.light.on), brightness: Number(state.devices.light.brightness) || 0 };
  }
  const saved = state.devices.app && state.devices.app[id];
  return { on: Boolean(saved && saved.on) };
}

/** 앱 기기 전체의 상태 맵 — `/api/status`의 `devices.app`. */
export function snapshotAppStates(state) {
  const out = {};
  for (const device of APP_DEVICES) out[device.id] = appDeviceState(state, device.id);
  return out;
}

/** 화면이 그릴 목록 — 기기 설명 + 지금 상태. */
export function snapshotAppDevices(state) {
  return APP_DEVICES.map((device) => ({
    ...publicDevice(device),
    state: appDeviceState(state, device.id),
  }));
}

export function createDefaultAgents() {
  return {
    homebrain: { online: false, last: null },
    imaju: { online: false, last: null },
    nocktown: { online: false, last: null },
  };
}

export function canonicalSource(value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';
  return TV_SOURCES[key] || null;
}

/** 응답용 기기 스냅샷. 계산값(세탁 진행률, PC 부팅 완료)을 반영한다. */
export function snapshotDevices(state, now = Date.now()) {
  const d = state.devices;
  const washer = { ...d.washer };
  if (washer.status === 'running' && state.runtime?.washerStartedAt) {
    const started = Date.parse(state.runtime.washerStartedAt);
    if (!Number.isNaN(started)) {
      const percent = Math.round(((now - started) / WASHER_TOTAL_MS) * 100);
      washer.progress = Math.min(99, Math.max(washer.progress || 0, percent));
    }
  }
  let pcStatus = d.pc.status;
  if (pcStatus === 'booting' && state.runtime?.pcBootUntil && now >= state.runtime.pcBootUntil) {
    pcStatus = 'online';
  }
  return {
    light: { ...d.light },
    tv: { ...d.tv },
    ac: { ...d.ac },
    washer,
    pc: { status: pcStatus },
    car: { ...d.car },
    app: snapshotAppStates(state),
  };
}

export function snapshotAgents(state) {
  const agents = {};
  for (const [id, value] of Object.entries(state.agents)) agents[id] = { ...value };
  return agents;
}

/** 차 상태를 릴레이 결과(또는 추정)로 반영한다. */
export function applyVehicleState(state, action, params = {}, newState = null, now = Date.now()) {
  const car = state.devices.car;
  if (newState && typeof newState === 'object') {
    if (typeof newState.engine === 'boolean') car.engine = newState.engine;
    if (typeof newState.locked === 'boolean') car.locked = newState.locked;
    if (typeof newState.climate === 'boolean') car.climate = newState.climate;
    const temp = clampNumber(newState.temp ?? newState.temperature, 16, 30);
    if (temp !== null) car.temp = temp;
    return;
  }
  switch (action) {
    case 'engine_start':
      car.engine = true;
      break;
    case 'engine_stop':
      car.engine = false;
      car.climate = false;
      break;
    case 'climate_on':
      car.climate = true;
      {
        const temp = clampNumber(params.temperature, 16, 30);
        if (temp !== null) car.temp = temp;
      }
      break;
    case 'climate_off':
      car.climate = false;
      break;
    case 'lock':
      car.locked = true;
      break;
    case 'unlock':
      car.locked = false;
      break;
    default:
      break;
  }
  if (car.engine === false) car.climate = false;
  void iso(now);
}

/**
 * TV 상태를 릴레이 결과(또는 추정)로 반영한다.
 *
 * TV는 ThinQ 공식 API에 없어 링콩이 LG ThinQ 앱을 눌러 조작한다. 폰은 TV 상태를
 * 돌려주지 않으므로(`HomeHubRelay.stateFor`), 결과가 **성공**했을 때만 보낸 동작으로
 * 상태를 추정한다 — 껐다고 했는데 카드가 켜져 있는 일이 없게.
 */
export function applyTvState(state, action, params = {}, newState = null) {
  const tv = state.devices.tv;
  params = params && typeof params === 'object' ? params : {};
  if (newState && typeof newState === 'object') {
    if (typeof newState.on === 'boolean') tv.on = newState.on;
    const vol = clampNumber(newState.volume, 0, 100);
    if (vol !== null) tv.volume = Math.round(vol);
    if (typeof newState.muted === 'boolean') tv.muted = newState.muted;
    const input = canonicalSource(newState.input ?? newState.source);
    if (input) tv.input = input;
    return;
  }
  switch (action) {
    case 'turn_on':
      tv.on = true;
      break;
    case 'turn_off':
      tv.on = false;
      break;
    case 'toggle':
      tv.on = !tv.on;
      break;
    case 'volume_set': {
      let level = Number(params.volume_level);
      if (!Number.isFinite(level)) {
        const pct = Number(params.volume);
        if (Number.isFinite(pct)) level = pct / 100;
      }
      if (Number.isFinite(level)) tv.volume = Math.round(Math.min(1, Math.max(0, level)) * 100);
      if (typeof params.muted === 'boolean') tv.muted = params.muted;
      break;
    }
    case 'volume_step': {
      const delta = clampNumber(params.delta, -100, 100);
      if (delta !== null) tv.volume = Math.min(100, Math.max(0, Number(tv.volume || 0) + delta));
      if (tv.volume > 0) tv.muted = false;
      break;
    }
    case 'volume_mute':
      tv.muted = params.muted === undefined ? true : Boolean(params.muted);
      break;
    case 'select_source': {
      const source = canonicalSource(params.source);
      if (source) {
        tv.input = source;
        tv.on = true;
      }
      break;
    }
    case 'launch_app': {
      // 앱을 틀었으면 TV는 켜진 상태다(webOS·릴레이 둘 다 앱 실행이 곧 화면 켜기).
      tv.on = true;
      break;
    }
    default:
      break;
  }
}

/**
 * ThinQ 앱 기기(빛·난방·환기·가스밸브·TV) 상태를 릴레이 결과로 반영한다.
 *
 * 폰은 TV 상태만 돌려주지 않고(`HomeHubRelay.stateFor`), 나머지는 결과의 ok만 준다.
 * 그래서 결과가 **성공**했을 때만 보낸 동작으로 상태를 추정한다 — 껐다고 했는데
 * 카드가 켜져 있는 일이 없게. 가스밸브는 `on:false`가 잠김이다.
 */
export function applyAppState(state, target, action, params = {}, newState = null) {
  const id = String(target || '').trim();
  if (!isAppDevice(id)) return;
  if (id === 'tv') {
    applyTvState(state, action, params, newState);
    return;
  }
  let holder;
  if (id === 'light.living') {
    holder = state.devices.light;
  } else {
    if (!state.devices.app || typeof state.devices.app !== 'object') state.devices.app = createDefaultAppDevices();
    if (!state.devices.app[id]) state.devices.app[id] = { on: false };
    holder = state.devices.app[id];
  }
  if (newState && typeof newState === 'object' && typeof newState.on === 'boolean') {
    holder.on = newState.on;
    return;
  }
  const act = canonicalAction(action);
  if (act === 'turn_on') holder.on = true;
  else if (act === 'turn_off') holder.on = false;
  else if (act === 'toggle') holder.on = !holder.on;
}

/** 홈브레인·이마주·노크타운 상태 반영. */
export function applyAgentState(state, id, newState = null, now = Date.now()) {
  const agent = state.agents[id];
  if (!agent) return;
  if (newState && typeof newState === 'object') {
    if (typeof newState.online === 'boolean') agent.online = newState.online;
    agent.last = typeof newState.last === 'string' ? newState.last : iso(now);
    return;
  }
  agent.online = true;
  agent.last = iso(now);
}

/** ThinQ 기기 종류 → 화면 아이콘. */
export const THINQ_ICONS = {
  aircon: '❄️',
  washer: '🧺',
  dryer: '🌀',
  dishwasher: '🍽️',
  refrigerator: '🧊',
  styler: '👔',
  etc: '🔌',
};

/**
 * `/api/thinq` 스냅샷 → 제어판 카드 배열. 서버가 정리한 요약만 옮기고,
 * 기기 제어 값·토큰은 담지 않는다.
 */
export function thinqCards(snapshot) {
  const list = snapshot && Array.isArray(snapshot.devices) ? snapshot.devices : [];
  return list.map((d) => ({
    id: d.deviceId,
    alias: d.alias,
    typeLabel: d.typeLabel || 'LG 가전',
    modelName: d.modelName || '',
    kind: d.kind || 'etc',
    icon: THINQ_ICONS[d.kind] || THINQ_ICONS.etc,
    online: Boolean(d.online),
    stateText: d.stateText || (d.online ? '상태 확인' : '연결 끊김'),
    power: {
      supported: Boolean(d.power && d.power.supported),
      canOn: Boolean(d.power && d.power.canOn),
      canOff: Boolean(d.power && d.power.canOff),
    },
    summary: d.summary || null,
    /** 코스 드롭다운 — 지원 코스가 없으면 화면은 상태 문구만 보여 준다. */
    courses: Array.isArray(d.courses) ? d.courses : [],
    courseStart: Boolean(d.courseStart),
  }));
}
