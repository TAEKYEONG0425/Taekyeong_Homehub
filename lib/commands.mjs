/**
 * 명령 실행기 — /api/command, /api/voice, /api/timers가 모두 이걸 거친다.
 *
 * route
 *   ha      거실 조명 · TV (Home Assistant, 미설정 시 시뮬레이션)
 *   thinq   에어컨 · 세탁기 (ThinQ; THINQ_URL이 있으면 전달, 없으면 시뮬레이션)
 *   wol     데스크톱 PC 깨우기 (UDP 매직 패킷 또는 시뮬레이션)
 *   webos   거실 LG TV — 켜기는 WOL(TV_MAC), 끄기·볼륨·앱은 webOS LAN 직결 또는 링콩 릴레이
 *   agent   홈브레인·이마주·노크타운·차 → 링콩 릴레이 큐 (+NORR 방)
 *   thinqapp LG ThinQ 앱에만 있는 기기(TV·조명·난방·환기·가스밸브) → 링콩 릴레이 큐
 *   homebrain 다산지앤지 홈브레인 클라우드 — 세대 조명·콘센트·난방 직접 제어
 *   scene   living / bedroom / entry / away / car
 *   timer   육아 타이머 start·pause·reset·log·backdate·undo·query·status
 *   system  날씨 조회
 *   norr    NORR 방에 한 줄 전달
 *   schedule 일정 추가 — 홈허브에 담고, 타임트리에 종일 일정으로도 올린다
 *   routine 시간 예약(루틴) — 정해진 시각에 가전을 켜고 끄는 예약을 만들고 본다
 */
import { clampNumber, iso, timeLabel } from './util.mjs';
import { AC_MODES, applyTvState, canonicalSource, snapshotAgents, snapshotDevices } from './devices.mjs';
import { acJobMode, acJobModeLabel, acWindMode, AC_WIND_LABELS, describeState, fridgeLocation, powerCapability, summarizeState } from './thinq.mjs';
import {
  backdateTimer,
  buildAlerts,
  logTimer,
  pauseTimer,
  resetTimer,
  snapshotTimers,
  startTimer,
  summarySpeech,
  undoLatest,
  undoTimer,
} from './timers.mjs';
import { answerBabyQuery, buildBabyStats } from './baby-stats.mjs';
import {
  appActionLabel,
  buildAppRelayCommand,
  canonicalAction,
  deviceById,
  gasOpenError,
} from './thinq-app.mjs';
import { addEventEverywhere } from './schedule-write.mjs';
import { repeatText } from './routines.mjs';
import { HOMEBRAIN_KIND_LABELS, normalizeKind } from './homebrain.mjs';
import { TV_TARGET_ACTION_HINTS, buildSsapRequest, buildTvRelayCommand, canonicalTvAction, isTvTarget, tvActionLabel } from './webos.mjs';

const HA_ENTITIES = new Set(['light.living_room', 'media_player.living_tv']);
/** HA 엔티티 → ThinQ 앱 기기. HA를 연결하지 않은 집에서 이 길로 릴레이한다. */
const HA_TO_APP = {
  'light.living_room': 'light.living',
  'media_player.living_tv': 'tv',
};
const VEHICLE_ACTIONS = new Set(['engine_start', 'engine_stop', 'climate_on', 'climate_off', 'lock', 'unlock', 'status']);
const AGENT_LABELS = { homebrain: '홈브레인', imaju: '이마주', nocktown: '노크타운' };
const SCENE_LABELS = { living: '거실 모드', bedroom: '안방 모드', sleep: '취침 모드', entry: '귀가 모드', away: '외출 모드', car: '차 모드' };
const VALID_ROUTES = new Set(['ha', 'thinq', 'thinqapp', 'homebrain', 'wol', 'webos', 'tv', 'agent', 'scene', 'timer', 'system', 'norr', 'schedule', 'routine']);

const SCENE_PLANS = {
  living: [
    { route: 'ha', target: 'light.living_room', action: 'turn_on', params: { brightness_pct: 70 } },
    { route: 'ha', target: 'media_player.living_tv', action: 'turn_on' },
  ],
  bedroom: [
    { route: 'ha', target: 'light.living_room', action: 'turn_on', params: { brightness_pct: 30 } },
    { route: 'ha', target: 'media_player.living_tv', action: 'turn_off' },
    { route: 'thinq', target: 'climate.living_aircon', action: 'turn_off' },
  ],
  // 'sleep'는 앱 계약 5개 씬 밖의 확장 — 음성 "취침""잘 자"가 쓴다.
  sleep: [
    { route: 'ha', target: 'light.living_room', action: 'turn_off' },
    { route: 'ha', target: 'media_player.living_tv', action: 'turn_off' },
    { route: 'thinq', target: 'climate.living_aircon', action: 'turn_off' },
  ],
  entry: [
    { route: 'ha', target: 'light.living_room', action: 'turn_on', params: { brightness_pct: 100 } },
    { route: 'ha', target: 'media_player.living_tv', action: 'turn_off' },
  ],
  away: [
    { route: 'ha', target: 'light.living_room', action: 'turn_off' },
    { route: 'ha', target: 'media_player.living_tv', action: 'turn_off' },
    { route: 'thinq', target: 'climate.living_aircon', action: 'turn_off' },
    { route: 'agent', target: 'vehicle.primary', action: 'lock' },
  ],
  car: [
    { route: 'ha', target: 'light.living_room', action: 'turn_off' },
    { route: 'agent', target: 'vehicle.primary', action: 'climate_on', params: { temperature: 22 } },
  ],
};

const SCENE_MESSAGES = {
  living: {
    message: '거실 모드로 맞췄어요. 조명 70%, TV를 켰어요.',
    speech: '거실 모드로 맞췄어요. 불은 칠십 퍼센트, 티비도 켰어요.',
  },
  bedroom: {
    message: '안방 모드로 맞췄어요. 조명 30%, TV와 에어컨은 껐어요.',
    speech: '안방 모드로 맞췄어요. 불은 삼십 퍼센트로 줄이고 티비와 에어컨은 껐어요.',
  },
  sleep: {
    message: '취침 모드예요. 불과 TV, 에어컨을 모두 껐어요.',
    speech: '취침 모드예요. 불과 티비, 에어컨을 모두 껐어요.',
  },
  entry: {
    message: '귀가 모드예요. 현관 쪽 조명을 밝게 켰어요.',
    speech: '귀가 모드예요. 조명을 밝게 켰어요.',
  },
  away: {
    message: '외출 모드로 정리했어요. 불·TV·에어컨을 끄고 차 문 잠금은 링콩에게 부탁했어요.',
    speech: '외출 모드로 정리했어요. 차 문 잠금은 링콩한테 부탁했어요.',
  },
  car: {
    message: '차 모드예요. 거실 불을 끄고 차 공조를 링콩에게 부탁했어요.',
    speech: '차 모드예요. 거실 불을 끄고 차 공조를 링콩한테 부탁했어요.',
  },
};

/** HA가 연결되지 않아 조명·TV를 링콩(폰)·LG ThinQ 앱으로 넘겼을 때의 장면 대사. */
const SCENE_APP_MESSAGES = {
  living: '거실 모드로 맞췄어요. 조명과 TV는 링콩 릴레이로 LG ThinQ 앱에 부탁했어요.',
  bedroom: '안방 모드로 맞췄어요. 조명과 TV는 링콩 릴레이로 LG ThinQ 앱에 부탁했어요.',
  sleep: '취침 모드예요. TV는 링콩 릴레이로 LG ThinQ 앱에 부탁했어요.',
  entry: '귀가 모드로 맞췄어요. 조명과 TV는 링콩 릴레이로 LG ThinQ 앱에 부탁했어요.',
  away: '외출 모드로 정리했어요. 불과 TV는 LG ThinQ 앱에, 차 문 잠금은 링콩에게 부탁했어요.',
};

function cleanParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return {};
  return { ...params };
}

/** 프론트엔드는 agent 라우트에서 target 대신 agent 필드를 보낸다. 둘 다 받는다. */
function normalizeAgentTarget(value) {
  const v = String(value || '').toLowerCase().trim();
  if (['hyundai', 'bluelink', 'car', 'vehicle', 'vehicle.primary'].includes(v)) return 'vehicle.primary';
  if (AGENT_LABELS[v]) return v;
  return '';
}

function buildHaPlan(target, action, params = {}) {
  params = params && typeof params === 'object' ? params : {};
  const data = { entity_id: target };
  if (target === 'light.living_room') {
    if (action === 'turn_on') {
      const brightness = clampNumber(params.brightness_pct, 0, 100);
      if (brightness !== null) data.brightness_pct = brightness;
      return { domain: 'light', service: 'turn_on', data };
    }
    if (action === 'turn_off') return { domain: 'light', service: 'turn_off', data };
    if (action === 'toggle') return { domain: 'light', service: 'toggle', data };
    return { error: 'unsupported_action' };
  }

  if (target === 'media_player.living_tv') {
    if (action === 'turn_on') return { domain: 'media_player', service: 'turn_on', data };
    if (action === 'turn_off') return { domain: 'media_player', service: 'turn_off', data };
    if (action === 'toggle') return { domain: 'media_player', service: 'toggle', data };
    if (action === 'volume_set') {
      let level = Number(params.volume_level);
      if (!Number.isFinite(level)) {
        const pct = Number(params.volume);
        if (Number.isFinite(pct)) level = pct / 100;
      }
      if (!Number.isFinite(level)) return { error: 'invalid_volume' };
      level = Math.min(1, Math.max(0, level));
      data.volume_level = level;
      if (typeof params.muted === 'boolean') data.is_volume_muted = params.muted;
      return { domain: 'media_player', service: 'volume_set', data };
    }
    if (action === 'volume_mute') {
      data.is_volume_muted = params.muted === undefined ? true : Boolean(params.muted);
      return { domain: 'media_player', service: 'volume_mute', data };
    }
    if (action === 'volume_step') {
      const delta = clampNumber(params.delta, -100, 100) ?? 10;
      const next = Math.min(100, Math.max(0, (Number(params.current) || 0) + delta));
      data.volume_level = next / 100;
      return { domain: 'media_player', service: 'volume_set', data, nextVolume: next };
    }
    if (action === 'select_source') {
      const source = canonicalSource(params.source);
      if (!source) return { error: 'invalid_source', source: params.source };
      data.source = source;
      return { domain: 'media_player', service: 'select_source', data, source };
    }
    return { error: 'unsupported_action' };
  }

  return { error: 'unknown_target' };
}

function applyHaMutation(state, target, action, params = {}) {
  params = params && typeof params === 'object' ? params : {};
  const light = state.devices.light;
  const tv = state.devices.tv;
  if (target === 'light.living_room') {
    if (action === 'turn_on' || action === 'toggle') {
      light.on = action === 'toggle' ? !light.on : true;
      const brightness = clampNumber(params.brightness_pct, 0, 100);
      if (brightness !== null) light.brightness = brightness;
      const message = brightness !== null
        ? `거실 조명을 밝기 ${brightness}%로 켰어요.`
        : '거실 조명을 켰어요.';
      return { ok: true, message, speech: brightness !== null ? `거실 불 밝기를 ${brightness}퍼센트로 맞췄어요.` : '거실 불 켰어요.' };
    }
    if (action === 'turn_off') {
      light.on = false;
      return { ok: true, message: '거실 조명을 껐어요.', speech: '거실 불 껐어요.' };
    }
    return { ok: false, message: '조명은 켜기·끄기만 할 수 있어요.' };
  }

  if (target === 'media_player.living_tv') {
    if (action === 'turn_on') {
      tv.on = true;
      return { ok: true, message: '거실 TV를 켰어요.', speech: '티비 켰어요.' };
    }
    if (action === 'turn_off') {
      tv.on = false;
      return { ok: true, message: '거실 TV를 껐어요.', speech: '티비 껐어요.' };
    }
    if (action === 'toggle') {
      tv.on = !tv.on;
      return { ok: true, message: tv.on ? '거실 TV를 켰어요.' : '거실 TV를 껐어요.', speech: tv.on ? '티비 켰어요.' : '티비 껐어요.' };
    }
    if (action === 'volume_set') {
      let level = Number(params.volume_level);
      if (!Number.isFinite(level)) {
        const pct = Number(params.volume);
        if (Number.isFinite(pct)) level = pct / 100;
      }
      if (!Number.isFinite(level)) return { ok: false, message: '볼륨 값을 읽지 못했어요.' };
      tv.volume = Math.round(Math.min(1, Math.max(0, level)) * 100);
      if (typeof params.muted === 'boolean') tv.muted = params.muted;
      return { ok: true, message: `TV 볼륨을 ${tv.volume}으로 맞췄어요.`, speech: `티비 볼륨을 ${tv.volume}으로 맞췄어요.` };
    }
    if (action === 'volume_step') {
      const delta = clampNumber(params.delta, -100, 100) ?? 10;
      tv.volume = Math.min(100, Math.max(0, Number(tv.volume || 0) + delta));
      if (delta > 0) tv.muted = false;
      return { ok: true, message: `TV 볼륨을 ${tv.volume}으로 맞췄어요.`, speech: `티비 볼륨을 ${tv.volume}으로 맞췄어요.` };
    }
    if (action === 'volume_mute') {
      tv.muted = params.muted === undefined ? true : Boolean(params.muted);
      return {
        ok: true,
        message: tv.muted ? 'TV를 음소거했어요.' : 'TV 소리를 다시 켰어요.',
        speech: tv.muted ? '티비 음소거했어요.' : '티비 소리 켰어요.',
      };
    }
    if (action === 'select_source') {
      const source = canonicalSource(params.source);
      if (!source) return { ok: false, message: `'${params.source}' 입력은 지원하지 않아요. (HDMI 1, HDMI 2, Netflix, YouTube)` };
      tv.input = source;
      tv.on = true;
      return { ok: true, message: `TV 입력을 ${source}(으)로 바꿨어요.`, speech: `티비를 ${source}(으)로 바꿨어요.` };
    }
    return { ok: false, message: 'TV는 켜기·끄기·볼륨·입력 전환만 할 수 있어요.' };
  }

  return { ok: false, message: '지원하지 않는 기기예요.' };
}

function haErrorMessage(plan) {
  if (plan.error === 'unsupported_action') return '그 동작은 지원하지 않아요.';
  if (plan.error === 'invalid_volume') return '볼륨 값을 읽지 못했어요. 0~100 사이로 말해 주세요.';
  if (plan.error === 'invalid_source') return `'${plan.source}' 입력은 지원하지 않아요. (HDMI 1, HDMI 2, Netflix, YouTube)`;
  if (plan.error === 'unknown_target') return '그 Home Assistant 기기는 없어요.';
  return '명령을 처리하지 못했어요.';
}

// state는 createExecutor 안에서 한 번만 잡는다(모듈 전역 아님).

export function createExecutor({ state, config, now = Date.now, ha, thinq, wol, relay, weather, mascot, office, timetree, routines = null, macrodroid = null, homebrain = null, webos = null, save = () => {} }) {
  function devices() {
    return snapshotDevices(state, now());
  }

  function alerts() {
    return buildAlerts(state, { now: now(), soonMinutes: config.soonMinutes }).alerts;
  }

  /** 부모 요약 — 지난 시간·깨시·오늘 합계. 응답마다 함께 실어 화면이 바로 그린다. */
  function babyStats(at = now()) {
    return buildBabyStats(state, { now: at, timeZone: config.timezone });
  }

  function fail(message, { code = 'bad_request', status = 400, speech = null, extra = {} } = {}) {
    mascot.set(state, 'error', message);
    save();
    return {
      ok: false,
      code,
      status,
      message,
      speech: speech || message,
      devices: devices(),
      timers: snapshotTimers(state, now()).list,
      agents: snapshotAgents(state),
      mascot: mascot.get(state),
      ...extra,
    };
  }

  function done(message, speech, extra = {}, { log = true } = {}) {
    if (log) office.add(message);
    save();
    const t = now();
    return {
      ok: true,
      message,
      speech: speech || message,
      devices: snapshotDevices(state, t),
      timers: snapshotTimers(state, t).list,
      timerAlerts: alerts(),
      baby: babyStats(t),
      agents: snapshotAgents(state),
      mascot: mascot.get(state),
      ...extra,
    };
  }

  /**
   * 매크로드로이드(MacroDroid Pro) 웹훅 — TV·조명·난방 명령이면 폰 매크로도 함께 부른다.
   * 설정이 없거나 그 매크로 이름을 비워 두었으면 null이고, 실패해도 명령 결과는 그대로 둔다.
   * (켜기·끄기만 부르므로 두 번 실행돼도 결과가 같다. `toggle`은 부르지 않는다.)
   */
  async function fireMacro({ route = '', target, action, params = {} } = {}) {
    if (!macrodroid || typeof macrodroid.dispatch !== 'function') return null;
    try {
      const fired = await macrodroid.dispatch({ target, action, params, source: route || 'command' });
      return fired && fired.fired ? fired : null;
    } catch {
      return null;
    }
  }

  /**
   * LG ThinQ **앱에만 있는 기기**를 링콩(폰) 릴레이로 넘긴다.
   *
   * ThinQ 공식 오픈 API는 백색가전 10대만 내려주고, 월패드로 묶은 TV·조명·난방·
   * 환기·가스밸브는 앱 화면에만 있다. 예전에는 HA 시뮬레이션이 가상 상태만 바꾸고
   * "거실 TV를 껐어요"라고 했다(기기는 그대로). 이제는 큐에 넣고, 폰이 실행한
   * 결과가 돌아왔을 때만 `relay.complete` → `applyAppState`가 상태를 바꾼다.
   */
  async function appDeviceCommand(target, action, params = {}) {
    const device = deviceById(target);
    if (!device) return fail('그 ThinQ 앱 기기는 없어요.', { code: 'unknown_target', status: 404 });
    // 주방 가스밸브는 닫기(잠그기)만. 열기는 폰으로도 보내지 않는다.
    const unsafe = gasOpenError(device, action);
    if (unsafe) return fail(unsafe, { code: 'unsafe_action', status: 400 });
    // TV 켜기는 TV_MAC이 있으면 폰을 거치지 않고 서버가 WOL로 직접 켠다.
    if (device.id === 'tv' && canonicalAction(action) === 'turn_on' && wol && wol.tv && wol.tv.configured) {
      return await tvCommand('tv', 'turn_on', params);
    }
    const plan = buildAppRelayCommand(device, action, params);
    if (!plan) {
      const what = device.closeOnly
        ? `${device.label}는 닫기(잠그기)만 할 수 있어요.`
        : `${device.label}는 ${device.actions.map((a) => (a === 'turn_on' ? '켜기' : a === 'turn_off' ? '끄기' : a === 'toggle' ? '전환' : a)).join('·')}만 할 수 있어요.`;
      return fail(what, { code: 'unsupported_action' });
    }
    const command = relay.enqueue({
      route: plan.route,
      target: plan.target,
      action: plan.action,
      params: plan.params,
      source: 'homehub',
    });
    const published = await relay.publish(command);
    // 폰 매크로(MacroDroid)를 쓰는 집이면 정해진 매크로도 함께 부른다.
    const macro = await fireMacro({ route: 'thinqapp', target: plan.target, action: plan.action, params: plan.params });
    const label = appActionLabel(device, plan.action, plan.params);
    const message = `링콩 릴레이로 LG ThinQ 앱에 ${device.label} 제어 명령을 보냈어요. (${label})${macro && macro.ok ? ' 매크로드로이드에도 신호를 보냈어요.' : ''}`;
    const speech = `링콩한테 LG ThinQ 앱으로 ${label}를 부탁했어요. 폰이 실행하면 알려 줄게요.`;
    mascot.set(state, 'relay_waiting', `링콩이 폰에서 LG ThinQ 앱을 열어 ${device.label}를 만지고 있어요!`);
    return done(message, speech, {
      route: plan.route,
      target: plan.target,
      action: plan.action,
      pending: true,
      commandId: command.id,
      relay: { posted: Boolean(published.ok), norr: relay.norrEnabled },
      simulated: true,
      ...(macro ? { macrodroid: macro } : {}),
    });
  }

  /**
   * 홈브레인 대상(`homebrain.조명.거실` · `homebrain.콘센트.방1` · `homebrain.난방.침실2`)을 푼다.
   * 방을 빼면 거실이다.
   */
  function parseHomebrainTarget(target) {
    const match = /^homebrain\.([a-z_]+)(?:\.([a-z0-9_-]+))?$/i.exec(String(target || '').trim());
    if (!match) return null;
    const kind = normalizeKind(match[1]);
    if (!kind) return null;
    return { kind, room: match[2] || 'living' };
  }

  /**
   * 다산지앤지 홈브레인 — 조명·콘센트·난방을 클라우드로 직접 제어한다.
   * 계정이 설정되지 않았으면 아무것도 보내지 않고 이유만 알려 준다(기존 ThinQ·HA와 같은 태도).
   */
  async function homebrainCommand(target, action, params = {}) {
    const parsed = parseHomebrainTarget(target);
    if (!parsed) {
      return fail('홈브레인 기기는 homebrain.조명.거실 · homebrain.콘센트.방1 · homebrain.난방.침실2 처럼 보내 주세요.', {
        code: 'unknown_target',
        status: 404,
      });
    }
    if (!homebrain || !homebrain.configured) {
      return fail('홈브레인 계정이 아직 서버에 설정되지 않았어요. (HOMEBRAIN_ACCOUNT · HOMEBRAIN_PASSWORD · HOMEBRAIN_APT_NUM)', {
        code: 'not_configured',
      });
    }

    // 상태 문의 — 쓰기는 하지 않는다.
    if (action === 'status' || action === 'query') {
      const snap = await homebrain.snapshot({ refresh: true });
      const message = snap.ok
        ? `홈브레인 연결됨 · 방 ${snap.rooms.length}개 · 조명 ${snap.lights.length} · 콘센트 ${snap.sockets.length} · 난방 ${snap.heating.length}`
        : snap.message;
      return done(message, snap.ok ? '홈브레인 상태를 확인했어요.' : message, { route: 'homebrain', target, homebrain: snap });
    }

    const result = await homebrain.control({
      kind: parsed.kind,
      room: parsed.room,
      unit: params.unit,
      action,
      params,
    });
    if (!result.ok) {
      return fail(result.message, {
        code: result.code || 'homebrain_failed',
        status: result.status || 502,
        ...(Array.isArray(result.choices) ? { extra: { choices: result.choices } } : {}),
      });
    }

    const label = `${result.roomName || (parsed.room === 'living' ? '거실' : parsed.room)} ${HOMEBRAIN_KIND_LABELS[result.kind] || ''}`.trim();
    const message = result.message || `${label} 제어를 마쳤어요.`;
    mascot.set(state, 'completed', message);
    return done(message, message, {
      route: 'homebrain',
      target,
      kind: result.kind,
      room: result.room,
      roomName: result.roomName,
      ...(result.unit !== null && result.unit !== undefined ? { unit: result.unit } : {}),
      ...(Number.isFinite(result.temperature) ? { temperature: result.temperature } : {}),
      ...(Number.isFinite(result.mode) ? { mode: result.mode } : {}),
    });
  }

  async function haCommand(target, action, params) {
    if (!HA_ENTITIES.has(target)) return fail('그 Home Assistant 기기는 없어요.', { code: 'unknown_target', status: 404 });
    if (action === 'volume_step') params = { ...params, current: state.devices.tv.volume };
    const plan = buildHaPlan(target, action, params);
    if (plan.error) return fail(haErrorMessage(plan), { code: plan.error });

    // TV·조명은 ThinQ 앱 기기와 같은 대상을 쓴다 — HA가 연결되지 않았으니 가상
    // 상태로 끝내지 않고 폰(링콩)이 LG ThinQ 앱에서 누르게 한다.
    // TV 켜기는 TV_MAC이 있으면 WOL로 진짜 켤 수 있으므로 그쪽을 먼저 쓴다.
    if (!ha.configured && HA_TO_APP[target]) {
      if (target === 'media_player.living_tv' && action === 'turn_on' && wol && wol.tv && wol.tv.configured) {
        return await tvCommand('tv', 'turn_on', params);
      }
      return appDeviceCommand(HA_TO_APP[target], action, params);
    }

    if (ha.configured) {
      const sent = await ha.callService(plan);
      if (!sent.ok) {
        return fail(`Home Assistant가 응답하지 않았어요. (${sent.status || sent.error})`, { code: 'ha_failed', status: 502 });
      }
    }

    const applied = applyHaMutation(state, target, action, params);
    if (!applied.ok) return fail(applied.message, { code: 'unsupported_action' });
    // HA가 실제로 조작한 경우에도 폰 매크로를 함께 부를 수 있다(IR·앱 조작용).
    const macro = ha.configured ? await fireMacro({ route: 'ha', target, action, params }) : null;
    mascot.set(state, 'completed', applied.message);
    return done(applied.message, applied.speech, {
      simulated: !ha.configured,
      route: 'ha',
      target,
      ...(macro ? { macrodroid: macro } : {}),
    });
  }

  function applyThinq(target, action, params = {}) {
    params = params && typeof params === 'object' ? params : {};
    if (target === 'climate.living_aircon') {
      const ac = state.devices.ac;
      const temp = clampNumber(params.temperature, 16, 30);
      const mode = typeof params.mode === 'string' && AC_MODES.includes(params.mode) ? params.mode : null;
      const wind = acWindMode(params.wind);
      const windLabel = wind ? AC_WIND_LABELS[wind] : null;
      if (action === 'turn_on') {
        ac.on = true;
        if (temp !== null) ac.temp = temp;
        if (mode) ac.mode = mode;
        if (windLabel) ac.wind = windLabel;
        return { ok: true, message: `거실 에어컨을 켰어요. (${ac.temp}도 ${ac.mode})`, speech: `에어컨 켰어요. ${ac.temp}도 ${ac.mode}이에요.` };
      }
      if (action === 'turn_off') {
        ac.on = false;
        return { ok: true, message: '거실 에어컨을 껐어요.', speech: '에어컨 껐어요.' };
      }
      if (action === 'set_temperature') {
        if (temp === null) return { ok: false, message: '온도를 16~30도 사이로 말해 주세요.' };
        ac.temp = temp;
        return { ok: true, message: `에어컨 온도를 ${temp}도로 맞췄어요.`, speech: `에어컨을 ${temp}도로 맞췄어요.` };
      }
      if (action === 'temperature_step') {
        const delta = clampNumber(params.delta, -5, 5);
        if (delta === null || delta === 0) return { ok: false, message: '온도는 한 도씩 올리거나 내릴 수 있어요.' };
        ac.temp = clampNumber(ac.temp + delta, 16, 30);
        return { ok: true, message: `에어컨 온도를 ${ac.temp}도로 맞췄어요.`, speech: `에어컨을 ${ac.temp}도로 맞췄어요.` };
      }
      if (action === 'set_hvac_mode') {
        if (!mode) return { ok: false, message: `모드는 ${AC_MODES.join('·')} 중 하나로 말해 주세요.` };
        ac.mode = mode;
        ac.on = true;
        if (temp !== null) ac.temp = temp;
        return { ok: true, message: `에어컨을 ${mode} 모드로 바꿨어요.`, speech: `에어컨을 ${mode} 모드로 바꿨어요.` };
      }
      if (action === 'set_fan_mode') {
        if (!windLabel) return { ok: false, message: '바람은 약·중·강·자동 중 하나로 말해 주세요.' };
        ac.wind = windLabel;
        ac.on = true;
        return { ok: true, message: `에어컨 바람을 ${windLabel}으로 맞췄어요.`, speech: `에어컨 바람을 ${windLabel}으로 맞췄어요.` };
      }
      return { ok: false, message: '에어컨은 켜기·끄기·온도·모드·바람만 바꿀 수 있어요.' };
    }

    if (target === 'sensor.living_washer') {
      const washer = state.devices.washer;
      if (action === 'start') {
        washer.status = 'running';
        washer.progress = 0;
        state.runtime.washerStartedAt = iso(now());
        return { ok: true, message: '세탁기를 시작했어요.', speech: '세탁기 돌리기 시작했어요.' };
      }
      if (action === 'pause') {
        if (washer.status !== 'running') {
          return { ok: true, already: true, message: '세탁기는 이미 멈춰 있어요.', speech: '세탁기는 이미 멈춰 있어요.' };
        }
        washer.status = 'paused';
        state.runtime.washerStartedAt = null;
        return { ok: true, message: '세탁기를 잠깐 멈췄어요.', speech: '세탁기 멈췄어요.' };
      }
      return { ok: false, message: '세탁기는 시작·일시정지만 할 수 있어요.' };
    }

    return { ok: false, message: '그 ThinQ 기기는 없어요.' };
  }

  async function thinqCommand(target, action, params) {
    if (thinq && thinq.configured) return await thinqLiveCommand(target, action, params);
    if (!['climate.living_aircon', 'sensor.living_washer'].includes(target)) {
      return fail('그 ThinQ 기기는 없어요.', { code: 'unknown_target', status: 404 });
    }
    let live = false;
    if (config.thinq.proxyUrl) {
      try {
        const res = await fetch(`${config.thinq.proxyUrl}/api/command`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(config.thinq.token ? { Authorization: `Bearer ${config.thinq.token}` } : {}),
          },
          body: JSON.stringify({ target, action, params }),
          signal: AbortSignal.timeout(config.thinq.timeoutMs),
        });
        if (!res.ok) return fail(`ThinQ가 응답하지 않았어요. (${res.status})`, { code: 'thinq_failed', status: 502 });
        live = true;
      } catch (error) {
        return fail(`ThinQ 연결에 실패했어요. (${error?.message || 'network'})`, { code: 'thinq_failed', status: 502 });
      }
    }
    const applied = applyThinq(target, action, params);
    if (!applied.ok) return fail(applied.message, { code: 'unsupported_action' });
    mascot.set(state, 'completed', applied.message);
    return done(applied.message, applied.speech, { simulated: !live, route: 'thinq', target });
  }

  /** 실기기(ThinQ 공식 API) 라우팅 — 홈허브의 가상 기기 이름을 실제 기기로 옮긴다. */
  async function resolveThinqTarget(target) {
    const list = await thinq.listDevices();
    if (!list.ok) return list;
    const acs = list.devices.filter((d) => d.deviceType === 'DEVICE_AIR_CONDITIONER');
    const needle = String(target || '').replace(/^thinq[.:]/i, '').trim();
    if (target === 'climate.living_aircon') {
      const living = acs.find((d) => d.alias.includes('거실')) || acs[0];
      return living ? { ok: true, device: living } : { ok: false, code: 'device_not_found', message: '등록된 에어컨이 없어요.' };
    }
    const kinds = {
      'sensor.living_washer': 'DEVICE_WASHER',
      'sensor.living_dryer': 'DEVICE_DRYER',
      'sensor.living_dishwasher': 'DEVICE_DISH_WASHER',
      'sensor.living_styler': 'DEVICE_STYLER',
      'sensor.living_refrigerator': 'DEVICE_REFRIGERATOR',
    };
    if (kinds[target]) {
      const found = list.devices.find((d) => d.deviceType === kinds[target]);
      const label = target === 'sensor.living_washer' ? '세탁기'
        : target === 'sensor.living_dryer' ? '건조기'
          : target === 'sensor.living_dishwasher' ? '식기세척기'
            : target === 'sensor.living_styler' ? '스타일러' : '냉장고';
      return found ? { ok: true, device: found } : { ok: false, code: 'device_not_found', message: `등록된 ${label}가 없어요.` };
    }
    if (/^thinq[.:]/i.test(target)) {
      const byId = list.devices.find((d) => d.deviceId === needle);
      if (byId) return { ok: true, device: byId };
    }
    const resolved = await thinq.resolveDevice(needle);
    if (resolved.ok) return resolved;
    // "안방 에어컨"처럼 방 이름을 붙여 말했는데 별칭이 다르면, 에어컨이 하나뿐일 때는 그 기기로 본다.
    if (/에어컨|에어콘/.test(needle) && acs.length === 1) return { ok: true, device: acs[0] };
    return resolved;
  }

  /** 에어컨의 지금 목표 온도(온도 한 도 올리기·내리기의 기준). */
  async function currentTargetTemp(device) {
    const state = await thinq.getState(device.deviceId);
    if (!state.ok) return null;
    const summary = summarizeState(device.deviceType, state.state);
    if (!summary) return null;
    if (Number.isFinite(summary.targetTemp)) return summary.targetTemp;
    if (Number.isFinite(summary.currentTemp)) return summary.currentTemp;
    return null;
  }

  async function thinqLiveCommand(target, action, params = {}) {
    const found = await resolveThinqTarget(target);
    if (!found.ok) return fail(found.message || '그 ThinQ 기기를 찾지 못했어요.', { code: found.code || 'device_not_found', status: 404 });
    const device = found.device;
    const base = { route: 'thinq', target, live: true, deviceId: device.deviceId, deviceAlias: device.alias };

    if (action === 'status' || action === 'query') {
      const state = await thinq.getState(device.deviceId);
      if (!state.ok) return fail(`LG ThinQ: ${state.message}`, { code: state.code, status: 502, extra: base });
      const summary = summarizeState(device.deviceType, state.state);
      const text = describeState(device.deviceType, summary);
      return done(`${device.alias}: ${text}`, `${device.alias} ${text}`, { ...base, stateText: text, summary }, { log: false });
    }

    if (action === 'energy') {
      const result = await thinq.energy(device.deviceId, { refresh: Boolean(params.refresh) });
      if (!result.ok) {
        if (result.code === 'unsupported_feature') {
          return fail(`${device.alias}는 전력 사용량을 제공하지 않는 모델이에요.`, { code: 'unsupported_feature', status: 200, extra: base });
        }
        return fail(`LG ThinQ: ${result.message}`, { code: result.code, status: 502, extra: base });
      }
      const parts = [];
      if (Number.isFinite(result.yesterdayKwh)) parts.push(`어제 ${result.yesterdayKwh}kWh`);
      if (Number.isFinite(result.thisMonthKwh)) parts.push(`이번 달 ${result.thisMonthKwh}kWh`);
      const text = parts.length ? parts.join(' · ') : '전력 사용량이 아직 없어요';
      return done(`${device.alias} 전력 ${text}`, `${device.alias} 전력 사용량은 ${text}예요.`, { ...base, energy: result }, { log: false });
    }

    if (action === 'turn_on' || action === 'turn_off') {
      const on = action === 'turn_on';
      const capability = powerCapability(device.deviceType);
      if (on && !capability.canOn) {
        return fail(`${device.alias}는 홈허브에서 켜기를 보낼 수 없어요. 앱에서 코스를 선택해 주세요.`, { code: 'unsupported_action' });
      }
      if (!on && !capability.canOff) {
        return fail(`${device.alias}는 전원 제어를 지원하지 않아요.`, { code: 'unsupported_action' });
      }
      // "안방 에어컨 제습으로 틀어 줘" — 켜기와 함께 모드·온도·바람도 한 번에 보낸다.
      const mode = params.mode ? acJobMode(params.mode) : null;
      const temp = clampNumber(params.temperature, 18, 30);
      const wind = acWindMode(params.wind);
      if (on && device.deviceType === 'DEVICE_AIR_CONDITIONER' && (mode || temp !== null || wind)) {
        const payload = { operation: { airConOperationMode: 'POWER_ON' } };
        if (mode) payload.airConJobMode = { currentJobMode: mode };
        if (temp !== null) payload.temperature = { targetTemperature: temp };
        if (wind) payload.airFlow = { windStrength: wind };
        const sent = await thinq.control(device.deviceId, payload);
        if (!sent.ok) return fail(`LG ThinQ: ${sent.message}`, { code: sent.code, status: 502, extra: base });
        const parts = [];
        if (mode) parts.push(`${acJobModeLabel(mode)}`);
        if (temp !== null) parts.push(`${temp}도`);
        if (wind) parts.push(`바람 ${AC_WIND_LABELS[wind]}`);
        const message = `${device.alias}를 켰어요. (${parts.join(' · ')})`;
        mascot.set(state, 'completed', message);
        return done(message, `${device.alias}를 ${parts.join(' ')}로 켰어요.`, { ...base, powered: true, mode, targetTemp: temp, wind });
      }
      const result = await thinq.setPower(device.deviceId, on);
      if (!result.ok) return fail(`LG ThinQ: ${result.message}`, { code: result.code, status: 502, extra: base });
      const message = `${device.alias} 전원을 ${on ? '켰어요' : '껐어요'}.`;
      mascot.set(state, 'completed', message);
      return done(message, message, { ...base, powered: on });
    }

    if (action === 'set_temperature') {
      if (device.deviceType !== 'DEVICE_AIR_CONDITIONER') {
        return fail('온도는 에어컨만 맞출 수 있어요.', { code: 'unsupported_action' });
      }
      const raw = Number(params.temperature);
      if (!Number.isFinite(raw) || raw < 16 || raw > 30) return fail('온도를 18~30도 사이로 말해 주세요.', { code: 'invalid_payload' });
      const temp = clampNumber(raw, 18, 30);
      const result = await thinq.setTemperature(device.deviceId, temp);
      if (!result.ok) return fail(`LG ThinQ: ${result.message}`, { code: result.code, status: 502, extra: base });
      const message = `${device.alias} 온도를 ${temp}도로 맞췄어요.`;
      mascot.set(state, 'completed', message);
      return done(message, message, { ...base, targetTemp: temp });
    }

    if (action === 'temperature_step') {
      if (device.deviceType !== 'DEVICE_AIR_CONDITIONER') {
        return fail('온도는 에어컨만 맞출 수 있어요.', { code: 'unsupported_action' });
      }
      const delta = clampNumber(params.delta, -5, 5);
      if (delta === null || delta === 0) return fail('온도는 한 도씩 올리거나 내릴 수 있어요.', { code: 'invalid_payload' });
      const current = await currentTargetTemp(device);
      if (current === null) return fail(`${device.alias}의 지금 온도를 읽지 못했어요.`, { code: 'network', status: 502, extra: base });
      const temp = clampNumber(current + delta, 18, 30);
      const result = await thinq.setTemperature(device.deviceId, temp);
      if (!result.ok) return fail(`LG ThinQ: ${result.message}`, { code: result.code, status: 502, extra: base });
      const message = `${device.alias} 온도를 ${temp}도로 맞췄어요.`;
      mascot.set(state, 'completed', message);
      return done(message, message, { ...base, targetTemp: temp });
    }

    if (action === 'set_fan_mode') {
      if (device.deviceType !== 'DEVICE_AIR_CONDITIONER') {
        return fail('바람 세기는 에어컨만 바꿀 수 있어요.', { code: 'unsupported_action' });
      }
      const wind = acWindMode(params.wind ?? params.fan ?? params.mode);
      if (!wind) return fail('바람은 약·중·강·자동 중 하나로 말해 주세요.', { code: 'invalid_payload' });
      const result = await thinq.setWindStrength(device.deviceId, wind);
      if (!result.ok) return fail(`LG ThinQ: ${result.message}`, { code: result.code, status: 502, extra: base });
      const label = AC_WIND_LABELS[wind] || wind;
      const message = `${device.alias} 바람을 ${label}으로 맞췄어요.`;
      mascot.set(state, 'completed', message);
      return done(message, message, { ...base, wind });
    }

    if (action === 'set_fridge_temperature') {
      if (device.deviceType !== 'DEVICE_REFRIGERATOR') {
        return fail('냉장·냉동 온도는 냉장고만 맞출 수 있어요.', { code: 'unsupported_action' });
      }
      const where = fridgeLocation(params.location ?? params.part ?? '');
      const raw = Number(params.temperature);
      if (!where || !Number.isFinite(raw)) return fail('냉장실·냉동실과 온도를 함께 말해 주세요.', { code: 'invalid_payload' });
      const result = await thinq.setRefrigerationTemperature(device.deviceId, where, raw);
      if (!result.ok) {
        const hint = result.code === 'invalid_payload' ? ' (냉장 1~7도, 냉동 -23~-15도)' : '';
        return fail(`LG ThinQ: ${result.message}${hint}`, { code: result.code, status: result.code === 'invalid_payload' ? 400 : 502, extra: base });
      }
      const label = where === 'FREEZER' ? '냉동실' : '냉장실';
      const message = `${device.alias} ${label} 온도를 ${result.targetTemp}도로 맞췄어요.`;
      mascot.set(state, 'completed', message);
      return done(message, message, { ...base, targetTemp: result.targetTemp, location: where });
    }

    if (action === 'set_hvac_mode') {
      if (device.deviceType !== 'DEVICE_AIR_CONDITIONER') {
        return fail('모드는 에어컨만 바꿀 수 있어요.', { code: 'unsupported_action' });
      }
      const mode = acJobMode(params.mode);
      if (!mode) return fail(`모드는 ${AC_MODES.join('·')} 중 하나로 말해 주세요.`, { code: 'invalid_payload' });
      const payload = { airConJobMode: { currentJobMode: mode }, operation: { airConOperationMode: 'POWER_ON' } };
      const temp = clampNumber(params.temperature, 16, 30);
      if (temp !== null) payload.temperature = { targetTemperature: temp };
      const wind = acWindMode(params.wind);
      if (wind) payload.airFlow = { windStrength: wind };
      const result = await thinq.control(device.deviceId, payload);
      if (!result.ok) return fail(`LG ThinQ: ${result.message}`, { code: result.code, status: 502, extra: base });
      const label = acJobModeLabel(mode);
      const message = `${device.alias}를 ${label} 모드로 바꿨어요.`;
      mascot.set(state, 'completed', message);
      return done(message, message, { ...base, mode });
    }

    if (action === 'start' || action === 'pause' || action === 'stop') {
      // "세탁기 돌려"·"세탁기 울로 돌려" — 프로필에서 쓰기 가능한 코스로 확인된 값만 보낸다.
      if (action === 'start') {
        const result = await thinq.setCourse(device.deviceId, params.course ? { value: String(params.course) } : {});
        if (result.ok) {
          const name = result.course ? result.course.label : null;
          const message = name ? `${device.alias}를 ${name} 코스로 시작했어요.` : `${device.alias}를 시작했어요.`;
          mascot.set(state, 'completed', message);
          return done(message, name ? `${device.alias} ${name} 코스로 돌리기 시작했어요.` : `${device.alias} 돌리기 시작했어요.`, { ...base, course: result.course, started: result.started });
        }
        // 코스를 못 찾거나 START를 지원하지 않는 기기는 아래 안내로 넘긴다.
        if (result.code !== 'unsupported_feature' && result.code !== 'invalid_payload') {
          return fail(`LG ThinQ: ${result.message}`, { code: result.code, status: 502, extra: base });
        }
      }
      return fail('실기기 세탁·건조는 앱에서 코스를 선택해야 시작할 수 있어요. 홈허브에서는 끄기(turn_off)만 보낼 수 있어요.', {
        code: 'unsupported_action',
      });
    }

    return fail('그 동작은 지원하지 않아요.', { code: 'unsupported_action' });
  }

  /**
   * 거실 TV — 켜기는 WOL(TV_MAC), 나머지는 webOS LAN 직결(TV_IP + TV_WEBOS_KEY),
   * 직결이 없거나 실패하면 링콩(폰)이 LG ThinQ 앱에서 누르는 릴레이로 내려간다.
   * 어느 길로도 못 하면 가상 상태만 바꾸고 "됐다"고 하지 않는다(예전 HA 시뮬레이션의 문제).
   */
  async function tvCommand(target, action, params = {}) {
    if (!isTvTarget(target)) {
      return fail('TV 기기 이름은 tv(또는 media_player.living_tv)로 보내 주세요.', { code: 'unknown_target', status: 404 });
    }
    const act = canonicalTvAction(action) || TV_TARGET_ACTION_HINTS[String(target || '').trim().toLowerCase()] || null;
    if (!act) return fail('TV는 켜기·끄기·볼륨·음소거·입력·앱 실행만 할 수 있어요.', { code: 'unsupported_action' });

    if (act === 'wake' || act === 'turn_on') return await tvWake(target);

    const withCurrent = { ...params, current: Number(state.devices.tv.volume) || 0 };
    const ssap = buildSsapRequest(act, withCurrent);
    if (!ssap) {
      if (act === 'volume_set') return fail('볼륨 값을 읽지 못했어요. 0~100 사이로 말해 주세요.', { code: 'invalid_volume' });
      return fail('그 동작은 TV에서 할 수 없어요.', { code: 'unsupported_action' });
    }

    // 1) webOS 직결 — 페어링 키가 있을 때만 시도한다(키 없이 등록하면 TV에 허용 창이 뜬다).
    let lan = null;
    if (webos && webos.configured && webos.paired) {
      lan = await webos.command(act, withCurrent);
      if (lan.ok) {
        applyTvState(state, act, params, null);
        const label = tvActionLabel(act, params);
        const message = `TV에 ${label}을 보냈어요. (webOS 직결)`;
        mascot.set(state, 'completed', message);
        return done(message, message, { route: 'webos', target: 'tv', action: act, transport: 'webos', simulated: false });
      }
    }

    // 2) 링콩 릴레이 — 폰이 LG ThinQ 앱에서 TV를 누른다.
    const plan = buildTvRelayCommand(act, withCurrent);
    if (!plan) return fail('그 동작은 TV에서 할 수 없어요.', { code: 'unsupported_action' });
    const command = relay.enqueue({
      route: plan.route,
      target: plan.target,
      action: plan.action,
      params: plan.params,
      source: 'homehub',
    });
    const published = await relay.publish(command);
    const macro = await fireMacro({ route: 'webos', target: 'tv', action: act, params });
    const label = tvActionLabel(act, params);
    const why = lan
      ? ` (webOS 직결 실패: ${lan.code || 'unknown'})`
      : webos && webos.configured && !webos.paired
        ? ' (TV 페어링 키가 없어 직결 대신 릴레이)'
        : '';
    const message = `링콩 릴레이로 LG ThinQ 앱에 TV 제어 명령을 보냈어요. (${label})${why}${macro && macro.ok ? ' 매크로드로이드에도 신호를 보냈어요.' : ''}`;
    const speech = `링콩한테 LG ThinQ 앱으로 ${label}를 부탁했어요. 폰이 실행하면 알려 줄게요.`;
    mascot.set(state, 'relay_waiting', `링콩이 폰에서 LG ThinQ 앱을 열어 TV를 만지고 있어요!`);
    return done(message, speech, {
      route: 'webos',
      target: 'tv',
      action: act,
      pending: true,
      transport: 'relay',
      commandId: command.id,
      relay: { posted: Boolean(published.ok), norr: relay.norrEnabled },
      simulated: true,
      ...(lan ? { lan: { ok: false, code: lan.code || 'unknown' } } : {}),
      ...(macro ? { macrodroid: macro } : {}),
    });
  }

  /** TV 켜기 — webOS는 전원 켜기를 못 하므로 WOL이 유일한 길이다. */
  async function tvWake(target = 'tv') {
    const tvWol = (wol && wol.tv) || { configured: false };
    let sent = null;
    if (tvWol.configured) {
      sent = await wol.sendWakeFor('tv');
      if (!sent.ok) {
        return fail(`TV 켜기(WOL) 신호를 보내지 못했어요. (${sent.error || 'unknown'})`, { code: 'wol_failed', status: 502 });
      }
      // 매직 패킷은 곧 전원 켜기 요청이라 보낸 뒤 켜짐으로 본다(끄기·볼륨은 결과 확인 뒤).
      state.devices.tv.on = true;
    }
    const message = tvWol.configured
      ? 'TV 켜기 신호(WOL)를 보냈어요. 켜지는 데 몇 초 걸려요.'
      : 'TV를 켜는 신호를 보냈어요. (시뮬레이션 — TV_MAC을 넣으면 실제로 켜져요)';
    mascot.set(state, 'completed', message);
    return done(message, tvWol.configured ? '티비 켜고 있어요. 조금만 기다려 주세요.' : message, {
      simulated: !tvWol.configured,
      route: 'webos',
      target,
      action: 'turn_on',
      ...(sent ? { wol: { sent: true } } : {}),
    });
  }

  async function wolCommand(target, action, params = {}) {
    // TV도 같은 매직 패킷을 쓰지만 동작·상태가 달라 tvCommand가 맡는다.
    if (isTvTarget(target)) return await tvCommand(target, action, params);
    if (target !== 'switch.desk_pc' || action !== 'wake') {
      return fail('PC는 깨우기만 할 수 있어요.', { code: 'unsupported_action' });
    }
    let sent = null;
    if (wol.configured) {
      sent = await wol.sendWake();
      if (!sent.ok) {
        return fail(`PC 깨우기 신호를 보내지 못했어요. (${sent.error || 'unknown'})`, { code: 'wol_failed', status: 502 });
      }
    }
    state.devices.pc.status = 'booting';
    state.runtime.pcBootUntil = iso(now() + config.pcBootMs);
    const message = wol.configured ? '데스크톱 PC를 깨웠어요. 곧 켜질 거예요.' : 'PC를 깨우는 신호를 보냈어요. (시뮬레이션)';
    mascot.set(state, 'completed', message);
    return done(message, '컴퓨터 켜고 있어요. 조금만 기다려 주세요.', { simulated: !wol.configured, route: 'wol', target });
  }

  function vehicleStatusMessage() {
    const car = state.devices.car;
    const engine = car.engine ? '시동이 켜져 있고' : '시동이 꺼져 있고';
    const lock = car.locked ? '문은 잠겨 있어요' : '문은 열려 있어요';
    return `차는 ${engine} ${lock}. 실내 ${car.temp}도예요.`;
  }

  async function agentCommand(target, action, params) {
    const isVehicle = target === 'vehicle.primary';
    const label = isVehicle ? '차' : AGENT_LABELS[target];
    if (!label) return fail('그 앱은 없어요.', { code: 'unknown_target', status: 404 });

    if (action === 'status') {
      if (isVehicle) {
        const message = vehicleStatusMessage();
        return done(message, message, { route: 'agent', target }, { log: false });
      }
      const agent = state.agents[target];
      const message = `${label}는 지금 ${agent.online ? '온라인' : '오프라인'}이에요.`;
      return done(message, message, { route: 'agent', target, agent: { ...agent } }, { log: false });
    }

    if (isVehicle && !VEHICLE_ACTIONS.has(action)) {
      return fail('차는 시동·공조·문 잠금만 할 수 있어요.', { code: 'unsupported_action' });
    }
    if (!isVehicle && action !== 'call') {
      return fail(`${label}는 부르기만 할 수 있어요.`, { code: 'unsupported_action' });
    }

    const command = relay.enqueue({ route: 'agent', target, action, params, source: 'homehub' });
    const published = await relay.publish(command);
    const actionLabel = {
      engine_start: '차 시동 켜기',
      engine_stop: '차 시동 끄기',
      climate_on: '차 공조 켜기',
      climate_off: '차 공조 끄기',
      lock: '차 문 잠그기',
      unlock: '차 문 열기',
    }[action] || `${label} 부르기`;

    const message = published.ok
      ? `노르 방에 링콩 부탁을 올렸어요. (${actionLabel})`
      : `링콩 대기열에 부탁을 넣었어요. (${actionLabel})`;
    mascot.set(state, 'relay_waiting', published.ok ? '노르 방에 링콩 부탁을 올렸어요!' : '링콩이 가져가면 처리할 거예요. 조금만 기다려 줘!');
    return done(message, '링콩한테 부탁했어요. 조금만 기다려 주세요.', {
      route: 'agent',
      target,
      pending: true,
      commandId: command.id,
      relay: { posted: Boolean(published.ok), norr: relay.norrEnabled },
    });
  }

  async function sceneCommand(name) {
    const scene = String(name || '').toLowerCase();
    const plan = SCENE_PLANS[scene];
    if (!plan) return fail('그 장면은 없어요.', { code: 'unknown_scene', status: 404 });

    const failures = [];
    const pending = [];
    const macroHits = [];
    // HA가 연결되지 않은 집에서는 조명·TV를 링콩(폰)의 LG ThinQ 앱으로 넘긴다.
    let appRelayed = false;
    for (const step of plan) {
      let stepOk = true;
      if (step.route === 'ha') {
        const appId = HA_TO_APP[step.target];
        if (!ha.configured && appId) {
          const appPlan = buildAppRelayCommand(appId, step.action, step.params);
          if (appPlan) {
            const command = relay.enqueue({
              route: appPlan.route,
              target: appPlan.target,
              action: appPlan.action,
              params: appPlan.params,
              source: 'scene',
            });
            await relay.publish(command);
            pending.push(command.id);
            appRelayed = true;
            stepOk = false; // HA는 건드리지 않았다 — 링콩이 앱에서 누른다.
          }
        }
        if (stepOk) {
          if (ha.configured) {
            const haPlan = buildHaPlan(step.target, step.action, step.params);
            if (!haPlan.error) {
              const sent = await ha.callService(haPlan);
              if (!sent.ok) {
                failures.push(`${step.target} (${sent.status || sent.error})`);
                continue;
              }
            }
          }
          applyHaMutation(state, step.target, step.action, step.params);
        }
      } else if (step.route === 'thinq') {
        if (thinq && thinq.configured) {
          const result = await thinqCommand(step.target, step.action, step.params);
          if (!result.ok) {
            failures.push(`${step.target} (${result.code || 'thinq_failed'})`);
            continue;
          }
        } else {
          applyThinq(step.target, step.action, step.params);
        }
      } else if (step.route === 'agent') {
        const command = relay.enqueue({ route: 'agent', target: step.target, action: step.action, params: step.params, source: 'scene' });
        await relay.publish(command);
        pending.push(command.id);
      }
      // 단계가 끝난 뒤, 그 기기의 켜기·끄기 매크로가 있으면 함께 부른다.
      const macro = await fireMacro({ route: step.route, target: step.target, action: step.action, params: step.params });
      if (macro) macroHits.push(macro);
    }

    const copy = SCENE_MESSAGES[scene];
    const ok = failures.length === 0;
    const tvCopy = appRelayed ? SCENE_APP_MESSAGES[scene] : null;
    const base = ok ? (tvCopy || copy.message) : `${tvCopy || copy.message} (일부 실패: ${failures.length}개)`;
    mascot.set(state, scene === 'sleep' ? 'sleep_mode' : scene === 'away' ? 'away_mode' : appRelayed ? 'relay_waiting' : 'completed', base);
    const result = done(base, tvCopy || copy.speech, {
      route: 'scene',
      scene,
      pending,
      simulated: !ha.configured,
      ...(macroHits.length ? { macrodroid: macroHits } : {}),
      ...(ok ? {} : { warnings: failures }),
    });
    return ok ? result : { ...result, ok: false };
  }

  function timerCommand(target, action, params) {
    const t = now();
    const stats = babyStats(t);

    if (action === 'query') {
      const metric = typeof params.metric === 'string' && params.metric ? params.metric : 'summary';
      const message = answerBabyQuery(metric, stats, { timeZone: config.timezone });
      mascot.set(state, 'completed', message);
      return done(message, message, { route: 'timer', query: metric, baby: stats, timer: target !== 'all' ? snapshotTimers(state, t).byId[target] : null }, { log: false });
    }

    if (action === 'undo') {
      const result = target === 'all' ? undoLatest(state, { at: t }) : undoTimer(state, target, { at: t });
      if (!result.ok) {
        return fail(result.message, { code: result.code || 'nothing_to_undo', status: result.code === 'unknown_timer' ? 404 : 409, extra: { baby: stats } });
      }
      mascot.set(state, 'timer_undo', result.message);
      return done(result.message, result.message, { route: 'timer', undo: true, timer: result.timer, baby: babyStats(t) });
    }

    if (target === 'all' || action === 'status') {
      const snap = snapshotTimers(state, t);
      if (target !== 'all') {
        const timer = snap.byId[target];
        if (!timer) return fail('그 타이머는 없어요.', { code: 'unknown_timer', status: 404 });
        const parts = [];
        // 리셋하면 lastRecordedAt은 지워지지만 history의 기록은 남는다 — 마지막 기록은 그쪽에서 찾는다.
        const lastLog = (Array.isArray(timer.history) ? timer.history : [])
          .filter((entry) => entry && (entry.kind === 'log' || entry.kind === 'record') && typeof entry.at === 'string')
          .pop();
        const lastAt = lastLog ? lastLog.at : timer.lastRecordedAt;
        if (timer.running) parts.push(`${timer.label} 타이머가 ${Math.floor(timer.elapsedMs / 60000)}분째 돌아가고 있어요.`);
        else if (lastAt) parts.push(`마지막 ${timer.label}은 ${Math.max(0, Math.floor((t - Date.parse(lastAt)) / 60000))}분 전에 기록했어요.`);
        else parts.push(`${timer.label} 기록은 아직 없어요.`);
        if (timer.nextDueAt) parts.push(`다음 예정은 ${timeLabel(Date.parse(timer.nextDueAt), config.timezone)}이에요.`);
        else if (!timer.running && timer.elapsedMs === 0) parts.push('지금은 0:00에 멈춰 있어요.');
        const message = parts.join(' ');
        return done(message, message, { route: 'timer', timer, baby: stats }, { log: false });
      }
      const message = summarySpeech(snap.list, t);
      return done(message, message, { route: 'timer', timers: snap.list, baby: stats }, { log: false });
    }

    const options = { at: t };
    if (typeof params.note === 'string' && params.note.trim()) options.note = params.note.trim();
    if (params.amountMl !== undefined && params.amountMl !== null && params.amountMl !== '' && Number.isFinite(Number(params.amountMl))) {
      options.amountMl = Number(params.amountMl);
    }
    if (typeof params.mode === 'string') options.mode = params.mode;
    if (typeof params.side === 'string') options.side = params.side;
    if (typeof params.diaper === 'string') options.diaper = params.diaper;
    const backdate = Number(params.backdateMinutes);
    if (Number.isFinite(backdate) && backdate > 0) options.backdateMinutes = backdate;
    const durationMinutes = Number(params.durationMinutes);
    if (Number.isFinite(durationMinutes) && durationMinutes > 0) options.durationMinutes = durationMinutes;

    let result;
    if (action === 'start') result = startTimer(state, target, options);
    else if (action === 'pause') result = pauseTimer(state, target, options);
    else if (action === 'reset') result = resetTimer(state, target, { ...options, record: Boolean(params.record) });
    else if (action === 'log') result = logTimer(state, target, options);
    else if (action === 'backdate') result = backdateTimer(state, target, { at: t, minutes: params.minutes });
    else return fail('타이머는 시작·일시정지·리셋·기록·보정·되돌리기만 할 수 있어요.', { code: 'unsupported_action' });

    if (!result.ok) return fail(result.message, { code: result.code || 'unknown_timer', status: 404 });

    const situation = { start: 'timer_start', pause: 'timer_pause', reset: 'timer_reset', log: 'timer_log', backdate: 'timer_log' }[action] || 'timer_log';
    mascot.set(state, situation, result.message);
    return done(result.message, result.message, { route: 'timer', timer: result.timer, baby: babyStats(t) });
  }

  async function weatherCommand() {
    const w = await weather.get();
    const message = `${w.place}는 지금 ${w.cond} ${w.temp}도예요. 미세먼지는 ${w.dust}, 최고 ${w.high}도 최저 ${w.low}도예요.`;
    mascot.set(state, 'weather', `${w.cond} ${w.temp}도! 미세먼지는 ${w.dust}야.`);
    return done(message, message, { route: 'system', weather: w }, { log: false });
  }

  /**
   * 시계 — "지금 몇 시야?"·"오늘 며칠이야?"·"무슨 요일이야?".
   * 외부 API·AI 호출 없이 서버 시계(config.timezone, 기본 Asia/Seoul)만 쓴다(비용 0원).
   */
  function clockCommand(action) {
    const zone = String(config.timezone || 'Asia/Seoul');
    const at = new Date(now());
    const pick = (options) => {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, ...options }).formatToParts(at);
      const map = {};
      for (const part of parts) if (part.type !== 'literal') map[part.type] = part.value;
      return map;
    };
    const clock = pick({ hour: '2-digit', minute: '2-digit', hour12: false });
    const date = pick({ year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' });
    const hour24 = Number(clock.hour) % 24;
    const minute = Number(clock.minute) || 0;
    const period = hour24 < 12 ? '오전' : '오후';
    const hour12 = hour24 % 12 || 12;
    const WEEKDAY_KO = { Sun: '일요일', Mon: '월요일', Tue: '화요일', Wed: '수요일', Thu: '목요일', Fri: '금요일', Sat: '토요일', 일: '일요일', 월: '월요일', 화: '화요일', 수: '수요일', 목: '목요일', 금: '금요일', 토: '토요일' };
    const weekday = WEEKDAY_KO[date.weekday] || date.weekday || '';
    const dateText = `${Number(date.year)}년 ${Number(date.month)}월 ${Number(date.day)}일${weekday ? ` ${weekday}` : ''}`;
    const timeText = `${period} ${hour12}시 ${minute}분`;
    const iso = at.toISOString();

    const wantsDate = String(action || '').toLowerCase() === 'today';
    const message = wantsDate ? `오늘은 ${dateText}이에요.` : `지금은 ${timeText}이에요.`;
    const speech = wantsDate ? `오늘은 ${dateText}이에요.` : `지금 ${timeText}이에요.`;
    mascot.set(state, 'completed', message);
    return done(message, speech, { route: 'system', clock: { iso, timeZone: zone, timeText, dateText, hour: hour24, minute, weekday } }, { log: false });
  }

  /** 말로(또는 명령으로) 일정을 추가한다 — 홈허브 저장 + 타임트리 종일 일정. */
  async function scheduleCommand(params) {
    const body = {
      title: typeof params.title === 'string' ? params.title : '',
      ...(typeof params.date === 'string' && params.date ? { date: params.date } : {}),
      ...(typeof params.note === 'string' && params.note ? { note: params.note } : {}),
    };
    const result = await addEventEverywhere({ state, config, timetree, body, now });
    if (!result.ok) return fail(result.message, { code: result.code || 'invalid_schedule', status: result.status || 400 });
    mascot.set(state, 'completed', result.message);
    return done(result.message, result.message, {
      route: 'schedule',
      event: result.item,
      timetree: result.timetree || null,
      ...(result.warning ? { warning: result.warning } : {}),
    });
  }

  /**
   * 시간 예약(루틴) — "매일 아침 7시 40분에 티비 켜줘 예약"처럼 말해 만들거나,
   * 목록을 보고 일시정지·삭제한다. 실제 실행은 서버 스케줄러가 이 executor로 한다.
   */
  async function routineCommand(action, params) {
    if (!routines) return fail('예약 기능이 아직 준비되지 않았어요.', { code: 'unavailable', status: 503 });
    const act = String(action || '').toLowerCase();

    if (act === 'add' || act === 'create') {
      const result = routines.add(params);
      if (!result.ok) return fail(result.message, { code: result.code || 'invalid_routine', status: result.status || 400 });
      const item = result.item;
      const message = `'${item.name}' 예약을 만들었어요. (${repeatText(item)})`;
      mascot.set(state, 'completed', message);
      return done(message, message, { route: 'routine', routine: item, routines: routines.list() });
    }

    if (act === 'list' || act === 'query') {
      const list = routines.list();
      const message = list.length
        ? `예약 ${list.length}개 — ${list.slice(0, 6).map((item) => `${item.name}(${item.repeatText}${item.enabled ? '' : ', 일시정지'})`).join(', ')}`
        : '아직 예약이 없어요.';
      mascot.set(state, 'completed', message);
      return done(message, message, { route: 'routine', routines: list }, { log: false });
    }

    const id = typeof params.id === 'string' ? params.id.trim() : '';
    if (!id) return fail('예약을 찾을 id가 필요해요.', { code: 'missing_id' });

    if (act === 'delete' || act === 'remove') {
      const result = routines.remove(id);
      if (!result.ok) return fail(result.message, { code: result.code || 'unknown_routine', status: result.status || 404 });
      mascot.set(state, 'completed', '예약을 지웠어요.');
      return done('예약을 지웠어요.', '예약을 지웠어요.', { route: 'routine', routines: routines.list() });
    }

    if (act === 'toggle' || act === 'pause' || act === 'resume') {
      const current = routines.list().find((item) => item.id === id);
      if (!current) return fail('그 예약을 찾지 못했어요.', { code: 'unknown_routine', status: 404 });
      const enabled = act === 'resume' ? true : act === 'pause' ? false : !current.enabled;
      const result = routines.update(id, { enabled });
      if (!result.ok) return fail(result.message, { code: result.code || 'invalid_routine', status: result.status || 400 });
      const message = enabled ? `'${result.item.name}' 예약을 다시 켰어요.` : `'${result.item.name}' 예약을 일시정지했어요.`;
      mascot.set(state, 'completed', message);
      return done(message, message, { route: 'routine', routine: result.item, routines: routines.list() });
    }

    return fail('예약은 추가·목록·켜기/끄기·삭제만 할 수 있어요.', { code: 'unsupported_action' });
  }

  async function norrCommand(params) {
    const body = typeof params.text === 'string' ? params.text.trim() : '';
    if (!body) return fail('노르 방에 보낼 내용이 없어요.', { code: 'empty_message' });
    const sent = await relay.postToRoom(body);
    const short = body.length > 60 ? `${body.slice(0, 60)}…` : body;
    if (sent.ok) {
      mascot.set(state, 'completed', '노르 방에 전달했어요!');
      return done(`노르 방에 전달했어요: ${short}`, '노르 방에 전달했어요.', { route: 'norr', posted: true });
    }
    if (sent.skipped) {
      mascot.set(state, 'completed', '노르 방이 아직 연결되지 않아 기록만 남겼어요.');
      return done(`노르 방이 아직 연결되지 않아 홈허브 기록에만 남겼어요: ${short}`, '노르 방이 아직 연결되지 않아 기록만 남겼어요.', {
        route: 'norr',
        posted: false,
      });
    }
    return fail(`노르 방에 전달하지 못했어요. (${sent.error || 'unknown'})`, { code: 'norr_failed', status: 502 });
  }

  async function execute(cmd) {
    const raw = cmd && typeof cmd === 'object' ? cmd : {};
    let route = String(raw.route || '').toLowerCase().trim();
    if (route === 'ringkong_relay') route = 'agent';
    let target = String(raw.target || '').trim();
    if (route === 'agent' && !target) target = normalizeAgentTarget(raw.agent);
    const action = String(raw.action || '').toLowerCase().trim();
    const params = cleanParams(raw.params);

    if (!VALID_ROUTES.has(route)) {
      return fail('route는 ha, thinq, thinqapp, homebrain, wol, webos, agent, scene, timer, system, norr, schedule, routine 중 하나여야 해요.', { code: 'unknown_route' });
    }
    // 씬은 target 없이 { route:'scene', scene:'living' } 또는 { route:'scene', params:{scene} } 둘 다 받는다.
    if (route === 'scene') {
      const sceneName = String(params.scene || raw.scene || action || '').toLowerCase().trim();
      return await sceneCommand(sceneName);
    }
    // 일정은 기기 이름이 없다 — target 없이 params(title·date)만 받는다.
    if (route === 'schedule') return await scheduleCommand(params);
    // 예약도 기기 이름 없이 params(route·target·action·time·type)만 받는다.
    if (route === 'routine') return await routineCommand(action, params);
    if (!target) return fail('target(기기 이름)이 필요해요.', { code: 'missing_target' });

    try {
      if (route === 'ha') return await haCommand(target, action, params);
      if (route === 'thinq') return await thinqCommand(target, action, params);
      if (route === 'thinqapp') return await appDeviceCommand(target, action, params);
      if (route === 'homebrain') return await homebrainCommand(target, action, params);
      if (route === 'wol') return await wolCommand(target, action, params);
      if (route === 'webos' || route === 'tv') return await tvCommand(target, action, params);
      if (route === 'agent') return await agentCommand(target, action, params);
      if (route === 'timer') return timerCommand(target, action, params);
      if (route === 'system') {
        // 시계 질문은 외부 호출 없이 바로 — 나머지 system은 날씨다.
        if (target === 'clock' || action === 'now' || action === 'today') return clockCommand(action);
        return await weatherCommand();
      }
      if (route === 'norr') return await norrCommand(params);
      return fail('처리할 수 없는 명령이에요.', { code: 'unknown_route' });
    } catch (error) {
      return fail(`명령을 처리하다 문제가 생겼어요. (${error?.message || 'unknown'})`, { code: 'internal', status: 500 });
    }
  }

  return { execute };
}
