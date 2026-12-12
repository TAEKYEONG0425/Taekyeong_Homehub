// StayOps — 경쟁 숙소 실시간 수집기 (여기어때 공개 검색 API).
//
// 2026-12-12 새로 만든 방식:
//   · 고정된 가격·거리 스냅샷을 코드에 넣지 않는다. 서버가 refresh 때마다
//     여기어때 공개 검색 API(www.yeogi.com/api/gateway/web-product-api/places/search)를
//     실제로 호출해 '오늘 당일 / 다음 평일(월) / 다음 금요일 / 다음 토요일' 4개 날짜의
//     숙박 판매가와 좌표를 받아 온다.
//   · 거리는 해밀스테이 실제 좌표(카카오 지오코딩, 35.857182, 128.597381)와
//     여기어때가 준 숙소 좌표 사이의 haversine 직선거리로 계산한다(단위 m).
//   · 가격을 못 받은 숙소는 후보에서 빼고, 평일·금·토 3개 날짜 가격이 있는
//     가장 가까운 모텔·호텔 10곳을 경쟁 숙소로 쓴다 — 빈 칸(—)을 만들지 않는다.
//   · 당일(sameDay)만 만실인 곳도 후보로 남긴다(가까운 경쟁 숙소가 오늘 예약 불가
//     인 것도 영업 판단에 중요하다). 당일 가격은 null, todaySoldOut: true로 두고
//     화면에는 '만실' 배지로 보인다. 만실 판정은 숙박 상품이 판매 중(SALE)이고
//     가격이 있는지로 본다 — isReservation:false 만으로 단정하지 않는다(아래 주석 참고).
//     잔여 객실 문구('이 가격으로 남은 객실 2개')의 숫자는 todayRemainCount로 꺼내
//     '2실 남음' 배지로 쓴다(숫자가 없으면 null).
//   · 해밀스테이 자기 매물(같은 좌표의 '동성로 해밀스테이')도 같은 API에서 찾아
//     '우리 가격'으로 쓴다. 못 찾으면 디럭스 기본가(CONFIG)를 기준선으로 쓴다.
//   · 수집이 실패하면 저장돼 있던 마지막 실데이터를 그대로 유지한다
//     (server.js의 POST /api/competitors/refresh가 캐시를 지우지 않는다).
//
// 응답 구조는 바꾸지 않았다 — enrichCompetitors()/competitorSummary()가
// 예전과 같은 형태(배열 + 요약)를 돌려주고, 요약에 meta(수집 시각·기준 날짜)와
// ours(우리 가격)를 더했다.

const HAEMIL = {
  name: '해밀스테이',
  address: '대구광역시 중구 명륜로26길 61',
  // 카카오 지오코딩 결과 그대로 (maps geocode '대구 중구 명륜로26길 61').
  lat: 35.8571823761533,
  lon: 128.597381478692,
  // 비교 기준: 해밀스테이 디럭스 기본가 (여기어때 매물 가격을 못 받았을 때만 쓴다).
  basePriceDlx: 85000,
};

// 수집 설정 — 검색어·반경·요청 한도. 가격·거리 같은 '값'은 여기 없다.
const COLLECTOR = {
  sourceName: '여기어때',
  apiBase: process.env.STAYOPS_COMPETITOR_API_BASE || 'https://www.yeogi.com/api/gateway/web-product-api/places/search',
  detailBase: 'https://www.yeogi.com/domestic-accommodations',
  keyword: '대구 동성로',
  radiusKm: 3,
  limitPerPage: 30,
  maxPages: 3,
  requestGapMs: 250,      // 연속 요청 사이 간격 (사이트에 부담을 주지 않는다)
  timeoutMs: 15000,
  retries: 1,
  minCompetitors: 10,
  maxCompetitors: 10,
  ourListingMaxDistanceM: 60, // 이보다 가까우면 해밀스테이 자기 매물
  userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-F966N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
};

// ---- 날짜 계산 (KST 기준) --------------------------------------------------
function kstYmd(now) {
  const t = new Date(now.getTime() + 9 * 3600 * 1000);
  return t.toISOString().slice(0, 10);
}
function ymdToDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
function dateToYmd(d) { return d.toISOString().slice(0, 10); }
function addDaysYmd(ymd, n) { const d = ymdToDate(ymd); d.setUTCDate(d.getUTCDate() + n); return dateToYmd(d); }
function nextDowYmd(ymd, dow) { // dow: 0=일 … 6=토, 오늘 다음 날부터 찾는다
  let d = addDaysYmd(ymd, 1);
  for (let i = 0; i < 7; i++) { if (ymdToDate(d).getUTCDay() === dow) return d; d = addDaysYmd(d, 1); }
  return d;
}
// 4개 조회 날짜: 당일 / 다음 평일(월) / 다음 금요일 / 다음 토요일.
function planDateBuckets(now = new Date()) {
  const today = kstYmd(now);
  return {
    sameDay: { key: 'sameDay', label: '당일', checkIn: today, checkOut: addDaysYmd(today, 1) },
    weekday: { key: 'weekday', label: '평일(월)', checkIn: nextDowYmd(today, 1), checkOut: addDaysYmd(nextDowYmd(today, 1), 1) },
    friday: { key: 'friday', label: '금요일', checkIn: nextDowYmd(today, 5), checkOut: addDaysYmd(nextDowYmd(today, 5), 1) },
    saturday: { key: 'saturday', label: '토요일', checkIn: nextDowYmd(today, 6), checkOut: addDaysYmd(nextDowYmd(today, 6), 1) },
  };
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ---- 여기어때 검색 API ------------------------------------------------------
function buildSearchUrl(bucket, page, keyword = COLLECTOR.keyword) {
  const q = new URLSearchParams({
    isMapView: 'true',
    keyword,
    checkIn: bucket.checkIn,
    checkOut: bucket.checkOut,
    personal: '2',
    sortType: 'RECOMMEND',
    displayText: keyword,
    page: String(page),
    limit: String(COLLECTOR.limitPerPage),
    semantic: 'true',
  });
  return `${COLLECTOR.apiBase}?${q.toString()}`;
}

// 한 페이지 응답에서 숙소 목록과 페이지 정보를 꺼낸다. 형식이 다르면 던진다.
function parseSearchPayload(json) {
  const body = json && json.body;
  if (!body || !Array.isArray(body.items)) throw new Error('여기어때 응답 형식이 바뀌었습니다 (body.items 없음)');
  const pag = json.pagination || {};
  return {
    items: body.items,
    totalCount: Number(pag.totalCount) || body.items.length,
    totalPageCount: Number(pag.totalPageCount) || 1,
  };
}

// '이 가격으로 남은 객실 2개' → 2. 숫자가 없으면 null(여유 있음·비공개 — 지어내지 않는다).
function parseRemainCount(text) {
  if (text == null) return null;
  const s = String(text);
  const m = /(\d+)\s*(?:개|실)/.exec(s) || /(\d+)/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// 숙소 한 건 → 수집 항목. 숙박(1박) 판매가만 쓴다(대실 가격은 비교 대상이 아니다).
// soldOut: 그 날짜에 숙박 판매가 불가(만실)인지 — 숙박 상품이 없음(대실만), 가격이 없음,
//          판매 상태가 SALE이 아님(NONE/CLOSED) 중 하나.
//  · isReservation === false 만으로 만실이라고 하지 않는다: 실제 응답에 isReservation:false
//    인데 숙박 가격과 잔여 객실이 살아 있는 매물이 있다(2026-12-12 '동성로 멜로우' —
//    대실 status NONE, 숙박 99,000원 · 1실 남음). 그런 곳은 판매 중으로 본다.
//    isReservation 값도 그대로 담아 둔다(만실로 단정하지 않기 위한 근거).
function mapItemToRecord(it) {
  const meta = (it && it.meta) || {};
  const loc = meta.location || {};
  const stay = (it.room && it.room.stay) || null;
  const price = stay && stay.price ? stay.price : null;
  const status = stay && typeof stay.status === 'string' ? stay.status : null;
  const soldOut = !stay || !price || (status != null && status !== 'SALE');
  const sale = price ? (Number(price.discountPrice) || Number(price.totalPrice) || null) : null;
  const list = price ? (Number(price.totalPrice) || null) : null;
  return {
    id: String(meta.id),
    name: meta.name || '',
    grade: meta.grade || '',
    category: (it.room && it.room.type) || null,
    lat: typeof loc.latitude === 'number' ? loc.latitude : null,
    lon: typeof loc.longitude === 'number' ? loc.longitude : null,
    traffic: (meta.address && meta.address.traffic) || null,
    review: meta.review && typeof meta.review.rate === 'number' ? { rate: meta.review.rate, count: meta.review.count || 0 } : null,
    roomName: stay && stay.name ? stay.name : null,
    remain: stay && stay.label && stay.label.remain ? stay.label.remain : null,
    remainCount: parseRemainCount(stay && stay.label && stay.label.remain),
    isReservation: it && typeof it.isReservation === 'boolean' ? it.isReservation : null,
    soldOut,
    salePrice: sale,
    listPrice: list,
  };
}

async function httpGetJson(url, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('fetch를 쓸 수 없는 환경입니다');
  const init = {
    headers: {
      'User-Agent': COLLECTOR.userAgent,
      Accept: 'application/json',
      'Accept-Language': 'ko-KR,ko;q=0.9',
      Referer: 'https://www.yeogi.com/domestic-accommodations',
    },
  };
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) init.signal = AbortSignal.timeout(COLLECTOR.timeoutMs);
  const res = await fetchImpl(url, init);
  if (!res || typeof res.ok !== 'boolean') throw new Error('여기어때 응답을 받지 못했습니다');
  if (!res.ok) throw new Error(`여기어때 검색 API ${res.status}`);
  return res.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 날짜 하나를 여러 페이지 받아 (id → {record, price})로 합친다.
async function collectBucket(bucket, opts = {}) {
  const out = new Map();
  const pages = opts.maxPages || COLLECTOR.maxPages;
  let totalPages = 1;
  for (let page = 1; page <= Math.min(pages, totalPages) ; page++) {
    let json;
    let lastErr;
    for (let attempt = 0; attempt <= COLLECTOR.retries; attempt++) {
      try { json = await httpGetJson(buildSearchUrl(bucket, page, opts.keyword), opts); lastErr = null; break; }
      catch (err) { lastErr = err; if (attempt < COLLECTOR.retries) await sleep(COLLECTOR.requestGapMs * 2); }
    }
    if (lastErr) throw lastErr;
    const parsed = parseSearchPayload(json);
    totalPages = Math.min(parsed.totalPageCount, pages);
    for (const it of parsed.items) out.set(String((it.meta || {}).id), mapItemToRecord(it));
    if (page < totalPages && !opts.fast) await sleep(COLLECTOR.requestGapMs);
  }
  return out;
}

// ---- 후보 고르기 ------------------------------------------------------------
function normalizeName(name) {
  return String(name || '')
    .replace(/\(.*?\)/g, '')
    .replace(/\[.*?\]/g, '')
    .replace(/대구|동성로|부띠끄|부티크|호텔|모텔|지점|점/g, '')
    .replace(/[^0-9A-Za-z가-힣]/g, '')
    .toLowerCase();
}

function withDistance(rec) {
  if (rec.lat == null || rec.lon == null) return { ...rec, distanceM: null, distanceKm: null };
  const km = haversineKm(HAEMIL.lat, HAEMIL.lon, rec.lat, rec.lon);
  return { ...rec, distanceM: Math.round(km * 1000), distanceKm: Math.round(km * 100) / 100 };
}

// 평일·금·토 가격이 있고 모텔/호텔인 곳만, 가까운 순서로 maxCompetitors곳.
// 당일 가격은 없어도 된다 — 오늘만 만실인 가까운 숙소도 표에서 '만실' 배지로 보여야 하므로,
// 당일 판매 불가(todaySoldOut)는 후보에서 빼지 않는다(당일 통계에서는 null로 자연히 빠진다).
// 같은 건물이 모텔·호텔 두 매물로 중복 등록된 경우(이름 정규화 같음 또는 25m 이내)는 하나만 남긴다.
function pickCompetitors(records, { radiusKm = COLLECTOR.radiusKm, max = COLLECTOR.maxCompetitors } = {}) {
  const near = records
    .map(withDistance)
    .filter((r) => r.distanceM != null && r.distanceM <= radiusKm * 1000)
    .filter((r) => /모텔|호텔/.test(r.grade || ''))
    .filter((r) => r.prices.weekday && r.prices.friday && r.prices.saturday)
    .sort((a, b) => a.distanceM - b.distanceM || a.name.localeCompare(b.name, 'ko'));
  const kept = [];
  for (const r of near) {
    const dup = kept.some((k) => k.distanceM != null && Math.abs(k.distanceM - r.distanceM) <= 25 &&
      (normalizeName(k.name) === normalizeName(r.name) || normalizeName(k.name).includes(normalizeName(r.name)) || normalizeName(r.name).includes(normalizeName(k.name))));
    if (dup) continue;
    kept.push(r);
    if (kept.length >= max) break;
  }
  return kept;
}

function roundWon(v) { return v == null ? null : Math.round(v); }

// 수집 항목 → 화면·저장용 경쟁 숙소 객체. (모르는 값은 null로 둔다)
function toCompetitor(r, dates, collectedAt) {
  const weekday = roundWon(r.prices.weekday);
  const friday = roundWon(r.prices.friday);
  const saturday = roundWon(r.prices.saturday);
  const todaySoldOut = r.todaySoldOut === true;
  // 만실로 판정된 날은 가격도 null로 둔다 — '만실'과 '99,000원'이 같이 보이면 안 된다.
  const sameDay = todaySoldOut ? null : roundWon(r.prices.sameDay);
  const todayRemainCount = !todaySoldOut && typeof r.todayRemainCount === 'number' ? r.todayRemainCount : null;
  const todayRemainText = todaySoldOut ? null : (r.todayRemainText || null);
  const weekend = friday && saturday ? Math.round((friday + saturday) / 2) : (friday || saturday || null);
  const priceNote = [
    `여기어때 실시간 판매가 — 평일(${dates.weekday.checkIn}) ${weekday ? weekday.toLocaleString('ko-KR') + '원' : '확인 불가'}`,
    `금(${dates.friday.checkIn}) ${friday ? friday.toLocaleString('ko-KR') + '원' : '—'}·토(${dates.saturday.checkIn}) ${saturday ? saturday.toLocaleString('ko-KR') + '원' : '—'} 평균을 주말가로`,
    `당일(${dates.sameDay.checkIn}) ${todaySoldOut ? '만실(당일 예약 불가)' : (sameDay ? sameDay.toLocaleString('ko-KR') + '원' : '—')}`,
    todayRemainCount != null ? `오늘 남은 객실 ${todayRemainCount}개` : null,
    r.roomName ? `최저가 객실: ${r.roomName}` : null,
  ].filter(Boolean).join(' · ');
  return {
    id: 'YG' + r.id,
    name: r.name,
    grade: r.grade,
    category: r.category,
    lat: r.lat,
    lon: r.lon,
    traffic: r.traffic,
    review: r.review,
    distanceM: r.distanceM,
    distanceKm: r.distanceKm,
    distanceMethod: 'haversine',
    distanceNote: `해밀스테이(${HAEMIL.lat.toFixed(6)}, ${HAEMIL.lon.toFixed(6)})와 여기어때 숙소 좌표의 직선거리`,
    prices: { weekday, weekend, sameDay, friday, saturday },
    // 당일 현황: 만실 여부와 잔여 객실 수(문구에 숫자가 없으면 null — 지어내지 않는다)
    todaySoldOut,
    todayRemainCount,
    todayRemainText,
    priceNote,
    roomName: r.roomName,
    sourceName: COLLECTOR.sourceName,
    sourceUrl: `${COLLECTOR.detailBase}/${r.id}`,
    collectedAt,
    verified: true,
    live: true,
  };
}

// ---- 수집기 진입점 ---------------------------------------------------------
// 오늘 기준 4개 날짜를 실제로 조회해 경쟁 숙소 10곳 + 우리 매물 가격을 만든다.
// opts: { now, fetchImpl, maxPages, fast, keyword }
async function collectCompetitors(opts = {}) {
  const startedAt = Date.now();
  const now = opts.now instanceof Date ? opts.now : new Date();
  const dates = planDateBuckets(now);
  const collectedAt = new Date(now.getTime()).toISOString();

  const perDate = {};
  const priceById = new Map(); // id → { sameDay, weekday, friday, saturday }
  const base = new Map();      // id → record (이름·좌표 등)
  const keys = ['sameDay', 'weekday', 'friday', 'saturday'];
  for (const key of keys) {
    const bucket = dates[key];
    const got = await collectBucket(bucket, opts);
    perDate[key] = { checkIn: bucket.checkIn, checkOut: bucket.checkOut, count: got.size };
    for (const [id, rec] of got) {
      const acc = priceById.get(id) || {
        sameDay: null, weekday: null, friday: null, saturday: null,
        sameDaySoldOut: false, sameDayRemainText: null, sameDayRemainCount: null,
      };
      acc[key] = rec.salePrice;
      // 당일 만실·잔여 객실은 '당일(sameDay)' 조회에서 본 값만 쓴다.
      if (key === 'sameDay') {
        acc.sameDaySoldOut = rec.soldOut === true;
        acc.sameDayRemainText = rec.remain || null;
        acc.sameDayRemainCount = rec.remainCount == null ? null : rec.remainCount;
      }
      priceById.set(id, acc);
      if (!base.has(id) || (!base.get(id).lat && rec.lat)) base.set(id, rec);
    }
  }

  const records = [...base.values()].map((rec) => {
    const p = priceById.get(rec.id) || {};
    return {
      ...rec,
      prices: { sameDay: p.sameDay ?? null, weekday: p.weekday ?? null, friday: p.friday ?? null, saturday: p.saturday ?? null },
      todaySoldOut: p.sameDaySoldOut === true,
      todayRemainText: p.sameDayRemainText ?? null,
      todayRemainCount: p.sameDayRemainCount ?? null,
    };
  });

  // 우리 매물: 해밀스테이 좌표와 거의 같은 곳의 '동성로 해밀스테이'
  const near = records.map(withDistance);
  const ourListing = near
    .filter((r) => r.distanceM != null && r.distanceM <= COLLECTOR.ourListingMaxDistanceM && /해밀/.test(r.name))
    .sort((a, b) => a.distanceM - b.distanceM)[0] || null;

  const candidates = near.filter((r) => !ourListing || r.id !== ourListing.id);
  const picked = pickCompetitors(candidates, { radiusKm: opts.radiusKm || COLLECTOR.radiusKm, max: COLLECTOR.maxCompetitors });
  if (picked.length < COLLECTOR.minCompetitors) {
    throw new Error(`여기어때에서 가격·좌표가 모두 확인된 경쟁 숙소가 ${picked.length}곳뿐입니다 (${COLLECTOR.minCompetitors}곳 필요)`);
  }

  const competitors = picked.map((r) => toCompetitor(r, dates, collectedAt));
  const ours = ourListing ? {
    name: HAEMIL.name,
    listingName: ourListing.name,
    distanceM: ourListing.distanceM,
    roomName: ourListing.roomName,
    review: ourListing.review,
    prices: {
      weekday: roundWon(ourListing.prices.weekday),
      weekend: ourListing.prices.friday && ourListing.prices.saturday
        ? Math.round((ourListing.prices.friday + ourListing.prices.saturday) / 2)
        : (ourListing.prices.friday || ourListing.prices.saturday || null),
      sameDay: roundWon(ourListing.prices.sameDay),
      friday: roundWon(ourListing.prices.friday),
      saturday: roundWon(ourListing.prices.saturday),
    },
    sourceName: COLLECTOR.sourceName,
    sourceUrl: `${COLLECTOR.detailBase}/${ourListing.id}`,
    basePriceDlx: HAEMIL.basePriceDlx,
  } : null;

  return {
    collectedAt,
    count: competitors.length,
    competitors,
    ours,
    meta: {
      sourceName: COLLECTOR.sourceName,
      sourceUrl: 'https://www.yegi.com/domestic-accommodations?keyword=' + encodeURIComponent(COLLECTOR.keyword),
      apiUrl: COLLECTOR.apiBase,
      keyword: COLLECTOR.keyword,
      radiusKm: opts.radiusKm || COLLECTOR.radiusKm,
      collectedAt,
      durationMs: Date.now() - startedAt,
      dates: {
        sameDay: dates.sameDay.checkIn,
        weekday: dates.weekday.checkIn,
        friday: dates.friday.checkIn,
        saturday: dates.saturday.checkIn,
      },
      perDate,
      ourListingId: ourListing ? ourListing.id : null,
    },
  };
}

// 저장된 목록을 최신 수집 결과로 교체한다.
// 수집기가 만든 항목(live 또는 YG…, 그리고 옛 고정 스냅샷)은 새 값으로 갈아 끼우고,
// 사용자가 직접 추가한 항목(verified: false)은 그대로 남긴다.
function refreshCompetitors(list, snapshot) {
  const snap = (snapshot && snapshot.competitors) || [];
  const snapIds = new Set(snap.map((c) => c.id));
  const snapNames = new Set(snap.map((c) => normalizeName(c.name)));
  const kept = (Array.isArray(list) ? list : []).filter((c) => {
    if (!c || !c.name) return false;
    if (c.verified === false) return true;                  // 손으로 추가한 항목
    if (/\(샘플\)/.test(c.name)) return false;               // 구버전 샘플
    if (snapIds.has(c.id) || snapNames.has(normalizeName(c.name))) return false; // 새 수집값으로 대체
    if (c.live === true) return false;                      // 지난 수집분(더 이상 반경 안이 아님)
    return false; // 옛 고정 스냅샷(Trip.com 인용 등)은 실시간 값으로 대체한다
  });
  return [...snap, ...kept];
}

// 구버전 샘플 데이터(하늘모텔/달빛모텔 등 '(샘플)' 이름)인지 판정.
function isLegacySample(list) {
  return Array.isArray(list) && list.length > 0 && list.every((c) => /\(샘플\)/.test(c.name || ''));
}

// ---- 보강·통계 -------------------------------------------------------------
const MODES = ['weekday', 'weekend', 'sameDay'];

function diffVsHaemil(price, ourPrice = HAEMIL.basePriceDlx) {
  if (price == null) return null;
  return price - ourPrice;
}

// GET /api/competitors 응답용: 반경 안/밖 + 우리 가격 대비 차액.
// distanceKm이 null이면 inRadius도 null(판정 불가) — false로 속이지 않는다.
function enrichCompetitors(list, radiusKm, ours) {
  const r = Number(radiusKm) || COLLECTOR.radiusKm;
  const ourPrices = (ours && ours.prices) || {};
  const our = (mode) => (ourPrices[mode] != null ? ourPrices[mode] : HAEMIL.basePriceDlx);
  return (Array.isArray(list) ? list : []).map((c) => ({
    ...c,
    inRadius: c.distanceKm == null ? null : c.distanceKm <= r,
    diff: {
      weekday: diffVsHaemil(c.prices?.weekday, our('weekday')),
      weekend: diffVsHaemil(c.prices?.weekend, our('weekend')),
      sameDay: diffVsHaemil(c.prices?.sameDay, our('sameDay')),
    },
  }));
}

// 한 모드(평일/주말/당일)의 최저·최고·평균·추천가. 반경 안 + 가격 확인된 곳만 센다.
function modeStats(list, mode, radiusKm) {
  const r = Number(radiusKm) || COLLECTOR.radiusKm;
  const priced = (Array.isArray(list) ? list : [])
    .filter((c) => c.distanceKm != null && c.distanceKm <= r)
    .map((c) => (c.prices ? c.prices[mode] : null))
    .filter((v) => typeof v === 'number' && v > 0);
  if (!priced.length) return { count: 0, min: null, max: null, avg: null, recommended: null };
  const sum = priced.reduce((s, v) => s + v, 0);
  const avg = Math.round(sum / priced.length);
  return {
    count: priced.length,
    min: Math.min(...priced),
    max: Math.max(...priced),
    avg,
    recommended: avg, // 추천가 = 경쟁 평균 (최종 가격은 사장 결정)
  };
}

function competitorSummary(list, radiusKm, opts = {}) {
  const r = Number(radiusKm) || COLLECTOR.radiusKm;
  const enriched = enrichCompetitors(list, r, opts.ours);
  const noPrice = enriched.filter((c) => MODES.every((m) => c.prices?.[m] == null));
  const inRadius = enriched.filter((c) => c.inRadius === true);
  // 당일 현황 — 표의 '만실'·'N실 남음' 배지와 같은 기준.
  const soldOutToday = inRadius.filter((c) => c.todaySoldOut === true);
  const lowRemain = inRadius.filter((c) => c.todaySoldOut !== true && typeof c.todayRemainCount === 'number');
  const stats = {};
  for (const m of MODES) stats[m] = modeStats(enriched, m, r);
  return {
    count: enriched.length,
    inRadiusCount: inRadius.length,
    unknownDistanceCount: enriched.filter((c) => c.inRadius == null).length,
    noPriceCount: noPrice.length,
    noPriceNames: noPrice.map((c) => c.name),
    // 오늘 만실/잔여 임박 현황 (반경 안 기준) — 화면 상단 요약에 '오늘 만실 N곳'
    soldOutTodayCount: soldOutToday.length,
    soldOutTodayNames: soldOutToday.map((c) => c.name),
    lowRemainCount: lowRemain.length,
    lowRemainNames: lowRemain.map((c) => c.name),
    // 예전 필드(평일 기준)도 그대로 둔다 — 다른 화면·테스트가 참조한다.
    suggestedPrice: stats.weekday.recommended,
    radiusKm: r,
    ourBasePrice: opts.ours && opts.ours.prices && opts.ours.prices.weekday != null ? opts.ours.prices.weekday : HAEMIL.basePriceDlx,
    ourListing: opts.ours || null,
    stats,
    meta: opts.meta || null,
    sourceName: COLLECTOR.sourceName,
  };
}

module.exports = {
  HAEMIL,
  COLLECTOR,
  MODES,
  planDateBuckets,
  kstYmd,
  buildSearchUrl,
  parseSearchPayload,
  mapItemToRecord,
  parseRemainCount,
  collectBucket,
  pickCompetitors,
  normalizeName,
  toCompetitor,
  haversineKm,
  withDistance,
  diffVsHaemil,
  enrichCompetitors,
  modeStats,
  competitorSummary,
  isLegacySample,
  collectCompetitors,
  refreshCompetitors,
};
