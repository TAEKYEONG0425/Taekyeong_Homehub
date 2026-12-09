import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness, startTestServer } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const appjs = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');

const MINUTE = 60_000;

test('프론트 v2 — 부모 요약·야간 모드·음성 UI 마크업과 스크립트', () => {
  for (const id of ['baby-summary', 'baby-awake', 'baby-last-feeding', 'baby-today', 'baby-undo', 'night-btn', 'log-feed-mode', 'log-feed-side', 'log-diaper-kind', 'log-backdate', 'voice-live', 'voice-live-text', 'voice-live-conf', 'voice-chips']) {
    assert.ok(html.includes(`id="${id}"`), `index.html에 #${id}가 없습니다.`);
  }
  // 음성 인식 실시간 표시·오인식 방어
  assert.ok(appjs.includes('interimResults'));
  assert.ok(appjs.includes('confidence'), '인식 신뢰도를 쓰지 않습니다.');
  assert.ok(appjs.includes('minConfidence'));
  assert.ok(appjs.includes('다시 말씀해 주세요'));
  // 야간 모드는 수면 타이머·시간대·수동 토글을 모두 본다.
  assert.ok(appjs.includes('nightModeOn'));
  assert.ok(css.includes('body.night'));
});

test('프론트 v2 — 부모 요약을 화면 기록에서 계산한다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;
  const now = Date.now();

  HH.state.timers.feeding.history = [
    { kind: 'log', at: new Date(now - 130 * MINUTE).toISOString(), amountMl: 120, mode: 'formula', side: null, diaper: null },
    { kind: 'log', at: new Date(now - 40 * MINUTE).toISOString(), amountMl: null, mode: 'breast', side: 'left', diaper: null },
  ];
  HH.state.timers.sleep.history = [{ kind: 'log', at: new Date(now - 60 * MINUTE).toISOString(), durationMs: 90 * MINUTE, amountMl: null }];
  HH.state.timers.diaper.history = [{ kind: 'log', at: new Date(now - 20 * MINUTE).toISOString(), diaper: 'both' }];

  const stats = HH.localBabyStats(now);
  assert.equal(stats.today.feeding.totalMl, 120);
  assert.equal(stats.today.feeding.breastCount, 1);
  assert.equal(stats.today.feeding.leftCount, 1);
  assert.equal(stats.today.sleep.totalMs, 90 * MINUTE);
  assert.equal(stats.today.diaper.total, 1);
  assert.equal(stats.today.diaper.pee, 1);
  assert.equal(stats.today.diaper.poop, 1);
  assert.equal(stats.awake.awakeMs, 60 * MINUTE);
  assert.match(stats.awake.text, /깬 지 1시간/);
  assert.match(stats.lastFeeding.text, /모유 왼쪽/);

  HH.renderBabySummary(now);
  assert.match(byId.get('baby-awake').textContent, /깬 지 1시간/);
  assert.match(byId.get('baby-last-feeding').textContent, /마지막 수유 모유 왼쪽/);
  assert.match(byId.get('baby-today').textContent, /120ml/);
  assert.match(byId.get('baby-today').textContent, /수면 1시간 30분/);
  assert.match(byId.get('baby-today').textContent, /기저귀 1번/);
});

test('프론트 v2 — 야간 모드는 수동 토글이 자동보다 우선한다', async () => {
  const { sandbox } = createHarness(html);
  const HH = sandbox.HomeHub;

  HH.state.nightOverride = false;
  HH.state.timers.sleep.running = true;
  assert.equal(HH.nightModeOn(new Date('2026-12-10T03:00:00+09:00')), false, '수동으로 끄면 수면 중에도 꺼진다');

  HH.state.nightOverride = null;
  assert.equal(HH.nightModeOn(new Date('2026-12-10T03:00:00+09:00')), true, '밤에는 자동으로 켜진다');
  HH.state.timers.sleep.running = false;
  assert.equal(HH.nightModeOn(new Date('2026-12-10T03:00:00+09:00')), true, '밤 시간대');
  assert.equal(HH.nightModeOn(new Date('2026-12-10T13:00:00+09:00')), false, '낮에는 꺼진다');
  HH.state.timers.sleep.running = true;
  assert.equal(HH.nightModeOn(new Date('2026-12-10T13:00:00+09:00')), true, '수면 타이머가 돌면 낮에도 켠다');

  HH.state.nightOverride = false;
  HH.toggleNightMode();
  assert.equal(HH.state.nightOverride, true, '꺼진 상태에서 누르면 켠다');
  HH.toggleNightMode();
  assert.equal(HH.state.nightOverride, false, '켜진 상태에서 누르면 끈다');
});

test('프론트 v2 — 데모 모드 되돌리기·과거 시점 보정', async () => {
  const { sandbox } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;

  await HH.timerAction('feeding', 'log', { amountMl: 90, mode: 'formula' });
  assert.ok(HH.state.timers.feeding.lastRecordedAt);
  assert.equal(HH.state.timers.feeding.history.at(-1).mode, 'formula');
  assert.equal(HH.state.timers.feeding.undoable, true);

  await HH.undoTimerNow('all');
  assert.equal(HH.state.timers.feeding.lastRecordedAt, null);
  assert.equal(HH.state.timers.feeding.history.length, 0);

  await HH.timerAction('feeding', 'start');
  await HH.backdateTimer('feeding', 5);
  const elapsed = Date.parse(HH.state.timers.feeding.startedAt);
  assert.ok(Date.now() - elapsed >= 5 * MINUTE - 1000, `보정된 시작: ${HH.state.timers.feeding.startedAt}`);
});

test('프론트 v2 — 기록 시트가 수유·기저귀 구분 칩을 보여 준다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;

  HH.logTimerNow('diaper');
  assert.equal(byId.get('log-sheet').hidden, false);
  assert.equal(byId.get('log-diaper-kind').hidden, false);
  assert.equal(byId.get('log-feed-mode').hidden, true);
  assert.equal(byId.get('log-feed-side').hidden, true);
  assert.equal(byId.get('log-backdate').hidden, false);
  HH.closeLogSheet();

  HH.logTimerNow('feeding');
  assert.equal(byId.get('log-feed-mode').hidden, false);
  assert.equal(byId.get('log-feed-side').hidden, false);
  assert.equal(byId.get('log-diaper-kind').hidden, true);
  assert.ok(byId.get('log-amounts').innerHTML.includes('data-amount="120"'));
  HH.closeLogSheet();
});

test('프론트 v2 — 빠른 음성 칩과 실시간 인식 표시', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;

  HH.renderVoiceChips();
  const chips = byId.get('voice-chips').innerHTML;
  assert.ok(chips.includes('data-act="voice:chip"'));
  assert.ok(chips.includes('분유 120ml 먹였어'));

  HH.showVoiceLive('기는 말: 기저귀 응가', 0.32);
  assert.equal(byId.get('voice-live').hidden, false);
  assert.match(byId.get('voice-live-text').textContent, /기저귀 응가/);
  assert.equal(byId.get('voice-live-conf').textContent.startsWith('인식'), true);
  assert.equal(byId.get('voice-live-conf').dataset.level, 'low');
});

test('프론트 v2 — 실서버 연동: 기록·요약·되돌리기', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const liveFetch = (url, init) => fetch(server.base + url, init);
  const { sandbox } = createHarness(html, { fetch: liveFetch });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const HH = sandbox.HomeHub;
  assert.equal(HH.state.backend, 'live');

  const diaper = await HH.handleText('기저귀 응가 갈았어');
  assert.equal(diaper.handled, true);
  assert.equal(HH.state.timers.diaper.history.at(-1).diaper, 'poop');

  const fed = await HH.handleText('분유 백이십 미리 먹였어');
  assert.equal(fed.handled, true);
  assert.equal(HH.state.timers.feeding.history.at(-1).amountMl, 120);

  const stats = HH.localBabyStats();
  assert.equal(stats.today.feeding.totalMl, 120);
  assert.equal(stats.today.diaper.poop, 1);

  const undo = await HH.undoTimerNow('all');
  assert.equal(undo.ok, true);
  assert.equal(HH.state.timers.feeding.lastRecordedAt, null);

  const asked = await HH.handleText('마지막 수유 언제야?');
  assert.equal(asked.handled, true);
  assert.match(asked.speech, /수유/);
});
