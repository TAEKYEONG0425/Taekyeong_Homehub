/**
 * 링콩 릴레이 — 공식 API가 없는 앱(홈브레인·이마주·노크타운·현대차 블루링크)을
 * 공기계 링콩이 대신 조작하도록 명령을 큐에 넣는다.
 *
 * 두 경로를 함께 지원한다.
 *  A. NORR 방: `@링콩 [HOMEHUB_CMD] {json}` 게시, `[HOMEHUB_RES] {json}` 회신 파싱
 *  B. 전용 API: GET /api/relay/pending, POST /api/relay/result (HOMEHUB_RELAY_KEY로 검증)
 */
import { extractJsonObject, iso, text } from './util.mjs';
import { applyAgentState, applyAppState, applyVehicleState } from './devices.mjs';
import { isAppDevice } from './thinq-app.mjs';

const AGENT_IDS = new Set(['homebrain', 'imaju', 'nocktown']);

/**
 * 여러 번 눌러도 결과가 같은 동작. 아직 폰이 가져가지 않은 같은 명령은
 * 마지막 하나만 남긴다 — 릴레이가 느릴 때(폰이 꺼져 있거나 다른 일을 할 때)
 * 버튼을 여러 번 누르면 큐가 같은 일로 쌓여, 폰이 붙는 순간 켜고 끄는 일이
 * 우르르 몰리기 때문이다. 뜻이 달라지는 동작(`volume_step` 등)은 건드리지 않는다.
 */
const COALESCE_ACTIONS = new Set(['turn_on', 'turn_off', 'volume_set', 'volume_mute']);

function publicCommand(cmd) {
  return {
    id: cmd.id,
    route: cmd.route,
    target: cmd.target,
    action: cmd.action,
    params: cmd.params,
    created_at: cmd.createdAt,
    createdAt: cmd.createdAt,
  };
}

export function createRelay({ state, config, now = Date.now, mascot, office, save = () => {} } = {}) {
  const norrEnabled = Boolean(config.norr.url && config.norr.room && config.norr.key);

  function nextId() {
    state.relay.seq = (Number(state.relay.seq) || 0) + 1;
    return `cmd_${String(state.relay.seq).padStart(3, '0')}`;
  }

  function remember(result) {
    state.relay.results.unshift(result);
    if (state.relay.results.length > 50) state.relay.results.length = 50;
  }

  /** 아직 건네지 않은(=deliveredAt 없는) 같은 기기·같은 동작 중 마지막 것만 남긴다. */
  function coalesce() {
    const keep = [];
    const seen = new Set();
    for (let i = state.relay.pending.length - 1; i >= 0; i -= 1) {
      const cmd = state.relay.pending[i];
      const key = `${cmd.target}|${cmd.action}`;
      if (COALESCE_ACTIONS.has(cmd.action) && !cmd.deliveredAt && seen.has(key)) continue;
      seen.add(key);
      keep.push(cmd);
    }
    keep.reverse();
    state.relay.pending = keep;
  }

  /** 오래 걸린 명령은 만료 처리해 큐가 계속 쌓이지 않게 한다. */
  function prune() {
    const cutoff = now() - config.relayTtlMs;
    const keep = [];
    for (const cmd of state.relay.pending) {
      const created = Date.parse(cmd.createdAt || '');
      if (!Number.isNaN(created) && created < cutoff) {
        remember({ id: cmd.id, ok: false, message: '링콩 응답이 없어 만료됐어요.', at: iso(now()) });
      } else {
        keep.push(cmd);
      }
    }
    state.relay.pending = keep;
    coalesce();
  }

  function enqueue({ route = 'agent', target, action, params = {}, source = 'homehub' }) {
    prune();
    const command = {
      id: nextId(),
      route,
      target,
      action,
      params: params && typeof params === 'object' ? params : {},
      createdAt: iso(now()),
      status: 'pending',
      attempts: 0,
      deliveredAt: null,
      norrPostedAt: null,
      source,
    };
    state.relay.pending.push(command);
    if (state.relay.pending.length > 100) state.relay.pending.splice(0, state.relay.pending.length - 100);
    return command;
  }

  function get(id) {
    return state.relay.pending.find((cmd) => cmd.id === id) || null;
  }

  /** 링콩이 가져갈 명령. peek=true면 전달 표시를 남기지 않는다. */
  function pending({ peek = false } = {}) {
    prune();
    const t = now();
    const list = state.relay.pending.filter((cmd) => {
      if (cmd.status !== 'delivered') return true;
      const at = Date.parse(cmd.deliveredAt || '');
      return Number.isNaN(at) || t - at < 120_000;
    });
    if (!peek) {
      for (const cmd of list) {
        cmd.status = 'delivered';
        cmd.deliveredAt = iso(t);
        cmd.attempts = (Number(cmd.attempts) || 0) + 1;
      }
    }
    return list.map(publicCommand);
  }

  /** 링콩의 실행 결과. state가 오면 기기 상태에 반영한다. */
  function complete({ id, ok = false, message = '', state: resultState = null } = {}) {
    prune();
    const idx = state.relay.pending.findIndex((cmd) => cmd.id === id);
    if (idx < 0) return { ok: false, code: 'unknown_command', id };
    const [command] = state.relay.pending.splice(idx, 1);
    const cleanMessage = typeof message === 'string' ? message.slice(0, 500) : '';
    const result = { id: command.id, ok: Boolean(ok), message: cleanMessage, at: iso(now()) };
    remember(result);

    if (ok) {
      if (command.target === 'vehicle.primary') {
        applyVehicleState(state, command.action, command.params, resultState, now());
      } else if (isAppDevice(command.target)) {
        // TV·조명·난방·환기·가스밸브 — ThinQ 공식 API에 없어 링콩이 LG ThinQ 앱에서
        // 누른다. 폰이 상태를 돌려주지 않으므로 성공한 동작으로만 추정해 반영한다.
        applyAppState(state, command.target, command.action, command.params, resultState);
      } else if (AGENT_IDS.has(command.target)) {
        applyAgentState(state, command.target, resultState, now());
      }
      office?.add(cleanMessage ? `[링콩] ${cleanMessage}` : `[링] ${command.target} 처리 완료`);
      mascot?.set(state, 'completed', cleanMessage || undefined);
    } else {
      office?.add(cleanMessage ? `[링콩·실패] ${cleanMessage}` : `[링콩·실패] ${command.target} 처리 실패`);
      mascot?.set(state, 'error', cleanMessage || undefined);
    }
    save();
    return { ok: true, command, result };
  }

  /** NORR 방에 명령을 올린다. 실패해도 큐에는 남아 있으므로 치명적이지 않다. */
  async function publish(command) {
    if (!norrEnabled) return { ok: false, skipped: true };
    const payload = {
      id: command.id,
      route: command.route,
      target: command.target,
      action: command.action,
      params: command.params,
    };
    const body = `@링콩 [HOMEHUB_CMD] ${JSON.stringify(payload)}`;
    const sent = await office.post(body);
    if (sent.ok) {
      command.norrPostedAt = iso(now());
      save();
      return { ok: true };
    }
    return { ok: false, error: sent.error || 'norr post failed' };
  }

  /** NORR 방 글에서 `[HOMEHUB_RES] {json}`을 찾아 결과로 반영한다. */
  function handleIncoming(raw) {
    const rawText = typeof raw === 'string' ? raw : '';
    const marker = '[HOMEHUB_RES]';
    const idx = rawText.indexOf(marker);
    if (idx < 0) return { ok: false, ignored: true, reason: 'no_result_marker' };
    const payload = extractJsonObject(rawText.slice(idx + marker.length));
    if (!payload || typeof payload.id !== 'string') {
      return { ok: false, code: 'bad_payload', message: '결과 형식을 읽지 못했어요.' };
    }
    return complete({
      id: payload.id,
      ok: payload.ok,
      message: typeof payload.message === 'string' ? payload.message : '',
      state: payload.state && typeof payload.state === 'object' ? payload.state : null,
    });
  }

  async function postToRoom(message) {
    const clean = text(message);
    if (!clean) return { ok: false, skipped: true, reason: 'empty' };
    if (!norrEnabled) return { ok: false, skipped: true, reason: 'not_configured' };
    return office.post(clean);
  }

  function pendingCount() {
    prune();
    return state.relay.pending.length;
  }

  return {
    norrEnabled,
    enqueue,
    get,
    pending,
    complete,
    publish,
    handleIncoming,
    postToRoom,
    pendingCount,
    prune,
  };
}
