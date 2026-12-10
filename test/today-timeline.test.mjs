/**
 * 오늘의 실행 기록(타임라인) — 서버 계산·API 응답 검사.
 * 0시~24시 축에 올릴 점(순간 기록)과 막대(길이 기록)를 숫자로만 내려주고,
 * '오늘'은 홈허브 시간대(Asia/Seoul) 자정 기준이다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.mjs';
import { dayStartOf, buildTodayTimeline } from '../lib/today-timeline.mjs';
import { createDefaultTimers, logTimer, startTimer } from '../lib/timers.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// 2026-12-11 08:30 KST
const NOW = Date.parse('2026-12-11T08:30:00+09:00');
const TZ = 'Asia/Seoul';

function seedState() {
  const state = { timers: createDefaultTimers() };
  logTimer(state, 'feeding', { at: NOW - 200 * MINUTE, mode: 'formula', amountMl: 100 });
  logTimer(state, 'feeding', { at: NOW - 60 * MINUTE, mode: 'breast', side: 'left' });
  logTimer(state, 'sleep', { at: NOW - 120 * MINUTE, durationMinutes: 90 });
  logTimer(state, 'diaper', { at: NOW - 45 * MINUTE, diaper: 'both' });
  logTimer(state, 'bath', { at: NOW - 300 * MINUTE, durationMinutes: 20 });
  // 어제 기록 — 오늘 축에 올라가면 안 된다.
  logTimer(state, 'feeding', { at: NOW - 20 * HOUR, mode: 'formula', amountMl: 999 });
  return state;
}

test('타임라인 — 0시~24시 축의 시작·끝이 홈허브 시간대 자정이다', () => {
  const start = dayStartOf('2026-12-11', TZ);
  assert.equal(new Date(start).toISOString(), '2026-12-10T15:00:00.000Z');
  assert.equal(dayStartOf('2026-07-01', TZ), Date.parse('2026-07-01T00:00:00+09:00'));

  const tl = buildTodayTimeline({ timers: createDefaultTimers() }, { now: NOW, timeZone: TZ });
  assert.equal(tl.date, '2026-12-11');
  assert.equal(tl.dayStartMs, Date.parse('2026-12-11T00:00:00+09:00'));
  assert.equal(tl.dayEndMs - tl.dayStartMs, 24 * HOUR);
  assert.equal(tl.empty, true);
  assert.deepEqual(tl.rows, []);
});

test('타임라인 — 오늘 기록만 점·막대로 나뉘고 어제 기록은 빠진다', () => {
  const tl = buildTodayTimeline(seedState(), { now: NOW, timeZone: TZ });
  const byId = Object.fromEntries(tl.rows.map((row) => [row.id, row]));

  // 수유: 점 3개가 아니라 오늘 2개(어제 999ml 기록 제외)
  assert.equal(byId.feeding.count, 2);
  assert.equal(byId.feeding.points.length, 2);
  assert.equal(byId.feeding.spans.length, 0);
  assert.equal(byId.feeding.totalMl, 100);
  assert.match(byId.feeding.detail, /모유 1/);
  assert.equal(byId.feeding.points[0].ms, NOW - 200 * MINUTE);

  // 수면: 90분짜리 한 건 → 기록 시각에서 90분 거슬러 올라간 막대
  assert.equal(byId.sleep.count, 1);
  assert.equal(byId.sleep.spans.length, 1);
  assert.equal(byId.sleep.spans[0].startMs, NOW - 120 * MINUTE - 90 * MINUTE);
  assert.equal(byId.sleep.spans[0].endMs, NOW - 120 * MINUTE);
  assert.equal(byId.sleep.totalMs, 90 * MINUTE);
  assert.match(byId.sleep.spans[0].text, /1시간 30분/);

  // 기저귀: 점 하나, 소변·대변 합계
  assert.equal(byId.diaper.count, 1);
  assert.equal(byId.diaper.pee, 1);
  assert.equal(byId.diaper.poop, 1);

  // 목욕: 20분 막대
  assert.equal(byId.bath.totalMs, 20 * MINUTE);

  // 축(0~24시) 밖으로 나가지 않는다
  for (const row of tl.rows) {
    for (const span of row.spans) {
      assert.ok(span.startMs >= tl.dayStartMs, '막대 시작이 오늘 자정보다 이르면 안 된다.');
      assert.ok(span.endMs <= tl.dayEndMs, '막대 끝이 내일 자정을 넘으면 안 된다.');
    }
    for (const point of row.points) {
      assert.ok(point.ms >= tl.dayStartMs && point.ms < tl.dayEndMs);
    }
  }
  assert.match(tl.summary, /수유 2번 100ml/);
  assert.match(tl.summary, /수면 1시간 30분/);
  assert.equal(tl.empty, false);
});

test('타임라인 — 돌아가는 타이머는 지금까지를 진행 중 막대로', () => {
  const state = { timers: createDefaultTimers() };
  startTimer(state, 'sleep', { at: NOW - 40 * MINUTE });
  const tl = buildTodayTimeline(state, { now: NOW, timeZone: TZ });
  const sleep = tl.rows.find((row) => row.id === 'sleep');
  assert.equal(sleep.count, 0);
  assert.equal(sleep.spans.length, 1);
  assert.equal(sleep.spans[0].ongoing, true);
  assert.equal(sleep.spans[0].startMs, NOW - 40 * MINUTE);
  assert.equal(sleep.spans[0].endMs, NOW);
  assert.match(sleep.spans[0].text, /진행 중/);
  assert.equal(sleep.detail, '진행 중');
});

test('타임라인 — 오늘 실행된 예약(루틴)은 점으로 함께 보여 준다', () => {
  const state = seedState();
  state.routines = [
    { id: 'rt_1', name: '세탁기 시작', lastRunAt: new Date(NOW - 30 * MINUTE).toISOString(), lastResult: { ok: true } },
    { id: 'rt_2', name: '조명 끄기', lastRunAt: new Date(NOW - 26 * HOUR).toISOString(), lastResult: { ok: true } },
  ];
  const tl = buildTodayTimeline(state, { now: NOW, timeZone: TZ });
  const routine = tl.rows.find((row) => row.id === 'routine');
  assert.ok(routine, '오늘 실행된 예약이 있으면 행이 있어야 한다.');
  assert.equal(routine.count, 1);
  assert.match(routine.points[0].text, /세탁기 시작/);
  assert.match(tl.summary, /예약 실행 1번/);
});

test('타임라인 — 리셋해도 이미 남긴 기록은 그래프에 그대로 남는다', async () => {
  const { resetTimer } = await import('../lib/timers.mjs');
  const state = seedState();
  resetTimer(state, 'feeding', { at: NOW });
  const tl = buildTodayTimeline(state, { now: NOW, timeZone: TZ });
  const feeding = tl.rows.find((row) => row.id === 'feeding');
  assert.equal(feeding.count, 2, '리셋은 오늘 기록을 지우지 않는다.');
});

test('API — /api/baby·/api/timers 응답에 오늘 타임라인이 함께 실린다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  await s.post('/api/timers/feeding/log', { mode: 'formula', amountMl: 90, backdateMinutes: 60 });
  await s.post('/api/timers/sleep/log', { durationMinutes: 45, backdateMinutes: 30 });
  await s.post('/api/timers/diaper/log', { diaper: 'pee', backdateMinutes: 10 });

  const baby = await s.get('/api/baby');
  assert.equal(baby.status, 200);
  assert.ok(baby.body.timeline, '/api/baby에 timeline이 없다.');
  assert.equal(baby.body.timeline.rows.length, 3);
  const ids = baby.body.timeline.rows.map((row) => row.id);
  assert.deepEqual(ids.sort(), ['diaper', 'feeding', 'sleep']);
  assert.equal(baby.body.timeline.rows.find((r) => r.id === 'feeding').totalMl, 90);

  const timers = await s.get('/api/timers');
  assert.ok(timers.body.timeline);
  assert.equal(timers.body.timeline.rows.length, 3);
  assert.equal(timers.body.timeline.date, baby.body.timeline.date);

  // 리셋 뒤에도 오늘 그래프는 그대로 — 기록은 지우지 않으므로.
  await s.post('/api/timers/feeding/reset', {});
  const after = await s.get('/api/timers');
  assert.equal(after.body.timeline.rows.find((r) => r.id === 'feeding').count, 1);
  assert.equal(after.body.timeline.rows.find((r) => r.id === 'feeding').spans.length, 0);
});
