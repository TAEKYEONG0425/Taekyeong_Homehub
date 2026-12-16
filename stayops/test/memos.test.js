// 공용 메모 API 테스트 — Node 내장만 사용. Run: npm test
// 예약 목록 위 메모 카드: GET/POST/DELETE /api/memos 가 state.json에 저장되고
// 다시 읽어도 남아 있어야 한다(가족 폰 공유).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3633; // manual-login 과 겹치지 않는 포트
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-memo-test-'));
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

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('메모가 없으면 빈 목록', async () => {
  const r = await api('/api/memos');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.memos, []);
  assert.equal(r.body.count, 0);
});

test('메모 추가 → 목록에 나오고 작성 시각이 남는다', async () => {
  const r = await api('/api/memos', jsonPost({ text: '305호 조기 퇴실 · 13시 청소' }));
  assert.equal(r.status, 201);
  assert.match(r.body.id, /^M\d{4}$/);
  assert.equal(r.body.text, '305호 조기 퇴실 · 13시 청소');
  assert.ok(Date.parse(r.body.at) > 0, 'at(ISO 시각)이 있어야 한다');

  const list = await api('/api/memos');
  assert.equal(list.body.count, 1);
  assert.equal(list.body.memos[0].id, r.body.id);
});

test('빈 메모는 400으로 거부한다', async () => {
  const spaced = await api('/api/memos', jsonPost({ text: '   ' }));
  assert.equal(spaced.status, 400);
  const missing = await api('/api/memos', jsonPost({}));
  assert.equal(missing.status, 400);
});

test('1000자를 넘는 메모는 거부한다', async () => {
  const long = await api('/api/memos', jsonPost({ text: '가'.repeat(1001) }));
  assert.equal(long.status, 400);
});

test('새 메모가 위(최신순)로 온다', async () => {
  await api('/api/memos', jsonPost({ text: '두 번째 메모' }));
  const list = await api('/api/memos');
  assert.equal(list.body.memos.length, 2);
  assert.equal(list.body.memos[0].text, '두 번째 메모');
});

test('메모 삭제 → 목록에서 빠지고, 없는 메모는 404', async () => {
  const list = await api('/api/memos');
  const id = list.body.memos[0].id;
  const del = await api('/api/memos/' + id, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal(del.body.deleted, true);

  const after = await api('/api/memos');
  assert.equal(after.body.memos.some(m => m.id === id), false);

  const again = await api('/api/memos/' + id, { method: 'DELETE' });
  assert.equal(again.status, 404);
});

test('서버를 다시 켜도(state.json) 메모가 남아 있다', async () => {
  await api('/api/memos', jsonPost({ text: '재시작 후에도 보여야 함' }));
  await stopServer();
  await startServer();
  const list = await api('/api/memos');
  assert.ok(list.body.memos.some(m => m.text === '재시작 후에도 보여야 함'), '메모는 state.json에 저장돼야 한다');
});
