/**
 * 기기·에이전트 상태 모델. 상태 객체는 store가 들고 있고,
 * 여기서는 응답용 스냅샷과 릴레이 결과 반영만 한다.
 */
import { clampNumber, iso } from './util.mjs';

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
  };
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
  }));
}
