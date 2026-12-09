/**
 * 부모용 육아 요약 — "지금 몇 시간 지났지?"에 바로 답하는 계산.
 *
 * 타이머 상태(lib/timers.mjs)의 기록만 읽어서
 *   - 각 활동의 마지막 기록으로부터 지난 시간
 *   - 깨어 있는 시간(깨시: 마지막 수면 종료 이후)
 *   - 오늘 요약(수유량·수면 시간·기저귀 횟수)
 * 을 만든다. 저장은 하지 않고 조회할 때마다 계산한다.
 * '오늘'은 홈허브 시간대 기준이다.
 */
import { dayStamp } from './dday.mjs';
import { timeLabel } from './util.mjs';
import { TIMER_IDS } from './timers.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** '2시간 10분'·'45분'·'방금'처럼 읽기 쉬운 한국어 시간. */
export function formatSpan(ms) {
  const raw = Math.max(0, Number(ms) || 0);
  if (raw < MINUTE) return '방금';
  const total = Math.floor(raw / MINUTE);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h}시간 ${m}분`;
  if (h) return `${h}시간`;
  return `${m}분`;
}

/** '오후 3:20' 대신 24시간 '15:20'. */
function clockOf(isoString, timeZone) {
  const at = Date.parse(isoString || '');
  if (Number.isNaN(at)) return '';
  return timeLabel(at, timeZone);
}

function entriesOf(timer) {
  return Array.isArray(timer?.history) ? timer.history : [];
}

/** 실제 기록(log·record)만 시간순으로. 시작/일시정지는 기록이 아니다. */
function logsOf(timer) {
  return entriesOf(timer)
    .filter((entry) => entry && (entry.kind === 'log' || entry.kind === 'record') && typeof entry.at === 'string')
    .map((entry) => ({ ...entry, ms: Date.parse(entry.at) }))
    .filter((entry) => Number.isFinite(entry.ms))
    .sort((a, b) => a.ms - b.ms);
}

function amountSum(list) {
  return list.reduce((sum, entry) => (Number.isFinite(Number(entry.amountMl)) ? sum + Number(entry.amountMl) : sum), 0);
}

function feedingLabel(entry) {
  if (!entry) return '';
  const mode = entry.mode || null;
  const side = entry.side || null;
  const amount = entry.amountMl != null && Number.isFinite(Number(entry.amountMl)) ? `${Number(entry.amountMl)}ml` : '';
  const parts = [];
  if (mode === 'formula') parts.push('분유');
  else if (mode === 'pumped') parts.push('유축');
  else if (mode === 'breast') parts.push(side === 'left' ? '모유 왼쪽' : side === 'right' ? '모유 오른쪽' : '모유');
  else parts.push('수유');
  if (amount) parts.push(amount);
  return parts.join(' ');
}

function diaperLabel(kind) {
  if (kind === 'pee') return '소변';
  if (kind === 'poop') return '대변';
  if (kind === 'both') return '소변·대변';
  return '기저귀';
}

/**
 * 부모 요약 한 덩어리.
 * @returns {{
 *   now:number, date:string,
 *   awake:{sleeping:boolean, sinceAt:string|null, awakeMs:number|null, text:string},
 *   lastFeeding:{at:string|null, agoMs:number|null, amountMl:number|null, mode:string|null, side:string|null, text:string},
 *   lastSleep:{at:string|null, agoMs:number|null, durationMs:number|null, text:string},
 *   lastDiaper:{at:string|null, agoMs:number|null, kind:string|null, text:string},
 *   sinceLast:Object<string,{at:string|null, agoMs:number|null, text:string}>,
 *   today:{date:string, feeding:Object, sleep:Object, diaper:Object, solid:Object},
 *   summary:string
 * }}
 */
export function buildBabyStats(state, { now = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const today = dayStamp(at, timeZone);
  const timers = state && state.timers ? state.timers : {};

  /** 그 타이머의 마지막 기록 시각(ms). 기록이 없으면 null. */
  function lastLogMs(timer) {
    const logs = logsOf(timer);
    if (logs.length) return logs[logs.length - 1].ms;
    if (timer && typeof timer.lastRecordedAt === 'string') {
      const parsed = Date.parse(timer.lastRecordedAt);
      return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
  }

  const sinceLast = {};
  for (const id of TIMER_IDS) {
    const timer = timers[id];
    const ms = lastLogMs(timer);
    sinceLast[id] = {
      at: ms === null ? null : new Date(ms).toISOString(),
      agoMs: ms === null ? null : Math.max(0, at - ms),
      text: ms === null ? '기록 없음' : `${formatSpan(at - ms)} 전`,
    };
  }

  // 깨시 — 수면 타이머가 돌고 있으면 자는 중, 아니면 마지막 수면 종료(기록 시각)부터.
  const sleepTimer = timers.sleep || null;
  const sleepLogs = logsOf(sleepTimer);
  const lastSleepEntry = sleepLogs.length ? sleepLogs[sleepLogs.length - 1] : null;
  const sleeping = Boolean(sleepTimer && sleepTimer.running);
  const sleepEndMs = lastSleepEntry ? lastSleepEntry.ms : null;
  const awakeMs = sleeping ? 0 : sleepEndMs === null ? null : Math.max(0, at - sleepEndMs);
  const awake = {
    sleeping,
    sinceAt: sleepEndMs === null ? null : new Date(sleepEndMs).toISOString(),
    awakeMs,
    text: sleeping
      ? `자는 중${sleepTimer && sleepTimer.startedAt ? ` · ${formatSpan(at - Date.parse(sleepTimer.startedAt))}째` : ''}`
      : awakeMs === null
        ? '수면 기록 없음'
        : `깬 지 ${formatSpan(awakeMs)}`,
  };

  const feedingTimer = timers.feeding || null;
  const feedingLogs = logsOf(feedingTimer);
  const lastFeedingEntry = feedingLogs.length ? feedingLogs[feedingLogs.length - 1] : null;
  const lastFeeding = {
    at: lastFeedingEntry ? lastFeedingEntry.at : null,
    agoMs: lastFeedingEntry ? Math.max(0, at - lastFeedingEntry.ms) : null,
    amountMl: lastFeedingEntry && lastFeedingEntry.amountMl != null ? Number(lastFeedingEntry.amountMl) : null,
    mode: lastFeedingEntry?.mode || null,
    side: lastFeedingEntry?.side || null,
    text: lastFeedingEntry
      ? `${feedingLabel(lastFeedingEntry)} · ${formatSpan(at - lastFeedingEntry.ms)} 전`
      : '수유 기록 없음',
  };

  const lastSleep = {
    at: lastSleepEntry ? lastSleepEntry.at : null,
    agoMs: lastSleepEntry ? Math.max(0, at - lastSleepEntry.ms) : null,
    durationMs: lastSleepEntry && Number.isFinite(Number(lastSleepEntry.durationMs)) ? Number(lastSleepEntry.durationMs) : null,
    text: lastSleepEntry ? `${clockOf(lastSleepEntry.at, timeZone)}에 끝남 · ${formatSpan(at - lastSleepEntry.ms)} 전` : '수면 기록 없음',
  };

  const diaperTimer = timers.diaper || null;
  const diaperLogs = logsOf(diaperTimer);
  const lastDiaperEntry = diaperLogs.length ? diaperLogs[diaperLogs.length - 1] : null;
  const lastDiaper = {
    at: lastDiaperEntry ? lastDiaperEntry.at : null,
    agoMs: lastDiaperEntry ? Math.max(0, at - lastDiaperEntry.ms) : null,
    kind: lastDiaperEntry?.diaper || null,
    text: lastDiaperEntry
      ? `${diaperLabel(lastDiaperEntry.diaper)} · ${formatSpan(at - lastDiaperEntry.ms)} 전`
      : '기저귀 기록 없음',
  };

  const todayLogs = (timer) => logsOf(timer).filter((entry) => dayStamp(entry.ms, timeZone) === today);

  const feedingToday = todayLogs(feedingTimer);
  const formulaToday = feedingToday.filter((entry) => entry.mode === 'formula');
  const pumpedToday = feedingToday.filter((entry) => entry.mode === 'pumped');
  const breastToday = feedingToday.filter((entry) => entry.mode === 'breast' || (!entry.mode && entry.amountMl == null));
  const leftCount = breastToday.filter((entry) => entry.side === 'left').length;
  const rightCount = breastToday.filter((entry) => entry.side === 'right').length;
  const formulaMl = amountSum(formulaToday);
  const pumpedMl = amountSum(pumpedToday);
  const totalMl = amountSum(feedingToday);

  const sleepToday = todayLogs(sleepTimer);
  const sleepTotalMs = sleepToday.reduce((sum, entry) => (Number.isFinite(Number(entry.durationMs)) ? sum + Number(entry.durationMs) : sum), 0);
  const longestSleepMs = sleepToday.reduce((max, entry) => Math.max(max, Number.isFinite(Number(entry.durationMs)) ? Number(entry.durationMs) : 0), 0);

  const diaperToday = todayLogs(diaperTimer);
  const pee = diaperToday.filter((entry) => entry.diaper === 'pee' || entry.diaper === 'both').length;
  const poop = diaperToday.filter((entry) => entry.diaper === 'poop' || entry.diaper === 'both').length;
  const both = diaperToday.filter((entry) => entry.diaper === 'both').length;

  const solidToday = todayLogs(timers.solid);

  const summaryParts = [];
  if (sleeping) summaryParts.push(awake.text);
  else if (awake.awakeMs !== null) summaryParts.push(`깬 지 ${formatSpan(awake.awakeMs)}`);
  if (lastFeedingEntry) summaryParts.push(`마지막 수유 ${formatSpan(at - lastFeedingEntry.ms)} 전`);
  if (feedingToday.length) summaryParts.push(`오늘 분유·유축 ${totalMl}ml`);
  if (diaperToday.length) summaryParts.push(`기저귀 ${diaperToday.length}번`);
  if (!summaryParts.length) summaryParts.push('오늘 기록이 아직 없어요');

  return {
    now: at,
    date: today,
    awake,
    lastFeeding,
    lastSleep,
    lastDiaper,
    sinceLast,
    today: {
      date: today,
      feeding: {
        count: feedingToday.length,
        totalMl,
        formulaMl,
        pumpedMl,
        breastCount: breastToday.length,
        leftCount,
        rightCount,
      },
      sleep: {
        count: sleepToday.length,
        totalMs: sleepTotalMs,
        longestMs: longestSleepMs,
        text: sleepToday.length ? `모두 ${formatSpan(sleepTotalMs)} · ${sleepToday.length}번` : '수면 기록 없음',
      },
      diaper: { pee, poop, both, total: diaperToday.length },
      solid: { count: solidToday.length, totalMl: amountSum(solidToday) },
    },
    summary: summaryParts.join(' · '),
  };
}

/** "오늘 기저귀 몇 번 갈았어?" 같은 질문에 실제 기록으로 답한다. */
export function answerBabyQuery(metric, stats, { timeZone = 'Asia/Seoul' } = {}) {
  const s = stats || {};
  switch (metric) {
    case 'last_feeding': {
      if (!s.lastFeeding || !s.lastFeeding.at) return '아직 수유 기록이 없어요.';
      const amount = s.lastFeeding.amountMl != null ? ` ${s.lastFeeding.amountMl}ml` : '';
      const mode = s.lastFeeding.mode === 'formula' ? '분유' : s.lastFeeding.mode === 'pumped' ? '유축' : s.lastFeeding.mode === 'breast' ? '모유' : '수유';
      const side = s.lastFeeding.side === 'left' ? ' 왼쪽' : s.lastFeeding.side === 'right' ? ' 오른쪽' : '';
      return `마지막 수유는 ${clockOf(s.lastFeeding.at, timeZone)}에 ${mode}${side}${amount}였고, 지금 ${formatSpan(s.lastFeeding.agoMs)} 전이에요.`;
    }
    case 'today_feeding': {
      const f = s.today?.feeding || {};
      if (!f.count) return '오늘은 아직 수유 기록이 없어요.';
      const parts = [`오늘 수유는 모두 ${f.count}번이에요.`];
      if (f.formulaMl || f.pumpedMl) parts.push(`분유·유축은 ${f.totalMl}ml 먹었어요.`);
      if (f.breastCount) parts.push(`모유는 왼쪽 ${f.leftCount}번, 오른쪽 ${f.rightCount}번 먹었어요.`);
      return parts.join(' ');
    }
    case 'last_sleep':
      if (!s.lastSleep || !s.lastSleep.at) return '아직 수면 기록이 없어요.';
      return `마지막 수면은 ${clockOf(s.lastSleep.at, timeZone)}에 끝났고, 지금 ${formatSpan(s.lastSleep.agoMs)} 전이에요.`;
    case 'sleep_total': {
      const sl = s.today?.sleep || {};
      if (!sl.count) return '오늘은 아직 잠 기록이 없어요.';
      return `오늘 아기는 모두 ${formatSpan(sl.totalMs)} 잤어요. ${sl.count}번 기록했고, 가장 길게는 ${formatSpan(sl.longestMs)} 잤어요.`;
    }
    case 'awake':
      if (s.awake?.sleeping) return `아기는 지금 자고 있어요. ${s.awake.text.replace('자는 중 · ', '')}예요.`;
      if (s.awake?.awakeMs == null) return '수면 기록이 없어서 깬 지 얼마나 됐는지 아직 몰라요.';
      return `마지막 수면이 끝난 지 ${formatSpan(s.awake.awakeMs)} 지났어요.`;
    case 'diaper_today': {
      const d = s.today?.diaper || {};
      if (!d.total) return '오늘은 아직 기저귀 기록이 없어요.';
      const parts = [`오늘 기저귀는 모두 ${d.total}번이에요.`];
      if (d.pee) parts.push(`소변 ${d.pee}번`);
      if (d.poop) parts.push(`대변 ${d.poop}번`);
      return `${parts.join(' ')} 갈았어요.`;
    }
    case 'summary':
    default:
      return s.summary || '오늘 기록이 아직 없어요.';
  }
}
