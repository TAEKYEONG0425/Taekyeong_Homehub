/**
 * 다산지앤지 홈브레인(HEMS) 클라우드 클라이언트 — 세대 조명·콘센트·난방.
 *
 * 왜 필요한가: 조명·콘센트·월패드 난방은 LG ThinQ 공식 API에 없어서 지금까지는
 * 공기계 링콩이 LG ThinQ 앱을 눌러 조작했다. 홈브레인 앱이 쓰는 클라우드 REST API로는
 * 서버가 직접 조회·제어할 수 있다.
 *
 * 사양은 앱 v2.0.8(com.dasnagng.homebrain) APK의 DEX에서 확인했다(추측 없음).
 * `AccountApi`·`RemoteApi`의 Retrofit 애노테이션과 실제 호출부(BaseModel·RemoteModel):
 *
 *   POST account/login2
 *        account · password(평문 UTF-8의 SHA-256 소문자 hex) · apt_num ·
 *        self_account · profile_num · dong · ho
 *   POST account/refresh
 *        Authorization 헤더 + profile_num → 새 access_token
 *   GET  remote                     { light, wall_socket, heating, cooling } 지원 여부(0/1)
 *   GET  remote/light               [{ room_num, name, lights: [{ light_num, onoff }] }]
 *   GET  remote/wall_socket         [{ room_num, name, wall_sockets: [{ wall_socket_num, onoff }] }]
 *   GET  remote/heating             [{ type, room_num, unit_num, name, onoff, mode,
 *                                      setting_temperature, temperature, error_code }]
 *   PUT  remote/light/{room_num}[/{unit_num}]        onoff=0|1
 *   PUT  remote/wall_socket/{room_num}/{unit_num}    onoff=0|1
 *   PUT  remote/{type}/{room_num}/{unit_num}         type=heating, mode=<0~6> 또는 temperature=<℃>
 *
 * 로그인 응답의 access_token은 `Bearer `가 이미 붙은 문자열이다(앱은 그대로 Authorization에 넣는다).
 * User-Agent는 앱이 고정으로 보내는 `Android_109`.
 *
 * 계정·비밀번호·단지 코드는 환경변수로만 받고 응답·로그·화면에는 절대 싣지 않는다.
 * 설정이 없으면 configured:false로 아무 요청도 보내지 않는다(ThinQ·HA와 같은 방식).
 */
import { createHash } from 'node:crypto';
import { clampNumber } from './util.mjs';

/** 앱의 난방 모드 값 — RoomViewModel$Heating.updateLinkage의 packed-switch에서 확인. */
export const HEATING_MODE = {
  off: 0,
  heating: 1,
  away: 2,
  timer: 3,
  schedule: 4,
  hotwater: 5,
  locked: 6,
};

/** 값 → 이름. 화면·음성에서 쓰는 이름이다. */
export const HEATING_MODE_NAMES = {
  0: 'off',
  1: 'heating',
  2: 'away',
  3: 'timer',
  4: 'schedule',
  5: 'hotwater',
  6: 'locked',
};

/** 이름 → 화면에 보여 줄 한국어(앱의 mode_title과 같은 말). */
export const HEATING_MODE_LABELS = {
  off: '난방 OFF',
  heating: '난방중',
  away: '외출 모드',
  timer: '타이머 모드',
  schedule: '예약 모드',
  hotwater: '온수 모드',
  locked: '난방 잠금',
};

/** 기기 종류 → 부를 이름. */
export const HOMEBRAIN_KIND_LABELS = { light: '조명', socket: '콘센트', heating: '난방' };

/** 난방 설정 온도 허용 범위(℃). 이 밖의 값은 서버로 보내지 않는다. */
const HEATING_MIN = 5;
const HEATING_MAX = 40;

/** 화면·음성에서 쓰는 방 이름 → 홈브레인 방 이름 조각. */
const ROOM_KEYWORDS = {
  living: ['거실'],
  bedroom1: ['방1', '방 1', '침실1', '침실 1'],
  // 이 단지 도면에서 안방(큰방)은 방2다 — 앱에 '안방'으로 등록된 집도 같은 방으로 읽는다.
  bedroom2: ['방2', '방 2', '침실2', '침실 2', '안방', '부부방', '큰방'],
  bedroom3: ['방3', '방 3', '침실3', '침실 3'],
};

/** 이름을 못 찾았을 때 쓰는 이 단지 기준 방 번호(거실 1 · 방1 2 · 방2 3 · 방3 4). */
const ROOM_FALLBACK = { living: 1, bedroom1: 2, bedroom2: 3, bedroom3: 4 };

function sha256Hex(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/** 응답이 배열이거나 `{data|list|items:[…]}`로 감싸져 있어도 배열을 꺼낸다. */
function asList(payload, ...keys) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  for (const key of keys) if (Array.isArray(payload[key])) return payload[key];
  for (const key of ['data', 'list', 'items', 'rooms']) if (Array.isArray(payload[key])) return payload[key];
  return [];
}

/** 응답 본문이 `{data:{…}}`로 감싸져 있으면 안쪽을 쓴다. */
function asObject(payload) {
  if (payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
    return payload.data;
  }
  return payload && typeof payload === 'object' ? payload : {};
}

function flag(value) {
  return Number(value) === 1 || value === true;
}

function roomKeyOf(room) {
  const name = String(room?.name || '');
  for (const [key, words] of Object.entries(ROOM_KEYWORDS)) {
    if (words.some((word) => name.includes(word))) return key;
  }
  const num = Number(room?.room_num);
  return Number.isFinite(num) ? `room${num}` : '';
}

/** 방 힌트(living · bedroom1 · room_num)가 이 방인지. */
function matchesRoom(hint, room) {
  const text = String(hint ?? '').trim().toLowerCase();
  if (!text) return false;
  const num = Number(room?.room_num);
  if (/^\d+$/.test(text)) return Number.isFinite(num) && num === Number(text);
  const words = ROOM_KEYWORDS[text];
  const name = String(room?.name || '');
  if (words && words.some((word) => name.includes(word))) return true;
  if (words && Number.isFinite(num) && ROOM_FALLBACK[text] === num) return true;
  return name.trim().toLowerCase() === text;
}

/** 모드 이름·숫자 → 앱 모드 값. 모르는 값이면 null. */
export function heatingModeValue(input) {
  if (input === undefined || input === null || input === '') return null;
  if (typeof input === 'number' && Number.isFinite(input)) {
    return HEATING_MODE_NAMES[Math.round(input)] ? Math.round(input) : null;
  }
  const text = String(input).trim().toLowerCase();
  if (/^\d+$/.test(text)) return heatingModeValue(Number(text));
  const aliases = {
    off: 'off', 꺼짐: 'off', '난방 off': 'off', '난방off': 'off', 정지: 'off',
    on: 'heating', 켜짐: 'heating', 난방: 'heating', 난방중: 'heating', heating: 'heating',
    away: 'away', 외출: 'away', '외출 모드': 'away',
    timer: 'timer', 타이머: 'timer',
    schedule: 'schedule', 예약: 'schedule', '예약 모드': 'schedule',
    hotwater: 'hotwater', 온수: 'hotwater', '온수 모드': 'hotwater',
    locked: 'locked', 잠금: 'locked', '난방 잠금': 'locked',
  };
  const name = aliases[text];
  return name && name in HEATING_MODE ? HEATING_MODE[name] : null;
}

export function heatingModeLabel(value) {
  const name = HEATING_MODE_NAMES[Number(value)];
  return name ? HEATING_MODE_LABELS[name] : '';
}

/** 기기 종류 이름 정리 — `outlet`·`콘센트`도 받는다. */
export function normalizeKind(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (['light', 'lights', '조명', '불', '전등'].includes(text)) return 'light';
  if (['socket', 'sockets', 'outlet', 'wall_socket', '콘센트'].includes(text)) return 'socket';
  if (['heating', 'heat', '난방', '온돌'].includes(text)) return 'heating';
  return '';
}

/**
 * 홈브레인 클라이언트.
 * @param {{config:object, fetchImpl?:Function, now?:Function}} options
 */
export function createHomebrain({ config, fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const cfg = (config && config.homebrain) || {};
  const base = String(cfg.apiBase || 'https://api.dasangng.co.kr').replace(/\/+$/, '');
  const account = String(cfg.account || '').trim();
  const password = String(cfg.password || '');
  const passwordSha256 = String(cfg.passwordSha256 || '').trim().toLowerCase();
  const aptNum = String(cfg.aptNum || '').trim();
  const dong = String(cfg.dong || '').trim();
  const ho = String(cfg.ho || '').trim();
  const profileNum = Number.isFinite(Number(cfg.profileNum)) ? Number(cfg.profileNum) : 0;
  const timeoutMs = Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 8000;
  const ttlMs = Number(cfg.ttlMs) > 0 ? Number(cfg.ttlMs) : 15000;
  const userAgent = String(cfg.userAgent || 'Android_109');
  const configured = Boolean(account && aptNum && (password || passwordSha256));

  let token = '';
  let cache = null;
  let inflight = null;
  let loginPromise = null;
  const last = { at: null, error: null, aptName: '' };

  function notConfigured() {
    return {
      ok: false,
      configured: false,
      code: 'not_configured',
      status: 400,
      message: '홈브레인 계정이 아직 서버에 설정되지 않았어요. (HOMEBRAIN_ACCOUNT · HOMEBRAIN_PASSWORD · HOMEBRAIN_APT_NUM)',
    };
  }

  /** 비밀번호는 평문이 아니라 SHA-256 hex로 보낸다(앱과 같은 방식). 평문은 여기서만 쓴다. */
  function passwordHash() {
    if (passwordSha256) {
      return /^[0-9a-f]{64}$/.test(passwordSha256) ? passwordSha256 : '';
    }
    return password ? sha256Hex(password) : '';
  }

  function authHeader() {
    if (!token) return '';
    return /^bearer\s/i.test(token) ? token : `Bearer ${token}`;
  }

  async function raw(path, { method = 'GET', form = null, auth = false } = {}) {
    const url = `${base}${path.startsWith('/') ? path : `/${path}`}`;
    const headers = { accept: 'application/json', 'user-agent': userAgent };
    if (auth) headers.authorization = authHeader();
    let body;
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(form)) {
        if (value === undefined || value === null || value === '') continue;
        params.append(key, String(value));
      }
      body = params.toString();
    }
    try {
      const res = await fetchImpl(url, {
        method,
        headers,
        ...(body ? { body } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      let data = null;
      try {
        data = typeof res.json === 'function' ? await res.json() : null;
      } catch {
        data = null;
      }
      return { ok: Boolean(res.ok), status: Number(res.status) || 0, data };
    } catch (error) {
      return { ok: false, status: 0, error: error?.message || 'network' };
    }
  }

  /** 서버가 준 오류 문구에서 사람이 읽을 부분만 짧게 뽑는다(비밀값은 담기지 않는다). */
  function describeFailure(res) {
    if (res.error) return res.error;
    const data = res.data;
    const message = data && typeof data === 'object' ? data.message ?? data.error ?? data.detail : data;
    if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 160);
    if (message && typeof message === 'object') {
      const first = Object.values(message).find((v) => typeof v === 'string');
      if (first) return first.slice(0, 160);
    }
    return res.status ? `HTTP ${res.status}` : '응답 없음';
  }

  async function login() {
    if (!configured) return notConfigured();
    const hash = passwordHash();
    if (!hash) return { ok: false, code: 'bad_password', status: 400, message: 'HOMEBRAIN_PASSWORD 또는 HOMEBRAIN_PASSWORD_SHA256 값이 올바르지 않아요.' };
    const res = await raw('/account/login2', {
      method: 'POST',
      form: {
        account,
        password: hash,
        apt_num: aptNum,
        self_account: 1,
        profile_num: profileNum,
        dong,
        ho,
      },
    });
    const data = asObject(res.data);
    const access = String(data.access_token || data.accessToken || '');
    if (!res.ok || !access) {
      token = '';
      const detail = describeFailure(res);
      last.error = detail;
      return { ok: false, code: 'login_failed', status: 502, message: `홈브레인 로그인에 실패했어요. (${detail})` };
    }
    token = access;
    last.error = null;
    last.at = now();
    if (typeof data.apt_name === 'string' && data.apt_name) last.aptName = data.apt_name;
    return { ok: true };
  }

  function ensureSession() {
    if (!configured) return Promise.resolve(notConfigured());
    if (token) return Promise.resolve({ ok: true });
    if (!loginPromise) {
      loginPromise = login().finally(() => {
        loginPromise = null;
      });
    }
    return loginPromise;
  }

  /** access_token 만료 — refresh_token 대신 지금 토큰을 Authorization에 넣어 새 토큰을 받는다(앱과 같다). */
  async function refreshSession() {
    if (!token) return login();
    const res = await raw('/account/refresh', { method: 'POST', auth: true, form: { profile_num: profileNum } });
    const data = asObject(res.data);
    const access = String(data.access_token || data.accessToken || '');
    if (res.ok && access) {
      token = access;
      return { ok: true };
    }
    return login();
  }

  /** 인증 요청 하나. 401이면 한 번 새 토큰을 받아 다시 보낸다. */
  async function api(path, { method = 'GET', form = null, retry = true } = {}) {
    const ready = await ensureSession();
    if (!ready.ok) return ready;
    const res = await raw(path, { method, form, auth: true });
    if (res.status === 401 && retry) {
      const renewed = await refreshSession();
      if (!renewed.ok) return renewed;
      return api(path, { method, form, retry: false });
    }
    if (!res.ok) {
      const detail = describeFailure(res);
      last.error = detail;
      return {
        ok: false,
        code: res.status === 401 ? 'unauthorized' : 'api_failed',
        status: res.status === 401 ? 401 : 502,
        message: res.status === 401
          ? '홈브레인 로그인이 만료됐어요. 계정 정보를 확인해 주세요.'
          : `홈브레인이 응답하지 않았어요. (${detail})`,
      };
    }
    last.error = null;
    last.at = now();
    return { ok: true, data: res.data };
  }

  /** 방 목록 — 조명·콘센트·난방 목록에서 이름을 모아 만든다. */
  function roomsFrom(lights, sockets, heating) {
    const map = new Map();
    for (const item of [...lights, ...sockets, ...heating]) {
      const num = Number(item && (item.room ?? item.room_num));
      if (!Number.isFinite(num)) continue;
      if (map.has(num)) continue;
      const name = String(item.name || '').trim() || `${num}번 방`;
      map.set(num, { room_num: num, name, key: item.key || roomKeyOf({ room_num: num, name }) });
    }
    return [...map.values()].sort((a, b) => a.room_num - b.room_num);
  }

  function mapLights(payload) {
    return asList(payload, 'lights').map((item) => {
      const roomNum = Number(item && item.room_num);
      const units = asList(item && item.lights, 'lights').map((unit) => ({
        unit: Number(unit && unit.light_num),
        on: flag(unit && unit.onoff),
      }));
      return {
        room: roomNum,
        key: roomKeyOf({ ...item, room_num: roomNum }),
        name: String((item && item.name) || '').trim() || `${roomNum}번 방`,
        on: units.some((unit) => unit.on),
        count: units.length,
        units,
      };
    }).filter((item) => Number.isFinite(item.room));
  }

  function mapSockets(payload) {
    return asList(payload, 'wall_sockets').map((item) => {
      const roomNum = Number(item && item.room_num);
      const units = asList(item && item.wall_sockets, 'wall_sockets').map((unit) => ({
        unit: Number(unit && unit.wall_socket_num),
        on: flag(unit && unit.onoff),
        power: Number(unit && unit.current_power) || 0,
      }));
      return {
        room: roomNum,
        key: roomKeyOf({ ...item, room_num: roomNum }),
        name: String((item && item.name) || '').trim() || `${roomNum}번 방`,
        on: units.some((unit) => unit.on),
        count: units.length,
        units,
      };
    }).filter((item) => Number.isFinite(item.room));
  }

  function mapHeating(payload) {
    return asList(payload, 'heating').map((item) => {
      const mode = Number(item && item.mode);
      const roomNum = Number(item && item.room_num);
      return {
        room: roomNum,
        key: roomKeyOf({ ...item, room_num: roomNum }),
        name: String((item && item.name) || '').trim() || `${roomNum}번 방`,
        unit: Number(item && item.unit_num),
        on: Number(item && item.onoff) === 1 || (Number.isFinite(mode) && mode === HEATING_MODE.heating),
        mode: Number.isFinite(mode) ? mode : null,
        modeName: Number.isFinite(mode) ? HEATING_MODE_NAMES[mode] || '' : '',
        modeLabel: Number.isFinite(mode) ? heatingModeLabel(mode) : '',
        target: Number(item && item.setting_temperature) || null,
        current: Number(item && item.temperature) || null,
        error: String((item && item.error_code) || ''),
      };
    }).filter((item) => Number.isFinite(item.room));
  }

  function emptySnapshot() {
    return {
      ok: false,
      configured: false,
      mode: 'off',
      aptName: '',
      rooms: [],
      lights: [],
      sockets: [],
      heating: [],
      capabilities: { light: 0, wall_socket: 0, heating: 0, cooling: 0 },
      syncedAt: null,
      message: '홈브레인 계정이 아직 서버에 설정되지 않았어요.',
    };
  }

  /**
   * 조명·콘센트·난방 상태. 화면 폴링이 홈브레인 쪽을 몰리게 하지 않도록 ttl만큼 캐시한다.
   */
  async function loadSnapshot() {
    const [available, lights, sockets, heating] = await Promise.all([
      api('/remote'),
      api('/remote/light'),
      api('/remote/wall_socket'),
      api('/remote/heating'),
    ]);
    const results = [available, lights, sockets, heating];
    const denied = results.find((r) => !r.ok && r.code !== 'not_configured');
    const anyOk = results.some((r) => r.ok);
    if (!anyOk) {
      const failed = results.find((r) => !r.ok) || { message: '홈브레인 상태를 읽지 못했어요.' };
      return {
        ...emptySnapshot(),
        configured: true,
        mode: 'live',
        message: failed.message,
        code: failed.code || 'api_failed',
      };
    }
    const lightList = mapLights(lights.ok ? lights.data : []);
    const socketList = mapSockets(sockets.ok ? sockets.data : []);
    const heatingList = mapHeating(heating.ok ? heating.data : []);
    const caps = asObject(available.ok ? available.data : {});
    return {
      ok: true,
      configured: true,
      mode: 'live',
      aptName: last.aptName,
      rooms: roomsFrom(lightList, socketList, heatingList),
      lights: lightList,
      sockets: socketList,
      heating: heatingList,
      capabilities: {
        light: flag(caps.light) ? 1 : 0,
        wall_socket: flag(caps.wall_socket) ? 1 : 0,
        heating: flag(caps.heating) ? 1 : 0,
        cooling: flag(caps.cooling) ? 1 : 0,
      },
      syncedAt: last.at ? new Date(last.at).toISOString() : null,
      ...(denied ? { warning: denied.message } : {}),
    };
  }

  async function snapshot({ refresh = false } = {}) {
    if (!configured) return emptySnapshot();
    if (!refresh && cache && now() - cache.at < ttlMs) return cache.value;
    if (inflight) return inflight;
    inflight = loadSnapshot()
      .then((value) => {
        cache = { at: now(), value };
        return value;
      })
      .catch((error) => ({
        ...emptySnapshot(),
        configured: true,
        mode: 'live',
        message: `홈브레인 상태를 읽지 못했어요. (${error?.message || 'unknown'})`,
      }))
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  function invalidate() {
    cache = null;
  }

  /** 방 찾기 — 이름 우선, 없으면 이 단지 기준 번호(거실 1 · 방1 2 …). */
  function findRoom(rooms, hint) {
    const list = Array.isArray(rooms) ? rooms : [];
    if (!list.length) return null;
    const exact = list.find((room) => matchesRoom(hint, room));
    if (exact) return exact;
    return null;
  }

  /**
   * 조명·콘센트·난방 제어.
   * @param {{kind?:string, type?:string, room?:string|number, unit?:number, action:string, params?:object}} input
   */
  async function control(input = {}) {
    if (!configured) return notConfigured();
    const kind = normalizeKind(input.kind ?? input.type);
    if (!kind) {
      return { ok: false, code: 'unknown_type', status: 400, message: '홈브레인 기기는 조명(light)·콘센트(socket)·난방(heating) 중 하나여야 해요.' };
    }
    const action = String(input.action || '').toLowerCase().trim();
    const params = input.params && typeof input.params === 'object' ? input.params : {};
    const roomHint = input.room ?? params.room ?? 'living';

    const current = await snapshot();
    if (!current.ok) return { ok: false, code: current.code || 'api_failed', status: 502, message: current.message };

    const roomMatches = (list) => (Array.isArray(list) ? list : []).filter((entry) => matchesRoom(roomHint, { room_num: entry.room, name: entry.name }));
    const roomNotFound = () => ({
      ok: false,
      code: 'room_not_found',
      status: 404,
      message: `홈브레인에서 ${roomHint === 'living' ? '거실' : roomHint} ${HOMEBRAIN_KIND_LABELS[kind]}을 찾지 못했어요.`,
    });

    const wantedUnit = Number(input.unit ?? params.unit);
    let unit = Number.isFinite(wantedUnit) ? wantedUnit : NaN;
    let item = null;

    if (kind === 'heating') {
      // 난방은 방마다 난방기(unit)가 따로 있다 — 목록에서 그 방의 항목을 모아 고른다.
      const same = roomMatches(current.heating);
      if (!same.length) return roomNotFound();
      if (Number.isFinite(unit)) {
        item = same.find((entry) => Number(entry.unit) === unit) || null;
        if (!item) return { ok: false, code: 'unknown_unit', status: 404, message: `${same[0].name} 난방에 ${unit}번이 없어요.` };
      } else if (same.length === 1) {
        item = same[0];
        unit = Number(item.unit);
      } else {
        return {
          ok: false,
          code: 'unit_required',
          status: 400,
          message: `${same[0].name} 난방이 ${same.length}개예요. 몇 번 난방인지 알려 주세요.`,
          choices: same.map((entry) => entry.unit),
        };
      }
    } else {
      item = roomMatches(kind === 'light' ? current.lights : current.sockets)[0] || null;
      if (!item) return roomNotFound();
    }

    const label = `${item.name} ${HOMEBRAIN_KIND_LABELS[kind]}`;

    if (kind === 'socket') {
      if (!Number.isFinite(unit)) {
        if (item.count === 0) {
          return { ok: false, code: 'no_units', status: 404, message: `${label}이(가) 홈브레인에 등록되어 있지 않아요.` };
        }
        if (item.count === 1) unit = item.units[0]?.unit;
        else {
          return {
            ok: false,
            code: 'unit_required',
            status: 400,
            message: `${label}이(가) ${item.count}개예요. 몇 번 콘센트인지 알려 주세요.`,
            choices: item.units.map((u) => u.unit),
          };
        }
      }
    }

    if (kind !== 'heating' && Number.isFinite(unit) && !item.units.some((u) => u.unit === unit)) {
      return { ok: false, code: 'unknown_unit', status: 404, message: `${label}에 ${unit}번이 없어요.` };
    }

    const roomPath = `/remote/${kind === 'socket' ? 'wall_socket' : 'light'}/${item.room}`;

    if (kind === 'light' || kind === 'socket') {
      const unitState = Number.isFinite(unit) ? item.units.find((u) => u.unit === unit) : null;
      let on;
      if (action === 'turn_on' || action === 'on') on = true;
      else if (action === 'turn_off' || action === 'off') on = false;
      else if (action === 'toggle') on = !(unitState ? unitState.on : item.on);
      else {
        return { ok: false, code: 'unsupported_action', status: 400, message: `${label}는 켜기·끄기만 할 수 있어요.` };
      }
      if (Number.isFinite(unit) && kind === 'light') {
        const known = item.units.some((u) => u.unit === unit);        if (!known) return { ok: false, code: 'unknown_unit', status: 404, message: `${label}에 ${unit}번이 없어요.` };
      }
      const path = Number.isFinite(unit) ? `${roomPath}/${unit}` : roomPath;
      const sent = await api(path, { method: 'PUT', form: { onoff: on ? 1 : 0 } });
      if (!sent.ok) return sent;
      invalidate();
      return {
        ok: true,
        kind,
        room: item.room,
        roomName: item.name,
        unit: Number.isFinite(unit) ? unit : null,
        action: on ? 'turn_on' : 'turn_off',
        on,
        message: `${label}을 ${on ? '켰어요' : '껐어요'}.`,
      };
    }

    // 난방 — 앱은 모드(mode)와 설정 온도(temperature)만 보낸다.
    const modeNow = item.mode;
    let form = null;
    let appliedAction = action;
    let appliedMode = null;
    let appliedTemp = null;
    if (action === 'turn_on' || action === 'on') {
      appliedMode = HEATING_MODE.heating;
      form = { mode: appliedMode };
    } else if (action === 'turn_off' || action === 'off') {
      appliedMode = HEATING_MODE.off;
      form = { mode: appliedMode };
    } else if (action === 'toggle') {
      appliedMode = item.on ? HEATING_MODE.off : HEATING_MODE.heating;
      form = { mode: appliedMode };
      appliedAction = appliedMode === HEATING_MODE.off ? 'turn_off' : 'turn_on';
    } else if (action === 'set_temperature' || action === 'temperature') {
      const requested = clampNumber(params.temperature ?? params.value ?? params.target, HEATING_MIN, HEATING_MAX);
      if (requested === null) {
        return { ok: false, code: 'bad_temperature', status: 400, message: '난방 온도(℃)를 숫자로 알려 주세요.' };
      }
      appliedTemp = Math.round(requested);
      form = { temperature: appliedTemp };
    } else if (action === 'set_mode' || action === 'mode') {
      appliedMode = heatingModeValue(params.mode ?? params.value);
      if (appliedMode === null) {
        return {
          ok: false,
          code: 'bad_mode',
          status: 400,
          message: '난방 모드는 끄기(off)·난방(heating)·외출(away)·타이머(timer)·예약(schedule)·온수(hotwater)·잠금(locked) 중 하나예요.',
        };
      }
      form = { mode: appliedMode };
      appliedAction = appliedMode === HEATING_MODE.off ? 'turn_off' : 'turn_on';
    } else {
      return { ok: false, code: 'unsupported_action', status: 400, message: `${label}은(는) 켜기·끄기·온도·모드 제어만 할 수 있어요.` };
    }

    const sent = await api(`/remote/heating/${item.room}/${item.unit}`, { method: 'PUT', form });
    if (!sent.ok) return sent;
    invalidate();
    let message;
    if (appliedTemp !== null) message = `${label}을 ${appliedTemp}도로 맞췄어요.`;
    else if (appliedMode === HEATING_MODE.off) message = `${label}을 껐어요.`;
    else if (appliedMode === HEATING_MODE.heating && (action === 'turn_on' || action === 'toggle')) message = `${label}을 켰어요.`;
    else message = `${label}을 '${heatingModeLabel(appliedMode)}'(으)로 바꿨어요.`;
    return {
      ok: true,
      kind: 'heating',
      room: item.room,
      roomName: item.name,
      unit: item.unit,
      action: appliedAction,
      mode: appliedMode,
      modeLabel: appliedMode === null ? '' : heatingModeLabel(appliedMode),
      modeBefore: modeNow,
      temperature: appliedTemp,
      message,
    };
  }

  function status() {
    return {
      configured,
      mode: configured ? 'live' : 'off',
      aptName: last.aptName || '',
      syncedAt: last.at ? new Date(last.at).toISOString() : null,
      error: last.error || null,
    };
  }

  return { configured, status, snapshot, control, invalidate, findRoom, rooms: ROOM_KEYWORDS };
}
