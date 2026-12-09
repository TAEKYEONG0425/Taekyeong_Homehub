/**
 * 홈허브 → 타임트리 쓰기(양방향) 테스트.
 * - `+ 추가`(POST /api/schedule)와 음성(/api/voice)이 같은 길로 타임트리에 **종일** 일정을 올린다
 * - 종일 스키마(all_day·UTC 자정 start_at=end_at·attendees·label_id·category)와 CSRF 처리
 * - 기본 대상 달력은 고른 달력 중 첫 번째(태경 님 기준 1번 공유 달력), 설정으로 바꿀 수 있다
 * - 쓰기 실패·세션 만료 때 홈허브 일정은 잃지 않고 사유만 알린다
 * - 올린 일정은 다음 동기화와 겹치지 않는다
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness, startTestServer } from './helpers.mjs';
import { dayStamp } from '../lib/dday.mjs';
import { upsertTimetreeEvent, snapshotDay } from '../lib/schedule.mjs';
import { parseVoice } from '../lib/voice-parser.mjs';

const TZ = 'Asia/Seoul';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TODAY = dayStamp(Date.now(), TZ);
const TOMORROW = dayStamp(Date.now() + 86_400_000, TZ);
const LOVER = '98714789';
const WORK = '99496067';
const ME = '54203725';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function htmlResponse(html, status = 200) {
  return new Response(html, { status, headers: { 'content-type': 'text/html' } });
}

const CSRF_PAGE = '<html><head><meta name="csrf-token" content="tok-123"></head><body></body></html>';

function ttCalendars() {
  return [
    {
      id: Number(LOVER),
      name: '캘린더',
      author_id: 53237856,
      purpose: 'lover',
      calendar_labels: [{ id: 1 }, { id: 2 }],
    },
    {
      id: Number(WORK),
      name: '캘린더',
      author_id: Number(ME),
      purpose: 'work_schedule',
      calendar_labels: [{ id: 5 }, { id: 6 }],
    },
  ];
}

/**
 * 타임트리 웹 API 목업 — 읽기(목록·동기화)와 쓰기(새 일정)를 모두 흉내 낸다.
 * flags: { createStatus: [422, 200] } 처럼 POST 응답을 차례로 지정할 수 있다.
 */
function makeTimetreeFetch({ flags = {}, eventsByCalendar = {} } = {}) {
  const calls = [];
  const created = [];
  let createCount = 0;
  const impl = async (url, init = {}) => {
    const raw = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    calls.push({ url: raw, method, body: init.body ? JSON.parse(init.body) : null, headers: init.headers || {} });
    const parsed = new URL(raw);

    if (parsed.pathname === '/api/v1/user') return jsonResponse({ user: { id: Number(ME), name: '김태경' } });
    if (parsed.pathname === '/api/v1/calendars') return jsonResponse({ calendars: ttCalendars(), since: 1 });

    if (/^\/calendars\/[^/]+\/events\/new$/.test(parsed.pathname)) return htmlResponse(CSRF_PAGE);

    const create = /^\/api\/v1\/calendar\/([^/]+)\/event$/.exec(parsed.pathname);
    if (create && method === 'POST') {
      createCount += 1;
      const statuses = Array.isArray(flags.createStatus) ? flags.createStatus : [200];
      const status = statuses[Math.min(createCount - 1, statuses.length - 1)];
      if (status !== 200) return jsonResponse({ error: { code: -1, message: 'failed to api request', params: {} } }, status);
      const body = JSON.parse(init.body);
      const event = {
        id: `ev${createCount}abcdef0123456789abcdef012345`,
        uuid: `ev${createCount}abcdef0123456789abcdef012345`,
        calendar_id: Number(create[1]),
        category: body.category,
        type: body.type,
        author_id: Number(ME),
        title: body.title,
        all_day: body.all_day,
        start_at: body.start_at,
        end_at: body.end_at,
        start_timezone: body.start_timezone,
        end_timezone: body.end_timezone,
        label_id: body.label_id,
        note: body.note,
        attendees: body.attendees,
        deactivated_at: null,
      };
      created.push(event);
      return jsonResponse({ event, rebalanced: null });
    }

    const sync = /^\/api\/v1\/calendar\/([^/]+)\/events\/sync$/.exec(parsed.pathname);
    if (sync) {
      const id = sync[1];
      const list = [...(eventsByCalendar[id] || []), ...created.filter((event) => String(event.calendar_id) === id)];
      return jsonResponse({ since: 999, chunk: false, events: list });
    }
    return jsonResponse({ error: { code: -2, message: 'failed to api request' } }, 404);
  };
  impl.calls = calls;
  impl.created = created;
  return impl;
}

async function connectSession(s, { calendars = [LOVER, WORK], writeCalendar } = {}) {
  return s.post('/api/timetree/config', {
    mode: 'session',
    sessionCookie: '_session_id=test-session-1234567890',
    calendars,
    ...(writeCalendar === undefined ? {} : { writeCalendar }),
  });
}

/* ------------------------------------------------------------------ 테스트 */

test('일정 쓰기 — `+ 추가`가 타임트리에 종일 일정(all_day·UTC 자정)으로 올라간다', async (t) => {
  const fetchImpl = makeTimetreeFetch();
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());

  const config = await connectSession(s);
  assert.equal(config.status, 200, JSON.stringify(config.body));

  const res = await s.post('/api/schedule', { title: '치과', date: TOMORROW, time: '15:00' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.match(res.body.message, /타임트리/);
  assert.match(res.body.message, /종일/);
  assert.equal(res.body.item.source, 'timetree');
  assert.equal(res.body.item.time, null);
  assert.equal(res.body.timetree.pushed, true);

  const posts = fetchImpl.calls.filter((call) => call.method === 'POST' && call.url.endsWith('/event'));
  assert.equal(posts.length, 1, '새 일정 POST는 한 번이어야 합니다.');
  const [post] = posts;
  assert.ok(post.url.includes(`/api/v1/calendar/${LOVER}/event`), `기본 대상 달력은 1번(${LOVER})이어야 합니다: ${post.url}`);
  const body = post.body;
  assert.equal(body.all_day, true);
  assert.equal(body.title, '치과');
  const utcMidnight = Date.UTC(Number(TOMORROW.slice(0, 4)), Number(TOMORROW.slice(5, 7)) - 1, Number(TOMORROW.slice(8, 10)));
  assert.equal(body.start_at, utcMidnight);
  assert.equal(body.end_at, utcMidnight, '종일 일정은 start_at과 end_at이 같아야 합니다.');
  assert.equal(body.start_timezone, 'UTC');
  assert.equal(body.end_timezone, 'UTC');
  assert.equal(body.category, 1);
  assert.equal(body.label_id, 1, '대상 달력의 첫 라벨을 씁니다.');
  assert.deepEqual(body.attendees, [ME], '작성자(내 사용자 id)를 넣어야 타임트리가 받습니다.');
  assert.deepEqual(body.recurrences, []);
  assert.deepEqual(body.alerts, []);
  assert.deepEqual(body.attachment, { virtual_user_attendees: [] });
  assert.equal(post.headers['x-csrf-token'], 'tok-123');
  assert.equal(String(post.headers['content-type']).includes('application/json'), true);

  // 화면(오늘 일정)에는 그 날의 일정이 하나만 — 손일정이 겹쳐 남지 않는다.
  const day = await s.get(`/api/schedule?date=${TOMORROW}`);
  assert.equal(day.body.events.length, 1);
  assert.equal(day.body.events[0].source, 'timetree');
  assert.equal(day.body.events[0].allDay, true);
});

test('일정 쓰기 — 다음 동기화가 같은 일정을 다시 받아 와도 중복이 생기지 않는다', async (t) => {
  const fetchImpl = makeTimetreeFetch();
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());
  await connectSession(s);

  const added = await s.post('/api/schedule', { title: '병원', date: TOMORROW });
  assert.equal(added.status, 201);
  const sync = await s.post('/api/timetree/sync');
  assert.equal(sync.status, 200, JSON.stringify(sync.body));

  const day = await s.get(`/api/schedule?date=${TOMORROW}`);
  assert.equal(day.body.events.length, 1, '동기화 뒤에도 한 건이어야 합니다.');
  assert.equal(day.body.events[0].source, 'timetree');
  assert.equal(day.body.events[0].title, '병원');
});

test('일정 쓰기 — 연동이 꺼져 있으면 홈허브에만 저장하고 타임트리는 부르지 않는다', async (t) => {
  const fetchImpl = makeTimetreeFetch();
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());

  const res = await s.post('/api/schedule', { title: '장보기', date: TODAY, time: '10:00' });
  assert.equal(res.status, 201);
  assert.equal(res.body.item.source, 'manual');
  assert.equal(res.body.timetree.pushed, false);
  assert.match(res.body.message, /담았어요/);
  assert.equal(fetchImpl.calls.length, 0, '연동이 꺼져 있으면 바깥 요청을 하지 않습니다.');
});

test('일정 쓰기 — 타임트리가 거절해도 홈허브 일정은 남기고 사유만 알린다', async (t) => {
  const fetchImpl = makeTimetreeFetch({ flags: { createStatus: [500] } });
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());
  await connectSession(s);

  const res = await s.post('/api/schedule', { title: '회의', date: TODAY });
  assert.equal(res.status, 201);
  assert.equal(res.body.item.source, 'manual');
  assert.ok(res.body.warning, '실패 사유를 함께 알려야 합니다.');
  assert.match(res.body.message, /올리지 못했어요/);
  const day = await s.get(`/api/schedule?date=${TODAY}`);
  assert.equal(day.body.events.length, 1, '사용자가 쓴 일정은 잃지 않습니다.');
  assert.equal(day.body.events[0].title, '회의');
});

test('일정 쓰기 — 422면 CSRF 토큰을 새로 받아 한 번 더 시도한다', async (t) => {
  const fetchImpl = makeTimetreeFetch({ flags: { createStatus: [422, 200] } });
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());
  await connectSession(s);

  const res = await s.post('/api/schedule', { title: '약속', date: TODAY });
  assert.equal(res.status, 201);
  assert.match(res.body.message, /타임트리에 종일 일정으로 올렸어요/);
  const posts = fetchImpl.calls.filter((call) => call.method === 'POST' && call.url.endsWith('/event'));
  assert.equal(posts.length, 2);
  const csrfPages = fetchImpl.calls.filter((call) => call.url.endsWith('/events/new'));
  assert.equal(csrfPages.length, 2, '두 번째 시도 전에 토큰을 다시 받아야 합니다.');
});

test('일정 쓰기 — 세션이 만료(401)되면 재연결 필요로 표시하고 홈허브 일정은 지킨다', async (t) => {
  const fetchImpl = makeTimetreeFetch({ flags: { createStatus: [401] } });
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());
  await connectSession(s);

  const res = await s.post('/api/schedule', { title: '세션만료', date: TODAY });
  assert.equal(res.status, 201);
  assert.equal(res.body.item.source, 'manual');
  assert.ok(res.body.warning);

  const status = await s.get('/api/timetree/status');
  assert.equal(status.body.needsReconnect, true);
});

test('일정 쓰기 — 설정한 달력으로 올리고 그 달력의 라벨을 쓴다', async (t) => {
  const fetchImpl = makeTimetreeFetch();
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());
  const config = await connectSession(s, { writeCalendar: WORK });
  assert.equal(config.status, 200, JSON.stringify(config.body));

  const res = await s.post('/api/schedule', { title: '업무', date: TODAY });
  assert.equal(res.status, 201);
  const post = fetchImpl.calls.find((call) => call.method === 'POST' && call.url.endsWith('/event'));
  assert.ok(post.url.includes(`/api/v1/calendar/${WORK}/event`));
  assert.equal(post.body.label_id, 5, '고른 달력의 라벨을 써야 합니다.');
  const status = await s.get('/api/timetree/status');
  assert.equal(status.body.write.calendarId, WORK);
  assert.equal(status.body.write.auto, false);
});

test('일정 쓰기 — 상태 응답은 기본 대상 달력(자동=1번)을 마스킹 없이 알려 준다', async (t) => {
  const fetchImpl = makeTimetreeFetch();
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());
  await connectSession(s);

  const status = await s.get('/api/timetree/status');
  assert.equal(status.body.write.ready, true);
  assert.equal(status.body.write.auto, true);
  assert.equal(status.body.write.calendarId, LOVER);
  assert.ok(!JSON.stringify(status.body).includes('test-session-1234567890'), '세션 쿠키는 어떤 응답에도 나가지 않습니다.');
});

test('일정 쓰기 — 대상 달력은 달력 목록에 있는 것만 받는다', async (t) => {
  const s = await startTestServer({ fetchImpl: makeTimetreeFetch() });
  t.after(() => s.close());
  await connectSession(s);
  const bad = await s.post('/api/timetree/config', { writeCalendar: 'zzz!!' });
  assert.equal(bad.status, 400);
  const unknown = await s.post('/api/timetree/config', { writeCalendar: '12345678' });
  assert.equal(unknown.status, 400);
});

test('일정 반영 단위 — 한 건만 즉시 반영하고 다른 일정은 지우지 않는다', () => {
  const state = { events: [] };
  const first = upsertTimetreeEvent(state, { externalId: 'tt:1:a', title: '기존', date: TODAY, allDay: true }, { scope: '1' });
  assert.equal(first.ok, true);
  assert.equal(first.added, true);
  const second = upsertTimetreeEvent(state, { externalId: 'tt:1:b', title: '새 일정', date: TODAY, allDay: true }, { scope: '1' });
  assert.equal(second.added, true);
  assert.equal(state.events.length, 2, '다른 일정을 지우면 안 됩니다.');

  const again = upsertTimetreeEvent(state, { externalId: 'tt:1:a', title: '고친 이름', date: TODAY, allDay: true }, { scope: '1', now: Date.now() });
  assert.equal(again.added, false);
  assert.equal(state.events.length, 2);
  assert.equal(again.item.title, '고친 이름');
  assert.equal(snapshotDay(state, { date: TODAY }).events.length, 2);
});

test('음성 — "내일 병원 일정 추가해줘"가 종일 일정으로 등록된다', async (t) => {
  const fetchImpl = makeTimetreeFetch();
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());
  await connectSession(s);

  const res = await s.post('/api/voice', { text: '내일 병원 일정 추가해줘' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.ok, true);
  assert.equal(res.body.commands[0].route, 'schedule');
  assert.equal(res.body.commands[0].params.date, TOMORROW);
  assert.equal(res.body.commands[0].params.title, '병원');
  assert.match(res.body.speech, /타임트리/);

  const day = await s.get(`/api/schedule?date=${TOMORROW}`);
  assert.equal(day.body.events.length, 1);
  assert.equal(day.body.events[0].title, '병원');
  assert.equal(day.body.events[0].source, 'timetree');
});

test('음성 — 일정 추가가 아닌 말은 일정으로 알아듣지 않는다', async (t) => {
  const s = await startTestServer({ fetchImpl: makeTimetreeFetch() });
  t.after(() => s.close());

  for (const text of ['오늘 일정 알려줘', '일정 지워줘', '아무말이나 하는 문장']) {
    const res = await s.post('/api/voice', { text });
    assert.equal(res.body.ok, false, `"${text}"는 일정 추가가 아니어야 합니다.`);
    assert.equal(res.body.handled, false);
  }
});

test('일정 쓰기 — 보관 기간(180일)보다 오래된 타임트리 일정은 매 동기화마다 새로 세지 않는다', async (t) => {
  const oldStart = Date.parse('2025-01-05T00:00:00Z');
  const todayStart = Date.parse(`${TODAY}T00:00:00Z`);
  const events = [
    { id: 'old1', title: '작년 일정', all_day: true, start_at: oldStart, end_at: oldStart, deactivated_at: null },
    { id: 'new1', title: '오늘 일정', all_day: true, start_at: todayStart, end_at: todayStart, deactivated_at: null },
  ];
  const fetchImpl = makeTimetreeFetch({ eventsByCalendar: { [LOVER]: events } });
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());
  await connectSession(s);

  const first = await s.post('/api/timetree/sync');
  assert.equal(first.status, 200);
  assert.equal(first.body.counts.added, 1, '보관 기간 안의 일정만 셉니다.');
  assert.equal(first.body.counts.total, 1);

  const second = await s.post('/api/timetree/sync');
  assert.equal(second.body.counts.added, 0, '두 번째 동기화는 새 일정이 없어야 합니다.');
  assert.equal(second.body.counts.updated, 0);
  assert.equal(second.body.counts.total, 1);

  const day = await s.get(`/api/schedule?date=${TODAY}`);
  assert.deepEqual(day.body.events.map((event) => event.title), ['오늘 일정']);
});

test('화면 — 「일정을 올릴 달력」 목록과 지금 올라가는 달력을 보여 준다', async () => {
  const { sandbox, byId } = createHarness(HTML);
  const HH = sandbox.HomeHub;
  HH.state.timetree = {
    mode: 'session',
    enabled: true,
    label: '연동됨',
    needsReconnect: false,
    intervalMinutes: 15,
    calendars: [
      { id: LOVER, name: '캘린더', selected: true },
      { id: WORK, name: '업무', selected: true },
    ],
    selectedCalendars: [LOVER, WORK],
    write: { ready: true, auto: true, calendarId: LOVER, calendarName: '캘린더' },
    session: { saved: true, masked: '_session_id=••••' },
    ics: { kind: 'url', configured: false },
    lastSyncText: '12월 10일 04:16',
    count: 114,
    next: [],
  };
  HH.renderTimetree();

  const options = byId.get('timetree-write-calendar').innerHTML;
  assert.ok(options.includes(`value="${LOVER}"`), options);
  assert.ok(options.includes(`value="${WORK}"`), options);
  assert.match(options, /자동/);
  assert.match(byId.get('timetree-write-state').textContent, /종일 일정으로 올라가요/);
  assert.match(byId.get('timetree-write-state').textContent, /캘린더/);

  // 직접 고른 달력이 있으면 그 달력이 선택된 채로 보인다.
  HH.state.timetree = { ...HH.state.timetree, write: { ready: true, auto: false, calendarId: WORK, calendarName: '업무' } };
  HH.renderTimetree();
  assert.equal(byId.get('timetree-write-calendar').value, WORK);
});

test('음성 파서 — 날짜 표현과 일정 이름을 갈라 낸다', () => {
  const nowMs = Date.parse(`${TODAY}T09:00:00+09:00`);
  const add = (n) => dayStamp(nowMs + n * 86_400_000, TZ);
  const parse = (text) => parseVoice(text, { nowMs, timeZone: TZ });

  const cases = [
    ['내일 병원 일정 추가해줘', add(1), '병원'],
    ['모레 회의 일정 등록해', add(2), '회의'],
    ['글피 약속 일정 잡아줘', add(3), '약속'],
    ['오늘 저녁 약속 일정 추가', TODAY, '저녁 약속'],
    ['일정에 우유 사기 추가해줘', TODAY, '우유 사기'],
    ['내일 오후 3시 치과 일정 추가해줘', add(1), '치과'],
  ];
  for (const [text, date, title] of cases) {
    const parsed = parse(text);
    assert.equal(parsed.ok, true, text);
    assert.equal(parsed.commands[0].route, 'schedule', text);
    assert.equal(parsed.commands[0].params.date, date, text);
    assert.equal(parsed.commands[0].params.title, title, text);
  }

  const monthDay = parse('12월 25일 성탄절 일정 추가해줘');
  assert.equal(monthDay.commands[0].params.date, `${TODAY.slice(0, 4)}-12-25`);
  assert.equal(monthDay.commands[0].params.title, '성탄절');

  const inDays = parse('3일 뒤 병원 일정 넣어줘');
  assert.equal(inDays.commands[0].params.date, add(3));
  assert.equal(inDays.commands[0].params.title, '병원');
});
