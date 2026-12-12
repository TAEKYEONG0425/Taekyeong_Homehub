// '경쟁사 만실 인상'(competitorSoldout) 가격 규칙 테스트
//
// 태경 님 요청(2026-12-12): "경쟁사가 만실이면 우리 가격을 올리는 규칙.
//   스냅샷이 6시간 넘게 지났으면 올리지 말고 '보류', 실제 채널 가격은 건드리지 말고
//   '미리보기(실제 반영 대기)'만."
// 이 파일은
//  ① 규칙 엔진(lib/rules.js) — 만실 판정·6시간 신선도·raisePct/raiseKrw·maxRaiseKrw 상한,
//  ② 서버 API — 규칙 저장·목록 상태·simulate 미리보기·실제 가격 무변경,
//  ③ 화면(rules-view.js) — 경쟁 숙소 이름/ID·상한·상태 칩·escape(XSS 없음)
// 를 본다. 서버는 임시 STATE_FILE + 빈 포트로 띄운다(다른 테스트 파일과 병렬 실행).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = require('../lib/rules');
const View = require('../public/rules-view.js');
const { defaultState, saveState } = require('../lib/store');

const SERVER = path.join(__dirname, '..', 'server.js');
const HOUR = 3600 * 1000;

// ---- ① 규칙 엔진 -------------------------------------------------------------

const competitor = (over = {}) => ({
  id: 'YG1', name: '동성로 만실모텔', inRadius: true,
  prices: { weekday: 50000, weekend: 70000, sameDay: null },
  todaySoldOut: true, todayRemainCount: null, todayRemainText: null,
  ...over,
});
const metaAt = (at) => ({ collectedAt: at, dates: { sameDay: '2026-12-12' } });
const rule = (over = {}) => ({
  id: 'rule-c', enabled: true, name: '경쟁사 만실 인상 10%', type: 'competitorSoldout',
  competitorIds: [], competitorSource: 'yeogi', raisePct: 10, raiseKrw: 0, maxRaiseKrw: 0,
  ...over,
});

test('isSoldOut — todaySoldOut 이거나 남은 객실 0이면 만실, 숫자가 없으면(null) 만실로 단정하지 않는다', () => {
  assert.equal(R.isSoldOut({ todaySoldOut: true }), true);
  assert.equal(R.isSoldOut({ todaySoldOut: false, todayRemainCount: 0 }), true);
  assert.equal(R.isSoldOut({ todaySoldOut: false, todayRemainCount: 2 }), false);
  assert.equal(R.isSoldOut({ todaySoldOut: false, todayRemainCount: null }), false);
  assert.equal(R.isSoldOut(null), false);
});

test('만실 + 스냅샷 6시간 이내 → raisePct로 인상액 계산(미리보기, 채널 반영 없음)', () => {
  const now = new Date('2026-12-12T06:00:00Z'); // 15:00 KST
  const ev = R.evaluate(rule(), {
    competitors: [competitor()], competitorMeta: metaAt(new Date(now.getTime() - 2 * HOUR).toISOString()),
    price: 85000, now,
  });
  assert.equal(ev.status, R.STATUS.PREVIEW);
  assert.equal(ev.status, '미리보기(실제 반영 대기)');
  assert.equal(ev.raiseKrwApplied, 8500);
  assert.equal(ev.priceAfter, 93500);
  assert.equal(ev.dryRun, true);
  assert.equal(ev.appliedToChannels, false);
  assert.equal(ev.previewOnly, true);
  assert.deepEqual(ev.soldOutIds, ['YG1']);
  assert.match(ev.statusReason, /만실/);
});

test('maxRaiseKrw 상한 — 계산된 인상액이 상한을 넘으면 상한까지만', () => {
  const now = new Date('2026-12-12T06:00:00Z');
  const ev = R.evaluate(rule({ maxRaiseKrw: 5000 }), {
    competitors: [competitor()], competitorMeta: metaAt(new Date(now.getTime() - HOUR).toISOString()),
    price: 85000, now,
  });
  assert.equal(ev.status, R.STATUS.PREVIEW);
  assert.equal(ev.raiseKrwApplied, 5000, '상한 5,000원');
  assert.equal(ev.priceAfter, 90000);
  assert.equal(ev.capped, true);
  // 상한이 계산보다 크면 계산값 그대로
  const under = R.evaluate(rule({ maxRaiseKrw: 20000 }), {
    competitors: [competitor()], competitorMeta: metaAt(new Date(now.getTime() - HOUR).toISOString()),
    price: 85000, now,
  });
  assert.equal(under.raiseKrwApplied, 8500);
  assert.equal(under.capped, false);
});

test('raiseKrw(정액) — %와 함께 쓸 수 있고, 상한은 합계에 건다', () => {
  const now = new Date('2026-12-12T06:00:00Z');
  const ev = R.evaluate(rule({ raisePct: 10, raiseKrw: 3000, maxRaiseKrw: 0 }), {
    competitors: [competitor()], competitorMeta: metaAt(new Date(now.getTime() - HOUR).toISOString()),
    price: 85000, now,
  });
  assert.equal(ev.raiseKrwApplied, 11500, '8,500 + 3,000');
  const capped = R.evaluate(rule({ raisePct: 10, raiseKrw: 3000, maxRaiseKrw: 10000 }), {
    competitors: [competitor()], competitorMeta: metaAt(new Date(now.getTime() - HOUR).toISOString()),
    price: 85000, now,
  });
  assert.equal(capped.raiseKrwApplied, 10000);
});

test('스냅샷이 6시간 이상 지났으면 올리지 않고 보류 — 가격 그대로', () => {
  const now = new Date('2026-12-12T06:00:00Z');
  const ev = R.evaluate(rule(), {
    competitors: [competitor()], competitorMeta: metaAt(new Date(now.getTime() - 6 * HOUR).toISOString()),
    price: 85000, now,
  });
  assert.equal(ev.status, R.STATUS.HOLD);
  assert.equal(ev.status, '보류');
  assert.equal(ev.fresh, false);
  assert.equal(ev.ageHours, 6);
  assert.match(ev.statusReason, /6시간 초과/);
  assert.equal(ev.raiseKrwApplied, 0);
  assert.equal(ev.priceAfter, null);
  // 5시간 59분이면 아직 신선하다
  const fresh = R.evaluate(rule(), {
    competitors: [competitor()], competitorMeta: metaAt(new Date(now.getTime() - (6 * HOUR - 60000)).toISOString()),
    price: 85000, now,
  });
  assert.equal(fresh.status, R.STATUS.PREVIEW);
});

test('스냅샷이 없으면 보류 — 수집 전에는 올리지 않는다', () => {
  const ev = R.evaluate(rule(), { competitors: [], competitorMeta: null, price: 85000, now: new Date() });
  assert.equal(ev.status, R.STATUS.HOLD);
  assert.match(ev.statusReason, /스냅샷이 없습니다/);
  assert.equal(ev.raiseKrwApplied, 0);
});

test('만실이 없으면 인상하지 않는다 — 조건 미충족(보류 아님)', () => {
  const now = new Date('2026-12-12T06:00:00Z');
  const ev = R.evaluate(rule(), {
    competitors: [competitor({ todaySoldOut: false, todayRemainCount: 3 })],
    competitorMeta: metaAt(new Date(now.getTime() - HOUR).toISOString()),
    price: 85000, now,
  });
  assert.equal(ev.status, R.STATUS.NOT_MET);
  assert.equal(ev.raiseKrwApplied, 0);
  assert.equal(ev.priceAfter, null);
});

test('competitorIds — 지정한 경쟁 숙소만 본다. 지정한 곳이 스냅샷에 없으면 보류', () => {
  const now = new Date('2026-12-12T06:00:00Z');
  const list = [
    competitor({ id: 'YG1', name: '만실모텔' }),
    competitor({ id: 'YG2', name: '여유호텔', todaySoldOut: false, todayRemainCount: 4 }),
  ];
  const meta = metaAt(new Date(now.getTime() - HOUR).toISOString());
  // 여유 있는 YG2만 지정 → 만실 없음
  const onlyFree = R.evaluate(rule({ competitorIds: ['YG2'] }), { competitors: list, competitorMeta: meta, price: 85000, now });
  assert.equal(onlyFree.status, R.STATUS.NOT_MET);
  assert.deepEqual(onlyFree.competitorNames, ['여유호텔']);
  // 만실인 YG1 지정 → 미리보기
  const onlySold = R.evaluate(rule({ competitorIds: ['YG1'] }), { competitors: list, competitorMeta: meta, price: 85000, now });
  assert.equal(onlySold.status, R.STATUS.PREVIEW);
  assert.deepEqual(onlySold.soldOutIds, ['YG1']);
  // 스냅샷에 없는 ID → 판단 불가 → 보류
  const missing = R.evaluate(rule({ competitorIds: ['YG9'] }), { competitors: list, competitorMeta: meta, price: 85000, now });
  assert.equal(missing.status, R.STATUS.HOLD);
  assert.deepEqual(missing.missingCompetitorIds, ['YG9']);
  assert.match(missing.statusReason, /찾지 못했습니다/);
});

test('반경 밖(inRadius: false) 경쟁 숙소는 대상에서 빠진다', () => {
  const now = new Date('2026-12-12T06:00:00Z');
  const ev = R.evaluate(rule(), {
    competitors: [competitor({ inRadius: false })],
    competitorMeta: metaAt(new Date(now.getTime() - HOUR).toISOString()),
    price: 85000, now,
  });
  assert.equal(ev.status, R.STATUS.HOLD);
  assert.match(ev.statusReason, /경쟁 숙소가 없습니다/);
});

test('evaluate 는 입력을 바꾸지 않는다 — 미리보기 전용(부작용 없음)', () => {
  const now = new Date('2026-12-12T06:00:00Z');
  const r = rule();
  const list = [competitor()];
  const before = JSON.stringify({ r, list });
  R.evaluate(r, { competitors: list, competitorMeta: metaAt(new Date(now.getTime() - HOUR).toISOString()), price: 85000, now });
  assert.equal(JSON.stringify({ r, list }), before);
});

test('normalize — competitorIds 문자열→배열, 출처는 yeogi만, 인상 없으면 거부, 계산 필드는 걷어낸다', () => {
  const ok = R.normalize({ type: 'competitorSoldout', name: 'x', competitorIds: 'YG1, YG2 ,YG1', competitorSource: 'yeogi', raisePct: '10', maxRaiseKrw: '5000', status: '보류', statusReason: 'x' });
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.body.competitorIds, ['YG1', 'YG2']);
  assert.equal(ok.body.maxRaiseKrw, 5000);
  assert.equal(ok.body.raisePct, 10);
  assert.equal(ok.body.status, undefined, '계산 필드(status)는 저장하지 않는다');
  assert.equal(ok.body.statusReason, undefined);
  assert.equal(R.normalize({ type: 'competitorSoldout', name: 'x', competitorSource: 'naver', raisePct: 10 }).error.includes('yeogi'), true);
  assert.match(R.normalize({ type: 'competitorSoldout', name: 'x' }).error, /인상 % 또는 인상액/);
  assert.match(R.normalize({ type: 'unknown', name: 'x' }).error, /규칙 종류/);
  // 옛 규칙(type 없음)은 그대로 통과
  const legacy = R.normalize({ name: 'old', threshold: 2, raisePct: 15 });
  assert.equal(legacy.body.raisePct, 15);
  assert.equal(legacy.body.type, undefined);
});

// ---- ② 서버 API --------------------------------------------------------------

function pickPort() {
  return new Promise((ok, no) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', no);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => ok(p)); });
  });
}

const boots = [];
const dirs = [];
const SOLD_OUT_ID = 'YG1';

// 경쟁가 스냅샷을 심고 서버를 띄운다. collectedAt을 조절해 '신선/6시간 초과'를 만든다.
async function bootServer({ ageMs = 0 } = {}) {
  const port = await pickPort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-soldout-'));
  const stateFile = path.join(dir, 'state.json');
  const collectedAt = new Date(Date.now() - ageMs).toISOString();
  const st = defaultState();
  st.competitors = [
    {
      id: SOLD_OUT_ID, name: '동성로 만실모텔', grade: '모텔', distanceKm: 0.5, distanceM: 500,
      prices: { weekday: 50000, weekend: 70000, sameDay: null, friday: 70000, saturday: 80000 },
      todaySoldOut: true, todayRemainCount: null, todayRemainText: null, verified: true, live: true, collectedAt,
    },
    {
      id: 'YG2', name: '동성로 여유호텔', grade: '호텔', distanceKm: 1.2, distanceM: 1200,
      prices: { weekday: 60000, weekend: 80000, sameDay: 62000, friday: 80000, saturday: 90000 },
      todaySoldOut: false, todayRemainCount: 3, todayRemainText: '3개 남음', verified: true, live: true, collectedAt,
    },
    {
      id: 'YG3', name: '동성로 0실모텔', grade: '모텔', distanceKm: 2.0, distanceM: 2000,
      prices: { weekday: 45000, weekend: 60000, sameDay: 46000, friday: 60000, saturday: 65000 },
      todaySoldOut: false, todayRemainCount: 0, todayRemainText: '이 가격으로 남은 객실 0개', verified: true, live: true, collectedAt,
    },
  ];
  st.competitorMeta = {
    collectedAt, sourceName: '여기어때',
    dates: { sameDay: '2026-12-12', weekday: '2026-12-14', friday: '2026-12-18', saturday: '2026-12-19' },
    ours: { prices: { weekday: 85000, weekend: 110000, sameDay: 90000 } },
  };
  saveState(stateFile, st);
  dirs.push(dir);
  const proc = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), STATE_FILE: stateFile, TZ: 'Asia/Seoul' },
    stdio: 'pipe',
  });
  const rec = { proc, stateFile, base: `http://127.0.0.1:${port}`, log: '' };
  proc.stdout.on('data', (b) => { rec.log += b.toString(); });
  proc.stderr.on('data', (b) => { rec.log += b.toString(); });
  boots.push(rec);
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(rec.base + '/api/status'); if (r.ok) break; } catch (_) { }
    await new Promise((r) => setTimeout(r, 200));
  }
  return rec;
}
async function stopBoot(rec) {
  if (!rec || !rec.proc) return;
  rec.proc.kill();
  await new Promise((r) => rec.proc.once('exit', r));
  rec.proc = null;
}
async function api(base, p, opts) {
  const r = await fetch(base + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

after(async () => {
  for (const rec of boots) await stopBoot(rec);
  for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { } }
});

const soldoutRuleBody = {
  type: 'competitorSoldout', name: '경쟁사 만실 인상 10% (상한 5천)',
  competitorIds: [SOLD_OUT_ID], competitorSource: 'yeogi', raisePct: 10, raiseKrw: 0, maxRaiseKrw: 5000,
};

test('POST/GET /api/pricing/rules — 경쟁사 만실 규칙 저장 + 목록에 상태(미리보기) 표시', async () => {
  const srv = await bootServer({ ageMs: 10 * 60 * 1000 }); // 10분 전 수집 = 신선
  const created = await api(srv.base, '/api/pricing/rules', json(soldoutRuleBody));
  assert.equal(created.status, 201);
  assert.equal(created.body.type, 'competitorSoldout');
  assert.deepEqual(created.body.competitorIds, [SOLD_OUT_ID]);
  assert.equal(created.body.competitorSource, 'yeogi');
  assert.equal(created.body.maxRaiseKrw, 5000);

  const list = await api(srv.base, '/api/pricing/rules');
  const r = list.body.find(x => x.id === created.body.id);
  assert.ok(r, '목록에 규칙이 없다');
  assert.equal(r.status, '미리보기(실제 반영 대기)');
  assert.deepEqual(r.competitorNames, ['동성로 만실모텔']);
  assert.equal(r.dryRun, true);
  assert.equal(r.appliedToChannels, false);
  // 계산 필드는 state.json에 박히지 않는다
  const saved = JSON.parse(fs.readFileSync(srv.stateFile, 'utf8')).pricingRules.find(x => x.id === created.body.id);
  assert.equal(saved.status, undefined);
  assert.equal(saved.appliedToChannels, undefined);
  // 화면의 체크박스 토글처럼 목록에서 받은 규칙(계산 필드 포함)을 통째로 POST 해도
  // 계산 필드가 state.json에 섞이지 않는다.
  const toggled = await api(srv.base, '/api/pricing/rules', json({ ...r, enabled: false }));
  assert.equal(toggled.status, 200);
  const saved2 = JSON.parse(fs.readFileSync(srv.stateFile, 'utf8')).pricingRules.find(x => x.id === created.body.id);
  assert.equal(saved2.enabled, false);
  assert.equal(saved2.status, undefined, '계산 필드(status)가 저장됐다');
  assert.equal(saved2.competitorNames, undefined, '계산 필드(competitorNames)가 저장됐다');
  assert.deepEqual(saved2.competitorIds, [SOLD_OUT_ID]);
  await stopBoot(srv);
});

test('simulate — 만실 규칙이 raisePct를 상한까지 적용하고, 실제 채널 가격은 바뀌지 않는다', async () => {
  const srv = await bootServer({ ageMs: 10 * 60 * 1000 });
  const created = await api(srv.base, '/api/pricing/rules', json(soldoutRuleBody));
  const stateBefore = fs.readFileSync(srv.stateFile, 'utf8');
  const sim = await api(srv.base, '/api/pricing/simulate', json({ date: '2026-12-12', typeId: 'DLX' }));
  assert.equal(sim.status, 200);
  const out = sim.body;
  assert.equal(out.dryRun, true);
  assert.equal(out.previewOnly, true);
  assert.equal(out.appliedToChannels, false);
  const st = (out.ruleStatuses || []).find(x => x.id === created.body.id);
  assert.ok(st, '경쟁사 만실 규칙 상태가 없다');
  assert.equal(st.status, '미리보기(실제 반영 대기)');
  assert.equal(st.raiseKrw, 5000, '8,500원 계산 → 상한 5,000원');
  assert.equal(st.capped, true);
  assert.ok(out.appliedRules.some(x => x.id === created.body.id && x.type === 'competitorSoldout'));
  assert.ok(out.log.some(l => l.includes('미리보기(실제 반영 대기)')), '로그에 미리보기 표시');
  // 기본가 85,000 → 90,000 (상한 5,000)
  const dlx = (await api(srv.base, '/api/rooms')).body.roomTypes.find(t => t.id === 'DLX');
  assert.equal(out.price, dlx.basePrice + 5000);
  // 채널 실제 가격·채널 캘린더·state 파일은 그대로(미리보기 전용)
  assert.equal(fs.readFileSync(srv.stateFile, 'utf8'), stateBefore, 'simulate가 state.json을 바꿨다');
  // dryRun:false로 요청해도 실제 반영은 막힌다
  const live = await api(srv.base, '/api/pricing/simulate', json({ date: '2026-12-12', typeId: 'DLX', dryRun: false }));
  assert.equal(live.body.dryRun, true);
  assert.equal(live.body.appliedToChannels, false);
  assert.equal(live.body.liveApplyBlocked, true);
  assert.equal(fs.readFileSync(srv.stateFile, 'utf8'), stateBefore, 'dryRun:false 요청이 state.json을 바꿨다');
  await stopBoot(srv);
});

test('simulate — 스냅샷이 6시간 넘게 지났으면 보류, 가격은 기본가 그대로', async () => {
  const srv = await bootServer({ ageMs: 7 * 60 * 60 * 1000 }); // 7시간 전 수집
  const created = await api(srv.base, '/api/pricing/rules', json(soldoutRuleBody));
  const sim = await api(srv.base, '/api/pricing/simulate', json({ date: '2026-12-12', typeId: 'DLX' }));
  const out = sim.body;
  const st = (out.ruleStatuses || []).find(x => x.id === created.body.id);
  assert.equal(st.status, '보류');
  assert.match(st.statusReason, /6시간 초과/);
  assert.equal(st.raiseKrw, 0);
  const dlx = (await api(srv.base, '/api/rooms')).body.roomTypes.find(t => t.id === 'DLX');
  // 다른 규칙(잔여 2실 이하 +15% 등)은 그대로 적용되지만, 경쟁사 만실 규칙은 가격을 안 올린다
  assert.ok(!out.appliedRules.some(x => x.id === created.body.id), '보류인데 적용됨');
  assert.ok(out.price >= dlx.basePrice);
  assert.ok(out.log.some(l => l.includes('보류')), '로그에 보류 표시');
  // 목록에도 보류로 보인다
  const list = await api(srv.base, '/api/pricing/rules');
  assert.equal(list.body.find(x => x.id === created.body.id).status, '보류');
  await stopBoot(srv);
});

test('반경 내 전체 대상 + 남은 객실 0(todayRemainCount: 0)도 만실로 본다', async () => {
  const srv = await bootServer({ ageMs: 5 * 60 * 1000 });
  // 지정 없음(competitorIds: []) → 반경 내 전체. YG3은 잔여 0 → 만실
  const created = await api(srv.base, '/api/pricing/rules', json({ ...soldoutRuleBody, competitorIds: [], raiseKrw: 12000, raisePct: 0, maxRaiseKrw: 0 }));
  assert.equal(created.status, 201);
  const sim = await api(srv.base, '/api/pricing/simulate', json({ date: '2026-12-12', typeId: 'DLX' }));
  const ev = (sim.body.competitorRules || []).find(x => x.ruleId === created.body.id);
  assert.equal(ev.status, '미리보기(실제 반영 대기)');
  assert.ok(ev.soldOutIds.includes(SOLD_OUT_ID) && ev.soldOutIds.includes('YG3'), '만실 2곳');
  assert.equal(ev.raiseKrwApplied, 12000);
  await stopBoot(srv);
});

test('POST 검증 — 경쟁사 만실 규칙에 인상이 없으면 400', async () => {
  const srv = await bootServer({ ageMs: 0 });
  const bad = await api(srv.base, '/api/pricing/rules', json({ type: 'competitorSoldout', name: '인상 없음', competitorIds: [], competitorSource: 'yeogi', raisePct: 0, raiseKrw: 0 }));
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /인상 % 또는 인상액/);
  await stopBoot(srv);
});

test('화면(rules-view.js) — 경쟁 숙소 이름/ID·상한·상태 칩이 보이고, 이름은 escape된다', () => {
  const rules = [
    {
      id: 'r1', enabled: true, name: '경쟁사 만실 <b>인상</b>', type: 'competitorSoldout',
      competitorIds: ['YG1'], competitorSource: 'yeogi', raisePct: 10, raiseKrw: 0, maxRaiseKrw: 5000,
      competitorNames: ['동성로 만실모텔', '<img src=x onerror=alert(1)>'],
      status: '미리보기(실제 반영 대기)',
      statusReason: '동성로 만실모텔 만실 → +5,000원 (85,000원 → 90,000원, 상한 5,000원)',
    },
    {
      id: 'r2', enabled: true, name: '보류 규칙', type: 'competitorSoldout',
      competitorIds: [], competitorSource: 'yeogi', raisePct: 10, maxRaiseKrw: 0,
      status: '보류', statusReason: '경쟁가 스냅샷이 7.5시간 지났습니다 (6시간 초과) — 인상 보류',
    },
  ];
  const html = View.rulesListHtml(rules, { channelName: x => x });
  // 종류·경쟁 숙소·상한
  assert.match(html, /경쟁사 만실 인상/);
  assert.match(html, /동성로 만실모텔/);
  assert.match(html, /상한 5,000원/);
  assert.match(html, /출처 여기어때/);
  // 상태 칩
  assert.match(html, /rule-status-pill preview"[^>]*>미리보기\(실제 반영 대기\)/);
  assert.match(html, /rule-status-pill hold"[^>]*>보류/);
  // 미리보기 전용 안내
  assert.match(html, /실제 채널 가격은 바뀌지 않습니다/);
  // escape — 원본 태그가 그대로 나오면 XSS
  assert.doesNotMatch(html, /<img src=x/, '경쟁 숙소 이름이 escape되지 않았다');
  assert.doesNotMatch(html, /<b>인상<\/b>/, '규칙 이름이 escape되지 않았다');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  // 삭제 버튼은 그대로(두 번 눌러 확인)
  assert.match(html, /data-del-rule="r1"/);
  // 잎여실 규칙 행은 예전 그대로 — 임계값 문구가 글자로 보인다
  const legacy = View.ruleRowHtml({ id: 'r3', enabled: true, name: '옛 규칙', threshold: 2, compare: '<=', scope: 'type', raisePct: 15, lowerPct: 0, closeChannels: [] }, { channelName: x => x });
  assert.match(legacy, /임계값: 잔여 &lt;= 2실/);
  assert.doesNotMatch(legacy, /rule-comp-pick/);
});

test('index.html — 규칙 종류(경쟁사 만실) 칸과 rules-view.js 로드 순서', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /id="rType"/);
  assert.match(html, /value="competitorSoldout"/);
  assert.match(html, /id="rMaxRaise"/);
  assert.match(html, /id="rCompPick"/);
  assert.ok(html.indexOf('rules-view.js') > 0 && html.indexOf('rules-view.js') < html.indexOf('app.js?v='));
});
