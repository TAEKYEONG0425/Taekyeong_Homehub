// StayOps — 채널 관리 '한 달 캘린더' + 일괄 적용 테스트. Run: npm test
//
// 태경 님 요청(2026-12-12): 채널 관리 화면에 한 달 캘린더를 두고, 날짜를 여러 개 골라
// 5개 예약처(여기어때·야놀자(놀)·아고다·네이버·꿀스테이) × 객실 타입 3종
// (deluxe=디럭스 / mini=미니룸 / dayuse=대실)의 열기·닫기·금액·열어 둘 객실 수를
// 한 번에 바꾼다.
//  ① GET  /api/channels/calendar?month=YYYY-MM — 저장된 규칙 + 날짜별 뱃지 요약
//  ② POST /api/channels/calendar/apply — 검증 → state.channelCalendar 저장 → persist(SSE)
//     + 브리지가 소비할 'bulk-apply' 작업 생성
//  ③ 실제 파트너센터에는 아무 것도 적용하지 않는다(외부 사이트 무접촉, applied:false).
//     그래서 이 테스트도 외부 사이트를 건드리지 않고 state.json·큐·SSE만 본다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3541;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-bridge-token-chcal';
const ROOT = path.join(__dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-chcal-'));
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
      // 구글 캘린더 웹훅·25초 keepalive가 테스트를 흔들지 않게 한다.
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
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const bridgeGet = (p) => api(p, { headers: { 'x-stayops-bridge': TOKEN } });
const applyCalendar = (o) => api('/api/channels/calendar/apply', json(o));
const readState = () => JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
const MONTH = '2026-12';
const CHANNELS = ['agoda', 'yeogi', 'nol', 'kkulstay', 'naver'];
const TYPES = ['deluxe', 'mini', 'dayuse'];

// 테스트용 SSE 클라이언트 — rev가 올랐는지만 본다.
async function openSse() {
  const ctrl = new AbortController();
  const r = await fetch(BASE + '/api/events', { signal: ctrl.signal, headers: { Accept: 'text/event-stream' } });
  const st = { r, ctrl, reader: r.body.getReader(), dec: new TextDecoder(), buf: '' };
  st.close = () => { try { ctrl.abort(); } catch (_) { /* 이미 닫힘 */ } };
  return st;
}
async function readUntil(st, pred, ms = 6000) {
  const deadline = Date.now() + ms;
  while (!pred(st.buf)) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error('timeout — 받은 것: ' + JSON.stringify(st.buf.slice(-300)));
    const chunk = await Promise.race([
      st.reader.read(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('read timeout')), left)),
    ]);
    if (chunk.done) throw new Error('SSE 스트림이 끝났습니다');
    st.buf += st.dec.decode(chunk.value, { stream: true });
  }
  return st.buf;
}
function stateRevs(buf) {
  const out = [];
  for (const block of buf.split('\n\n')) {
    if (!block.includes('event: state-changed')) continue;
    const m = /data:\s*(\{[^]*\})/.exec(block);
    if (!m) continue;
    try { out.push(JSON.parse(m[1]).rev); } catch (_) { /* 조각 */ }
  }
  return out;
}

before(async () => { await startServer(); });
after(async () => {
  await stopServer();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---- ① 월간 조회 --------------------------------------------------------------
test('월간 캘린더 조회: 빈 달은 days가 비고 5개 예약처·3타입 메타가 온다', async () => {
  const { status, body } = await api('/api/channels/calendar?month=' + MONTH);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.month, MONTH);
  assert.deepEqual(body.types.map((t) => t.id), TYPES);
  assert.deepEqual(body.types.map((t) => t.name), ['디럭스', '미니룸', '대실']);
  assert.deepEqual(body.channels.map((c) => c.id), CHANNELS);
  assert.deepEqual(body.days, {}, '아직 저장된 규칙이 없다');
  assert.equal(body.totals.days, 0);
  assert.ok(body.today, 'today(영업일)가 온다');
  assert.match(body.note, /실제 파트너센터/);
});

test('월간 캘린더 조회: month 형식이 틀리면 400', async () => {
  for (const bad of ['2026-13', '2026-1', 'abc', '2026-00']) {
    const { status, body } = await api('/api/channels/calendar?month=' + encodeURIComponent(bad));
    assert.equal(status, 400, `${bad}는 400이어야 합니다`);
    assert.equal(body.ok, false);
  }
});

test('조회는 저장도 SSE도 만들지 않는다 (새로고침 순환 방지)', async () => {
  const before = (await api('/api/version')).body.rev;
  for (let i = 0; i < 3; i++) await api('/api/channels/calendar?month=' + MONTH);
  await new Promise((r) => setTimeout(r, 300));
  const after = (await api('/api/version')).body.rev;
  assert.equal(after, before, 'GET만으로 rev가 올라갔다');
});

// ---- ② 검증 ------------------------------------------------------------------
test('일괄 적용 검증: 날짜·규칙·채널이 잘못되면 400', async () => {
  const cases = [
    [{ dates: [], channels: ['yeogi'], rules: { deluxe: { open: 'close' } } }, '빈 dates'],
    [{ dates: ['2026-02-30'], channels: ['yeogi'], rules: { deluxe: { open: 'close' } } }, '없는 날짜'],
    [{ dates: ['2026-12-12'], channels: ['yeogi'], rules: {} }, '빈 rules'],
    [{ dates: ['2026-12-12'], channels: ['yeogi'], rules: { deluxe: { open: 'maybe' } } }, '잘못된 open'],
    [{ dates: ['2026-12-12'], channels: ['yeogi'], rules: { deluxe: { price: -1 } } }, '음수 금액'],
    [{ dates: ['2026-12-12'], channels: ['yeogi'], rules: { penthouse: { open: 'close' } } }, '없는 타입'],
    [{ dates: ['2026-12-12'], channels: ['booking'], rules: { deluxe: { open: 'close' } } }, '없는 채널'],
  ];
  for (const [body, label] of cases) {
    const r = await applyCalendar(body);
    assert.equal(r.status, 400, `${label}: 400이어야 합니다 (${JSON.stringify(r.body)})`);
    assert.equal(r.body.ok, false, label);
  }
  const month = await api('/api/channels/calendar?month=' + MONTH);
  assert.deepEqual(month.body.days, {}, '검증 실패는 아무 것도 저장하지 않는다');
});

test('모의 실행(dryRun)은 저장도 큐 등록도 하지 않는다', async () => {
  const r = await applyCalendar({
    dates: ['2026-12-25'], channels: ['naver'],
    rules: { deluxe: { open: 'close' } }, dryRun: true,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.dryRun, true);
  assert.equal(r.body.preview.cells, 1);
  assert.equal(r.body.preview.fields, 1);
  assert.match(r.body.note, /모의 실행/);
  const month = await api('/api/channels/calendar?month=' + MONTH);
  assert.equal(month.body.days['2026-12-25'], undefined, '모의 실행은 저장하지 않는다');
  const jobs = await bridgeGet('/api/channels/jobs?limit=50');
  assert.equal(jobs.body.jobs.filter((j) => j.action === 'bulk-apply').length, 0, '모의 실행은 큐에 넣지 않는다');
});

// ---- ③ 한 날짜 · 한 예약처 -----------------------------------------------------
test('한 날짜·한 예약처 닫기: 셀 요약이 즉시 오고 브리지 대기 작업이 만들어진다', async () => {
  const r = await applyCalendar({
    dates: ['2026-12-12'], channels: ['yeogi'],
    rules: { deluxe: { open: 'close' } }, confirm: true,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.applied, false, '실제 파트너센터 반영은 아니다');
  assert.equal(r.body.saved.cells, 1);
  assert.deepEqual(r.body.saved.channels, ['yeogi']);
  assert.equal(r.body.jobs.length, 1);
  assert.equal(r.body.jobs[0].action, 'bulk-apply');
  assert.equal(r.body.jobs[0].channel, 'yeogi');
  assert.equal(r.body.jobs[0].status, 'pending_bridge', 'confirm:true면 브리지 대기');
  assert.deepEqual(r.body.jobs[0].dates, ['2026-12-12']);
  assert.equal(r.body.jobs[0].plan.url, 'https://ad.goodchoice.kr/home');
  assert.ok(r.body.jobs[0].plan.steps.some((s) => s.do === 'bulk' && s.roomType === 'deluxe'));
  assert.match(r.body.note, /아직 반영하지 않았습니다/);

  // 응답에 실려 온 이번 달 요약으로 화면이 바로 칠할 수 있다.
  const day = r.body.days['2026-12-12'];
  assert.equal(day.channels.yeogi.deluxe.open, false);
  assert.equal(day.summary.closed, 1);
  assert.equal(day.summary.cells, 1);
  assert.equal(r.body.totals.days, 1);
});

// ---- ④ 여러 날짜 × 5개 예약처 × 3타입 ---------------------------------------------
test('여러 날짜 × 5개 예약처 × 3타입: 열기/닫기·금액·객실 수가 모두 저장된다', async () => {
  const dates = ['2026-12-20', '2026-12-21', '2026-12-22'];
  const rules = {
    deluxe: { open: 'open', price: 85000, allotment: 2 },
    mini: { open: 'close' },
    dayuse: { price: '40000', allotment: '1' }, // 문자열 숫자도 받는다
  };
  const r = await applyCalendar({ dates, channels: CHANNELS, rules });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.saved.dates, 3);
  assert.equal(r.body.saved.cells, 3 * 5 * 3, '3일 × 5곳 × 3타입 = 45칸');
  assert.equal(r.body.jobs.length, 5);
  assert.equal(r.body.needsApproval, 5, 'confirm 없이는 승인 대기까지만');
  assert.equal(r.body.pendingBridge, 0);

  const month = await api('/api/channels/calendar?month=' + MONTH);
  for (const date of dates) {
    const day = month.body.days[date];
    assert.ok(day, `${date}가 저장되어야 합니다`);
    for (const ch of CHANNELS) {
      for (const type of TYPES) assert.ok(day.channels[ch][type], `${date} ${ch} ${type}`);
      assert.equal(day.channels[ch].deluxe.open, true);
      assert.equal(day.channels[ch].deluxe.price, 85000);
      assert.equal(day.channels[ch].deluxe.allotment, 2);
      assert.equal(day.channels[ch].mini.open, false);
      assert.equal(day.channels[ch].dayuse.price, 40000);
      assert.equal(day.channels[ch].dayuse.allotment, 1);
    }
    assert.equal(day.summary.opened, 5, '디럭스 열기 5칸');
    assert.equal(day.summary.closed, 5, '미니룸 닫기 5칸');
    assert.equal(day.summary.priced, 10, '디럭스·대실 금액 10칸');
    assert.equal(day.summary.allotment, 10);
    assert.equal(day.summary.edited, 10);
    assert.equal(day.summary.cells, 15);
  }
  assert.equal(month.body.totals.days, 4, '12일 + 20~22일');

  // 다른 항목을 다시 지정하지 않으면 남아 있는다(부분 갱신).
  const partial = await applyCalendar({ dates: ['2026-12-20'], channels: ['yeogi'], rules: { deluxe: { price: 95000 } } });
  assert.equal(partial.status, 200);
  const after = await api('/api/channels/calendar?month=' + MONTH);
  const cell = after.body.days['2026-12-20'].channels.yeogi.deluxe;
  assert.equal(cell.price, 95000, '금액만 바뀐다');
  assert.equal(cell.open, true, '열기 상태는 그대로');
  assert.equal(cell.allotment, 2, '객실 수도 그대로');
});

// ---- ⑤ 영속성 -----------------------------------------------------------------
test('영속성: data/state.json에 남고 서버를 다시 켜도 그대로다', async () => {
  const saved = readState();
  assert.ok(saved.channelCalendar, 'state.channelCalendar가 없다');
  assert.equal(saved.channelCalendar['2026-12-21'].nol.mini.open, false);
  assert.equal(saved.channelCalendar['2026-12-21'].agoda.dayuse.price, 40000);
  assert.ok(saved.channelJobs.some((j) => j.action === 'bulk-apply' && j.status === 'needs_approval'), '큐가 state에 남는다');

  await stopServer();
  await startServer();
  const month = await api('/api/channels/calendar?month=' + MONTH);
  assert.equal(month.status, 200);
  assert.equal(month.body.days['2026-12-21'].channels.nol.mini.open, false);
  assert.equal(month.body.days['2026-12-22'].channels.naver.deluxe.price, 85000);
  const jobs = await bridgeGet('/api/channels/jobs?limit=50');
  assert.ok(jobs.body.jobs.some((j) => j.action === 'bulk-apply' && j.channel === 'nol'), '재시작 후에도 작업이 남는다');
});

// ---- ⑥ SSE -------------------------------------------------------------------
test('SSE: 일괄 적용이 state-changed(rev 증가)를 보낸다', async () => {
  const sse = await openSse();
  try {
    await readUntil(sse, (b) => b.includes('event: hello'));
    const hello = JSON.parse(/\{[\s\S]*\}/.exec(sse.buf.slice(sse.buf.indexOf('event: hello')))[0]);
    const start = hello.rev;
    const r = await applyCalendar({
      dates: ['2026-12-28'], channels: ['kkulstay'],
      rules: { dayuse: { open: 'close', allotment: 0 } }, confirm: true,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await readUntil(sse, (b) => stateRevs(b).some((rev) => rev > start));
    const revs = stateRevs(sse.buf);
    assert.ok(revs.length >= 1);
    assert.ok(Math.max(...revs) > start, 'rev가 올라야 한다');
    const v = (await api('/api/version')).body;
    assert.ok(v.rev >= Math.max(...revs));
  } finally {
    sse.close();
  }
});

// ---- ⑥-2 구버전 state 마이그레이션 ---------------------------------------------
test('구버전 state에 channelCalendar가 없어도 기동 때 자동으로 채운다', async () => {
  await stopServer();
  const raw = readState();
  delete raw.channelCalendar;
  fs.writeFileSync(STATE_FILE, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  await startServer();
  const month = await api('/api/channels/calendar?month=' + MONTH);
  assert.equal(month.status, 200, '없던 필드가 있어도 조회가 된다');
  assert.deepEqual(month.body.days, {}, '없던 규칙은 빈 달로 시작한다');
  const r = await applyCalendar({
    dates: ['2026-12-30'], channels: ['naver'], rules: { mini: { open: 'open' } }, confirm: true,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const saved = readState();
  assert.ok(saved.channelCalendar, '저장하면 필드가 생긴다');
  assert.equal(saved.channelCalendar['2026-12-30'].naver.mini.open, true);
});

// ---- ⑦ UI 배선 ----------------------------------------------------------------
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');

function fnBody(name) {
  const i = app.indexOf(`async function ${name}(`) >= 0 ? app.indexOf(`async function ${name}(`) : app.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `${name} 함수가 없습니다`);
  const j = app.indexOf('\n}\n', i);
  assert.ok(j > i, `${name} 함수 끝을 찾지 못했습니다`);
  return app.slice(i, j + 2);
}

test('UI: 예약 · 작업 탭의 채널 관리에 한 달 캘린더(월 이동·7열 격자)가 있다', () => {
  const start = html.indexOf('id="tab-work"');
  assert.ok(start > 0);
  const work = html.slice(start, html.indexOf('id="tab-pricing"', start));
  assert.match(work, /id="channelCalendarCard"/);
  assert.match(work, /id="chcalPrevBtn"[^>]*>◀</);
  assert.match(work, /id="chcalNextBtn"[^>]*>▶</);
  assert.match(work, /id="chcalMonthLabel"/);
  assert.match(work, /id="chcalGrid"[^>]*class="chcal-grid"|class="chcal-grid"[^>]*id="chcalGrid"/);
  // 7열 격자(일~토) — 머리줄이 7칸이다.
  const wd = /<div class="chcal-weekdays"[\s\S]*?<\/div>/.exec(work);
  assert.ok(wd, '요일 머리줄이 없습니다');
  assert.equal((wd[0].match(/<span/g) || []).length, 7, '일~토 7칸이어야 합니다');
  assert.match(css, /\.chcal-grid\{display:grid;grid-template-columns:repeat\(7,1fr\)/);
});

test('UI: 빠른 일괄 선택 버튼 평일(일~목)·금·토·전체·해제가 있다', () => {
  const pairs = [
    ['chcalQuickWeekday', '평일(일~목)'],
    ['chcalQuickFri', '금'],
    ['chcalQuickSat', '토'],
    ['chcalQuickAll', '전체'],
    ['chcalQuickClear', '해제'],
  ];
  for (const [id, label] of pairs) {
    const m = new RegExp(`id="${id}"[^>]*>${label.replace(/[()]/g, '\\$&')}<`).exec(html);
    assert.ok(m, `${label} 버튼(id=${id})이 없습니다`);
  }
  // 일~목 = 일(0)·월(1)·화(2)·수(3)·목(4), 금(5), 토(6)로 나눠 고른다.
  const body = fnBody('chcalToggleGroup');
  assert.match(body, /chcalGroupDates/);
  const group = fnBody('chcalGroupDates');
  assert.match(group, /weekday:\s*\[0,\s*1,\s*2,\s*3,\s*4\]/);
  assert.match(group, /fri:\s*\[5\]/);
  assert.match(group, /sat:\s*\[6\]/);
  // 날짜 클릭은 다중 선택 토글
  const toggle = fnBody('chcalToggleDate');
  assert.match(toggle, /chcalSelected\.has\(date\)/);
  assert.match(toggle, /aria-pressed/);
});

test('UI: 예약처 5곳과 디럭스·미니룸·대실 3타입 입력(판매·금액·객실 수)이 있다', () => {
  for (const [id, label] of [['yeogi', '여기어때'], ['nol', '야놀자'], ['agoda', '아고다'], ['naver', '네이버'], ['kkulstay', '꿀스테이']]) {
    assert.match(html, new RegExp(`class="chcal-channel" value="${id}"[^>]*>\\s*${label}`), `${label} 체크박스`);
  }
  assert.match(html, /id="chcalChannelAll"[^>]*>전체</, '예약처 전체 선택 칩이 없습니다');
  assert.match(app, /chcalCheckedChannels/);
  for (const type of TYPES) {
    assert.match(html, new RegExp(`class="chcal-open" data-type="${type}"`), `${type} 판매 상태`);
    assert.match(html, new RegExp(`class="chcal-price" data-type="${type}"`), `${type} 금액`);
    assert.match(html, new RegExp(`class="chcal-allot" data-type="${type}"`), `${type} 객실 수`);
  }
  // 판매 상태 3택: 변경 안 함 / 열기 / 닫기
  assert.match(html, /<option value="">변경 안 함<\/option>/);
  assert.match(html, /<option value="open">열기<\/option>/);
  assert.match(html, /<option value="close">닫기<\/option>/);
  const types = /const CHCAL_TYPES = \[([\s\S]*?)\];/.exec(app);
  assert.ok(types, 'CHCAL_TYPES가 없습니다');
  for (const t of TYPES) assert.match(types[1], new RegExp(`id: '${t}'`));
});

test('UI: 일괄 적용 버튼이 선택 일수와 함께 보이고 API로 저장한다', () => {
  assert.match(html, /id="chcalApplyBtn"[^>]*>선택 날짜\(\d+일\)에 일괄 적용</);
  assert.match(app, /'선택 날짜\(' \+ n \+ '일\)에 일괄 적용'/);
  assert.match(app, /api\('\/api\/channels\/calendar\?month='/);
  assert.match(app, /api\('\/api\/channels\/calendar\/apply'/);
  const apply = fnBody('chcalApply');
  assert.match(apply, /confirm: true/, '버튼을 누른 실행 작업은 브리지 대기로 넣는다');
  assert.match(apply, /renderChannelCalendar\(\)/, '응답의 날짜 요약으로 셀을 바로 갱신해야 합니다');
  assert.match(apply, /chcalMsg\(/, '상태 안내 메시지가 없습니다');
  // 첫 화면에서 달력도 불러온다.
  assert.match(fnBody('loadAll'), /await loadChannelCalendar\(\)/);
});

test('UI: 캐시 버스트(?v=)를 이 기능 이전보다 올렸다', () => {
  const appV = /src="app\.js\?v=(\d{8}[a-z])"/.exec(html);
  assert.ok(appV, 'app.js?v=... 태그가 없습니다');
  assert.ok(appV[1] > '20261212j', `app.js 캐시 버스트가 올라가지 않았습니다: ${appV[1]}`);
  const cssV = /style\.css\?v=(\d{8}[a-z])/.exec(html);
  assert.ok(cssV, 'style.css?v=... 태그가 없습니다');
  assert.ok(cssV[1] > '20261212j', `style.css 캐시 버스트가 올라가지 않았습니다: ${cssV[1]}`);
});
