/**
 * 매크로드로이드(MacroDroid Pro) 웹훅 — 홈허브 → 폰 매크로.
 *
 * 왜 필요한가: TV·월패드(조명/난방/환기)는 LG ThinQ 공식 API에 없고 앱 화면에만 있다.
 * 홈허브는 지금까지 이 기기들을 링콩(폰) 릴레이로 눌러 달라고 부탁했다. 그런데 폰이
 * 늘 켜져 있지 않거나, 화면을 읽어 누르는 대신 **정해진 매크로 한 번**으로 끝내고
 * 싶을 때가 있다(태경 님은 MacroDroid Pro를 쓰고, 폴드7에서 공기계로 옮길 예정).
 * 그래서 홈허브 서버가 MacroDroid의 인터넷 웹훅을 직접 부른다:
 *
 *   https://trigger.macrodroid.com/<deviceId>/<identifier>?value=...
 *
 * 계약(MacroDroid 위키, Trigger: Webhook (URL)):
 * - device id는 앱마다 다른 긴 UUID. 앱을 지웠다 깔면 바뀌지만, 앱의
 *   `Export Device ID` / `Import Device ID`로 옮기면 주소가 그대로 유지된다.
 * - identifier는 사용자가 정하는 이름. 같은 폰에 여러 웹훅을 둘 수 있다.
 * - `?이름=값` 쿼리는 이미 있는 MacroDroid 변수를 채운다(변수를 새로 만들지는 않는다).
 * - 배달은 Firebase 푸시라 Google Play 서비스가 있는 폰에서만 동작한다.
 *
 * 안전(SSRF): 발신 주소는 **오직** 위 형식만 만든다. 사용자가 넣은 deviceId·
 * identifier는 각각 정해진 글자만 통과시키고, 만들어진 주소를 한 번 더 검사해
 * 호스트·프로토콜·경로 칸 수가 다르면 fetch하지 않는다. 임의 URL·사설 IP는
 * 만들어질 수 없다.
 *
 * 비밀값: deviceId와 역방향 이벤트 토큰(webhookSecret)은 `data/macrodroid.json`에만
 * 저장하고, 브라우저에는 `configured`·마스킹만 내보낸다. 새로 만든 토큰만 그 응답
 * 한 번에 원문을 담는다(폰에 붙여 넣을 수 있도록).
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { iso } from './util.mjs';

/** MacroDroid 웹훅이 사는 곳. 이 호스트 밖으로는 절대 보내지 않는다. */
export const TRIGGER_HOST = 'trigger.macrodroid.com';
export const TRIGGER_BASE = `https://${TRIGGER_HOST}`;

/** device id는 UUID 모양(하이픈 포함). 길이만 넉넉히 두고 글자는 좁게 받는다. */
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{6,80}$/;
/** identifier — 경로 한 칸에 들어가는 이름. `/`·`?`·`#`는 만들 수 없다. */
export const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** 홈허브가 기본으로 부르는 매크로. 사용자가 이름(identifier)을 바꿀 수 있다. */
export const DEFAULT_MACROS = [
  { key: 'tv_on', label: 'TV 켜기', action: 'TV 전원 켜기', identifier: 'homehub_tv_on' },
  { key: 'tv_off', label: 'TV 끄기', action: 'TV 전원 끄기', identifier: 'homehub_tv_off' },
  { key: 'tv_youtube', label: 'TV 유튜브', action: 'TV에서 유튜브 틀기', identifier: 'homehub_youtube' },
  { key: 'light_on', label: '조명 켜기', action: '거실 조명 켜기', identifier: 'homehub_light_on' },
  { key: 'light_off', label: '조명 끄기', action: '거실 조명 끄기', identifier: 'homehub_light_off' },
  { key: 'heating_on', label: '난방 켜기', action: '난방 켜기', identifier: 'homehub_heating_on' },
  { key: 'heating_off', label: '난방 끄기', action: '난방 끄기', identifier: 'homehub_heating_off' },
  { key: 'custom', label: '직접 부르기', action: '직접 정한 매크로', identifier: 'homehub_custom' },
];

export const MACRO_KEYS = DEFAULT_MACROS.map((macro) => macro.key);

/** 쿼리로 넘길 수 있는 변수 이름. 그 밖의 키는 조용히 버린다. */
export const PARAM_KEYS = ['value', 'text', 'volume', 'brightness', 'source', 'room', 'message'];

const LABELS = new Map(DEFAULT_MACROS.map((macro) => [macro.key, macro]));
const MAX_VALUE_LENGTH = 200;

/** 비교적 안전한 동등 비교(길이가 다르면 false). 토큰 검증에 쓴다. */
function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.from(String(b ?? ''), 'utf8');
  if (!left.length || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function normalizeDeviceId(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  // 붙여 넣을 때 섞여 들어오는 공백·따옴표만 걷어낸다(괄호 같은 글자는 그대로 두고 검사에서 걸러진다).
  const cleaned = raw.replace(/^[\s"']+|[\s"']+$/g, '').trim();
  return DEVICE_ID_PATTERN.test(cleaned) ? cleaned : '';
}

export function normalizeIdentifier(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  return IDENTIFIER_PATTERN.test(raw) ? raw : '';
}

/** deviceId·identifier가 모두 안전할 때만 웹훅 주소를 만든다. 아니면 null. */
export function buildTriggerUrl(deviceId, identifier) {
  const id = normalizeDeviceId(deviceId);
  const name = normalizeIdentifier(identifier);
  if (!id || !name) return null;
  return `${TRIGGER_BASE}/${id}/${name}`;
}

/**
 * 만들어진 주소가 정말 MacroDroid 웹훅 한 칸인지 마지막으로 확인한다.
 * (buildTriggerUrl을 거치면 늘 참이지만, fetch 직전 방어선을 하나 더 둔다.)
 */
export function isAllowedTriggerUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || ''));
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.hostname !== TRIGGER_HOST) return false;
  if (url.port || url.username || url.password) return false;
  const parts = url.pathname.split('/').filter(Boolean);
  return parts.length === 2 && Boolean(normalizeDeviceId(parts[0])) && Boolean(normalizeIdentifier(parts[1]));
}

/** 화면에 보여 줄 마스킹 — 마지막 4글자만 남긴다. */
export function mask(value, { keep = 4 } = {}) {
  const raw = typeof value === 'string' ? value : '';
  if (!raw) return '';
  if (raw.length <= keep) return '••••';
  return `••••••${raw.slice(-keep)}`;
}

/** 쿼리 값 하나를 다듬는다. 객체·배열은 받지 않고, 긴 글자는 자른다. */
function cleanParamValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value !== 'string') return null;
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_VALUE_LENGTH);
  return clean || null;
}

/** 넘겨도 되는 변수만 골라 `{ 이름: 값 }`으로 만든다. */
export function cleanParams(params) {
  const out = {};
  if (!params || typeof params !== 'object' || Array.isArray(params)) return out;
  for (const key of PARAM_KEYS) {
    if (!(key in params)) continue;
    const value = cleanParamValue(params[key]);
    if (value !== null) out[key] = value;
  }
  return out;
}

/**
 * 매크로 호출. URL은 buildTriggerUrl로만 만들고, 실패해도 던지지 않는다.
 * @returns {Promise<{ok: boolean, status: number, message: string, code?: string, identifier?: string}>}
 */
export async function triggerMacro({
  deviceId,
  identifier,
  params = {},
  fetchImpl = globalThis.fetch,
  timeoutMs = 6000,
} = {}) {
  const base = buildTriggerUrl(deviceId, identifier);
  if (!base) {
    return { ok: false, status: 0, code: 'invalid_target', message: 'Device ID나 매크로 이름의 형식이 올바르지 않아요.' };
  }
  const url = new URL(base);
  for (const [key, value] of Object.entries(cleanParams(params))) url.searchParams.set(key, value);
  if (!isAllowedTriggerUrl(`${url.origin}${url.pathname}`)) {
    return { ok: false, status: 0, code: 'blocked_url', message: 'MacroDroid 웹훅 주소가 아니어서 보내지 않았어요.' };
  }
  const name = normalizeIdentifier(identifier);
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 0, code: 'unavailable', message: '지금은 웹훅을 보낼 수 없어요.' };
  }
  try {
    const options = { method: 'GET', redirect: 'error' };
    // 테스트가 넣은 가짜 fetch에는 타이머를 붙이지 않는다(끝나지 않은 타이머가 남지 않게).
    if (fetchImpl === globalThis.fetch) {
      options.signal = AbortSignal.timeout(Math.min(20000, Math.max(1000, Number(timeoutMs) || 6000)));
    }
    const res = await fetchImpl(url.toString(), options);
    const status = Number(res?.status) || 0;
    const ok = Boolean(res?.ok);
    return {
      ok,
      status,
      identifier: name,
      message: ok ? '매크로드로이드에 신호를 보냈어요.' : `매크로드로이드가 ${status || '응답 없이'} 돌려줬어요.`,
    };
  } catch (error) {
    const reason = error?.name === 'TimeoutError' ? '시간이 초과됐어요' : error?.message || '연결에 실패했어요';
    return { ok: false, status: 0, code: 'network', identifier: name, message: `매크로드로이드에 닿지 못했어요. (${reason})` };
  }
}

/**
 * 기기 명령 → 부를 매크로. 뜻이 분명한 켜기/끄기만 고른다.
 * `toggle`은 지금 상태를 모르므로 부르지 않는다(두 번 실행되면 반대로 될 수 있다).
 */
export function macroKeyFor({ target, action, params = {} } = {}) {
  const name = String(target || '').trim().toLowerCase();
  const act = String(action || '').trim().toLowerCase();
  if (!name || !act) return null;

  const isTv = name === 'tv' || name === 'media_player.living_tv' || name === 'thinqapp:tv';
  const isLight = name.startsWith('light.');
  const isHeat = name.startsWith('heat.');

  if (isTv) {
    if (act === 'turn_on') return 'tv_on';
    if (act === 'turn_off') return 'tv_off';
    if (act === 'select_source' && /youtube|유튜브/i.test(String(params.source || ''))) return 'tv_youtube';
    return null;
  }
  if (isLight) {
    if (act === 'turn_on') return 'light_on';
    if (act === 'turn_off') return 'light_off';
    return null;
  }
  if (isHeat) {
    if (act === 'turn_on') return 'heating_on';
    if (act === 'turn_off') return 'heating_off';
    return null;
  }
  return null;
}

/**
 * 기기 명령의 파라미터 중 매크로에 쓸 만한 값만 골라 쿼리로 만든다.
 * (링콩 릴레이용 긴 지시문 `text` 같은 것은 폰 매크로에 필요 없다.)
 */
export function macroParamsFor({ action, params = {} } = {}) {
  const p = params && typeof params === 'object' ? params : {};
  const out = {};
  const act = String(action || '').toLowerCase();
  if (act === 'turn_on') {
    const brightness = Number(p.brightness_pct);
    if (Number.isFinite(brightness)) out.brightness = String(Math.round(Math.min(100, Math.max(0, brightness))));
  }
  if (act === 'select_source' && typeof p.source === 'string' && p.source.trim()) {
    out.source = p.source.trim();
  }
  if (typeof p.value === 'string' || typeof p.value === 'number') out.value = p.value;
  return out;
}

function defaultMacroMap() {
  const map = {};
  for (const macro of DEFAULT_MACROS) map[macro.key] = macro.identifier;
  return map;
}

function sanitizeSettings(saved) {
  const settings = {
    version: 1,
    deviceId: '',
    macros: defaultMacroMap(),
    webhookSecret: '',
    updatedAt: null,
    lastTest: null,
    lastEvent: null,
    recent: [],
  };
  if (!saved || typeof saved !== 'object') return settings;
  settings.deviceId = normalizeDeviceId(saved.deviceId);
  if (saved.macros && typeof saved.macros === 'object') {
    for (const key of MACRO_KEYS) {
      if (!(key in saved.macros)) continue;
      const raw = saved.macros[key];
      // 빈 문자열은 '이 매크로는 부르지 않음'이라는 뜻으로 그대로 둔다.
      settings.macros[key] = raw === '' ? '' : normalizeIdentifier(raw) || settings.macros[key];
    }
  }
  if (typeof saved.webhookSecret === 'string' && saved.webhookSecret.length >= 12 && saved.webhookSecret.length <= 200) {
    settings.webhookSecret = saved.webhookSecret;
  }
  settings.updatedAt = typeof saved.updatedAt === 'string' ? saved.updatedAt : null;
  if (saved.lastTest && typeof saved.lastTest === 'object') {
    settings.lastTest = {
      key: typeof saved.lastTest.key === 'string' ? saved.lastTest.key : '',
      identifier: typeof saved.lastTest.identifier === 'string' ? saved.lastTest.identifier : '',
      ok: Boolean(saved.lastTest.ok),
      status: Number(saved.lastTest.status) || 0,
      at: typeof saved.lastTest.at === 'string' ? saved.lastTest.at : null,
    };
  }
  if (saved.lastEvent && typeof saved.lastEvent === 'object') {
    settings.lastEvent = {
      event: typeof saved.lastEvent.event === 'string' ? saved.lastEvent.event.slice(0, 120) : '',
      value: typeof saved.lastEvent.value === 'string' ? saved.lastEvent.value.slice(0, 200) : '',
      at: typeof saved.lastEvent.at === 'string' ? saved.lastEvent.at : null,
    };
  }
  if (Array.isArray(saved.recent)) {
    settings.recent = saved.recent.slice(-10).map((item) => ({
      key: typeof item?.key === 'string' ? item.key : '',
      identifier: typeof item?.identifier === 'string' ? item.identifier : '',
      ok: Boolean(item?.ok),
      status: Number(item?.status) || 0,
      at: typeof item?.at === 'string' ? item.at : null,
    }));
  }
  return settings;
}

/**
 * 설정 저장소 + 발신기. 상태 파일(data/macrodroid.json)은 이 모듈만 만진다.
 * @param {{ file?: string|null, now?: () => number, fetchImpl?: Function, timeoutMs?: number }} options
 */
export function createMacroDroid({ file = null, now = Date.now, fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
  let settings = sanitizeSettings(null);
  try {
    if (file) settings = sanitizeSettings(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    /* 파일이 없거나 깨졌으면 기본값으로 시작한다. */
  }

  function save() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      /* 저장 실패는 발신을 막지 않는다 — 다음 저장에서 다시 시도한다. */
    }
  }

  function configured() {
    return Boolean(settings.deviceId);
  }

  /** 브라우저로 나가는 모양. deviceId·토큰 원문은 절대 여기에 담지 않는다. */
  function publicInfo() {
    return {
      configured: configured(),
      deviceIdMasked: mask(settings.deviceId),
      /** 주소 틀 — deviceId 자리는 화면에서도 비워 둔다. */
      urlTemplate: `${TRIGGER_BASE}/<deviceId>/<identifier>`,
      macros: DEFAULT_MACROS.map((macro) => ({
        key: macro.key,
        label: macro.label,
        action: macro.action,
        identifier: settings.macros[macro.key] || '',
        enabled: Boolean(settings.deviceId && settings.macros[macro.key]),
      })),
      webhookSecret: {
        configured: Boolean(settings.webhookSecret),
        masked: mask(settings.webhookSecret),
      },
      eventEndpoint: '/api/macrodroid/event',
      eventHeader: 'X-Macrodroid-Secret',
      updatedAt: settings.updatedAt,
      lastTest: settings.lastTest,
      lastEvent: settings.lastEvent,
      recent: settings.recent.slice(-5).reverse(),
    };
  }

  /**
   * 설정 저장. 넘기지 않은 항목은 그대로 둔다.
   *  - deviceId: '' 이면 연결 해제
   *  - macros: { key: identifier } — '' 이면 그 매크로는 부르지 않음
   *  - rotateSecret: true 이면 역방향 토큰을 새로 만든다
   *  - webhookSecret: 직접 넣은 토큰
   *  - clearSecret: true 이면 토큰을 지운다
   */
  function updateConfig(body = {}) {
    const patch = body && typeof body === 'object' ? body : {};
    const problems = [];
    let nextDeviceId = settings.deviceId;

    if ('deviceId' in patch) {
      const raw = patch.deviceId;
      if (raw === null || raw === undefined || (typeof raw === 'string' && !raw.trim())) {
        nextDeviceId = '';
      } else if (typeof raw !== 'string' || !normalizeDeviceId(raw)) {
        problems.push('Device ID는 영문·숫자·-·_로 된 6~80자여야 해요. (앱 웹훅 화면의 주소에서 복사)');
      } else {
        nextDeviceId = normalizeDeviceId(raw);
      }
    }

    const nextMacros = { ...settings.macros };
    if (patch.macros !== undefined) {
      if (!patch.macros || typeof patch.macros !== 'object' || Array.isArray(patch.macros)) {
        problems.push('매크로 목록 형식이 올바르지 않아요.');
      } else {
        for (const key of MACRO_KEYS) {
          if (!(key in patch.macros)) continue;
          const raw = patch.macros[key];
          if (raw === null || raw === undefined || (typeof raw === 'string' && !raw.trim())) {
            nextMacros[key] = '';
            continue;
          }
          const clean = normalizeIdentifier(raw);
          if (!clean) {
            problems.push(`'${LABELS.get(key)?.label || key}' 매크로 이름은 영문·숫자·.·-·_로 된 1~64자여야 해요.`);
            continue;
          }
          nextMacros[key] = clean;
        }
      }
    }

    let nextSecret = settings.webhookSecret;
    let generatedSecret = '';
    if (patch.clearSecret === true) nextSecret = '';
    if (patch.rotateSecret === true) {
      nextSecret = randomBytes(24).toString('base64url');
      generatedSecret = nextSecret;
    }
    if (typeof patch.webhookSecret === 'string' && patch.webhookSecret.trim()) {
      const raw = patch.webhookSecret.trim();
      if (raw.length < 12 || raw.length > 200) problems.push('역방향 이벤트 토큰은 12자 이상이어야 해요.');
      else nextSecret = raw;
    }
    // 새로 만든 토큰만 이 응답에서 한 번 보여 준다(직접 넣은 값은 돌려주지 않는다).
    const revealSecret = generatedSecret;

    if (problems.length) {
      return { ok: false, code: 'invalid_config', message: problems[0], problems };
    }

    settings.deviceId = nextDeviceId;
    settings.macros = nextMacros;
    settings.webhookSecret = nextSecret;
    settings.updatedAt = iso(now());
    save();

    const message = settings.deviceId
      ? `매크로드로이드 연결을 저장했어요. (Device ID ${mask(settings.deviceId)})`
      : '매크로드로이드 연결을 해제했어요.';
    return { ok: true, message, info: publicInfo(), ...(revealSecret ? { secret: revealSecret } : {}) };
  }

  /** 역방향 이벤트 토큰 확인 — 'ok' | 'missing_secret' | 'bad_secret' */
  function verifyEventSecret(given) {
    if (!settings.webhookSecret) return 'missing_secret';
    return safeEqual(given, settings.webhookSecret) ? 'ok' : 'bad_secret';
  }

  function remember(entry) {
    settings.recent.push(entry);
    if (settings.recent.length > 10) settings.recent.splice(0, settings.recent.length - 10);
  }

  /** 설정된 기기 명령이면 웹훅을 쏜다. 설정이 없으면 조용히 넘어간다. */
  async function dispatch({ key = null, target = '', action = '', params = {}, source = 'command' } = {}) {
    const macroKey = key || macroKeyFor({ target, action, params });
    if (!macroKey) return { fired: false, reason: 'no_macro' };
    if (!configured()) return { fired: false, reason: 'not_configured', key: macroKey };
    const identifier = settings.macros[macroKey];
    if (!identifier) return { fired: false, reason: 'no_identifier', key: macroKey };
    const result = await triggerMacro({
      deviceId: settings.deviceId,
      identifier,
      params: macroParamsFor({ action, params }),
      fetchImpl,
      timeoutMs,
    });
    const entry = { key: macroKey, identifier, ok: Boolean(result.ok), status: Number(result.status) || 0, at: iso(now()) };
    remember(entry);
    if (source === 'test') {
      settings.lastTest = entry;
    }
    save();
    return { fired: true, key: macroKey, identifier, ok: Boolean(result.ok), status: entry.status, message: result.message };
  }

  /** 화면의 '테스트 쏘기'. key(기본 매크로) 또는 identifier(직접 입력) 중 하나. */
  async function test({ key = '', identifier = '', params = {} } = {}) {
    const macroKey = String(key || '').trim();
    if (macroKey && !LABELS.has(macroKey)) {
      return { ok: false, code: 'unknown_macro', message: '그 매크로는 없어요.' };
    }
    if (!configured()) {
      return { ok: false, code: 'not_configured', message: '먼저 MacroDroid Device ID를 저장해 주세요.' };
    }
    const name = normalizeIdentifier(identifier) || (macroKey ? settings.macros[macroKey] : '');
    if (!name) {
      if (identifier && !normalizeIdentifier(identifier)) {
        return { ok: false, code: 'invalid_identifier', message: '매크로 이름은 영문·숫자·.·-·_로 된 1~64자여야 해요.' };
      }
      return { ok: false, code: 'no_identifier', message: '이 매크로는 이름이 비어 있어요. 이름을 넣고 저장해 주세요.' };
    }
    const result = await triggerMacro({ deviceId: settings.deviceId, identifier: name, params, fetchImpl, timeoutMs });
    const entry = { key: macroKey, identifier: name, ok: Boolean(result.ok), status: Number(result.status) || 0, at: iso(now()) };
    settings.lastTest = entry;
    remember(entry);
    save();
    return {
      ok: Boolean(result.ok),
      status: entry.status,
      identifier: name,
      message: result.message,
      info: publicInfo(),
    };
  }

  /** 폰 → 홈허브 이벤트. 토큰이 맞을 때만 기록한다. */
  function acceptEvent(body = {}) {
    const payload = body && typeof body === 'object' ? body : {};
    const pick = (value, max = 120) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
    settings.lastEvent = {
      event: pick(payload.event || payload.macro, 120),
      value: pick(payload.value ?? payload.text ?? payload.message, 200),
      at: iso(now()),
    };
    save();
    return settings.lastEvent;
  }

  return {
    configured,
    publicInfo,
    updateConfig,
    verifyEventSecret,
    dispatch,
    test,
    acceptEvent,
    get deviceId() {
      return settings.deviceId;
    },
    get macros() {
      return { ...settings.macros };
    },
  };
}
