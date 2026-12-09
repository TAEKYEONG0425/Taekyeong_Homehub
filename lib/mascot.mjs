/**
 * 몬치치 마스코트 — 상황별 대사 JSON을 읽고, 지금 상태를 고른다.
 * 대사 파일은 monchhichi-responses.json 하나이며, 없으면 기본 대사로 동작한다.
 */
import fs from 'node:fs';
import { iso } from './util.mjs';

const FALLBACK = {
  mascot: { name: '몬치치' },
  situations: {
    idle: { mood: 'calm', expression: 'smile', badge: '대기 중', lines: ['필요한 게 있으면 언제든 불러 줘!'] },
    error: { mood: 'worried', expression: 'sweat', badge: '확인 필요', lines: ['어라, 잘 안 됐어. 다시 해볼까?'] },
  },
};

function normalize(responses) {
  if (!responses || typeof responses !== 'object') return FALLBACK;
  const situations = responses.situations && typeof responses.situations === 'object' ? responses.situations : {};
  return {
    mascot: responses.mascot && typeof responses.mascot === 'object' ? responses.mascot : FALLBACK.mascot,
    situations: { ...FALLBACK.situations, ...situations },
  };
}

export function loadResponses(file) {
  try {
    return normalize(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return FALLBACK;
  }
}

export function createMascot({ responses, now = Date.now } = {}) {
  const data = normalize(responses);

  function pick(situation = 'idle', text = null) {
    const entry = data.situations[situation] || data.situations.idle || FALLBACK.situations.idle;
    const lines = Array.isArray(entry.lines) && entry.lines.length ? entry.lines : ['준비됐어!'];
    const line = text || lines[Math.floor(Math.random() * lines.length)];
    return {
      state: situation,
      situation,
      mood: entry.mood || 'calm',
      expression: entry.expression || 'smile',
      badge: entry.badge || '',
      text: line,
      line,
      updatedAt: iso(now()),
    };
  }

  /** 상태에 현재 마스코트를 기록한다. */
  function set(state, situation, text = null) {
    if (!state) return pick(situation, text);
    state.mascot = pick(situation, text);
    return state.mascot;
  }

  function get(state) {
    const base = state?.mascot && typeof state.mascot.text === 'string' ? state.mascot : pick('idle');
    return { name: data.mascot.name || '몬치치', ...base };
  }

  /** 타이머 알림이 있으면 그 말을 먼저 하게 한다(저장하지 않는 표시용). */
  function view(state, alert = null) {
    const base = get(state);
    if (!alert) return base;
    return {
      ...base,
      state: alert.mascotSituation || 'timer_due',
      situation: alert.mascotSituation || 'timer_due',
      mood: 'alert',
      expression: 'alert',
      badge: '타이머',
      text: alert.mascot,
      line: alert.mascot,
      alert: { id: alert.id, level: alert.level, nextDueAt: alert.nextDueAt },
    };
  }

  return { pick, set, get, view, responses: data };
}
