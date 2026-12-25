/**
 * Home Assistant REST API 어댑터.
 *
 * HA_BASE_URL + HA_TOKEN이 있으면 실제로 상태를 읽고 서비스를 부른다.
 * 없으면 configured:false로 아무 요청도 보내지 않는다(호출부가 시뮬레이션·링콩 릴레이로 대신한다).
 * 토큰은 서버 안에서만 쓰고 응답·로그·오류 문구에 절대 싣지 않는다.
 *
 * 쓰는 Home Assistant REST API
 *   GET  /api/                       상태 확인(health)
 *   GET  /api/states                 모든 엔티티 상태(기기 목록)
 *   POST /api/services/{domain}/{service}  서비스 호출(제어)
 */
/** 화면·AI에 보여 줄 도메인 — 이 밖의 엔티티(automation·person·zone 등)는 빼고 센다. */
export const HA_DOMAINS = ['light', 'switch', 'climate', 'media_player', 'fan', 'cover', 'sensor', 'binary_sensor'];
/** 전원·설정을 바꿀 수 있는 도메인 — sensor·binary_sensor는 읽기 전용이다. */
export const HA_CONTROLLABLE_DOMAINS = new Set(['light', 'switch', 'climate', 'media_player', 'fan', 'cover']);
const HA_DOMAIN_SET = new Set(HA_DOMAINS);

const ENTITY_RE = /^([a-z][a-z0-9_]{0,40})\.([a-z0-9_]{1,80})$/;
const TEMPERATURE_MIN = 5;
const TEMPERATURE_MAX = 40;

/** climate hvac_mode 허용 목록과 한국어 별칭. */
export const HA_HVAC_MODES = ['off', 'heat', 'cool', 'heat_cool', 'auto', 'dry', 'fan_only'];
const HVAC_ALIASES = {
  off: 'off', 꺼짐: 'off', 끄기: 'off', 정지: 'off',
  heat: 'heat', 난방: 'heat', 히터: 'heat', 온풍: 'heat',
  cool: 'cool', 냉방: 'cool', 냉풍: 'cool', 에어컨: 'cool',
  heat_cool: 'heat_cool', 자동: 'auto', auto: 'auto',
  dry: 'dry', 제습: 'dry',
  fan_only: 'fan_only', 송풍: 'fan_only',
};

/** entity_id 형식 검사 — `도메인.객체`(소문자·숫자·밑줄). */
export function parseEntityId(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 120) return null;
  const match = ENTITY_RE.exec(text);
  if (!match) return null;
  return { entityId: text, domain: match[1], objectId: match[2] };
}

/** hvac_mode 이름·한국어 → HA 값. 모르는 값이면 ''. */
export function normalizeHvacMode(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return '';
  const mapped = HVAC_ALIASES[raw];
  if (mapped) return mapped;
  return HA_HVAC_MODES.includes(raw) ? raw : '';
}

function strOrNull(value, max = 120) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text ? text.slice(0, max) : null;
}

function numOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function boolOrNull(value) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return null;
}

function strList(value, max = 12, len = 40) {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item) => typeof item === 'string').map((item) => item.slice(0, len)).slice(0, max);
  return list.length ? list : undefined;
}

function bad(code, message) {
  return { ok: false, code, message };
}

/** UI에 필요한 속성만 골라 담는다(원본 attributes 전체를 그대로 내보내지 않는다). */
export function normalizeHaAttributes(domain, attrs = {}) {
  const a = attrs && typeof attrs === 'object' ? attrs : {};
  const out = {};
  const put = (key, value) => {
    if (value !== null && value !== undefined) out[key] = value;
  };
  if (domain === 'light') {
    const brightness = numOrNull(a.brightness);
    if (brightness !== null) {
      const clamped = Math.min(255, Math.max(0, Math.round(brightness)));
      put('brightness_pct', Math.round((clamped / 255) * 100));
      put('brightness', clamped);
    }
    put('color_mode', strOrNull(a.color_mode, 30));
    put('color_temp_kelvin', numOrNull(a.color_temp_kelvin));
    put('effect', strOrNull(a.effect, 40));
  } else if (domain === 'climate') {
    put('temperature', numOrNull(a.temperature));
    put('current_temperature', numOrNull(a.current_temperature));
    put('min_temp', numOrNull(a.min_temp));
    put('max_temp', numOrNull(a.max_temp));
    put('target_temp_step', numOrNull(a.target_temp_step));
    put('hvac_action', strOrNull(a.hvac_action, 30));
    put('hvac_modes', strList(a.hvac_modes, 10, 20));
    put('fan_mode', strOrNull(a.fan_mode, 30));
    put('preset_mode', strOrNull(a.preset_mode, 30));
  } else if (domain === 'media_player') {
    const volume = numOrNull(a.volume_level);
    if (volume !== null) put('volume_level', Math.min(1, Math.max(0, Math.round(volume * 1000) / 1000)));
    put('is_volume_muted', boolOrNull(a.is_volume_muted));
    put('media_title', strOrNull(a.media_title, 80));
    put('media_artist', strOrNull(a.media_artist, 60));
    put('source', strOrNull(a.source, 60));
    put('source_list', strList(a.source_list, 15, 60));
    put('app_name', strOrNull(a.app_name, 40));
  } else if (domain === 'fan') {
    put('percentage', numOrNull(a.percentage));
    put('percentage_step', numOrNull(a.percentage_step));
    put('preset_mode', strOrNull(a.preset_mode, 30));
  } else if (domain === 'cover') {
    put('current_position', numOrNull(a.current_position));
    put('device_class', strOrNull(a.device_class, 30));
  } else if (domain === 'sensor') {
    put('unit_of_measurement', strOrNull(a.unit_of_measurement, 20));
    put('device_class', strOrNull(a.device_class, 30));
    put('state_class', strOrNull(a.state_class, 30));
  } else if (domain === 'binary_sensor') {
    put('device_class', strOrNull(a.device_class, 30));
  }
  return out;
}

/** /api/states의 엔티티 하나 → 화면·AI용 카드. 허용 도메인이 아니면 null. */
export function normalizeHaState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = parseEntityId(raw.entity_id);
  if (!parsed || !HA_DOMAIN_SET.has(parsed.domain)) return null;
  const attrs = raw.attributes && typeof raw.attributes === 'object' ? raw.attributes : {};
  const name = strOrNull(attrs.friendly_name, 80) || parsed.objectId.replace(/_/g, ' ');
  const state = String(raw.state === undefined || raw.state === null ? 'unknown' : raw.state).trim().slice(0, 80) || 'unknown';
  return {
    entity_id: parsed.entityId,
    domain: parsed.domain,
    name,
    state,
    attributes: normalizeHaAttributes(parsed.domain, attrs),
    controllable: HA_CONTROLLABLE_DOMAINS.has(parsed.domain),
  };
}

const DOMAIN_ORDER = { light: 0, switch: 1, climate: 2, media_player: 3, fan: 4, cover: 5, sensor: 6, binary_sensor: 7 };

export function filterAndNormalizeStates(states) {
  if (!Array.isArray(states)) return [];
  const cards = [];
  for (const raw of states) {
    const card = normalizeHaState(raw);
    if (card) cards.push(card);
  }
  cards.sort((a, b) => (DOMAIN_ORDER[a.domain] ?? 99) - (DOMAIN_ORDER[b.domain] ?? 99) || a.name.localeCompare(b.name, 'ko'));
  return cards;
}

/**
 * 엔티티·동작·매개변수를 검증해 HA 서비스 호출 계획을 만든다.
 * POST /api/ha/control과 하이브리드 AI 라우터가 같은 검증을 쓴다.
 *
 * @returns {{ok:true, entity_id:string, domain:string, service:string, action:string, data:object}
 *          | {ok:false, code:string, message:string}}
 */
export function buildHaControlPlan(entityId, action, params = {}) {
  const parsed = parseEntityId(entityId);
  if (!parsed) return bad('invalid_entity', 'entity_id 형식이 올바르지 않아요. (예: light.living_room)');
  const domain = parsed.domain;
  if (!HA_CONTROLLABLE_DOMAINS.has(domain)) {
    return bad('not_controllable', `${domain} 기기는 제어할 수 없어요. (조명·스위치·공조·미디어·선풍기·커버만)`);
  }
  const act = String(action ?? '').trim().toLowerCase();
  const p = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  const data = { entity_id: parsed.entityId };
  let service = '';
  const unsupported = () => bad('unsupported_action', `${domain} 기기에서는 '${act || '?'}' 동작을 할 수 없어요.`);

  if (domain === 'light') {
    if (act === 'turn_on') {
      service = 'turn_on';
      if (p.brightness_pct !== undefined && p.brightness_pct !== null && p.brightness_pct !== '') {
        const pct = numberIn(p.brightness_pct, 0, 100);
        if (pct === null) return bad('bad_brightness', '밝기는 0~100 사이 숫자여야 해요.');
        data.brightness_pct = Math.round(pct);
      }
    } else if (act === 'turn_off') {
      service = 'turn_off';
    } else if (act === 'toggle') {
      service = 'toggle';
    } else if (act === 'set_brightness') {
      const pct = numberIn(p.brightness_pct ?? p.brightness ?? p.value, 0, 100);
      if (pct === null) return bad('bad_brightness', '밝기는 0~100 사이 숫자여야 해요.');
      service = 'turn_on';
      data.brightness_pct = Math.round(pct);
    } else {
      return unsupported();
    }
  } else if (domain === 'switch') {
    if (!['turn_on', 'turn_off', 'toggle'].includes(act)) return unsupported();
    service = act;
  } else if (domain === 'climate') {
    if (act === 'turn_on' || act === 'turn_off') {
      service = act;
    } else if (act === 'set_temperature') {
      const temp = numberIn(p.temperature ?? p.value ?? p.target, TEMPERATURE_MIN, TEMPERATURE_MAX);
      if (temp === null) return bad('bad_temperature', `온도는 ${TEMPERATURE_MIN}~${TEMPERATURE_MAX}도 사이 숫자여야 해요.`);
      service = 'set_temperature';
      data.temperature = Math.round(temp * 10) / 10;
      if (p.hvac_mode !== undefined && p.hvac_mode !== null && p.hvac_mode !== '') {
        const mode = normalizeHvacMode(p.hvac_mode);
        if (!mode) return bad('bad_hvac_mode', `mode는 ${HA_HVAC_MODES.join('·')} 중 하나여야 해요.`);
        data.hvac_mode = mode;
      }
    } else if (act === 'set_hvac_mode' || act === 'set_mode') {
      const mode = normalizeHvacMode(p.hvac_mode ?? p.mode ?? p.value);
      if (!mode) return bad('bad_hvac_mode', `mode는 ${HA_HVAC_MODES.join('·')} 중 하나여야 해요.`);
      service = 'set_hvac_mode';
      data.hvac_mode = mode;
    } else {
      return unsupported();
    }
  } else if (domain === 'media_player') {
    if (['turn_on', 'turn_off', 'toggle'].includes(act)) {
      service = act;
    } else if (act === 'volume_set') {
      let level = null;
      if (p.volume_level !== undefined && p.volume_level !== null && p.volume_level !== '') {
        level = numberIn(p.volume_level, 0, 1);
      } else if (p.volume_pct !== undefined || p.volume !== undefined) {
        const pct = numberIn(p.volume_pct ?? p.volume, 0, 100);
        if (pct !== null) level = pct / 100;
      }
      if (level === null) return bad('bad_volume', '볼륨은 0~1(volume_level) 또는 0~100(volume_pct) 사이 숫자여야 해요.');
      service = 'volume_set';
      data.volume_level = Math.round(level * 1000) / 1000;
    } else if (act === 'volume_mute') {
      const muted = p.muted === undefined ? (p.is_volume_muted === undefined ? true : boolOrNull(p.is_volume_muted)) : boolOrNull(p.muted);
      if (muted === null) return bad('bad_muted', 'muted는 true/false여야 해요.');
      service = 'volume_mute';
      data.is_volume_muted = muted;
    } else if (['media_play', 'media_pause', 'media_play_pause', 'media_next_track', 'media_previous_track', 'media_stop'].includes(act)) {
      service = act;
    } else if (act === 'select_source') {
      const source = strOrNull(p.source, 80);
      if (!source) return bad('bad_source', 'source를 알려 주세요.');
      service = 'select_source';
      data.source = source;
    } else {
      return unsupported();
    }
  } else if (domain === 'fan') {
    if (act === 'turn_on') {
      service = 'turn_on';
      if (p.percentage !== undefined && p.percentage !== null && p.percentage !== '') {
        const pct = numberIn(p.percentage, 0, 100);
        if (pct === null) return bad('bad_percentage', '세기는 0~100 사이 숫자여야 해요.');
        data.percentage = Math.round(pct);
      }
    } else if (act === 'turn_off' || act === 'toggle') {
      service = act;
    } else if (act === 'set_percentage') {
      const pct = numberIn(p.percentage ?? p.value, 0, 100);
      if (pct === null) return bad('bad_percentage', '세기는 0~100 사이 숫자여야 해요.');
      service = 'set_percentage';
      data.percentage = Math.round(pct);
    } else {
      return unsupported();
    }
  } else if (domain === 'cover') {
    const coverAlias = { open: 'open_cover', close: 'close_cover', stop: 'stop_cover' };
    const canonical = coverAlias[act] || act;
    if (['open_cover', 'close_cover', 'stop_cover', 'toggle'].includes(canonical)) {
      service = canonical;
    } else if (canonical === 'set_position') {
      const pos = numberIn(p.position ?? p.value, 0, 100);
      if (pos === null) return bad('bad_position', '위치는 0~100 사이 숫자여야 해요.');
      service = 'set_position';
      data.position = Math.round(pos);
    } else {
      return unsupported();
    }
  }

  if (!service) return unsupported();
  return {
    ok: true,
    entity_id: parsed.entityId,
    domain,
    service,
    action: act === 'set_mode' ? 'set_hvac_mode' : act,
    data,
  };
}

/** 숫자 범위 검사 — 없으면 null, 숫자가 아니거나 범위 밖이면 null(호출부가 오류 구분). */
function numberIn(value, min, max) {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function hasBatchim(word) {
  const text = String(word || '').trim();
  if (!text) return false;
  const code = text.charCodeAt(text.length - 1);
  return code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 !== 0;
}

function eul(word) {
  return `${word}${hasBatchim(word) ? '을' : '를'}`;
}

function describeControlMessage(plan, label) {
  const p = plan.data;
  const object = eul(label);
  switch (plan.action) {
    case 'turn_on': return `${object} 켰어요.`;
    case 'turn_off': return `${object} 껐어요.`;
    case 'toggle': return `${label} 전원을 바꿨어요.`;
    case 'set_brightness': return `${label} 밝기를 ${p.brightness_pct}%로 맞췄어요.`;
    case 'set_temperature': return `${object} ${p.temperature}도로 맞췄어요.`;
    case 'set_hvac_mode': return `${object} ${p.hvac_mode} 모드로 바꿨어요.`;
    case 'volume_set': return `${label} 볼륨을 ${Math.round(p.volume_level * 100)}%로 맞췄어요.`;
    case 'volume_mute': return p.is_volume_muted ? `${object} 음소거했어요.` : `${label} 음소거를 풀었어요.`;
    case 'select_source': return `${label} 입력을 ${p.source}(으)로 바꿨어요.`;
    case 'media_play': return `${label} 재생을 시작했어요.`;
    case 'media_pause': return `${label} 재생을 멈췄어요.`;
    case 'media_play_pause': return `${label} 재생을 전환했어요.`;
    case 'media_next_track': return `${label} 다음 곡으로 넘겼어요.`;
    case 'media_previous_track': return `${label} 이전 곡으로 돌아갔어요.`;
    case 'media_stop': return `${label} 재생을 멈췄어요.`;
    case 'set_percentage': return `${label} 세기를 ${p.percentage}%로 맞췄어요.`;
    case 'open_cover': return `${object} 열었어요.`;
    case 'close_cover': return `${object} 닫았어요.`;
    case 'stop_cover': return `${label} 동작을 멈췄어요.`;
    case 'set_position': return `${label} 위치를 ${p.position}%로 맞췄어요.`;
    default: return `${label} 제어를 마쳤어요.`;
  }
}

function describeFailure(res) {
  if (!res) return 'Home Assistant 요청에 실패했어요.';
  if (res.code === 'ha_unauthorized') return 'Home Assistant 토큰이 올바르지 않아요. (HA_TOKEN)';
  if (res.code === 'ha_timeout') return 'Home Assistant 응답이 없어요. (시간 초과)';
  if (res.code === 'ha_unreachable') return 'Home Assistant에 연결하지 못했어요. (HA_BASE_URL·네트워크 확인)';
  if (res.code === 'ha_bad_response') return 'Home Assistant 응답 형식이 올바르지 않아요.';
  if (res.status) return `Home Assistant가 오류를 돌려줬어요. (HTTP ${res.status})`;
  return 'Home Assistant 요청에 실패했어요.';
}

const NOT_CONFIGURED_MESSAGE = 'Home Assistant가 아직 설정되지 않았어요. (HA_BASE_URL · HA_TOKEN)';

/**
 * Home Assistant 클라이언트.
 * @param {{config:object, fetchImpl?:Function, now?:Function}} options
 */
export function createHa({ config, fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const cfg = (config && config.ha) || {};
  const baseUrl = String(cfg.url || '').trim().replace(/\/+$/, '');
  const token = String(cfg.token || '').trim();
  const timeoutMs = Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 4000;
  const ttlMs = Number(cfg.ttlMs) > 0 ? Number(cfg.ttlMs) : 10_000;
  const configured = Boolean(baseUrl && token);

  let cache = null; // { at, value }
  let inflight = null;

  function authHeaders(extra) {
    return { Authorization: `Bearer ${token}`, accept: 'application/json', ...(extra || {}) };
  }

  async function request(pathname, { method = 'GET', body } = {}) {
    const url = `${baseUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: authHeaders(body !== undefined ? { 'content-type': 'application/json' } : undefined),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = String(error?.name || '');
      const timeout = name === 'TimeoutError' || name === 'AbortError';
      return { ok: false, status: 0, code: timeout ? 'ha_timeout' : 'ha_unreachable', error: error?.message || 'network' };
    }
    let data = null;
    try {
      const text = await res.text();
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      return {
        ok: false,
        status: Number(res.status) || 0,
        code: res.status === 401 || res.status === 403 ? 'ha_unauthorized' : 'ha_error',
        data,
      };
    }
    return { ok: true, status: Number(res.status) || 200, data };
  }

  /** GET /api/ 로 주소·토큰을 확인한다. 응답에 토큰은 담지 않는다. */
  async function health() {
    if (!configured) {
      return { ok: false, configured: false, reachable: false, message: NOT_CONFIGURED_MESSAGE };
    }
    const res = await request('/api/');
    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        reachable: false,
        ...(res.status ? { status: res.status } : {}),
        code: res.code,
        message: describeFailure(res),
      };
    }
    const body = res.data && typeof res.data === 'object' ? res.data : {};
    const version = strOrNull(body.version, 30);
    return {
      ok: true,
      configured: true,
      reachable: true,
      ...(version ? { version } : {}),
      message: strOrNull(body.message, 120) || 'Home Assistant 연결됨',
    };
  }

  async function loadDevices() {
    const res = await request('/api/states');
    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        reachable: false,
        devices: [],
        count: 0,
        ...(res.status ? { status: res.status } : {}),
        code: res.code,
        message: describeFailure(res),
      };
    }
    if (!Array.isArray(res.data)) {
      return {
        ok: false,
        configured: true,
        reachable: false,
        devices: [],
        count: 0,
        code: 'ha_bad_response',
        message: describeFailure({ code: 'ha_bad_response' }),
      };
    }
    const devices = filterAndNormalizeStates(res.data);
    return {
      ok: true,
      configured: true,
      reachable: true,
      devices,
      count: devices.length,
      totalStates: res.data.length,
      syncedAt: new Date(now()).toISOString(),
    };
  }

  /** 기기 목록·상태 — ttlMs 동안 캐시한다(성공·실패 모두). refresh:true면 새로 읽는다. */
  async function devices({ refresh = false } = {}) {
    if (!configured) {
      return {
        ok: false,
        configured: false,
        reachable: false,
        devices: [],
        count: 0,
        message: NOT_CONFIGURED_MESSAGE,
      };
    }
    if (!refresh && cache && now() - cache.at < ttlMs) return cache.value;
    if (inflight) return inflight;
    inflight = loadDevices()
      .then((value) => {
        cache = { at: now(), value };
        return value;
      })
      .catch((error) => {
        const value = {
          ok: false,
          configured: true,
          reachable: false,
          devices: [],
          count: 0,
          code: 'ha_unreachable',
          message: describeFailure({ code: 'ha_unreachable', error: error?.message }),
        };
        cache = { at: now(), value };
        return value;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  function invalidate() {
    cache = null;
  }

  /** 캐시된 기기 이름 — 제어 결과 문구에 쓴다(없으면 entity_id). */
  function labelFor(entityId) {
    const list = cache?.value?.devices;
    if (Array.isArray(list)) {
      const found = list.find((item) => item.entity_id === entityId);
      if (found && found.name) return found.name;
    }
    const parsed = parseEntityId(entityId);
    return parsed ? parsed.objectId.replace(/_/g, ' ') : entityId;
  }

  /**
   * 엔티티 하나를 제어한다. 검증(buildHaControlPlan)을 통과한 것만 HA로 보낸다.
   * @returns {{ok:boolean, status?:number, code?:string, message:string, entity_id?:string, domain?:string, service?:string, action?:string, data?:object}}
   */
  async function control(input = {}) {
    if (!configured) {
      return { ok: false, configured: false, code: 'not_configured', status: 400, message: NOT_CONFIGURED_MESSAGE };
    }
    const plan = buildHaControlPlan(input.entity_id, input.action, input);
    if (!plan.ok) return { ...plan, configured: true, status: 400 };

    const res = await request(`/api/services/${encodeURIComponent(plan.domain)}/${encodeURIComponent(plan.service)}`, {
      method: 'POST',
      body: plan.data,
    });
    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        code: res.code || 'ha_error',
        status: 502,
        haStatus: res.status || 0,
        message: describeFailure(res),
        entity_id: plan.entity_id,
        domain: plan.domain,
        service: plan.service,
        action: plan.action,
      };
    }
    const label = labelFor(plan.entity_id);
    invalidate();
    return {
      ok: true,
      entity_id: plan.entity_id,
      domain: plan.domain,
      service: plan.service,
      action: plan.action,
      data: plan.data,
      message: describeControlMessage(plan, label),
    };
  }

  /** 예전 실행기(commands.mjs)가 쓰는 서비스 호출 — 검증 없이 계획을 그대로 보낸다. */
  async function callService({ domain, service, data = {} }) {
    if (!configured) return { ok: false, skipped: true, error: 'not_configured' };
    const res = await request(`/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`, {
      method: 'POST',
      body: data,
    });
    if (!res.ok) {
      return {
        ok: false,
        ...(res.status ? { status: res.status } : {}),
        error: res.status ? (res.code || `HA ${res.status}`) : (res.error || 'HA request failed'),
      };
    }
    invalidate();
    return { ok: true };
  }

  async function getState(entityId) {
    if (!configured) return { ok: false, skipped: true };
    const parsed = parseEntityId(entityId);
    if (!parsed) return { ok: false, error: 'invalid_entity' };
    const res = await request(`/api/states/${encodeURIComponent(parsed.entityId)}`);
    if (!res.ok) return { ok: false, status: res.status || 0 };
    return { ok: true, state: res.data };
  }

  return {
    configured,
    mode: configured ? 'live' : 'simulation',
    health,
    devices,
    control,
    invalidate,
    callService,
    getState,
  };
}
