// StayOps 경쟁가 '실제 네트워크' 수집 검증 — 평소 npm test 에서는 건너뛴다.
//   STAYOPS_LIVE=1 node --test test/competitors-live.test.js
// 여기어때 공개 검색 API에 실제로 요청을 보내 10곳의 거리·가격이 채워지는지 본다.
// (모킹 테스트와 별개로, 사이트가 응답하는지·형식이 그대로인지 확인하는 용도)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { collectCompetitors, HAEMIL, MODES, COLLECTOR } = require('../lib/competitors');

const LIVE = process.env.STAYOPS_LIVE === '1';

test('실제 여기어때 수집: 경쟁 10곳의 거리(m)·평일/금·토/당일 가격이 모두 채워진다', { skip: !LIVE && 'STAYOPS_LIVE=1 일 때만 실행' }, async () => {
  const snap = await collectCompetitors();
  assert.equal(snap.count, 10, '10곳');
  assert.equal(snap.competitors.length, 10);
  assert.equal(snap.meta.sourceName, COLLECTOR.sourceName);
  for (const c of snap.competitors) {
    assert.ok(c.distanceM > 0, `${c.name} 거리`);
    assert.ok(c.distanceM <= COLLECTOR.radiusKm * 1000 + 1, `${c.name} 반경 안`);
    for (const m of ['weekday', 'friday', 'saturday']) assert.ok(c.prices[m] > 0, `${c.name} ${m} 가격`);
    // 당일은 오늘 만실이면 null + todaySoldOut: true — 그 외에는 가격이 있어야 한다
    assert.ok(c.prices.sameDay > 0 || c.todaySoldOut === true, `${c.name} 당일 가격·만실 둘 다 아님`);
    assert.ok(c.sourceUrl.startsWith('https://www.yeogi.com/domestic-accommodations/'), `${c.name} 출처`);
  }
  // 해밀스테이 자기 매물도 같은 API에서 확인된다
  assert.ok(snap.ours && snap.ours.distanceM <= 60, '우리 매물(같은 좌표) 확인');
  assert.ok(snap.ours.prices.weekday > 0);
  // 거리 순 정렬 + 중복 없음
  const names = snap.competitors.map((c) => c.name);
  assert.equal(new Set(names).size, 10);
  for (let i = 1; i < snap.competitors.length; i++) {
    assert.ok(snap.competitors[i - 1].distanceM <= snap.competitors[i].distanceM);
  }
  console.log(`[live] ${snap.meta.dates.sameDay} / 평일 ${snap.meta.dates.weekday} / 금 ${snap.meta.dates.friday} / 토 ${snap.meta.dates.saturday} · ${snap.meta.durationMs}ms`);
  for (const c of snap.competitors) {
    console.log(`[live] ${String(c.distanceM).padStart(5)}m ${c.name} · 평일 ${c.prices.weekday} · 주말 ${c.prices.weekend} · 당일 ${c.prices.sameDay}${c.todaySoldOut ? ' (만실)' : ''}${c.todayRemainCount != null ? ` (${c.todayRemainCount}실 남음)` : ''}`);
  }
  console.log(`[live] 우리: ${snap.ours.listingName} 평일 ${snap.ours.prices.weekday} · 주말 ${snap.ours.prices.weekend} · 당일 ${snap.ours.prices.sameDay}`);
  assert.ok(HAEMIL.lat > 35 && HAEMIL.lon > 128);
});
