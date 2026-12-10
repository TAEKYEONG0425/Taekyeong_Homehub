/**
 * 타이머 리셋 회귀 테스트 — "리셋을 눌러도 리셋이 안 된다"는 증상의 두 원인.
 *
 * 1) 화면이 3.5초 안의 두 번 누르기를 요구해, 한 번 누른 사람은 리셋이 안 된 것으로 느꼈다.
 *    → 이제 한 번에 리셋되고, 되돌리기(undo)로 복구한다. (프론트는 frontend-baby.test.mjs)
 * 2) 리셋해도 `lastRecordedAt`이 남아 다음 예정·초과 알림이 그대로 되살아났다.
 *    → 리셋은 0:00 · 정지 · 예정 없음까지 지운다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.mjs';
import {
  buildAlerts,
  createDefaultTimers,
  logTimer,
  normalizeTimers,
  resetTimer,
  snapshotTimer,
  startTimer,
  undoTimer,
} from '../lib/timers.mjs';

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-10T07:00:00+09:00');

const freshState = () => ({ timers: createDefaultTimers() });

test('리셋 — 기록·시작이 있던 타이머도 0:00 정지 + 예정·초과 알림까지 지운다', () => {
  const state = freshState();
  logTimer(state, 'feeding', { at: T0, mode: 'formula', amountMl: 100 });
  startTimer(state, 'feeding', { at: T0 + 60 * MINUTE });

  // 리셋 전: 20분 넘긴 초과 알림이 떠 있는 상태
  const before = buildAlerts(state, { now: T0 + 200 * MINUTE, soonMinutes: 15 });
  assert.equal(before.count, 1);
  assert.equal(before.alerts[0].level, 'overdue');

  const reset = resetTimer(state, 'feeding', { at: T0 + 200 * MINUTE });
  assert.equal(reset.ok, true);
  assert.equal(reset.clearedSchedule, true);

  const timer = state.timers.feeding;
  assert.equal(timer.running, false);
  assert.equal(timer.startedAt, null);
  assert.equal(timer.elapsedMs, 0);
  assert.equal(timer.lastRecordedAt, null, '리셋 뒤에도 마지막 기록 시각이 남아 있으면 예정 알림이 되살아난다.');

  const snap = snapshotTimer(timer, T0 + 200 * MINUTE);
  assert.equal(snap.status, 'idle');
  assert.equal(snap.elapsedMs, 0);
  assert.equal(snap.nextDueAt, null);
  assert.equal(snap.dueInMs, null);

  // 리셋 직후에도, 시간이 흘러도 알림은 다시 뜨지 않는다.
  assert.equal(buildAlerts(state, { now: T0 + 200 * MINUTE, soonMinutes: 15 }).count, 0);
  assert.equal(buildAlerts(state, { now: T0 + 600 * MINUTE, soonMinutes: 15 }).count, 0);

  // 오늘 요약·타임라인이 쓰는 기록(history)은 지우지 않는다.
  assert.equal(timer.history.filter((e) => e.kind === 'log').length, 1);
});

test('리셋 — 일시정지 상태에서도 경과 시간이 0이 된다', () => {
  const state = freshState();
  startTimer(state, 'bath', { at: T0 });
  state.timers.bath.elapsedMs = 40 * MINUTE;

  resetTimer(state, 'bath', { at: T0 + 45 * MINUTE });
  assert.equal(state.timers.bath.elapsedMs, 0);
  assert.equal(state.timers.bath.running, false);
  assert.equal(state.timers.bath.lastRecordedAt, null);
});

test('리셋 — 기록 남기고 리셋(record)은 다음 예정을 새로 잡는다', () => {
  const state = freshState();
  startTimer(state, 'sleep', { at: T0 });

  const result = resetTimer(state, 'sleep', { at: T0 + 90 * MINUTE, record: true });
  assert.equal(result.ok, true);
  assert.equal(result.clearedSchedule, false);

  const snap = snapshotTimer(state.timers.sleep, T0 + 100 * MINUTE);
  assert.equal(snap.elapsedMs, 0);
  assert.equal(snap.status, 'idle');
  assert.equal(snap.lastRecordedAt, new Date(T0 + 90 * MINUTE).toISOString());
  assert.equal(Date.parse(snap.nextDueAt), T0 + 90 * MINUTE + 150 * MINUTE);
  // 기록으로 남겼으니 그 직후에는 초과 알림이 아니다.
  assert.equal(buildAlerts(state, { now: T0 + 100 * MINUTE, soonMinutes: 15 }).count, 0);
});

test('리셋 — 되돌리기(undo)로 리셋 직전 타이머를 그대로 살린다', () => {
  const state = freshState();
  logTimer(state, 'feeding', { at: T0, mode: 'formula', amountMl: 90 });
  startTimer(state, 'feeding', { at: T0 + 30 * MINUTE });

  resetTimer(state, 'feeding', { at: T0 + 70 * MINUTE });
  assert.equal(state.timers.feeding.running, false);

  const undone = undoTimer(state, 'feeding', { at: T0 + 71 * MINUTE });
  assert.equal(undone.ok, true);
  assert.equal(undone.undoAction, 'reset');
  assert.equal(state.timers.feeding.running, true);
  assert.equal(state.timers.feeding.startedAt, new Date(T0 + 30 * MINUTE).toISOString());
  assert.equal(state.timers.feeding.lastRecordedAt, new Date(T0).toISOString());
  assert.equal(snapshotTimer(state.timers.feeding, T0 + 71 * MINUTE).elapsedMs, 41 * MINUTE);
});

test('리셋 — 아무것도 없는 타이머는 "이미 0:00"으로 답한다', () => {
  const state = freshState();
  const result = resetTimer(state, 'diaper', { at: T0 });
  assert.equal(result.ok, true);
  assert.match(result.message, /0:00/);
  assert.equal(snapshotTimer(state.timers.diaper, T0).status, 'idle');
});

test('리셋 — 저장 파일에서 되살려도 예정 알림이 없던 상태 그대로다', () => {
  const state = freshState();
  logTimer(state, 'feeding', { at: T0, amountMl: 80 });
  startTimer(state, 'feeding', { at: T0 + 20 * MINUTE });
  resetTimer(state, 'feeding', { at: T0 + 60 * MINUTE });

  const restored = { timers: normalizeTimers(JSON.parse(JSON.stringify(state.timers))) };
  const snap = snapshotTimer(restored.timers.feeding, T0 + 61 * MINUTE);
  assert.equal(snap.status, 'idle');
  assert.equal(snap.elapsedMs, 0);
  assert.equal(snap.nextDueAt, null);
  assert.equal(buildAlerts(restored, { now: T0 + 61 * MINUTE }).count, 0);
});

test('API — 리셋 한 번에 응답·재조회·서버 재시작 모두 0:00 정지로 유지된다', async (t) => {
  const first = await startTestServer();
  t.after(async () => {
    const fs = await import('node:fs');
    fs.rmSync(first.dataDir, { recursive: true, force: true });
  });

  // 기록 → 시작 → 30분 경과
  await first.post('/api/timers/feeding/log', { mode: 'formula', amountMl: 120, backdateMinutes: 200 });
  await first.post('/api/timers/feeding/start', { backdateMinutes: 30 });

  const before = await first.get('/api/timers');
  const beforeTimer = before.body.timers.find((x) => x.id === 'feeding');
  assert.equal(beforeTimer.running, true);
  assert.ok(before.body.alerts.some((a) => a.id === 'feeding'), '시작 상태에서는 초과/예정 알림이 있다.');

  const reset = await first.post('/api/timers/feeding/reset', {});
  assert.equal(reset.status, 200);
  assert.equal(reset.body.ok, true);
  assert.equal(reset.body.timer.running, false);
  assert.equal(reset.body.timer.elapsedMs, 0);
  assert.equal(reset.body.timer.startedAt, null);
  assert.equal(reset.body.timer.lastRecordedAt, null);
  assert.equal(reset.body.timer.nextDueAt, null);
  assert.equal(reset.body.timer.status, 'idle');
  assert.equal(reset.body.timer.undoable, true, '한 번 누른 리셋은 되돌릴 수 있어야 한다.');
  assert.deepEqual(reset.body.timerAlerts.filter((a) => a.id === 'feeding'), []);
  // 오늘 요약은 기록을 그대로 유지한다.
  assert.equal(reset.body.baby.today.feeding.totalMl, 120);

  // 재조회(화면의 다음 동기화)에서도 그대로
  const after = await first.get('/api/timers');
  const afterTimer = after.body.timers.find((x) => x.id === 'feeding');
  assert.equal(afterTimer.status, 'idle');
  assert.equal(afterTimer.elapsedMs, 0);
  assert.equal(afterTimer.nextDueAt, null);
  assert.equal(after.body.alerts.filter((a) => a.id === 'feeding').length, 0);

  // 되돌리기 — 한 번 누른 리셋은 같은 서버 안에서 그대로 복구된다.
  const undo = await first.post('/api/timers/feeding/undo', {});
  assert.equal(undo.body.ok, true);
  assert.equal(undo.body.timer.running, true);
  assert.ok(undo.body.timer.elapsedMs > 0);

  // 다시 리셋한 뒤 서버를 재시작해도(파일 복원) 리셋 상태가 유지된다.
  await first.post('/api/timers/feeding/reset', {});
  await first.close({ cleanup: false });
  const second = await startTestServer({ dataDir: first.dataDir });
  t.after(() => second.close({ cleanup: false }));
  const restored = await second.get('/api/timers');
  const restoredTimer = restored.body.timers.find((x) => x.id === 'feeding');
  assert.equal(restoredTimer.status, 'idle');
  assert.equal(restoredTimer.elapsedMs, 0);
  assert.equal(restoredTimer.nextDueAt, null);
  assert.equal(restored.body.alerts.filter((a) => a.id === 'feeding').length, 0);
});

test('API — 기록 남기고 리셋(record)은 다음 예정을 새로 잡는다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  await s.post('/api/timers/sleep/start', {});
  await new Promise((resolve) => setTimeout(resolve, 25));
  const reset = await s.post('/api/timers/sleep/reset', { record: true });
  assert.equal(reset.body.ok, true);
  assert.equal(reset.body.timer.elapsedMs, 0);
  assert.ok(reset.body.timer.lastRecordedAt);
  assert.ok(reset.body.timer.nextDueAt);
  assert.equal(reset.body.timer.history.at(-1).kind, 'record');
  assert.ok(reset.body.baby.today.sleep.count >= 0);
});

test('리셋 — 상태 조회도 "0:00에 멈춰 있음"과 마지막 기록을 함께 알려 준다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  await s.post('/api/timers/feeding/log', { mode: 'formula', amountMl: 100, backdateMinutes: 30 });
  await s.post('/api/timers/feeding/start', {});
  await s.post('/api/timers/feeding/reset', {});

  const status = await s.post('/api/command', { route: 'timer', target: 'feeding', action: 'status' });
  assert.equal(status.status, 200);
  assert.equal(status.body.ok, true);
  assert.match(status.body.message, /0:00/);
  assert.doesNotMatch(status.body.message, /기록은 아직 없어요/);
  assert.match(status.body.message, /분 전에 기록했어요/);

  // 음성 "수유 상태 알려줘"도 같은 문장을 쓴다.
  const voice = await s.post('/api/voice', { text: '수유 상태 알려줘' });
  assert.equal(voice.body.handled, true);
  assert.match(voice.body.speech, /0:00/);
});
