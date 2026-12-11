/**
 * 앞으로 7일 일정 + 금콩이 D-day 기본값 + 육아 타이머 프리셋.
 *
 * - 일정: D+0(오늘) ~ D+6은 들어가고 D-1·D+7은 빠지는지, 날짜 배지('오늘'/'내일'/'12/13(일)')와
 *   Asia/Seoul 자정 경계, 여러 날 일정이 한 번만 들어가는지.
 * - D-day: 처음 켜면 '금콩이 만나는 날'(2027-05-31)이 담기고, 사용자가 저장한 D-day는 건드리지 않는지.
 * - 타이머: 수유·수면·기저귀·유축·목욕 다섯 프리셋의 순서·이름·분량, 예전 저장 데이터 호환,
 *   그리고 PR #41의 리셋·오늘 기록 타임라인이 그대로 도는지.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestServer, createHarness, tempDir } from './helpers.mjs';
import {
  WEEK_DAYS,
  addDays,
  daysBetween,
  snapshotUpcoming,
  weekDayLabel,
  weekWindow,
} from '../lib/schedule.mjs';
import { diffDaysFromToday, dayStamp } from '../lib/dday.mjs';
import {
  TIMER_DEFS,
  createDefaultTimers,
  logTimer,
  normalizeTimers,
  resetTimer,
  snapshotTimer,
} from '../lib/timers.mjs';
import { buildTodayTimeline } from '../lib/today-timeline.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const DAY = 86_400_000;
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];
const GEUMKONG = '금콩이 만나는 날';

/** 2026-12-11(금) 09:00 KST — 대기 화면 기준 시각. */
const NOW = Date.parse('2026-12-11T09:00:00+09:00');

function evt(id, date, time = null, extra = {}) {
  return { id, title: id, date, time, source: 'manual', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...extra };
}

function dateIn(days, at = Date.now()) {
  return dayStamp(at + days * DAY, 'Asia/Seoul');
}

/* ------------------------------------------------------------ 7일 창 계산 */

test('7일 일정 — 오늘(D+0)부터 D+6까지, D-1·D+7은 빠진다', () => {
  const window = weekWindow({ now: NOW, timeZone: 'Asia/Seoul' });
  assert.equal(window.days, WEEK_DAYS);
  assert.equal(window.from, '2026-12-11');
  assert.equal(window.to, '2026-12-17');
  assert.equal(window.next, '2026-12-18');

  const state = {
    events: [
      evt('어제', '2026-12-10', '10:00'),
      evt('오늘', '2026-12-11', '09:30'),
      evt('D+6', '2026-12-17', '18:00'),
      evt('D+7', '2026-12-18', '08:00'),
      evt('다음 달', '2027-01-05'),
    ],
  };
  const week = snapshotUpcoming(state, { now: NOW, timeZone: 'Asia/Seoul' });
  assert.deepEqual(week.events.map((event) => event.title), ['오늘', 'D+6']);
  assert.equal(week.from, window.from);
  assert.equal(week.to, window.to);
  assert.deepEqual(week.events.map((event) => event.dayOffset), [0, 6]);
});

test('7일 일정 — 날짜 배지는 오늘·내일·12/13(일) 형식', () => {
  assert.equal(weekDayLabel('2026-12-11', '2026-12-11'), '오늘');
  assert.equal(weekDayLabel('2026-12-12', '2026-12-11'), '내일');
  assert.equal(weekDayLabel('2026-12-13', '2026-12-11'), '12/13(일)');
  assert.equal(weekDayLabel('2026-12-17', '2026-12-11'), '12/17(목)');
  // 2027년으로 넘어가도 월/일만 보여 준다.
  assert.equal(weekDayLabel('2027-01-02', '2026-12-31'), '1/2(토)');

  const state = { events: [evt('내일 병원', '2026-12-12', '10:00'), evt('일요일', '2026-12-13')] };
  const week = snapshotUpcoming(state, { now: NOW, timeZone: 'Asia/Seoul' });
  assert.deepEqual(week.events.map((event) => event.dayLabel), ['내일', '12/13(일)']);
  assert.deepEqual(week.events.map((event) => event.weekday), ['토', '일']);
});

test('7일 일정 — Asia/Seoul 자정 경계에서 하루가 밀리지 않는다', () => {
  // 2026-12-11 23:30 KST = UTC 14:30 — 아직 12/11이다.
  const lateNight = Date.parse('2026-12-11T14:30:00Z');
  assert.equal(weekWindow({ now: lateNight, timeZone: 'Asia/Seoul' }).from, '2026-12-11');
  // 30분 뒤(12/12 00:00 KST)에는 창이 12/12부터 시작한다 — 12/11 일정은 빠진다.
  const afterMidnight = Date.parse('2026-12-11T15:30:00Z');
  const window = weekWindow({ now: afterMidnight, timeZone: 'Asia/Seoul' });
  assert.equal(window.from, '2026-12-12');
  assert.equal(window.to, '2026-12-18');
  const week = snapshotUpcoming({ events: [evt('어제', '2026-12-11'), evt('D+6', '2026-12-18'), evt('D+7', '2026-12-19')] }, {
    now: afterMidnight,
    timeZone: 'Asia/Seoul',
  });
  assert.deepEqual(week.events.map((event) => event.title), ['D+6']);
  assert.equal(week.events[0].dayLabel, '12/18(금)');
});

test('7일 일정 — 여러 날 일정은 한 번만, 이미 시작한 일정은 오늘로 묶는다', () => {
  const state = {
    events: [
      evt('캠핑', '2026-12-09', null, { endDate: '2026-12-12', allDay: true }),
      evt('워크숍', '2026-12-16', null, { endDate: '2026-12-18', allDay: true }),
    ],
  };
  const week = snapshotUpcoming(state, { now: NOW, timeZone: 'Asia/Seoul' });
  assert.equal(week.events.length, 2);
  const camping = week.events.find((event) => event.title === '캠핑');
  assert.equal(camping.dayOffset, 0);
  assert.equal(camping.dayLabel, '오늘');
  assert.equal(camping.ongoing, true);
  const workshop = week.events.find((event) => event.title === '워크숍');
  assert.equal(workshop.dayOffset, 5);
  assert.equal(workshop.dayLabel, '12/16(수)');
  assert.equal(workshop.ongoing, false);
});

test('7일 일정 — 날짜순, 같은 날은 시각순이고 종일 일정은 뒤로', () => {
  const state = {
    events: [
      evt('내일 아침', '2026-12-12', '08:00'),
      evt('오늘 저녁', '2026-12-11', '19:00'),
      evt('오늘 아침', '2026-12-11', '09:00'),
      evt('오늘 종일', '2026-12-11'),
    ],
  };
  const week = snapshotUpcoming(state, { now: NOW, timeZone: 'Asia/Seoul' });
  assert.deepEqual(week.events.map((event) => event.title), ['오늘 아침', '오늘 저녁', '오늘 종일', '내일 아침']);
});

test('7일 일정 — 날짜 계산 도우미는 달·연도 경계를 넘는다', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(addDays('2027-05-31', -1), '2027-05-30');
  assert.equal(daysBetween('2027-01-01', '2026-12-31'), 1);
  assert.equal(daysBetween('2026-12-11', '2026-12-11'), 0);
  assert.equal(addDays('nope', 3), null);
});

/* ----------------------------------------------------------------- API */

test('API — /api/schedule이 오늘치(events)와 이번 주(upcomingEvents)를 함께 준다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const todayEvent = await s.post('/api/schedule', { title: '오늘 회의', time: '09:00' });
  assert.equal(todayEvent.status, 201, JSON.stringify(todayEvent.body));
  assert.equal(todayEvent.body.days, 7);
  assert.equal(todayEvent.body.from, dateIn(0));
  assert.equal(todayEvent.body.to, dateIn(6));
  assert.ok(Array.isArray(todayEvent.body.upcomingEvents), '저장 응답에 upcomingEvents가 없습니다.');
  assert.ok(todayEvent.body.upcomingEvents.some((event) => event.title === '오늘 회의'));

  for (const [days, title] of [[1, '내일 일정'], [6, 'D+6 일정'], [7, 'D+7 일정']]) {
    const saved = await s.post('/api/schedule', { title, date: dateIn(days), time: '10:00' });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
  }

  const list = await s.get('/api/schedule');
  assert.equal(list.status, 200);
  // 기존 오늘치(events)는 그대로 오늘 것만.
  assert.deepEqual(list.body.events.map((event) => event.title), ['오늘 회의']);
  const titles = list.body.upcomingEvents.map((event) => event.title);
  assert.deepEqual(titles, ['오늘 회의', '내일 일정', 'D+6 일정']);
  assert.ok(!titles.includes('D+7 일정'), 'D+7 일정이 7일 목록에 들어갔습니다.');
  assert.deepEqual(list.body.upcomingEvents.map((event) => event.dayLabel), ['오늘', '내일', weekDayLabel(dateIn(6), dateIn(0))]);

  // 대기 화면(/api/standby)과 /api/status에도 같은 목록이 실린다.
  const standby = await s.get('/api/standby');
  assert.equal(standby.body.schedule.events.length, 1);
  assert.equal(standby.body.schedule.upcomingEvents.length, 3);
  assert.equal(standby.body.schedule.days, 7);

  const status = await s.get('/api/status');
  assert.equal(status.body.standby.schedule.upcomingEvents.length, 3);
  assert.equal(status.body.upcomingEvents.length, 3);
  assert.deepEqual(status.body.upcomingEvents.map((event) => event.dayLabel), ['오늘', '내일', weekDayLabel(dateIn(6), dateIn(0))]);
});

test('API — 수정·삭제 응답도 이번 주 목록을 다시 계산해 준다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const created = await s.post('/api/schedule', { title: '주말 나들이', date: dateIn(3), time: '11:00' });
  const id = created.body.item.id;
  assert.ok(created.body.upcomingEvents.some((event) => event.id === id));

  const edited = await s.post(`/api/schedule/${id}`, { date: dateIn(8) });
  assert.equal(edited.status, 200);
  assert.ok(!edited.body.upcomingEvents.some((event) => event.id === id), 'D+8로 옮긴 일정이 7일 목록에 남았습니다.');

  const back = await s.post(`/api/schedule/${id}`, { date: dateIn(2) });
  assert.ok(back.body.upcomingEvents.some((event) => event.id === id));

  const removed = await s.post(`/api/schedule/${id}/delete`);
  assert.equal(removed.status, 200);
  assert.ok(!removed.body.upcomingEvents.some((event) => event.id === id));

  // 날짜를 지정한 조회는 예전처럼 그 하루치만 준다(호환).
  await s.post('/api/schedule', { title: '날짜 조회', date: dateIn(2), time: '15:00' });
  const oneDay = await s.get(`/api/schedule?date=${dateIn(2)}`);
  assert.equal(oneDay.body.date, dateIn(2));
  assert.deepEqual(oneDay.body.events.map((event) => event.title), ['날짜 조회']);
});

/* -------------------------------------------------------------- 대기 화면 */

test('대기 화면 — 오늘 일정은 그대로, 이번 주는 날짜 배지로 따로 그린다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;
  const today = dateIn(0);
  const tomorrow = dateIn(1);

  HH.applyStandby({
    date: today,
    dday: [],
    schedule: {
      date: today,
      events: [{ id: 'e1', title: '오늘 회의', date: today, time: '09:00' }],
      days: 7,
      from: today,
      to: dateIn(6),
      upcomingEvents: [
        { id: 'e1', title: '오늘 회의', date: today, time: '09:00', dayDate: today, dayOffset: 0, dayLabel: '오늘' },
        { id: 'e2', title: '내일 병원', date: tomorrow, time: '10:00', dayDate: tomorrow, dayOffset: 1, dayLabel: '내일' },
      ],
    },
    photos: [],
  });

  const todayHtml = byId.get('today-list').innerHTML;
  assert.ok(todayHtml.includes('오늘 회의'), todayHtml);
  assert.equal(todayHtml.includes('내일 병원'), false, '오늘 목록에 내일 일정이 섞였습니다.');

  assert.equal(byId.get('week-block').hidden, false);
  assert.equal(byId.get('week-count').textContent, '1');
  const weekHtml = byId.get('week-list').innerHTML;
  assert.ok(weekHtml.includes('내일 병원'), weekHtml);
  assert.ok(weekHtml.includes('내일 10:00'), '날짜 배지에 요일·시각이 없습니다: ' + weekHtml);
  assert.equal(weekHtml.includes('오늘 회의'), false, '오늘 일정이 이번 주 목록에 또 들어갔습니다.');

  // 이번 주 목록에서 눌러도 그 일정이 수정 시트에 그대로 열린다.
  HH.handleAction('event:edit', { dataset: { act: 'event:edit', id: 'e2' } });
  assert.equal(byId.get('standby-form-title').value, '내일 병원');
  assert.equal(byId.get('standby-form-date').value, tomorrow);
});

test('대기 화면 — 이번 주 일정이 없으면 블록을 숨기고, 종일 일정도 배지에 보인다', async () => {
  const { sandbox, byId } = createHarness(html);
  const HH = sandbox.HomeHub;
  const today = dateIn(0);

  HH.applyStandby({
    date: today,
    dday: [],
    schedule: { date: today, events: [], upcomingEvents: [], days: 7 },
    photos: [],
  });
  assert.equal(byId.get('week-block').hidden, true);
  assert.equal(byId.get('today-empty').hidden, false);

  const dayAfter = dateIn(4);
  HH.applyStandby({
    date: today,
    dday: [],
    schedule: {
      date: today,
      events: [],
      upcomingEvents: [{ id: 'e3', title: '금콩이 방 정리', date: dayAfter, time: null, dayDate: dayAfter, dayOffset: 4, dayLabel: HH.weekDayLabelLocal(dayAfter, today) }],
    },
    photos: [],
  });
  assert.equal(byId.get('week-block').hidden, false);
  assert.match(byId.get('week-list').innerHTML, /종일/);
  assert.equal(byId.get('week-count').textContent, '1');
});

test('대기 화면 — 서버 목록이 없어도 화면이 직접 7일을 계산한다(데모·오프라인)', async () => {
  const { sandbox } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;
  const today = dateIn(0);
  const tomorrow = dateIn(1);
  const lastDay = dateIn(6);
  const afterWeek = dateIn(7);

  HH.state.events = [
    { id: 'a', title: '오늘', date: today, time: '09:00' },
    { id: 'b', title: '내일', date: tomorrow, time: '10:00' },
    { id: 'c', title: 'D+6', date: lastDay, time: null },
    { id: 'd', title: 'D+7', date: afterWeek, time: null },
    { id: 'e', title: '지난주', date: dateIn(-2), time: null },
  ];
  HH.state.upcomingEvents = [];

  const week = HH.upcomingEvents();
  assert.equal(week.map((event) => event.title).join('|'), '오늘|내일|D+6');
  assert.equal(week.map((event) => event.dayOffset).join(','), '0,1,6');
  assert.equal(HH.weekDayLabelLocal(tomorrow, today), '내일');
  assert.equal(HH.weekDayLabelLocal(lastDay, today), weekDayLabel(lastDay, today));
});

/* ------------------------------------------------------- 금콩이 D-day 기본값 */

test('D-day — 처음 켜면 금콩이 만나는 날(2027-05-31)이 기본으로 담긴다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const list = await s.get('/api/dday');
  const geumkong = list.body.items.find((item) => item.title === GEUMKONG);
  assert.ok(geumkong, '기본 D-day가 없습니다: ' + JSON.stringify(list.body.items));
  assert.equal(geumkong.date, '2027-05-31');
  assert.equal(geumkong.label, `D-${diffDaysFromToday('2027-05-31')}`);
  assert.equal(geumkong.icon, '👶');

  const standby = await s.get('/api/standby');
  assert.ok(standby.body.dday.some((item) => item.id === geumkong.id));
});

test('D-day — 사용자가 저장한 D-day는 덮어쓰지 않는다', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    version: 1,
    dday: [{ id: 'dday_trip', title: '푸꾸옥 여행', date: '2027-01-29', note: '규리랑' }],
  }));

  const s = await startTestServer({ dataDir: dir });
  t.after(() => s.close({ cleanup: false }));

  const list = await s.get('/api/dday');
  assert.deepEqual(list.body.items.map((item) => item.title), ['푸꾸옥 여행']);
  assert.equal(s.app.state.dday.length, 1);
});

test('D-day — 예전 홈허브의 빈 목록에는 한 번만 채우고, 사용자가 지우면 되살리지 않는다', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ version: 1, dday: [] }));

  const first = await startTestServer({ dataDir: dir });
  const seeded = await first.get('/api/dday');
  assert.equal(seeded.body.items.length, 1);
  assert.equal(seeded.body.items[0].title, GEUMKONG);
  const id = seeded.body.items[0].id;
  const removed = await first.post(`/api/dday/${id}/delete`);
  assert.equal(removed.body.ok, true);
  assert.equal(removed.body.items.length, 0);
  await first.close({ cleanup: false });

  // 다시 켜도 지운 기본 D-day가 되살아나지 않는다.
  const second = await startTestServer({ dataDir: dir });
  t.after(() => second.close({ cleanup: false }));
  const again = await second.get('/api/dday');
  assert.equal(again.body.items.length, 0, JSON.stringify(again.body.items));
});

/* ----------------------------------------------------- 육아 타이머 프리셋 */

test('타이머 — 수유·수면·기저귀·유축·목욕 다섯 프리셋 순서와 이름', () => {
  assert.deepEqual(TIMER_DEFS.map((def) => def.id), ['feeding', 'sleep', 'diaper', 'solid', 'bath']);
  assert.deepEqual(TIMER_DEFS.map((def) => def.label), ['수유', '수면', '기저귀', '유축·이유식', '목욕']);
  assert.deepEqual(TIMER_DEFS.map((def) => def.short), ['수유', '수면', '기저귀', '유축', '목욕']);
  const byId = Object.fromEntries(TIMER_DEFS.map((def) => [def.id, def]));
  assert.deepEqual(byId.feeding.amounts, [40, 60, 80, 100, 120, 160]);
  assert.deepEqual(byId.solid.amounts, [30, 50, 80, 100, 120]);
  assert.equal(byId.solid.intervalMinutes, 180);
  assert.equal(byId.bath.intervalMinutes, 1440);
  assert.equal(byId.solid.icon, '🥛');
});

test('타이머 — /api/config가 프리셋 이름·간격·분량을 그대로 준다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const res = await s.get('/api/config');
  assert.equal(res.status, 200);
  const timers = res.body.timers;
  assert.deepEqual(timers.map((timer) => timer.id), ['feeding', 'sleep', 'diaper', 'solid', 'bath']);
  assert.deepEqual(timers.map((timer) => timer.label), ['수유', '수면', '기저귀', '유축·이유식', '목욕']);
  const solid = timers.find((timer) => timer.id === 'solid');
  assert.deepEqual(solid.amounts, [30, 50, 80, 100, 120]);
  assert.equal(timers.find((timer) => timer.id === 'bath').amounts, undefined);
});

test('타이머 — 예전 저장 데이터(이유식·유축 시절)가 그대로 살아난다', () => {
  const saved = {
    solid: {
      running: false,
      elapsedMs: 0,
      lastRecordedAt: '2026-12-10T21:00:00.000Z',
      history: [
        { kind: 'log', at: '2026-12-10T21:00:00.000Z', amountMl: 80, mode: null, note: '유축' },
        { kind: 'start', at: '2026-12-10T20:00:00.000Z' },
      ],
    },
  };
  const timers = normalizeTimers(saved);
  const solid = timers.solid;
  assert.equal(solid.label, '유축·이유식');
  assert.equal(solid.short, '유축');
  assert.equal(solid.lastRecordedAt, '2026-12-10T21:00:00.000Z');
  assert.equal(solid.history.length, 2);
  assert.equal(solid.history[0].amountMl, 80);
  // 정의가 바뀌어도 다섯 개는 그대로고, 저장 안 된 타이머는 기본 상태로 채운다.
  assert.deepEqual(Object.keys(timers).sort(), ['bath', 'diaper', 'feeding', 'sleep', 'solid']);
});

test('타이머 — 유축 기록·리셋·오늘 타임라인이 PR #41 그대로 돈다', async () => {
  const T0 = NOW;
  const state = { timers: createDefaultTimers() };

  const logged = logTimer(state, 'solid', { at: T0, amountMl: 80 });
  assert.equal(logged.ok, true);
  assert.match(logged.message, /유축·이유식 80ml/);
  assert.equal(snapshotTimer(state.timers.solid, T0).status, 'idle');
  assert.ok(state.timers.solid.lastRecordedAt);

  const timeline = buildTodayTimeline(state, { now: T0, timeZone: 'Asia/Seoul' });
  const row = timeline.rows.find((entry) => entry.id === 'solid');
  assert.ok(row, '오늘 타임라인에 유축 기록이 없습니다.');
  assert.equal(row.label, '유축·이유식');
  assert.equal(row.count, 1);
  assert.equal(row.totalMl, 80);
  assert.match(timeline.summary, /유축·이유식 1번/);

  // 리셋은 다음 알림 근거를 지우되 오늘 기록은 남긴다(회귀 방지).
  const reset = resetTimer(state, 'solid', { at: T0 + 60_000 });
  assert.equal(reset.ok, true);
  assert.equal(state.timers.solid.lastRecordedAt, null);
  assert.equal(state.timers.solid.history.length, 1);
  assert.equal(buildTodayTimeline(state, { now: T0, timeZone: 'Asia/Seoul' }).rows.find((entry) => entry.id === 'solid').count, 1);
});

test('타이머 API — 유축(solid) 기록이 이름 그대로 응답에 실린다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const log = await s.post('/api/timers/solid/log', { amountMl: 90 });
  assert.equal(log.status, 200, JSON.stringify(log.body));
  assert.equal(log.body.ok, true);
  assert.equal(log.body.timer.label, '유축·이유식');
  assert.match(log.body.message, /90ml/);

  const status = await s.get('/api/timers');
  const solid = status.body.timers.find((timer) => timer.id === 'solid');
  assert.equal(solid.label, '유축·이유식');
  assert.equal(solid.short, '유축');
  assert.equal(status.body.timeline.rows.find((row) => row.id === 'solid').totalMl, 90);
});
