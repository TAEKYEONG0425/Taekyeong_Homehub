import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.mjs';
import {
  buildAlerts,
  createDefaultTimers,
  elapsedOf,
  logTimer,
  normalizeTimers,
  pauseTimer,
  resetTimer,
  snapshotTimer,
  startTimer,
} from '../lib/timers.mjs';

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-09T09:00:00+09:00');

function freshState() {
  return { timers: createDefaultTimers() };
}

test('타이머 — 시작·경과·일시정지·재개', () => {
  const state = freshState();

  const started = startTimer(state, 'feeding', { at: T0 });
  assert.equal(started.ok, true);
  assert.equal(state.timers.feeding.running, true);

  let snap = snapshotTimer(state.timers.feeding, T0 + 30 * MINUTE);
  assert.equal(snap.elapsedMs, 30 * MINUTE);
  assert.equal(snap.status, 'running');

  const paused = pauseTimer(state, 'feeding', { at: T0 + 30 * MINUTE });
  assert.equal(paused.ok, true);
  assert.equal(state.timers.feeding.elapsedMs, 30 * MINUTE);
  assert.equal(elapsedOf(state.timers.feeding, T0 + 90 * MINUTE), 30 * MINUTE);

  startTimer(state, 'feeding', { at: T0 + 90 * MINUTE });
  snap = snapshotTimer(state.timers.feeding, T0 + 100 * MINUTE);
  assert.equal(snap.elapsedMs, 40 * MINUTE);

  const again = startTimer(state, 'feeding', { at: T0 + 101 * MINUTE });
  assert.equal(again.already, true);
});

test('타이머 — 기록하면 다음 예정 시각이 잡힌다', () => {
  const state = freshState();
  logTimer(state, 'feeding', { at: T0, amountMl: 80 });

  const snap = snapshotTimer(state.timers.feeding, T0 + 10 * MINUTE);
  assert.equal(snap.lastRecordedAt, new Date(T0).toISOString());
  assert.equal(snap.nextDueAt, new Date(T0 + 180 * MINUTE).toISOString());
  assert.equal(snap.dueInMs, 170 * MINUTE);
  assert.equal(snap.history.at(-1).amountMl, 80);
});

test('타이머 — 리셋은 기록 저장 여부를 고른다', () => {
  const state = freshState();
  startTimer(state, 'sleep', { at: T0 });
  pauseTimer(state, 'sleep', { at: T0 + 40 * MINUTE });

  const plain = resetTimer(state, 'sleep', { at: T0 + 45 * MINUTE });
  assert.equal(plain.ok, true);
  assert.equal(state.timers.sleep.elapsedMs, 0);
  assert.equal(state.timers.sleep.lastRecordedAt, null);

  startTimer(state, 'sleep', { at: T0 + 50 * MINUTE });
  const recorded = resetTimer(state, 'sleep', { at: T0 + 80 * MINUTE, record: true });
  assert.equal(recorded.ok, true);
  assert.equal(state.timers.sleep.elapsedMs, 0);
  assert.equal(state.timers.sleep.lastRecordedAt, new Date(T0 + 80 * MINUTE).toISOString());
  assert.equal(state.timers.sleep.history.at(-1).kind, 'record');
  assert.equal(state.timers.sleep.history.at(-1).durationMs, 30 * MINUTE);
});

test('타이머 — 알림은 임박(soon)·도착(due)·초과(overdue)로 나뉜다', () => {
  const state = freshState();
  logTimer(state, 'feeding', { at: T0 });

  const none = buildAlerts(state, { now: T0 + 100 * MINUTE, soonMinutes: 15 });
  assert.equal(none.count, 0);

  const soon = buildAlerts(state, { now: T0 + 170 * MINUTE, soonMinutes: 15 });
  assert.equal(soon.alerts[0].level, 'soon');
  assert.equal(soon.alerts[0].minutes, 10);
  assert.match(soon.alerts[0].speech, /10분/);

  const due = buildAlerts(state, { now: T0 + 180 * MINUTE, soonMinutes: 15 });
  assert.equal(due.alerts[0].level, 'due');

  const overdue = buildAlerts(state, { now: T0 + 200 * MINUTE, soonMinutes: 15 });
  assert.equal(overdue.alerts[0].level, 'overdue');
  assert.equal(overdue.alerts[0].minutes, -20);
  assert.match(overdue.alerts[0].speech, /20분 지났/);
});

test('타이머 — 저장 파일에서 되살려도 기록이 유지된다', () => {
  const state = freshState();
  startTimer(state, 'diaper', { at: T0 });
  logTimer(state, 'diaper', { at: T0 + 5 * MINUTE, note: '교체' });

  const saved = JSON.parse(JSON.stringify(state.timers));
  const restored = normalizeTimers(saved, { diaper: 90 });
  assert.equal(restored.diaper.intervalMinutes, 90);
  assert.equal(restored.diaper.lastRecordedAt, new Date(T0 + 5 * MINUTE).toISOString());
  assert.equal(restored.diaper.history.length, 2);
});

test('API — 타이머 시작·일시정지·기록·리셋', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const list = await s.get('/api/timers');
  assert.equal(list.status, 200);
  assert.equal(list.body.timers.length, 5);
  assert.equal(list.body.alerts.length, 0);

  const start = await s.post('/api/timers/feeding/start');
  assert.equal(start.status, 200);
  assert.equal(start.body.ok, true);
  assert.equal(start.body.timer.running, true);

  await new Promise((resolve) => setTimeout(resolve, 30));
  const paused = await s.post('/api/timers/feeding/pause');
  assert.equal(paused.body.timer.running, false);
  assert.ok(paused.body.timer.elapsedMs >= 20);

  const log = await s.post('/api/timers/diaper/log', { note: '새 기저귀' });
  assert.equal(log.body.ok, true);
  assert.ok(log.body.timer.lastRecordedAt);

  const reset = await s.post('/api/timers/feeding/reset', { record: true });
  assert.equal(reset.body.ok, true);
  assert.equal(reset.body.timer.elapsedMs, 0);
  assert.ok(reset.body.timer.lastRecordedAt);

  const unknown = await s.post('/api/timers/snack/start');
  assert.equal(unknown.status, 404);

  const alerts = await s.get('/api/timers/alerts');
  assert.equal(alerts.status, 200);
  assert.equal(typeof alerts.body.count, 'number');
  assert.ok(alerts.body.mascot.text);
});

test('API — 상태에 타이머와 알림 필드가 함께 실린다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  await s.post('/api/timers/bath/log', {});
  const status = await s.get('/api/status');
  assert.equal(status.body.timers.length, 5);
  assert.ok(status.body.timersById.bath.lastRecordedAt);
  assert.ok(Array.isArray(status.body.timerAlerts));
});
