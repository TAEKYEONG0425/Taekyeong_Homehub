// 경쟁가 대시보드 화면 계산 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 서버(lib/competitors.js)가 여기어때에서 실제로 받아 온 값만 다룬다.
// 이 파일은 '무엇을 그릴지'만 정하고(막대·표·통계 모델), HTML은 app.js가 만든다.
//  · 가격이 null(미확인)이면 '—' — 0원이나 지어낸 값으로 채우지 않는다.
//  · 차트는 경쟁 10곳 + 우리(해밀스테이) 한 곳을 한 줄에 나란히 그린다.
//    우리 막대는 항상 첫 칸(cls: 'ours')이고, 가격이 없으면 디럭스 기본가를 쓴다.
//  · 탭(평일 / 금·토 주말 / 당일)은 같은 숙소를 다른 날짜 가격으로 본다.
//  · 표의 당일 칸에는 서버가 준 당일 현황을 붙인다 — 만실은 '만실', 잔여 객실 숫자가
//    있으면 'N실 남음' 배지(활성 탭과 상관없이 당일 기준). 숫자가 없으면 아무것도 안 붙인다.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsCompetitors = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MODES = ['weekday', 'weekend', 'sameDay'];
  const MODE_LABEL = { weekday: '평일', weekend: '금·토 주말', sameDay: '당일' };

  function priceOf(c, mode) {
    const v = c && c.prices ? c.prices[mode] : null;
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
  }
  function distanceM(c) {
    if (c && typeof c.distanceM === 'number') return c.distanceM;
    if (c && typeof c.distanceKm === 'number') return Math.round(c.distanceKm * 1000);
    return null;
  }
  function distanceText(c) {
    const m = distanceM(c);
    if (m == null) return '—';
    return m < 1000 ? m + 'm' : (m / 1000).toFixed(2) + 'km';
  }
  // 오늘 현황 배지: 만실(예약 불가) → '만실', 잔여 객실 숫자가 있으면 'N실 남음', 아니면 null.
  //  · 서버가 준 todaySoldOut / todayRemainCount 만 본다 — 숫자를 지어내지 않는다.
  function todayBadge(c) {
    if (!c) return null;
    if (c.todaySoldOut === true) return { kind: 'soldout', text: '만실' };
    const n = c.todayRemainCount;
    if (typeof n === 'number' && Number.isFinite(n) && n >= 1) return { kind: 'remain', text: n + '실 남음' };
    return null;
  }
  // 막대 이름은 '동성로 '·'대구 ' 접두어를 떼어 짧게 (전체 이름은 title에)
  function shortName(name) {
    return String(name || '').replace(/^대구\s+/, '').replace(/^동성로\s+/, '').replace(/^대구/, '') || String(name || '');
  }
  // 거리 가까운 순으로 정렬한 목록(모든 수집 숙소)
  function sortByDistance(list) {
    return (Array.isArray(list) ? [...list] : []).sort((a, b) => {
      const da = distanceM(a), db = distanceM(b);
      return (da == null ? 9e9 : da) - (db == null ? 9e9 : db);
    });
  }
  // 통계 카드 4칸: 최저 · 평균 · 최고 · 추천가
  function statCards(stats) {
    const s = stats || {};
    return [
      { key: 'min', label: '최저', value: s.min == null ? null : s.min },
      { key: 'avg', label: '평균', value: s.avg == null ? null : s.avg },
      { key: 'max', label: '최고', value: s.max == null ? null : s.max },
      { key: 'recommended', label: '추천가', value: s.recommended == null ? null : s.recommended, highlight: true },
    ];
  }
  // 우리 가격: 여기어때 우리 매물가 → 없으면 디럭스 기본가
  function ourPrice(ourListing, mode, fallback) {
    const v = ourListing && ourListing.prices ? ourListing.prices[mode] : null;
    if (typeof v === 'number' && v > 0) return v;
    return typeof fallback === 'number' && fallback > 0 ? fallback : null;
  }
  // 차트 모델: [우리, ...경쟁(가까운 순)] — 10곳 + 우리 = 11칸
  function chartModel(comps, { mode = 'weekday', ourListing = null, fallbackPrice = null, stats = null } = {}) {
    const rows = sortByDistance(comps);
    const ours = ourPrice(ourListing, mode, fallbackPrice);
    const bars = [];
    bars.push({
      kind: 'ours',
      name: '우리(해밀스테이)',
      label: '우리(해밀스테이)',
      sub: '기준',
      price: ours,
      cls: 'ours',
    });
    for (const c of rows) {
      const p = priceOf(c, mode);
      if (p == null) {
        // 당일 탭에서 오늘 만실인 곳은 '만실' 막대로 자리를 남긴다(숫자 없음 — 지어내지 않는다).
        if (mode === 'sameDay' && c.todaySoldOut === true) {
          bars.push({
            kind: 'competitor',
            id: c.id,
            name: c.name,
            label: shortName(c.name),
            sub: distanceText(c),
            price: null,
            soldOut: true,
            note: '만실',
            pct: 0,
            cls: 'soldout',
          });
        }
        continue; // 가격 미확인 숙소는 막대를 만들지 않는다(— 만 남는다)
      }
      const badge = todayBadge(c);
      bars.push({
        kind: 'competitor',
        id: c.id,
        name: c.name,
        label: shortName(c.name),
        sub: distanceText(c),
        price: p,
        // 당일 탭에서만 오늘 현황(만실/잔여)을 막대에 적는다 — 다른 탭 가격과 섞이지 않게.
        note: mode === 'sameDay' && badge && badge.kind === 'remain' ? badge.text : null,
        cls: c.inRadius === false ? 'out' : '',
      });
    }
    const max = Math.max(1, ...bars.map((b) => b.price || 0));
    for (const b of bars) b.pct = b.price == null ? 0 : Math.max(3, Math.round((b.price / max) * 100));
    return { bars, max, avg: stats && stats.avg != null ? stats.avg : null, ours };
  }
  // 표 모델: 모든 경쟁 숙소(가격이 없어도 행은 남긴다). diff는 활성 탭 가격 − 우리 가격.
  //  todayBadge: 당일 칸에 붙일 '만실'/'N실 남음' 배지(활성 탭과 무관 — 당일 현황이라서).
  function tableModel(comps, { mode = 'weekday', ourListing = null, fallbackPrice = null } = {}) {
    const ours = ourPrice(ourListing, mode, fallbackPrice);
    return sortByDistance(comps).map((c) => {
      const price = priceOf(c, mode);
      return {
        id: c.id,
        name: c.name || '',
        sub: [c.grade, c.traffic].filter(Boolean).join(' · '),
        distance: distanceText(c),
        weekday: priceOf(c, 'weekday'),
        weekend: priceOf(c, 'weekend'),
        sameDay: priceOf(c, 'sameDay'),
        active: price,
        diff: price == null || ours == null ? null : price - ours,
        todaySoldOut: c.todaySoldOut === true,
        todayRemainCount: typeof c.todayRemainCount === 'number' ? c.todayRemainCount : null,
        todayBadge: todayBadge(c),
        outOfRadius: c.inRadius === false,
      };
    });
  }
  return {
    MODES, MODE_LABEL, priceOf, distanceM, distanceText, shortName, sortByDistance,
    statCards, ourPrice, chartModel, tableModel, todayBadge,
  };
});
