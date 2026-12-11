// StayOps 시간대(타임존) 테스트 — Node 내장만 사용. Run: npm test
// 날짜 계산은 전부 KST(Asia/Seoul) 기준, 프로세스 TZ와 무관해야 한다.
// 예전 d()/fmt()는 로컬 자정 기준이라 서버 TZ=UTC일 때 KST 00~09시에
// "오늘"이 하루 밀렸다 (KST 12/11 01:00에 fmt(new Date()) → 12/10).
// 이 파일은 TZ=UTC와 TZ=Asia/Seoul 양쪽에서 실행해도 통과해야 한다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-tz-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
// server.js는 require 시점에 STATE_FILE을 읽으므로, require 전에 지정한다.
process.env.STATE_FILE = STATE_FILE;
const { d, fmt, todayKst, addDaysStr } = require('../server.js');

// Intl로 구한 독립적인 KST 오늘 날짜 (검증용 기준값).
function kstTodayIntl(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

test('d()/fmt(): 날짜 왕복이 프로세스 TZ와 무관하다', () => {
  for (const s of ['2026-12-11', '2026-12-31', '2027-01-01', '2027-02-28', '2027-03-01']) {
    assert.equal(fmt(d(s)), s, `${s} 왕복`);
  }
  // d()는 UTC 자정이어야 한다 — 로컬 자정이면 UTC 프로세스에서 날짜가 밀린다.
  assert.equal(d('2026-12-11').toISOString(), '2026-12-11T00:00:00.000Z');
});

test('todayKst(): KST 자정 경계에서 정확하다', () => {
  // UTC 12/10 16:00 = KST 12/11 01:00 → KST 오늘은 12/11
  assert.equal(todayKst(new Date('2026-12-10T16:00:00Z')), '2026-12-11');
  // UTC 12/10 14:59:59 = KST 12/10 23:59:59 → KST 오늘은 12/10
  assert.equal(todayKst(new Date('2026-12-10T14:59:59Z')), '2026-12-10');
  // UTC 12/10 15:00:00 = KST 12/11 00:00:00 → 경계에서 12/11
  assert.equal(todayKst(new Date('2026-12-10T15:00:00Z')), '2026-12-11');
  // 실제 지금: Intl 기준 KST 오늘과 일치해야 한다
  assert.equal(todayKst(), kstTodayIntl());
});

test('addDaysStr(): 월말·연말 경계에서도 하루씩 정확히 전진한다', () => {
  assert.equal(addDaysStr('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysStr('2027-02-28', 1), '2027-03-01');
  assert.equal(addDaysStr('2026-12-11', 1), '2026-12-12');
  assert.equal(addDaysStr('2026-12-11', 7), '2026-12-18');
  assert.equal(addDaysStr('2026-12-11', -1), '2026-12-10');
  assert.equal(addDaysStr('2026-12-11', -7), '2026-12-04');
});

// ---- HTTP: TZ=UTC로 띄운 서버도 KST 오늘을 내놓아야 한다 ----

const PORT = 3463;
const BASE = `http://127.0.0.1:${PORT}`;
let proc;

async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, TZ: 'UTC' },
    stdio: 'pipe',
  });
  await waitUp();
});
after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); proc = null; }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('HTTP: TZ=UTC 서버의 /api/status 오늘 날짜는 KST 기준이다', async () => {
  const r = await fetch(BASE + '/api/status');
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.today, kstTodayIntl(), '서버 TZ가 UTC여도 오늘은 KST 날짜여야 함');
  assert.equal(body.roomsTotal, 16);
});

test('HTTP: 날짜 미지정 호실판도 KST 오늘 날짜를 쓴다', async () => {
  const r = await fetch(BASE + '/api/rooms/grid');
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.date, kstTodayIntl());
  assert.equal(body.floors[0].rooms.length, 8);
  assert.equal(body.floors[1].rooms.length, 8);
});
