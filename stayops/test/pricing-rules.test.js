// 가격 규칙 — 기간(특정일) 조건 + 삭제 테스트. Run: npm test
// 태경님 지시: "가격규칙에 특정일 넣는것도 해줘 캘린더를 넣어서 기간으로 하게 해주고"
//               "가격규칙도 추가만 있고 삭제는 없네?"
// 별도 포트/임시 STATE_FILE 사용.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3463;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-price-test-'));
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
const del = () => ({ method: 'DELETE' });

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

const alwaysOn = { threshold: 0, compare: '>=', scope: 'all', raisePct: 20, lowerPct: 0, closeChannels: [] };

test('기간 규칙(시작일~종료일)이 저장되고 기간 안에서만 적용된다', async () => {
  const { status, body: rule } = await api('/api/pricing/rules', json({ name: '설날 특가 기간', ...alwaysOn, startDate: '2027-02-10', endDate: '2027-02-12' }));
  assert.equal(status, 201);
  assert.equal(rule.startDate, '2027-02-10');
  assert.equal(rule.endDate, '2027-02-12');

  // state.json에도 남는다
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.ok(saved.pricingRules.some(r => r.id === rule.id && r.startDate === '2027-02-10'));

  // 기간 안(첫날·마지막날) → 적용
  for (const d of ['2027-02-10', '2027-02-11', '2027-02-12']) {
    const sim = await api('/api/pricing/simulate', json({ date: d, typeId: 'DLX' }));
    assert.ok(sim.body.appliedRules.some(r => r.id === rule.id), d + ' 적용 안 됨');
    assert.ok(sim.body.log.some(l => l.includes('설날 특가 기간') && l.includes('적용')), d + ' 로그 없음');
  }
  // 기간 밖 → 미적용 (하루 앞/뒤)
  for (const d of ['2027-02-09', '2027-02-13']) {
    const sim = await api('/api/pricing/simulate', json({ date: d, typeId: 'DLX' }));
    assert.ok(!sim.body.appliedRules.some(r => r.id === rule.id), d + ' 적용됨');
    assert.ok(sim.body.log.some(l => l.includes('설날 특가 기간') && l.includes('기간') && l.includes('밖')), d + ' 기간 밖 로그 없음');
  }
});

test('하루짜리 특정일 규칙(startDate === endDate)은 그 날만 적용된다', async () => {
  const { body: rule } = await api('/api/pricing/rules', json({ name: '크리스마스 하루', ...alwaysOn, startDate: '2027-12-25', endDate: '2027-12-25' }));
  const inDay = await api('/api/pricing/simulate', json({ date: '2027-12-25', typeId: 'DLX' }));
  assert.ok(inDay.body.appliedRules.some(r => r.id === rule.id));
  const nextDay = await api('/api/pricing/simulate', json({ date: '2027-12-26', typeId: 'DLX' }));
  assert.ok(!nextDay.body.appliedRules.some(r => r.id === rule.id));
});

test('기간이 정해진 규칙이 일반 규칙보다 먼저 계산된다', async () => {
  const { body: rule } = await api('/api/pricing/rules', json({ name: '연말 우선 규칙', ...alwaysOn, startDate: '2027-12-30', endDate: '2027-12-31' }));
  const sim = await api('/api/pricing/simulate', json({ date: '2027-12-30', typeId: 'DLX' }));
  assert.equal(sim.body.appliedRules[0].id, rule.id);
});

test('종료일이 시작일보다 빠르면 400', async () => {
  const r = await api('/api/pricing/rules', json({ name: '잘못된 기간', ...alwaysOn, startDate: '2027-03-10', endDate: '2027-03-01' }));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /빠릅니다/);
});

test('규칙 수정으로 기간을 비우면 상시 규칙으로 돌아간다', async () => {
  const { body: rule } = await api('/api/pricing/rules', json({ name: '기간 지우기', ...alwaysOn, startDate: '2027-05-01', endDate: '2027-05-02' }));
  const upd = await api('/api/pricing/rules', json({ id: rule.id, name: '기간 지우기', ...alwaysOn, startDate: '', endDate: '' }));
  assert.equal(upd.status, 200);
  assert.equal(upd.body.startDate, undefined);
  assert.equal(upd.body.endDate, undefined);
  const sim = await api('/api/pricing/simulate', json({ date: '2027-08-20', typeId: 'DLX' }));
  assert.ok(sim.body.appliedRules.some(r => r.id === rule.id));
});

test('규칙 삭제 DELETE /api/pricing/rules/:id — 상태·파일에서 사라지고 재삭제는 404', async () => {
  const { body: rule } = await api('/api/pricing/rules', json({ name: '삭제할 규칙', ...alwaysOn, startDate: '2027-06-01', endDate: '2027-06-02' }));
  const before = (await api('/api/pricing/rules')).body;
  assert.ok(before.some(r => r.id === rule.id));

  const res = await api('/api/pricing/rules/' + encodeURIComponent(rule.id), del());
  assert.equal(res.status, 200);
  assert.equal(res.body.deleted, true);
  assert.equal(res.body.id, rule.id);

  const afterList = (await api('/api/pricing/rules')).body;
  assert.ok(!afterList.some(r => r.id === rule.id));
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.ok(!saved.pricingRules.some(r => r.id === rule.id));
  // 삭제된 규칙은 시뮬레이션에도 안 나온다
  const sim = await api('/api/pricing/simulate', json({ date: '2027-06-01', typeId: 'DLX' }));
  assert.ok(!sim.body.appliedRules.some(r => r.id === rule.id));

  const again = await api('/api/pricing/rules/' + encodeURIComponent(rule.id), del());
  assert.equal(again.status, 404);
});

test('상시 규칙(기간 없음)은 예전처럼 모든 날짜에 적용된다', async () => {
  const { body: rule } = await api('/api/pricing/rules', json({ name: '상시 규칙', ...alwaysOn }));
  assert.equal(rule.startDate, undefined);
  for (const d of ['2027-01-05', '2027-09-09']) {
    const sim = await api('/api/pricing/simulate', json({ date: d, typeId: 'DLX' }));
    assert.ok(sim.body.appliedRules.some(r => r.id === rule.id), d);
  }
  await api('/api/pricing/rules/' + encodeURIComponent(rule.id), del());
});
