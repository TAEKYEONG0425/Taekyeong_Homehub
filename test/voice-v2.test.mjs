import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.mjs';

const voice = (s, text) => s.post('/api/voice', { text });
const timerOf = (body, id) => body.timers.find((t) => t.id === id);
const MINUTE = 60_000;

test('음성 v2 — 한글 숫자·오인식을 실제 기록까지', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const fed = await voice(s, '부뉴 백이십 미리 먹였어');
  assert.equal(fed.body.ok, true);
  assert.equal(fed.body.commands[0].target, 'feeding');
  assert.equal(fed.body.commands[0].action, 'log');
  assert.equal(fed.body.commands[0].params.amountMl, 120);
  assert.equal(fed.body.commands[0].params.mode, 'formula');
  assert.equal(timerOf(fed.body, 'feeding').history.at(-1).amountMl, 120);

  const side = await voice(s, '모유 오른쪽 먹였어');
  assert.equal(side.body.commands[0].params.mode, 'breast');
  assert.equal(side.body.commands[0].params.side, 'right');

  const diaper = await voice(s, '기저기 응아 갈았어');
  assert.equal(diaper.body.commands[0].target, 'diaper');
  assert.equal(diaper.body.commands[0].params.diaper, 'poop');
  assert.equal(timerOf(diaper.body, 'diaper').history.at(-1).diaper, 'poop');

  const both = await voice(s, '기저귀 둘 다 갈았어');
  assert.equal(both.body.commands[0].params.diaper, 'both');

  const pump = await voice(s, '유측 팔십 미리');
  assert.equal(pump.body.commands[0].params.amountMl, 80);
});

test('음성 v2 — 과거 시점·지금 깨기·낮잠 길이', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const before = Date.now();
  const slept = await voice(s, '10분 전부터 잤어');
  assert.equal(slept.body.commands[0].action, 'log');
  assert.equal(slept.body.commands[0].params.backdateMinutes, 10);
  const sleepAt = Date.parse(timerOf(slept.body, 'sleep').lastRecordedAt);
  assert.ok(Math.abs(before - 10 * MINUTE - sleepAt) < 5000, `기록 시각: ${new Date(sleepAt).toISOString()}`);

  const woke = await voice(s, '지금 깼어');
  assert.equal(woke.body.commands[0].target, 'sleep');
  assert.equal(woke.body.commands[0].action, 'log');
  const wokeAt = Date.parse(timerOf(woke.body, 'sleep').lastRecordedAt);
  assert.ok(Date.now() - wokeAt < 5000);

  const nap = await voice(s, '낮잠 한 시간 반 잤어');
  assert.equal(nap.body.commands[0].params.durationMinutes, 90);
  assert.equal(timerOf(nap.body, 'sleep').history.at(-1).durationMs, 90 * MINUTE);

  const started = await voice(s, '5분 전부터 수유 시작해');
  assert.equal(started.body.commands[0].action, 'start');
  assert.equal(started.body.commands[0].params.backdateMinutes, 5);
  assert.ok(timerOf(started.body, 'feeding').elapsedMs >= 5 * MINUTE);
});

test('음성 v2 — 실제 기록으로 답하는 조회 질문', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  await voice(s, '분유 120ml 먹였어');
  await voice(s, '모유 왼쪽 먹였어');
  await voice(s, '낮잠 한 시간 반 잤어');
  await voice(s, '기저귀 소변 갈았어');

  const last = await voice(s, '마지막 수유 언제야?');
  assert.equal(last.body.commands[0].action, 'query');
  assert.equal(last.body.commands[0].params.metric, 'last_feeding');
  assert.match(last.body.speech, /마지막 수유는/);
  assert.match(last.body.speech, /모유 왼쪽/);

  const today = await voice(s, '오늘 분유 몇 미리 먹었어?');
  assert.equal(today.body.commands[0].params.metric, 'today_feeding');
  assert.match(today.body.speech, /120ml/);
  assert.match(today.body.speech, /2번/);

  const sleep = await voice(s, '아기 얼마나 잤어?');
  assert.equal(sleep.body.commands[0].params.metric, 'sleep_total');
  assert.match(sleep.body.speech, /1시간 30분/);

  const diaper = await voice(s, '기저귀 몇 번 갈았어?');
  assert.equal(diaper.body.commands[0].params.metric, 'diaper_today');
  assert.match(diaper.body.speech, /소변 1번/);
});

test('음성 v2 — 방금 거 취소 (Undo)', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const fed = await voice(s, '분유 100ml 먹였어');
  const recordedAt = timerOf(fed.body, 'feeding').lastRecordedAt;
  assert.ok(recordedAt);

  const undo = await voice(s, '방금 거 취소해 줘');
  assert.equal(undo.body.commands[0].action, 'undo');
  assert.equal(undo.body.ok, true);
  assert.equal(timerOf(undo.body, 'feeding').lastRecordedAt, null);
  assert.match(undo.body.speech, /취소/);

  const again = await voice(s, '방금 거 취소해 줘');
  assert.equal(again.body.ok, false);
  assert.match(again.body.speech, /되돌릴/);
});

test('API v2 — 타이머 보정·되돌리기·질문 엔드포인트', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const start = await s.post('/api/timers/feeding/start', { backdateMinutes: 10 });
  assert.equal(start.status, 200);
  assert.ok(start.body.timer.elapsedMs >= 10 * MINUTE);

  const back = await s.post('/api/timers/feeding/backdate', { minutes: 5 });
  assert.equal(back.body.ok, true);
  assert.ok(back.body.timer.elapsedMs >= 15 * MINUTE);

  const log = await s.post('/api/timers/feeding/log', { amountMl: 120, mode: 'formula', backdateMinutes: 3 });
  assert.equal(log.body.ok, true);
  assert.equal(log.body.timer.history.at(-1).mode, 'formula');

  const undo = await s.post('/api/timers/feeding/undo', {});
  assert.equal(undo.body.ok, true);
  assert.equal(undo.body.timer.lastRecordedAt, null);

  const query = await s.post('/api/timers/all/query', { metric: 'today_feeding' });
  assert.equal(query.body.ok, true);
  assert.equal(typeof query.body.speech, 'string');

  const baby = await s.get('/api/baby');
  assert.equal(baby.status, 200);
  assert.equal(baby.body.ok, true);
  assert.equal(typeof baby.body.summary, 'string');
  assert.ok(baby.body.today);

  const timers = await s.get('/api/timers');
  assert.ok(timers.body.baby, '/api/timers에 부모 요약이 실린다');
  const status = await s.get('/api/status');
  assert.ok(status.body.baby, '/api/status에 부모 요약이 실린다');
  const standby = await s.get('/api/standby');
  assert.ok(standby.body.baby, '/api/standby에 부모 요약이 실린다');
});

test('보안 v2 — 이상한 동작·값·과도한 보정을 막는다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const unknown = await s.post('/api/timers/feeding/explode', {});
  assert.equal(unknown.status, 404);

  const unknownRoute = await s.post('/api/command', { route: 'timerx', target: 'feeding', action: 'log' });
  assert.equal(unknownRoute.status, 400);

  const unknownTimer = await s.post('/api/timers/snack/undo', {});
  assert.equal(unknownTimer.status, 404);

  const nothing = await s.post('/api/timers/feeding/undo', {});
  assert.equal(nothing.status, 409);
  assert.equal(nothing.body.ok, false);

  // 이상한 방식·방향·구분은 버리고 기록 자체는 남긴다.
  const bogus = await s.post('/api/timers/feeding/log', {
    amountMl: -50,
    mode: 'admin',
    side: 'up',
    diaper: 'delete',
    backdateMinutes: 99999,
    note: `<script>alert(1)</script> ${'x'.repeat(400)}`,
  });
  assert.equal(bogus.status, 200);
  const entry = bogus.body.timer.history.at(-1);
  assert.equal(entry.mode, null);
  assert.equal(entry.side, null);
  assert.equal(entry.diaper, null);
  assert.equal(entry.amountMl, null, '음수 분량은 버린다');
  assert.ok(entry.note.length <= 200, '메모는 200자로 자른다');
  const noteMs = Date.parse(entry.at);
  assert.ok(Date.now() - noteMs <= 720 * MINUTE + 5000, '보정은 720분을 넘지 않는다');

  const tooLong = await voice(s, `분유 ${'백'.repeat(400)} 미리 먹였어`);
  assert.equal(tooLong.status, 200);
  assert.ok(String(tooLong.body.text || '').length <= 500);
});

test('보안 v2 — 못 알아들으면 들은 말을 돌려주고 실행하지 않는다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const res = await voice(s, '그냥 아무 말이나 해 볼게');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.handled, false);
  assert.match(res.body.speech, /못 알아들었어요/);
  assert.match(res.body.speech, /들은 말/);
  assert.ok(res.body.heard);
  assert.equal(res.body.results, undefined, '실행 결과가 없어야 한다');

  const timers = await s.get('/api/timers');
  assert.equal(timers.body.timers.every((x) => x.history.length === 0), true, '기록이 생기면 안 된다');
});
