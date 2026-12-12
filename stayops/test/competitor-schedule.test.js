// 경쟁가 매일 17:00(KST) 자동 수집 스케줄 테스트
//
// 태경 님 요청(2026-12-12): "두시간 말고 매일 오후 5시에 긁어오게 하고 수동으로 긁어올 수 있게
// 새로고침 넣어줘". 이 파일은
//  ① 스케줄 계산(lib/competitor-schedule.js)이 KST 17:00을 정확히 잡는지 — 타이머 없이,
//  ② 서버가 기동할 때 그 타이머를 실제로 걸고, 발동하면 수집·기록·재예약까지 하는지 —
//     여기어때 대신 로컬 가짜 검색 서버(STAYOPS_COMPETITOR_API_BASE)를 세워서 본다.
// 실제 여기어때 네트워크 수집은 test/competitors-live.test.js(STAYOPS_LIVE=1)가 맡는다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../lib/competitor-schedule');
const { HAEMIL } = require('../lib/competitors');
const { defaultState, saveState } = require('../lib/store');

const PORT = 3462;
const FAKE_PORT = 3467;
const BASE = `http://127.0.0.1:${PORT}`;

// KST 벽시계 → 실제 UTC 시각. 테스트 가독성용(예: kst('2026-12-12 13:06') === '2026-12-12T04:06:00Z')
function kst(s) {
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5], +(m[6] || 0)));
}

// ---- ① 스케줄 계산 -----------------------------------------------------------

test('다음 17:00 KST — 오후 1시에 물으면 오늘 17:00', () => {
  const now = kst('2026-12-12 13:06');
  const next = S.nextDailyRunAt(now);
  assert.equal(next.toISOString(), kst('2026-12-12 17:00').toISOString());
  assert.equal(S.formatKst(next), '2026-12-12 17:00');
});

test('다음 17:00 KST — 16:59:59면 1초 뒤, 정확히 17:00이면 내일', () => {
  assert.equal(S.nextDailyRunAt(kst('2026-12-12 16:59:59')).toISOString(), kst('2026-12-12 17:00').toISOString());
  // 같은 순간에 두 번 돌지 않게 경계는 다음 날로 넘긴다
  assert.equal(S.nextDailyRunAt(kst('2026-12-12 17:00')).toISOString(), kst('2026-12-13 17:00').toISOString());
  assert.equal(S.nextDailyRunAt(kst('2026-12-12 17:00:01')).toISOString(), kst('2026-12-13 17:00').toISOString());
});

test('다음 17:00 KST — 밤 11시·자정 직후에도 KST 날짜 기준(UTC 날짜 아님)', () => {
  // 2026-12-12 23:30 KST = 12-12 14:30Z (UTC로는 아직 12일)
  assert.equal(S.nextDailyRunAt(kst('2026-12-12 23:30')).toISOString(), kst('2026-12-13 17:00').toISOString());
  // 2026-12-13 00:10 KST = 12-12 15:10Z (UTC로는 아직 12일) — KST로는 13일이므로 13일 17:00
  assert.equal(S.nextDailyRunAt(kst('2026-12-13 00:10')).toISOString(), kst('2026-12-13 17:00').toISOString());
  // 2026-12-13 09:00 KST = 12-13 00:00Z
  assert.equal(S.nextDailyRunAt(kst('2026-12-13 09:00')).toISOString(), kst('2026-12-13 17:00').toISOString());
});

test('지나간 17:00 경계 — 오늘 17:00 전이면 어제 17:00', () => {
  assert.equal(S.lastDailyRunAt(kst('2026-12-12 13:06')).toISOString(), kst('2026-12-11 17:00').toISOString());
  assert.equal(S.lastDailyRunAt(kst('2026-12-12 17:00')).toISOString(), kst('2026-12-12 17:00').toISOString());
  assert.equal(S.lastDailyRunAt(kst('2026-12-12 17:00:01')).toISOString(), kst('2026-12-12 17:00').toISOString());
});

test('밀린 수집 판정 — 마지막 성공이 최근 17:00보다 이전이면 놓친 것', () => {
  const now = kst('2026-12-12 18:30');
  // 오늘 17:00에 받았으면 안 밀림 / 어제 17:00 것이면 밀림 / 기록이 없으면 밀림
  assert.equal(S.isDailyRunMissed(now, kst('2026-12-12 17:00:04').toISOString()), false);
  assert.equal(S.isDailyRunMissed(now, kst('2026-12-11 17:00:03').toISOString()), true);
  assert.equal(S.isDailyRunMissed(now, null), true);
  // 17:00 전에는 어제 17:00 이후 데이터면 안 밀림
  assert.equal(S.isDailyRunMissed(kst('2026-12-12 12:00'), kst('2026-12-11 17:02').toISOString()), false);
});

test('기동 계획 — 데이터 없음=첫 수집, 밀림=따라잡기, 정상=17:00만 기다림', () => {
  const now = kst('2026-12-12 13:06');
  const boot = S.planDailySchedule({ now, hasData: false, lastCollectedAt: null });
  assert.equal(boot.bootstrap, true);
  assert.equal(boot.runNow, true);

  const catchUp = S.planDailySchedule({ now: kst('2026-12-12 18:30'), hasData: true, lastCollectedAt: kst('2026-12-12 12:45').toISOString() });
  assert.equal(catchUp.bootstrap, false);
  assert.equal(catchUp.catchUp, true);
  assert.equal(catchUp.runNow, true);

  const normal = S.planDailySchedule({ now, hasData: true, lastCollectedAt: kst('2026-12-11 17:00:02').toISOString() });
  assert.equal(normal.runNow, false);
  assert.equal(normal.nextRunAtKst, '2026-12-12 17:00');
});

test('사람이 읽는 표기 — 남은 시간·KST 시각', () => {
  assert.equal(S.humanizeDelay(3 * 3600 * 1000 + 12 * 60 * 1000), '약 3시간 12분 뒤');
  assert.equal(S.humanizeDelay(90 * 1000), '약 2분 뒤');
  assert.equal(S.formatKst(kst('2026-12-13 17:00')), '2026-12-13 17:00');
});

test('자동 수집 켜기/끄기 — 운영 STATE_FILE 은 켜지고, 테스트용 임시 STATE_FILE 은 꺼진다', () => {
  // 2026-12-12 전에는 STATE_FILE 이 있으면 무조건 꺼져서, /etc/stayops.env 가 STATE_FILE 을
  // 넘기는 운영(haemil)에서 3시간 수집도 한 번도 안 돌았다. 매일 17:00 도 그대로 죽었을 것.
  const tmp = '/tmp';
  assert.equal(S.autoCollectEnabled({}, { tmpdir: tmp }), true);
  assert.equal(S.autoCollectEnabled({ STATE_FILE: '/home/ubuntu/stayops/data/state.json' }, { tmpdir: tmp }), true);
  assert.equal(S.autoCollectEnabled({ STATE_FILE: '/tmp/stayops-test-abcd/state.json' }, { tmpdir: tmp }), false);
  assert.equal(S.autoCollectEnabled({ STAYOPS_COMPETITOR_AUTOCOLLECT: '0', STATE_FILE: '/home/ubuntu/stayops/data/state.json' }, { tmpdir: tmp }), false);
  assert.equal(S.autoCollectEnabled({ STAYOPS_COMPETITOR_AUTOCOLLECT: '1', STATE_FILE: '/tmp/x/state.json' }, { tmpdir: tmp }), true);
});

// ---- ② 서버 타이머 (가짜 여기어때) -------------------------------------------

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-daily17-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;
let fake;
let serverLog = '';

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
      res.end(JSON.stringify({ timestamp: 1, body: { items }, pagination: { totalCount: items.length, totalPageCount: 1, currentPageViewSize: 30, currentPageNum: page } }));
    });
    fake.listen(FAKE_PORT, '127.0.0.1', resolve);
  });
}

function seedState() {
  const st = defaultState();
  // 이미 받아 둔 경쟁가가 있고, 마지막 수집이 '지금'이라 따라잡기 수집이 끼어들지 않는다.
  // (1초 뒤로 두어 17:00 경계와 겹쳐도 밀린 것으로 보지 않게 한다)
  st.competitors = [{
    id: 'c1', name: '이전 수집 숙소', grade: '모텔', distanceKm: 1.1,
    prices: { weekday: 50000, weekend: 70000, sameDay: 55000 },
  }];
  st.competitorMeta = {
    collectedAt: new Date(Date.now() + 1000).toISOString(),
    dates: { sameDay: '2026-12-12', weekday: '2026-12-14', friday: '2026-12-18', saturday: '2026-12-19' },
  };
  saveState(STATE_FILE, st);
}

async function waitUp() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
async function waitLog(re, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (re.test(serverLog)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      STATE_FILE,
      TZ: 'Asia/Seoul',
      STAYOPS_COMPETITOR_AUTOCOLLECT: '1',
      STAYOPS_COMPETITOR_API_BASE: `http://127.0.0.1:${FAKE_PORT}/search`,
      STAYOPS_COMPETITOR_DAILY_TEST_MS: '700', // 첫 타이머만 0.7초로 당겨 발동을 본다
    },
    stdio: 'pipe',
  });
  proc.stdout.on('data', (b) => { serverLog += b.toString(); });
  proc.stderr.on('data', (b) => { serverLog += b.toString(); });
  return waitUp();
}

before(async () => { seedState(); await startFakeYeogi(); await startServer(); });
after(async () => {
  if (proc) { proc.kill(); await new Promise((r) => proc.once('exit', r)); proc = null; }
  if (fake) { await new Promise((r) => fake.close(r)); fake = null; }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { }
});

test('기동 로그 — 매일 17:00 정기 자동 수집 타이머를 건다(다음 실행 17:00 KST)', async () => {
  const ok = await waitLog(/\[competitors\] 매일 17:00 정기 자동 수집 예약 — 다음 실행 \d{4}-\d{2}-\d{2} 17:00/, 5000);
  assert.equal(ok, true, '기동 로그에 17:00 예약이 없다:\n' + serverLog);
});

test('/api/status — 스케줄 정보(다음 실행 17:00 KST, 매일 17:00)를 알려 준다', async () => {
  const st = await (await fetch(BASE + '/api/status')).json();
  const sc = st.competitorSchedule;
  assert.ok(sc, 'competitorSchedule 없음');
  assert.equal(sc.dailyAt, '17:00');
  assert.equal(sc.timezone, 'Asia/Seoul');
  assert.match(sc.nextRunAtKst, /\d{4}-\d{2}-\d{2} 17:00$/);
  const next = new Date(sc.nextRunAt).getTime();
  assert.ok(next > Date.now(), '다음 실행이 미래여야 한다');
  assert.ok(next - Date.now() <= 24 * 3600 * 1000 + 60000, '24시간 안이어야 한다');
});

test('타이머 발동 — 수집 후 "매일 17:00 정기 자동 수집 완료" 로그·state 갱신·다음 예약', async () => {
  const done = await waitLog(/\[competitors\] 매일 17:00 정기 자동 수집 (완료|실패)/, 25000);
  assert.equal(done, true, '타이머가 발동하지 않았다:\n' + serverLog);
  assert.match(serverLog, /\[competitors\] 매일 17:00 정기 자동 수집 완료 — 여기어때 10곳 \(정기,/);
  // state.json에 새 수집분이 저장됐다(competitorMeta 갱신 + 10곳)
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.equal(saved.competitors.length, 10);
  assert.ok(saved.competitorMeta && saved.competitorMeta.collectedAt, 'competitorMeta 가 비었다');
  assert.ok(saved.competitorMeta.dates && saved.competitorMeta.dates.weekday, '기준 날짜가 없다');
  // 발동 후 다음 17:00으로 다시 걸린다(예약 로그 2번째)
  const armed = (serverLog.match(/\[competitors\] 매일 17:00 정기 자동 수집 예약 —/g) || []).length;
  assert.ok(armed >= 2, `재예약 로그가 ${armed}번뿐이다`);
});

test('수동 새로고침 — POST /api/competitors/refresh 가 즉시 다시 받고 수집 시각을 바꾼다', async () => {
  const before = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).competitorMeta.collectedAt;
  await new Promise((r) => setTimeout(r, 1100)); // 초 단위 차이를 두고
  const r = await fetch(BASE + '/api/competitors/refresh?radiusKm=3', { method: 'POST' });
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.refreshed, true);
  assert.equal(body.count, 10);
  assert.ok(body.meta && body.meta.collectedAt, '응답에 수집 시각이 없다');
  assert.notEqual(body.meta.collectedAt, before, '수집 시각이 그대로다');
  // 요약 API도 새 수집 시각을 함께 준다(화면의 "마지막 수집: …")
  const sum = await (await fetch(BASE + '/api/competitors/summary?radiusKm=3')).json();
  assert.equal(sum.meta.collectedAt, body.meta.collectedAt);
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.equal(saved.competitorMeta.collectedAt, body.meta.collectedAt);
});
