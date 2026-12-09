/**
 * LG ThinQ Connect(공식 API) 어댑터.
 *
 *   GET  {base}/devices                    등록 기기 목록
 *   GET  {base}/devices/{id}/state         기기 상태
 *   GET  {base}/devices/{id}/profile       기기 프로필(제어 가능한 속성)
 *   POST {base}/devices/{id}/control       제어 { "operation": { ... } }
 *
 * 헤더: Authorization: Bearer <PAT>, x-country, x-client-id, x-api-key(공개 키),
 *       x-message-id(요청마다 새 값), x-service-phase: OP.
 * THINQ_TOKEN이 없으면 configured=false 이고 호출하지 않는다(호출부가 시뮬레이션을 쓴다).
 * 토큰·원본 응답은 로그·에러 메시지·HTTP 응답에 담지 않는다.
 */
import { randomBytes } from 'node:crypto';
import { iso } from './util.mjs';

export const THINQ_API_BASE = 'https://api-kic.lgthinq.com';
/** LG가 공개한 ThinQ Connect 클라이언트 키(비밀값 아님). */
export const THINQ_PUBLIC_API_KEY = 'v6GFvkweNo7DK7yD3ylIZ9w52aKBU0eJ7wLXkSR3';

const DEVICE_TYPE = {
  DEVICE_AIR_CONDITIONER: { kind: 'aircon', label: '에어컨', icon: 'snow' },
  DEVICE_WASHER: { kind: 'washer', label: '세탁기', icon: 'washer' },
  DEVICE_DRYER: { kind: 'dryer', label: '건조기', icon: 'dryer' },
  DEVICE_DISH_WASHER: { kind: 'dishwasher', label: '식기세척기', icon: 'dish' },
  DEVICE_REFRIGERATOR: { kind: 'refrigerator', label: '냉장고', icon: 'fridge' },
  DEVICE_STYLER: { kind: 'styler', label: '스타일러', icon: 'styler' },
};

/**
 * 전원 제어 값. 실제 프로필(2026-12-10 실계정 10대)에서 확인한 값만 넣는다.
 * - 세탁기·건조기는 끄기(POWER_OFF)만 있고 켜기는 코스 시작(START)뿐이라 켜기를 열지 않는다.
 * - 식기세척기·냉장고는 전원 속성이 없어 조회만 한다.
 */
const POWER = {
  DEVICE_AIR_CONDITIONER: { group: 'operation', key: 'airConOperationMode', on: 'POWER_ON', off: 'POWER_OFF' },
  DEVICE_STYLER: { group: 'operation', key: 'stylerOperationMode', on: 'POWER_ON', off: 'POWER_OFF' },
  DEVICE_WASHER: { group: 'operation', key: 'washerOperationMode', on: null, off: 'POWER_OFF' },
  DEVICE_DRYER: { group: 'operation', key: 'dryerOperationMode', on: null, off: 'POWER_OFF' },
  DEVICE_DISH_WASHER: null,
  DEVICE_REFRIGERATOR: null,
};

/** 제어 본문으로 받아도 되는 속성 그룹(기기 프로필 확인 범위). */
export const CONTROL_GROUPS = new Set([
  'operation',
  'airConJobMode',
  'temperature',
  'airFlow',
  'windDirection',
  'powerSave',
  'sleepTimer',
  'timer',
  'refrigeration',
]);

const AC_JOB_MODES = { 냉방: 'COOL', 제습: 'AIR_DRY', 송풍: 'FAN', 자동: 'AUTO', 난방: 'HEAT' };

const ERROR_TEXT = {
  not_configured: 'LG ThinQ 토큰이 설정되지 않았어요.',
  auth: 'LG ThinQ 인증이 만료됐어요. PAT 토큰을 다시 넣어 주세요.',
  offline: '기기가 LG 서버에 연결되어 있지 않아요.',
  rate_limited: 'LG ThinQ 요청이 잠시 몰렸어요. 잠시 뒤 다시 시도해 주세요.',
  timeout: 'LG ThinQ 응답이 늦어요.',
  network: 'LG ThinQ에 연결하지 못했어요.',
  unsupported_power: '이 기기는 전원 제어를 지원하지 않아요.',
  invalid_payload: '제어 값이 올바르지 않아요.',
  device_not_found: '그 기기를 찾지 못했어요.',
};

export function thinqErrorText(code) {
  return ERROR_TEXT[code] || 'LG ThinQ 요청을 처리하지 못했어요.';
}

/** 요청마다 새 x-message-id — base64url 22자. */
export function newMessageId() {
  return randomBytes(16).toString('base64url').slice(0, 22);
}

export function deviceTypeMeta(deviceType) {
  return DEVICE_TYPE[deviceType] || { kind: 'etc', label: 'LG 가전', icon: 'plug' };
}

export function powerCapability(deviceType) {
  const spec = POWER[deviceType];
  if (!spec) return { supported: false, canOn: false, canOff: false, group: null, key: null };
  return {
    supported: true,
    canOn: Boolean(spec.on),
    canOff: Boolean(spec.off),
    group: spec.group,
    key: spec.key,
  };
}

/** 응답의 response가 배열이면 첫 항목, 객체면 그대로. (세탁기 state만 배열로 온다) */
export function unwrapResponse(payload) {
  const value = payload && typeof payload === 'object' ? payload.response : null;
  if (Array.isArray(value)) return value[0] ?? null;
  return value && typeof value === 'object' ? value : null;
}

export function normalizeDeviceList(payload) {
  const value = payload && typeof payload === 'object' ? payload.response : null;
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const devices = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || typeof item.deviceId !== 'string') continue;
    const info = item.deviceInfo && typeof item.deviceInfo === 'object' ? item.deviceInfo : {};
    const meta = deviceTypeMeta(info.deviceType);
    devices.push({
      deviceId: item.deviceId,
      deviceType: typeof info.deviceType === 'string' ? info.deviceType : '',
      alias: typeof info.alias === 'string' && info.alias.trim() ? info.alias.trim() : meta.label,
      modelName: typeof info.modelName === 'string' ? info.modelName : '',
      reportable: info.reportable !== false,
      kind: meta.kind,
      typeLabel: meta.label,
    });
  }
  return devices;
}

function minutes(hour, minute) {
  const h = Number(hour);
  const m = Number(minute);
  if (!Number.isFinite(h) && !Number.isFinite(m)) return null;
  return Math.max(0, (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0));
}

const RUNNING_STATES = new Set([
  'RUNNING',
  'SPINNING',
  'DRYING',
  'WASHING',
  'RINSING',
  'PREWASH',
  'REFRESHING',
  'DETECTING',
  'INITIAL',
  'FROZEN_PREVENT_RUNNING',
  'FROZEN_PREVENT_INITIAL',
  'DETERGENT_AMOUNT',
  'ADD_DRAIN',
  'RESERVED',
  'RINSE_HOLD',
]);

/**
 * 기기 상태 → 화면·음성이 쓰는 짧은 요약. 없는 속성은 null로 둔다.
 * @param {string} deviceType
 * @param {object} state 응답의 response 한 덩어리
 */
export function summarizeState(deviceType, state) {
  const s = Array.isArray(state) ? state[0] : state;
  if (!s || typeof s !== 'object') return null;
  const currentState = typeof s.runState?.currentState === 'string' ? s.runState.currentState : null;
  const summary = {
    currentState,
    powered: null,
    running: false,
    remoteEnabled: typeof s.remoteControlEnable?.remoteControlEnabled === 'boolean'
      ? s.remoteControlEnable.remoteControlEnabled
      : null,
    remainMinutes: null,
    mode: null,
    targetTemp: null,
    currentTemp: null,
    unit: null,
    humidity: null,
    pm10: null,
    wind: null,
    door: null,
    fridgeTemp: null,
    freezerTemp: null,
  };

  if (currentState) {
    summary.running = RUNNING_STATES.has(currentState);
    if (currentState === 'POWER_OFF') summary.powered = false;
  }

  if (deviceType === 'DEVICE_AIR_CONDITIONER') {
    const op = s.operation?.airConOperationMode;
    if (op === 'POWER_ON') summary.powered = true;
    else if (op === 'POWER_OFF') summary.powered = false;
    if (typeof s.airConJobMode?.currentJobMode === 'string') summary.mode = s.airConJobMode.currentJobMode;
    if (Number.isFinite(s.temperature?.targetTemperature)) summary.targetTemp = s.temperature.targetTemperature;
    if (Number.isFinite(s.temperature?.currentTemperature)) summary.currentTemp = s.temperature.currentTemperature;
    if (typeof s.temperature?.unit === 'string') summary.unit = s.temperature.unit;
    if (Number.isFinite(s.airQualitySensor?.humidity)) summary.humidity = s.airQualitySensor.humidity;
    if (Number.isFinite(s.airQualitySensor?.PM10)) summary.pm10 = s.airQualitySensor.PM10;
    if (typeof s.airFlow?.windStrength === 'string') summary.wind = s.airFlow.windStrength;
    return summary;
  }

  if (deviceType === 'DEVICE_REFRIGERATOR') {
    const temps = Array.isArray(s.temperature) ? s.temperature : [];
    for (const item of temps) {
      if (!item || !Number.isFinite(item.targetTemperature)) continue;
      const where = String(item.locationName || '').toUpperCase();
      if (where === 'FREEZER') summary.freezerTemp = item.targetTemperature;
      else if (where === 'FRIDGE') summary.fridgeTemp = item.targetTemperature;
    }
    return summary;
  }

  if (deviceType === 'DEVICE_DISH_WASHER') {
    if (typeof s.doorStatus?.doorState === 'string') summary.door = s.doorStatus.doorState;
    summary.remainMinutes = minutes(s.timer?.remainHour, s.timer?.remainMinute);
    return summary;
  }

  // 세탁기·건조기·스타일러 — 타이머 남은 시간으로 진행을 보여 준다.
  summary.remainMinutes = minutes(s.timer?.remainHour, s.timer?.remainMinute);
  return summary;
}

/** 상태 요약 → 한 줄 설명(화면·음성 공용). */
export function describeState(deviceType, summary) {
  if (!summary) return '상태를 읽지 못했어요';
  const remain = (m) => (Number.isFinite(m) && m > 0 ? ` · ${Math.floor(m / 60) ? `${Math.floor(m / 60)}시간 ` : ''}${m % 60}분 남음` : '');
  if (deviceType === 'DEVICE_AIR_CONDITIONER') {
    if (summary.powered === false) return '꺼짐';
    const temp = Number.isFinite(summary.targetTemp) ? `${summary.targetTemp}°C` : '';
    const cur = Number.isFinite(summary.currentTemp) ? ` · 현재 ${summary.currentTemp}°C` : '';
    return `${summary.powered ? '켜짐' : '상태 확인'} ${temp}${cur}`.trim();
  }
  if (deviceType === 'DEVICE_REFRIGERATOR') {
    const parts = [];
    if (Number.isFinite(summary.fridgeTemp)) parts.push(`냉장 ${summary.fridgeTemp}°C`);
    if (Number.isFinite(summary.freezerTemp)) parts.push(`냉동 ${summary.freezerTemp}°C`);
    return parts.length ? parts.join(' · ') : '상태 확인';
  }
  if (deviceType === 'DEVICE_DISH_WASHER') {
    if (summary.running) return `작동 중${remain(summary.remainMinutes)}`;
    if (summary.powered === false) return summary.door === 'OPEN' ? '꺼짐 · 문 열림' : '꺼짐';
    return '대기 중';
  }
  if (summary.running) return `작동 중${remain(summary.remainMinutes)}`;
  if (summary.currentState === 'END') return '완료';
  if (summary.powered === false) return '꺼짐';
  return summary.currentState ? '대기 중' : '상태 확인';
}

/** AC 모드 이름(한국어) → ThinQ 값. */
export function acJobMode(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (AC_JOB_MODES[key]) return AC_JOB_MODES[key];
  const upper = key.toUpperCase();
  return ['AUTO', 'COOL', 'FAN', 'AIR_DRY', 'HEAT'].includes(upper) ? upper : null;
}

function plainPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const out = {};
  for (const [group, props] of Object.entries(payload)) {
    if (!CONTROL_GROUPS.has(group)) return null;
    if (!props || typeof props !== 'object' || Array.isArray(props)) return null;
    const values = {};
    for (const [key, value] of Object.entries(props)) {
      if (!/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(key)) return null;
      if (value === undefined || value === null) continue;
      if (!['string', 'number', 'boolean'].includes(typeof value)) return null;
      if (typeof value === 'number' && !Number.isFinite(value)) return null;
      values[key] = value;
    }
    if (!Object.keys(values).length) return null;
    out[group] = values;
  }
  return Object.keys(out).length ? out : null;
}

export function createThinq({ config, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const cfg = config?.thinq || {};
  const base = String(cfg.url || THINQ_API_BASE).replace(/\/+$/, '');
  const token = String(cfg.token || '').trim();
  const country = String(cfg.country || 'KR').toUpperCase();
  const clientId = String(cfg.clientId || 'taekyeong-homehub').slice(0, 64);
  const apiKey = String(cfg.apiKey || THINQ_PUBLIC_API_KEY);
  const timeoutMs = Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 8000;
  const configured = Boolean(token);
  const deviceTtlMs = Number(cfg.deviceTtlMs) > 0 ? Number(cfg.deviceTtlMs) : 120_000;
  const snapshotTtlMs = Number(cfg.snapshotTtlMs) > 0 ? Number(cfg.snapshotTtlMs) : 20_000;

  let deviceCache = { at: 0, devices: [] };
  let snapshotCache = { at: 0, value: null };
  let inflightSnapshot = null;

  function headers(extra = {}) {
    return {
      Authorization: `Bearer ${token}`,
      'x-country': country,
      'x-client-id': clientId,
      'x-api-key': apiKey,
      'x-message-id': newMessageId(),
      'x-service-phase': 'OP',
      Accept: 'application/json',
      ...extra,
    };
  }

  function failure(code, extra = {}) {
    return { ok: false, code, error: code, message: thinqErrorText(code), ...extra };
  }

  async function request(pathname, { method = 'GET', body = null } = {}) {
    if (!configured) return failure('not_configured', { status: 0 });
    let res;
    try {
      res = await fetchImpl(`${base}${pathname}`, {
        method,
        headers: headers(body ? { 'Content-Type': 'application/json', ...(method === 'POST' ? { 'x-conditional-control': 'true' } : {}) } : {}),
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = String(error?.name || '');
      return failure(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', { status: 0 });
    }

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (res.ok) return { ok: true, status: res.status, data };

    const apiCode = String(data?.error?.code ?? '');
    const apiMessage = String(data?.error?.message ?? '').slice(0, 120);
    if (res.status === 401 || res.status === 403) return failure('auth', { status: res.status });
    if (res.status === 429) return failure('rate_limited', { status: res.status });
    // 416 + 1222 = "Not connected device" (전원이 빠졌거나 Wi-Fi가 끊긴 기기)
    if (apiCode === '1222' || /not connected/i.test(apiMessage)) return failure('offline', { status: res.status });
    if (res.status === 404) return failure('device_not_found', { status: res.status });
    if (res.status === 400 || res.status === 409 || res.status === 416) {
      return failure('invalid_payload', { status: res.status, apiMessage });
    }
    return failure('network', { status: res.status, apiMessage });
  }

  async function listDevices({ refresh = false } = {}) {
    if (!configured) return { ok: false, code: 'not_configured', message: thinqErrorText('not_configured'), devices: [] };
    if (!refresh && deviceCache.devices.length && now() - deviceCache.at < deviceTtlMs) {
      return { ok: true, devices: deviceCache.devices, cached: true };
    }
    const res = await request('/devices');
    if (!res.ok) return { ...res, devices: [] };
    const devices = normalizeDeviceList(res.data);
    deviceCache = { at: now(), devices };
    return { ok: true, devices };
  }

  async function getState(deviceId) {
    const res = await request(`/devices/${encodeURIComponent(deviceId)}/state`);
    if (!res.ok) return res;
    const state = unwrapResponse(res.data);
    if (!state) return failure('network', { status: res.status });
    return { ok: true, status: res.status, state };
  }

  async function getProfile(deviceId) {
    return request(`/devices/${encodeURIComponent(deviceId)}/profile`);
  }

  /** 본문이 { group: { key: value } } 형태인지만 확인하고 그대로 보낸다. */
  async function control(deviceId, payload) {
    const clean = plainPayload(payload);
    if (!clean) return failure('invalid_payload');
    const res = await request(`/devices/${encodeURIComponent(deviceId)}/control`, { method: 'POST', body: clean });
    return { ...res, payload: clean };
  }

  async function setPower(deviceId, on) {
    if (typeof on !== 'boolean') return failure('invalid_payload');
    const list = await listDevices();
    if (!list.ok) return list;
    const device = list.devices.find((d) => d.deviceId === deviceId);
    if (!device) return failure('device_not_found');
    const spec = POWER[device.deviceType];
    const value = spec ? (on ? spec.on : spec.off) : null;
    if (!value) return failure('unsupported_power', { device });
    const res = await control(deviceId, { [spec.group]: { [spec.key]: value } });
    if (!res.ok) return { ...res, device };
    return { ok: true, status: res.status, device, powered: on };
  }

  /** 기기 목록 + 각 기기 상태 요약. 기기 하나가 실패해도 나머지는 보여 준다. */
  async function collect() {
    const list = await listDevices({ refresh: true });
    if (!list.ok) {
      return {
        ok: false,
        configured,
        connected: false,
        error: list.code || 'network',
        message: list.message || thinqErrorText(list.code),
        count: 0,
        onlineCount: 0,
        devices: [],
        syncedAt: iso(now()),
      };
    }
    const devices = [];
    let onlineCount = 0;
    for (const device of list.devices) {
      const state = await getState(device.deviceId);
      const capability = powerCapability(device.deviceType);
      const summary = state.ok ? summarizeState(device.deviceType, state.state) : null;
      if (state.ok) onlineCount += 1;
      devices.push({
        ...device,
        online: state.ok,
        error: state.ok ? null : state.code || 'network',
        stateText: state.ok ? describeState(device.deviceType, summary) : state.code === 'offline' ? '연결 끊김' : '상태를 읽지 못했어요',
        power: { supported: capability.supported, canOn: capability.canOn, canOff: capability.canOff },
        summary,
      });
    }
    const connected = onlineCount > 0;
    return {
      ok: true,
      configured: true,
      connected,
      error: connected ? null : 'offline',
      count: devices.length,
      onlineCount,
      devices,
      syncedAt: iso(now()),
    };
  }

  async function snapshot({ refresh = false } = {}) {
    if (!configured) {
      return {
        ok: false,
        configured: false,
        connected: false,
        mode: 'simulation',
        error: 'not_configured',
        message: thinqErrorText('not_configured'),
        count: 0,
        onlineCount: 0,
        devices: [],
        syncedAt: null,
      };
    }
    if (!refresh && snapshotCache.value && now() - snapshotCache.at < snapshotTtlMs) {
      return { ...snapshotCache.value, cached: true };
    }
    if (inflightSnapshot) return inflightSnapshot;
    inflightSnapshot = collect()
      .then((value) => {
        snapshotCache = { at: now(), value };
        return value;
      })
      .finally(() => {
        inflightSnapshot = null;
      });
    return inflightSnapshot;
  }

  /** /api/status용 — 캐시만 돌려주고, 오래됐으면 뒤에서 새로 읽는다. */
  function status() {
    if (!configured) {
      return { configured: false, mode: 'simulation', connected: false, count: 0, onlineCount: 0, error: 'not_configured', syncedAt: null };
    }
    const cached = snapshotCache.value;
    const stale = !cached || now() - snapshotCache.at >= snapshotTtlMs;
    if (stale && !inflightSnapshot) {
      snapshot({ refresh: true }).catch(() => {});
    }
    if (!cached) {
      return { configured: true, mode: 'live', connected: false, count: 0, onlineCount: 0, error: inflightSnapshot ? 'syncing' : null, syncedAt: null };
    }
    return {
      configured: true,
      mode: 'live',
      connected: cached.connected,
      count: cached.count,
      onlineCount: cached.onlineCount,
      error: cached.error,
      syncedAt: cached.syncedAt,
    };
  }

  /** 이름(별칭·종류)이나 deviceId로 기기를 찾는다 — 음성·명령 라우팅용. */
  async function resolveDevice(target) {
    const list = await listDevices();
    if (!list.ok) return list;
    const raw = String(target || '').trim();
    if (!raw) return { ok: false, code: 'device_not_found', message: thinqErrorText('device_not_found') };
    const byId = raw.replace(/^thinq[.:]/i, '');
    const exact = list.devices.find((d) => d.deviceId === byId);
    if (exact) return { ok: true, device: exact };
    const needle = byId.replace(/\s+/g, '');
    const named = list.devices.find((d) => d.alias.replace(/\s+/g, '') === needle)
      || list.devices.find((d) => d.alias.replace(/\s+/g, '').includes(needle) && needle.length >= 2);
    if (named) return { ok: true, device: named };
    return { ok: false, code: 'device_not_found', message: thinqErrorText('device_not_found') };
  }

  return {
    configured,
    mode: configured ? 'live' : 'simulation',
    base,
    listDevices,
    getState,
    getProfile,
    control,
    setPower,
    snapshot,
    status,
    resolveDevice,
  };
}
