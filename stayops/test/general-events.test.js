// StayOps — 구글 캘린더 '일반 일정'(예약이 아닌 일정) 표시 테스트. Run: npm test
//  ① lib/calevents.js 단위: 분류(예약·연장·StayOps 표식 제외)·다일 일정·시간 일정·정렬·시간대·보관
//  ② 서버: webhook-sync → GET /api/status?date= · GET /api/calendar-events?date=
//  ③ 화면: 메모 바로 위 카드 + 날짜를 누르면 호실 카드판·미배정·일반 일정이 같이 갱신
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EV = require('../lib/calevents');
const VIEW = require('../public/calendar-events-view');
const PUBLIC = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');

// ---------------------------------------------------------------- ① 단위
test('분류: 예약·연장 표시 일정·StayOps가 만든 일정은 일반 일정이 아니다', () => {
  const events = [
    { id: 'b1', summary: '306디럭스-황선민(때)도', start: '2026-12-12', end: '2026-12-13' },
    { id: 'b2', summary: '미니-윤승주(때)차', start: '2026-12-12', end: '2026-12-13' },
    { id: 'x1', summary: '301호 연장 1시간 30분 결제필요', start: '2026-12-12', end: '2026-12-13' },
    { id: 'x2', summary: '508연장-1만 연장완료', start: '2026-12-12', end: '2026-12-13' },
    { id: 's1', summary: 'StayOps 예약', start: '2026-12-12', end: '2026-12-13', description: '[STAYOPS_BOOKING:B0012]' },
    { id: 's2', summary: '새 일정', start: '2026-12-12', end: '2026-12-13', description: 'x [STAYOPS_EXT:B3]' },
    { id: 'g1', summary: '보일러 점검', start: '2026-12-12', end: '2026-12-13' },
  ];
  const out = EV.collect(events);
  assert.deepEqual(out.events.map(e => e.id), ['g1']);
  assert.equal(out.events[0].title, '보일러 점검');
  assert.equal(out.skipped['예약 일정'], 2);
  assert.equal(out.skipped['연장 표시 일정(일반 일정 아님)'], 2);
  assert.equal(out.skipped['StayOps가 만든 일정'], 2);
  assert.equal(out.skippedCount, 6);
});

test('일반 일정 필드: id·제목·날짜·시각·종일·장소·설명을 그대로 담는다', () => {
  const ev = {
    id: 'g1@google.com', summary: '보일러 점검', location: '3층 기계실',
    description: '오전 10시 업체 방문', start: { date: '2026-12-12' }, end: { date: '2026-12-13' },
  };
  const n = EV.normalizeEvent(ev);
  assert.equal(n.skip, false);
  assert.deepEqual(n.event, {
    id: 'g1', title: '보일러 점검', date: '2026-12-12', endDate: '2026-12-13',
    startTime: null, endTime: null, allDay: true,
    location: '3층 기계실', description: '오전 10시 업체 방문',
  });
});

test('종일 다일 일정: startDate <= 선택일 < endDate (끝나는 날은 빠진다)', () => {
  const out = EV.collect([
    { id: 'g1', summary: '전체 청소', start: { date: '2026-12-11' }, end: { date: '2026-12-14' } },
  ]);
  const list = out.events;
  assert.deepEqual(EV.eventsOn(list, '2026-12-10'), []);
  assert.deepEqual(EV.eventsOn(list, '2026-12-11').map(e => e.id), ['g1']);
  assert.deepEqual(EV.eventsOn(list, '2026-12-12').map(e => e.id), ['g1']);
  assert.deepEqual(EV.eventsOn(list, '2026-12-13').map(e => e.id), ['g1']);
  assert.deepEqual(EV.eventsOn(list, '2026-12-14'), [], '체크아웃 날(끝)에는 안 걸린다');
  // end 가 없으면 하루짜리로 본다
  const oneDay = EV.collect([{ id: 'g2', summary: '비품 주문', start: '2026-12-12' }]).events;
  assert.deepEqual(EV.eventsOn(oneDay, '2026-12-12').map(e => e.id), ['g2']);
  assert.deepEqual(EV.eventsOn(oneDay, '2026-12-13'), []);
});

test('시간 일정: 시작·끝 시각을 담고 시작한 날에만 걸린다', () => {
  const out = EV.collect([
    { id: 't1', summary: '업체 미팅', start: { dateTime: '2026-12-12T14:00:00+09:00' }, end: { dateTime: '2026-12-12T15:00:00+09:00' } },
  ]);
  const e = out.events[0];
  assert.equal(e.allDay, false);
  assert.equal(e.startTime, '14:00');
  assert.equal(e.endTime, '15:00');
  assert.equal(e.date, '2026-12-12');
  assert.equal(EV.eventsOn(out.events, '2026-12-12').length, 1);
  assert.equal(EV.eventsOn(out.events, '2026-12-13').length, 0);
});

test('시간대: UTC(Z)·다른 오프셋은 KST 로 바꿔 읽는다', () => {
  // 09:30Z = 18:30 KST (같은 날)
  assert.deepEqual(EV.moment('2026-12-12T09:30:00Z'), { date: '2026-12-12', time: '18:30' });
  // 2026-12-12T16:00Z = 2026-12-13 01:00 KST (날짜가 넘어간다)
  assert.deepEqual(EV.moment('2026-12-12T16:00:00Z'), { date: '2026-12-13', time: '01:00' });
  // +09:00 은 글자 그대로
  assert.deepEqual(EV.moment('2026-12-12T14:00:00+09:00'), { date: '2026-12-12', time: '14:00' });
  // 오프셋 없는 값도 글자 그대로(이미 KST)
  assert.deepEqual(EV.moment('2026-12-12T07:05:00'), { date: '2026-12-12', time: '07:05' });
});

test('정렬: 종일 일정 먼저, 그 다음 시작 시각 순', () => {
  const list = EV.collect([
    { id: 't2', summary: '오후 미팅', start: '2026-12-12T15:00:00+09:00', end: '2026-12-12T16:00:00+09:00' },
    { id: 'a1', summary: '청소', start: '2026-12-12' },
    { id: 't1', summary: '오전 점검', start: '2026-12-12T09:00:00+09:00', end: '2026-12-12T10:00:00+09:00' },
  ]).events;
  assert.deepEqual(EV.eventsOn(list, '2026-12-12').map(e => e.id), ['a1', 't1', 't2']);
});

test('보관: 구간(window) 안에서는 이번 목록이 진실, 구간 밖은 남긴다', () => {
  const first = EV.mergeStore(null, {
    events: [
      { id: 'in1', summary: '점검', start: '2026-12-12' },
      { id: 'in2', summary: '청소', start: '2026-12-13' },
      { id: 'far', summary: '먼 날 일정', start: '2027-01-20' },
    ],
    window: { from: '2026-12-01', to: '2027-01-01' },
  });
  assert.equal(first.events.length, 3);
  // 두 번째 동기화에서 구간 안의 in2 가 캘린더에서 사라졌다
  const second = EV.mergeStore(first, {
    events: [{ id: 'in1', summary: '점검(시간 변경)', start: '2026-12-12' }],
    window: { from: '2026-12-01', to: '2027-01-01' },
  });
  const ids = second.events.map(e => e.id).sort();
  assert.deepEqual(ids, ['far', 'in1'], '구간 안에서 사라진 일정은 지우고, 구간 밖은 남긴다');
  assert.equal(second.events.find(e => e.id === 'in1').title, '점검(시간 변경)');
  // 같은 id 는 한 번만
  const dup = EV.mergeStore(null, { events: [{ id: 'd', summary: '중복', start: '2026-12-12' }, { id: 'd', summary: '중복', start: '2026-12-12' }] });
  assert.equal(dup.events.length, 1);
});

test('보관: 오래된 일정은 정리한다(기본 120일 전)', () => {
  const now = new Date('2026-12-12T03:00:00Z');
  const store = EV.mergeStore(null, {
    events: [
      { id: 'old', summary: '옛 일정', start: '2026-06-01' },
      { id: 'recent', summary: '최근 일정', start: '2026-12-01' },
    ],
    now,
  });
  assert.deepEqual(store.events.map(e => e.id), ['recent']);
});

// ---------------------------------------------------------------- ② 서버
const PORT = 3601;
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = 'gen-events-secret-0123456789';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-gen-events-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc = null;

async function waitUp() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 아직 */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}
async function api(p, opts = {}) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const sync = (body) => api('/api/calendar/webhook-sync', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Stayops-Cal-Secret': SECRET },
  body: JSON.stringify(body),
});

before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT), STATE_FILE,
      STAYOPS_CAL_WEBHOOK_SECRET: SECRET,
      STAYOPS_BRIDGE_TOKEN: 'test-bridge',
    },
    stdio: 'pipe',
  });
  await waitUp();
});
after(async () => {
  if (!proc) return;
  proc.kill();
  await new Promise(r => proc.once('exit', r));
  proc = null;
});

test('webhook-sync: 예약은 예약으로, 일반 일정은 일반 일정으로 나뉘어 저장된다', async () => {
  const r = await sync({
    window: { from: '2026-12-01', to: '2026-12-31' },
    events: [
      { id: 'B1', summary: '306디럭스-황선민(때)도', start: '2026-12-12', end: '2026-12-13' },
      { id: 'G1', summary: '보일러 점검', start: '2026-12-12', end: '2026-12-13', location: '3층 기계실' },
      { id: 'G2', summary: '전체 청소', start: { date: '2026-12-11' }, end: { date: '2026-12-14' } },
      { id: 'G3', summary: '비품 주문', start: { dateTime: '2026-12-13T14:00:00+09:00' }, end: { dateTime: '2026-12-13T15:00:00+09:00' } },
      { id: 'X1', summary: '301호 연장 1시간 30분 결제필요', start: '2026-12-12', end: '2026-12-13' },
    ],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.counts.created, 1, '예약 1건만 예약으로 들어간다');
  assert.equal(r.body.generalEvents.saved, 3);
  assert.equal(r.body.generalEvents.total, 3);
  assert.equal(r.body.generalEvents.skipped['연장 표시 일정(일반 일정 아님)'], 1);
});

test('GET /api/calendar-events?date= — 그 날짜 것만, 종일 먼저·시각 순', async () => {
  const day12 = await api('/api/calendar-events?date=2026-12-12');
  assert.equal(day12.status, 200);
  assert.equal(day12.body.date, '2026-12-12');
  assert.deepEqual(day12.body.events.map(e => e.id), ['G2', 'G1'], '종일 일정이 먼저, 시작일 순');
  assert.equal(day12.body.events[1].location, '3층 기계실');
  assert.equal(day12.body.count, 2);
  // 12/13 — 다일 일정(G2)은 계속 걸리고, 시간 일정(G3)이 들어온다
  const day13 = await api('/api/calendar-events?date=2026-12-13');
  assert.deepEqual(day13.body.events.map(e => e.id), ['G2', 'G3']);
  assert.equal(day13.body.events[1].startTime, '14:00');
  assert.equal(day13.body.events[1].endTime, '15:00');
  // 12/14 — 끝나는 날이라 다일 일정도 빠지고, 다른 일정도 없다
  const day14 = await api('/api/calendar-events?date=2026-12-14');
  assert.equal(day14.body.count, 0);
  assert.deepEqual(day14.body.events, []);
});

test('GET /api/status?date= — 선택한 날짜의 일반 일정을 함께 준다', async () => {
  const r = await api('/api/status?date=2026-12-12');
  assert.equal(r.status, 200);
  assert.equal(r.body.generalEventsDate, '2026-12-12');
  assert.equal(r.body.generalEventsCount, 2);
  assert.equal(r.body.generalEventsTotal, 3);
  assert.equal(r.body.generalEvents.length, 2);
  assert.ok(r.body.generalEventsSyncedAt, '마지막 동기화 시각을 남긴다');
  // 날짜를 안 주면 오늘(영업일) 기준으로 응답하되 필드는 항상 있다
  const noDate = await api('/api/status');
  assert.ok(Array.isArray(noDate.body.generalEvents));
  assert.equal(noDate.body.generalEventsDate, noDate.body.today);
});

test('dryRun 은 일반 일정도 저장하지 않는다', async () => {
  const before = (await api('/api/calendar-events?date=2026-12-20')).body.count;
  const r = await sync({
    dryRun: true,
    window: { from: '2026-12-01', to: '2026-12-31' },
    events: [{ id: 'G9', summary: '미리보기 점검', start: '2026-12-20' }],
  });
  assert.equal(r.body.generalEvents.dryRun, true);
  assert.equal(r.body.generalEvents.preview, 1);
  const afterCount = (await api('/api/calendar-events?date=2026-12-20')).body.count;
  assert.equal(afterCount, before, '미리보기는 저장하지 않는다');
});

test('mode:changes 는 바뀐 것만 오므로 목록에 없다고 지우지 않는다', async () => {
  const beforeEv = (await api('/api/calendar-events?date=2026-12-12')).body;
  assert.ok(beforeEv.count >= 2, '앞 테스트에서 담은 일정이 있어야 한다');
  const r = await sync({
    mode: 'changes',
    window: { from: '2026-12-01', to: '2026-12-31' },
    events: [{ id: 'G7', summary: '보일러 점검(완료)', start: '2026-12-12' }],
  });
  assert.equal(r.status, 200);
  const afterEv = (await api('/api/calendar-events?date=2026-12-12')).body;
  const ids = afterEv.events.map(e => e.id);
  assert.ok(ids.includes('G7'), '바뀐 일정은 들어온다');
  assert.ok(ids.includes('G2'), '목록에 없던 기존 일정도 남는다');
});

test('state.json 에 저장돼 서버를 다시 켜도 일반 일정이 남는다', async () => {
  const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.deepEqual(raw.generalEvents.events.map(e => e.id).sort(), ['G1', 'G2', 'G3', 'G7']);
  await new Promise(r => { proc.kill(); proc.once('exit', r); });
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_CAL_WEBHOOK_SECRET: SECRET, STAYOPS_BRIDGE_TOKEN: 'test-bridge' },
    stdio: 'pipe',
  });
  await waitUp();
  const again = await api('/api/calendar-events?date=2026-12-12');
  assert.deepEqual(again.body.events.map(e => e.id), ['G2', 'G1', 'G7']);
});

test('POST /api/calendar/sync(브리지·push-calendar)도 일반 일정을 담는다', async () => {
  const r = await api('/api/calendar/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-stayops-bridge': 'test-bridge' },
    body: JSON.stringify({
      window: { from: '2026-12-15', to: '2026-12-22' },
      events: [{ id: 'G5', summary: '에어컨 점검', start: '2026-12-16', end: '2026-12-17' }],
    }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.generalEvents.saved, 1);
  const day = await api('/api/calendar-events?date=2026-12-16');
  assert.deepEqual(day.body.events.map(e => e.id), ['G5']);
});

// ---------------------------------------------------------------- ③ 화면
test('화면: 메모 카드 바로 위에 캘린더 일정 카드가 있다', () => {
  const card = html.indexOf('id="calEventsCard"');
  const memoSection = html.indexOf('<section class="card memo-card"');
  const memo = html.indexOf('id="memoCard"');
  assert.ok(card > 0, '캘린더 일정 카드가 없다');
  assert.ok(memo > memoSection && memoSection > card, '메모 카드보다 위에 있어야 한다');
  // 두 카드 사이에 다른 카드가 끼어 있지 않다(카드 하나가 끝나면 바로 메모 카드가 온다)
  const between = html.slice(card, memoSection);
  assert.equal((between.match(/<section/g) || []).length, 0, '카드와 메모 사이에 다른 카드가 끼어 있다');
  assert.equal((between.match(/<\/section>/g) || []).length, 1, '카드가 바로 달혀야 한다');
  assert.match(html, /id="calEventsTitle"[^>]*>캘린더 일정/);
  assert.match(html, /id="calEventsBadge"/);
  assert.match(html, /id="calEventsList"/);
  assert.match(html, /등록된 일반 일정이 없습니다/);
  // 캐시 버전을 올렸다(폰이 예전 app.js/style.css 를 계속 쓰지 않게) — 모든 정적 파일이 같은 토큰을 쓴다
  const versions = [...html.matchAll(/\?v=([0-9a-z]+)/g)].map(m => m[1]);
  assert.ok(versions.length >= 5, '정적 파일 버전 토큰이 있다');
  assert.equal(new Set(versions).size, 1, '버전 토큰이 하나로 통일돼야 한다');
  assert.ok(versions[0] >= '20261212n', `버전 토큰이 이번 변경보다 새것이어야 한다: ${versions[0]}`);
  assert.match(html, /calendar-events-view\.js\?v=/);
});

test('화면: 웜 베이지 카드 스타일 + 종일/시간 배지', () => {
  assert.match(css, /\.cal-events-card\{[^}]*linear-gradient/);
  assert.match(css, /\.ce-badge\{/);
  assert.match(css, /\.ce-item\{/);
  assert.match(css, /\.ce-when\.allday\{/);
  assert.match(css, /\.ce-empty\{/);
  assert.match(css, /\.board-card\.date-jump\{[^}]*box-shadow/);
});

test('화면: 날짜를 누르면 호실 카드판·미배정·일반 일정이 같은 날짜로 갱신된다', () => {
  // 기준일 변경 한 곳에서 모두 다시 그린다
  const setBase = app.slice(app.indexOf('function setBaseDate('), app.indexOf('function setBaseDate(') + 700);
  for (const fn of ['renderBoard()', 'renderUnassigned()', 'renderKpis()', 'renderDailyView()', 'renderCalendarEvents()', 'loadCalendarEvents(baseDate)']) {
    assert.ok(setBase.includes(fn), `setBaseDate 안에서 ${fn} 를 부르지 않는다`);
  }
  // 달력 칸 클릭 → pickDay → setBaseDate + 카드판으로 이동
  const pick = app.slice(app.indexOf('const pickDay = ('), app.indexOf('const pickDay = (') + 700);
  assert.match(pick, /setBaseDate\(day\)/);
  assert.match(pick, /focusRoomBoard\(\)/);
  assert.match(app, /function focusRoomBoard\(\)/);
  assert.match(app, /card\.scrollIntoView\(\{ behavior: 'smooth', block: 'start' \}\)/);
  // 주 단위 이동(이전/다음 주)에도 일반 일정을 따라가게
  assert.match(app, /#prevBtn'\)\.onclick[\s\S]{0,260}renderCalendarEvents\(\)[\s\S]{0,80}loadCalendarEvents\(baseDate\)/);
  assert.match(app, /#nextBtn'\)\.onclick[\s\S]{0,260}renderCalendarEvents\(\)[\s\S]{0,80}loadCalendarEvents\(baseDate\)/);
  // 서버에서 그 날짜치를 읽는다
  assert.match(app, /\/api\/calendar-events\?date=/);
});

test('화면 재료: 배지·목록·빈 안내 문구', () => {
  assert.equal(VIEW.badgeText({ allDay: true }), '종일');
  assert.equal(VIEW.badgeText({ allDay: false, startTime: '14:00', endTime: '15:00' }), '14:00~15:00');
  assert.equal(VIEW.badgeText({ allDay: false, startTime: '09:30' }), '09:30');
  assert.equal(VIEW.emptyText(), '등록된 일반 일정이 없습니다');
  assert.match(VIEW.emptyHtml(), /ce-empty/);
  assert.equal(VIEW.headBadge('2026-12-12', 2), '12/12 · 2건');
  assert.equal(VIEW.headBadge('2026-12-12', 0), '12/12 · 0건');
  assert.match(VIEW.headSub('2026-12-12', '2026-12-12'), /^오늘 · 12\/12 \(토\)/);
  assert.match(VIEW.headSub('2026-12-13', '2026-12-12'), /^12\/13 \(일\)/);
  // 종일 먼저 → 시각 순
  const rows = VIEW.sortEvents([
    { title: '오후', allDay: false, startTime: '15:00' },
    { title: '청소', allDay: true },
    { title: '오전', allDay: false, startTime: '09:00' },
  ]).map(e => e.title);
  assert.deepEqual(rows, ['청소', '오전', '오후']);
  const list = VIEW.listHtml([
    { id: '1', title: '보일러 점검', allDay: true, date: '2026-12-12', endDate: '2026-12-13', location: '3층' },
    { id: '2', title: '미팅', allDay: false, startTime: '14:00', endTime: '15:00' },
  ]);
  assert.match(list, /종일/);
  assert.match(list, /보일러 점검/);
  assert.match(list, /14:00~15:00/);
  assert.match(list, /3층/);
  // 다일 일정은 기간을 작게 덧붙인다
  assert.equal(VIEW.spanText({ allDay: true, date: '2026-12-11', endDate: '2026-12-14' }), '12/11~12/13');
  assert.equal(VIEW.spanText({ allDay: true, date: '2026-12-11', endDate: '2026-12-12' }), '');
});
