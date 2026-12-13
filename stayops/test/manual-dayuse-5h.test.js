// StayOps — + 예약 추가 · 현장 대실 5시간 시간 선택 테스트. Run: npm test
// 태경님 요청(2026-12-13, 정정 확정):
//  - 대실을 고르면 시작 시각 ~ 종료 시각이 나타나고, 기본값은 지금(KST) 30분 올림 ~ +5시간
//  - 시작 시각을 바꾸면 종료를 다시 +5시간으로 맞춘다(자정을 넘겨도 21:00 ~ 02:00 그대로)
//  - 해밀스테이는 5시간 대실만 운영한다 — 3시간·4시간 빠른 버튼은 두지 않는다
//  - 저장은 기존 timeRange({startHour, startMin?, endHour, endMin?}) · 호실 카드·캘린더 제목에도 시간
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DT = require('../public/dayuse-time.js');
const B = require('../public/board-meta.js');
const R = require('../public/room-card.js');
const { normalizeTimeRange, buildCalendarTitle, formatTimeRange } = require('../lib/calendar');

const INDEX_HTML = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const APP_JS = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

// ---- 1) +5시간 자동 계산 ---------------------------------------------------
test('기본값: 지금(KST)을 30분 단위로 올림한 시작 ~ 정확히 5시간 뒤 종료', () => {
  // 2026-12-13 05:10 UTC = KST 14:10 → 14:30 ~ 19:30
  const r = DT.defaultRange(new Date('2026-12-13T05:10:00Z'));
  assert.deepEqual(r.start, { hour: 14, min: 30 });
  assert.deepEqual(r.end, { hour: 19, min: 30 });
  assert.equal(DT.formatHHMM(r.start), '14:30');
  assert.equal(DT.formatHHMM(r.end), '19:30');
  assert.equal(DT.rangeText(r.start, r.end), '14:30 ~ 19:30');
});

test('30분 경계에 딱 맞으면 그대로, 1분만 넘어도 다음 30분으로 올린다', () => {
  // KST 14:00 → 14:00 / KST 14:01 → 14:30
  assert.deepEqual(DT.roundUpTo30(DT.nowKstParts(new Date('2026-12-13T05:00:00Z'))), { hour: 14, min: 0 });
  assert.deepEqual(DT.roundUpTo30(DT.nowKstParts(new Date('2026-12-13T05:01:00Z'))), { hour: 14, min: 30 });
  assert.deepEqual(DT.roundUpTo30({ hour: 14, min: 59 }), { hour: 15, min: 0 });
});

test('시작이 21:00이면 종료는 자정을 넘겨 02:00 (21:00 ~ 02:00)', () => {
  const start = DT.parseHHMM('21:00');
  const end = DT.addHours(start, DT.DEFAULT_HOURS);
  assert.deepEqual(end, { hour: 2, min: 0 });
  assert.equal(DT.formatHHMM(end), '02:00');
  assert.equal(DT.rangeText(start, end), '21:00 ~ 02:00');
  assert.equal(DT.crossesMidnight(start, end), true);
});

test('밤 11시 45분에 열면 시작은 다음 날 00:00, 종료는 05:00', () => {
  // 2026-12-13 14:45 UTC = KST 23:45
  const r = DT.defaultRange(new Date('2026-12-13T14:45:00Z'));
  assert.deepEqual(r.start, { hour: 0, min: 0 });
  assert.deepEqual(r.end, { hour: 5, min: 0 });
});

test('저장 형식: 분이 0이고 자정을 넘지 않으면 기존처럼 {startHour,endHour}', () => {
  assert.deepEqual(DT.toTimeRange({ hour: 14, min: 0 }, { hour: 19, min: 0 }), { startHour: 14, endHour: 19 });
  // 분이 있으면 분까지 · 자정을 넘기면 분을 채워 적는다
  assert.deepEqual(DT.toTimeRange({ hour: 14, min: 30 }, { hour: 19, min: 30 }),
    { startHour: 14, startMin: 30, endHour: 19, endMin: 30 });
  assert.deepEqual(DT.toTimeRange({ hour: 21, min: 0 }, { hour: 2, min: 0 }),
    { startHour: 21, startMin: 0, endHour: 2, endMin: 0 });
});

test('시각 입력은 잘못된 값(25:00)이면 null', () => {
  assert.equal(DT.parseHHMM('25:00'), null);
  assert.equal(DT.parseHHMM('14:70'), null);
  assert.equal(DT.parseHHMM(''), null);
  assert.deepEqual(DT.parseHHMM('9:05'), { hour: 9, min: 5 });
});

// ---- 2) timeRange 저장 형식 정규화 -----------------------------------------
test('normalizeTimeRange: 문자열·객체를 같은 timeRange 형식으로 맞춘다', () => {
  assert.deepEqual(normalizeTimeRange('14:00 ~ 19:00'), { startHour: 14, endHour: 19 });
  assert.deepEqual(normalizeTimeRange('14:30-19:30'), { startHour: 14, startMin: 30, endHour: 19, endMin: 30 });
  assert.deepEqual(normalizeTimeRange('21:00~02:00'), { startHour: 21, startMin: 0, endHour: 2, endMin: 0 });
  assert.deepEqual(normalizeTimeRange({ startHour: 14, endHour: 19 }), { startHour: 14, endHour: 19 });
  assert.deepEqual(normalizeTimeRange({ startHour: 21, startMin: 0, endHour: 2, endMin: 0 }),
    { startHour: 21, startMin: 0, endHour: 2, endMin: 0 });
  assert.equal(normalizeTimeRange('아무 때나'), null);
  assert.equal(normalizeTimeRange({ startHour: 24, endHour: 2 }), null);
  assert.equal(formatTimeRange({ startHour: 14, startMin: 30, endHour: 19, endMin: 30 }), '14:30~19:30');
});

test('구글 캘린더 제목에 대실 시간이 그대로 들어간다', () => {
  assert.equal(
    buildCalendarTitle({ roomNumber: '301', kind: 'dayuse', guestName: '홍길동', channel: 'cash', timeRange: { startHour: 14, endHour: 19 } }),
    '301대실-홍길동(현) 14-19');
  assert.equal(
    buildCalendarTitle({ roomNumber: '301', kind: 'dayuse', guestName: '홍길동', channel: 'cash', timeRange: { startHour: 14, startMin: 30, endHour: 19, endMin: 30 } }),
    '301대실-홍길동(현) 14:30-19:30');
  assert.equal(
    buildCalendarTitle({ roomNumber: '305', kind: 'dayuse', guestName: '홍길동', channel: 'cash', timeRange: { startHour: 21, startMin: 0, endHour: 2, endMin: 0 } }),
    '305대실-홍길동(현) 21:00-02:00');
});

// ---- 3) 호실 카드 표시 ------------------------------------------------------
test('호실 카드에 대실 5시간 시간이 보인다 (분·자정 넘김 포함)', () => {
  const day = (timeRange) => ({ id: 'D1', roomId: 'R302', kind: 'dayuse', status: 'confirmed', guestName: '홍길동', checkIn: '2026-12-13', checkOut: '2026-12-13', timeRange });
  assert.equal(B.dayHoursText(day({ startHour: 14, endHour: 19 })), '14-19');
  assert.equal(B.dayHoursText(day({ startHour: 14, startMin: 30, endHour: 19, endMin: 30 })), '14:30-19:30');
  assert.equal(B.dayHoursText(day({ startHour: 21, startMin: 0, endHour: 2, endMin: 0 })), '21:00-02:00');
  // 기존 문자열 형식도 그대로 읽는다
  assert.equal(B.dayHoursText(day('15:00–20:00')), '15-20');
  // 문장에 붙일 표기 — 시만 있으면 '15-20시', 분이 있으면 그대로
  assert.equal(B.dayHoursDisplay(day({ startHour: 14, endHour: 19 })), '14-19시');
  assert.equal(B.dayHoursDisplay(day({ startHour: 14, startMin: 30, endHour: 19, endMin: 30 })), '14:30-19:30');

  const card = R.buildCard({ room: { id: 'R302', number: '302', typeId: 'DLX' }, hits: [day({ startHour: 14, startMin: 30, endHour: 19, endMin: 30 })], now: new Date(Date.parse('2026-12-13T15:00:00+09:00')) });
  assert.equal(card.main.id, 'D1');
  assert.equal(R.dayuseLine(card.main), '대실 14:30-19:30 홍길동');
});

// ---- 4) 화면(모달) 구성 -----------------------------------------------------
test('+ 예약 추가 모달: 대실 시작~종료 시각 입력이 있고 3시간·4시간 버튼은 없다', () => {
  assert.match(INDEX_HTML, /id="fStartTime"/);
  assert.match(INDEX_HTML, /id="fEndTime"/);
  assert.match(INDEX_HTML, /type="time" id="fStartTime"/);
  assert.match(INDEX_HTML, /type="time" id="fEndTime"/);
  // 캐시 버스트 — 정확한 버전은 고정하지 않는다(다음 배포에서 또 올려도 깨지지 않게 하한만 본다).
  const dayUseVer = /dayuse-time\.js\?v=(\d{8}[a-z])/.exec(INDEX_HTML);
  assert.ok(dayUseVer && dayUseVer[1] >= '20261213c', 'dayuse-time.js 캐시 버스트가 낡음');
  const modal = INDEX_HTML.slice(INDEX_HTML.indexOf('id="addModal"'), INDEX_HTML.indexOf('id="addModal"') + 2500);
  assert.doesNotMatch(modal, /3시간|4시간/, '해밀스테이는 5시간 대실만 운영 — 3·4시간 버튼을 두지 않는다');
  // 앱 코드: 대실을 고르면 기본값(5시간)을 채우고 시작 변경 시 종료를 다시 맞춘다
  assert.match(APP_JS, /applyDayuseTimeDefaults/);
  assert.match(APP_JS, /syncDayuseEndFromStart/);
  assert.match(APP_JS, /DayUseTime\.toTimeRange\(start, end\)/);
});

// ---- 5) 서버: 저장·캘린더 제목 ---------------------------------------------
const PORT = 3477;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-dayuse5h-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 시작 중 */ }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_CAL_WEBHOOK_URL: '', STAYOPS_CAL_WEBHOOK_SECRET: '' },
    stdio: 'pipe',
  });
  await waitUp();
});
after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); proc = null; }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

test('API: 대실 5시간(14:30~19:30)을 timeRange로 저장하고 캘린더 제목에도 넣는다', async () => {
  const r = await fetch(BASE + '/api/bookings', json({
    kind: 'dayuse', channel: 'cash', guestName: '대실오후', checkIn: '2027-09-01', checkOut: '2027-09-01',
    timeRange: { startHour: 14, startMin: 30, endHour: 19, endMin: 30 },
  }));
  const b = await r.json();
  assert.equal(r.status, 201, JSON.stringify(b));
  assert.equal(b.kind, 'dayuse');
  assert.deepEqual(b.timeRange, { startHour: 14, startMin: 30, endHour: 19, endMin: 30 });
  assert.match(String(b.calendarTitle), /대실-대실오후\(현\) 14:30-19:30$/);

  // 저장된 상태에서도 같은 값 — 새로 불러와도 유지
  const list = await (await fetch(BASE + '/api/bookings?from=2027-08-31&to=2027-09-02')).json();
  const saved = list.find(x => x.id === b.id);
  assert.deepEqual(saved.timeRange, { startHour: 14, startMin: 30, endHour: 19, endMin: 30 });
});

test('API: 자정을 넘는 21:00~02:00도 그대로 저장한다', async () => {
  const r = await fetch(BASE + '/api/bookings', json({
    kind: 'dayuse', channel: 'cash', guestName: '대실밤', checkIn: '2027-09-02', checkOut: '2027-09-02',
    timeRange: { startHour: 21, endHour: 2 },
  }));
  const b = await r.json();
  assert.equal(r.status, 201, JSON.stringify(b));
  assert.deepEqual(b.timeRange, { startHour: 21, startMin: 0, endHour: 2, endMin: 0 });
  assert.match(String(b.calendarTitle), / 21:00-02:00$/);
});

test('API: 문자열 시각도 받아 주고, 읽을 수 없는 값은 400', async () => {
  const ok = await fetch(BASE + '/api/bookings', json({
    kind: 'dayuse', channel: 'card', guestName: '대실문자', checkIn: '2027-09-03', checkOut: '2027-09-03', timeRange: '14:00 ~ 19:00',
  }));
  const b = await ok.json();
  assert.equal(ok.status, 201, JSON.stringify(b));
  assert.deepEqual(b.timeRange, { startHour: 14, endHour: 19 });

  const bad = await fetch(BASE + '/api/bookings', json({
    kind: 'dayuse', channel: 'cash', guestName: '대실오류', checkIn: '2027-09-03', checkOut: '2027-09-03', timeRange: '25:00~30:00',
  }));
  const e = await bad.json();
  assert.equal(bad.status, 400);
  assert.equal(e.code, 'bad_time_range');
});
