/**
 * 아이패드 홈허브 80% 충전 컷 — 배터리 잔량을 받아 스마트 플러그를 끄고 켠다.
 *
 * 규칙(기본값, `IPAD_CHARGE_OFF_AT`·`IPAD_CHARGE_ON_AT`로 바꾼다):
 *   - 잔량이 **80% 이상**이면 플러그를 **끈다**(과충전·부풀음 방지. 아이패드를 세워 두는 대기 화면이라 밤새 꽂혀 있다).
 *   - 잔량이 **30% 이하**이면 플러그를 **다시 켠다**(꺼진 채 방전되지 않게).
 *   - 그 사이(30% < 잔량 < 80%)는 **그대로 둔다** — 선을 넘을 때만 움직이는 히스테리시스라
 *     경계에서 켜고 끄는 일이 반복되지 않는다.
 *
 * 기록: 배터리 보고 1건마다가 아니라 **플러그가 움직인 순간**(또는 움직이려다 실패한 순간)을
 * `auto`/`manual`로 남긴다. 어댑터가 없어 조작하지 못했으면 `ok:false`로 남기고 성공으로
 * 꾸미지 않는다 — 화면이 "껐어요"라고 거짓말하지 않게.
 *
 * 이 파일은 순수 계산 + 상태 관리만 한다. 실제 콘센트는 `lib/smartplug.mjs` 어댑터가 맡는다.
 */
import { iso } from './util.mjs';

export const CHARGE_OFF_DEFAULT = 80;
export const CHARGE_ON_DEFAULT = 30;
export const CHARGE_HISTORY_LIMIT = 100;
/** 같은 동작이 실패했을 때 다시 시도하기까지 쉬는 시간 — 보고가 1분마다 와도 큐가 쌓이지 않는다. */
export const RETRY_COOLDOWN_MS = 60_000;

/** 80 / '80' / '80%' / 80.4 → 0~100 정수. 범위 밖·숫자 아님은 null. */
export function normalizeLevel(value) {
  if (value === undefined || value === null || value === '') return null;
  const raw = typeof value === 'string' ? value.trim().replace(/%$/, '') : value;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  if (n < 0 || n > 100) return null;
  return Math.round(n);
}

function clampPercent(value, fallback) {
  const n = normalizeLevel(value);
  return n === null ? fallback : n;
}

function cleanEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const at = typeof entry.at === 'string' ? entry.at : null;
  if (!at) return null;
  return {
    at,
    level: normalizeLevel(entry.level),
    charging: typeof entry.charging === 'boolean' ? entry.charging : null,
    action: entry.action === 'manual' ? 'manual' : 'auto',
    kind: typeof entry.kind === 'string' ? entry.kind : 'rule',
    desired: entry.desired === 'on' || entry.desired === 'off' ? entry.desired : null,
    ok: Boolean(entry.ok),
    pending: Boolean(entry.pending),
    skipped: typeof entry.skipped === 'string' ? entry.skipped : null,
    code: typeof entry.code === 'string' ? entry.code : null,
    message: typeof entry.message === 'string' ? entry.message.slice(0, 300) : '',
    reason: typeof entry.reason === 'string' ? entry.reason.slice(0, 120) : '',
    plug: entry.plug === 'on' || entry.plug === 'off' ? entry.plug : null,
  };
}

/** 상태 파일에 담기는 충전 컷 기본값. 기준값(null)은 시작할 때 설정(env)에서 채운다. */
export function createDefaultCharge() {
  return {
    enabled: null,
    offAt: null,
    onAt: null,
    battery: { level: null, charging: null, source: '', at: null },
    plug: { on: null, at: null, source: 'unknown' },
    lastAttempt: { desired: null, at: null, ok: null, message: '' },
    history: [],
  };
}

/** 저장된 값을 읽어 모양을 맞춘다(깨졌으면 기본값). */
export function normalizeCharge(saved) {
  const base = createDefaultCharge();
  if (!saved || typeof saved !== 'object') return base;
  const out = { ...base };
  if (typeof saved.enabled === 'boolean') out.enabled = saved.enabled;
  out.offAt = normalizeLevel(saved.offAt);
  out.onAt = normalizeLevel(saved.onAt);
  if (saved.battery && typeof saved.battery === 'object') {
    out.battery = {
      level: normalizeLevel(saved.battery.level),
      charging: typeof saved.battery.charging === 'boolean' ? saved.battery.charging : null,
      source: typeof saved.battery.source === 'string' ? saved.battery.source.slice(0, 40) : '',
      at: typeof saved.battery.at === 'string' ? saved.battery.at : null,
    };
  }
  if (saved.plug && typeof saved.plug === 'object') {
    out.plug = {
      on: typeof saved.plug.on === 'boolean' ? saved.plug.on : null,
      at: typeof saved.plug.at === 'string' ? saved.plug.at : null,
      source: typeof saved.plug.source === 'string' ? saved.plug.source.slice(0, 40) : 'unknown',
    };
  }
  if (saved.lastAttempt && typeof saved.lastAttempt === 'object') {
    out.lastAttempt = {
      desired: saved.lastAttempt.desired === 'on' || saved.lastAttempt.desired === 'off' ? saved.lastAttempt.desired : null,
      at: typeof saved.lastAttempt.at === 'string' ? saved.lastAttempt.at : null,
      ok: typeof saved.lastAttempt.ok === 'boolean' ? saved.lastAttempt.ok : null,
      message: typeof saved.lastAttempt.message === 'string' ? saved.lastAttempt.message.slice(0, 200) : '',
    };
  }
  if (Array.isArray(saved.history)) {
    out.history = saved.history.map(cleanEntry).filter(Boolean).slice(0, CHARGE_HISTORY_LIMIT);
  }
  return out;
}

/**
 * 지금 잔량에서 플러그가 어디로 가야 하는가.
 * `on`/`off`, 그대로 두면 null. 플러그 상태를 모르면(null) 기준을 넘었을 때만 움직인다.
 */
export function decidePlug({ level, plugOn = null, offAt = CHARGE_OFF_DEFAULT, onAt = CHARGE_ON_DEFAULT } = {}) {
  const lv = normalizeLevel(level);
  if (lv === null) return null;
  if (lv >= offAt) return plugOn === false ? null : 'off';
  if (lv <= onAt) return plugOn === true ? null : 'on';
  return null;
}

export function createCharge({ state, config, now = () => Date.now(), plug = null, save = () => {} } = {}) {
  const settings = config?.charge || {};
  if (!state.charge || typeof state.charge !== 'object') state.charge = createDefaultCharge();
  const c = state.charge;

  // 상태 파일에 사용자가 바꾼 값이 있으면 그것을, 없으면 환경변수 기본값을 쓴다.
  if (c.enabled === null || c.enabled === undefined) c.enabled = settings.enabled !== false;
  c.offAt = clampPercent(c.offAt, clampPercent(settings.offAt, CHARGE_OFF_DEFAULT));
  c.onAt = clampPercent(c.onAt, clampPercent(settings.onAt, CHARGE_ON_DEFAULT));
  if (c.onAt >= c.offAt) c.onAt = Math.max(0, c.offAt - 10);

  function remember(entry) {
    c.history.unshift(entry);
    if (c.history.length > CHARGE_HISTORY_LIMIT) c.history.length = CHARGE_HISTORY_LIMIT;
  }

  function adapterStatus() {
    return plug ? plug.status() : { type: 'none', name: '아이패드 충전 플러그', configured: false, mode: 'off', label: '어댑터 없음' };
  }

  function ruleText() {
    return `배터리 ${c.offAt}% 이상이면 플러그 끄기 · ${c.onAt}% 이하이면 켜기`;
  }

  /** 화면이 카드에 쓰는 짧은 상태. */
  function summary() {
    return {
      ok: true,
      enabled: c.enabled,
      offAt: c.offAt,
      onAt: c.onAt,
      level: c.battery.level,
      charging: c.battery.charging,
      batteryAt: c.battery.at,
      plug: { ...c.plug },
      adapter: adapterStatus(),
      rule: ruleText(),
      updatedAt: c.battery.at,
    };
  }

  /** 제어판·설정 화면이 쓰는 전체 상태(최근 이력 20건). */
  function snapshot() {
    return { ...summary(), battery: { ...c.battery }, history: c.history.slice(0, 20) };
  }

  function history({ limit = 50 } = {}) {
    const n = Number(limit);
    const size = Number.isFinite(n) && n > 0 ? Math.min(CHARGE_HISTORY_LIMIT, Math.round(n)) : 50;
    return c.history.slice(0, size);
  }

  /**
   * 플러그를 실제로 움직이고 이력을 남긴다.
   * 어댑터가 없거나 실패하면 그대로 실패로 남긴다(성공으로 꾸미지 않는다).
   */
  async function apply(desired, { kind = 'rule', level = c.battery.level, reason = '' } = {}) {
    const on = desired === 'on';
    const t = now();
    const last = c.lastAttempt;
    const lastAt = last && last.at ? Date.parse(last.at) : NaN;
    // 자동 규칙만 쿨다운을 지킨다 — 사람이 직접 누른 수동 조작은 그대로 시도한다.
    if (kind !== 'manual' && last && last.ok !== true && last.desired === desired && !Number.isNaN(lastAt) && t - lastAt < RETRY_COOLDOWN_MS) {
      return {
        desired,
        ok: false,
        pending: false,
        skipped: 'cooldown',
        code: 'retry_cooldown',
        message: '방금 같은 시도를 했어요. 잠시 뒤 다시 해 볼게요.',
        at: iso(t),
        action: kind === 'manual' ? 'manual' : 'auto',
      };
    }

    let result;
    if (!plug) {
      result = { ok: false, skipped: true, code: 'plug_not_configured', message: '충전 플러그 어댑터가 없어요.' };
    } else {
      try {
        result = on ? await plug.powerOn() : await plug.powerOff();
      } catch (error) {
        result = { ok: false, code: 'plug_failed', message: `충전 플러그를 조작하지 못했어요. (${error?.message || 'unknown'})` };
      }
    }

    const ok = Boolean(result && result.ok);
    const pending = Boolean(result && result.pending);
    // 어댑터 없음·실패 이유는 문자열 코드로 통일한다(boolean true는 코드로 바꿔 남긴다).
    const skipped = result?.skipped ? (typeof result.skipped === 'string' ? result.skipped : result?.code || 'skipped') : null;
    c.lastAttempt = { desired, at: iso(t), ok: ok && !pending, message: String(result?.message || '').slice(0, 200) };
    // 폰이 아직 실행 전(pending)이면 상태를 확정하지 않는다.
    if (ok && !pending) c.plug = { on, at: iso(t), source: kind === 'manual' ? 'manual' : 'auto' };

    const entry = cleanEntry({
      at: iso(t),
      level,
      charging: c.battery.charging,
      action: kind === 'manual' ? 'manual' : 'auto',
      kind,
      desired,
      ok,
      pending,
      skipped,
      code: result?.code || null,
      message: result?.message || '',
      reason,
      plug: c.plug.on,
    });
    if (entry) remember(entry);
    return { ...entry, pending };
  }

  function outcomeText(entry) {
    const on = entry.desired === 'on';
    const what = on ? '충전 플러그를 켰어요' : '충전 플러그를 껐어요';
    const ask = on ? '충전 플러그를 켜 달라고 했어요' : '충전 플러그를 꺼 달라고 했어요';
    const failed = on ? '충전 플러그를 켜지 못했어요' : '충전 플러그를 끄지 못했어요';
    if (entry.ok && entry.pending) return `${ask}. 폰이 실행하면 알려 줄게요.`;
    if (entry.ok) return `${what}.`;
    if (entry.skipped === 'cooldown') return entry.message || '방금 같은 시도를 했어요.';
    return `${failed}.${entry.message ? ` ${entry.message}` : ''}`.trim();
  }

  /**
   * 배터리 보고 — 아이패드(단축어·화면)가 잔량을 보내면 규칙을 보고 플러그를 움직인다.
   * @param {{level?:number|string, percent?:number, battery?:number, value?:number, charging?:boolean, plugged?:boolean, source?:string}} body
   */
  async function report(body = {}) {
    const input = body && typeof body === 'object' ? body : {};
    const level = normalizeLevel(input.level ?? input.percent ?? input.battery ?? input.value);
    if (level === null) {
      return { ok: false, code: 'bad_level', status: 400, message: '배터리 잔량(level)은 0~100 사이 숫자여야 해요.' };
    }
    const chargingRaw = input.charging ?? input.isCharging ?? input.plugged;
    const charging = typeof chargingRaw === 'boolean' ? chargingRaw : null;
    const t = now();
    c.battery = {
      level,
      charging,
      source: String(input.source || 'shortcut').slice(0, 40),
      at: iso(t),
    };

    const actions = [];
    if (c.enabled) {
      const desired = decidePlug({ level, plugOn: c.plug.on, offAt: c.offAt, onAt: c.onAt });
      if (desired) {
        const reason = desired === 'off' ? `${level}% ≥ ${c.offAt}%` : `${level}% ≤ ${c.onAt}%`;
        actions.push(await apply(desired, { kind: 'rule', level, reason }));
      }
    }

    save();
    const moved = actions.find((entry) => entry.ok || entry.skipped !== 'cooldown');
    let message;
    if (!c.enabled) message = `배터리 ${level}% — 충전 컷이 꺼져 있어 그대로 둬요.`;
    else if (moved) message = `배터리 ${level}% — ${outcomeText(moved)}`;
    else message = `배터리 ${level}% — 지금은 그대로 둬요. (${ruleText()})`;

    return {
      ...summary(),
      level,
      charging,
      actions,
      moved: Boolean(moved),
      message,
    };
  }

  /**
   * 수동 조작·설정 변경.
   * `{ action: 'on' | 'off' | 'auto' | 'check' }`, `{ offAt, onAt }`, `{ enabled }` 를 함께 받는다.
   * 수동 조작은 이력에 `action: 'manual'`로 남는다.
   */
  async function control(body = {}) {
    const input = body && typeof body === 'object' ? body : {};
    const action = String(input.action || input.command || '').trim().toLowerCase();
    if (action && !['on', 'off', 'auto', 'check', 'status'].includes(action)) {
      return { ok: false, code: 'unknown_action', status: 400, message: '충전 컷은 on·off·auto(재확인) 중 하나예요.' };
    }

    let changed = false;
    if (input.offAt !== undefined || input.onAt !== undefined) {
      const offAt = input.offAt === undefined ? c.offAt : normalizeLevel(input.offAt);
      const onAt = input.onAt === undefined ? c.onAt : normalizeLevel(input.onAt);
      if (offAt === null || onAt === null) {
        return { ok: false, code: 'bad_threshold', status: 400, message: '끄는·켜는 기준은 0~100 사이 숫자여야 해요.' };
      }
      if (onAt >= offAt) {
        return { ok: false, code: 'bad_threshold', status: 400, message: `켜는 기준(${onAt}%)은 끄는 기준(${offAt}%)보다 낮아야 해요.` };
      }
      c.offAt = offAt;
      c.onAt = onAt;
      changed = true;
    }
    if (input.enabled !== undefined) {
      c.enabled = Boolean(input.enabled);
      changed = true;
    }

    if (action === 'status') {
      return { ...snapshot(), message: ruleText() };
    }

    if (action === 'on' || action === 'off') {
      const entry = await apply(action, { kind: 'manual', reason: String(input.reason || '수동 조작') });
      save();
      return {
        ...summary(),
        ok: true,
        action,
        result: entry,
        message: outcomeText(entry),
      };
    }

    if (action === 'auto' || action === 'check') {
      const desired = decidePlug({ level: c.battery.level, plugOn: c.plug.on, offAt: c.offAt, onAt: c.onAt });
      if (!desired) {
        save();
        return {
          ...summary(),
          ok: true,
          action: 'auto',
          result: null,
          message: c.battery.level === null
            ? '아직 배터리 잔량을 받지 못했어요.'
            : `배터리 ${c.battery.level}% — 지금은 그대로 둬요. (${ruleText()})`,
        };
      }
      const entry = await apply(desired, { kind: 'manual', reason: '수동 재확인' });
      save();
      return { ...summary(), ok: true, action: 'auto', result: entry, message: outcomeText(entry) };
    }

    save();
    return {
      ...summary(),
      ok: true,
      action: changed ? 'settings' : 'status',
      message: changed ? '충전 컷 설정을 바꿨어요.' : ruleText(),
    };
  }

  return { report, control, snapshot, summary, history, ruleText, decide: decidePlug, apply };
}
