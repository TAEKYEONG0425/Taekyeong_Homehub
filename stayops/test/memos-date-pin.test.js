// 날짜별 메모 · 압정(📌) 고정 — 단위 + API 통합 + 화면 배선 테스트
// Run: cd stayops && TZ=Asia/Seoul npm test
//
// 태경님 요청(2026-12-12):
//  · 메모는 적은 날짜(영업일)에만 보이고, 내일로 넘어가면 사라진다.
//  · 중요한 메모는 카드 왼쪽 위 📌를 눌러 고정하면 날짜가 바뀌어도 맨 위에 계속 보인다.
//  · 예전(date 없이 저장된) 메모는 작성 시각(영업일 KST) 날짜로 보정해 유실되지 않는다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const MemoView = require(path.join(ROOT, 'public', 'memo-view'));
const BusinessDay = require(path.join(ROOT, 'public', 'business-day'));
const { defaultState } = require(path.join(ROOT, 'lib', 'store'));

// ---- 1. 순수 규칙(memo-view.js) — 서버·화면이 같은 파일을 쓴다 -----------------

test('메모 날짜: 저장된 date가 있으면 그것, 없으면 작성 시각의 영업일(11:00 KST 경계)', () => {
  assert.equal(MemoView.memoDate({ date: '2026-12-05', at: '2026-12-12T10:00:00+09:00' }), '2026-12-05');
  // 12/12 02:30 KST = 아직 12/11 영업일 (10:59까지 전날)
  assert.equal(MemoView.memoDate({ at: '2026-12-12T02:30:00+09:00' }), '2026-12-11');
  // 12/12 11:00 KST부터는 12/12 영업일
  assert.equal(MemoView.memoDate({ at: '2026-12-12T11:00:00+09:00' }), '2026-12-12');
  // 잘못된 date는 없는 것으로 보고 작성 시각으로 보정한다
  assert.equal(MemoView.memoDate({ date: '2026-13-99', at: '2026-12-12T15:00:00+09:00' }), '2026-12-12');
  assert.equal(MemoView.memoDate({}), '');
});

test('목록: 그 날짜 메모만 보이고, 고정(📌) 메모는 날짜가 달라도 함께 보인다', () => {
  const list = [
    { id: 'M0001', text: '12/11 메모', at: '2026-12-11T12:00:00+09:00', date: '2026-12-11' },
    { id: 'M0002', text: '12/12 메모', at: '2026-12-12T12:00:00+09:00', date: '2026-12-12' },
    { id: 'M0003', text: '12/13 메모', at: '2026-12-13T12:00:00+09:00', date: '2026-12-13' },
    { id: 'M0004', text: '12/11 고정', at: '2026-12-11T09:00:00+09:00', date: '2026-12-11', pinned: true },
  ];
  assert.deepEqual(MemoView.visibleMemos(list, '2026-12-12').map(m => m.id), ['M0004', 'M0002']);
  assert.deepEqual(MemoView.visibleMemos(list, '2026-12-11').map(m => m.id), ['M0004', 'M0001']);
  assert.deepEqual(MemoView.visibleMemos(list, '2026-12-14').map(m => m.id), ['M0004']);
});

test('정렬: 고정 메모가 먼저, 각 묶음 안에서는 최신 작성순', () => {
  const list = [
    { id: 'M0001', at: '2026-12-12T09:00:00+09:00', date: '2026-12-12' },
    { id: 'M0002', at: '2026-12-12T10:00:00+09:00', date: '2026-12-12' },
    { id: 'M0003', at: '2026-12-01T10:00:00+09:00', date: '2026-12-01', pinned: true },
    { id: 'M0004', at: '2026-12-02T10:00:00+09:00', date: '2026-12-02', pinned: true },
  ];
  const out = MemoView.visibleMemos(list, '2026-12-12');
  assert.deepEqual(out.map(m => m.id), ['M0004', 'M0003', 'M0002', 'M0001']);
  // 고정이 없으면 그냥 최신순
  assert.deepEqual(MemoView.sortMemos(list.filter(m => !m.pinned)).map(m => m.id), ['M0002', 'M0001']);
});

test('300건 정리에서도 고정 메모는 지우지 않는다', () => {
  const list = [];
  for (let i = 1; i <= 305; i++) {
    list.push({ id: 'M' + String(i).padStart(4, '0'), at: `2026-11-01T00:00:${String(i % 60).padStart(2, '0')}+09:00`, date: '2026-11-01' });
  }
  // 가장 오래된(정리 대상) 메모 하나를 고정해 둔다
  list[0].pinned = true;
  const kept = MemoView.trimMemos(list, 300);
  assert.equal(kept.length, 300);
  assert.ok(kept.some(m => m.id === list[0].id), '고정 메모는 300건 정리에서 빠지면 안 된다');
  assert.equal(kept.filter(m => m.pinned).length, 1);
});

test('표시 문구: 고정 메모는 적은 날짜(12/11)·시각을 함께 보여 준다', () => {
  assert.equal(MemoView.dateBadge({ date: '2026-12-11' }), '12/11');
  assert.equal(MemoView.dayLabel('2026-12-12'), '12/12 (토)');
  assert.equal(MemoView.whenText('2026-12-12T14:05:00+09:00', new Date('2026-12-12T20:00:00+09:00')), '12/12 14:05');
});

// ---- 2. API 통합 — 날짜 필터·보정·고정/해제·SSE ------------------------------

const PORT = 3494;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-memo-date-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

// 예전 앱이 저장한 모양 그대로(date·pinned 없음) 시작한다 — 서버가 켜지며 보정해야 한다.
function seedLegacyState() {
  const st = defaultState();
  st.memos = [
    { id: 'M0001', text: '예전 메모 A', at: '2026-12-12T02:30:00+09:00' },  // 영업일 12/11
    { id: 'M0002', text: '예전 메모 B', at: '2026-12-12T11:30:00+09:00' },  // 영업일 12/12
  ];
  st.nextMemo = 3;
  fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2));
}
async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, TZ: 'Asia/Seoul' },
    stdio: 'pipe',
  });
  return waitUp();
}
async function stopServer() {
  if (!proc) return;
  const p = proc;
  proc = null;
  p.kill();
  await new Promise(r => p.once('exit', r));
}
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const jsonPost = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const jsonPatch = (o) => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
async function openSse() {
  const ac = new AbortController();
  const res = await fetch(BASE + '/api/events', { signal: ac.signal, headers: { Accept: 'text/event-stream' } });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  async function readUntil(pred, ms = 3000) {
    const t0 = Date.now();
    while (!pred(buf)) {
      if (Date.now() - t0 > ms) return false;
      const { value, done } = await reader.read();
      if (done) return false;
      buf += dec.decode(value, { stream: true });
    }
    return true;
  }
  return { readUntil, close: () => { try { ac.abort(); } catch (_) {} } };
}

before(async () => { seedLegacyState(); await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('서버가 켜질 때 예전 메모(date 없음)를 작성 시각의 영업일로 보정하고 state.json에 남긴다', async () => {
  const all = await api('/api/memos');
  assert.equal(all.status, 200);
  const a = all.body.memos.find(m => m.id === 'M0001');
  const b = all.body.memos.find(m => m.id === 'M0002');
  assert.equal(a.date, '2026-12-11', '02:30 KST에 적은 예전 메모는 12/11 영업일');
  assert.equal(b.date, '2026-12-12');
  assert.equal(a.pinned, false, 'pinned 기본값은 false');
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.equal(saved.memos.find(m => m.id === 'M0001').date, '2026-12-11', '보정 결과가 파일에도 저장돼야 한다');
});

test('GET ?date= 는 그 날짜 메모만 돌려준다 (내일로 넘어가면 안 보인다)', async () => {
  const d11 = await api('/api/memos?date=2026-12-11');
  assert.equal(d11.status, 200);
  assert.deepEqual(d11.body.memos.map(m => m.id), ['M0001']);
  assert.equal(d11.body.date, '2026-12-11');
  const d12 = await api('/api/memos?date=2026-12-12');
  assert.deepEqual(d12.body.memos.map(m => m.id), ['M0002']);
  // 메모가 없는 날
  const d13 = await api('/api/memos?date=2026-12-13');
  assert.deepEqual(d13.body.memos, []);
  assert.equal(d13.body.count, 0);
});

test('날짜 형식이 틀린 GET은 400', async () => {
  const bad = await api('/api/memos?date=12/12');
  assert.equal(bad.status, 400);
  const bad2 = await api('/api/memos?date=2026-13-01');
  assert.equal(bad2.status, 400);
});

test('POST에 date를 함께 보내면 그 날짜 메모로 저장된다', async () => {
  const r = await api('/api/memos', jsonPost({ text: '12/11 인수인계', date: '2026-12-11' }));
  assert.equal(r.status, 201);
  assert.equal(r.body.date, '2026-12-11');
  assert.equal(r.body.pinned, false);
  const d11 = await api('/api/memos?date=2026-12-11');
  assert.ok(d11.body.memos.some(m => m.text === '12/11 인수인계'));
  // 다른 날짜에는 안 보인다
  const d12 = await api('/api/memos?date=2026-12-12');
  assert.equal(d12.body.memos.some(m => m.text === '12/11 인수인계'), false);
});

test('POST에 date가 없으면 서버가 영업일로 채운다 (예전 화면 호환)', async () => {
  const beforeDay = BusinessDay.businessToday();
  const r = await api('/api/memos', jsonPost({ text: '날짜 없이 적은 메모' }));
  const afterDay = BusinessDay.businessToday();
  assert.equal(r.status, 201);
  assert.ok([beforeDay, afterDay].includes(r.body.date), `영업일(${beforeDay})이어야 한다: ${r.body.date}`);
});

test('POST에 잘못된 date는 400', async () => {
  const bad = await api('/api/memos', jsonPost({ text: 'x', date: '2026-02-31' }));
  assert.equal(bad.status, 400);
});

test('PATCH pinned=true → 날짜가 바뀌어도 맨 위에 보이고, false로 풀면 그 날짜에만', async () => {
  const d11 = await api('/api/memos?date=2026-12-11');
  const target = d11.body.memos.find(m => m.id === 'M0001');
  assert.ok(target);

  const pin = await api('/api/memos/M0001', jsonPatch({ pinned: true }));
  assert.equal(pin.status, 200);
  assert.equal(pin.body.memo.pinned, true);

  // 다른 날짜(12/12)를 봐도 고정 메모가 맨 위에 있다
  const d12 = await api('/api/memos?date=2026-12-12');
  assert.equal(d12.body.memos[0].id, 'M0001', '고정 메모가 목록 맨 위여야 한다');
  assert.equal(d12.body.pinnedCount, 1);

  // 고정을 풀면 다시 12/11에만 보인다
  const unpin = await api('/api/memos/M0001', jsonPatch({ pinned: false }));
  assert.equal(unpin.status, 200);
  assert.equal(unpin.body.memo.pinned, false);
  const d12after = await api('/api/memos?date=2026-12-12');
  assert.equal(d12after.body.memos.some(m => m.id === 'M0001'), false, '고정을 풀면 그 날짜에만 보인다');
  const d11after = await api('/api/memos?date=2026-12-11');
  assert.ok(d11after.body.memos.some(m => m.id === 'M0001'));
});

test('PATCH는 없는 메모 404 · 잘못된 값 400', async () => {
  assert.equal((await api('/api/memos/M9999', jsonPatch({ pinned: true }))).status, 404);
  assert.equal((await api('/api/memos/M0002', jsonPatch({ pinned: 'yes' }))).status, 400);
  assert.equal((await api('/api/memos/M0002', jsonPatch({}))).status, 400);
});

test('메모 저장·고정은 SSE(state-changed)로 다른 폰에 알린다', async () => {
  const sse = await openSse();
  try {
    assert.ok(await sse.readUntil(b => b.includes('event: hello')), 'hello 프레임을 못 받았다');
    const r = await api('/api/memos/M0002', jsonPatch({ pinned: true }));
    assert.equal(r.status, 200);
    assert.ok(await sse.readUntil(b => b.includes('event: state-changed')), '고정 변경이 SSE로 오지 않는다');
  } finally {
    sse.close();
    await api('/api/memos/M0002', jsonPatch({ pinned: false }));
  }
});

test('GET만으로는 rev가 오르지 않는다 (알림 순환 없음)', async () => {
  const before = (await api('/api/version')).body.rev;
  await api('/api/memos');
  await api('/api/memos?date=2026-12-12');
  await new Promise(r => setTimeout(r, 300));
  const after = (await api('/api/version')).body.rev;
  assert.equal(after, before, '메모 조회만으로 rev가 올라가면 화면이 무한 새로고침된다');
});

test('서버를 다시 켜도 날짜·고정이 그대로 남는다', async () => {
  await api('/api/memos/M0002', jsonPatch({ pinned: true }));
  await stopServer();
  await startServer();
  const list = await api('/api/memos?date=2026-12-13');
  assert.equal(list.body.memos[0] && list.body.memos[0].id, 'M0002', '재시작 후에도 12/12에 적은 고정 메모가 보여야 한다');
  await api('/api/memos/M0002', jsonPatch({ pinned: false }));
});

// ---- 3. 화면 배선 — 📌 버튼 자리·클릭·날짜 전환 ------------------------------

const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');

test('메모 카드 머리에 지금 보는 날짜가 보이고, memo-view.js가 app.js보다 먼저 실린다', () => {
  assert.match(html, /id="memoDayLabel"/);
  assert.ok(html.indexOf('memo-view.js?v=') > 0, 'memo-view.js 스크립트가 없다');
  assert.ok(html.indexOf('memo-view.js?v=') < html.indexOf('app.js?v='), 'app.js보다 먼저 실려야 한다');
});

test('캐시 버스트: index.html의 모든 ?v= 값이 같은 최신 버전이다', () => {
  const versions = [...html.matchAll(/\?v=([0-9A-Za-z_.-]+)/g)].map(m => m[1]);
  assert.ok(versions.length >= 10);
  assert.equal(new Set(versions).size, 1, `버전이 섞여 있다: ${[...new Set(versions)].join(', ')}`);
  assert.notEqual(versions[0], '20261212q', '이번 변경으로 버전이 올라가야 한다');
});

test('압정(📌)은 카드 왼쪽 위 모서리에 절대 위치로 놓인다', () => {
  const item = css.slice(css.indexOf('.memo-item{'), css.indexOf('.memo-item{') + 220);
  assert.match(item, /position:relative/);
  assert.match(item, /padding:7px 10px 7px 27px/, '📌 자리만큼 왼쪽 여백이 있어야 글자와 겹치지 않는다');
  const pin = css.slice(css.indexOf('.memo-pin{'), css.indexOf('.memo-pin{') + 260);
  assert.match(pin, /position:absolute/);
  assert.match(pin, /left:3px/);
  assert.match(pin, /top:2px/);
  assert.match(css, /\.memo-pin\[aria-pressed="true"\]/, '고정 상태 표시 스타일이 없다');
  assert.match(css, /\.memo-item\.pinned/, '고정 카드 강조 스타일이 없다');
});

test('app.js: 메모를 그 날짜로 적고, 📌를 누르면 PATCH로 고정/해제한다', () => {
  assert.match(app, /StayOpsMemoView/);
  assert.match(app, /MemoView\.viewList\(memos, vd\)|MemoView\.visibleMemos/);
  assert.match(app, /JSON\.stringify\(\{ text, date \}\)/, 'POST에 date를 함께 보내야 한다');
  assert.match(app, /method: 'PATCH'[\s\S]{0,120}pinned/, 'PATCH pinned 호출이 없다');
  assert.match(app, /data-memo-pin="\$\{m\.id\}"/, '📌 버튼에 메모 id가 실려야 한다');
  assert.match(app, /toggleMemoPin/);
  assert.match(app, /function memoViewDate\(\)/);
});

test('app.js: 날짜를 바꾸면(주간 달력·이전/다음·11시 넘김) 메모도 그 날짜로 다시 그린다', () => {
  const setBase = app.slice(app.indexOf('function setBaseDate(d)'), app.indexOf('function setBaseDate(d)') + 700);
  assert.match(setBase, /renderMemos\(\)/, 'setBaseDate가 메모를 다시 그리지 않는다');
  const prev = app.slice(app.indexOf("$('#prevBtn').onclick"), app.indexOf("$('#prevBtn').onclick") + 600);
  assert.match(prev, /renderMemos\(\)/);
  const roll = app.slice(app.indexOf('function checkBusinessDay()'), app.indexOf('function checkBusinessDay()') + 900);
  assert.match(roll, /renderMemos\(\)/, '영업일 11시 넘김 때 메모도 바뀌어야 한다');
});
