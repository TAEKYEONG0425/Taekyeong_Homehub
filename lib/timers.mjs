/**
 * 아기 육아 타이머 — 신생아 집에서 가장 자주 누르는 다섯 가지 프리셋.
 *
 * 순서도 실제 사용 빈도순이다: 수유 → 수면 → 기저귀 → 유축·이유식 → 목욕.
 * - id는 예전 그대로(feeding·sleep·diaper·solid·bath)라 저장된 기록·API 호출이 그대로 살아난다.
 * - 'solid'는 원래 '이유식·유축'이었고, 신생아 때는 유축이 먼저라 짧은 이름을 '유축'으로 바꿨다.
 * - amounts는 기록 시트의 분량(ml) 칩 — lib/app.mjs(/api/config)도 이 값을 그대로 준다.
 *
 * 상태는 state.timers 안에 있고, 모든 함수는 그 객체를 직접 고친다.
 * 저장(JSON 파일)은 store가 맡고, 여기서는 시간 계산과 기록만 한다.
 * '지금'은 항상 인자로 받아 테스트에서 가짜 시계를 쓸 수 있게 했다.
 */
import { iso } from './util.mjs';

export const TIMER_DEFS = [
  { id: 'feeding', label: '수유', short: '수유', icon: '🍼', intervalMinutes: 180, amounts: [40, 60, 80, 100, 120, 160] },
  { id: 'sleep', label: '수면', short: '수면', icon: '😴', intervalMinutes: 150 },
  { id: 'diaper', label: '기저귀', short: '기저귀', icon: '🧷', intervalMinutes: 120 },
  { id: 'solid', label: '유축·이유식', short: '유축', icon: '🥛', intervalMinutes: 180, amounts: [30, 50, 80, 100, 120] },
  { id: 'bath', label: '목욕', short: '목욕', icon: '🛁', intervalMinutes: 1440 },
];

export const TIMER_IDS = TIMER_DEFS.map((t) => t.id);
const MAX_HISTORY = 30;
const MINUTE = 60_000;

/** 수유 방식·방향·기저귀 구분 — 음성·화면에서 들어오는 값은 이 목록만 받는다. */
export const FEED_MODES = ['breast', 'formula', 'pumped'];
export const FEED_SIDES = ['left', 'right'];
export const DIAPER_KINDS = ['pee', 'poop', 'both'];
const MAX_BACKDATE_MINUTES = 720;

function oneOf(value, list) {
  return typeof value === 'string' && list.includes(value) ? value : null;
}

/** 과거 시점 보정(분). 0~720분 밖이거나 숫자가 아니면 0. */
export function backdateOf(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.round(n), MAX_BACKDATE_MINUTES);
}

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
      undo: null,
    };
  }
  return timers;
}

function amountOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** 메모는 앞뒤 공백을 지우고 200자로 자른다(화면·저장 모두 같은 규칙). */
function noteOrNull(value) {
  const text = typeof value === 'string' ? value.trim().slice(0, 200) : '';
  return text || null;
}

function sanitizeHistoryEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  return {
    kind: typeof entry.kind === 'string' ? entry.kind : 'log',
    at: typeof entry.at === 'string' ? entry.at : iso(),
    durationMs: Number.isFinite(Number(entry.durationMs)) ? Math.max(0, Number(entry.durationMs)) : null,
    note: typeof entry.note === 'string' && entry.note.trim() ? entry.note.trim().slice(0, 200) : null,
    amountMl: amountOrNull(entry.amountMl),
    mode: oneOf(entry.mode, FEED_MODES),
    side: oneOf(entry.side, FEED_SIDES),
    diaper: oneOf(entry.diaper, DIAPER_KINDS),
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
    // 되돌리기는 그 세션 안에서만 — 파일에서 되살릴 때는 비운다.
    timer.undo = null;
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
    undoable: Boolean(timer.undo),
    undoAction: timer.undo?.action || null,
    undoAt: timer.undo?.at || null,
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

/**
 * 되돌리기 한 단계 — 바꾸기 직전 상태를 타이머에 남긴다.
 * historyLength로 방금 push한 항목까지 잘라 낸다.
 */
function pushUndo(timer, action, at) {
  timer.undo = {
    action,
    at: iso(at),
    prev: {
      running: Boolean(timer.running),
      startedAt: timer.startedAt || null,
      elapsedMs: Math.max(0, Number(timer.elapsedMs) || 0),
      lastRecordedAt: timer.lastRecordedAt || null,
    },
    historyLength: timer.history.length,
  };
}

const UNDO_MESSAGE = {
  start: (label) => `${label} 시작을 되돌렸어요.`,
  pause: (label) => `${label} 일시정지를 되돌렸어요.`,
  reset: (label) => `${label} 리셋을 되돌렸어요.`,
  log: (label) => `${label} 방금 기록을 취소했어요.`,
  backdate: (label) => `${label} 시간 보정을 되돌렸어요.`,
};

/**
 * 시작 또는 재개. 이미 돌고 있으면 그대로 둔다.
 * backdateMinutes를 주면 그만큼 전부터 시작한 것으로 잡는다("5분 전부터 시작").
 */
export function startTimer(state, id, { at = Date.now(), note = null, backdateMinutes = 0 } = {}) {
  const timer = getTimer(state, id);
  if (!timer) return { ok: false, code: 'unknown_timer', id, message: '그런 타이머는 없어요.' };
  if (timer.running) {
    return { ok: true, already: true, id, message: `${timer.label} 타이머는 이미 돌고 있어요.`, timer: snapshotTimer(timer, at) };
  }
  const back = backdateOf(backdateMinutes);
  pushUndo(timer, 'start', at);
  timer.running = true;
  timer.startedAt = iso(at - back * MINUTE);
  pushHistory(timer, { kind: 'start', at: iso(at), durationMs: null, note: noteOrNull(note), amountMl: null });
  const message = back
    ? `${timer.label} 타이머를 ${back}분 전부터 시작했어요.`
    : `${timer.label} 타이머를 시작했어요.`;
  return { ok: true, already: false, id, message, backdateMinutes: back, timer: snapshotTimer(timer, at) };
}

/** 일시정지. 흐른 시간은 elapsedMs에 쌓인다. */
export function pauseTimer(state, id, { at = Date.now() } = {}) {
  const timer = getTimer(state, id);
  if (!timer) return { ok: false, code: 'unknown_timer', id, message: '그런 타이머는 없어요.' };
  if (!timer.running) {
    return { ok: true, already: true, id, message: `${timer.label} 타이머는 이미 멈춰 있어요.`, timer: snapshotTimer(timer, at) };
  }
  const duration = elapsedOf(timer, at);
  pushUndo(timer, 'pause', at);
  timer.elapsedMs = duration;
  timer.running = false;
  timer.startedAt = null;
  pushHistory(timer, { kind: 'pause', at: iso(at), durationMs: duration, note: null, amountMl: null });
  return { ok: true, already: false, id, message: `${timer.label} 타이머를 잠깐 멈췄어요.`, timer: snapshotTimer(timer, at) };
}

/**
 * 리셋 — 타이머를 처음 상태(0:00 · 정지)로 되돌린다.
 *
 * record=true면 지금까지의 시간을 기록으로 남기고 다음 예정 시각을 다시 잡는다.
 * record=false(기본)면 지난 기록 시각(lastRecordedAt)까지 지운다. 그래야 리셋 직후
 * `lastRecordedAt + 간격`으로 다시 계산되는 다음 예정·초과 알림이 되살아나지 않는다.
 * (예전에는 lastRecordedAt을 남겨 두어 리셋해도 '20분 지남' 초과 알림이 계속 떴다.)
 * 남긴 history는 오늘 요약·타임라인이 계속 쓰므로 지우지 않고, 되돌리기(undo)로 복구한다.
 */
export function resetTimer(state, id, { at = Date.now(), record = false, note = null, amountMl = null } = {}) {
  const timer = getTimer(state, id);
  if (!timer) return { ok: false, code: 'unknown_timer', id, message: '그런 타이머는 없어요.' };
  const duration = elapsedOf(timer, at);
  const hadSchedule = Boolean(timer.lastRecordedAt || timer.startedAt || timer.elapsedMs);
  pushUndo(timer, 'reset', at);
  if (record) {
    pushHistory(timer, {
      kind: 'record',
      at: iso(at),
      durationMs: duration,
      note: noteOrNull(note),
      amountMl: amountOrNull(amountMl),
    });
    timer.lastRecordedAt = iso(at);
  } else {
    timer.lastRecordedAt = null;
  }
  timer.running = false;
  timer.startedAt = null;
  timer.elapsedMs = 0;
  const message = record
    ? `${timer.label} 기록을 남기고 타이머를 리셋했어요.`
    : hadSchedule
      ? `${timer.label} 타이머를 처음 상태로 리셋했어요. 다음 알림도 지웠어요.`
      : `${timer.label} 타이머는 이미 0:00이에요.`;
  return {
    ok: true,
    id,
    clearedSchedule: !record,
    message,
    timer: snapshotTimer(timer, at),
  };
}

/**
 * 한 번 기록(기저귀 교체, 분유량 등). 돌고 있던 타이머는 그 시점에 마감한다.
 * backdateMinutes를 주면 그만큼 전 시각의 기록으로 남긴다("10분 전부터 잤어").
 */
export function logTimer(state, id, { at = Date.now(), note = null, amountMl = null, mode = null, side = null, diaper = null, backdateMinutes = 0, durationMinutes = null } = {}) {
  const timer = getTimer(state, id);
  if (!timer) return { ok: false, code: 'unknown_timer', id, message: '그런 타이머는 없어요.' };
  const back = backdateOf(backdateMinutes);
  const loggedAt = at - back * MINUTE;
  const elapsed = elapsedOf(timer, loggedAt);
  const givenMinutes = Math.min(1440, backdateOf(durationMinutes) || 0);
  const duration = givenMinutes > 0 ? givenMinutes * MINUTE : elapsed;
  pushUndo(timer, 'log', at);
  timer.running = false;
  timer.startedAt = null;
  timer.elapsedMs = 0;
  timer.lastRecordedAt = iso(loggedAt);
  pushHistory(timer, {
    kind: 'log',
    at: iso(loggedAt),
    durationMs: duration > 0 ? duration : null,
    note: noteOrNull(note),
    amountMl: amountOrNull(amountMl),
    mode: oneOf(mode, FEED_MODES),
    side: oneOf(side, FEED_SIDES),
    diaper: oneOf(diaper, DIAPER_KINDS),
  });
  const amount = amountOrNull(amountMl);
  const amountText = amount === null ? '' : ` ${amount}ml`;
  const feedMode = oneOf(mode, FEED_MODES);
  const feedSide = oneOf(side, FEED_SIDES);
  const modeText = feedMode === 'breast'
    ? (feedSide === 'left' ? ' 모유 왼쪽' : feedSide === 'right' ? ' 모유 오른쪽' : ' 모유')
    : feedMode === 'formula' ? ' 분유' : feedMode === 'pumped' ? ' 유축' : '';
  const diaperText = oneOf(diaper, DIAPER_KINDS) === 'pee' ? ' 소변' : oneOf(diaper, DIAPER_KINDS) === 'poop' ? ' 대변' : oneOf(diaper, DIAPER_KINDS) === 'both' ? ' 소변·대변' : '';
  const when = back ? ` (${back}분 전 기록)` : '';
  return {
    ok: true,
    id,
    backdateMinutes: back,
    durationMinutes: givenMinutes || null,
    message: `${timer.label}${amountText || modeText}${diaperText} 기록을 남겼어요.${when}`,
    timer: snapshotTimer(timer, at),
  };
}

/** 돌고 있는 타이머의 시작 시각을 뒤로 당긴다("5분 전부터" 원터치 보정). */
export function backdateTimer(state, id, { at = Date.now(), minutes = 5 } = {}) {
  const timer = getTimer(state, id);
  if (!timer) return { ok: false, code: 'unknown_timer', id, message: '그런 타이머는 없어요.' };
  if (!timer.running || !timer.startedAt) {
    return { ok: false, code: 'not_running', id, message: `${timer.label} 타이머가 돌고 있지 않아요.` };
  }
  const back = backdateOf(minutes) || 5;
  const started = Date.parse(timer.startedAt);
  pushUndo(timer, 'backdate', at);
  timer.startedAt = iso(started - back * MINUTE);
  pushHistory(timer, { kind: 'backdate', at: iso(at), durationMs: null, note: `${back}분`, amountMl: null });
  return { ok: true, id, backdateMinutes: back, message: `${timer.label} 시작을 ${back}분 앞당겼어요.`, timer: snapshotTimer(timer, at) };
}

/** 방금 한 기록 한 번을 되돌린다. 되돌릴 것이 없으면 ok:false. */
export function undoTimer(state, id, { at = Date.now() } = {}) {
  const timer = getTimer(state, id);
  if (!timer) return { ok: false, code: 'unknown_timer', id, message: '그런 타이머는 없어요.' };
  const undo = timer.undo;
  if (!undo || typeof undo !== 'object') {
    return { ok: false, code: 'nothing_to_undo', id, message: `${timer.label} 되돌릴 기록이 없어요.` };
  }
  timer.running = Boolean(undo.prev?.running);
  timer.startedAt = undo.prev?.startedAt || null;
  timer.elapsedMs = Math.max(0, Number(undo.prev?.elapsedMs) || 0);
  timer.lastRecordedAt = undo.prev?.lastRecordedAt || null;
  if (Number.isInteger(undo.historyLength)) {
    timer.history.length = Math.min(timer.history.length, Math.max(0, undo.historyLength));
  }
  timer.undo = null;
  const copy = UNDO_MESSAGE[undo.action] || ((label) => `${label} 방금 기록을 되돌렸어요.`);
  return { ok: true, id, undoAction: undo.action || null, message: copy(timer.label), timer: snapshotTimer(timer, at) };
}

/** 가장 최근에 한 기록 한 번을 되돌린다(타이머를 고르지 않았을 때). */
export function undoLatest(state, { at = Date.now() } = {}) {
  let best = null;
  for (const id of TIMER_IDS) {
    const timer = state?.timers?.[id];
    if (!timer?.undo) continue;
    const ms = Date.parse(timer.undo.at);
    if (!best || (Number.isFinite(ms) && ms > best.ms)) best = { id, ms: Number.isFinite(ms) ? ms : 0 };
  }
  if (!best) return { ok: false, code: 'nothing_to_undo', id: null, message: '되돌릴 기록이 없어요.' };
  return undoTimer(state, best.id, { at });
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
