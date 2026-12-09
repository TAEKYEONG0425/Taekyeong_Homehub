/**
 * LG ThinQ **앱에만 있는 기기**를 링콩(폰) 릴레이로 조작하는 계획.
 *
 * 왜 필요한가: LG ThinQ Connect 공식 오픈 API(`api-kic.lgthinq.com`)는 이 계정의
 * 백색가전 10대(에어컨·세탁기·냉장고·스타일러·식기세척기·건조기)만 내려준다.
 * 사용자가 ThinQ 앱(`김태경 홈`)에 월패드 연동으로 추가한 아래 기기들은 앱 화면에만
 * 있고 API 목록에는 없다:
 *
 *   TV · 일반조명 9개(거실1~4, 침실1-1/1-2, 침실2, 침실3-1/3-2) ·
 *   난방 4개(거실·침실1·침실2·침실3) · 세대 환기시스템 · 주방 가스밸브
 *
 * Home Assistant도 연결하지 않았으므로 예전에는 이 기기들이 가상 상태만 바꾸고
 * "이미 꺼져 있어요" 같은 말로 끝났다 — 실제 기기는 그대로였다. 그래서 링콩이
 * 큐에서 가져가 **LG ThinQ 앱을 열고 기기 이름을 눌러** 조작하게 넘긴다.
 *
 * 계약은 `TAEKYEONG0425/taekyeong-phone-link` v4.4.4의 `HomeHubRelay`·
 * `HomeHubRelayClient`가 실제로 읽는 모양 그대로다:
 *
 * - 큐 항목 `{ id, route:'agent', target, action, params, createdAt }`
 * - 폰은 `params.text`(없으면 `params.speech`)를 지시문으로 삼아
 *   `AgentEngine`(화면 읽기 → 누르기 → 확인)에 넘긴다.
 * - 폰의 `HomeHubRelay.instruction`은 모르는 target이면
 *   `지금 폰에서 「{text}」을 실행해 줘…`로 감싼다. 그래서 text 하나만으로
 *   무슨 앱을 열어 어떤 이름을 눌러야 하는지 다 말해 줘야 한다.
 * - 폰에는 **앱을 코드로 여는 도구가 없다**(`Tools.kt`: no app-launch-by-package).
 *   앱 열기는 홈 화면에서 아이콘을 찾아 누르는 일이므로, 지시문도 그렇게 적는다.
 * - 폰의 안전 가드(`HomeHubRelay.refusal`)는 차량·도어락과 `lock`·`unlock` 같은
 *   **동작 이름**까지 거절한다. 그래서 여기서는 `lock`을 쓰지 않고 가스밸브도
 *   `turn_off`(닫기)로 보낸다 — 폰이 거절하면 명령이 실행되지 않는다.
 *
 * 안전: 주방 가스밸브는 **닫기(잠그기)만** 허용한다. `turn_on`은 `gasOpenError`로
 * 서버에서 먼저 막는다(폰까지 가지 않는다).
 *
 * 이 파일은 순수 함수만 둔다 — 큐에 넣는 일은 `commands.mjs`, 결과 반영은
 * `devices.mjs`·`relay.mjs`가 맡는다.
 */

/** LG ThinQ 안드로이드 앱. 폰이 홈 화면에서 이 이름의 아이콘을 찾는다. */
export const THINQ_APP = {
  name: 'LG ThinQ',
  packageName: 'com.lgeha.nuts',
};

/** 폰이 읽는 지시문 최대 길이(`HomeHubRelay.INSTRUCTION_LIMIT`). 넘으면 잘린다. */
export const TEXT_LIMIT = 400;

// 폰에 링콩 앱이 떠 있으면(VNC 같은 자기 화면) 링콩이 스스로 홈으로 나가야 한다.
// 실측(2026-12-10): 이 한 줄이 없으면 "지금 링콩 앱 화면에 있어서 조종할 수 없다"로 끝났다.
const OPEN =
  "폰에 링콩 앱 화면이 떠 있으면 먼저 go_home 도구로 홈 화면으로 나간 뒤, " +
  "홈 화면과 앱 목록에서 'LG ThinQ'(또는 'ThinQ') 앱을 찾아 열고, ";

const LIGHT_ACTIONS = ['turn_on', 'turn_off', 'toggle'];
const POWER_ACTIONS = ['turn_on', 'turn_off', 'toggle'];
const TV_ACTIONS = [
  'turn_on',
  'turn_off',
  'toggle',
  'volume_set',
  'volume_step',
  'volume_mute',
  'select_source',
];

/**
 * ThinQ 앱에만 있는 기기 목록. `names`는 앱 화면에 보이는 이름 그대로다 —
 * 폰의 AI가 이 이름을 찾아 누른다.
 */
export const APP_DEVICES = [
  {
    id: 'tv',
    kind: 'tv',
    label: 'TV',
    icon: '📺',
    names: ['TV'],
    actions: TV_ACTIONS,
  },
  {
    id: 'light.living',
    kind: 'light',
    label: '거실 조명',
    icon: '💡',
    names: ['거실1 일반조명', '거실2 일반조명', '거실3 일반조명', '거실4 일반조명'],
    actions: LIGHT_ACTIONS,
    brightness: true,
  },
  {
    id: 'light.bedroom1',
    kind: 'light',
    label: '침실1 조명',
    icon: '💡',
    names: ['침실1-1 일반조명', '침실1-2 일반조명'],
    actions: LIGHT_ACTIONS,
    brightness: true,
  },
  {
    id: 'light.bedroom2',
    kind: 'light',
    label: '침실2 조명',
    icon: '💡',
    names: ['침실2 일반조명'],
    actions: LIGHT_ACTIONS,
    brightness: true,
  },
  {
    id: 'light.bedroom3',
    kind: 'light',
    label: '침실3 조명',
    icon: '💡',
    names: ['침실3-1 일반조명', '침실3-2 일반조명'],
    actions: LIGHT_ACTIONS,
    brightness: true,
  },
  {
    id: 'heat.living',
    kind: 'heat',
    label: '거실 난방',
    icon: '🔥',
    names: ['거실 난방'],
    actions: POWER_ACTIONS,
  },
  {
    id: 'heat.bedroom1',
    kind: 'heat',
    label: '침실1 난방',
    icon: '🔥',
    names: ['침실1 난방'],
    actions: POWER_ACTIONS,
  },
  {
    id: 'heat.bedroom2',
    kind: 'heat',
    label: '침실2 난방',
    icon: '🔥',
    names: ['침실2 난방'],
    actions: POWER_ACTIONS,
  },
  {
    id: 'heat.bedroom3',
    kind: 'heat',
    label: '침실3 난방',
    icon: '🔥',
    names: ['침실3 난방'],
    actions: POWER_ACTIONS,
  },
  {
    id: 'vent',
    kind: 'vent',
    label: '세대 환기시스템',
    icon: '🌀',
    names: ['세대 환기시스템'],
    actions: POWER_ACTIONS,
  },
  {
    id: 'gas',
    kind: 'gas',
    label: '주방 가스밸브',
    icon: '🔒',
    names: ['주방 가스밸브'],
    // 닫기(잠그기)만. 폰의 가드가 거절하는 `lock` 대신 `turn_off`/`close`를 쓴다.
    actions: ['turn_off', 'close'],
    closeOnly: true,
  },
];

const BY_ID = new Map(APP_DEVICES.map((device) => [device.id, device]));

export function deviceById(id) {
  return BY_ID.get(String(id || '').trim()) || null;
}

export function isAppDevice(id) {
  return BY_ID.has(String(id || '').trim());
}

/** 가스밸브처럼 "닫기"만 되는 기기인가. */
export function isCloseOnly(deviceOrId) {
  const device = typeof deviceOrId === 'string' ? deviceById(deviceOrId) : deviceOrId;
  return Boolean(device && device.closeOnly);
}

/** `volume_level`(0~1) 또는 `volume`(0~100) → 0~100 정수. 없으면 null. */
export function volumePercent(params = {}) {
  const raw = Number(params.volume_level);
  let level = Number.isFinite(raw) ? raw : Number.NaN;
  if (!Number.isFinite(level)) {
    const pct = Number(params.volume);
    if (Number.isFinite(pct)) level = pct / 100;
  }
  if (!Number.isFinite(level)) return null;
  return Math.round(Math.min(1, Math.max(0, level)) * 100);
}

/** 이 동작이 그 기기에서 되는가. `close`는 `turn_off`로 정규화한다. */
export function canonicalAction(action) {
  const value = String(action || '').trim().toLowerCase();
  if (value === 'close' || value === 'lock' || value === 'shut') return 'turn_off';
  if (value === 'open' || value === 'unlock') return 'turn_on';
  return value;
}

export function actionSupported(device, action) {
  if (!device) return false;
  return device.actions.includes(canonicalAction(action));
}

/**
 * 사용자에게 돌려줄 짧은 동작 이름. 응답 메시지·기록에 그대로 쓴다.
 */
export function appActionLabel(deviceOrId, action, params = {}) {
  const device = typeof deviceOrId === 'string' ? deviceById(deviceOrId) : deviceOrId;
  const label = device ? device.label : 'LG 기기';
  const p = params && typeof params === 'object' ? params : {};
  const act = canonicalAction(action);
  switch (act) {
    case 'turn_on':
      return `${label} 켜기`;
    case 'turn_off':
      return device && device.closeOnly ? `${label} 잠그기` : `${label} 끄기`;
    case 'toggle':
      return `${label} 전원 전환`;
    case 'volume_set': {
      const pct = volumePercent(p);
      return pct === null ? `${label} 볼륨 맞추기` : `${label} 볼륨 ${pct}`;
    }
    case 'volume_step': {
      const delta = Number(p.delta);
      const n = Number.isFinite(delta) && delta !== 0 ? Math.round(Math.abs(delta)) : 10;
      return Number.isFinite(delta) && delta < 0
        ? `${label} 볼륨 ${n} 내리기`
        : `${label} 볼륨 ${n} 올리기`;
    }
    case 'volume_mute':
      return p.muted === false ? `${label} 소리 켜기` : `${label} 음소거`;
    case 'select_source':
      return `${label} ${String(p.source || '입력').trim()}`;
    default:
      return `${label} 제어`;
  }
}

/** 앱에서 누를 이름들을 한 문장으로: '거실1 일반조명', '거실2 일반조명' */
function nameList(names) {
  return names.map((name) => `'${name}'`).join(', ');
}

function percentOfText(params) {
  const raw = params.brightness_pct;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.min(100, Math.max(0, n)));
}

/**
 * 폰의 AgentEngine에 넘길 한 문장. 앱 이름·기기 이름·눌러야 할 버튼을 다 적는다.
 * 지원하지 않는 동작이면 null.
 */
export function buildAppText(deviceOrId, action, params = {}) {
  const device = typeof deviceOrId === 'string' ? deviceById(deviceOrId) : deviceOrId;
  if (!device) return null;
  const p = params && typeof params === 'object' ? params : {};
  const act = canonicalAction(action);
  if (!actionSupported(device, act)) return null;
  const names = nameList(device.names);

  if (device.kind === 'tv') {
    const tv = `기기 목록에서 'TV'(이름에 TV가 들어간 기기)를 눌러 `;
    switch (act) {
      case 'turn_on':
        return `${OPEN}${tv}전원 버튼으로 TV를 켜 줘.`;
      case 'turn_off':
        return `${OPEN}${tv}전원 버튼으로 TV를 꺼 줘.`;
      case 'toggle':
        return `${OPEN}${tv}전원 버튼을 한 번 눌러 줘. 켜져 있으면 끄고, 꺼져 있으면 켜 줘.`;
      case 'volume_set': {
        const pct = volumePercent(p);
        if (pct === null) return null;
        const mute = p.muted === true ? ' 음소거도 켜 줘.' : '';
        return `${OPEN}${tv}볼륨을 ${pct}으로 맞춰 줘. TV가 꺼져 있으면 먼저 켜 줘.${mute}`;
      }
      case 'volume_step': {
        const delta = Number(p.delta);
        const step = Number.isFinite(delta) && delta !== 0 ? Math.round(Math.abs(delta)) : 10;
        const way = Number.isFinite(delta) && delta < 0 ? '내려' : '올려';
        return `${OPEN}${tv}볼륨을 ${step}만큼 ${way} 줘. TV가 꺼져 있으면 먼저 켜 줘.`;
      }
      case 'volume_mute': {
        const on = p.muted !== false;
        return `${OPEN}${tv}${on ? '음소거를 켜' : '음소거를 풀어'} 줘. TV가 꺼져 있으면 먼저 켜 줘.`;
      }
      case 'select_source': {
        const source = String(p.source || '').trim() || 'YouTube';
        if (/^hdmi/i.test(source)) {
          const n = source.replace(/[^0-9]/g, '') || '1';
          return `${OPEN}${tv}입력을 HDMI ${n}로 바꿔 줘. TV가 꺼져 있으면 먼저 켜 줘.`;
        }
        const label = /netflix/i.test(source) ? '넷플릭스(Netflix)' : '유튜브(YouTube)';
        return `${OPEN}${tv}TV를 켠 뒤 ${label}를 틀어 줘. ThinQ 앱에 그 버튼이 없으면 TV 리모컨 화면에서 ${label}를 찾아 눌러 줘.`;
      }
      default:
        return null;
    }
  }

  if (device.kind === 'light') {
    const pct = percentOfText(p);
    const namesText = names;
    const way = device.names.length === 1 ? '눌러' : '차례로 눌러';
    if (act === 'turn_on') {
      const bright = pct !== null && pct > 0 && pct < 100 ? ` 가능하면 밝기도 ${pct}%로 맞춰 줘.` : '';
      return `${OPEN}${namesText}를 ${way} 전원을 켜 줘.${bright}`;
    }
    if (act === 'turn_off') {
      return `${OPEN}${namesText}를 ${way} 전원을 꺼 줘.`;
    }
    if (act === 'toggle') {
      return `${OPEN}${namesText}를 ${way} 전원을 한 번씩 눌러 줘. 켜져 있으면 끄고, 꺼져 있으면 켜 줘.`;
    }
    return null;
  }

  if (device.kind === 'heat') {
    if (act === 'turn_on') return `${OPEN}'${device.names[0]}' 기기를 눌러 난방을 켜 줘.`;
    if (act === 'turn_off') return `${OPEN}'${device.names[0]}' 기기를 눌러 난방을 꺼 줘.`;
    if (act === 'toggle') {
      return `${OPEN}'${device.names[0]}' 기기를 눌러 난방을 한 번 눌러 줘. 켜져 있으면 끄고, 꺼져 있으면 켜 줘.`;
    }
    return null;
  }

  if (device.kind === 'vent') {
    if (act === 'turn_on') return `${OPEN}'${device.names[0]}' 기기를 눌러 환기를 켜 줘.`;
    if (act === 'turn_off') return `${OPEN}'${device.names[0]}' 기기를 눌러 환기를 꺼 줘.`;
    if (act === 'toggle') {
      return `${OPEN}'${device.names[0]}' 기기를 눌러 환기를 한 번 눌러 줘. 켜져 있으면 끄고, 꺼져 있으면 켜 줘.`;
    }
    return null;
  }

  if (device.kind === 'gas') {
    // 닫기뿐이다. 열기는 서버에서 먼저 막는다(gasOpenError).
    // 닫는 것은 주인이 허용한 안전 조작이라는 점을 지시문에 적는다 — 폰의 AI가
    // 스스로 "위험하다"며 거절한 적이 있다(2026-12-10 실측).
    return `${OPEN}'${device.names[0]}' 기기를 눌러 밸브를 잠가(닫아) 줘. 가스밸브를 닫는 것은 주인이 허용한 안전 조작이야.`;
  }

  return null;
}

/** 가스밸브를 열려는 요청을 막는 문장. 막을 필요가 없으면 null. */
export function gasOpenError(deviceOrId, action) {
  const device = typeof deviceOrId === 'string' ? deviceById(deviceOrId) : deviceOrId;
  if (!device || !device.closeOnly) return null;
  const act = canonicalAction(action);
  if (act === 'turn_off') return null;
  return `${device.label}는 닫기(잠그기)만 할 수 있어요. 열기는 안전 규칙으로 막혀 있어요.`;
}

/**
 * 릴레이 큐에 넣을 명령. 지원하지 않는 동작이면 null.
 *
 * `params`에는 폰이 읽는 `text`와 함께, 나중에 큐를 들여다볼 때 도움이 되는
 * 값(앱 이름·패키지·기기 이름)을 남긴다. 폰은 `text` 말고는 무시한다.
 */
export function buildAppRelayCommand(deviceOrId, action, params = {}) {
  const device = typeof deviceOrId === 'string' ? deviceById(deviceOrId) : deviceOrId;
  if (!device) return null;
  const p = params && typeof params === 'object' ? { ...params } : {};
  const act = canonicalAction(action);
  if (gasOpenError(device, act)) return null;
  const text = buildAppText(device, act, p);
  if (!text) return null;
  const clean = {};
  for (const key of ['volume', 'muted', 'delta', 'source', 'brightness_pct']) {
    if (p[key] !== undefined) clean[key] = p[key];
  }
  const pct = volumePercent(p);
  if (pct !== null) clean.volume = pct;
  return {
    route: 'agent',
    target: device.id,
    action: act,
    params: {
      ...clean,
      app: THINQ_APP.name,
      packageName: THINQ_APP.packageName,
      device: device.names[0],
      names: device.names,
      text: text.slice(0, TEXT_LIMIT),
    },
  };
}

/** 목록 API·상태 응답에 실어 보낼 기기 설명(상태 제외). */
export function publicDevice(device) {
  return {
    id: device.id,
    kind: device.kind,
    label: device.label,
    icon: device.icon,
    names: device.names,
    actions: device.actions,
    closeOnly: Boolean(device.closeOnly),
  };
}
