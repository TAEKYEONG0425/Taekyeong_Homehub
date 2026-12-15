/**
 * LG webOS TV **집 안 직접 제어** — 켜기는 WOL(매직 패킷), 나머지는 webOS(SSAP) LAN 제어.
 *
 * 왜 필요한가: TV는 LG ThinQ Connect 공식 API 목록에 없다. 지금까지는 링콩(폰)이
 * LG ThinQ 앱을 열어 손으로 누르는 릴레이뿐이라, 폰이 꺼져 있거나 다른 일을 하면
 * TV가 움직이지 않았다. webOS TV는 집 안 같은 와이파이에서 WebSocket(기본 3001)으로
 * `ssap://` 명령을 직접 받으므로, 서버가 바로 보낼 수 있다.
 *
 * 계약(실기기에서 확인한 webOS 동작):
 * - 접속: `ws://{TV_IP}:{TV_WEBOS_PORT}` (TLS를 쓰는 집은 `wss://`)
 * - 등록: `{"id":"register_0","type":"register","payload":{"client-key":"..."}}`
 *   → `{"type":"registered","payload":{"client-key":"..."}}`
 *   처음 한 번은 TV 화면에 "허용" 창이 떠서 리모컨으로 허용해야 하고, 그때 TV가
 *   돌려준 client-key를 `TV_WEBOS_KEY`에 넣어 두면 다음부터는 창이 뜨지 않는다.
 * - 요청: `{"id":"req_1","type":"request","uri":"ssap://…","payload":{…}}`
 *
 * 안전: 페어링 키(`TV_WEBOS_KEY`)는 **비밀값**이다. 로그·응답·화면 어디에도 값이
 * 나가지 않고, 설정 여부(`paired`)만 알린다. 페어링 키가 없으면 직접 제어를
 * 시도하지 않고(키 없이 등록하면 TV에 허용 창이 떠 버린다) 릴레이로 내려간다.
 *
 * 이 파일의 순수 함수(명령 만들기·지시문)는 테스트가 그대로 부를 수 있고,
 * 실제 소켓은 `createWebos({ transport })`로 갈아 끼울 수 있다.
 */
import { TEXT_LIMIT, appActionLabel, buildAppRelayCommand, volumePercent } from './thinq-app.mjs';

/** 화면·명령에서 TV를 가리키는 이름들. `tv` 하나로 통일하되 기존 이름도 받는다. */
export const TV_TARGETS = new Set(['tv', 'living_tv', 'switch.living_tv', 'media_player.living_tv', 'tv.webos']);

/**
 * 화면·매크로가 동작 이름을 target에 담아 보내는 경우(`target: 'tv_on'`)의 힌트.
 * action이 비어 있으면 이 값으로 동작을 정한다.
 */
export const TV_TARGET_ACTION_HINTS = {
  tv_on: 'turn_on',
  tv_off: 'turn_off',
  tv_volume: 'volume_set',
  tv_app: 'launch_app',
};

/** 폰 릴레이에서 쓰는 이름 — ThinQ 앱 기기 목록의 TV. */
export const TV_RELAY_TARGET = 'tv';

/**
 * webOS 앱 — 앱 화면에 보이는 이름과 webOS 앱 id(ssap).
 * id는 LG TV 펌웨어마다 조금씩 달라서, 맞지 않으면 `params.ssap`으로 덮어쓴다.
 */
export const TV_APPS = [
  { id: 'netflix', label: '넷플릭스', ssap: 'netflix', aliases: ['netflix', '넷플릭스'] },
  { id: 'youtube', label: '유튜브', ssap: 'youtube.leanback.v4', aliases: ['youtube', '유튜브', '유투브'] },
  { id: 'disney', label: '디즈니+', ssap: 'com.disney.disneyplus-prod', aliases: ['disney', '디즈니', '디즈니플러스', 'disney+'] },
  { id: 'wavve', label: '웨이브', ssap: 'kr.co.captv.pooqV2', aliases: ['wavve', '웨이브'] },
  { id: 'tving', label: '티빙', ssap: 'com.tving.tv', aliases: ['tving', '티빙'] },
  { id: 'watcha', label: '왓챠', ssap: 'com.frograms.watcha', aliases: ['watcha', '왓챠'] },
  { id: 'coupang', label: '쿠팡플레이', ssap: 'com.coupang.mobile.play', aliases: ['coupang', '쿠팡', '쿠팡플레이'] },
  { id: 'browser', label: '웹 브라우저', ssap: 'com.webos.app.browser', aliases: ['browser', '브라우저', '인터넷'] },
];

const APP_BY_ALIAS = new Map();
for (const app of TV_APPS) {
  APP_BY_ALIAS.set(app.id, app);
  for (const alias of app.aliases) APP_BY_ALIAS.set(alias.toLowerCase(), app);
}

/** 이 이름이 TV인가. `tv_on`·`tv_off`처럼 동작을 담은 이름도 TV로 본다. */
export function isTvTarget(target) {
  const value = String(target || '').trim().toLowerCase();
  return TV_TARGETS.has(value) || value in TV_TARGET_ACTION_HINTS;
}

/**
 * 동작 이름 정리 — 화면·음성·매크로가 쓰는 여러 이름을 한 가지로 모은다.
 * `tv_on`·`tv_off`·`tv_volume`·`tv_app`은 화면 쪽에서 이미 쓰던 이름이라 그대로 받는다.
 * 모르는 동작이면 null.
 */
export function canonicalTvAction(action) {
  const value = String(action || '').trim().toLowerCase();
  const map = {
    wake: 'wake',
    on: 'turn_on',
    power_on: 'turn_on',
    tv_on: 'turn_on',
    turn_on: 'turn_on',
    off: 'turn_off',
    power_off: 'turn_off',
    tv_off: 'turn_off',
    turn_off: 'turn_off',
    tv_volume: 'volume_set',
    volume: 'volume_set',
    set_volume: 'volume_set',
    volume_set: 'volume_set',
    volume_step: 'volume_step',
    volume_up: 'volume_step',
    volume_down: 'volume_step',
    mute: 'volume_mute',
    tv_mute: 'volume_mute',
    volume_mute: 'volume_mute',
    tv_app: 'launch_app',
    app: 'launch_app',
    launch_app: 'launch_app',
    open_app: 'launch_app',
    source: 'select_source',
    input: 'select_source',
    select_source: 'select_source',
  };
  return map[value] || null;
}

/** 앱 이름('넷플릭스')·id('netflix') → 앱 설명. 모르는 이름이면 raw 앱 id로 본다. */
export function resolveTvApp(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const known = APP_BY_ALIAS.get(raw.toLowerCase());
  if (known) return known;
  // webOS 앱 id 모양(`com.webos.app.browser`)이면 그대로 실행해 본다 — 펌웨어마다 목록이 다르다.
  if (/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(raw)) {
    return { id: raw.toLowerCase(), label: raw, ssap: raw, aliases: [] };
  }
  return null;
}

/** `volume`(0~100) 또는 `volume_level`(0~1) → 0~100 정수. 없으면 null. */
function volumePct(params = {}) {
  const pct = volumePercent(params);
  if (pct !== null) return pct;
  const direct = Number(params.value);
  if (Number.isFinite(direct)) return Math.round(Math.min(100, Math.max(0, direct)));
  return null;
}

/**
 * webOS에 보낼 SSAP 요청 한 건. 켜기(WOL)처럼 webOS가 하지 못하는 동작은 null.
 * @returns {{uri:string, payload:object}|null}
 */
export function buildSsapRequest(action, params = {}) {
  const act = canonicalTvAction(action);
  const p = params && typeof params === 'object' ? params : {};

  if (act === 'turn_off') return { uri: 'ssap://system/turnOff', payload: {} };

  if (act === 'volume_set') {
    const volume = volumePct(p);
    if (volume === null) return null;
    const payload = { volume };
    if (typeof p.muted === 'boolean') payload.mute = p.muted;
    return { uri: 'ssap://audio/setVolume', payload };
  }

  if (act === 'volume_step') {
    const delta = Number(p.delta);
    const step = Number.isFinite(delta) && delta !== 0 ? Math.trunc(delta) : 10;
    const current = Number(p.current);
    if (!Number.isFinite(current)) return null;
    const next = Math.min(100, Math.max(0, Math.round(current) + step));
    return { uri: 'ssap://audio/setVolume', payload: { volume: next }, nextVolume: next };
  }

  if (act === 'volume_mute') {
    return { uri: 'ssap://audio/setMute', payload: { mute: p.muted !== false } };
  }

  if (act === 'launch_app') {
    const app = resolveTvApp(p.app ?? p.appId ?? p.application ?? p.value);
    const ssap = String(p.ssap || (app ? app.ssap : '')).trim();
    if (!ssap) return null;
    return { uri: 'ssap://system.launcher/launch', payload: { id: ssap }, app };
  }

  if (act === 'select_source') {
    const source = String(p.source ?? p.value ?? '').trim();
    if (!source) return null;
    if (/^hdmi\s*([1-9])$/i.test(source)) return { uri: 'ssap://system.launcher/launch', payload: { id: `com.webos.app.hdmi${source.replace(/\D/g, '')}` } };
    const app = resolveTvApp(source);
    if (!app) return null;
    return { uri: 'ssap://system.launcher/launch', payload: { id: app.ssap }, app };
  }

  // turn_on / wake — webOS로는 켤 수 없다(WOL 담당).
  return null;
}

/** 사용자에게 돌려줄 짧은 동작 이름. */
export function tvActionLabel(action, params = {}) {
  const act = canonicalTvAction(action);
  const p = params && typeof params === 'object' ? params : {};
  if (act === 'launch_app') {
    const app = resolveTvApp(p.app ?? p.appId ?? p.application ?? p.value);
    return `${app ? app.label : '앱'} 실행`;
  }
  if (act === 'wake' || act === 'turn_on') return 'TV 켜기';
  return appActionLabel('tv', act, p);
}

/** 폰(링콩)이 읽을 한 문장 — LG ThinQ 앱에서 TV를 조작한다. */
const RELAY_OPEN =
  "폰에 링콩 앱 화면이 떠 있으면 먼저 go_home 도구로 홈 화면으로 나간 뒤, " +
  "홈 화면과 앱 목록에서 'LG ThinQ'(또는 'ThinQ') 앱을 찾아 열고, " +
  "기기 목록에서 'TV'(이름에 TV가 들어간 기기)를 눌러 ";

/**
 * 폰 릴레이로 TV를 조작할 때의 큐 항목. webOS 직결이 없거나 실패했을 때 쓴다.
 * webOS가 하지 못하는 켜기(turn_on/wake)는 null — 그건 WOL이 맡는다.
 */
export function buildTvRelayCommand(action, params = {}) {
  const act = canonicalTvAction(action);
  if (!act || act === 'turn_on' || act === 'wake') return null;
  const p = params && typeof params === 'object' ? { ...params } : {};

  if (act !== 'launch_app') {
    const base = buildAppRelayCommand(TV_RELAY_TARGET, act, p);
    return base ? { ...base, action: act } : null;
  }

  const app = resolveTvApp(p.app ?? p.appId ?? p.application ?? p.value);
  const label = app ? app.label : '';
  if (!label) return null;
  const text = `${RELAY_OPEN}TV를 켠 뒤 ${label}를 틀어 줘. ThinQ 앱에 그 버튼이 없으면 TV 리모컨 화면에서 ${label}를 찾아 눌러 줘.`;
  const clean = { app: app.id, appLabel: label, ssap: String(p.ssap || app.ssap) };
  return {
    route: 'agent',
    target: TV_RELAY_TARGET,
    action: act,
    params: {
      ...clean,
      device: 'TV',
      text: text.slice(0, TEXT_LIMIT),
    },
  };
}

/**
 * webOS 소켓 한 번 — 등록(register) → 요청(request) → 응답.
 * Node 22부터는 `WebSocket`이 전역에 있어 그대로 쓴다(Node 18이면 없으므로
 * transport_unavailable로 알리고 릴레이로 내려간다).
 */
async function sendOverWebSocket({ ip, port, secure = false, key, request, timeoutMs = 4000 }) {
  const WS = globalThis.WebSocket;
  if (typeof WS !== 'function') {
    return { ok: false, code: 'transport_unavailable', message: '이 서버에는 WebSocket이 없어 webOS에 직접 연결하지 못했어요.' };
  }
  return new Promise((resolve) => {
    let socket = null;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        /* 이미 닫힘 */
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish({ ok: false, code: 'timeout', message: 'TV가 응답하지 않아요.' }), timeoutMs);

    try {
      socket = new WS(`${secure ? 'wss' : 'ws'}://${ip}:${port}`);
    } catch (error) {
      finish({ ok: false, code: 'connect_failed', message: `TV에 연결하지 못했어요. (${error?.message || 'unknown'})` });
      return;
    }

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ id: 'register_0', type: 'register', payload: { 'client-key': key } }));
    });

    socket.addEventListener('message', (event) => {
      let message = null;
      try {
        message = JSON.parse(typeof event?.data === 'string' ? event.data : '');
      } catch {
        return;
      }
      if (!message || typeof message !== 'object') return;

      if (message.type === 'registered') {
        socket.send(JSON.stringify({ id: 'req_1', type: 'request', uri: request.uri, payload: request.payload }));
        return;
      }
      if (message.id === 'register_0' && message.type === 'error') {
        // 키가 틀렸거나 TV에서 허용하지 않았다 — 새 키를 받으려면 TV 화면에서 다시 허용해야 한다.
        finish({ ok: false, code: 'webos_pairing', message: 'TV가 페어링을 거절했어요. TV 화면에서 허용한 뒤 TV_WEBOS_KEY를 다시 넣어 주세요.' });
        return;
      }
      if (message.id === 'req_1') {
        if (message.type === 'error') {
          finish({ ok: false, code: 'webos_error', message: `TV가 명령을 거절했어요. (${message.error || 'unknown'})` });
        } else {
          finish({ ok: true, payload: message.payload || {} });
        }
      }
    });

    socket.addEventListener('error', () => {
      finish({ ok: false, code: 'connect_failed', message: 'TV에 연결하지 못했어요.' });
    });
    socket.addEventListener('close', () => {
      finish({ ok: false, code: 'closed', message: 'TV 연결이 닫혔어요.' });
    });
  });
}

/**
 * webOS 어댑터.
 * - `configured`: TV_IP가 있어 직접 제어를 시도할 수 있는가
 * - `paired`: TV_WEBOS_KEY가 있는가(값은 절대 내보내지 않는다)
 * - `command(action, params)`: SSAP 요청을 만들어 보낸다. 설정·페어링이 없으면 이유만.
 */
export function createWebos({ config, transport = null } = {}) {
  const tv = config?.tv || {};
  const webos = tv.webos || {};
  const ip = String(tv.ip || '').trim();
  const port = Number(webos.port) || 3001;
  const key = String(webos.key || '');
  const secure = Boolean(webos.secure);
  const enabled = webos.enabled !== false;
  const timeoutMs = Number(webos.timeoutMs) || 4000;

  const configured = enabled && Boolean(ip);
  const paired = Boolean(key);

  async function send(request) {
    if (!configured) {
      return { ok: false, code: 'not_configured', message: 'TV_IP가 없어 webOS에 직접 연결하지 않았어요.' };
    }
    if (!paired) {
      return { ok: false, code: 'webos_unpaired', message: 'TV 페어링 키(TV_WEBOS_KEY)가 없어요. TV 화면에서 허용한 뒤 키를 넣어 주세요.' };
    }
    if (!request) return { ok: false, code: 'unsupported_action', message: 'webOS로 할 수 없는 동작이에요.' };
    const sendFn = typeof transport === 'function' ? transport : sendOverWebSocket;
    try {
      return await sendFn({ ip, port, secure, key, request, timeoutMs });
    } catch (error) {
      return { ok: false, code: 'transport_error', message: `TV에 명령을 보내지 못했어요. (${error?.message || 'unknown'})` };
    }
  }

  /** 상태 — 키 값 없이 설정 여부만. */
  function status() {
    return {
      configured,
      paired,
      enabled,
      ipConfigured: Boolean(ip),
      port,
      mode: configured && paired ? 'live' : 'off',
    };
  }

  async function command(action, params = {}) {
    const request = buildSsapRequest(action, params);
    if (!request) return { ok: false, code: 'unsupported_action', message: 'webOS로 할 수 없는 동작이에요.' };
    const sent = await send(request);
    return { ...sent, uri: request.uri, request: { uri: request.uri, payload: request.payload } };
  }

  return { configured, paired, enabled, ip, port, status, send, command };
}
