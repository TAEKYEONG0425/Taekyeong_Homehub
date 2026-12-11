// 가격 규칙 삭제 — 목록(화면 HTML)에서도, state.json에서도 완전히 사라지고
// 서버를 다시 띄워도(새로고침) 남지 않는지 검사. Run: npm test
// 태경님 지적(2026-12-12 #39241): "규칙 삭제했는데 삭제 안되고 불투명하게 남네"
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = require('../public/rules-view.js');

// 포트는 비어 있는 것을 골라 쓴다 — 테스트 파일을 병렬로 돌릴 때 다른 인스턴스와
// 부딪히지 않게 (EADDRINUSE 로 서버가 못 뜨는 문제 방지).
let PORT = 0;
let BASE = '';
const net = require('node:net');
function pickPort() {
  return new Promise((ok, no) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', no);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => ok(p)); });
  });
}
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-rules-del-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

async function waitUp() {
  // 전체 테스트는 파일을 병렬로 돌려 서버가 늦게 뜰 수 있다 — 넉넉히 기다린다
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE },
    stdio: 'pipe',
  });
  let err = '';
  proc.stderr.on('data', d => { err += d; });
  proc.on('exit', c => { if (c != null && c !== 0) err += ` (exit ${c})`; });
  return waitUp().catch(e => { throw new Error(e.message + ' :: ' + err.slice(0, 400)); });
}
async function stopServer() {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); proc = null; }
}
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = o => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

before(async () => { PORT = await pickPort(); BASE = `http://127.0.0.1:${PORT}`; await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

const base = { threshold: 0, compare: '>=', scope: 'all', raisePct: 10, lowerPct: 0, closeChannels: [] };

test('삭제하면 목록 HTML에서 행이 완전히 빠진다 (반투명 잔여물 없음)', () => {
  const rules = [{ id: 'rule-a', enabled: true, name: 'A', ...base }, { id: 'rule-b', enabled: false, name: 'B', ...base }];
  const beforeHtml = R.rulesListHtml(rules, { channelName: x => x });
  assert.match(beforeHtml, /data-rule-row="rule-a"/);
  assert.match(beforeHtml, /rule-row off/, '사용 중지 규칙은 .off 로 보인다');

  const next = R.afterDelete(rules, 'rule-a');
  assert.ok(next, '삭제 결과가 null');
  assert.equal(next.length, 1);
  const afterHtml = R.rulesListHtml(next, { channelName: x => x });
  assert.doesNotMatch(afterHtml, /rule-a/, '삭제한 규칙이 HTML에 남음');
  assert.doesNotMatch(afterHtml, /rule-row off"[^>]*data-rule-row="rule-a"/);
  assert.match(afterHtml, /rule-b/);
  // 원본 배열은 그대로 (화면에서만 빠진다)
  assert.equal(rules.length, 2);
});

test('없는 규칙을 지우면 null (행을 지어내지 않는다)', () => {
  assert.equal(R.afterDelete([{ id: 'x', name: 'x' }], 'nope'), null);
});

test('규칙 행에 사용 중 / 사용 안 함 표시가 있어 흐림이 삭제로 오해되지 않는다', () => {
  const on = R.ruleRowHtml({ id: 'r1', enabled: true, name: '켜짐', ...base }, { channelName: x => x });
  const off = R.ruleRowHtml({ id: 'r2', enabled: false, name: '꺼짐', ...base }, { channelName: x => x });
  assert.match(on, /rule-state on">사용 중</);
  assert.match(off, /rule-state off">사용 안 함</);
  // 비교 기호는 두 번 escape되어 글자로 보이면 안 된다('&amp;lt;=' 금지)
  assert.match(on, /임계값: 잔여 &gt;= 0실/);
  assert.doesNotMatch(on, /&amp;lt;/);
  assert.match(off, /rule-row off/);
  // 삭제 버튼은 데이터 속성 하나 — 앱이 두 번 눌러 확인한다
  assert.match(on, /data-del-rule="r1"/);
});

test('DELETE 후 API·state.json에서 사라지고, 서버 재시작(새로고침) 뒤에도 없다', async () => {
  const created = await api('/api/pricing/rules', json({ name: '삭제 검사 규칙', ...base }));
  assert.equal(created.status, 201);
  const id = created.body.id;

  const listBefore = (await api('/api/pricing/rules')).body;
  assert.ok(listBefore.some(r => r.id === id));

  const del = await api('/api/pricing/rules/' + encodeURIComponent(id), { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal(del.body.deleted, true);

  const listAfter = (await api('/api/pricing/rules')).body;
  assert.ok(!listAfter.some(r => r.id === id), 'API 목록에 남음');
  const html = R.rulesListHtml(listAfter, { channelName: x => x });
  assert.doesNotMatch(html, new RegExp(id), '화면 HTML에 남음');
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.ok(!saved.pricingRules.some(r => r.id === id), 'state.json에 남음');

  // 서버를 껐다 켜도(새로고침) 다시 살아나지 않는다
  await stopServer();
  PORT = await pickPort(); BASE = `http://127.0.0.1:${PORT}`;
  await startServer();
  const listReload = (await api('/api/pricing/rules')).body;
  assert.ok(!listReload.some(r => r.id === id), '재시작 뒤 다시 나타남');
});

test('사용 안 함(체크 해제)은 삭제가 아니다 — 목록에 남고 enabled만 false', async () => {
  const created = await api('/api/pricing/rules', json({ name: '사용중지 규칙', ...base }));
  const id = created.body.id;
  const off = await api('/api/pricing/rules', json({ id, name: '사용중지 규칙', ...base, enabled: false }));
  assert.equal(off.status, 200);
  assert.equal(off.body.enabled, false);
  const list = (await api('/api/pricing/rules')).body;
  assert.ok(list.some(r => r.id === id), '사용 안 함인데 삭제됨');
  await api('/api/pricing/rules/' + encodeURIComponent(id), { method: 'DELETE' });
});
