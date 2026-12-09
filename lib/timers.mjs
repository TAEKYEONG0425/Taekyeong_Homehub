/**
 * 아기 육아 타이머 — 수유·수면·기저귀·목욕·이유식.
 *
 * 상태는 state.timers 안에 있고, 모든 함수는 그 객체를 직접 고친다.
 * 저장(JSON 파일)은 store가 맡고, 여기서는 시간 계산과 기록만 한다.
 * '지금'은 항상 인자로 받아 테스트에서 가짜 시계를 쓸 수 있게 했다.
 */
import { iso } from './util.mjs';

export const TIMER_DEFS = [
  { id: 'feeding', label: '수유·분유', short: '수유', icon: '🍼', intervalMinutes: 180 },
  { id: 'sleep', label: '수면·낮잠', short: '수면', icon: '😴', intervalMinutes: 150 },
  { id: 'diaper', label: '기저귀', short: '기저귀', icon: '🧷', intervalMinutes: 120 },
  { id: 'bath', label: '목욕', short: '목욕', icon: '🛁', intervalMinutes: 1440 },
  { id: 'solid', label: '이유식·유축', short: '이유식', icon: '🥣', intervalMinutes: 240 },
];

export const TIMER_IDS = TIMER_DEFS.map((t) => t.id);
const MAX_HISTORY = 30;
const MINUTE = 60_000;

/** 기본 타이머 상태(저장된 값이 없을 때). */
export function createDefaultTimers(intervals = {}) {
  const timers = {};
  for (const def of TIMER_DEFS) {
    const custom = Number(intervals?.[def.id]);
    timers[def.id] = {
      ...def,
      intervalMinutes: Number.isFinite(custom) && custom > 0 ? Math.round(custom) : def.intervalMinutes,
      running: false,
      startedAt: null,
      elapsedMs: 0,
      lastRecordedAt: null,
      history: [],
    };
  }
  return timers;
}

function amountOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function sanitizeHistoryEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  return {
    kind: typeof entry.kind === 'string' ? entry.kind : 'log',
    at: typeof entry.at === 'string' ? entry.at : iso(),
    durationMs: Number.isFinite(Number(entry.durationMs)) ? Math.max(0, Number(entry.durationMs)) : null,
    note: typeof entry.note === 'string' && entry.note.trim() ? entry.note.trim().slice(0, 200) : null,
    amountMl: amountOrNull(entry.amountMl),
  };
}

/** 저장 파일에서 읽은 타이머를 현재 정의에 맞춰 살린다(정의가 바뀌어도 안전). */
export function normalizeTimers(saved, intervals = {}) {
  const timers = createDefaultTimers(intervals);
  if (!saved || typeof saved !== 'object') return timers;
  for (const id of TIMER_IDS) {
    const item = saved[id];
    if (!item || typeof item !== 'object') continue;
    const timer = timers[id];
    timer.running = Boolean(item.running) && typeof item.startedAt === 'string';
    timer.startedAt = timer.running ? item.startedAt : null;
    const elapsed = Number(item.elapsedMs);
    timer.elapsedMs = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
    timer.lastRecordedAt = typeof item.lastRecordedAt === 'string' ? item.lastRecordedAt : null;
    timer.history = Array.isArray(item.history)
      ? item.history.map(sanitizeHistoryEntry).filter(Boolean).slice(-MAX_HISTORY)
      : [];
  }
  return timers;
}

function getTimer(state, id) {
  return state?.timers?.[id] || null;
}

function pushHistory(timer, entry) {
  timer.history.push(entry);
  if (timer.history.length > MAX_HISTORY) timer.history.splice(0, timer.history.length - MAX_HISTORY);
}

/** 지금까지 흐른 시간(ms). 돌아가는 중이면 시작 시각부터 더한다. */
export function elapsedOf(timer, now = Date.now()) {
  const base = Number(timer?.elapsedMs) || 0;
  if (!timer?.running || !timer.startedAt) return Math.max(0, base);
  const started = Date.parse(timer.startedAt);
  if (Number.isNaN(started)) return Math.max(0, base);
  return Math.max(0, base + Math.max(0, now - started));
}

/** 다음 예정 시각(ms). 마지막 기록(없으면 시작) + 간격. */
export function nextDueOf(timer, now = Date.now()) {
  if (!timer) return null;
  const baseIso = timer.lastRecordedAt || (timer.running ? timer.startedAt : null);
  if (!baseIso) return null;
  const base = Date.parse(baseIso);
  if (Number.isNaN(base)) return null;
  const interval = Number(timer.intervalMinutes) > 0 ? Number(timer.intervalMinutes) : 0;
  if (!interval) return null;
  return base + interval * MINUTE;
}

/** 응답용 한 개 스냅샷. 저장하지 않는 계산값(elapsedMs, nextDueAt, dueInMs)을 붙인다. */
export function snapshotTimer(timer, now = Date.now()) {
  const elapsedMs = elapsedOf(timer, now);
  const nextDue = nextDueOf(timer, now);
  return {
    id: timer.id,
    label: timer.label,
    short: timer.short,
    icon: timer.icon,
    intervalMinutes: timer.intervalMinutes,
    running: Boolean(timer.running),
    startedAt: timer.startedAt || null,
    elapsedMs,
    lastRecordedAt: timer.lastRecordedAt || null,
    nextDueAt: nextDue === null ? null : iso(nextDue),
    dueInMs: nextDue === null ? null : nextDue - now,
    status: timer.running ? 'running' : elapsedMs > 0 ? 'paused' : 'idle',
    history: timer.history.slice(-10).map((h) => ({ ...h })),
  };
}

export function snapshotTimers(state, now = Date.now()) {
  const list = TIMER_IDS.map((id) => snapshotTimer(state.timers[id], now));
  const byId = Object.fromEntries(list.map((t) => [t.id, t]));
  return { list, byId };
}

function result(ok, timer, message, extra = {}) {
  return {
    ok,
    id: timer?.id ?? extra.id ?? null,
    message,
    timer: timer ? snapshotTimer(timer) : null,
    ...extra,
  };
}

/** 시작 또는 재개. 이미 돌고 있으면 그대로 둔다. */
export function startTimer(state, id, { at = Date.now(), note = null } = {}) {
  const timer = getTimer(state, id);
  if (!timer) return { ok: false, code: 'unknown_timer', id, message: '그런 타이머는 없어요.' };
  if (timer.running) {
    return { ok: true, already: true, id, message: `${timer.label} 타이머는 이미 돌고 있어요.`, timer: snapshotTimer(timer, at) };
  }
  timer.running = true;
  timer.startedAt = iso(at);
  pushHistory(timer, { kind: 'start', at: iso(at), durationMs: null, note: note || null, amountMl: null });
  return { ok: true, already: false, id, message: `${timer.label} 타이머를 시작했어요.`, timer: snapshotTimer(timer, at) };
}

/** 일시정지. 흐른 시간은 elapsedMs에 쌓인다. */
export function pauseTimer(state, id, { at = Date.now() } = {}) {
  const timer = getTimer(state, id);
  if (!timer) return { ok: false, code: 'unknown_timer', id, message: '그런 타이머는 없어요.' };
  if (!timer.running) {
    return { ok: true, already: true, id, message: `${timer.label} 타이머는 이미 멈춰 있어요.`, timer: snapshotTimer(timer, at) };
  }
  const duration = elapsedOf(timer, at);
  timer.elapsedMs = duration;
  timer.running = false;
  timer.startedAt = null;
  pushHistory(timer, { kind: 'pause', at: iso(at), durationMs: duration, note: null, amountMl: null });
  return { ok: true, already: false, id, message: `${timer.label} 타이머를 잠깐 멈췄어요.`, timer: snapshotTimer(timer, at) };
}

/**
 * 리셋. record=true면 지금까지의 시간을 기록으로 남기고 다음 예정 시각을 다시 잡는다.
 */
export function resetTimer(state, id, { at = Date.now(), record = false, note = null, amountMl = null } = {}) {
  const timer = getTimer(state, id);
  if (!timer) return { ok: false, code: 'unknown_timer', id, message: '그런 타이머는 없어요.' };
  const duration = elapsedOf(timer, at);
  if (record) {
    pushHistory(timer, {
      kind: 'record',
      at: iso(at),
      durationMs: duration,
      note: note || null,
      amountMl: amountOrNull(amountMl),
    });
    timer.lastRecordedAt = iso(at);
  }
  timer.running = false;
  timer.startedAt = null;
  timer.elapsedMs = 0;
  return {
    ok: true,
    id,
    message: record ? `${timer.label} 기록을 남기고 타이머를 리셋했어요.` : `${timer.label} 타이머를 리셋했어요.`,
    timer: snapshotTimer(timer, at),
  };
}

/** 한 번 기록(기저귀 교체, 분유량 등). 돌고 있던 타이머는 그 시점에 마감한다. */
export function logTimer(state, id, { at = Date.now(), note = null, amountMl = null } = {}) {
  const timer = getTimer(state, id);
  if (!timer) return { ok: false, code: 'unknown_timer', id, message: '그런 타이머는 없어요.' };
  const duration = elapsedOf(timer, at);
  timer.running = false;
  timer.startedAt = null;
  timer.elapsedMs = 0;
  timer.lastRecordedAt = iso(at);
  pushHistory(timer, {
    kind: 'log',
    at: iso(at),
    durationMs: duration > 0 ? duration : null,
    note: note || null,
    amountMl: amountOrNull(amountMl),
  });
  const amount = amountOrNull(amountMl);
  const amountText = amount === null ? '' : ` ${amount}ml`;
  return { ok: true, id, message: `${timer.label}${amountText} 기록을 남겼어요.`, timer: snapshotTimer(timer, at) };
}

function alertCopy(timer, level, minutes) {
  if (level === 'soon') {
    return {
      message: `${timer.label} 시간이 ${minutes}분 남았어요.`,
      speech: `곧 ${timer.short} 시간이에요. ${minutes}분 남았어요.`,
      mascot: `${timer.short} 시간이 곧 와요! ${minutes}분 남았어 ${timer.icon}`,
    };
  }
  if (level === 'due') {
    return {
      message: `${timer.label} 시간이 됐어요.`,
      speech: `${timer.short} 시간이 됐어요!`,
      mascot: `${timer.short} 시간이야! 지금 챙겨 줄까? ${timer.icon}`,
    };
  }
  return {
    message: `${timer.label} 시간이 ${minutes}분 지났어요.`,
    speech: `${timer.short} 시간이 ${minutes}분 지났어요.`,
    mascot: `${timer.short} 시간이 ${minutes}분 지났어. 괜찮아? ${timer.icon}`,
  };
}

const LEVEL_ORDER = { overdue: 0, due: 1, soon: 2 };

/**
 * 다음 예정 시각이 임박했거나 지난 타이머 알림.
 * level: soon(soonMinutes 이내) / due(막 도착) / overdue(5분 넘게 지남)
 */
export function buildAlerts(state, { now = Date.now(), soonMinutes = 15 } = {}) {
  const soonMs = Math.max(1, Number(soonMinutes) || 15) * MINUTE;
  const alerts = [];
  for (const id of TIMER_IDS) {
    const timer = state.timers[id];
    const next = nextDueOf(timer, now);
    if (next === null) continue;
    const remain = next - now;
    let level = null;
    if (remain <= -5 * MINUTE) level = 'overdue';
    else if (remain <= 0) level = 'due';
    else if (remain <= soonMs) level = 'soon';
    if (!level) continue;
    const minutes = level === 'overdue' ? Math.max(1, Math.floor(-remain / MINUTE)) : Math.max(1, Math.ceil(remain / MINUTE));
    const copy = alertCopy(timer, level, minutes);
    alerts.push({
      id,
      label: timer.label,
      icon: timer.icon,
      level,
      minutes: level === 'overdue' ? -minutes : minutes,
      nextDueAt: iso(next),
      lastRecordedAt: timer.lastRecordedAt,
      message: copy.message,
      speech: copy.speech,
      mascot: copy.mascot,
      mascotSituation: `timer_${level}`,
    });
  }
  alerts.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || a.minutes - b.minutes);
  return { alerts, count: alerts.length, generatedAt: iso(now) };
}

/** 타이머가 아직 아무 기록도 없을 때 안내 문구. */
export function summarySpeech(list, now = Date.now()) {
  const running = list.filter((t) => t.running);
  const parts = [];
  for (const t of running) {
    const minutes = Math.floor(t.elapsedMs / MINUTE);
    parts.push(`${t.short} 타이머는 ${minutes}분째 돌아가고 있어요`);
  }
  if (!parts.length) {
    const recent = list
      .filter((t) => t.lastRecordedAt)
      .sort((a, b) => Date.parse(b.lastRecordedAt) - Date.parse(a.lastRecordedAt))[0];
    if (!recent) return '지금 돌아가는 타이머는 없어요.';
    const minutes = Math.max(0, Math.floor((now - Date.parse(recent.lastRecordedAt)) / MINUTE));
    return `지금 돌아가는 타이머는 없어요. 마지막 기록은 ${recent.label} ${minutes}분 전이에요.`;
  }
  return `${parts.join('. ')}.`;
}
