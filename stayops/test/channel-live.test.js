// StayOps — 5개 예약처 실시간 현황(읽기 연동) 테스트. Run: npm test
//
// 태경 님 요청(2026-12-12): "현재 각 예약처별 몇 개 열려있는지 얼마에 열려있는지",
// "현황과 우리가 열고 닫을 것도".
//  ① 파트너센터 달력 글자 → products 파싱(여기어때·놀 실제 화면 글자 샘플)
//  ② state.channelLive 저장/요약/오래됨(stale) 판정
//  ③ GET /api/channels/live-status — 읽은 값이 없으면 unknown, 있으면 live + 요약
//  ④ POST /api/channels/live-status/refresh — sync 작업 생성
//  ⑤ 브리지가 완료(evidence.live)를 보고하면 현황에 반영, session_expired 는 오류로 남김
// 외부 사이트는 절대 열지 않는다(브라우저 없이 큐·API·파서만 검증).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const live = require('../lib/channels/live');
const parsers = require('../lib/channels/executor/parsers');

const PORT = 3561;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-bridge-token-live';
const ROOT = path.join(__dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-live-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 아직 */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      STATE_FILE,
      STAYOPS_BRIDGE_TOKEN: TOKEN,
      STAYOPS_CAL_WEBHOOK_DISABLED: '1',
      STAYOPS_SSE_PING_MS: '200',
    },
    stdio: 'pipe',
  });
  return waitUp();
}
async function stopServer() {
  if (!proc) return;
  const p = proc;
  proc = null;
  p.kill();
  await new Promise((resolve) => {
    const t = setTimeout(resolve, 4000);
    p.once('exit', () => { clearTimeout(t); resolve(); });
  });
}
const api = async (p, opts) => {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
};
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const bridgePost = (p, o) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-stayops-bridge': TOKEN }, body: JSON.stringify(o) });
const bridgeGet = (p) => api(p, { headers: { 'x-stayops-bridge': TOKEN } });

before(async () => { await startServer(); });
after(async () => { await stopServer(); });

// ---- ① 파서 ---------------------------------------------------------------
test('여기어때 달력 칸 글자 → 객실별 상태·잔여·금액', () => {
  // 2026-12-12 실제 화면(마감된 날) 그대로의 글자 순서
  const lines = ['12', '미니룸', '17시 ~ 익일 11시', '마감', '빠른', '판매', '1', '잔여', '0', '82,000',
    '디럭스', '21시 ~ 익일 11시', '마감', '판매', '2', '잔여', '1', '92,000',
    '디럭스 (도보전용)', '21시 ~ 익일 11시', '마감', '판매', '3', '잔여', '1', '88,000'];
  const products = parsers.parseYeogiCell(lines);
  assert.equal(products.length, 3);
  const mini = products.find((p) => p.type === 'mini');
  assert.equal(mini.state, '마감');
  assert.equal(mini.open, false);
  assert.equal(mini.remaining, 0);
  assert.equal(mini.price, 82000);
  assert.equal(mini.sold, 1);
  const deluxe = products.filter((p) => p.type === 'deluxe');
  assert.equal(deluxe.length, 2);
  assert.deepEqual(deluxe.map((p) => p.price).sort((a, b) => a - b), [88000, 92000]);
});

test('여기어때 판매 중인 날은 open=true, 매진은 open=true·잔여 0', () => {
  const lines = ['13', '미니룸', '17시 ~ 익일 11시', '판매', '빠른', '판매', '1', '잔여', '1', '47,000',
    '디럭스', '17시 ~ 익일 11시', '판매', '빠른', '판매', '0', '잔여', '3', '51,000'];
  const products = parsers.parseYeogiCell(lines);
  assert.equal(products[0].open, true);
  assert.equal(products[0].remaining, 1);
  assert.equal(products[1].remaining, 3);

  const soldout = parsers.parseYeogiCell(['06', '미니룸', '17시 ~ 익일 11시', '매진', '빠른', '판매', '1', '잔여', '0', '47,000']);
  assert.equal(soldout[0].open, true, '매진은 판매 중·재고 0');
  assert.equal(soldout[0].state, '매진');
});

test('놀 달력 칸 글자 → 상태·예약·재고·판매가', () => {
  const lines = ['12', '마감', '디럭스', '(넷플릭스 시청 가능, 스낵바 이용 가능)', '21-11시', '82,800원', '예약 2', '/ 재고 0', '92,000원',
    '마감', '미니룸', '(넷플릭스 시청 가능, 스낵바 이용 가능)', '17-11시', '73,800원', '예약 1', '/ 재고 0', '82,000원',
    '미설정', '긴대실 5시간', '-', '-원', '예약 - / 재고 -', '-원'];
  const products = parsers.parseNolCell(lines);
  assert.equal(products.length, 3);
  assert.equal(products[0].name, '디럭스');
  assert.equal(products[0].state, '마감');
  assert.equal(products[0].sold, 2);
  assert.equal(products[0].remaining, 0);
  assert.equal(products[0].price, 82800);
  assert.equal(products[1].type, 'mini');
  assert.equal(products[2].type, 'dayuse');
  assert.equal(products[2].open, false, '미설정 = 판매 안 함');
});

test('날짜(1~31) 뽑기 — 공휴일 글자가 붙어도', () => {
  assert.equal(parsers.dayOf(['12', '미니룸']), 12);
  assert.equal(parsers.dayOf(['25', '성탄절', '미니룸']), 25);
  assert.equal(parsers.dayOf(['12.12 (토)', '오늘 마감']), 12);
  assert.equal(parsers.dayOf(['미니룸', '잔여 1']), null);
});

// ---- ② 저장소 -------------------------------------------------------------
test('channelLive 저장·요약 — 타입 합산, 지원하지 않는 타입은 supported:false', () => {
  const state = {};
  live.setMonth(state, 'yeogi', '2026-12', {
    '2026-12-12': { products: parsers.parseYeogiCell(['12', '미니룸', '17시 ~ 익일 11시', '마감', '판매', '1', '잔여', '0', '82,000',
      '디럭스', '21시 ~ 익일 11시', '마감', '판매', '2', '잔여', '1', '92,000']) },
    '2026-12-13': { products: parsers.parseYeogiCell(['13', '미니룸', '판매', '판매', '0', '잔여', '1', '47,000']) },
  }, { source: 'executor', url: 'https://ad.goodchoice.kr/...' });
  const view = live.channelView(state, 'yeogi', { date: '2026-12-12' });
  assert.equal(view.status, 'live');
  assert.equal(view.summary.remaining, 1);
  assert.equal(view.summary.closedProducts, 2);
  assert.equal(view.types.mini.open, false);
  assert.equal(view.types.mini.price, 82000);
  assert.equal(view.types.dayuse.supported, false, '여기어때 숙박 탭에는 대실이 없다');
  assert.equal(view.summary.minPrice, 82000);
  assert.equal(view.summary.maxPrice, 92000);
  const next = live.channelView(state, 'yeogi', { date: '2026-12-13' });
  assert.equal(next.types.mini.open, true);
});

test('읽은 지 30분이 지나면 stale, 읽은 값이 없으면 unknown', () => {
  const state = {};
  live.setMonth(state, 'nol', '2026-12', { '2026-12-12': { products: [{ name: '디럭스', type: 'deluxe', state: '판매', price: 51000, remaining: 2 }] } }, { at: new Date(Date.now() - 3600 * 1000).toISOString() });
  assert.equal(live.channelView(state, 'nol', { date: '2026-12-12' }).status, 'stale');
  // 읽은 날짜가 아닌 날은 값 자체가 없다 — 오래된 값이 아니라 '모름'이다.
  assert.equal(live.channelView(state, 'nol', { date: '2026-12-29' }).status, 'unknown');
  const empty = {};
  assert.equal(live.channelView(empty, 'agoda', { date: '2026-12-12' }).status, 'unknown');
});

// ---- ③④⑤ API --------------------------------------------------------------
test('GET /api/channels/live-status — 읽기 전에는 5곳 모두 unknown', async () => {
  const { status, body } = await api('/api/channels/live-status?date=2026-12-12');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.channels.length, 5);
  for (const c of body.channels) {
    assert.equal(c.status, 'unknown');
    assert.equal(c.summary.remaining, 0);
    assert.equal(c.types.dayuse.supported, null, '읽기 전에는 지원 여부도 모른다');
  }
  assert.ok(body.types.find((t) => t.id === 'deluxe'));
});

test('POST /api/channels/live-status/refresh — 조회 작업이 큐에 쌓이고 중복은 만들지 않는다', async () => {
  const first = await api('/api/channels/live-status/refresh', json({ date: '2026-12-12', channels: ['yeogi', 'nol'] }));
  assert.equal(first.status, 200);
  assert.equal(first.body.jobs.length, 2);
  assert.equal(first.body.jobs[0].action, 'sync');
  assert.equal(first.body.jobs[0].status, 'pending_bridge');
  const again = await api('/api/channels/live-status/refresh', json({ date: '2026-12-12', channels: ['yeogi', 'nol'] }));
  assert.equal(again.body.jobs.length, 0, '같은 날짜·같은 동작은 중복 생성하지 않는다');
  assert.equal(again.body.skipped.length, 2);
});

test('브리지가 읽은 값을 완료 보고하면 현황·한 달 요약에 반영된다', async () => {
  const q = await bridgeGet('/api/channels/queue?status=pending_bridge');
  const job = q.body.jobs.find((j) => j.channel === 'yeogi');
  assert.ok(job, '여기어때 조회 작업이 있어야 한다');
  const claim = await bridgePost(`/api/channels/jobs/${job.id}/claim`, { bridgeId: 'test-bridge', leaseMs: 60000 });
  assert.equal(claim.status, 200);
  const evidence = {
    readOnly: true, url: 'https://ad.goodchoice.kr/reservation/calendar/stay/2026-12',
    live: {
      month: '2026-12', source: 'executor', url: 'https://ad.goodchoice.kr/reservation/calendar/stay/2026-12',
      days: {
        '2026-12-12': { products: parsers.parseYeogiCell(['12', '미니룸', '17시 ~ 익일 11시', '마감', '판매', '1', '잔여', '0', '82,000',
          '디럭스', '21시 ~ 익일 11시', '마감', '판매', '2', '잔여', '1', '92,000',
          '디럭스 (도보전용)', '21시 ~ 익일 11시', '마감', '판매', '3', '잔여', '1', '88,000']) },
        '2026-12-13': { products: parsers.parseYeogiCell(['13', '미니룸', '판매', '판매', '0', '잔여', '1', '47,000']) },
      },
    },
  };
  const done = await bridgePost(`/api/channels/jobs/${job.id}/complete`, { leaseToken: claim.body.leaseToken, ok: true, applied: false, evidence });
  assert.equal(done.status, 200);
  const { body } = await api('/api/channels/live-status?date=2026-12-12&month=2026-12');
  const yeogi = body.channels.find((c) => c.id === 'yeogi');
  assert.equal(yeogi.status, 'live');
  assert.equal(yeogi.summary.remaining, 2);
  assert.equal(yeogi.summary.openTypes, 0);
  assert.equal(yeogi.summary.closedTypes, 2);
  assert.equal(yeogi.products.length, 3);
  assert.equal(yeogi.types.mini.price, 82000);
  assert.ok(yeogi.at);
  const month = body.monthDays['2026-12-12'].yeogi;
  assert.equal(month.closed, 3);
  assert.equal(month.remaining, 2);
  assert.equal(body.monthDays['2026-12-13'].yeogi.open, 1);
});

test('세션 만료로 실패하면 현황에 사유가 남고 세션 목록에도 보인다', async () => {
  const q = await bridgeGet('/api/channels/queue?status=pending_bridge');
  const job = q.body.jobs.find((j) => j.channel === 'nol');
  assert.ok(job);
  const claim = await bridgePost(`/api/channels/jobs/${job.id}/claim`, { bridgeId: 'test-bridge', leaseMs: 60000 });
  const done = await bridgePost(`/api/channels/jobs/${job.id}/complete`, {
    leaseToken: claim.body.leaseToken, ok: false, applied: false,
    evidence: { code: 'session_expired', error: '놀 (NOL): 놀 파트너센터 로그인 화면입니다(세션 만료).' },
    error: '놀 (NOL): 놀 파트너센터 로그인 화면입니다(세션 만료).',
  });
  assert.equal(done.status, 200);
  const { body } = await api('/api/channels/live-status?date=2026-12-12');
  const nol = body.channels.find((c) => c.id === 'nol');
  assert.equal(nol.status, 'error');
  assert.match(nol.error, /세션 만료/);
  const sessions = await api('/api/channels/sessions');
  const s = sessions.body.channels.find((c) => c.id === 'nol');
  assert.match(s.lastError, /세션 만료/);
  assert.ok(sessionHasCapabilities(s));
});

function sessionHasCapabilities(s) {
  return Boolean(s.capabilities) && typeof s.capabilities.close === 'boolean';
}

test('채널별 실행 능력(capabilities)이 API로 그대로 보인다 — 안 되는 건 정직하게 false', async () => {
  const { body } = await api('/api/channels/live-status?date=2026-12-12');
  const byId = Object.fromEntries(body.channels.map((c) => [c.id, c]));
  assert.equal(byId.yeogi.capabilities.close, true);
  assert.equal(byId.nol.capabilities.close, true);
  // 2026-12-12: 아고다·꿀스테이·네이버도 열기/닫기·객실 수 실행을 켰다(지원 수준에 맞게 true/'beta').
  assert.ok(byId.agoda.capabilities.close && byId.agoda.capabilities.close !== false, '아고다 닫기');
  assert.ok(byId.agoda.capabilities.open && byId.agoda.capabilities.open !== false, '아고다 열기');
  assert.ok(byId.agoda.capabilities.allotment && byId.agoda.capabilities.allotment !== false, '아고다 객실 수');
  assert.ok(byId.kkulstay.capabilities.close && byId.kkulstay.capabilities.close !== false, '꿀스테이 닫기');
  assert.ok(byId.kkulstay.capabilities.open && byId.kkulstay.capabilities.open !== false, '꿀스테이 열기');
  assert.ok(byId.naver.capabilities.close && byId.naver.capabilities.close !== false, '네이버 닫기');
  assert.ok(byId.naver.capabilities.open && byId.naver.capabilities.open !== false, '네이버 열기');
  assert.equal(byId.naver.capabilities.read, true, '네이버는 공개 달력 읽기가 된다');
  // PR #107 안내 조건(open·close 둘 다 false)이 5곳 어디에도 해당하지 않는다.
  for (const c of body.channels) {
    assert.ok(!(c.capabilities.open === false && c.capabilities.close === false), `${c.id} 자동 반영 미지원 안내 없음`);
  }
});
