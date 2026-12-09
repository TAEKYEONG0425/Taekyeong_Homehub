/**
 * 타임트리(TimeTree) 일정 동기화 테스트.
 * - ICS 파싱(종일·시간·UTC·여러 날·반복)
 * - ICS 주소/업로드 동기화, 수동 일정 보존, 추가·수정·삭제 반영
 * - 세션 모드(목업 fetch)·청크 이어받기·세션 만료(재연결 필요) 시 캐시 유지
 * - 비밀값(세션 쿠키·ICS 원문 주소) 미노출, 보안 403·413·415
 * - SSRF 방어(프로토콜·루프백·사설·링크로컬·DNS 리바인딩·리다이렉트)
 * - 캘린더 선택 해제·연동 끔·방식 전환 시 타임트리 일정 정리
 * - 대기 화면 '오늘의 일정'의 TimeTree 배지·상태 표시
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer, createHarness } from './helpers.mjs';
import { dayStamp } from '../lib/dday.mjs';
import { parseIcs, humanSyncTime, assertSafeIcsUrl, isBlockedIp, isBlockedHostName } from '../lib/timetree.mjs';
import { pruneTimetreeEvents } from '../lib/schedule.mjs';

const KB = 1024;
const TZ = 'Asia/Seoul';
const TODAY = dayStamp(Date.now(), TZ);
const compact = TODAY.replace(/-/g, ''); // 20261210
const tomorrow = dayStamp(Date.now() + 86_400_000, TZ);

/* --------------------------------------------------------------- 도우미 */

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** 타임트리 웹 API를 흉내 내는 fetch. flags로 세션 만료를 흉내 낸다. */
function makeTimetreeFetch({ calendars = [], eventsByCalendar = {}, flags = {} } = {}) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    if (flags.unauthorized) {
      return jsonResponse({ error: { code: -1, message: 'unauthorized' } }, 401);
    }
    const parsed = new URL(String(url));
    if (parsed.pathname === '/api/v1/calendars') return jsonResponse({ calendars, since: 1 });
    const match = /\/api\/v1\/calendar\/([^/]+)\/events\/sync$/.exec(parsed.pathname);
    if (match) {
      const id = decodeURIComponent(match[1]);
      const events = eventsByCalendar[id] || [];
      if (flags.chunk) {
        const since = Number(parsed.searchParams.get('since') || 0);
        if (!since) return jsonResponse({ since: 111, chunk: true, events: events.slice(0, 1) });
        return jsonResponse({ since: 222, chunk: false, events: events.slice(1) });
      }
      return jsonResponse({ since: 999, chunk: false, events });
    }
    return jsonResponse({ error: { code: -404, message: 'not found' } }, 404);
  };
  impl.calls = calls;
  impl.flags = flags;
  return impl;
}

function ttEvent({ id, title, startAt, endAt = null, allDay = false, note = null, deactivated = false }) {
  return {
    id,
    title,
    all_day: allDay,
    start_at: startAt,
    end_at: endAt === null ? startAt : endAt,
    start_timezone: 'Asia/Seoul',
    end_timezone: 'Asia/Seoul',
    note,
    recurrences: [],
    recurring_uuid: null,
    deactivated_at: deactivated ? '2026-12-10T00:00:00.000Z' : null,
  };
}

function at(hourMinute) {
  return Date.parse(`${TODAY}T${hourMinute}:00+09:00`);
}

/** ICS 서버 — body를 바꿔 가며 갱신·삭제를 흉내 낸다. state.hits는 받은 요청 수, state.redirect는 첫 요청만 302. */
async function startIcsServer() {
  const state = { body: '', status: 200, hits: 0, redirect: null };
  const server = http.createServer((req, res) => {
    state.hits += 1;
    if (state.redirect && state.hits === 1) {
      res.writeHead(302, { location: state.redirect });
      res.end();
      return;
    }
    res.writeHead(state.status, { 'content-type': 'text/calendar; charset=utf-8' });
    res.end(state.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    get url() {
      return `${this.base}/calendar.ics?token=ics-secret-token-1234`;
    },
    state,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function buildIcs(events) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//taekyeong-homehub//test//KO'];
  for (const event of events) {
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${event.uid}`);
    lines.push(`SUMMARY:${event.title}`);
    if (event.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${event.start}`);
      if (event.end) lines.push(`DTEND;VALUE=DATE:${event.end}`);
    } else {
      lines.push(`DTSTART;TZID=${TZ}:${event.start}`);
      if (event.end) lines.push(`DTEND;TZID=${TZ}:${event.end}`);
    }
    if (event.rrule) lines.push(`RRULE:${event.rrule}`);
    if (event.exdate) lines.push(`EXDATE;TZID=${TZ}:${event.exdate}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

/** raw HTTP 요청 — Origin·Content-Type·큰 본문을 그대로 넣기 위해. */
function send(base, { method = 'POST', path: pathname = '/', headers = {}, body = null } = {}) {
  const url = new URL(base + pathname);
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        agent: false,
        headers: {
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, body: parsed });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.end(payload);
    else req.end();
  });
}

/* ------------------------------------------------------------- 1. ICS 파싱 */

test('타임트리 — ICS 파싱: 종일·시간·UTC·여러 날·반복(RRULE/EXDATE)', () => {
  const now = Date.parse('2026-12-10T01:00:00+09:00');
  const text = buildIcs([
    { uid: 'weekly@test', title: '주간 회의', start: '20261207T100000', end: '20261207T110000', rrule: 'FREQ=WEEKLY;INTERVAL=1;COUNT=5', exdate: '20261221T100000' },
    { uid: 'utc@test', title: 'UTC 일정', start: '20261210T043000Z', end: '20261210T053000Z' },
    { uid: 'trip@test', title: '가족 여행', start: '20261209', end: '20261212', allDay: true },
    { uid: 'allday@test', title: '종일 준비', start: '20261210', allDay: true },
  ]);
  const events = parseIcs(text, { now, timeZone: TZ });
  const byTitle = new Map();
  for (const event of events) byTitle.set(event.title, [...(byTitle.get(event.title) || []), event]);

  // 반복: 12/7 → 12/14 → (12/21 제외) → 12/28 → 1/4
  const weekly = byTitle.get('주간 회의').map((event) => event.date);
  assert.deepEqual(weekly, ['2026-12-07', '2026-12-14', '2026-12-28', '2027-01-04']);
  assert.equal(byTitle.get('주간 회의')[0].time, '10:00');
  assert.ok(byTitle.get('주간 회의')[0].externalId.includes('#2026-12-07T10:00'), '반복 일정은 발생일별 externalId를 쓴다');

  // UTC 04:30Z = 13:30 KST
  assert.equal(byTitle.get('UTC 일정')[0].date, '2026-12-10');
  assert.equal(byTitle.get('UTC 일정')[0].time, '13:30');

  // 여러 날 종일: DTEND는 배타적 → 마지막 날은 12/11
  assert.equal(byTitle.get('가족 여행')[0].allDay, true);
  assert.equal(byTitle.get('가족 여행')[0].date, '2026-12-09');
  assert.equal(byTitle.get('가족 여행')[0].endDate, '2026-12-11');

  // 종일 일정은 time이 null
  assert.equal(byTitle.get('종일 준비')[0].time, null);
  assert.equal(byTitle.get('종일 준비')[0].allDay, true);
});

/* ------------------------------------------------------- 2. ICS 주소 동기화 */

test('타임트리 — ICS 주소 동기화: 수동 일정 보존, 추가·수정·삭제 반영', async (t) => {
  const ics = await startIcsServer();
  ics.state.body = buildIcs([
    { uid: 'a@test', title: '어린이집 하원', start: `${compact}T150000`, end: `${compact}T160000` },
    { uid: 'b@test', title: '저녁 약속', start: `${compact}T190000` },
  ]);
  const s = await startTestServer();
  t.after(async () => {
    await s.close();
    await ics.close();
  });

  // 손으로 넣은 일정 — 동기화가 건드리면 안 된다.
  const manual = await s.post('/api/schedule', { title: '병원 예약', time: '10:30' });
  assert.equal(manual.status, 201, JSON.stringify(manual.body));

  const config = await s.post('/api/timetree/config', { mode: 'ics', icsUrl: ics.url, intervalMinutes: 15 });
  assert.equal(config.status, 200, JSON.stringify(config.body));
  assert.equal(config.body.ok, true);
  assert.equal(config.body.timetree.mode, 'ics');
  assert.equal(config.body.timetree.enabled, true);
  assert.equal(config.body.timetree.intervalMinutes, 15);
  assert.equal(config.body.timetree.ics.configured, true);
  // ICS 주소의 토큰은 응답에 원문으로 나가면 안 된다.
  assert.ok(!JSON.stringify(config.body).includes('ics-secret-token-1234'), 'ICS 원문 주소가 노출됐습니다.');
  assert.match(config.body.timetree.ics.urlMasked, /^http:\/\/127\.0\.0\.1:\d+\/…/);

  const sync = await s.post('/api/schedule/sync');
  assert.equal(sync.status, 200, sync.text);
  assert.equal(sync.body.ok, true, JSON.stringify(sync.body));
  assert.equal(sync.body.counts.added, 2);
  assert.equal(sync.body.timetree.label, '연동됨');
  assert.ok(sync.body.timetree.lastSyncText, '마지막 동기화 시각 문구가 있어야 합니다.');

  const todayList = await s.get('/api/schedule');
  const titles = todayList.body.events.map((event) => event.title);
  assert.deepEqual(titles, ['병원 예약', '어린이집 하원', '저녁 약속']);
  const timetreeEvent = todayList.body.events.find((event) => event.title === '어린이집 하원');
  assert.equal(timetreeEvent.source, 'timetree');
  assert.ok(timetreeEvent.externalId.includes('a@test'));
  assert.equal(timetreeEvent.endTime, '16:00');

  // 타임트리 일정은 홈허브에서 직접 고치거나 지울 수 없다(타임트리 앱에서).
  const blocked = await s.post(`/api/schedule/${timetreeEvent.id}`, { title: '바꿔 보기' });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'timetree_readonly');
  const blockedDelete = await s.post(`/api/schedule/${timetreeEvent.id}/delete`);
  assert.equal(blockedDelete.status, 409);

  // 타임트리 쪽 변경: 하원 제목 수정, 저녁 약속 삭제, 새 일정 추가
  ics.state.body = buildIcs([
    { uid: 'a@test', title: '어린이집 하원(엄마)', start: `${compact}T150000`, end: `${compact}T160000` },
    { uid: 'c@test', title: '분유 사기', start: `${compact}T203000` },
  ]);
  const second = await s.post('/api/timetree/sync');
  assert.equal(second.body.ok, true, JSON.stringify(second.body));
  assert.deepEqual(second.body.counts, { added: 1, updated: 1, removed: 1, total: 2 });

  const after = await s.get('/api/schedule');
  assert.deepEqual(after.body.events.map((event) => event.title), ['병원 예약', '어린이집 하원(엄마)', '분유 사기']);
  assert.ok(after.body.events.some((event) => event.title === '병원 예약' && event.source === 'manual'), '수동 일정이 사라졌습니다.');
});

/* --------------------------------------------------------- 3. 세션 모드 */

test('타임트리 — 세션 모드: 캘린더 선택·청크 이어받기·쿠키 마스킹', async (t) => {
  const fetchImpl = makeTimetreeFetch({
    calendars: [
      { id: 111, name: '우리 가족' },
      { id: 222, name: '규리 공유' },
    ],
    eventsByCalendar: {
      111: [
        ttEvent({ id: 'e1', title: '예방접종', startAt: at('09:30') }),
        ttEvent({ id: 'e2', title: '유치원 상담', startAt: at('14:00'), endAt: at('15:00'), note: '선생님과 30분' }),
      ],
      222: [ttEvent({ id: 'e3', title: '다른 캘린더 일정', startAt: at('11:00') })],
    },
    flags: { chunk: true },
  });
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());

  const cookie = '_session_id=secret-session-abc123-XYZ';
  const config = await s.post('/api/timetree/config', {
    mode: 'session',
    sessionCookie: cookie,
    calendars: ['111'],
  });
  assert.equal(config.status, 200, JSON.stringify(config.body));
  assert.equal(config.body.timetree.session.saved, true);
  assert.match(config.body.timetree.session.masked, /_session_id=••••/);
  assert.ok(!JSON.stringify(config.body).includes('secret-session-abc123-XYZ'), '세션 쿠키가 응답에 노출됐습니다.');
  assert.deepEqual(config.body.calendars.map((item) => item.name), ['우리 가족', '규리 공유']);
  assert.deepEqual(config.body.calendars.filter((item) => item.selected).map((item) => item.id), ['111']);

  // 세션 파일은 data/ 안에 0600으로 저장된다.
  const sessionFile = path.join(s.dataDir, 'timetree-session.json');
  assert.ok(fs.existsSync(sessionFile));
  assert.equal(fs.statSync(sessionFile).mode & 0o777, 0o600);

  const sync = await s.post('/api/timetree/sync');
  assert.equal(sync.body.ok, true, JSON.stringify(sync.body));
  assert.equal(sync.body.counts.total, 2, '청크(chunk) 응답을 since로 이어 받아야 합니다.');
  assert.ok(fetchImpl.calls.some((call) => call.includes('since=')), '두 번째 페이지를 since로 요청해야 합니다.');

  const todayList = await s.get('/api/schedule');
  assert.deepEqual(todayList.body.events.map((event) => event.title), ['예방접종', '유치원 상담']);
  assert.ok(!todayList.body.events.some((event) => event.title === '다른 캘린더 일정'), '고르지 않은 캘린더가 섞였습니다.');
  assert.equal(todayList.body.events[1].note, '선생님과 30분');

  const status = await s.get('/api/timetree/status');
  assert.equal(status.body.label, '연동됨');
  assert.equal(status.body.count, 2);
  assert.ok(!JSON.stringify(status.body).includes('secret-session-abc123-XYZ'));
  assert.ok(!JSON.stringify(status.body).includes('ics-secret'));

  // 요약은 /api/status와 /api/standby에도 실린다.
  const full = await s.get('/api/status');
  assert.equal(full.body.timetree.label, '연동됨');
  assert.ok(!JSON.stringify(full.body).includes('secret-session-abc123-XYZ'));
  const standby = await s.get('/api/standby');
  assert.equal(standby.body.timetree.mode, 'session');
  assert.equal(standby.body.timetree.count, 2);
  assert.ok(Array.isArray(standby.body.timetree.next));
});

/* -------------------------------------------------- 4. 세션 만료 방어 */

test('타임트리 — 세션 만료(401)면 재연결 필요만 표시하고 캐시·수동 일정은 지킨다', async (t) => {
  const fetchImpl = makeTimetreeFetch({
    calendars: [{ id: 111, name: '우리 가족' }],
    eventsByCalendar: { 111: [ttEvent({ id: 'e1', title: '예방접종', startAt: at('09:30') })] },
  });
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());

  await s.post('/api/schedule', { title: '손으로 넣은 일정', time: '08:00' });
  await s.post('/api/timetree/config', { mode: 'session', sessionCookie: '_session_id=valid-session-abcdef' });
  const first = await s.post('/api/timetree/sync');
  assert.equal(first.body.ok, true, JSON.stringify(first.body));

  // 세션 만료
  fetchImpl.flags.unauthorized = true;
  const expired = await s.post('/api/schedule/sync');
  assert.equal(expired.status, 200);
  assert.equal(expired.body.ok, false);
  assert.equal(expired.body.code, 'auth');
  assert.equal(expired.body.needsReconnect, true);
  assert.match(expired.body.message, /로그인|만료|다시/);

  const status = await s.get('/api/timetree/status');
  assert.equal(status.body.label, '재연결 필요');
  assert.equal(status.body.needsReconnect, true);
  assert.match(status.body.lastError.message, /만료/);

  // 캐시된 타임트리 일정과 수동 일정은 그대로 남아야 한다.
  const todayList = await s.get('/api/schedule');
  assert.deepEqual(todayList.body.events.map((event) => event.title), ['손으로 넣은 일정', '예방접종']);
  const standby = await s.get('/api/standby');
  assert.equal(standby.body.timetree.needsReconnect, true);
  assert.equal(standby.body.timetree.count, 1);

  // 새 쿠키를 넣고 다시 동기화하면 이어서 '연동됨'으로 돌아온다.
  fetchImpl.flags.unauthorized = false;
  const reconnect = await s.post('/api/timetree/config', { sessionCookie: '_session_id=new-valid-session-abcdef' });
  assert.equal(reconnect.body.ok, true);
  assert.equal(reconnect.body.timetree.needsReconnect, false);
  const again = await s.post('/api/timetree/sync');
  assert.equal(again.body.ok, true, JSON.stringify(again.body));
  assert.equal((await s.get('/api/timetree/status')).body.label, '연동됨');
});

/* ------------------------------------------------------ 5. 설정 검증 */

test('타임트리 — 설정 검증: 모드·주기·ICS 주소·캘린더·쿠키', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const badMode = await s.post('/api/timetree/config', { mode: 'google' });
  assert.equal(badMode.status, 400);
  assert.equal(badMode.body.code, 'invalid_mode');

  for (const minutes of [0, 4, 2000, 'abc']) {
    const res = await s.post('/api/timetree/config', { mode: 'off', intervalMinutes: minutes });
    assert.equal(res.status, 400, `주기 ${minutes}가 통과했습니다.`);
    assert.equal(res.body.code, 'invalid_interval');
  }

  const badUrl = await s.post('/api/timetree/config', { mode: 'ics', icsUrl: 'ftp://example.com/a.ics' });
  assert.equal(badUrl.status, 400);
  assert.equal(badUrl.body.code, 'invalid_ics_url');

  const missingIcs = await s.post('/api/timetree/config', { mode: 'ics' });
  assert.equal(missingIcs.status, 400);
  assert.equal(missingIcs.body.code, 'ics_missing');

  const badCalendars = await s.post('/api/timetree/config', { calendars: 'all' });
  assert.equal(badCalendars.status, 400);
  assert.equal(badCalendars.body.code, 'invalid_calendars');

  const badCookie = await s.post('/api/timetree/config', { mode: 'session', sessionCookie: 'short' });
  assert.equal(badCookie.status, 400);
  assert.equal(badCookie.body.code, 'invalid_session');

  const badIcsText = await s.post('/api/timetree/config', { mode: 'ics', icsText: '그냥 텍스트' });
  assert.equal(badIcsText.status, 400);
  assert.equal(badIcsText.body.code, 'invalid_ics');

  const off = await s.post('/api/timetree/config', { mode: 'off' });
  assert.equal(off.body.ok, true);
  assert.equal(off.body.timetree.enabled, false);
  assert.equal(off.body.timetree.label, '연동 안 함');
});

/* -------------------------------------------------- 6. 수동 동기화 별칭 */

test('타임트리 — 연동이 꺼져 있으면 동기화는 안내만 하고, /api/schedule/sync도 같은 응답', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const a = await s.post('/api/timetree/sync');
  assert.equal(a.status, 200);
  assert.equal(a.body.ok, false);
  assert.equal(a.body.code, 'disabled');
  assert.match(a.body.message, /꺼져/);

  const b = await s.post('/api/schedule/sync');
  assert.equal(b.status, 200);
  assert.equal(b.body.ok, false);
  assert.equal(b.body.code, 'disabled');
  // '/sync'는 일정 id로 해석되지 않는다(404/409 아님).
  assert.equal(b.body.message, a.body.message);
});

/* --------------------------------------------------------- 7. 보안 */

test('타임트리 — 설정·동기화 POST도 403·415·413 규칙을 지킨다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());
  const origin = s.base;

  for (const pathname of ['/api/timetree/config', '/api/timetree/sync', '/api/schedule/sync']) {
    const wrongType = await send(s.base, { path: pathname, headers: { 'content-type': 'text/plain' }, body: '{"mode":"off"}' });
    assert.equal(wrongType.status, 415, `${pathname} 415`);
    assert.equal(wrongType.body.ok, false);

    const evil = await send(s.base, { path: pathname, headers: { origin: 'https://evil.example' }, body: { mode: 'off' } });
    assert.equal(evil.status, 403, `${pathname} 403`);
    assert.equal(evil.headers['access-control-allow-origin'], undefined);

    const crossSite = await send(s.base, { path: pathname, headers: { 'sec-fetch-site': 'cross-site' }, body: { mode: 'off' } });
    assert.equal(crossSite.status, 403, `${pathname} cross-site 403`);
  }

  const same = await send(s.base, {
    path: '/api/timetree/config',
    headers: { origin, 'sec-fetch-site': 'same-origin' },
    body: { mode: 'off' },
  });
  assert.equal(same.status, 200, same.text);
  assert.equal(same.headers['access-control-allow-origin'], origin);

  const big = JSON.stringify({ mode: 'ics', icsText: 'x'.repeat(240 * KB) });
  const tooLarge = await send(s.base, { path: '/api/timetree/config', body: big });
  assert.equal(tooLarge.status, 413, tooLarge.text);
  assert.match(tooLarge.body.message, /너무 커요/);

  const status = await send(s.base, { method: 'GET', path: '/api/timetree/status', headers: { origin: 'https://evil.example' } });
  assert.equal(status.status, 200);
  assert.equal(status.headers['access-control-allow-origin'], undefined);
});

/* ------------------------------------------------------- 8. ICS 업로드 */

test('타임트리 — .ics 업로드(icsText) 저장과 동기화', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());
  const ics = buildIcs([{ uid: 'upload@test', title: '업로드 일정', start: `${compact}T120000` }]);

  const saved = await s.post('/api/timetree/config', { mode: 'ics', icsText: ics });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.timetree.ics.kind, 'upload');
  assert.equal(saved.body.timetree.ics.configured, true);
  assert.ok(fs.existsSync(path.join(s.dataDir, 'timetree-upload.ics')), '올린 ICS 파일이 data/에 저장되지 않았습니다.');
  // 가족 일정이 든 파일은 소유자만 읽는다(0600).
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(s.dataDir, 'timetree-upload.ics')).mode & 0o777, 0o600);
  }

  const sync = await s.post('/api/schedule/sync');
  assert.equal(sync.body.ok, true, JSON.stringify(sync.body));
  const todayList = await s.get('/api/schedule');
  assert.deepEqual(todayList.body.events.map((event) => event.title), ['업로드 일정']);

  // 업로드 파일을 새로 바꾸면 이전 일정은 지워지고 새 일정이 들어온다.
  const replacement = buildIcs([{ uid: 'upload2@test', title: '새 업로드 일정', start: `${compact}T130000` }]);
  await s.post('/api/timetree/config', { icsText: replacement });
  const second = await s.post('/api/schedule/sync');
  assert.equal(second.body.ok, true, JSON.stringify(second.body));
  const after = await s.get('/api/schedule');
  assert.deepEqual(after.body.events.map((event) => event.title), ['새 업로드 일정']);
});

/* ------------------------------------------------ 9. 실패해도 캐시 유지 */

test('타임트리 — ICS 주소가 죽어도 캐시 일정을 지우지 않고 한국어로 안내한다', async (t) => {
  const ics = await startIcsServer();
  ics.state.body = buildIcs([{ uid: 'keep@test', title: '지켜야 할 일정', start: `${compact}T170000` }]);
  const s = await startTestServer();
  t.after(async () => {
    await s.close();
    await ics.close();
  });

  await s.post('/api/timetree/config', { mode: 'ics', icsUrl: ics.url });
  assert.equal((await s.post('/api/schedule/sync')).body.ok, true);
  await ics.close();

  const failed = await s.post('/api/schedule/sync');
  assert.equal(failed.status, 200);
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.code, 'network');
  assert.match(failed.body.message, /연결하지 못했어요/);
  assert.equal(failed.body.timetree.lastError.code, 'network');

  const todayList = await s.get('/api/schedule');
  assert.deepEqual(todayList.body.events.map((event) => event.title), ['지켜야 할 일정']);
  const status = await s.get('/api/timetree/status');
  assert.equal(status.body.label, '연결 문제');
  assert.equal(status.body.count, 1);
});

/* ------------------------------------------- 10. 프론트 — TimeTree 표시 */

test('대기 화면 — 타임트리 일정 배지·동기화 상태·재연결 필요 표시', async () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const { sandbox, byId } = createHarness(html);
  const HH = sandbox.HomeHub;

  HH.applyStandby({
    date: TODAY,
    dday: [],
    schedule: {
      date: TODAY,
      events: [
        { id: 'e1', title: '어린이집 하원', date: TODAY, time: '15:00', source: 'timetree', externalId: 'tt:111:e1' },
        { id: 'e2', title: '손으로 넣은 일정', date: TODAY, time: '08:00', source: 'manual' },
        { id: 'e3', title: '캠핑', date: dayStamp(Date.now() - 86_400_000, TZ), endDate: tomorrow, time: null, source: 'timetree' },
      ],
    },
    photos: [],
    timetree: { mode: 'session', enabled: true, label: '연동됨', needsReconnect: false, lastSyncText: '12월 10일 09:30', count: 2, next: [] },
  });

  assert.equal(HH.state.timetree.label, '연동됨');
  const todayHtml = byId.get('today-list').innerHTML;
  assert.ok(todayHtml.includes('today-tag'), 'TimeTree 배지가 없습니다.');
  assert.ok(todayHtml.includes('data-source="timetree"'), '타임트리 일정 구분이 없습니다.');
  assert.equal(byId.get('today-count').textContent, '3');
  assert.deepEqual(HH.todayEvents().map((event) => event.title), ['손으로 넣은 일정', '어린이집 하원', '캠핑']);

  const source = byId.get('today-source');
  assert.equal(source.hidden, false);
  assert.match(source.textContent, /TimeTree/);
  assert.match(source.textContent, /09:30/);

  // 세션 만료는 조용히 '재연결 필요'만.
  HH.applyStandby({
    date: TODAY,
    schedule: { date: TODAY, events: [{ id: 'e1', title: '어린이집 하원', date: TODAY, time: '15:00', source: 'timetree' }] },
    photos: [],
    timetree: { mode: 'session', enabled: true, label: '재연결 필요', needsReconnect: true, lastSyncText: '12월 9일 21:00', count: 1, next: [], lastError: { code: 'auth', message: '타임트리 로그인이 만료됐어요.' } },
  });
  assert.equal(source.textContent, 'TimeTree · 재연결 필요');
  assert.equal(source.dataset.state, 'warn');
  assert.equal(byId.get('today-count').textContent, '1');
});

test('타임트리 — 화면의 상태 문구(사람이 읽는 한국어)', () => {
  assert.equal(humanSyncTime('2026-12-10T00:30:00.000Z', TZ), '12월 10일 09:30');
  assert.equal(humanSyncTime(null, TZ), null);
});

/* ================================================== 11. SSRF 방어 — 단위 */

test('타임트리 — SSRF: 루프백·사설·링크로컬·다른 프로토콜은 어떤 표기로도 막는다', async () => {
  const blocked = [
    'http://localhost:8787/index.html',
    'http://LOCALHOST/x.ics',
    'http://app.localhost/x.ics',
    'http://homeassistant.local/x.ics',
    'http://printer.internal/x.ics',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://127.0.0.1:8787/index.html',
    'http://127.1.2.3/x.ics',
    'http://0.0.0.0/x.ics',
    'http://10.0.0.5/x.ics',
    'http://172.16.4.2/x.ics',
    'http://172.31.255.254/x.ics',
    'http://192.168.0.10/x.ics',
    'http://169.254.169.254/opc/v2/instance/',
    'http://100.64.0.9/x.ics',
    'http://2130706433/x.ics', // 10진수 표기 — URL이 127.0.0.1로 정규화한다
    'http://[::1]/x.ics',
    'http://[::ffff:127.0.0.1]/x.ics',
    'http://[fe80::1]/x.ics',
    'http://[fd00::1]/x.ics',
    'ftp://example.com/a.ics',
    'file:///etc/passwd',
    'gopher://example.com/x.ics',
    'javascript:alert(1)',
  ];
  for (const url of blocked) {
    const result = await assertSafeIcsUrl(url);
    assert.equal(result.ok, false, `${url} 가 통과했습니다.`);
    assert.ok(['blocked_ics_url', 'invalid_ics_url'].includes(result.code), `${url} 코드 ${result.code}`);
  }

  // IP 판정 자체도 확인한다(IPv4 매핑 IPv6 포함).
  assert.equal(isBlockedIp('127.0.0.1'), true);
  assert.equal(isBlockedIp('169.254.169.254'), true);
  assert.equal(isBlockedIp('::ffff:7f00:1'), true);
  assert.equal(isBlockedIp('fe80::1%eth0'), true);
  assert.equal(isBlockedIp('93.184.216.34'), false);
  assert.equal(isBlockedIp('2606:4700::1111'), false);
  assert.equal(isBlockedIp('calendar.example.com'), null);
  assert.equal(isBlockedHostName('app.localhost'), true);
  assert.equal(isBlockedHostName('calendar.example.com'), false);
});

test('타임트리 — SSRF: 이름은 실제 IP까지 확인하고, 하나라도 안쪽이면 요청하지 않는다', async () => {
  const publicV4 = async () => [{ address: '93.184.216.34', family: 4 }];
  const ok = await assertSafeIcsUrl('https://calendar.example.com/feed.ics', { lookup: publicV4 });
  assert.equal(ok.ok, true, JSON.stringify(ok));

  const publicV6 = await assertSafeIcsUrl('https://calendar.example.com/feed.ics', {
    lookup: async () => [{ address: '2606:4700::1111', family: 6 }],
  });
  assert.equal(publicV6.ok, true);

  const mixed = await assertSafeIcsUrl('https://calendar.example.com/feed.ics', {
    lookup: async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '192.168.0.5', family: 4 },
    ],
  });
  assert.equal(mixed.ok, false);
  assert.equal(mixed.code, 'blocked_ics_url');

  const dnsFail = await assertSafeIcsUrl('https://nope.example.com/feed.ics', {
    lookup: async () => {
      throw new Error('ENOTFOUND');
    },
  });
  assert.equal(dnsFail.ok, false);
  assert.equal(dnsFail.code, 'ics_dns');

  // 기본값(허용 목록 없음) — 프로덕션 기본은 '모두 차단'이다.
  const loopback = await assertSafeIcsUrl('http://127.0.0.1:8787/x.ics');
  assert.equal(loopback.ok, false);
  assert.equal(loopback.code, 'blocked_ics_url');

  // 테스트 전용 허용 목록을 넘겼을 때만 그 호스트가 열리고, 다른 사설 주소는 여전히 막힌다.
  const allowed = await assertSafeIcsUrl('http://127.0.0.1:8787/x.ics', { allowHosts: ['127.0.0.1'] });
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
  const other = await assertSafeIcsUrl('http://10.0.0.5/x.ics', { allowHosts: ['127.0.0.1'] });
  assert.equal(other.ok, false);
});

/* ============================================ 12. SSRF 방어 — 실제 동작 */

test('타임트리 — SSRF: 안쪽 주소는 설정 저장 때 400으로 거절하고 요청을 보내지 않는다', async (t) => {
  const ics = await startIcsServer();
  ics.state.body = buildIcs([{ uid: 'leak@test', title: '새면 안 되는 일정', start: `${compact}T100000` }]);
  const s = await startTestServer({ allowLocalIcs: false });
  t.after(async () => {
    await s.close();
    await ics.close();
  });

  // LAN에서 설정을 바꿀 수 있는 사람이 홈허브 자신에게 GET을 보내는 경우(검수에서 재현된 경로).
  const loopback = await s.post('/api/timetree/config', { mode: 'ics', icsUrl: ics.url, syncNow: true });
  assert.equal(loopback.status, 400, loopback.text);
  assert.equal(loopback.body.code, 'blocked_ics_url');
  assert.match(loopback.body.message, /안쪽|사설|로컬/);
  assert.equal(ics.state.hits, 0, '막힌 주소로 실제 요청이 나갔습니다.');

  // 클라우드 메타데이터 주소.
  const metadata = await s.post('/api/timetree/config', { mode: 'ics', icsUrl: 'http://169.254.169.254/opc/v2/instance/' });
  assert.equal(metadata.status, 400);
  assert.equal(metadata.body.code, 'blocked_ics_url');

  // 이름으로 우회하는 경우.
  const name = await s.post('/api/timetree/config', { mode: 'ics', icsUrl: 'http://localhost:8787/index.html' });
  assert.equal(name.status, 400);
  assert.equal(name.body.code, 'blocked_ics_url');
});

test('타임트리 — SSRF: 공개 이름이 사설 IP로 풀리면 동기화를 막는다(DNS 리바인딩)', async (t) => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return new Response(buildIcs([{ uid: 'rebind@test', title: '사설로 풀린 일정', start: `${compact}T100000` }]), {
      status: 200,
      headers: { 'content-type': 'text/calendar' },
    });
  };
  const s = await startTestServer({
    fetchImpl,
    lookupImpl: async () => [{ address: '10.0.0.7', family: 4 }],
  });
  t.after(() => s.close());

  const config = await s.post('/api/timetree/config', { mode: 'ics', icsUrl: 'https://ics.example.com/feed.ics' });
  assert.equal(config.status, 200, config.text);

  const sync = await s.post('/api/schedule/sync');
  assert.equal(sync.body.ok, false, JSON.stringify(sync.body));
  assert.equal(sync.body.code, 'blocked_ics_url');
  assert.match(sync.body.message, /안쪽|사설/);
  assert.deepEqual(calls, [], '사설 IP로 풀리는 이름으로 요청을 보냈습니다.');
  assert.deepEqual((await s.get('/api/schedule')).body.events, []);
});

test('타임트리 — SSRF: 리다이렉트는 매 홉을 검사하고 3홉을 넘으면 읽지 않는다', async (t) => {
  // 실제 서버(undici fetch)에서 안쪽 주소로 넘기는 리다이렉트는 따라가지 않는다.
  const ics = await startIcsServer();
  ics.state.body = buildIcs([{ uid: 'hop@test', title: '따라오면 안 되는 일정', start: `${compact}T100000` }]);
  ics.state.redirect = 'http://169.254.169.254/latest/meta-data/';
  const s = await startTestServer();
  t.after(async () => {
    await s.close();
    await ics.close();
  });

  await s.post('/api/timetree/config', { mode: 'ics', icsUrl: ics.url });
  const sync = await s.post('/api/schedule/sync');
  assert.equal(sync.body.ok, false, JSON.stringify(sync.body));
  assert.equal(sync.body.code, 'blocked_ics_url');
  assert.equal(ics.state.hits, 1, '첫 홉만 요청해야 합니다.');
  assert.deepEqual((await s.get('/api/schedule')).body.events, []);

  // 같은 호스트를 계속 도는 리다이렉트도 무한히 따라가지 않는다.
  const loopCalls = [];
  const loopFetch = async (url) => {
    loopCalls.push(String(url));
    return new Response('', { status: 302, headers: { location: '/again.ics' } });
  };
  const s2 = await startTestServer({ fetchImpl: loopFetch });
  t.after(() => s2.close());
  await s2.post('/api/timetree/config', { mode: 'ics', icsUrl: 'http://127.0.0.1:9/start.ics' });
  const looped = await s2.post('/api/schedule/sync');
  assert.equal(looped.body.ok, false, JSON.stringify(looped.body));
  assert.equal(looped.body.code, 'blocked_ics_url');
  assert.match(looped.body.message, /넘어가/);
  assert.ok(loopCalls.length <= 4, `리다이렉트를 ${loopCalls.length}번 따라갔습니다.`);
});

test('타임트리 — SSRF: 검사를 통과한 리다이렉트는 그대로 따라가며 일정을 읽는다', async (t) => {
  const ics = await startIcsServer();
  ics.state.body = buildIcs([{ uid: 'redirect@test', title: '넘어온 일정', start: `${compact}T140000` }]);
  ics.state.redirect = '/moved/calendar.ics';
  const s = await startTestServer();
  t.after(async () => {
    await s.close();
    await ics.close();
  });

  await s.post('/api/timetree/config', { mode: 'ics', icsUrl: ics.url });
  const sync = await s.post('/api/schedule/sync');
  assert.equal(sync.body.ok, true, JSON.stringify(sync.body));
  assert.equal(sync.body.counts.added, 1);
  assert.equal(ics.state.hits, 2, '리다이렉트를 따라 두 번 요청해야 합니다.');
  assert.deepEqual((await s.get('/api/schedule')).body.events.map((event) => event.title), ['넘어온 일정']);
});

/* ============================================ 13. 선택 해제·끔·전환 정리 */

test('타임트리 — 일정 정리 단위: 수동 일정은 지키고, 모르는 상태(keepRefs null)에서는 지우지 않는다', () => {
  const state = {
    events: [
      { id: 'e1', title: '손으로 넣은 일정', date: TODAY, time: '08:00', source: 'manual' },
      { id: 'e2', title: '111 일정', date: TODAY, time: '09:00', source: 'timetree', sourceRef: '111', externalId: 'a' },
      { id: 'e3', title: '222 일정', date: TODAY, time: '10:00', source: 'timetree', sourceRef: '222', externalId: 'b' },
      { id: 'e4', title: 'ics 일정', date: TODAY, time: '11:00', source: 'timetree', sourceRef: 'ics', externalId: 'c' },
    ],
  };
  assert.deepEqual(pruneTimetreeEvents(state, { keepRefs: null }), { removed: 0, refs: [] });
  assert.equal(state.events.length, 4);

  const half = pruneTimetreeEvents(state, { keepRefs: ['111'] });
  assert.deepEqual(half, { removed: 2, refs: ['222', 'ics'] });
  assert.deepEqual(state.events.map((event) => event.title), ['손으로 넣은 일정', '111 일정']);

  const all = pruneTimetreeEvents(state, { keepRefs: [] });
  assert.deepEqual(all, { removed: 1, refs: ['111'] });
  assert.deepEqual(state.events.map((event) => event.title), ['손으로 넣은 일정']);
  assert.equal(state.events[0].source, 'manual');
});

test('타임트리 — 캘린더 선택을 끄면 그 캘린더 일정이 동기화 없이 바로 사라진다(수동 일정 유지)', async (t) => {
  const fetchImpl = makeTimetreeFetch({
    calendars: [
      { id: 111, name: '우리 가족' },
      { id: 222, name: '규리 공유' },
    ],
    eventsByCalendar: {
      111: [ttEvent({ id: 'e1', title: '어린이집 하원', startAt: at('09:00') })],
      222: [ttEvent({ id: 'e2', title: '규리 약속', startAt: at('11:00') })],
    },
  });
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());

  await s.post('/api/schedule', { title: '병원 예약', time: '10:30' });
  await s.post('/api/timetree/config', { mode: 'session', sessionCookie: '_session_id=abcdef-123456' });
  assert.equal((await s.post('/api/timetree/sync')).body.ok, true);

  const before = await s.get('/api/schedule');
  assert.deepEqual(before.body.events.map((event) => event.title), ['어린이집 하원', '병원 예약', '규리 약속']);
  assert.equal((await s.get('/api/timetree/status')).body.count, 2);

  // 222 선택 해제 — 저장만으로 즉시 정리된다(동기화를 부르지 않는다).
  const config = await s.post('/api/timetree/config', { mode: 'session', calendars: ['111'] });
  assert.equal(config.status, 200, config.text);
  assert.equal(config.body.removedEvents, 1);
  assert.deepEqual(config.body.events.map((event) => event.title), ['어린이집 하원', '병원 예약']);
  assert.deepEqual(config.body.timetree.selectedCalendars, ['111']);
  assert.equal(config.body.timetree.count, 1);

  const after = await s.get('/api/schedule');
  assert.deepEqual(after.body.events.map((event) => event.title), ['어린이집 하원', '병원 예약']);
  assert.ok(after.body.events.some((event) => event.source === 'manual'), '수동 일정이 사라졌습니다.');

  // 서버를 다시 띄워도 정리된 상태가 남아 있어야 한다(저장 확인).
  await s.close({ cleanup: false });
  const restarted = await startTestServer({ dataDir: s.dataDir, fetchImpl });
  t.after(() => restarted.close());
  assert.deepEqual((await restarted.get('/api/schedule')).body.events.map((event) => event.title), ['어린이집 하원', '병원 예약']);

  // 빈 목록은 '전체'라는 뜻 — 지우지 않는다.
  await restarted.post('/api/timetree/config', { calendars: [] });
  assert.equal((await restarted.get('/api/timetree/status')).body.count, 1);

  // 연동을 끄면 남은 타임트리 일정도 모두 정리되고, 수동 일정만 남는다.
  const off = await restarted.post('/api/timetree/config', { mode: 'off' });
  assert.equal(off.body.removedEvents, 1);
  assert.deepEqual(off.body.events.map((event) => event.title), ['병원 예약']);
  assert.deepEqual((await restarted.get('/api/schedule')).body.events.map((event) => event.title), ['병원 예약']);
  assert.equal((await restarted.get('/api/timetree/status')).body.count, 0);
});

test('타임트리 — 방식(session→ics)을 바꾸면 이전 캘린더 일정은 남지 않는다', async (t) => {
  const fetchImpl = makeTimetreeFetch({
    calendars: [{ id: 111, name: '우리 가족' }],
    eventsByCalendar: { 111: [ttEvent({ id: 'e1', title: '세션 일정', startAt: at('09:00') })] },
  });
  const s = await startTestServer({ fetchImpl });
  t.after(() => s.close());

  await s.post('/api/schedule', { title: '손으로 넣은 일정', time: '08:00' });
  await s.post('/api/timetree/config', { mode: 'session', sessionCookie: '_session_id=abcdef-123456' });
  assert.equal((await s.post('/api/timetree/sync')).body.ok, true);
  assert.deepEqual((await s.get('/api/schedule')).body.events.map((event) => event.title), ['손으로 넣은 일정', '세션 일정']);

  const ics = buildIcs([{ uid: 'ics@test', title: 'ICS 일정', start: `${compact}T130000` }]);
  const switched = await s.post('/api/timetree/config', { mode: 'ics', icsText: ics });
  assert.equal(switched.status, 200, switched.text);
  assert.equal(switched.body.removedEvents, 1);
  assert.deepEqual(switched.body.events.map((event) => event.title), ['손으로 넣은 일정']);
  assert.equal(switched.body.timetree.count, 0);

  const sync = await s.post('/api/schedule/sync');
  assert.equal(sync.body.ok, true, JSON.stringify(sync.body));
  assert.deepEqual((await s.get('/api/schedule')).body.events.map((event) => event.title), ['손으로 넣은 일정', 'ICS 일정']);
});
