// 경쟁가 하루 4회(11:00·16:00·19:00·22:00 KST) 자동 수집 스케줄 테스트
//
// 태경 님 요청(2026-12-12): "경쟁사 가격을 하루 4번(11시·16시·19시·22시) 긁어오게 해줘".
// 이 파일은
//  ① 스케줄 계산(lib/competitor-schedule.js)이 KST 4개 시각을 정확히 잡는지 — 타이머 없이,
//     `STAYOPS_COMPETITOR_TIMES` 덮어쓰기·형식 오류 처리까지,
//  ② 서버가 기동할 때 그 타이머를 실제로 걸고, 발동하면 수집·기록·재예약까지 하는지,
//     `/api/status`·`/api/competitors`가 4개 시각(nextRunAt·scheduleTimes)을 알려 주는지 —
//     여기어때 대신 로컬 가짜 검색 서버(STAYOPS_COMPETITOR_API_BASE)를 세워서 본다.
// 실제 여기어때 네트워크 수집은 test/competitors-live.test.js(STAYOPS_LIVE=1)가 맡는다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../lib/competitor-schedule');
const { HAEMIL } = require('../lib/competitors');
const { defaultState, saveState } = require('../lib/store');

const SERVER = path.join(__dirname, '..', 'server.js');
const TIMES = ['11:00', '16:00', '19:00', '22:00'];

// KST 벽시계 → 실제 UTC 시각. 테스트 가독성용(예: kst('2026-12-12 13:06') === '2026-12-12T04:06:00Z')
function kst(s) {
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5], +(m[6] || 0)));
}
function pickPort() {
  return new Promise((ok, no) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', no);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => ok(p)); });
  });
}

// ---- ① 스케줄 계산 -----------------------------------------------------------

test('기본 시각은 하루 4회 — 11:00·16:00·19:00·22:00 KST', () => {
  assert.deepEqual([...S.DEFAULT_TIMES], TIMES);
  const parsed = S.parseScheduleTimes(undefined);
  assert.deepEqual(parsed.times, TIMES);
  assert.equal(parsed.source, 'default');
  assert.equal(S.formatTimes(TIMES), '11:00·16:00·19:00·22:00');
});

test('STAYOPS_COMPETITOR_TIMES — 쉼표·공백·한 자리 시(hour)도 읽고, 순서·중복을 정리한다', () => {
  const a = S.parseScheduleTimes('09:00, 13:00 18:30,21');
  assert.deepEqual(a.times, ['09:00', '13:00', '18:30', '21:00']);
  assert.equal(a.source, 'env');
  assert.deepEqual(a.invalid, []);
  // 중복·역순 → 오름차순 하나씩
  assert.deepEqual(S.parseScheduleTimes('22:00,11:00,22:00').times, ['11:00', '22:00']);
  // env 객체에서 읽기
  assert.deepEqual(S.scheduleTimesFromEnv({ STAYOPS_COMPETITOR_TIMES: '10:30,20:00' }).times, ['10:30', '20:00']);
});

test('STAYOPS_COMPETITOR_TIMES — 형식이 틀린 값은 버리고, 전부 틀리면 기본 4회로 돌아간다', () => {
  const mixed = S.parseScheduleTimes('09:00, 25:00, abc, 12:75');
  assert.deepEqual(mixed.times, ['09:00']);
  assert.deepEqual(mixed.invalid, ['25:00', 'abc', '12:75']);
  const broken = S.parseScheduleTimes('25:00,abc');
  assert.deepEqual(broken.times, TIMES, '전부 틀리면 기본값 — 수집이 멈추면 안 된다');
  assert.equal(broken.source, 'default');
  assert.deepEqual(broken.invalid, ['25:00', 'abc']);
  // 빈 값은 기본값
  assert.deepEqual(S.parseScheduleTimes('  ').times, TIMES);
});

test('다음 수집 시각 — 하루 4회 중 지금 뒤 첫 시각', () => {
  assert.equal(S.nextRunAt(kst('2026-12-12 09:00')).toISOString(), kst('2026-12-12 11:00').toISOString());
  assert.equal(S.nextRunAt(kst('2026-12-12 12:06')).toISOString(), kst('2026-12-12 16:00').toISOString());
  assert.equal(S.nextRunAt(kst('2026-12-12 18:59:59')).toISOString(), kst('2026-12-12 19:00').toISOString());
  // 22:00이 지나면 다음 날 11:00 (하루 4회의 마지막)
  assert.equal(S.nextRunAt(kst('2026-12-12 22:30')).toISOString(), kst('2026-12-13 11:00').toISOString());
});

test('다음 수집 시각 — 정확히 그 시각이면 다음 시각(같은 순간에 두 번 돌지 않게)', () => {
  assert.equal(S.nextRunAt(kst('2026-12-12 11:00')).toISOString(), kst('2026-12-12 16:00').toISOString());
  assert.equal(S.nextRunAt(kst('2026-12-12 22:00')).toISOString(), kst('2026-12-13 11:00').toISOString());
});

test('다음 수집 시각 — KST 날짜 기준(UTC 날짜 아님)', () => {
  // 2026-12-12 23:30 KST = 12-12 14:30Z (UTC로는 아직 12일) — KST로는 밤, 다음은 13일 11:00
  assert.equal(S.nextRunAt(kst('2026-12-12 23:30')).toISOString(), kst('2026-12-13 11:00').toISOString());
  // 2026-12-13 00:10 KST = 12-12 15:10Z — KST 13일 00:10 → 그 날 11:00
  assert.equal(S.nextRunAt(kst('2026-12-13 00:10')).toISOString(), kst('2026-12-13 11:00').toISOString());
  // 2026-12-13 10:30 KST → 11:00
  assert.equal(S.nextRunAt(kst('2026-12-13 10:30')).toISOString(), kst('2026-12-13 11:00').toISOString());
});

test('지나간 수집 시각 — 가장 최근(오늘 첫 시각 전이면 어제 22:00)', () => {
  assert.equal(S.lastRunAt(kst('2026-12-12 10:59')).toISOString(), kst('2026-12-11 22:00').toISOString());
  assert.equal(S.lastRunAt(kst('2026-12-12 11:00')).toISOString(), kst('2026-12-12 11:00').toISOString());
  assert.equal(S.lastRunAt(kst('2026-12-12 15:59')).toISOString(), kst('2026-12-12 11:00').toISOString());
  assert.equal(S.lastRunAt(kst('2026-12-12 16:00:01')).toISOString(), kst('2026-12-12 16:00').toISOString());
  assert.equal(S.lastRunAt(kst('2026-12-12 23:59')).toISOString(), kst('2026-12-12 22:00').toISOString());
});

test('밀린 수집 판정 — 마지막 성공이 최근 수집 시각보다 이전이면 놓친 것', () => {
  const now = kst('2026-12-12 16:40');
  assert.equal(S.isRunMissed(now, kst('2026-12-12 16:00:04').toISOString()), false, '16:00에 받았으면 안 밀림');
  assert.equal(S.isRunMissed(now, kst('2026-12-12 11:00:03').toISOString()), true, '11:00 것뿐이면 16:00을 놓침');
  assert.equal(S.isRunMissed(now, null), true);
  // 11:00 전에는 어제 22:00 이후 데이터면 안 밀림
  assert.equal(S.isRunMissed(kst('2026-12-12 09:00'), kst('2026-12-11 22:02').toISOString()), false);
});

test('기동 계획 — 데이터 없음=첫 수집, 밀림=따라잡기, 정상=다음 시각만 기다림', () => {
  const now = kst('2026-12-12 13:06');
  const boot = S.planSchedule({ now, hasData: false, lastCollectedAt: null });
  assert.equal(boot.bootstrap, true);
  assert.equal(boot.runNow, true);
  assert.deepEqual(boot.times, TIMES);
  assert.equal(boot.nextRunAtKst, '2026-12-12 16:00');

  const catchUp = S.planSchedule({ now: kst('2026-12-12 18:30'), hasData: true, lastCollectedAt: kst('2026-12-12 12:45').toISOString() });
  assert.equal(catchUp.bootstrap, false);
  assert.equal(catchUp.catchUp, true, '16:00 수집을 놓쳤다');
  assert.equal(catchUp.runNow, true);

  const normal = S.planSchedule({ now, hasData: true, lastCollectedAt: kst('2026-12-12 11:00:02').toISOString() });
  assert.equal(normal.runNow, false);
  assert.equal(normal.nextRunAtKst, '2026-12-12 16:00');
});

test('사람이 읽는 표기 — 남은 시간·KST 시각', () => {
  assert.equal(S.humanizeDelay(3 * 3600 * 1000 + 12 * 60 * 1000), '약 3시간 12분 뒤');
  assert.equal(S.humanizeDelay(90 * 1000), '약 2분 뒤');
  assert.equal(S.formatKst(kst('2026-12-13 11:00')), '2026-12-13 11:00');
});

test('자동 수집 켜기/끄기 — 운영 STATE_FILE 은 켜지고, 테스트용 임시 STATE_FILE 은 꺼진다', () => {
  const tmp = '/tmp';
  assert.equal(S.autoCollectEnabled({}, { tmpdir: tmp }), true);
  assert.equal(S.autoCollectEnabled({ STATE_FILE: '/home/ubuntu/stayops/data/state.json' }, { tmpdir: tmp }), true);
  assert.equal(S.autoCollectEnabled({ STATE_FILE: '/tmp/stayops-test-abcd/state.json' }, { tmpdir: tmp }), false);
  assert.equal(S.autoCollectEnabled({ STAYOPS_COMPETITOR_AUTOCOLLECT: '0', STATE_FILE: '/home/ubuntu/stayops/data/state.json' }, { tmpdir: tmp }), false);
  assert.equal(S.autoCollectEnabled({ STAYOPS_COMPETITOR_AUTOCOLLECT: '1', STATE_FILE: '/tmp/x/state.json' }, { tmpdir: tmp }), true);
});

test('예전 단일 시각 API(매일 17:00)도 그대로 동작한다 — 다른 코드가 아직 부른다', () => {
  assert.equal(S.nextDailyRunAt(kst('2026-12-12 13:06')).toISOString(), kst('2026-12-12 17:00').toISOString());
  assert.equal(S.lastDailyRunAt(kst('2026-12-12 13:06')).toISOString(), kst('2026-12-11 17:00').toISOString());
  assert.equal(S.planDailySchedule({ now: kst('2026-12-12 13:06'), hasData: true, lastCollectedAt: kst('2026-12-12 12:00').toISOString() }).nextRunAtKst, '2026-12-12 17:00');
});

// ---- ② 서버 타이머 (가짜 여기어때) -------------------------------------------

// 가짜 여기어때 응답 — 실제 필드 이름 그대로(competitors.test.js와 같은 모양)
const OFFSETS = [
  { id: 1, name: '동성로 테스트모텔A', dLat: 0.0010, grade: '모텔' },
  { id: 2, name: '동성로 테스트호텔B', dLat: 0.0020, grade: '호텔' },
  { id: 3, name: '테스트모텔C', dLat: 0.0030, grade: '모텔' },
  { id: 4, name: '테스트호텔D 대구역점', dLat: 0.0040, grade: '모텔' },
  { id: 5, name: '테스트모텔E', dLat: 0.0050, grade: '모텔' },
  { id: 6, name: '테스트호텔F', dLat: 0.0060, grade: '호텔' },
  { id: 7, name: '테스트모텔G', dLat: 0.0070, grade: '모텔' },
  { id: 8, name: '테스트호텔H', dLat: 0.0080, grade: '모텔' },
  { id: 9, name: '테스트모텔I', dLat: 0.0090, grade: '모텔' },
  { id: 10, name: '테스트호텔J', dLat: 0.0100, grade: '모텔' },
  { id: 11, name: '테스트모텔K', dLat: 0.0110, grade: '모텔' },
  { id: 12, name: '테스트호텔L', dLat: 0.0120, grade: '모텔' },
];
const OUR_ID = 99;
let fake;
let fakeBase = '';
const boots = [];   // 띄운 서버들(테스트 끝에 모두 정리)
const dirs = [];    // 임시 폴더

function fakeItem({ id, name, dLat, grade }, checkIn) {
  const dow = new Date(checkIn + 'T00:00:00Z').getUTCDay();
  const base = 40000 + id * 1000;
  const price = Math.round(base * (dow === 5 || dow === 6 ? 1.5 : 1));
  return {
    meta: {
      id, name, grade, category: 1,
      address: { traffic: '중앙로역 도보 5분' },
      review: { rate: 9.1, count: 100 + id },
      location: { latitude: HAEMIL.lat + dLat, longitude: HAEMIL.lon },
    },
    room: { type: grade === '호텔' ? 'NON_MOTEL' : 'MOTEL', stay: { name: '스탠다드', label: { remain: null }, price: { discountPrice: price, totalPrice: price + 5000 } } },
  };
}
function startFakeYeogi() {
  return new Promise((resolve) => {
    fake = http.createServer((req, res) => {
      const q = new URL(req.url, 'http://127.0.0.1').searchParams;
      const checkIn = q.get('checkIn') || '2026-12-14';
      const page = Number(q.get('page') || 1);
      const items = page > 1 ? [] : [
        ...OFFSETS.map((o) => fakeItem(o, checkIn)),
        fakeItem({ id: OUR_ID, name: '동성로 해밀스테이', dLat: 0, grade: '모텔' }, checkIn),
      ];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ timestamp: 1, body: { items }, pagination: { totalCount: items.length, totalPageCount: 1, currentPageSize: 30, currentPageNum: page } }));
    });
    fake.listen(0, '127.0.0.1', () => {
      fakeBase = `http://127.0.0.1:${fake.address().port}`;
      resolve();
    });
  });
}

// 이미 받아 둔 경쟁가가 있는 상태로 서버를 띄운다(따라잡기 수집이 끼어들지 않게 collectedAt은 지금).
async function bootServer(extraEnv = {}) {
  const port = await pickPort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-sched4-'));
  const stateFile = path.join(dir, 'state.json');
  const st = defaultState();
  st.competitors = [{
    id: 'c1', name: '이전 수집 숙소', grade: '모텔', distanceKm: 1.1,
    prices: { weekday: 50000, weekend: 70000, sameDay: 55000 },
  }];
  st.competitorMeta = {
    collectedAt: new Date(Date.now() + 1000).toISOString(),
    dates: { sameDay: '2026-12-12', weekday: '2026-12-14', friday: '2026-12-18', saturday: '2026-12-19' },
  };
  saveState(stateFile, st);
  dirs.push(dir);
  const proc = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: String(port),
      STATE_FILE: stateFile,
      TZ: 'Asia/Seoul',
      STAYOPS_COMPETITOR_AUTOCOLLECT: '1',
      STAYOPS_COMPETITOR_API_BASE: `${fakeBase}/search`,
      ...extraEnv,
    },
    stdio: 'pipe',
  });
  const rec = { proc, stateFile, port, base: `http://127.0.0.1:${port}`, log: '' };
  proc.stdout.on('data', (b) => { rec.log += b.toString(); });
  proc.stderr.on('data', (b) => { rec.log += b.toString(); });
  boots.push(rec);
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(rec.base + '/api/status'); if (r.ok) break; } catch (_) { }
    await new Promise((r) => setTimeout(r, 200));
  }
  return rec;
}
async function stopBoot(rec) {
  if (!rec || !rec.proc) return;
  rec.proc.kill();
  await new Promise((r) => rec.proc.once('exit', r));
  rec.proc = null;
}
async function waitLog(rec, re, ms = 25000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (re.test(rec.log)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

let main; // 주 테스트용 서버

before(async () => { await startFakeYeogi(); main = await bootServer({ STAYOPS_COMPETITOR_DAILY_TEST_MS: '700' }); });
after(async () => {
  for (const rec of boots) await stopBoot(rec);
  if (fake) { await new Promise((r) => fake.close(r)); fake = null; }
  for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { } }
});

test('기동 로그 — 하루 4회(11:00·16:00·19:00·22:00 KST) 정기 자동 수집 타이머를 건다', async () => {
  const ok = await waitLog(main, /\[competitors\] 정기 자동 수집 예약 — 다음 실행 \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(하루 4회 11:00·16:00·19:00·22:00 KST/, 8000);
  assert.equal(ok, true, '기동 로그에 하루 4회 예약이 없다:\n' + main.log);
  // 다음 실행 시각은 4개 시각 중 하나여야 한다
  const m = /다음 실행 \d{4}-\d{2}-\d{2} (\d{2}:\d{2})/.exec(main.log);
  assert.ok(m && TIMES.includes(m[1]), '다음 실행 시각이 4개 시각 중 하나가 아니다: ' + (m && m[1]));
});

test('/api/status — 스케줄 정보(하루 4회 시각·다음 실행)를 알려 준다', async () => {
  const st = await (await fetch(main.base + '/api/status')).json();
  const sc = st.competitorSchedule;
  assert.ok(sc, 'competitorSchedule 없음');
  assert.equal(sc.timezone, 'Asia/Seoul');
  assert.deepEqual(sc.times, TIMES);
  assert.deepEqual(sc.scheduleTimes, TIMES);
  assert.equal(sc.timesText, '11:00·16:00·19:00·22:00');
  assert.equal(sc.runsPerDay, 4);
  assert.ok(/^\d{4}-\d{2}-\d{2} (11|16|19|22):00$/.test(sc.nextRunAtKst), '다음 실행 KST: ' + sc.nextRunAtKst);
  const next = new Date(sc.nextRunAt).getTime();
  assert.ok(next > Date.now(), '다음 실행이 미래여야 한다');
  assert.ok(next - Date.now() <= 24 * 3600 * 1000 + 60000, '24시간 안이어야 한다');
});

test('GET /api/competitors — 스케줄(4개 시각·다음 실행)을 함께 주고 /api/competitors/schedule 도 있다', async () => {
  const list = await (await fetch(main.base + '/api/competitors')).json();
  assert.deepEqual(list.scheduleTimes, TIMES);
  assert.ok(list.nextRunAt && list.nextRunAtKst, 'nextRunAt');
  assert.deepEqual(list.schedule.times, TIMES);
  const sc = await (await fetch(main.base + '/api/competitors/schedule')).json();
  assert.deepEqual(sc.scheduleTimes, TIMES);
  assert.ok(sc.nextRunAtKst);
});

test('타이머 발동 — 수집 후 "정기 자동 수집 완료" 로그·state 갱신·다음 예약', async () => {
  const done = await waitLog(main, /\[competitors\] 정기 자동 수집 (완료|실패)/, 25000);
  assert.equal(done, true, '타이머가 발동하지 않았다:\n' + main.log);
  assert.match(main.log, /\[competitors\] 정기 자동 수집 완료 — 여기어때 10곳 \(정기 \d{2}:\d{2},/);
  // state.json에 새 수집분이 저장됐다(competitorMeta 갱신 + 10곳)
  const saved = JSON.parse(fs.readFileSync(main.stateFile, 'utf8'));
  assert.equal(saved.competitors.length, 10);
  assert.ok(saved.competitorMeta && saved.competitorMeta.collectedAt, 'competitorMeta 가 비었다');
  assert.ok(saved.competitorMeta.dates && saved.competitorMeta.dates.weekday, '기준 날짜가 없다');
  // 발동 후 다음 수집 시각으로 다시 걸린다(예약 로그 2번째)
  const armed = (main.log.match(/\[competitors\] 정기 자동 수집 예약 —/g) || []).length;
  assert.ok(armed >= 2, `재예약 로그가 ${armed}번뿐이다`);
});

test('수동 새로고침 — POST /api/competitors/refresh 가 즉시 다시 받고 수집 시각을 바꾼다', async () => {
  const before = JSON.parse(fs.readFileSync(main.stateFile, 'utf8')).competitorMeta.collectedAt;
  await new Promise((r) => setTimeout(r, 1100)); // 초 단위 차이를 두고
  const r = await fetch(main.base + '/api/competitors/refresh?radiusKm=3', { method: 'POST' });
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.refreshed, true);
  assert.equal(body.count, 10);
  assert.ok(body.meta && body.meta.collectedAt, '응답에 수집 시각이 없다');
  assert.notEqual(body.meta.collectedAt, before, '수집 시각이 그대로다');
  const sum = await (await fetch(main.base + '/api/competitors/summary?radiusKm=3')).json();
  assert.equal(sum.meta.collectedAt, body.meta.collectedAt);
  const saved = JSON.parse(fs.readFileSync(main.stateFile, 'utf8'));
  assert.equal(saved.competitorMeta.collectedAt, body.meta.collectedAt);
});

test('STAYOPS_COMPETITOR_TIMES 덮어쓰기 — 서버 스케줄·API가 그 시각을 쓴다', async () => {
  const rec = await bootServer({ STAYOPS_COMPETITOR_TIMES: '09:00,13:30,18:00', STAYOPS_COMPETITOR_AUTOCOLLECT: '0' });
  try {
    const st = await (await fetch(rec.base + '/api/status')).json();
    assert.deepEqual(st.competitorSchedule.times, ['09:00', '13:30', '18:00']);
    assert.equal(st.competitorSchedule.source, 'env');
    assert.match(st.competitorSchedule.nextRunAtKst, /(09:00|13:30|18:00)$/);
    const list = await (await fetch(rec.base + '/api/competitors')).json();
    assert.deepEqual(list.scheduleTimes, ['09:00', '13:30', '18:00']);
  } finally { await stopBoot(rec); }
});

test('STAYOPS_COMPETITOR_TIMES 형식 오류 — 기본 4회로 돌아가고 기동 로그에 알린다', async () => {
  const rec = await bootServer({ STAYOPS_COMPETITOR_TIMES: '25:00,abc', STAYOPS_COMPETITOR_TEST_MS: '700' });
  try {
    const st = await (await fetch(rec.base + '/api/status')).json();
    assert.deepEqual(st.competitorSchedule.times, TIMES);
    assert.equal(st.competitorSchedule.source, 'default');
    assert.deepEqual(st.competitorSchedule.invalidTimes, ['25:00', 'abc']);
    const ok = await waitLog(rec, /STAYOPS_COMPETITOR_TIMES에서 읽지 못한 시각: 25:00, abc/, 8000);
    assert.equal(ok, true, '형식 오류를 기동 로그에 남기지 않았다:\n' + rec.log);
  } finally { await stopBoot(rec); }
});
