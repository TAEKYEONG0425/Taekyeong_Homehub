// StayOps — 5개 채널 카드 UI (예약·작업 탭) 테스트.
// 프론트만 다룬다(백엔드는 건드리지 않음). 실제 외부 사이트는 절대 건드리지 않는다.
//  - 정적 검사: index.html/app.js/style.css에 카드·버튼·자동 새로고침이 있고, 기존 칩이 남아 있다.
//  - 단위 검사: channel-cards.js 순수 렌더 — 연결/미연결/마감/대기/오류/미연결(API 없음) 상태.
//  - API 검사: 카드가 읽는 필드(/api/channels/status·/api/status)가 실제로 오고,
//    준비 안 된 채널의 닫기/열기는 409로 거절된다(가짜 성공 없음).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
const cardsJs = fs.readFileSync(path.join(PUBLIC, 'channel-cards.js'), 'utf8');
const ChannelCards = require(path.join(PUBLIC, 'channel-cards.js'));

function rule(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp('(?:^|\\n)' + esc + '\\{', 'm').exec(css);
  if (!m) return '';
  const i = m.index + m[0].indexOf(selector);
  return css.slice(i, css.indexOf('}', i) + 1);
}

// ---- 정적 검사 ---------------------------------------------------------------
test('HTML: 채널 카드 영역이 채널 관리 카드 안에 있고 기존 칩도 그대로 있다', () => {
  const admin = html.slice(html.indexOf('id="channelAdmin"'));
  assert.match(admin, /id="channelCards"/, '#channelCards 없음');
  assert.match(admin, /id="channelBadges"/, '기존 #channelBadges가 사라지면 안 됨');
  assert.match(html, /<script src="channel-cards\.js\?v=[^"]+"><\/script>/, 'channel-cards.js 로딩 없음');
  const order = html.indexOf('<script src="channel-cards.js') < html.indexOf('<script src="app.js');
  assert.ok(order, 'channel-cards.js는 app.js보다 먼저 로딩해야 함');
});

test('app.js: 채널 카드 렌더·버튼 위임·15초 자동 새로고침이 있다', () => {
  assert.match(app, /function renderChannelCards\(\)/, 'renderChannelCards 없음');
  assert.match(app, /StayOpsChannelCards\.renderChannelCardsHTML/, '순수 렌더 모듈 호출 없음');
  assert.match(app, /data-ch-action/, '카드 버튼 위임(data-ch-action) 없음');
  assert.match(app, /\/api\/channels\/' \+ id \+ '\/open'/, '채널별 열기 호출 없음');
  assert.match(app, /\/api\/channels\/' \+ (id|pendingChannelClose) \+ '\/close'/, '채널별 닫기 호출 없음');
  assert.match(app, /\/api\/channels\/' \+ id \+ '\/sync'/, '채널별 동기화 호출 없음');
  assert.match(app, /pendingChannelClose/, '닫기 확인 모달의 채널 분기 없음');
  assert.match(app, /}, 15000\);/, '15초 자동 새로고침 없음');
  assert.match(app, /document\.hidden/, '숨김 화면 건너뛰기 없음');
  assert.match(app, /#tab-work.*classList\.contains\('active'\)/, '예약·작업 탭일 때만 새로고침 조건 없음');
  assert.match(app, /loadTodayRemaining\(\)/, '잔여 객실 수 갱신 없음');
});

test('CSS: 채널 카드 그리드·카드 규칙이 있다', () => {
  assert.match(rule('.ch-cards'), /display:grid/, '.ch-cards 그리드 없음');
  assert.match(rule('.ch-card'), /border-left:4px solid var\(--ch/, '.ch-card 채널 색상 테두리 없음');
  assert.match(rule('.ch-card-pill.on'), /background:#E7F6EC/, '연결됨 알약 색상 없음');
  assert.match(rule('.ch-card-pill.off'), /background:#FBE6E4/, '미연결 알약 색상 없음');
});

test('channel-cards.js: 계정·세션·쿠키·비밀번호를 다루지 않는다', () => {
  assert.doesNotMatch(cardsJs, /password|cookie|loginId|secret/i, '카드 모듈에 자격증명 흔적이 있음');
});

// ---- 단위 검사: 순수 렌더 ----------------------------------------------------
const META = [
  { id: 'agoda', name: '아고다', color: '#7E57C2', partnerUrl: 'https://portal.agoda.com/mldc/en-us/app/ari/calendar/84905909' },
  { id: 'yeogi', name: '여기어때', color: '#E53935', partnerUrl: 'https://ad.goodchoice.kr/home' },
  { id: 'nol', name: '놀 (NOL)', color: '#1E88E5', partnerUrl: 'https://partner.yanolja.com/' },
  { id: 'kkulstay', name: '꿀스테이', color: '#EAB308', partnerUrl: 'https://pms.coolstay.co.kr/' },
  { id: 'naver', name: '네이버', color: '#03C75A', partnerUrl: 'https://partner.booking.naver.com/bizes/878582' },
];
function statusOf(overrides = {}) {
  return {
    ok: true, today: '2026-12-12', autoCloseChannels: false,
    bridge: { bridgeId: null, lastSeenAt: null, connected: false },
    channels: META.map(m => ({
      id: m.id, name: m.name, kind: 'ota', partnerUrl: m.partnerUrl,
      configured: false, configuredSource: null, bridgeSession: false,
      hasSession: false, lastSyncAt: null, todayClosed: false,
      pendingJobs: 0, needsApproval: 0, lastError: null, lastJobAt: null,
      ...(overrides[m.id] || {}),
    })),
  };
}
function cardFor(out, id) {
  const i = out.indexOf(`data-ch="${id}"`);
  assert.ok(i >= 0, `${id} 카드 없음`);
  return out.slice(i, out.indexOf('</article>', i));
}

test('렌더: API 없으면(status null) 5장 모두 미연결, 가짜 연결 없음', () => {
  const out = ChannelCards.renderChannelCardsHTML({ channels: META, status: null, remaining: null });
  assert.equal((out.match(/ch-card-pill unknown/g) || []).length, 5, '미연결 알약 5장');
  assert.doesNotMatch(out, /연결됨|로그인 유효/, 'API 없는데 연결됨이 보이면 안 됨');
  assert.doesNotMatch(out, /잔여 \d+실/, 'API 없는데 잔여 숫자가 보이면 안 됨');
  assert.match(out, /\/api\/channels\/status/, '백엔드 확인 불가 안내 없음');
  for (const m of META) assert.match(cardFor(out, m.id), /data-ch-action="close".*data-ch-action="open".*data-ch-action="sync"/s, `${m.id} 버튼 3개 없음`);
});

test('렌더: 세션 있으면 연결됨·로그인 유효, 잔여는 모텔 전체 값으로 보인다', () => {
  const st = statusOf({ agoda: { hasSession: true, configured: true, configuredSource: 'bridge-session', lastSyncAt: '2026-12-12T03:00:00.000Z' } });
  const out = ChannelCards.renderChannelCardsHTML({ channels: META, status: st, remaining: 3 });
  const agoda = cardFor(out, 'agoda');
  assert.match(agoda, /연결됨/, '연결됨 표시 없음');
  assert.match(agoda, /로그인 유효/, '로그인 유효 표시 없음');
  assert.match(agoda, /오늘 판매 중 · 잔여 3실 \(전체\)/, '잔여 3실 (전체) 표시 없음');
  assert.match(agoda, /마지막 동기화 \d\d:\d\d/, '동기화 시각 없음');
  const yeogi = cardFor(out, 'yeogi');
  assert.match(yeogi, /미설정/, '세션 없는 채널은 미설정');
  assert.match(out, /브리지 미연결/, '브리지 끊김 안내 없음');
});

test('렌더: 식별자만 있으면 로그인 필요, 마감이면 마감 표시, 대기·승인 건수 표시', () => {
  const st = statusOf({
    yeogi: { configured: true, configuredSource: 'partner-account', pendingJobs: 2, needsApproval: 1 },
    nol: { hasSession: true, configured: true, configuredSource: 'bridge-session', todayClosed: true, lastError: '브라우저 응답 없음' },
  });
  const out = ChannelCards.renderChannelCardsHTML({ channels: META, status: st, remaining: 0 });
  const yeogi = cardFor(out, 'yeogi');
  assert.match(yeogi, /로그인 필요/, '로그인 필요 표시 없음');
  assert.match(yeogi, /파트너 계정/, '연결 근거 표시 없음');
  assert.match(yeogi, /대기 2건 · 승인 필요 1건/, '대기·승인 건수 없음');
  const nol = cardFor(out, 'nol');
  assert.match(nol, /오늘 마감됨/, '오늘 마감 표시 없음');
  assert.doesNotMatch(nol, /잔여 \d+실/, '마감인데 잔여가 보이면 안 됨');
  assert.match(nol, /오류: 브라우저 응답 없음/, '오류 표시 없음');
});

test('렌더: 채널 이름·주소는 이스케이프되고 파트너 링크는 https만 단다', () => {
  const evil = [{ id: 'agoda', name: '<img src=x onerror=alert(1)>', color: '#7E57C2', partnerUrl: 'javascript:alert(1)' }];
  const out = ChannelCards.renderChannelCardsHTML({ channels: evil, status: statusOf(), remaining: null });
  assert.doesNotMatch(out, /<img src=x/, '이름이 이스케이프되지 않음');
  assert.match(out, /&lt;img/, '이름 이스케이프 없음');
  assert.doesNotMatch(out, /href="javascript:/, 'javascript: 링크가 달리면 안 됨');
});

// ---- API 검사: 카드가 읽는 필드와 버튼 거절 경로 -------------------------------
const PORT = 3483;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-bridge-token-1234';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-chcards-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_BRIDGE_TOKEN: TOKEN },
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
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('API: 채널 상태가 카드가 읽는 필드를 전부 돌려준다', async () => {
  const { status, body } = await api('/api/channels/status');
  assert.equal(status, 200);
  assert.deepEqual(body.channels.map(c => c.id), ['agoda', 'yeogi', 'nol', 'kkulstay', 'naver']);
  for (const c of body.channels) {
    for (const f of ['hasSession', 'lastSyncAt', 'todayClosed', 'pendingJobs', 'needsApproval', 'lastError', 'configured', 'configuredSource', 'bridgeSession', 'partnerUrl', 'name']) {
      assert.ok(f in c, `${c.id}에 ${f} 필드 없음`);
    }
  }
  assert.ok('connected' in body.bridge, 'bridge.connected 없음');
});

test('API: /api/status가 카드의 잔여 객실 수(모텔 전체)를 돌려준다', async () => {
  const { status, body } = await api('/api/status');
  assert.equal(status, 200);
  assert.equal(typeof body.remainingToday, 'number');
  assert.equal(typeof body.roomsTotal, 'number');
  assert.equal(body.roomsTotal, 16, '해밀스테이 총 16실');
});

test('API: 준비 안 된 채널의 닫기/열기는 409로 거절된다(가짜 성공 없음)', async () => {
  const close = await api('/api/channels/yeogi/close', json({ date: '2026-12-12', confirm: true }));
  assert.equal(close.status, 409, '준비 안 된 닫기가 200이면 안 됨');
  assert.ok(close.body.error, '거절 사유 없음');
  const open = await api('/api/channels/agoda/open', json({ date: '2026-12-12', confirm: true }));
  assert.equal(open.status, 409, '준비 안 된 열기가 200이면 안 됨');
});

test('API: 채널별 동기화(confirm:true)는 작업을 큐에 넣는다', async () => {
  const { status, body } = await api('/api/channels/nol/sync', json({ confirm: true }));
  assert.equal(status, 200);
  assert.equal(body.approved, true);
  assert.equal(body.jobs[0].status, 'pending_bridge');
  assert.equal(body.jobs[0].channel, 'nol');
  assert.equal(body.jobs[0].action, 'sync');
  const jobs = await api('/api/channels/jobs?channel=nol&limit=5');
  assert.ok(jobs.body.jobs.some(j => j.action === 'sync'), '작업 목록에 동기화 작업 없음');
});
