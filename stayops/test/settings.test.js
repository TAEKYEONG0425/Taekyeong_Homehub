// StayOps 설정·채널 개폐·호실판 테스트 — Node 내장만 사용. Run: npm test
// 16실 체계(304·504 없음), 304/504 거부, 파트너 계정 마스킹,
// 채널 열기/닫기 dry-run, /api/rooms/grid. 별도 포트/임시 STATE_FILE 사용.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isOurRoomNumber, parseCalendarTitle } = require('../lib/calendar');

const PORT = 3459;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-set-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE },
    stdio: 'pipe',
  });
  return waitUp();
}
async function stopServer() {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); proc = null; }
}
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const patchJson = (o) => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('304호·504호는 우리 호실이 아니다', () => {
  assert.equal(isOurRoomNumber('304'), false);
  assert.equal(isOurRoomNumber('504'), false);
  assert.equal(isOurRoomNumber('303'), true);
  assert.equal(isOurRoomNumber('305'), true);
  assert.equal(isOurRoomNumber('503'), true);
  assert.equal(isOurRoomNumber('505'), true);
  const p304 = parseCalendarTitle('304디럭스-홍길동(네)도');
  assert.equal(p304.roomNumber, '304');
  assert.equal(p304.validRoom, false);
  const p504 = parseCalendarTitle('504미니-홍길동(네)도');
  assert.equal(p504.validRoom, false);
});

test('304/504 예약은 거부된다 (직접 예약·가져오기·배정)', async () => {
  const st = await api('/api/status');
  assert.equal(st.body.roomsTotal, 16);
  const bad = await api('/api/bookings', json({ roomId: 'R304', checkIn: '2026-12-20', checkOut: '2026-12-21' }));
  assert.equal(bad.status, 400);
  const bad2 = await api('/api/bookings', json({ roomId: 'R504', checkIn: '2026-12-20', checkOut: '2026-12-21' }));
  assert.equal(bad2.status, 400);
  const imp = await api('/api/import/calendar', json({
    events: [
      { id: 'ev-304', title: '304디럭스-홍길동(네)도', start: '2026-12-27', end: '2026-12-28' },
      { id: 'ev-504', title: '504미니-홍길동(네)도', start: '2026-12-27', end: '2026-12-28' },
      { id: 'ev-305', title: '305디럭스-홍길동(네)도', start: '2026-12-27', end: '2026-12-28' },
    ],
  }));
  assert.equal(imp.body.imported, 1);
  assert.equal(imp.body.excluded.length, 2);
  assert.ok(imp.body.excluded.every(e => /우리 호실이 아님/.test(e.reason)));
  const list = await api('/api/bookings?from=2026-12-27&to=2026-12-28');
  const some = list.body.find(b => b.calendarEventId === 'ev-305');
  assert.ok(some, '가져온 305호 예약이 있어야 함');
  const assign = await api('/api/bookings/' + some.id + '/assign-room', json({ roomId: 'R504' }));
  assert.equal(assign.status, 400);
});

test('파트너 계정: 저장·마스킹 — 비밀번호는 응답에 절대 평문으로 안 나간다', async () => {
  const secret = 'test-password-1234-절대노출금지';
  const saved = await api('/api/settings/partners', patchJson({ channel: 'yeogi', loginId: 'haemil_yeogi', password: secret }));
  assert.equal(saved.status, 200);
  assert.equal(saved.body.account.loginId, 'haemil_yeogi');
  assert.equal(saved.body.account.passwordSet, true);
  assert.equal(saved.body.account.passwordMasked, '********');
  assert.ok(!JSON.stringify(saved.body).includes(secret), '응답에 비밀번호 평문이 없어야 함');
  const get = await api('/api/settings/partners');
  assert.equal(get.body.partners.yeogi.passwordSet, true);
  assert.ok(!JSON.stringify(get.body).includes(secret), '목록 조회에도 평문이 없어야 함');
  const settings = await api('/api/settings');
  assert.ok(!JSON.stringify(settings.body).includes(secret), '설정 전체 조회에도 평문이 없어야 함');
  assert.equal(settings.body.partnerAccounts.yeogi.passwordMasked, '********');
  // PATCH /api/settings 로는 계정을 바꿀 수 없다 (전용 엔드포인트만)
  const patched = await api('/api/settings', patchJson({ partnerAccounts: { yeogi: { loginId: 'hacked', password: secret } } }));
  assert.equal(patched.body.partnerAccounts.yeogi.loginId, 'haemil_yeogi');
  // 잘못된 채널 / 아이디 없음
  const badCh = await api('/api/settings/partners', patchJson({ channel: 'google', loginId: 'x', password: 'y' }));
  assert.equal(badCh.status, 400);
  const noId = await api('/api/settings/partners', patchJson({ channel: 'nol', loginId: ' ', password: 'y' }));
  assert.equal(noId.status, 400);
  // 삭제
  const del = await api('/api/settings/partners/yeogi', { method: 'DELETE' });
  assert.equal(del.status, 200);
  const afterDel = await api('/api/settings/partners');
  assert.equal(afterDel.body.partners.yeogi, undefined);
});

test('브라우저 실행기 위치 설정', async () => {
  const bad = await api('/api/settings', patchJson({ browserExecutor: { location: '우주정거장' } }));
  assert.equal(bad.status, 400);
  const ok = await api('/api/settings', patchJson({ browserExecutor: { location: 'motel-pc', host: '' } }));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.browserExecutor.location, 'motel-pc');
  const spec = await api('/api/sync/spec');
  const naver = spec.body.channels.find(c => c.channel === 'naver');
  assert.ok(naver.openClose, '채널 스펙에 열기/닫기 방법이 있어야 함');
  assert.match(naver.openClose.method, /Playwright/);
});

test('채널 열기/닫기: 준비 안 되면 409, 아이디만 있어도 실행 큐 생성', async () => {
  // 준비 근거(세션·아이디·식별자)가 없으면 409 + 필요한 것 안내
  const noAcct = await api('/api/channels/naver/open', json({}));
  assert.equal(noAcct.status, 409);
  assert.match(noAcct.body.error, /실행 준비/);
  assert.equal(noAcct.body.applied, false);
  assert.equal(noAcct.body.readiness.ready, false);
  const badCh = await api('/api/channels/google/open', json({}));
  assert.equal(badCh.status, 400);
  const badCh2 = await api('/api/channels/unknown/close', json({}));
  assert.equal(badCh2.status, 404);
  // 파트너 아이디만 저장(비밀번호 없음)해도 실행 작업을 만들 수 있다 — 409 아님
  await api('/api/settings/partners', patchJson({ channel: 'yeogi', loginId: 'haemil_yeogi' }));
  const st = await api('/api/channels/status');
  const yeogi = st.body.channels.find(c => c.id === 'yeogi');
  assert.equal(yeogi.configured, true, '아이디만으로 실행 준비');
  assert.equal(yeogi.configuredSource, 'partner-account');
  const queued = await api('/api/channels/yeogi/close', json({}));
  assert.equal(queued.status, 200);
  assert.equal(queued.body.approved, false);
  assert.equal(queued.body.applied, false);
  assert.equal(queued.body.job.status, 'needs_approval', '승인 없이는 승인 대기로 큐에 남는다');
  assert.equal(queued.body.loginId, 'haemil_yeogi');
  // 모의 실행도 같은 진입점에서 기록되고 브리지로 넘어가지 않는다
  const dry = await api('/api/channels/yeogi/open', json({ dryRun: true }));
  assert.equal(dry.status, 200);
  assert.equal(dry.body.dryRun, true);
  assert.equal(dry.body.job.status, 'done');
  assert.equal(dry.body.job.applied, false);
  // 비밀번호까지 저장한 기존 경로도 그대로 동작하고, 승인하면 브리지 대기로 간다
  const secret = 'test-password-1234-절대노출금지';
  await api('/api/settings/partners', patchJson({ channel: 'agoda', loginId: 'haemil_agoda', password: secret }));
  const open = await api('/api/channels/agoda/open', json({ confirm: true }));
  assert.equal(open.status, 200);
  assert.equal(open.body.approved, true);
  assert.equal(open.body.applied, false);
  assert.equal(open.body.action, 'open');
  assert.equal(open.body.job.status, 'pending_bridge');
  assert.equal(open.body.loginId, 'haemil_agoda');
  assert.ok(!JSON.stringify(open.body).includes(secret), '열기 응답에 비밀번호 평문이 없어야 함');
  const close = await api('/api/channels/agoda/close', json({}));
  assert.equal(close.status, 200);
  assert.equal(close.body.action, 'close');
  assert.equal(close.body.applied, false);
  assert.equal(close.body.loginId, 'haemil_agoda');
  // 비밀번호 없이 아이디만 바꾸면 기존 비밀번호 유지
  await api('/api/settings/partners', patchJson({ channel: 'agoda', loginId: 'haemil_agoda2', password: '' }));
  const open2 = await api('/api/channels/agoda/open', json({ date: '2026-12-16' }));
  assert.equal(open2.status, 200);
  assert.equal(open2.body.loginId, 'haemil_agoda2');
});

test('설정의 비밀번호 없는 채널 식별자만으로도 실행 준비가 된다', async () => {
  // 설정 탭이 저장하는 channelAccounts(문자열 또는 {identifier})는 비밀번호가 아니다.
  const patch = await api('/api/settings', patchJson({
    channelAccounts: {
      nol: 'xorud8584@naver.com',
      naver: { identifier: 'xorud8584 · bizes/878582' },
      kkulstay: 'xorud8584',
    },
  }));
  assert.equal(patch.status, 200);
  const st = await api('/api/channels/status');
  const nol = st.body.channels.find(c => c.id === 'nol');
  const naver = st.body.channels.find(c => c.id === 'naver');
  assert.equal(nol.configured, true, '식별자만으로 실행 준비');
  assert.equal(nol.configuredSource, 'channel-identifier');
  assert.equal(naver.configured, true);
  assert.equal(naver.configuredSource, 'channel-identifier');
  const open = await api('/api/channels/nol/open', json({ dryRun: true }));
  assert.equal(open.status, 200);
  assert.equal(open.body.loginId, 'xorud8584@naver.com');
  assert.equal(open.body.readiness.source, 'channel-identifier');
  assert.equal(open.body.job.status, 'done');
});

test('호실판: 층당 8실, 304·504 없음, 상태 포함', async () => {
  const { status, body } = await api('/api/rooms/grid?date=2026-12-11');
  assert.equal(status, 200);
  assert.equal(body.date, '2026-12-11');
  assert.equal(body.floors.length, 2);
  assert.deepEqual(body.floors.map(f => f.floor), [3, 5]);
  for (const f of body.floors) {
    assert.equal(f.rooms.length, 8);
    assert.ok(f.rooms.every(r => ['free', 'occupied', 'dayuse', 'overbooked'].includes(r.status)));
  }
  assert.deepEqual(body.floors[0].rooms.map(r => r.number), ['301', '302', '303', '305', '306', '307', '308', '309']);
  assert.deepEqual(body.floors[1].rooms.map(r => r.number), ['501', '502', '503', '505', '506', '507', '508', '509']);
  assert.ok(!JSON.stringify(body).includes('"304"') && !JSON.stringify(body).includes('"504"'));
  // 오늘(2026-12-11) 샘플 예약: 302·303호 숙박 있음
  const r302 = body.floors[0].rooms.find(r => r.number === '302');
  assert.equal(r302.status, 'occupied');
  assert.equal(r302.booking.guestName, '홍*동');
  const r305 = body.floors[0].rooms.find(r => r.number === '305');
  assert.equal(r305.status, 'free');
  assert.equal(typeof body.unassignedCount, 'number');
  assert.ok(Array.isArray(body.unassigned));
  assert.ok(body.layout.mobile && body.layout.pc);
});

// ---- 경쟁가 기본 반경(km): 설정 저장 → 서버 기본값으로 실제 반영 (2026-12-12 전수 점검) ----
// 예전에는 설정 화면이 competitorRadiusKm을 저장만 하고 서버는 늘 3km를 썼다.
// 이제 저장한 값이 /api/status의 radiusKmDefault와 /api/competitors(반경 없이 호출)의
// 기본 반경이 되고, 범위 밖·글자는 400으로 막는다.
test('설정의 경쟁 모텔 반경이 저장되고 대시보드·요약의 기본 반경이 된다', async () => {
  const before = await api('/api/status');
  assert.equal(before.body.radiusKmDefault, 3, '기본은 3km');

  const saved = await api('/api/settings', patchJson({ competitorRadiusKm: 7.5 }));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.competitorRadiusKm, 7.5);

  const st = await api('/api/status');
  assert.equal(st.body.radiusKmDefault, 7.5, '저장한 반경이 기본값이 된다');

  const summary = await api('/api/competitors/summary');
  assert.equal(summary.status, 200);
  assert.equal(summary.body.radiusKm, 7.5, '반경을 안 보내면 설정값을 쓴다');

  // 요청에 반경을 주면 그 값이 우선이다(화면의 [반경 적용] 그대로).
  const one = await api('/api/competitors/summary?radiusKm=1');
  assert.equal(one.body.radiusKm, 1);

  // 범위 밖·숫자 아님은 저장하지 않고 400
  for (const bad of [0, -2, 51, 'abc']) {
    const r = await api('/api/settings', patchJson({ competitorRadiusKm: bad }));
    assert.equal(r.status, 400, `bad radius ${bad} → 400`);
    assert.equal(r.body.code, 'bad_radius');
  }
  const still = await api('/api/status');
  assert.equal(still.body.radiusKmDefault, 7.5, '실패한 요청은 기존 값을 바꾸지 않는다');

  // 0.5km(최소)도 받는다
  const min = await api('/api/settings', patchJson({ competitorRadiusKm: 0.5 }));
  assert.equal(min.status, 200);
  assert.equal((await api('/api/status')).body.radiusKmDefault, 0.5);

  // 다른 테스트에 영향이 없게 기본값으로 되돌린다
  await api('/api/settings', patchJson({ competitorRadiusKm: 3 }));
});
