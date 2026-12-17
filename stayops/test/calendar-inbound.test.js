// StayOps — 구글 캘린더 → StayOps 실시간 인바운드 웹훅 테스트.
// 실제 구글 캘린더는 부르지 않는다. Apps Script 캘린더 트리거가 보내는 모양
// ({id, summary, start:'YYYY-MM-DD', end:'YYYY-MM-DD'})을 그대로 넣고
// 인증·생성·갱신·취소·변경분 모드·호실 보호를 검증한다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const calinbound = require('../lib/calinbound');

const PORT = 3487;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-bridge-token-5678';
const SECRET = 'inbound-secret-0123456789abcdef';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-cal-inbound-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;
let createdId = null; // 생성 테스트에서 만든 예약 id (호실 보호 테스트에서 사용)

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
function startServer(env = {}) {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT), STATE_FILE, STAYOPS_BRIDGE_TOKEN: TOKEN,
      // 인바운드 secret. 아웃바운드 웹훅은 꺼서 실제 Apps Script를 부르지 않는다.
      STAYOPS_CAL_WEBHOOK_SECRET: SECRET,
      // 호실 변경은 테스트 내내 'delayed'로 남겨 보호 로직을 검증한다.
      STAYOPS_CAL_DELAY_MS: '600000',
      ...env,
    },
    stdio: 'pipe',
  });
  return waitUp();
}
async function stopServer() {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); proc = null; }
}
async function api(p, opts = {}) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const post = (body, headers = { 'X-Stayops-Cal-Secret': SECRET }) => api('/api/calendar/webhook-sync', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
});
const bridgePost = (p, body) => api(p, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-stayops-bridge': TOKEN },
  body: JSON.stringify(body),
});
const syncStatus = () => api('/api/calendar/webhook-sync/status', { headers: { 'x-stayops-bridge': TOKEN } });
// Apps Script가 보내는 모양(문자열 날짜). CalendarApp id는 접미사가 붙을 수 있다.
const ev = (id, summary, start, end, extra = {}) => ({ id, summary, start, end, ...extra });
const WINDOW = { from: '2027-06-01', to: '2027-09-01' };

before(async () => {
  await startServer();
  // 초기 샘플(seed) 예약을 지워 테스트 대상을 내가 만든 예약으로 한정한다.
  const clean = await bridgePost('/api/calendar/sync', { events: [], removeMock: true });
  assert.equal(clean.status, 200);
});
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('인증: secret 없으면 401, 틀린 secret도 401', async () => {
  const r1 = await api('/api/calendar/webhook-sync', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [] }),
  });
  assert.equal(r1.status, 401);
  assert.equal(r1.body.error, 'unauthorized');

  const r2 = await post({ events: [] }, { 'X-Stayops-Cal-Secret': 'wrong-secret' });
  assert.equal(r2.status, 401);

  const r3 = await post({ events: [], secret: 'wrong-secret' }, {});
  assert.equal(r3.status, 401);
});

test('인증: Basic Auth 비밀번호 자리에 secret을 넣어도 통과', async () => {
  const auth = 'Basic ' + Buffer.from('stayops:' + SECRET).toString('base64');
  const r = await post({ events: [] }, { Authorization: auth });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.auth, 'basic');
});

test('인증: 본문 secret 만으로도 통과(헤더 없음) + 이벤트가 아니면 400', async () => {
  const ok = await post({ events: [], secret: SECRET }, {});
  assert.equal(ok.status, 200);
  assert.equal(ok.body.auth, 'body');
  const bad = await post({ events: 'nope' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'events_array_required');
});

test('생성: Apps Script 이벤트 목록 → 미배정 예약 생성(파서·기준은 /api/calendar/sync와 동일)', async () => {
  const r = await post({
    events: [
      ev('e1', '디럭스-홍길동(때)도', '2027-06-01', '2027-06-03'),
      ev('e2', '307대실-전혜수(야)도 15-20', '2027-06-05', '2027-06-05'),
      ev('e3', '노르-곽정훈(14-17) 드레스1', '2027-06-05', '2027-06-05'),
      ev('e4', '305디럭스-김취소(때)도', '2027-06-08', '2027-06-09', { status: 'cancelled' }),
    ],
    window: WINDOW,
    source: 'apps-script',
    trigger: 'onCalendarChange',
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.counts.created, 2, '숙박(e1)·대실(e2) 두 건 생성');
  assert.equal(r.body.counts.excluded, 1, '개인 일정 1건 제외(취소 일정은 목록에서 빠짐)');
  const b = r.body.created.find(x => x.calendarEventId === 'e1');
  createdId = b.id;
  assert.equal(b.status, 'confirmed');
  assert.equal(b.source, 'calendar');
  assert.equal(b.assignment, 'unassigned');
  assert.equal(b.calendarEventId, 'e1');

  const st = await syncStatus();
  assert.equal(st.status, 200);
  assert.equal(st.body.configured, true);
  assert.equal(st.body.last.fetched, 3, '취소 일정은 목록에서 빠진 3건');
  assert.equal(st.body.last.counts.created, 2);
  assert.ok(st.body.last.trigger);
});

test('갱신: 같은 일정이 @google.com 접미사 id로 와도 중복 생성하지 않고 갱신', async () => {
  const r = await post({
    events: [
      ev('e1@google.com', '302디럭스-홍길순(때)도', '2027-06-02', '2027-06-04'),
      ev('e2', '307대실-전혜수(야)도 15-20', '2027-06-05', '2027-06-05'),
    ],
    window: WINDOW,
    mode: 'changes',
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.counts.created, 0, '접미사만 다른 같은 일정은 새로 만들지 않음');
  assert.equal(r.body.counts.updated, 1);
  const u = r.body.updated[0];
  assert.equal(u.id, createdId);
  assert.ok(u.changes.includes('roomId'));
  assert.equal(u.before.roomId, null);
  assert.equal(u.before.guestName, '홍길동');
});

test('변경분 모드(changes): 목록에 없는 예약은 취소하지 않는다', async () => {
  const r = await post({ events: [ev('e9', '509미니-새손님(아)도', '2027-07-01', '2027-07-02')], window: WINDOW, mode: 'changes' });
  assert.equal(r.body.counts.created, 1);
  assert.equal(r.body.counts.cancelled, 0);

  // 새 예약 번호는 기존 예약과 겹치면 안 된다(예전엔 카운터가 저장되지 않아 B0013 등이 중복됐다).
  const ids = (await api('/api/bookings?from=2027-05-01&to=2027-10-01')).body.map(b => b.id);
  const newId = r.body.created[0].id;
  assert.equal(ids.filter(id => id === newId).length, 1, `예약 번호 중복: ${newId}`);
  const next = await post({ events: [ev('e11', '307미니-또손님(네)도', '2027-08-01', '2027-08-02')], window: WINDOW, mode: 'changes' });
  const second = next.body.created[0].id;
  assert.notEqual(second, newId, '다음 동기화도 새 번호를 이어서 매겨야 함');
  assert.equal(ids.includes(second), false, `두 번째 번호 중복: ${second}`);
});

test('전체 모드(full): 1회 누락은 유지, 2회 연속 누락에만 취소(구간 안)', async () => {
  const events = [
    ev('e1', '302디럭스-홍길순(때)도', '2027-06-02', '2027-06-04'),
    ev('e9', '509미니-새손님(아)도', '2027-07-01', '2027-07-02'),
    ev('e11', '307미니-또손님(네)도', '2027-08-01', '2027-08-02'),
  ];
  const first = await post({ events, window: WINDOW });
  assert.equal(first.status, 200);
  assert.equal(first.body.counts.cancelled, 0, '1회 누락은 취소하지 않는다(오탐 방지)');
  assert.equal(first.body.counts.missed, 1);
  assert.equal(first.body.missThreshold, 2);
  const kept = await api('/api/bookings?from=2027-06-04&to=2027-06-06');
  assert.equal(kept.body.find(b => b.calendarEventId === 'e2').status, 'confirmed');

  const second = await post({ events, window: WINDOW });
  assert.equal(second.body.counts.cancelled, 1, '2회 연속 누락된 e2(6/5 대실)만 취소');
  assert.equal(second.body.cancelled[0].id, kept.body.find(b => b.calendarEventId === 'e2').id);
  const booked = await api('/api/bookings?from=2027-06-04&to=2027-06-06');
  const e2 = booked.body.find(b => b.calendarEventId === 'e2');
  assert.equal(e2.status, 'cancelled');
  assert.match(String(e2.cancelledReason), /연속 2회 누락/);
});

test('보호: 1분 지연 큐에 대기 중인 호실 변경을 구버전 캘린더 목록이 되돌리지 않는다', async () => {
  // 미배정 예약(e1)에 305호를 배정 → 지연 큐에 제목 쓰기가 쌓인다(아직 구글엔 안 감).
  const assigned = await bridgePost(`/api/bookings/${createdId}/assign-room`, { roomId: 'R305' });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  assert.equal(assigned.body.booking.roomId, 'R305');
  assert.equal(assigned.body.calendarUpdate.status, 'delayed');

  const stBefore = await syncStatus();
  assert.ok(stBefore.body.protectedBookings.includes(createdId), '쓰기 대기 중인 예약이 보호 목록에 있어야 함');

  // 그 사이 다른 일정이 바뀌어 트리거가 전체 목록을 보냈다 — e1은 아직 옛 제목(미배정).
  const r = await post({
    events: [
      ev('e1', '디럭스-홍길순(때)도', '2027-06-02', '2027-06-04'),
      ev('e9', '509미니-새손님(아)도', '2027-07-01', '2027-07-02'),
      ev('e10', '308디럭스-새예약(네)도', '2027-07-10', '2027-07-11'),
    ],
    window: WINDOW,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.counts.roomProtected, 1);
  assert.equal(r.body.roomProtected[0].id, createdId);
  assert.equal(r.body.roomProtected[0].keptRoomId, 'R305');
  assert.equal(r.body.roomProtected[0].calendarRoomId, null);
  assert.equal(r.body.counts.created, 1, '다른 신규 예약은 정상 생성');

  const after = await api('/api/bookings?from=2027-06-02&to=2027-06-04');
  const e1 = after.body.find(b => b.id === createdId);
  assert.equal(e1.roomId, 'R305', '호실은 로컬 값 유지');
  assert.equal(e1.assignment, 'assigned');
  assert.ok(String(e1.calendarTitle).startsWith('305'), `로컬 제목 유지: ${e1.calendarTitle}`);
});

test('취소: 투숙 중 예약이라도 full 목록에서 연속 2회 빠지면 자동 취소한다(2026-12-17 보류 폐지)', async () => {
  const today = (await api('/api/status')).body.today;
  const add = (n) => {
    const d = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)) + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const win = { from: add(-2), to: add(3) };
  const made = await post({
    events: [ev('e50', '505디럭스-오늘투숙(때)도', add(-1), add(1))],
    window: win,
  });
  assert.equal(made.body.counts.created, 1);
  const id = made.body.created[0].id;
  // 그 일정이 전체 목록에서 빠졌다 — 1회는 연속 누락 가드로 유지
  const list = [ev('e51', '506디럭스-다른손님(때)도', add(1), add(2))];
  const first = await post({ events: list, window: win });
  assert.equal(first.status, 200);
  assert.equal(first.body.counts.cancelled, 0, '1회 누락은 취소하지 않음');
  assert.ok(first.body.missed.some(x => x.id === id));
  // 두 번째 연속 누락 → 취소
  const second = await post({ events: list, window: win });
  assert.equal(second.status, 200);
  assert.equal(second.body.counts.cancelled, 1, '투숙 중 예약도 연속 2회 누락이면 취소');
  assert.equal(second.body.counts.cancelHeld, 0, '보류는 더 이상 없다');
  assert.equal(second.body.cancelled[0].id, id);
  const st = await syncStatus();
  assert.ok(!(st.body.last.cancelHeld || []).some(x => x.id === id), '보류 기록은 남지 않음');
  const saved = await api(`/api/bookings?from=${add(-1)}&to=${add(1)}`);
  const mine = saved.body.find(b => b.id === id);
  assert.equal(mine.status, 'cancelled');
  assert.match(String(mine.cancelledReason), /연속 2회 누락/);
  assert.equal(mine.calendarHoldReason, undefined);
  // 다시 캘린더에 나타나면 되살아난다
  const back = await post({ events: [ev('e50', '505디럭스-오늘투숙(때)도', add(-1), add(1))], window: win });
  assert.equal(back.status, 200);
  const after = await api(`/api/bookings?from=${add(-1)}&to=${add(1)}`);
  assert.equal(after.body.find(b => b.id === id).status, 'confirmed');
});

test('상태 API: 마지막 수신 요약과 이력(secret 미노출)', async () => {
  const st = await syncStatus();
  assert.equal(st.status, 200);
  assert.equal(st.body.configured, true);
  assert.ok(st.body.last.at);
  assert.ok(Array.isArray(st.body.history) && st.body.history.length >= 3);
  assert.equal(JSON.stringify(st.body).includes(SECRET), false, 'secret은 응답에 없어야 함');
  const noToken = await api('/api/calendar/webhook-sync/status');
  assert.equal(noToken.status, 401);
});

test('인바운드 secret 설정이 없으면 503 (아웃바운드만 꺼진 상태)', async () => {
  await stopServer();
  await startServer({ STAYOPS_CAL_WEBHOOK_SECRET: '', STAYOPS_CAL_WEBHOOK_DISABLED: '1' });
  const r = await post({ events: [] });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'not_configured');
});

test('calinbound.authorize 단위: 같은 길이/다른 길이 모두 안전하게 거부', () => {
  const secret = 'abcdef0123456789';
  assert.equal(calinbound.authorize({ secret, headerSecret: secret }).ok, true);
  assert.equal(calinbound.authorize({ secret, headerSecret: 'abcdef012345678' }).ok, false);
  assert.equal(calinbound.authorize({ secret, headerSecret: '' }).ok, false);
  assert.equal(calinbound.authorize({ secret: '', headerSecret: '' }).ok, false);
  assert.equal(calinbound.parseBasic('Basic ' + Buffer.from('u:p').toString('base64')).pass, 'p');
  assert.equal(calinbound.parseBasic('Bearer x'), null);
  assert.equal(calinbound.normalizeEvent({ id: 'x', status: 'cancelled' }), null);
});
