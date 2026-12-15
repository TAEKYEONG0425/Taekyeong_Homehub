/**
 * 상태 저장소. data/state.json 한 파일에 기기·타이머·릴레이 큐·최근 기록을 둔다.
 * 파일이 없거나 깨졌으면 기본값으로 시작하고, 저장은 원자적으로(tmp → rename) 한다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { iso } from './util.mjs';
import { createDefaultDevices, createDefaultAgents } from './devices.mjs';
import { createDefaultTimers, normalizeTimers } from './timers.mjs';
import { normalizeDday, createDefaultDday } from './dday.mjs';
import { normalizeEvents } from './schedule.mjs';
import { normalizePhotos } from './photos.mjs';
import { normalizeRoutines } from './routines.mjs';
import { createDefaultCharge, normalizeCharge } from './charge.mjs';

export const STATE_VERSION = 1;

/** 지금 시각(ms) — createStore는 시계 함수를 받고, 테스트는 숫자를 넣기도 한다. */
function nowMsOf(now) {
  if (typeof now === 'function') return now();
  return Number.isFinite(Number(now)) ? Number(now) : Date.now();
}

function defaultState(now, timerIntervals) {
  return {
    version: STATE_VERSION,
    createdAt: iso(now),
    devices: createDefaultDevices(),
    agents: createDefaultAgents(),
    timers: createDefaultTimers(timerIntervals),
    relay: { seq: 0, pending: [], results: [] },
    office: { messages: [] },
    /** 대기 화면 — D-day·일정·디지털 액자 사진. 사진 파일은 data/frame-photos/에 따로 있다. */
    // 처음 켜면 금콩이 만나는 날(2027-05-31)을 담아 둔다. 사용자가 다른 D-day를 저장했으면 그대로 둔다.
    dday: createDefaultDday(nowMsOf(now)),
    ddayAutoSeeded: true,
    events: [],
    photos: [],
    /** 액자 설정 — 사진 넘기는 간격(초). null이면 서버 기본값. */
    frame: { intervalSec: null },
    /** 시간 예약(루틴) — 정해진 시각에 가전을 켜고 끈다. */
    routines: [],
    /** 아이패드 충전 컷 — 배터리 잔량·플러그 상태·자동/수동 이력. */
    charge: createDefaultCharge(),
    mascot: {
      state: 'idle',
      situation: 'idle',
      mood: 'calm',
      expression: 'smile',
      badge: '대기 중',
      text: '필요한 게 있으면 언제든 불러 줘!',
      line: '필요한 게 있으면 언제든 불러 줘!',
      updatedAt: iso(now),
    },
    runtime: { pcBootUntil: null, washerStartedAt: null },
  };
}

function pickKnown(template, saved) {
  const out = {};
  for (const key of Object.keys(template)) {
    if (saved && saved[key] !== undefined) out[key] = saved[key];
  }
  return out;
}

function sanitizeCommand(cmd) {
  if (!cmd || typeof cmd !== 'object' || typeof cmd.id !== 'string') return null;
  return {
    id: cmd.id,
    route: typeof cmd.route === 'string' ? cmd.route : 'agent',
    target: typeof cmd.target === 'string' ? cmd.target : '',
    action: typeof cmd.action === 'string' ? cmd.action : '',
    params: cmd.params && typeof cmd.params === 'object' ? cmd.params : {},
    createdAt: typeof cmd.createdAt === 'string' ? cmd.createdAt : iso(),
    status: typeof cmd.status === 'string' ? cmd.status : 'pending',
    attempts: Number.isFinite(Number(cmd.attempts)) ? Number(cmd.attempts) : 0,
    deliveredAt: typeof cmd.deliveredAt === 'string' ? cmd.deliveredAt : null,
    norrPostedAt: typeof cmd.norrPostedAt === 'string' ? cmd.norrPostedAt : null,
    source: typeof cmd.source === 'string' ? cmd.source : 'homehub',
  };
}

function mergeState(state, saved, now = Date.now()) {
  if (!saved || typeof saved !== 'object') return;
  if (saved.devices && typeof saved.devices === 'object') {
    for (const key of Object.keys(state.devices)) {
      if (saved.devices[key] && typeof saved.devices[key] === 'object') {
        Object.assign(state.devices[key], pickKnown(state.devices[key], saved.devices[key]));
      }
    }
  }
  if (saved.agents && typeof saved.agents === 'object') {
    for (const key of Object.keys(state.agents)) {
      if (saved.agents[key] && typeof saved.agents[key] === 'object') {
        Object.assign(state.agents[key], pickKnown(state.agents[key], saved.agents[key]));
      }
    }
  }
  if (saved.timers) {
    // 간격 설정은 지금 설정을 우선하고, 기록만 살린다(createStore에서 다시 맞춘다).
    state.timers = normalizeTimers(saved.timers);
  }
  if (saved.relay && typeof saved.relay === 'object') {
    state.relay.seq = Math.max(0, Number(saved.relay.seq) || 0);
    state.relay.pending = Array.isArray(saved.relay.pending)
      ? saved.relay.pending.map(sanitizeCommand).filter(Boolean).slice(-100)
      : [];
    state.relay.results = Array.isArray(saved.relay.results)
      ? saved.relay.results.slice(-50).map((r) => ({
          id: typeof r?.id === 'string' ? r.id : '',
          ok: Boolean(r?.ok),
          message: typeof r?.message === 'string' ? r.message : '',
          at: typeof r?.at === 'string' ? r.at : iso(),
        }))
      : [];
  }
  if (saved.office && Array.isArray(saved.office.messages)) {
    state.office.messages = saved.office.messages
      .filter((m) => m && typeof m.text === 'string')
      .slice(-60)
      .map((m) => ({
        text: m.text.slice(0, 500),
        time: typeof m.time === 'string' ? m.time : '--:--',
        at: typeof m.at === 'string' ? m.at : null,
      }));
  }
  if (Array.isArray(saved.dday)) {
    state.dday = normalizeDday(saved.dday);
    // 예전 홈허브는 dday: []를 저장해 두었다 — 한 번도 채운 적 없는 빈 목록이면 기본 D-day를 넣는다.
    // 이미 우리가 넣었거나(ddayAutoSeeded) 사용자가 지운 뒤라면 다시 넣지 않는다.
    const autoSeeded = saved.ddayAutoSeeded === true || state.dday.length > 0;
    state.ddayAutoSeeded = autoSeeded;
    if (!state.dday.length && !autoSeeded) {
      state.dday = createDefaultDday(now);
      state.ddayAutoSeeded = true;
    }
  } else if (saved.ddayAutoSeeded === true) {
    state.ddayAutoSeeded = true;
  }
  if (Array.isArray(saved.events)) state.events = normalizeEvents(saved.events);
  if (Array.isArray(saved.photos)) state.photos = normalizePhotos(saved.photos);
  if (Array.isArray(saved.routines)) state.routines = normalizeRoutines(saved.routines);
  if (saved.charge && typeof saved.charge === 'object') state.charge = normalizeCharge(saved.charge);
  if (saved.frame && typeof saved.frame === 'object') {
    const sec = Number(saved.frame.intervalSec);
    state.frame.intervalSec = Number.isFinite(sec) ? sec : null;
  }
  if (saved.mascot && typeof saved.mascot === 'object' && typeof saved.mascot.text === 'string') {
    state.mascot = { ...state.mascot, ...pickKnown(state.mascot, saved.mascot) };
  }
  if (saved.runtime && typeof saved.runtime === 'object') {
    state.runtime.pcBootUntil = typeof saved.runtime.pcBootUntil === 'string' ? saved.runtime.pcBootUntil : null;
    state.runtime.washerStartedAt = typeof saved.runtime.washerStartedAt === 'string' ? saved.runtime.washerStartedAt : null;
  }
}

export function createStore({ file = null, now = Date.now, timerIntervals = {} } = {}) {
  const state = defaultState(now, timerIntervals);
  let loadError = null;

  if (file) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      mergeState(state, JSON.parse(raw), now());
    } catch (error) {
      if (error?.code !== 'ENOENT') loadError = error.message;
    }
  }

  // 위 mergeState에서 타이머 간격은 지금 설정을 유지한다.
  state.timers = normalizeTimers(state.timers, timerIntervals);

  let lastSaveError = null;
  function save() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, file);
      lastSaveError = null;
    } catch (error) {
      lastSaveError = error.message;
    }
  }

  function reset() {
    const fresh = defaultState(now, timerIntervals);
    for (const key of Object.keys(fresh)) state[key] = fresh[key];
    save();
  }

  return { state, save, reset, file, loadError, get lastSaveError() { return lastSaveError; } };
}
