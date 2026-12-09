import test from 'node:test';
import assert from 'node:assert/strict';
import {
  backdateTimer,
  createDefaultTimers,
  logTimer,
  normalizeTimers,
  pauseTimer,
  snapshotTimer,
  startTimer,
  undoLatest,
  undoTimer,
} from '../lib/timers.mjs';
import { answerBabyQuery, buildBabyStats, formatSpan } from '../lib/baby-stats.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.parse('2026-12-10T08:00:00+09:00');

const freshState = () => ({ timers: createDefaultTimers() });

test('과거 시점 보정 — 시작을 N분 전부터', () => {
  const state = freshState();
  const started = startTimer(state, 'sleep', { at: T0, backdateMinutes: 10 });
  assert.equal(started.ok, true);
  assert.equal(started.backdateMinutes, 10);
  assert.equal(snapshotTimer(state.timers.sleep, T0).elapsedMs, 10 * MINUTE);
  assert.match(started.message, /10분 전부터/);
});

test('과거 시점 보정 — 기록을 N분 전 시각으로', () => {
  const state = freshState();
  const result = logTimer(state, 'sleep', { at: T0, backdateMinutes: 15 });
  assert.equal(result.ok, true);
  assert.equal(state.timers.sleep.lastRecordedAt, new Date(T0 - 15 * MINUTE).toISOString());
  assert.match(result.message, /15분 전/);
});

test('과거 시점 보정 — 돌고 있는 타이머를 N분 앞당긴다', () => {
  const state = freshState();
  startTimer(state, 'feeding', { at: T0 });
  const shifted = backdateTimer(state, 'feeding', { at: T0, minutes: 5 });
  assert.equal(shifted.ok, true);
  assert.equal(snapshotTimer(state.timers.feeding, T0).elapsedMs, 5 * MINUTE);

  const idle = freshState();
  const notRunning = backdateTimer(idle, 'feeding', { at: T0, minutes: 5 });
  assert.equal(notRunning.ok, false);
  assert.equal(notRunning.code, 'not_running');
});

test('과거 시점 보정 — 0~720분으로 자른다', () => {
  const state = freshState();
  startTimer(state, 'feeding', { at: T0, backdateMinutes: 99999 });
  assert.equal(state.timers.feeding.startedAt, new Date(T0 - 720 * MINUTE).toISOString());
});

test('Undo — 방금 기록을 한 번 취소한다', () => {
  const state = freshState();
  logTimer(state, 'feeding', { at: T0 + HOUR, amountMl: 120 });
  assert.equal(state.timers.feeding.lastRecordedAt, new Date(T0 + HOUR).toISOString());
  assert.equal(state.timers.feeding.history.length, 1);

  const undone = undoTimer(state, 'feeding', { at: T0 + HOUR + MINUTE });
  assert.equal(undone.ok, true);
  assert.equal(undone.undoAction, 'log');
  assert.equal(state.timers.feeding.lastRecordedAt, null);
  assert.equal(state.timers.feeding.history.length, 0);
  assert.match(undone.message, /취소/);

  const again = undoTimer(state, 'feeding', { at: T0 + HOUR + 2 * MINUTE });
  assert.equal(again.ok, false);
  assert.equal(again.code, 'nothing_to_undo');
});

test('Undo — 기록 전 상태(돌아가던 타이머)를 되살린다', () => {
  const state = freshState();
  startTimer(state, 'sleep', { at: T0 });
  logTimer(state, 'sleep', { at: T0 + 40 * MINUTE, durationMinutes: 40 });
  assert.equal(state.timers.sleep.running, false);

  undoTimer(state, 'sleep', { at: T0 + 41 * MINUTE });
  assert.equal(state.timers.sleep.running, true);
  assert.equal(state.timers.sleep.startedAt, new Date(T0).toISOString());
  assert.equal(state.timers.sleep.lastRecordedAt, null);
});

test('Undo — 가장 최근 기록을 고른다(타이머 지정 없이)', () => {
  const state = freshState();
  logTimer(state, 'feeding', { at: T0, amountMl: 80 });
  logTimer(state, 'diaper', { at: T0 + 5 * MINUTE, diaper: 'pee' });

  const result = undoLatest(state, { at: T0 + 6 * MINUTE });
  assert.equal(result.ok, true);
  assert.equal(result.id, 'diaper');
  assert.equal(state.timers.diaper.lastRecordedAt, null);
  assert.ok(state.timers.feeding.lastRecordedAt, '다른 타이머 기록은 남는다');
});

test('Undo — 저장 파일에서 되살리면 비운다', () => {
  const state = freshState();
  logTimer(state, 'feeding', { at: T0, amountMl: 80 });
  const restored = normalizeTimers(JSON.parse(JSON.stringify(state.timers)));
  assert.equal(restored.feeding.undo, null);
  assert.equal(snapshotTimer(restored.feeding, T0).undoable, false);
});

test('부모 요약 — 지난 시간·깨시·오늘 합계', () => {
  const state = freshState();
  logTimer(state, 'feeding', { at: T0, amountMl: 120, mode: 'formula' });
  logTimer(state, 'feeding', { at: T0 + 2 * HOUR, mode: 'breast', side: 'left' });
  logTimer(state, 'diaper', { at: T0 + HOUR, diaper: 'poop' });
  logTimer(state, 'diaper', { at: T0 + 3 * HOUR, diaper: 'both' });
  logTimer(state, 'sleep', { at: T0 + HOUR, durationMinutes: 90 });

  const stats = buildBabyStats(state, { now: T0 + 4 * HOUR });
  assert.equal(stats.sinceLast.feeding.agoMs, 2 * HOUR);
  assert.equal(stats.lastFeeding.amountMl, null);
  assert.equal(stats.lastFeeding.mode, 'breast');
  assert.equal(stats.lastFeeding.side, 'left');

  assert.equal(stats.today.feeding.totalMl, 120);
  assert.equal(stats.today.feeding.breastCount, 1);
  assert.equal(stats.today.feeding.leftCount, 1);
  assert.equal(stats.today.sleep.totalMs, 90 * MINUTE);
  assert.equal(stats.today.sleep.count, 1);
  assert.equal(stats.today.diaper.total, 2);
  assert.equal(stats.today.diaper.poop, 2);
  assert.equal(stats.today.diaper.pee, 1);

  assert.equal(stats.awake.sleeping, false);
  assert.equal(stats.awake.awakeMs, 3 * HOUR);
  assert.match(stats.awake.text, /깬 지 3시간/);
  assert.match(stats.summary, /마지막 수유/);
});

test('부모 요약 — 수면 타이머가 돌면 자는 중', () => {
  const state = freshState();
  startTimer(state, 'sleep', { at: T0 });
  const stats = buildBabyStats(state, { now: T0 + 30 * MINUTE });
  assert.equal(stats.awake.sleeping, true);
  assert.equal(stats.awake.awakeMs, 0);
  assert.match(stats.awake.text, /자는 중/);
});

test('부모 요약 — 오늘 합계는 홈허브 시간대 자정에서 끊긴다', () => {
  const state = freshState();
  const beforeMidnight = Date.parse('2026-12-10T23:50:00+09:00');
  logTimer(state, 'feeding', { at: beforeMidnight, amountMl: 100 });
  const afterMidnight = Date.parse('2026-12-11T00:10:00+09:00');

  const stats = buildBabyStats(state, { now: afterMidnight });
  assert.equal(stats.date, '2026-12-11');
  assert.equal(stats.today.feeding.totalMl, 0);
  assert.equal(stats.sinceLast.feeding.agoMs, 20 * MINUTE);
});

test('부모 요약 — 질문에 실제 기록으로 자연스럽게 답한다', () => {
  const state = freshState();
  logTimer(state, 'feeding', { at: T0, amountMl: 120, mode: 'formula' });
  logTimer(state, 'feeding', { at: T0 + HOUR, mode: 'breast', side: 'right' });
  logTimer(state, 'diaper', { at: T0 + HOUR, diaper: 'pee' });

  const stats = buildBabyStats(state, { now: T0 + 2 * HOUR });
  const last = answerBabyQuery('last_feeding', stats);
  assert.match(last, /마지막 수유는 .*모유 오른쪽/);
  assert.match(last, /1시간 전/);

  const today = answerBabyQuery('today_feeding', stats);
  assert.match(today, /2번/);
  assert.match(today, /120ml/);

  const empty = buildBabyStats(freshState(), { now: T0 });
  assert.match(answerBabyQuery('last_feeding', empty), /아직 수유 기록이 없어요/);
  assert.match(answerBabyQuery('sleep_total', empty), /아직 잠 기록이 없어요/);
  assert.match(answerBabyQuery('diaper_today', empty), /기저귀 기록이 없어요/);
});

test('시간 표기 — 분·시간을 한국어로', () => {
  assert.equal(formatSpan(30_000), '방금');
  assert.equal(formatSpan(45 * MINUTE), '45분');
  assert.equal(formatSpan(2 * HOUR), '2시간');
  assert.equal(formatSpan(2 * HOUR + 10 * MINUTE), '2시간 10분');
});

test('기록 항목 — 방식·방향·기저귀 구분이 보존되고 이상한 값은 버린다', () => {
  const state = freshState();
  logTimer(state, 'feeding', { at: T0, amountMl: 90, mode: 'formula', side: 'left' });
  logTimer(state, 'diaper', { at: T0, diaper: 'poop' });
  logTimer(state, 'feeding', { at: T0 + MINUTE, mode: '해킹', side: '위쪽', diaper: '몰래' });

  assert.deepEqual(
    { mode: state.timers.feeding.history[0].mode, side: state.timers.feeding.history[0].side },
    { mode: 'formula', side: 'left' },
  );
  assert.equal(state.timers.diaper.history[0].diaper, 'poop');
  const bogus = state.timers.feeding.history[1];
  assert.equal(bogus.mode, null);
  assert.equal(bogus.side, null);
  assert.equal(bogus.diaper, null);
});

test('기록 길이 — 수면 90분을 남기면 오늘 수면 합계에 들어간다', () => {
  const state = freshState();
  logTimer(state, 'sleep', { at: T0, durationMinutes: 90 });
  assert.equal(state.timers.sleep.history[0].durationMs, 90 * MINUTE);
  const stats = buildBabyStats(state, { now: T0 + HOUR });
  assert.equal(stats.today.sleep.totalMs, 90 * MINUTE);
});

test('일시정지 뒤 Undo는 되돌리기 표시만 지운다', () => {
  const state = freshState();
  startTimer(state, 'bath', { at: T0 });
  pauseTimer(state, 'bath', { at: T0 + 10 * MINUTE });
  const snap = snapshotTimer(state.timers.bath, T0 + 11 * MINUTE);
  assert.equal(snap.undoable, true);
  assert.equal(snap.undoAction, 'pause');
  undoTimer(state, 'bath', { at: T0 + 12 * MINUTE });
  assert.equal(state.timers.bath.running, true);
  assert.equal(snapshotTimer(state.timers.bath, T0 + 12 * MINUTE).undoable, false);
});
