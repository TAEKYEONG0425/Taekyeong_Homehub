// 경쟁가 대시보드 화면 테스트 — 막대·표·통계 계산(public/competitors-view.js)과
// 화면 구성(index.html·app.js·style.css)을 Node 내장 러너로 검사한다.
//   · 10곳 + 우리(해밀스테이)가 차트에 모두 나란히 그려지는지
//   · 평일/금·토 주말/당일 탭과 최저·평균·최고·추천가 카드가 있는지
//   · 390px 모바일에서 요약 문구가 가로 스크롤 영역 밖에 있어 잘리지 않는지
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
const View = require(path.join(PUBLIC, 'competitors-view.js'));

// 실제 수집 결과와 같은 모양의 값(테스트용) — 거리·가격은 계산 검증용 숫자다.
const COMPS = Array.from({ length: 10 }, (_, i) => ({
  id: 'YG' + (i + 1),
  name: i === 0 ? '동성로 테스트호텔' : `테스트숙소${i + 1}`,
  grade: '모텔',
  traffic: '중앙로역 도보 5분',
  distanceM: 500 + i * 100,
  distanceKm: (500 + i * 100) / 1000,
  prices: { weekday: 40000 + i * 1000, weekend: 70000 + i * 2000, sameDay: 60000 + i * 1500 },
  inRadius: i === 9 ? false : true,
}));
const OURS = { listingName: '동성로 해밀스테이', prices: { weekday: 47000, weekend: 71500, sameDay: null } };
// 오늘 현황이 있는 목록: 1번째는 잔여 2실, 마지막은 오늘 만실(가까운 순서는 거리 기준)
const COMPS_TODAY = COMPS.map((c) => ({
  ...c,
  todaySoldOut: c.id === 'YG9',
  todayRemainCount: c.id === 'YG1' ? 2 : null,
  prices: c.id === 'YG9' ? { ...c.prices, sameDay: null } : c.prices,
}));

test('차트: 경쟁 10곳 + 우리 막대 = 11칸, 우리가 첫 칸(강조)', () => {
  const m = View.chartModel(COMPS, { mode: 'weekday', ourListing: OURS, fallbackPrice: 85000, stats: { avg: 44500 } });
  assert.equal(m.bars.length, 11);
  assert.equal(m.bars[0].kind, 'ours');
  assert.equal(m.bars[0].cls, 'ours');
  assert.equal(m.bars[0].price, 47000);
  for (const b of m.bars) {
    assert.ok(b.pct >= 3 && b.pct <= 100, b.name + ' 막대 높이');
    assert.ok(b.price > 0, b.name + ' 가격');
    assert.ok(b.label && b.label.length > 0);
  }
  // 경쟁 10곳 전부 들어 있다
  assert.equal(m.bars.filter((b) => b.kind === 'competitor').length, 10);
  assert.equal(new Set(m.bars.filter((b) => b.kind === 'competitor').map((b) => b.id)).size, 10);
});

test('차트: 당일 탭에서 우리 매물가가 없으면 디럭스 기본가를 기준선으로 쓴다', () => {
  const m = View.chartModel(COMPS, { mode: 'sameDay', ourListing: OURS, fallbackPrice: 85000 });
  assert.equal(m.bars[0].price, 85000, 'sameDay 매물가 null → 기본가');
  const live = View.chartModel(COMPS, { mode: 'weekday', ourListing: OURS, fallbackPrice: 85000 });
  assert.equal(live.bars[0].price, 47000, '매물가가 있으면 그 값');
});

test('표: 10행 · 세 날짜 가격 · 우리와 차이(활성 탭) · 반경 밖 표시', () => {
  const rows = View.tableModel(COMPS, { mode: 'weekend', ourListing: OURS, fallbackPrice: 85000 });
  assert.equal(rows.length, 10);
  assert.equal(rows[0].distance, '500m');
  assert.equal(rows[0].weekday, 40000);
  assert.equal(rows[0].weekend, 70000);
  assert.equal(rows[0].sameDay, 60000);
  assert.equal(rows[0].diff, 70000 - 71500, '주말 차이는 우리 주말가 기준');
  assert.equal(rows[9].outOfRadius, true);
  assert.equal(rows[9].distance, '1.40km');
});

test('통계 카드: 최저·평균·최고·추천가 네 칸, 추천가는 강조', () => {
  const cards = View.statCards({ min: 40000, avg: 44500, max: 49000, recommended: 44500 });
  assert.deepEqual(cards.map((c) => c.label), ['최저', '평균', '최고', '추천가']);
  assert.equal(cards[3].highlight, true);
  assert.equal(View.statCards(null).every((c) => c.value === null), true);
});

test('가격 미확인 숙소는 막대를 만들지 않고 표에서는 — 로 남는다', () => {
  const list = [...COMPS, { id: 'X', name: '가격없는모텔', distanceM: 300, prices: { weekday: null, weekend: null, sameDay: null } }];
  const m = View.chartModel(list, { mode: 'weekday', ourListing: OURS });
  assert.equal(m.bars.length, 11, '가격 없는 곳은 막대 없음');
  const rows = View.tableModel(list, { mode: 'weekday', ourListing: OURS });
  assert.equal(rows.length, 11);
  assert.equal(rows[0].weekday, null);
  assert.equal(rows[0].diff, null);
});

test('표: 오늘 만실은 당일 칸에 "만실" 배지, 잔여 객실은 "2실 남음" 배지', () => {
  const rows = View.tableModel(COMPS_TODAY, { mode: 'weekday', ourListing: OURS, fallbackPrice: 85000 });
  const remain = rows.find((r) => r.id === 'YG1');
  assert.equal(remain.todayBadge.kind, 'remain');
  assert.equal(remain.todayBadge.text, '2실 남음');
  assert.equal(remain.todaySoldOut, false);
  assert.equal(remain.sameDay, 60000, '가격은 그대로 남는다');
  const sold = rows.find((r) => r.id === 'YG9');
  assert.equal(sold.todaySoldOut, true);
  assert.equal(sold.sameDay, null);
  assert.equal(sold.todayBadge.kind, 'soldout');
  assert.equal(sold.todayBadge.text, '만실');
  // 나머지는 배지 없음(숫자를 꾸며내지 않는다)
  assert.equal(rows.filter((r) => r.id !== 'YG1' && r.id !== 'YG9').every((r) => r.todayBadge == null), true);
  // 배지는 활성 탭과 무관하다 — 당일 현황이니까
  const rowsWeekend = View.tableModel(COMPS_TODAY, { mode: 'weekend', ourListing: OURS, fallbackPrice: 85000 });
  assert.equal(rowsWeekend.find((r) => r.id === 'YG9').todayBadge.text, '만실');
  // 배지 계산은 서버가 준 값만 본다
  assert.equal(View.todayBadge({ todaySoldOut: true, todayRemainCount: 3 }).kind, 'soldout', '만실이 우선');
  assert.equal(View.todayBadge({ todaySoldOut: false, todayRemainCount: 0 }), null);
  assert.equal(View.todayBadge({ todaySoldOut: false, todayRemainCount: '2' }), null, '숫자가 아니면 배지 없음');
  assert.equal(View.todayBadge(null), null);
});

test('차트: 당일 탭에서 오늘 만실인 곳은 가격 대신 "만실" 막대로 자리를 지킨다', () => {
  const m = View.chartModel(COMPS_TODAY, { mode: 'sameDay', ourListing: OURS, fallbackPrice: 85000 });
  const sold = m.bars.find((b) => b.id === 'YG9');
  assert.ok(sold, '만실 막대가 있다');
  assert.equal(sold.soldOut, true);
  assert.equal(sold.price, null);
  assert.equal(sold.note, '만실');
  assert.equal(sold.cls, 'soldout');
  // 잔여 객실은 막대 라벨에 'N실 남음'
  assert.equal(m.bars.find((b) => b.id === 'YG1').note, '2실 남음');
  // 만실은 당일 탭에서만 — 평일 탭은 가격 막대 그대로(만실 막대 없음)
  const weekday = View.chartModel(COMPS_TODAY, { mode: 'weekday', ourListing: OURS, fallbackPrice: 85000 });
  assert.equal(weekday.bars.filter((b) => b.soldOut === true).length, 0);
  assert.equal(weekday.bars.find((b) => b.id === 'YG9').price, 48000);
  assert.ok(weekday.bars.every((b) => b.price > 0), '평일 탭 막대는 모두 가격이 있다');
});

test('화면: 평일·금·토 주말·당일 탭 + 지금 가격 새로고침 버튼 + 통계·요약 자리', () => {
  assert.match(html, /id="compTabs"[\s\S]{0,400}data-mode="weekday"[\s\S]{0,120}data-mode="weekend"[\s\S]{0,120}data-mode="sameDay"/);
  assert.match(html, /id="compRefreshBtn"[\s\S]{0,80}지금 가격 새로고침/);
  assert.match(html, /id="compStats"/);
  assert.match(html, /id="compSummary"/);
  assert.match(html, /<div id="compChart" class="chart"><\/div>/);
  // 요약은 차트(가로 스크롤) 밖에 따로 있다 → 모바일에서 잘리지 않는다
  const summaryIdx = html.indexOf('id="compSummary"');
  const chartIdx = html.indexOf('id="compChart"');
  assert.ok(summaryIdx > chartIdx && html.slice(chartIdx, summaryIdx).includes('</div>'), '요약이 차트 밖에 있어야 함');
  // 스크립트 순서: competitors-view.js 가 app.js 앞
  assert.ok(html.indexOf('competitors-view.js') > 0 && html.indexOf('competitors-view.js') < html.indexOf('app.js'));
});

test('화면: 새로고침은 서버에 실제 수집을 요청하고, 실패해도 이전 데이터를 다시 읽는다', () => {
  assert.match(app, /\/api\/competitors\/refresh\?radiusKm=/);
  assert.match(app, /compSummaryData = await api\('\/api\/competitors\/summary\?radiusKm=' \+ radiusKm\)/);
  assert.match(app, /CompView\.chartModel\(comps/);
  assert.match(app, /CompView\.tableModel\(comps/);
  assert.match(app, /카드|comp-stat/);
});

test('화면: 표·차트에 만실·잔여 임박 배지를 그리고, 요약에 "오늘 만실 N곳"을 적는다', () => {
  // 표: 당일 칸에 배지(만실은 가격 대신, 잔여는 가격 옆에)
  assert.match(app, /r\.todayBadge/);
  assert.match(app, /comp-badge-out[\s\S]{0,60}만실|badge\.text/);
  assert.match(app, /comp-badge-remain/);
  assert.match(app, /todayCell\(r\)/);
  // 차트: 만실 막대는 '만실' 글자로
  assert.match(app, /b\.soldOut \? '만실'/);
  // 요약: 오늘 만실 N곳(1곳 이상) · 잔여 임박 N곳
  assert.match(app, /soldOutTodayCount/);
  assert.match(app, /오늘 만실 \$\{soldOutN\}곳/);
  assert.match(app, /lowRemainCount/);
  assert.match(app, /잔여 임박 \$\{remainN\}곳/);
  // 스타일: 만실(빨강) / 잔여(호박) 배지 + 만실 막대
  assert.match(css, /\.comp-badge\{[^}]*border-radius:999px/);
  assert.match(css, /\.comp-badge-out\{[^}]*B3261E/);
  assert.match(css, /\.comp-badge-remain\{[^}]*8A5A00/);
  assert.match(css, /\.bar\.soldout \.val\{/);
  assert.match(css, /\.bar\.soldout i\{/);
});

test('스타일: 차트는 가로 스크롤, 390px에서 통계는 2열', () => {
  assert.match(css, /\.chart\{[^}]*overflow-x:auto/);
  assert.match(css, /\.comp-bars\{[^}]*display:flex/);
  assert.match(css, /\.comp-summary\{[^}]*word-break:keep-all/);
  const mobile = css.slice(css.indexOf('@media (max-width:640px)'), css.indexOf('@media (max-width:480px)'));
  assert.match(mobile, /\.comp-stats\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/, '모바일 통계 2열');
  assert.match(mobile, /\.comp-btn-gold\{[^}]*font-size:11px/, '모바일 새로고침 버튼 크기');
});

test('캐시 버스트: style.css·app.js·competitors-view.js 가 같은 새 버전', () => {
  const v = /style\.css\?v=(\d+[a-z])/.exec(html);
  assert.ok(v, 'style.css 캐시 버스트');
  const ver = v[1];
  for (const f of ['app.js', 'competitors-view.js']) {
    assert.ok(html.includes(`${f}?v=${ver}`), `${f} 캐시 버스트 ${ver}`);
  }
  assert.ok(Number(ver.slice(0, 8)) >= 20261212, '오늘 날짜 이상');
});
