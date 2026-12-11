// StayOps — 경쟁 모텔 데이터 + 수집기(collector).
// 해밀스테이(대구 중구 명륜로26길 61, 35.857217, 128.597399) 반경 실제 숙소 10곳.
// 2026-12-11 수집. 가격은 공개 출처에서 확인된 값만 넣고, 확인되지 않은
// 가격은 null(확인 불가)로 둔다 — 가격을 지어내지 않는다.
// 거리: 좌표가 확인된 곳만 haversine 직선거리로 계산하고, 좌표 미확인
// 곳은 distanceKm: null(확인 불가)로 둔다.
// 이 파일은 스냅샷 수집 결과다. 실시간 가격 수집(live fetch)은
// lib/adapters.js의 채널 어댑터가 붙으면 collectCompetitors()를 교체하는
// 방식으로 연결한다 (지금은 정적 스냅샷 + refresh 엔드포인트).

const HAEMIL = {
  name: '해밀스테이',
  address: '대구광역시 중구 명륜로26길 61',
  lat: 35.857217,
  lon: 128.597399,
  // 비교 기준: 해밀스테이 디럭스 기본가 (사장 확정 전 임시값 85,000원).
  basePriceDlx: 85000,
};

// 수집 시각 (KST). 다음 수집 때 refreshCompetitors()가 갱신한다.
const COLLECTED_AT = '2026-12-11T21:15:00+09:00';

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// distanceKm: 좌표 확인된 곳만 haversine으로 계산한 값(소수 2자리).
// 좌표 미확인 곳은 null. prices: 확인된 가격만 숫자, 나머지는 null(확인 불가).
const REAL_COMPETITORS = [
  {
    id: 'C1', name: '토요코인 대구 동성로', address: '대구광역시 중구 동성로1길 15',
    lat: null, lon: null, distanceKm: null, distanceMethod: null,
    distanceNote: '좌표 미확인 — 거리 확인 불가',
    prices: { weekday: 57267, weekend: null, sameDay: null },
    priceNote: '평일 싱글 조식포함 아고다 실결제 57,267원(2026-10-06 후기 기준). 주말/당일 가격 미확인. Trip.com 1박 최저가 57,932~64,298원.',
    sourceName: 'TRVLOGUE 토요코인 후기 / Trip.com', sourceUrl: 'https://www.trvlogue.com/ko/toyoko-inn-daegu-dongseongro',
    collectedAt: COLLECTED_AT, verified: true,
  },
  {
    id: 'C2', name: '브라운도트 대구동성로점', address: '대구광역시 중구 북성로 106-6',
    lat: null, lon: null, distanceKm: null, distanceMethod: null,
    distanceNote: '좌표 미확인 — 거리 확인 불가',
    prices: { weekday: 49410, weekend: null, sameDay: null },
    priceNote: 'Trip.com 1박 최저가 49,410원(리뷰 62개). 평일/주말/당일 구분 가격 미확인 — 최저가를 평일 란에 둠.',
    sourceName: 'Trip.com', sourceUrl: 'https://www.trip.com/hotels/daegu-hotel-detail-5908493/daegu-dongseong-ro-brown-dot-dongseong-ro-branch/',
    collectedAt: COLLECTED_AT, verified: true,
  },
  {
    id: 'C3', name: '대구 동성로 헤븐스토리', address: '대구광역시 중구 경상감영1길 5',
    lat: null, lon: null, distanceKm: null, distanceMethod: null,
    distanceNote: '좌표 미확인 — 거리 확인 불가',
    prices: { weekday: 34641, weekend: null, sameDay: null },
    priceNote: 'Trip.com 1박 최저가 34,641원(리뷰 8개). 평일/주말/당일 구분 가격 미확인 — 최저가를 평일 란에 둠.',
    sourceName: 'Trip.com', sourceUrl: 'https://kr.trip.com/hotels/daegu-gukchaebosang-memorial-park/hotels-c1287m8164548/',
    collectedAt: COLLECTED_AT, verified: true,
  },
  {
    id: 'C4', name: 'H Avenue 대구 동성로 대구역점', address: '대구광역시 북구 칠성남로30길 34',
    lat: null, lon: null, distanceKm: null, distanceMethod: null,
    distanceNote: '좌표 미확인 — 거리 확인 불가',
    prices: { weekday: 55440, weekend: null, sameDay: null },
    priceNote: 'Trip.com 1박 최저가 55,440원(리뷰 41개). 평일/주말/당일 구분 가격 미확인 — 최저가를 평일 란에 둠.',
    sourceName: 'Trip.com', sourceUrl: 'https://in.trip.com/hotels/daegu-hotel-detail-122816205/h-avenue-dongseongro-daegu-station/',
    collectedAt: COLLECTED_AT, verified: true,
  },
  {
    id: 'C5', name: '대구 동성로 호텔 AU', address: null,
    lat: null, lon: null, distanceKm: null, distanceMethod: null,
    distanceNote: '주소·좌표 미확인 — 거리 확인 불가',
    prices: { weekday: 60839, weekend: null, sameDay: null },
    priceNote: 'Trip.com 1박 최저가 60,839원(리뷰 67개). 평일/주말/당일 구분 가격 미확인 — 최저가를 평일 란에 둠. 주소 미확인.',
    sourceName: 'Trip.com', sourceUrl: 'https://kr.trip.com/hotels/daegu-gukchaebosang-memorial-park/hotels-c1287m8164548/',
    collectedAt: COLLECTED_AT, verified: true,
  },
  {
    id: 'C6', name: '노블스테이호텔', address: '대구광역시 중구 국채보상로123길 23',
    lat: null, lon: null, distanceKm: null, distanceMethod: null,
    distanceNote: '좌표 미확인 — 거리 확인 불가',
    prices: { weekday: 79734, weekend: null, sameDay: null },
    priceNote: 'Trip.com 1박 최저가 79,734원. 평일/주말/당일 구분 가격 미확인 — 최저가를 평일 란에 둠.',
    sourceName: 'Trip.com', sourceUrl: 'https://kr.trip.com/hotels/daegu-nolja-game-center-dongseong-ro-brunch/hotels-c1287m52250923/',
    collectedAt: COLLECTED_AT, verified: true,
  },
  {
    id: 'C7', name: '스타비앤비 동성로', address: '대구광역시 중구 국채보상로 562',
    lat: null, lon: null, distanceKm: null, distanceMethod: null,
    distanceNote: '좌표 미확인 — 거리 확인 불가',
    prices: { weekday: 57000, weekend: 169000, sameDay: null },
    priceNote: '스타시그니처 2026년 12월 달력가: 평일 57,000원, 금요일 99,000원, 토요일 169,000원. 주말 란은 토요일 가격. 당일 가격 미확인.',
    sourceName: 'otel 예약 달력', sourceUrl: 'https://hanokhome.h.otel.co.kr/goods/view_reservation_tport.php?customer_id=17049&goods_id=115896&pr_type=&y=2026&m=12',
    collectedAt: COLLECTED_AT, verified: true,
  },
  {
    id: 'C8', name: '대구 동성로 MTM', address: '대구광역시 중구 공평로8길 30-6',
    lat: 35.86641256, lon: 128.60134695, distanceKm: 1.08, distanceMethod: 'haversine',
    distanceNote: '해밀스테이(35.857217, 128.597399) 기준 직선거리',
    prices: { weekday: null, weekend: null, sameDay: null },
    priceNote: '가격 확인 불가 — 공개 가격 출처를 찾지 못함.',
    sourceName: 'Meta Places', sourceUrl: 'https://meta.ai?place_id=2090771414709174',
    collectedAt: COLLECTED_AT, verified: true,
  },
  {
    id: 'C9', name: '동성로 스테이', address: '대구광역시 동인동1가 287-1',
    lat: 35.87075298, lon: 128.60376182, distanceKm: 1.61, distanceMethod: 'haversine',
    distanceNote: '해밀스테이(35.857217, 128.597399) 기준 직선거리',
    prices: { weekday: null, weekend: null, sameDay: null },
    priceNote: '가격 확인 불가 — 공개 가격 출처를 찾지 못함.',
    sourceName: 'Meta Places', sourceUrl: 'https://meta.ai?place_id=546256897874713',
    collectedAt: COLLECTED_AT, verified: true,
  },
  {
    id: 'C10', name: '랑데자뷰 대구동성로점', address: '대구광역시 중구 동성로2길 50-9',
    lat: 35.8682207, lon: 128.5973123, distanceKm: 1.22, distanceMethod: 'haversine',
    distanceNote: '해밀스테이(35.857217, 128.597399) 기준 직선거리',
    prices: { weekday: null, weekend: null, sameDay: null },
    priceNote: '가격 확인 불가 — 공개 가격 출처를 찾지 못함.',
    sourceName: 'Meta Places (local-search)', sourceUrl: null,
    collectedAt: COLLECTED_AT, verified: true,
  },
];

// 해밀스테이 디럭스 기본가(85,000원) 대비 차액. 가격 미확인이면 null.
function diffVsHaemil(price) {
  if (price == null) return null;
  return price - HAEMIL.basePriceDlx;
}

// GET /api/competitors 응답용 보강: 반경 안/밖 + 해밀스테이 대비 차액.
// 배열 형태를 유지한다 (프론트가 배열로 받는다).
// distanceKm가 null이면 inRadius도 null(판정 불가) — false로 속이지 않는다.
function enrichCompetitors(list, radiusKm) {
  const r = Number(radiusKm) || 3;
  return list.map((c) => ({
    ...c,
    inRadius: c.distanceKm == null ? null : c.distanceKm <= r,
    diff: {
      weekday: diffVsHaemil(c.prices?.weekday),
      weekend: diffVsHaemil(c.prices?.weekend),
      sameDay: diffVsHaemil(c.prices?.sameDay),
    },
  }));
}

// 요약: 반경 안 + 평일가 확인된 곳들의 평일 평균을 추천가로 낸다 (없으면 null).
function competitorSummary(list, radiusKm) {
  const enriched = enrichCompetitors(list, radiusKm);
  const priced = enriched.filter((c) => c.inRadius && c.prices?.weekday != null);
  const noPrice = enriched.filter((c) => c.prices?.weekday == null && c.prices?.weekend == null && c.prices?.sameDay == null);
  return {
    count: enriched.length,
    inRadiusCount: enriched.filter((c) => c.inRadius).length,
    unknownDistanceCount: enriched.filter((c) => c.inRadius == null).length,
    noPriceCount: noPrice.length,
    noPriceNames: noPrice.map((c) => c.name),
    suggestedPrice: priced.length
      ? Math.round(priced.reduce((s, c) => s + c.prices.weekday, 0) / priced.length)
      : null,
    radiusKm: Number(radiusKm) || 3,
    ourBasePrice: HAEMIL.basePriceDlx,
  };
}

// 구버전 샘플 데이터(하늘모텔/달빛모텔 등 '(샘플)' 이름)인지 판정.
function isLegacySample(list) {
  return Array.isArray(list) && list.length > 0 && list.every((c) => /\(샘플\)/.test(c.name || ''));
}

// 수집기 진입점: 지금은 정적 스냅샷을 반환한다.
// 실시간 수집이 붙으면 이 함수가 OTA/예약사이트에서 가져온 값으로 교체된다.
function collectCompetitors() {
  return {
    collectedAt: COLLECTED_AT,
    count: REAL_COMPETITORS.length,
    competitors: JSON.parse(JSON.stringify(REAL_COMPETITORS)),
  };
}

// 저장된 목록을 최신 수집 결과로 교체한다 (샘플 데이터만 교체, 사용자 추가분은 유지).
function refreshCompetitors(list) {
  const snap = collectCompetitors().competitors;
  const kept = (Array.isArray(list) ? list : []).filter((c) => !isLegacySample([c]) && !snap.some((s) => s.id === c.id));
  return [...snap, ...kept];
}

module.exports = {
  HAEMIL, COLLECTED_AT, REAL_COMPETITORS, haversineKm, diffVsHaemil,
  enrichCompetitors, competitorSummary, isLegacySample, collectCompetitors, refreshCompetitors,
};
