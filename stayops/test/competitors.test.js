// StayOps competitor tests — Node built-in only. Run: npm test (node --test test/)
// Fresh server on a temp STATE_FILE, so the real data/state.json is untouched.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { REAL_COMPETITORS, HAEMIL, haversineKm, enrichCompetitors, competitorSummary, isLegacySample, collectCompetitors } = require('../lib/competitors');

const PORT = 3459;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-comp-test-'));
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

before(async () => { await startServer(); });
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

// ---- 수집 데이터 자체 검증 (단위) ----

test('수집 스냅샷: 동성로 실제 숙소 10곳, 샘플 이름 없음', () => {
  assert.equal(REAL_COMPETITORS.length, 10);
  const names = REAL_COMPETITORS.map((c) => c.name);
  assert.equal(new Set(names).size, 10, '이름 중복 없음');
  for (const c of REAL_COMPETITORS) {
    assert.ok(!/\(샘플\)/.test(c.name), c.name + ' — 샘플 이름이 남아 있음');
    assert.ok(c.collectedAt, c.name + ' — 수집 시각 없음');
    assert.ok(c.sourceName, c.name + ' — 출처 이름 없음');
    assert.ok(c.prices && 'weekday' in c.prices && 'weekend' in c.prices && 'sameDay' in c.prices, c.name + ' — 가격 필드 누락');
  }
  // 가격 확인된 곳은 7곳, 전부 미확인인 곳은 3곳(MTM·동성로 스테이·랑데자뷰)
  const noPrice = REAL_COMPETITORS.filter((c) => c.prices.weekday == null && c.prices.weekend == null && c.prices.sameDay == null);
  assert.deepEqual(noPrice.map((c) => c.name).sort(), ['대구 동성로 MTM', '동성로 스테이', '랑데자뷰 대구동성로점'].sort());
  // 확인된 가격은 전부 양의 정수, 지어낸 가격이 아님을 priceNote가 밝힌다
  for (const c of REAL_COMPETITORS) {
    for (const v of Object.values(c.prices)) assert.ok(v == null || (Number.isInteger(v) && v > 0), c.name + ' — 가격 값 이상: ' + v);
  }
});

test('거리: 좌표 확인된 3곳만 haversine 값, 나머지는 null', () => {
  const withCoords = REAL_COMPETITORS.filter((c) => c.lat != null && c.lon != null);
  assert.equal(withCoords.length, 3);
  for (const c of withCoords) {
    const recomputed = haversineKm(HAEMIL.lat, HAEMIL.lon, c.lat, c.lon);
    assert.ok(Math.abs(recomputed - c.distanceKm) < 0.05, `${c.name}: 저장 ${c.distanceKm} vs 재계산 ${recomputed.toFixed(2)}`);
    assert.equal(c.distanceMethod, 'haversine');
  }
  const noCoords = REAL_COMPETITORS.filter((c) => c.lat == null);
  assert.equal(noCoords.length, 7);
  for (const c of noCoords) assert.equal(c.distanceKm, null, c.name + ' — 좌표 없는데 거리가 있음');
});

test('가격 구분: 스타비앤비만 평일/주말 구분 가격 있음', () => {
  const star = REAL_COMPETITORS.find((c) => c.name === '스타비앤비 동성로');
  assert.equal(star.prices.weekday, 57000);
  assert.equal(star.prices.weekend, 169000);
  assert.equal(star.prices.sameDay, null);
  // 나머지는 최저가 1개 또는 전부 null
  for (const c of REAL_COMPETITORS) {
    if (c.name === '스타비앤비 동성로') continue;
    const priced = Object.values(c.prices).filter((v) => v != null);
    assert.ok(priced.length <= 1, c.name + ' — 구분 가격이 2개 이상이면 출처를 밝혀야 함');
  }
});

test('isLegacySample: 구버전 샘플 5곳 판정, 실제 10곳은 아님', () => {
  assert.equal(isLegacySample([{ name: '하늘모텔 (샘플)' }, { name: '달빛모텔 (샘플)' }]), true);
  assert.equal(isLegacySample(REAL_COMPETITORS), false);
  assert.equal(isLegacySample([]), false);
});

// ---- API 검증 (라이브 서버) ----

test('GET /api/competitors: 10곳 반환, 차액·반경 보강 포함', async () => {
  const { status, body } = await api('/api/competitors');
  assert.equal(status, 200);
  assert.equal(body.length, 10);
  for (const c of body) {
    assert.ok(c.diff && 'weekday' in c.diff, c.name + ' — diff 없음');
    assert.ok('inRadius' in c, c.name + ' — inRadius 없음');
  }
  // 토요코인: 57,267 - 85,000 = -27,733
  const toyoko = body.find((c) => c.name === '토요코인 대구 동성로');
  assert.equal(toyoko.prices.weekday, 57267);
  assert.equal(toyoko.diff.weekday, -27733);
  assert.equal(toyoko.inRadius, null, '거리 미확인 → inRadius null');
  // 좌표 확인된 3곳은 반경 3km 안
  for (const name of ['대구 동성로 MTM', '동성로 스테이', '랑데자뷰 대구동성로점']) {
    const c = body.find((x) => x.name === name);
    assert.equal(c.inRadius, true, name + ' — 반경 안에 있어야 함');
    assert.equal(c.diff.weekday, null, name + ' — 가격 미확인 → 차액 null');
  }
  // 스타비앤비 주말 차액: 169,000 - 85,000 = 84,000
  const star = body.find((c) => c.name === '스타비앤비 동성로');
  assert.equal(star.diff.weekend, 84000);
});

test('GET /api/competitors?radiusKm=1: 거리 확인된 곳만 판정', async () => {
  const { body } = await api('/api/competitors?radiusKm=1');
  assert.equal(body.length, 10);
  // 반경 1km 안에는 아무도 없음 (가장 가까운 MTM 1.08km)
  assert.equal(body.filter((c) => c.inRadius === true).length, 0);
  assert.equal(body.filter((c) => c.inRadius === null).length, 7);
});

test('GET /api/competitors/summary: 추천가 = 반경 안 평일가 평균', async () => {
  const { status, body } = await api('/api/competitors/summary');
  assert.equal(status, 200);
  assert.equal(body.count, 10);
  assert.equal(body.inRadiusCount, 3);
  assert.equal(body.unknownDistanceCount, 7);
  assert.equal(body.noPriceCount, 3);
  // 반경 안 3곳은 모두 가격 미확인 → 추천가 없음 (평균을 지어내지 않음)
  assert.equal(body.suggestedPrice, null);
  assert.equal(body.ourBasePrice, 85000);
});

test('POST /api/competitors/refresh: 샘플을 실제 10곳으로 교체하고 영속', async () => {
  const { status, body } = await api('/api/competitors/refresh', json({}));
  assert.equal(status, 200);
  assert.equal(body.refreshed, true);
  assert.equal(body.count, 10);
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  assert.equal(saved.competitors.length, 10);
  assert.ok(!saved.competitors.some((c) => /\(샘플\)/.test(c.name || '')));
});

test('POST /api/competitors: 가격 모르면 null로 저장 (지어내지 않음)', async () => {
  const { status, body } = await api('/api/competitors', json({ name: '테스트모텔2', distanceKm: 2.0 }));
  assert.equal(status, 201);
  assert.equal(body.prices.weekday, null);
  assert.equal(body.prices.weekend, null);
  assert.equal(body.prices.sameDay, null);
  assert.equal(body.verified, false);
});

test('collectCompetitors: 스냅샷 구조', () => {
  const snap = collectCompetitors();
  assert.equal(snap.count, 10);
  assert.ok(snap.collectedAt);
  assert.equal(snap.competitors.length, 10);
  // 반환본을 바꿔도 원본 스냅샷이 오염되지 않음
  snap.competitors[0].prices.weekday = 1;
  assert.notEqual(REAL_COMPETITORS[0].prices.weekday, 1);
});
