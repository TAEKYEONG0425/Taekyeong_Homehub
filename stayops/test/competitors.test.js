// StayOps 경쟁가 테스트 — Node 내장 러너만 쓴다. 실행: npm test (node --test test/)
//
// 2026-12-12 개편: 경쟁 숙소는 코드에 박은 고정 스냅샷이 아니라 여기어때 공개 검색
// API를 실제로 호출하는 수집기(lib/competitors.js)가 채운다. 이 파일은
//  ① 수집기 파싱·후보 선정·통계 계산을 가짜 응답(오프라인)으로 검증하고,
//  ② 실제 네트워크 수집은 test/competitors-live.test.js (STAYOPS_LIVE=1 일 때만)에서 본다.
// 서버 테스트는 임시 STATE_FILE에 실제 수집 결과 모양의 데이터를 심어서 돌린다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  HAEMIL, COLLECTOR, MODES, planDateBuckets, buildSearchUrl, parseSearchPayload,
  mapItemToRecord, parseRemainCount, collectCompetitors, pickCompetitors, normalizeName, toCompetitor,
  haversineKm, withDistance, enrichCompetitors, modeStats, competitorSummary,
  isLegacySample, refreshCompetitors,
} = require('../lib/competitors');
const { defaultState, saveState } = require('../lib/store');

const PORT = 3461;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-comp-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
let proc;

// ---- 가짜 여기어때 응답 (실제 응답 필드 이름 그대로) --------------------------
// 해밀스테이 좌표에서 북쪽으로 조금씩 떨어진 숙소 12곳 + 우리 매물 1곳.
const OFFSETS = [
  { id: 1, name: '동성로 테스트모텔A', dLat: 0.0010, grade: '모텔', type: 'MOTEL' },
  { id: 2, name: '동성로 테스트호텔B', dLat: 0.0020, grade: '호텔', type: 'NON_MOTEL' },
  { id: 3, name: '테스트모텔C', dLat: 0.0030, grade: '모텔', type: 'MOTEL' },
  { id: 4, name: '테스트호텔D 대구역점', dLat: 0.0040, grade: '모텔', type: 'MOTEL' },
  { id: 5, name: '테스트모텔E', dLat: 0.0050, grade: '모텔', type: 'MOTEL' },
  { id: 6, name: '테스트호텔F', dLat: 0.0060, grade: '호텔', type: 'NON_MOTEL' },
  { id: 7, name: '테스트모텔G', dLat: 0.0070, grade: '모텔', type: 'MOTEL' },
  { id: 8, name: '테스트호텔H', dLat: 0.0080, grade: '모텔', type: 'MOTEL' },
  { id: 9, name: '테스트모텔I', dLat: 0.0090, grade: '모텔', type: 'MOTEL' },
  { id: 10, name: '테스트호텔J', dLat: 0.0100, grade: '호텔', type: 'NON_MOTEL' },
  { id: 11, name: '테스트모텔K', dLat: 0.0110, grade: '모텔', type: 'MOTEL' },
  { id: 12, name: '테스트호텔L', dLat: 0.0120, grade: '모텔', type: 'MOTEL' },
  { id: 13, name: '테스트 게스트하우스', dLat: 0.0005, grade: '게스트하우스', type: 'NON_MOTEL' },
  // 당일만 만실(isReservation: false)인 가까운 경쟁 모텔 — 후보에서 빠지면 안 된다.
  { id: 60, name: '동성로 오늘만실모텔', dLat: 0.0006, grade: '모텔', type: 'MOTEL' },
];
const OUR_ID = 99;
const SOLD_OUT_ID = 60;
const SAME_NOW = new Date('2026-12-12T03:00:00Z'); // 2026-12-12 12:00 KST (토)
const SAME_DAY = planDateBuckets(SAME_NOW).sameDay.checkIn; // 2026-12-12

function fakeItem({ id, name, dLat, grade, type }, checkIn) {
  // 날짜별 가격: 평일 40,000 + id*1,000 / 금·토는 1.5배 / 당일(오늘)은 1.2배
  const dow = new Date(checkIn + 'T00:00:00Z').getUTCDay();
  const base = 40000 + id * 1000;
  const mult = dow === 5 || dow === 6 ? 1.5 : 1;
  const price = Math.round(base * mult);
  // id 1 은 잔여 객실 문구('이 가격으로 남은 객실 2개')가 붙은 매물 — 'N실 남음' 배지 검증용
  const remain = id === 1 ? '이 가격으로 남은 객실 2개' : null;
  return {
    meta: {
      id, name, grade, category: 1,
      address: { traffic: '중앙로역 도보 5분' },
      review: { rate: 9.1, count: 100 + id },
      location: { latitude: HAEMIL.lat + dLat, longitude: HAEMIL.lon },
    },
    isReservation: true,
    room: { type, stay: { name: '스탠다드', label: { remain }, price: { discountPrice: price, totalPrice: price + 5000 }, status: 'SALE' } },
  };
}

// 여기어때가 주는 '당일 만실' 모양 그대로 — isReservation false + 숙박 가격 없음 + status NONE
function soldOutItem({ id, name, dLat, grade, type }) {
  return {
    meta: {
      id, name, grade, category: 1,
      address: { traffic: '중앙로역 도보 6분' },
      review: { rate: 9.5, count: 1000 },
      location: { latitude: HAEMIL.lat + dLat, longitude: HAEMIL.lon },
    },
    isReservation: false,
    room: { type, stay: { name: 'DAYUSE 3H(랜덤배정)', label: { remain: null }, soldOut: { text: '다른 날짜 확인' }, status: 'NONE', isContinuousStay: false } },
  };
}

// 여기어때 검색 API 대역 — URL의 checkIn을 보고 그 날짜 가격으로 응답한다.
// opts.soldOutToday: 당일(sameDay) 조회에서만 동성로 오늘만실모텔을 만실로 돌려준다.
function fakeFetchWith(opts = {}) {
  return function fakeFetch(url) {
    const q = new URL(url).searchParams;
    const checkIn = q.get('checkIn');
    const page = Number(q.get('page') || 1);
    const soldOutToday = opts.soldOutToday && checkIn === SAME_DAY;
    const items = page > 1 ? [] : [
      ...OFFSETS.filter((o) => opts.soldOutToday || o.id !== SOLD_OUT_ID).map((o) => (
        o.id === SOLD_OUT_ID && soldOutToday ? soldOutItem(o) : fakeItem(o, checkIn)
      )),
      // 우리 매물: 해밀스테이와 같은 좌표
      fakeItem({ id: OUR_ID, name: '동성로 해밀스테이', dLat: 0, grade: '모텔', type: 'MOTEL' }, checkIn),
      // 가격 미확인(품절) 숙소 — 후보에서 빠져야 한다
      { meta: { id: 50, name: '동성로 품절모텔', grade: '모텔', address: { traffic: null }, location: { latitude: HAEMIL.lat + 0.0007, longitude: HAEMIL.lon } }, isReservation: false, room: { type: 'MOTEL', stay: { name: null, label: {}, price: null } } },
    ];
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ timestamp: 1, body: { items }, pagination: { totalCount: items.length, totalPageCount: 1, currentPageViewSize: 30, currentPageNum: page } }) });
  };
}
const fakeFetch = fakeFetchWith();

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, STAYOPS_COMPETITOR_AUTOCOLLECT: '0' },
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

// ---- 수집기 단위 테스트 (오프라인) ------------------------------------------

test('날짜 계획: 당일 / 다음 평일(월) / 다음 금 / 다음 토 (KST)', () => {
  // 2026-12-12(토) 12:00 KST
  const d = planDateBuckets(new Date('2026-12-12T03:00:00Z'));
  assert.equal(d.sameDay.checkIn, '2026-12-12');
  assert.equal(d.weekday.checkIn, '2026-12-14');
  assert.equal(d.friday.checkIn, '2026-12-18');
  assert.equal(d.saturday.checkIn, '2026-12-19');
  for (const k of Object.keys(d)) {
    assert.equal(new Date(d[k].checkOut + 'T00:00:00Z') - new Date(d[k].checkIn + 'T00:00:00Z'), 86400000, k + ' 체크아웃은 1박');
  }
  // 월요일 아침에 조회해도 '다음 월요일'을 쓴다(오늘 날짜를 평일 표본으로 쓰지 않음)
  const mon = planDateBuckets(new Date('2026-12-14T00:30:00Z')); // 12-14 09:30 KST
  assert.equal(mon.weekday.checkIn, '2026-12-21');
});

test('검색 URL: 실제 여기어때 API 주소·키워드·날짜가 들어간다', () => {
  const d = planDateBuckets(new Date('2026-12-12T03:00:00Z'));
  const url = new URL(buildSearchUrl(d.friday, 2));
  assert.equal(url.origin + url.pathname, COLLECTOR.apiBase);
  assert.equal(url.searchParams.get('keyword'), COLLECTOR.keyword);
  assert.equal(url.searchParams.get('checkIn'), '2026-12-18');
  assert.equal(url.searchParams.get('checkOut'), '2026-12-19');
  assert.equal(url.searchParams.get('page'), '2');
});

test('응답 파싱: 숙박 판매가·좌표·등급을 꺼내고, 형식이 다르면 던진다', () => {
  const item = fakeItem(OFFSETS[0], '2026-12-14');
  const rec = mapItemToRecord(item);
  assert.equal(rec.id, '1');
  assert.equal(rec.name, '동성로 테스트모텔A');
  assert.equal(rec.grade, '모텔');
  assert.equal(rec.lat > HAEMIL.lat, true);
  assert.equal(rec.salePrice, 41000);       // discountPrice(실판매가)를 쓴다
  assert.equal(rec.listPrice, 46000);       // totalPrice(정가)도 보관
  assert.equal(rec.soldOut, false, '판매 중인 숙소는 만실 아님');
  const parsed = parseSearchPayload({ body: { items: [item] }, pagination: { totalCount: 1, totalPageCount: 1 } });
  assert.equal(parsed.items.length, 1);
  assert.throws(() => parseSearchPayload({ body: {} }), /형식/);
  assert.throws(() => parseSearchPayload(null), /형식/);
});

test('응답 파싱: 당일 만실(isReservation:false·숙박 없음)과 잔여 객실 수를 함께 읽는다', () => {
  // 실제 여기어때 응답 모양 — 만실 매물은 isReservation:false + stay.status NONE/CLOSED + 가격 없음
  const live = fakeItem(OFFSETS[1], '2026-12-12');
  assert.equal(mapItemToRecord(live).soldOut, false);
  const sold = mapItemToRecord(soldOutItem(OFFSETS[1]));
  assert.equal(sold.soldOut, true);
  assert.equal(sold.salePrice, null, '만실이면 가격 없음');
  assert.equal(sold.remainCount, null);
  // isReservation는 그대로인데 숙박 상품이 아예 없는 경우(대실만 있거나 stay null)
  assert.equal(mapItemToRecord({ ...live, room: { type: 'MOTEL', stay: null } }).soldOut, true);
  assert.equal(mapItemToRecord({ ...live, room: { type: 'MOTEL', stay: { name: '대실', status: 'CLOSED', label: {}, price: { discountPrice: 20000 } } } }).soldOut, true);
  // 잔여 객실 문구 → 숫자만
  const remainItem = { ...live, room: { type: 'MOTEL', stay: { name: '스탠다드', status: 'SALE', label: { remain: '이 가격으로 남은 객실 2개' }, price: { discountPrice: 60000, totalPrice: 65000 } } } };
  const rec = mapItemToRecord(remainItem);
  assert.equal(rec.remainCount, 2);
  assert.equal(rec.remain, '이 가격으로 남은 객실 2개');
  assert.equal(rec.soldOut, false);
  // isReservation:false 라도 숙박이 SALE·가격 있음이면 만실이 아니다
  // (2026-12-12 실제 응답 '동성로 멜로우': 대실 NONE, 숙박 99,000원 · 1실 남음)
  const melo = mapItemToRecord({ ...remainItem, isReservation: false });
  assert.equal(melo.isReservation, false);
  assert.equal(melo.soldOut, false, 'isReservation:false 만으로 만실로 단정하지 않는다');
  assert.equal(melo.remainCount, 2);
  assert.equal(melo.salePrice, 60000);
});

test('잔여 객실 문구 파싱: 숫자가 없으면 null — 지어내지 않는다', () => {
  assert.equal(parseRemainCount('이 가격으로 남은 객실 2개'), 2);
  assert.equal(parseRemainCount('이 가격으로 남은 객실 10개'), 10);
  assert.equal(parseRemainCount('남은 객실 3실'), 3);
  assert.equal(parseRemainCount(null), null);
  assert.equal(parseRemainCount(''), null);
  assert.equal(parseRemainCount('객실 남음'), null);
  assert.equal(parseRemainCount('여유 있음'), null);
});

test('후보 선정: 가까운 순 10곳 · 가격 없는 곳·모텔/호텔 아닌 곳은 제외 · 중복 매물 하나로', () => {
  const dates = planDateBuckets(new Date('2026-12-12T03:00:00Z'));
  const recs = OFFSETS.map((o) => {
    const r = mapItemToRecord(fakeItem(o, dates.weekday.checkIn));
    return { ...r, prices: { weekday: 40000, friday: 60000, saturday: 60000, sameDay: 48000 } };
  });
  // 좌표는 같은데 이름만 다른 중복 매물(모텔/호텔 두 건으로 등록된 경우)
  recs.push({ ...recs[0], id: '900', name: '테스트모텔A 호텔', grade: '호텔' });
  const picked = pickCompetitors(recs);
  assert.equal(picked.length, 10);
  for (let i = 1; i < picked.length; i++) assert.ok(picked[i - 1].distanceM <= picked[i].distanceM, '가까운 순 정렬');
  assert.ok(!picked.some((p) => p.name === '테스트 게스트하우스'), '게스트하우스 제외');
  assert.equal(new Set(picked.map((p) => normalizeName(p.name))).size, 10, '중복 매물 제거');
  // 평일·금·토 중 하나라도 비면 그 숙소는 후보에서 빠진다(빈 칸을 만들지 않음)
  const holey = recs.map((r, i) => (i === 0 ? { ...r, prices: { ...r.prices, saturday: null } } : r));
  const pickedHoley = pickCompetitors(holey);
  assert.equal(pickedHoley.length, 10);
  assert.ok(!pickedHoley.some((p) => p.id === recs[0].id), '평일·금·토 가격이 빈 숙소는 빠진다');
  // 당일만 비어 있는(오늘 만실) 숙소는 후보에서 빼지 않는다 — 표에 '만실'로 보여야 한다
  const soldOutToday = { ...recs[1], todaySoldOut: true, prices: { weekday: 40000, friday: 60000, saturday: 60000, sameDay: null } };
  const keptSoldOut = pickCompetitors([soldOutToday]);
  assert.equal(keptSoldOut.length, 1, '당일 만실이어도 평일·금·토 가격이 있으면 후보');
  assert.equal(keptSoldOut[0].prices.sameDay, null);
});

test('수집기 전체(가짜 응답): 10곳 모두 거리(m)·평일/금·토/당일 가격이 비지 않는다', async () => {
  const snap = await collectCompetitors({ now: new Date('2026-12-12T03:00:00Z'), fetchImpl: fakeFetch });
  assert.equal(snap.count, 10);
  assert.equal(snap.competitors.length, 10);
  assert.ok(snap.meta.dates.weekday && snap.meta.dates.friday && snap.meta.dates.saturday);
  for (const c of snap.competitors) {
    assert.ok(c.distanceM > 0, c.name + ' 거리(m) 없음');
    assert.equal(c.distanceMethod, 'haversine');
    for (const m of MODES) assert.ok(c.prices[m] > 0, `${c.name} ${m} 가격 없음`);
    assert.ok(c.priceNote.includes('여기어때'), c.name + ' 출처 문구 없음');
    assert.ok(c.sourceUrl.startsWith(COLLECTOR.detailBase + '/'), c.name + ' 출처 링크 없음');
    assert.equal(c.verified, true);
  }
  // 우리 매물(같은 좌표의 해밀스테이)은 경쟁 목록에서 빠지고 ours로 들어간다
  assert.ok(!snap.competitors.some((c) => c.name === '동성로 해밀스테이'));
  assert.equal(snap.ours.listingName, '동성로 해밀스테이');
  assert.ok(snap.ours.prices.weekday > 0 && snap.ours.prices.weekend > 0);
  // 품절(가격 null) 숙소는 후보에서 빠진다
  assert.ok(!snap.competitors.some((c) => c.name === '동성로 품절모텔'));
  // 거리는 실제 haversine 값과 맞는다
  const c0 = snap.competitors[0];
  const recomputed = haversineKm(HAEMIL.lat, HAEMIL.lon, c0.lat, c0.lon) * 1000;
  assert.ok(Math.abs(recomputed - c0.distanceM) <= 1, '거리 계산 일치');
});

test('당일 만실 수집: 오늘만 만실인 가까운 모텔도 경쟁 10곳에 남고 todaySoldOut: true·당일 가격 null', async () => {
  const snap = await collectCompetitors({ now: SAME_NOW, fetchImpl: fakeFetchWith({ soldOutToday: true }) });
  assert.equal(snap.count, 10);
  const sold = snap.competitors.find((c) => c.name === '동성로 오늘만실모텔');
  assert.ok(sold, '당일 만실이어도 경쟁 목록에 남는다');
  assert.equal(sold.todaySoldOut, true);
  assert.equal(sold.prices.sameDay, null, '만실이면 당일 가격은 null');
  for (const m of ['weekday', 'friday', 'saturday']) assert.ok(sold.prices[m] > 0, `${m} 가격은 있다`);
  assert.ok(sold.distanceM > 0 && sold.distanceM < 500, '가까운 숙소');
  assert.match(sold.priceNote, /당일\(2026-12-12\) 만실/, '출처 문구에 만실 표시');
  assert.equal(sold.todayRemainCount, null);
  // 당일 만실인 곳은 당일 통계에서 자연히 빠진다(나머지 9곳만)
  const st = modeStats(snap.competitors, 'sameDay', 3);
  assert.equal(st.count, 9);
  assert.equal(modeStats(snap.competitors, 'weekday', 3).count, 10);
  // 요약: '오늘 만실 N곳'
  const sum = competitorSummary(snap.competitors, 3, { ours: snap.ours, meta: snap.meta });
  assert.equal(sum.soldOutTodayCount, 1);
  assert.deepEqual(sum.soldOutTodayNames, ['동성로 오늘만실모텔']);
  assert.ok(sum.stats.sameDay.min > 0 && sum.stats.sameDay.count === 9);
});

test('잔여 객실 임박 수집: "이 가격으로 남은 객실 2개" → todayRemainCount 2 / todayRemainText', async () => {
  const snap = await collectCompetitors({ now: SAME_NOW, fetchImpl: fakeFetchWith({ soldOutToday: true }) });
  const low = snap.competitors.find((c) => c.id === 'YG1');
  assert.ok(low, 'id 1 매물이 경쟁 목록에 있다');
  assert.equal(low.todayRemainCount, 2);
  assert.equal(low.todayRemainText, '이 가격으로 남은 객실 2개');
  assert.equal(low.todaySoldOut, false);
  assert.ok(low.prices.sameDay > 0);
  const sum = competitorSummary(snap.competitors, 3, { ours: snap.ours, meta: snap.meta });
  assert.equal(sum.lowRemainCount, 1);
  assert.deepEqual(sum.lowRemainNames, ['동성로 테스트모텔A']);
  // 잔여 문구가 없는 숙소는 null — 숫자를 꾸며내지 않는다
  for (const c of snap.competitors) {
    if (c.id === 'YG1') continue;
    assert.equal(c.todayRemainCount, null, c.name + ' 잔여 숫자 없음');
  }
});

test('통계: 평일/주말/당일 최저·평균·최고·추천가가 모두 계산된다', async () => {
  const snap = await collectCompetitors({ now: new Date('2026-12-12T03:00:00Z'), fetchImpl: fakeFetch });
  for (const m of MODES) {
    const st = modeStats(snap.competitors, m, 3);
    assert.equal(st.count, 10, m + ' 대상 10곳');
    assert.ok(st.min > 0 && st.max >= st.min && st.avg > 0 && st.recommended > 0, m + ' 통계 비어 있음');
    assert.equal(st.recommended, st.avg);
  }
  const sum = competitorSummary(snap.competitors, 3, { ours: snap.ours, meta: snap.meta });
  assert.equal(sum.count, 10);
  assert.equal(sum.inRadiusCount, 10);
  assert.equal(sum.unknownDistanceCount, 0);
  assert.equal(sum.noPriceCount, 0);
  for (const m of MODES) assert.ok(sum.stats[m].min != null && sum.stats[m].avg != null && sum.stats[m].max != null);
  assert.ok(sum.ourListing && sum.ourListing.prices.weekday > 0);
  assert.ok(sum.meta && sum.meta.dates.sameDay);
});

test('새로고침 교체: 손으로 추가한 숙소는 남고, 지난 수집분·옛 스냅샷은 새 값으로 바뀐다', async () => {
  const snap = await collectCompetitors({ now: new Date('2026-12-12T03:00:00Z'), fetchImpl: fakeFetch });
  const before = [
    { id: 'YG1', name: '동성로 테스트모텔A', prices: { weekday: 1, weekend: 1, sameDay: 1 }, verified: true, live: true },
    { id: 'YG777', name: '사라진 모텔', prices: { weekday: 30000, weekend: 40000, sameDay: 35000 }, verified: true, live: true },
    { id: 'C1700000000000', name: '토요코인 대구 동성로', prices: { weekday: 57267 }, verified: true },
    { id: 'M1', name: '손으로 추가한 모텔', prices: { weekday: 50000, weekend: 60000, sameDay: 55000 }, verified: false },
  ];
  const next = refreshCompetitors(before, snap);
  assert.equal(next.filter((c) => c.verified === false).length, 1, '손입력 유지');
  assert.ok(next.some((c) => c.name === '손으로 추가한 모텔'));
  assert.ok(!next.some((c) => c.name === '사라진 모텔'), '이번 수집에 없는 지난 수집분은 뺀다');
  assert.ok(!next.some((c) => c.name === '토요코인 대구 동성로'), '옛 고정 스냅샷은 뺀다');
  assert.equal(next.filter((c) => c.live === true).length, 10);
  assert.equal(next.length, 11);
});

test('isLegacySample: 구버전 (샘플) 5곳만 참', () => {
  assert.equal(isLegacySample([{ name: '하늘모텔 (샘플)' }, { name: '달빛모텔 (샘플)' }]), true);
  assert.equal(isLegacySample([{ name: '동성로 MTM' }]), false);
  assert.equal(isLegacySample([]), false);
});

test('enrichCompetitors: 반경 안/밖, 우리 가격 대비 차액', () => {
  const ours = { prices: { weekday: 50000, weekend: 70000, sameDay: 60000 } };
  const list = [
    { id: 'A', name: 'A', distanceKm: 1.2, distanceM: 1200, prices: { weekday: 45000, weekend: 80000, sameDay: 60000 } },
    { id: 'B', name: 'B', distanceKm: 4.5, distanceM: 4500, prices: { weekday: 55000, weekend: null, sameDay: 65000 } },
    { id: 'C', name: 'C', distanceKm: null, distanceM: null, prices: { weekday: null, weekend: null, sameDay: null } },
  ];
  const out = enrichCompetitors(list, 3, ours);
  assert.equal(out[0].inRadius, true);
  assert.equal(out[1].inRadius, false);
  assert.equal(out[2].inRadius, null);
  assert.deepEqual(out[0].diff, { weekday: -5000, weekend: 10000, sameDay: 0 });
  assert.equal(out[1].diff.weekend, null);
});

// ---- API 테스트 (임시 state에 실제 수집 결과 모양을 심고 서버를 띄운다) --------

before(async () => {
  const snap = await collectCompetitors({ now: new Date('2026-12-12T03:00:00Z'), fetchImpl: fakeFetch });
  const state = defaultState();
  state.competitors = snap.competitors;
  state.competitorMeta = { ...snap.meta, ours: snap.ours };
  saveState(STATE_FILE, state);
  await startServer();
});
after(async () => { await stopServer(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('GET /api/competitors: 10곳 · 거리(m)·세 날짜 가격·차액·반경 판정 (+ 하루 4회 수집 스케줄)', async () => {
  const { status, body } = await api('/api/competitors');
  assert.equal(status, 200);
  // 2026-12-12: 응답은 { ok, competitors, schedule } — 스케줄(nextRunAt·scheduleTimes)을 함께 준다.
  assert.ok(Array.isArray(body.competitors), 'competitors 배열');
  assert.equal(body.competitors.length, 10);
  for (const c of body.competitors) {
    assert.ok(c.distanceM > 0, c.name + ' distanceM');
    assert.equal(c.inRadius, true);
    for (const m of MODES) assert.ok(c.prices[m] > 0, c.name + ' ' + m);
    assert.ok(c.diff && 'weekday' in c.diff && 'weekend' in c.diff && 'sameDay' in c.diff);
  }
  // 스케줄 — 하루 4회 11:00·16:00·19:00·22:00 KST
  assert.deepEqual(body.scheduleTimes, ['11:00', '16:00', '19:00', '22:00']);
  assert.ok(body.nextRunAt && body.schedule && body.schedule.nextRunAtKst, '다음 실행 시각');
  const first = body.competitors[0];
  const sum = await api('/api/competitors/summary');
  assert.equal(first.diff.weekday, first.prices.weekday - sum.body.ourListing.prices.weekday, '우리 매물 평일가 기준 차액');
});

test('GET /api/competitors/summary: 최저·평균·최고·추천가 + 수집 시각·기준 날짜·우리 매물', async () => {
  const { status, body } = await api('/api/competitors/summary');
  assert.equal(status, 200);
  assert.equal(body.count, 10);
  assert.equal(body.inRadiusCount, 10);
  assert.equal(body.unknownDistanceCount, 0);
  assert.equal(body.noPriceCount, 0);
  for (const m of MODES) {
    const st = body.stats[m];
    assert.ok(st && st.min > 0 && st.avg > 0 && st.max >= st.min && st.recommended > 0, m + ' 통계 없음');
  }
  assert.ok(body.meta && body.meta.collectedAt && body.meta.dates.weekday);
  assert.ok(body.ourListing && body.ourListing.prices.weekday > 0);
  // 오늘 현황 필드 — 화면 상단 '오늘 만실 N곳 · 잔여 임박 M곳'이 이 값을 읽는다
  assert.equal(typeof body.soldOutTodayCount, 'number');
  assert.equal(typeof body.lowRemainCount, 'number');
  assert.ok(Array.isArray(body.soldOutTodayNames) && Array.isArray(body.lowRemainNames));
});

test('GET /api/competitors?radiusKm=1: 반경 밖으로 표시(값은 유지)', async () => {
  const { body } = await api('/api/competitors?radiusKm=1');
  const list = body.competitors;
  assert.equal(list.length, 10);
  assert.ok(list.some((c) => c.inRadius === false), '1km 밖 숙소가 반경 밖으로');
  assert.ok(list.every((c) => c.prices.weekday > 0), '반경 밖이어도 가격은 그대로');
});

test('GET /api/competitors?format=array: 예전처럼 배열만 준다(옛 화면 호환)', async () => {
  const { body } = await api('/api/competitors?format=array');
  assert.ok(Array.isArray(body));
  assert.equal(body.length, 10);
});

test('POST /api/competitors/refresh: 성공하면 새 값으로 바뀌고, 실패하면 이전 데이터를 지킨다', async () => {
  const before = (await api('/api/competitors')).body.competitors;
  const r = await api('/api/competitors/refresh', json({}));
  // 네트워크가 되는 곳에서는 200(실시간 수집), 막힌 곳에서는 502(이전 데이터 유지)
  assert.ok([200, 502, 409].includes(r.status), '예상 밖 응답 ' + r.status);
  const afterBody = (await api('/api/competitors')).body.competitors;
  assert.equal(afterBody.length, 10, '새로고침 뒤에도 10곳');
  for (const c of afterBody) {
    assert.ok(c.distanceM > 0);
    for (const m of ['weekday', 'friday', 'saturday']) assert.ok(c.prices[m] > 0, `${c.name} ${m} — 가격이 비면 안 된다`);
    // 당일은 오늘 만실이면 null이 맞다(만실 표시). 그 외에는 가격이 있어야 한다.
    assert.ok(c.prices.sameDay > 0 || c.todaySoldOut === true, `${c.name} 당일 — 가격도 만실도 아님`);
  }
  if (r.status === 502) {
    assert.equal(r.body.keptPrevious, true);
    assert.match(r.body.error, /여기어때/);
    assert.equal(before.length, afterBody.length);
  }
});

test('POST /api/competitors: 손으로 추가 — 값이 없으면 null로 저장하고 목록에 남는다', async () => {
  const { status, body } = await api('/api/competitors', json({ name: '테스트모텔2', distanceKm: 2.0 }));
  assert.equal(status, 201);
  assert.equal(body.prices.weekday, null);
  assert.equal(body.prices.weekend, null);
  assert.equal(body.prices.sameDay, null);
  assert.equal(body.distanceM, 2000);
  assert.equal(body.verified, false);
  const list = (await api('/api/competitors')).body.competitors;
  assert.ok(list.some((c) => c.name === '테스트모텔2'));
});
