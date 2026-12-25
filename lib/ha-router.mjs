/**
 * 하이브리드 AI 명령 라우터 — Home Assistant + 홈브레인 기기를 AI가 고른다.
 *
 * Home Assistant가 설정되어 있고 실제로 닿을 때만 켜진다. AI에게는 딱 필요한 만큼만
 * (기기 id·이름·지금 상태·제어 가능 여부) 보여 주고, AI가 고른 동작은 여기서 다시 검증한 뒤
 * 실행기(홈브레인)나 HA 어댑터(ha)로 넘긴다. 목록에 없는 기기·허용하지 않은 동작·
 * 위험한 동작(가스밸브·차량·도어락 등)은 여기서 거절한다.
 */
import { HOMEBRAIN_KIND_LABELS, HEATING_MODE_NAMES, heatingModeValue, normalizeKind } from './homebrain.mjs';
import { buildHaControlPlan } from './ha.mjs';

/** 한 문장에서 실행할 최대 동작 수 — AI가 목록을 길게 늘어놓아도 여기까지만. */
export const HYBRID_MAX_ACTIONS = 5;

const ROOM_ALIASES = {
  living: 'living', 거실: 'living',
  bedroom1: 'bedroom1', 방1: 'bedroom1', 침실1: 'bedroom1', '방 1': 'bedroom1', '침실 1': 'bedroom1',
  bedroom2: 'bedroom2', 방2: 'bedroom2', 침실2: 'bedroom2', '방 2': 'bedroom2', '침실 2': 'bedroom2',
  안방: 'bedroom2', 부부방: 'bedroom2', 큰방: 'bedroom2',
  bedroom3: 'bedroom3', 방3: 'bedroom3', 침실3: 'bedroom3', '방 3': 'bedroom3', '침실 3': 'bedroom3',
};

/** 방 이름·힌트 → 홈브레인 방 키(living·bedroom1~3). 모르면 ''. */
export function normalizeHomebrainRoom(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return 'living';
  if (ROOM_ALIASES[raw]) return ROOM_ALIASES[raw];
  const compact = raw.replace(/\s+/g, '');
  if (ROOM_ALIASES[compact]) return ROOM_ALIASES[compact];
  const match = /^(?:bedroom|room|방|침실)([1-3])$/.exec(compact);
  if (match) return `bedroom${match[1]}`;
  return '';
}

function stateLabelForDevice(device) {
  const state = String(device?.state ?? '').trim();
  const attrs = device?.attributes && typeof device.attributes === 'object' ? device.attributes : {};
  const domain = device?.domain;
  if (state === 'unavailable') return '연결 안 됨';
  if (state === 'unknown') return '알 수 없음';
  if (domain === 'climate') {
    const mode = { off: '꺼짐', heat: '난방', cool: '냉방', heat_cool: '자동', auto: '자동', dry: '제습', fan_only: '송풍' }[state] || state;
    const parts = [];
    if (Number.isFinite(attrs.current_temperature)) parts.push(`현재 ${attrs.current_temperature}도`);
    if (Number.isFinite(attrs.temperature)) parts.push(`목표 ${attrs.temperature}도`);
    return parts.length ? `${mode} (${parts.join(' · ')})` : mode;
  }
  if (domain === 'media_player') {
    const base = { playing: '재생 중', paused: '일시정지', idle: '대기', off: '꺼짐', on: '켜짐' }[state] || state;
    if (Number.isFinite(attrs.volume_level)) return `${base} (볼륨 ${Math.round(attrs.volume_level * 100)}%)`;
    return base;
  }
  if (domain === 'cover') {
    const base = { open: '열림', closed: '닫힘', opening: '여는 중', closing: '닫는 중' }[state] || state;
    return Number.isFinite(attrs.current_position) ? `${base} (위치 ${attrs.current_position}%)` : base;
  }
  if (domain === 'sensor') {
    return attrs.unit_of_measurement ? `${state} ${attrs.unit_of_measurement}` : state;
  }
  if (domain === 'light') {
    if (state === 'on' && Number.isFinite(attrs.brightness_pct)) return `켜짐 (밝기 ${attrs.brightness_pct}%)`;
    return state === 'on' ? '켜짐' : state === 'off' ? '꺼짐' : state;
  }
  if (domain === 'fan') {
    if (state === 'on' && Number.isFinite(attrs.percentage)) return `켜짐 (세기 ${attrs.percentage}%)`;
    return state === 'on' ? '켜짐' : state === 'off' ? '꺼짐' : state;
  }
  if (domain === 'binary_sensor') return state === 'on' ? '감지됨' : state === 'off' ? '없음' : state;
  if (domain === 'switch') return state === 'on' ? '켜짐' : state === 'off' ? '꺼짐' : state;
  return state;
}

/** AI 프롬프트에 넣을 Home Assistant 기기 목록 — 한 줄에 기기 하나, 짧게. */
export function formatHaDeviceLines(devices = [], { limit = 40 } = {}) {
  const lines = [];
  for (const device of Array.isArray(devices) ? devices : []) {
    if (!device || !device.entity_id) continue;
    const name = String(device.name || device.entity_id).slice(0, 60);
    const state = stateLabelForDevice(device);
    const control = device.controllable ? '제어가능' : '읽기전용';
    lines.push(`- ${device.entity_id} · ${name} · ${state} · ${control}`);
    if (lines.length >= limit) break;
  }
  return lines;
}

/** AI 프롬프트에 넣을 홈브레인 기기 목록 — 방·종류·켜짐 여부와 route 대상을 함께 준다. */
export function formatHomebrainLines(snapshot, { limit = 24 } = {}) {
  if (!snapshot || !snapshot.ok) return [];
  const lines = [];
  const push = (line) => {
    if (lines.length < limit) lines.push(line);
  };
  for (const item of Array.isArray(snapshot.lights) ? snapshot.lights : []) {
    if (!item || !item.key) continue;
    push(`- homebrain.light.${item.key} · ${item.name} 조명 · ${item.on ? '켜짐' : '꺼짐'}`);
  }
  for (const item of Array.isArray(snapshot.sockets) ? snapshot.sockets : []) {
    if (!item || !item.key) continue;
    const units = Array.isArray(item.units) ? item.units : [];
    const detail = units.length > 1 ? ` (${units.filter((u) => u.on).length}/${units.length} 켜짐)` : '';
    push(`- homebrain.socket.${item.key} · ${item.name} 콘센트 · ${item.on ? '켜짐' : '꺼짐'}${detail}`);
  }
  for (const item of Array.isArray(snapshot.heating) ? snapshot.heating : []) {
    if (!item || !item.key) continue;
    const details = [
      item.on ? '켜짐' : '꺼짐',
      item.modeLabel || '',
      Number.isFinite(item.target) ? `설정 ${item.target}도` : '',
      Number.isFinite(item.unit) ? `unit ${item.unit}` : '',
    ].filter(Boolean);
    push(`- homebrain.heating.${item.key} · ${item.name} 난방 · ${details.join(' · ')}`);
  }
  return lines;
}

/**
 * AI가 고른 동작 목록을 검증한다.
 * HA는 실제 기기 목록에 있는 제어 가능 엔티티만, 홈브레인은 지금 상태 목록에 있는 방·종류만 통과한다.
 *
 * @returns {{accepted:Array, rejected:Array}}
 */
export function validateHybridActions(rawActions, {
  haDevices = [],
  homebrainSnapshot = null,
  haConfigured = true,
  homebrainConfigured = true,
} = {}) {
  const list = Array.isArray(rawActions) ? rawActions.slice(0, HYBRID_MAX_ACTIONS) : [];
  const haById = new Map();
  for (const device of Array.isArray(haDevices) ? haDevices : []) {
    if (device && device.entity_id) haById.set(String(device.entity_id), device);
  }
  const accepted = [];
  const rejected = [];
  list.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      rejected.push({ index, code: 'bad_action', message: '동작 형식이 올바르지 않아요.' });
      return;
    }
    let guessRoute = '';
    if (raw.entity_id || raw.entityId) guessRoute = 'ha';
    else if (typeof raw.target === 'string' && raw.target.startsWith('homebrain.')) guessRoute = 'homebrain';
    else if (raw.target) guessRoute = 'ha';
    else if (raw.kind || raw.type || raw.room) guessRoute = 'homebrain';
    const route = String(raw.route || guessRoute || '').trim().toLowerCase();

    if (route === 'ha') {
      if (!haConfigured) {
        rejected.push({ index, route, code: 'not_configured', message: 'Home Assistant가 아직 설정되지 않았어요.' });
        return;
      }
      const entityId = String(raw.entity_id ?? raw.entityId ?? raw.target ?? '').trim();
      const device = haById.get(entityId);
      if (!device) {
        rejected.push({
          index, route, entity_id: entityId, code: 'unknown_device',
          message: `제어할 수 있는 Home Assistant 기기가 아니에요. (${entityId || '?'})`,
        });
        return;
      }
      if (!device.controllable) {
        rejected.push({
          index, route, entity_id: entityId, code: 'not_controllable',
          message: `${entityId} 기기는 제어할 수 없어요. (읽기 전용)`,
        });
        return;
      }
      const plan = buildHaControlPlan(entityId, raw.action, raw);
      if (!plan.ok) {
        rejected.push({ index, route, entity_id: entityId, code: plan.code, message: plan.message });
        return;
      }
      const params = { ...plan.data };
      delete params.entity_id;
      accepted.push({
        index,
        route: 'ha',
        entity_id: entityId,
        action: plan.action,
        params,
        command: { route: 'ha', target: entityId, action: plan.action, params },
      });
      return;
    }

    if (route === 'homebrain') {
      if (!homebrainConfigured) {
        rejected.push({ index, route, code: 'not_configured', message: '홈브레인 계정이 아직 설정되지 않았어요.' });
        return;
      }
      let kind = normalizeKind(raw.kind ?? raw.type);
      let roomRaw = raw.room ?? raw.roomKey;
      if ((!kind || !roomRaw) && typeof raw.target === 'string') {
        const match = /^homebrain\.([a-z_]+)(?:\.([a-z0-9_-]+))?$/i.exec(raw.target.trim());
        if (match) {
          if (!kind) kind = normalizeKind(match[1]);
          if (!roomRaw && match[2]) roomRaw = match[2];
        }
      }
      if (!kind) {
        rejected.push({ index, route, code: 'unknown_type', message: '홈브레인 기기는 light·socket·heating 중 하나여야 해요.' });
        return;
      }
      const room = normalizeHomebrainRoom(roomRaw ?? 'living');
      if (!room) {
        rejected.push({ index, route, code: 'unknown_room', message: '홈브레인 방은 living·bedroom1~3 중 하나여야 해요.' });
        return;
      }
      if (!homebrainSnapshot || !homebrainSnapshot.ok) {
        rejected.push({ index, route, code: 'homebrain_unavailable', message: '홈브레인 상태를 확인하지 못해 실행하지 않았어요.' });
        return;
      }
      const listKey = kind === 'light' ? 'lights' : kind === 'socket' ? 'sockets' : 'heating';
      const entries = (Array.isArray(homebrainSnapshot[listKey]) ? homebrainSnapshot[listKey] : [])
        .filter((item) => item && String(item.key || '') === room);
      if (!entries.length) {
        rejected.push({
          index, route, code: 'room_not_found',
          message: `홈브레인에서 이 방의 ${HOMEBRAIN_KIND_LABELS[kind]}을 찾지 못했어요.`,
        });
        return;
      }
      const action = String(raw.action ?? '').trim().toLowerCase();
      const params = {};
      let canonical = action;
      if (kind === 'light' || kind === 'socket') {
        if (!['turn_on', 'turn_off', 'toggle'].includes(action)) {
          rejected.push({
            index, route, code: 'unsupported_action',
            message: `홈브레인 ${HOMEBRAIN_KIND_LABELS[kind]}은 켜기·끄기·전환만 할 수 있어요.`,
          });
          return;
        }
      } else if (action === 'set_temperature') {
        const tempRaw = raw.temperature ?? raw.value ?? raw.params?.temperature;
        const temp = Number(tempRaw);
        if (tempRaw === undefined || tempRaw === null || tempRaw === '' || !Number.isFinite(temp) || temp < 5 || temp > 40) {
          rejected.push({ index, route, code: 'bad_temperature', message: '난방 온도는 5~40도 사이 숫자여야 해요.' });
          return;
        }
        params.temperature = Math.round(temp * 10) / 10;
      } else if (action === 'set_mode' || action === 'set_hvac_mode') {
        const modeValue = heatingModeValue(raw.mode ?? raw.value ?? raw.params?.mode);
        if (modeValue === null) {
          rejected.push({ index, route, code: 'bad_mode', message: '난방 모드는 off·heating·away·timer·schedule·hotwater·locked 중 하나여야 해요.' });
          return;
        }
        canonical = 'set_mode';
        params.mode = HEATING_MODE_NAMES[modeValue] || String(modeValue);
      } else if (!['turn_on', 'turn_off', 'toggle'].includes(action)) {
        rejected.push({ index, route, code: 'unsupported_action', message: '홈브레인 난방은 켜기·끄기·온도·모드만 할 수 있어요.' });
        return;
      }
      const unit = Number(raw.unit ?? raw.params?.unit);
      if (Number.isFinite(unit) && unit > 0) params.unit = Math.round(unit);
      const target = `homebrain.${kind}.${room}`;
      accepted.push({
        index, route: 'homebrain', kind, room, action: canonical, params,
        command: { route: 'homebrain', target, action: canonical, params },
      });
      return;
    }

    rejected.push({ index, code: 'unknown_route', message: 'route는 ha 또는 homebrain만 쓸 수 있어요.' });
  });
  return { accepted, rejected };
}
