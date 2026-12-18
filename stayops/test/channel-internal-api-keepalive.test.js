// StayOps — 2026-12-19 아고다·네이버 내부 API 우선 읽기/쓰기 + 킵얼라이브 개선 테스트. Run: npm test
//
// 실제 사이트는 절대 열지 않는다. 가짜 page.eval 응답(스크립트 조각을 보고 돌려주는 page)만 쓴다.
// 확인하는 것
//  ① JSON 달력 스캐너 — 필드 이름이 달라도 날짜별 판매상태·잔여·요금·판매수를 StayOps 표준 days 로 옮긴다
//  ② 응답 분류 — session_expired / captcha_required / bot_challenge / endpoint_missing 구분
//  ③ 직접 API 템플릿 치환 — 배열·불리언 타입을 살리고, 없으면 null
//  ④ 아고다·네이버가 캡처한 JSON(내부 API 응답)을 먼저 읽고, 없으면 DOM 스크래핑으로 폴백한다
//  ⑤ 설정된 update 템플릿이 있으면 클릭 없이 내부 API 로 쓰고, 재조회로 확인한다
//  ⑥ 네이버 캡차·아고다 401 같은 차단은 정확한 코드로 멈춘다
//  ⑦ 킵얼라이브: 기본 40분, 쓰기 대기 중 비켜 줌, 최근 실패 안 반복, 채널별 health
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const internalApi = require('../lib/channels/executor/internal-api');
const sites = require('../lib/channels/executor/sites');
const keepalive = require('../lib/channels/keepalive');

// ---- ① JSON 달력 스캐너 ------------------------------------------------------
const AGODA_SPEC = { defaultType: 'mini', defaultName: '미니룸', roomType: (n) => (/mini|미니/i.test(String(n || '')) ? 'mini' : null) };
const NAVER_SPEC = { defaultType: 'deluxe', defaultName: '디럭스', roomType: () => 'deluxe' };

const AGODA_JSON = {
  result: {
    properties: [{
      propertyId: 84905909,
      availability: [
        { date: '2026-12-13', roomName: 'Mini Room', status: 'CLOSED', availability: 0, sellInclusiveRate: 'KRW 50,000' },
        { date: '2026-12-14', roomName: 'Mini Room', open: true, remaining: 1, sellInclusiveRate: 45000 },
      ],
    }],
  },
};

test('내부 API 스캐너: 아고다 JSON 응답에서 날짜별 판매상태·잔여·요금을 읽는다', () => {
  const found = internalApi.extractFromEntries(
    [{ url: 'https://portal.agoda.com/api/ari/calendar?month=2026-12', method: 'GET', status: 200, json: AGODA_JSON }],
    { month: '2026-12', spec: AGODA_SPEC },
  );
  assert.equal(found.count, 2);
  const d13 = found.days['2026-12-13'].products[0];
  assert.equal(d13.type, 'mini', 'Mini Room → mini');
  assert.equal(d13.open, false, 'CLOSED → open:false');
  assert.equal(d13.remaining, 0);
  assert.equal(d13.price, 50000, 'KRW 50,000 → 50000');
  const d14 = found.days['2026-12-14'].products[0];
  assert.equal(d14.open, true);
  assert.equal(d14.remaining, 1);
  assert.equal(d14.price, 45000);
  assert.deepEqual(found.endpoints, ['https://portal.agoda.com/api/ari/calendar?month=2026-12']);
});

test('내부 API 스캐너: 날짜 키 맵·숫자 8자리 날짜·상태 문자열을 읽는다', () => {
  const keyed = {
    '2026-12-15': { status: 'SOLD_OUT', remaining: 0 },
    '2026-12-16': { status: 'OPEN', stock: 2, rate: '52,000원' },
  };
  const days = internalApi.scanJsonForDays(keyed, { month: '2026-12', spec: AGODA_SPEC });
  assert.equal(days['2026-12-15'].products[0].open, false);
  assert.equal(days['2026-12-16'].products[0].open, true);
  assert.equal(days['2026-12-16'].products[0].remaining, 2);
  assert.equal(days['2026-12-16'].products[0].price, 52000);

  const naverJson = { data: { calendar: { days: [
    { date: '20261213', rooms: [{ roomName: '디럭스', sellStatus: 'OPEN', stock: 5, price: 90000 }] },
    { date: '2026-12-14', rooms: [{ roomName: '디럭스', sellStatus: 'CLOSED', stock: 0 }] },
  ] } } };
  const n = internalApi.extractFromEntries([{ url: 'https://partner.booking.naver.com/api/calendar', status: 200, json: naverJson }], { month: '2026-12', spec: NAVER_SPEC });
  assert.equal(n.count, 2);
  assert.equal(n.days['2026-12-13'].products[0].type, 'deluxe');
  assert.equal(n.days['2026-12-13'].products[0].open, true);
  assert.equal(n.days['2026-12-13'].products[0].remaining, 5);
  assert.equal(n.days['2026-12-14'].products[0].open, false);
});

test('내부 API 스캐너: 같은 날짜·타입의 여러 응답(요금제 등)은 한 상품으로 합치고, 날짜 아닌 JSON 은 0건이다', () => {
  const entries = [
    { url: 'https://x/a', status: 200, json: { days: [{ date: '2026-12-13', roomName: '디럭스', status: 'OPEN', remaining: 2 }] } },
    { url: 'https://x/b', status: 200, json: { days: [{ date: '2026-12-13', roomName: '디럭스', price: 88000 }] } },
  ];
  const found = internalApi.extractFromEntries(entries, { month: '2026-12', spec: NAVER_SPEC });
  assert.equal(found.days['2026-12-13'].products.length, 1, '타입당 상품 1개로 합침');
  const p = found.days['2026-12-13'].products[0];
  assert.equal(p.open, true);
  assert.equal(p.remaining, 2);
  assert.equal(p.price, 88000);

  // 날짜가 아닌 응답·긴 숫자 ID(84905909)는 날짜로 보지 않는다.
  const noise = internalApi.extractFromEntries([
    { url: 'https://x/noise', status: 200, json: { propertyId: 84905909, user: { id: '20261201', name: '홍길동' }, ok: true } },
    { url: 'https://x/error', status: 401, json: { days: [{ date: '2026-12-13', remaining: 1 }] } },
  ], { month: '2026-12', spec: AGODA_SPEC });
  assert.equal(noise.count, 0);
  // 다른 달 데이터는 버린다
  const other = internalApi.extractFromEntries([{ url: 'https://x/a', status: 200, json: AGODA_JSON }], { month: '2027-01', spec: AGODA_SPEC });
  assert.equal(other.count, 0);
});

// ---- ② 응답 분류 -------------------------------------------------------------
test('응답 분류: 401·로그인 리다이렉트 → session_expired, 캡차·봇차단·없는 주소를 구분한다', () => {
  const cls = (res, opts) => internalApi.classifyApiResult(res, opts);
  assert.equal(cls({ networkOk: true, status: 401, url: 'https://portal.agoda.com/api/x', json: null }).code, 'session_expired');
  assert.equal(cls({ networkOk: true, status: 200, url: 'https://portal.agoda.com/login?next=/ari', json: {} }).code, 'session_expired');
  assert.equal(cls({ networkOk: true, status: 200, url: 'https://x/api', json: null, text: '자동입력 방지 문자를 입력해 주세요' }).code, 'captcha_required');
  assert.equal(cls({ networkOk: true, status: 200, url: 'https://x/api', json: null, text: 'Performing security verification' }).code, 'bot_challenge');
  assert.equal(cls({ networkOk: true, status: 404, url: 'https://x/api', json: null }).code, 'endpoint_missing');
  assert.equal(cls({ networkOk: false, status: 0, url: 'https://x/api', error: 'timeout' }).code, 'api_unavailable');
  assert.equal(cls({ networkOk: true, status: 200, url: 'https://x/api', json: { ok: true } }).ok, true);
  assert.equal(internalApi.isBlockingCode('session_expired'), true);
  assert.equal(internalApi.isBlockingCode('endpoint_missing'), false, '없는 주소는 DOM 폴백 대상');
});

// ---- ③ 템플릿 치환 -----------------------------------------------------------
test('직접 API 템플릿: {{dates}} 같은 자리표시자는 타입을 살리고, 문자열 안에서는 글자로 치환된다', () => {
  const tpl = {
    url: 'https://portal.agoda.com/api/{{propertyId}}/ari',
    method: 'PUT',
    headers: { 'x-csrf': 'abc' },
    body: {
      dates: '{{dates}}', date: '{{date}}', open: '{{open}}', closed: '{{closed}}',
      allotment: '{{allotment}}', price: '{{price}}', note: 'room {{roomId}} on {{date}}',
    },
  };
  const req = internalApi.buildRequest(tpl, {
    propertyId: '84905909', dates: ['2026-12-13', '2026-12-14'], date: '2026-12-13',
    open: true, closed: false, allotment: 1, price: null, roomId: '1322064232',
  });
  assert.equal(req.url, 'https://portal.agoda.com/api/84905909/ari');
  assert.equal(req.method, 'PUT');
  assert.equal(req.headers['content-type'], 'application/json');
  const body = JSON.parse(req.body);
  assert.deepEqual(body.dates, ['2026-12-13', '2026-12-14'], '배열 타입 유지');
  assert.equal(body.open, true, '불리언 타입 유지');
  assert.equal(body.closed, false);
  assert.equal(body.allotment, 1);
  assert.equal(body.price, null, '값이 없으면 null');
  assert.equal(body.note, 'room 1322064232 on 2026-12-13', '문자열 안 자리표시자');
  assert.equal(internalApi.monthEnd('2026-12'), '2026-12-31');
  assert.equal(internalApi.monthEnd('2028-02'), '2028-02-29');
});

test('ensureCapture: 새 문서 주입 스크립트는 한 번만 심고, 캡처가 없으면(null) 빈 목록으로 다룬다', async () => {
  const sent = [];
  const page = { send: async (m, p) => { sent.push([m, p]); }, eval: async () => null };
  await internalApi.ensureCapture(page);
  await internalApi.ensureCapture(page);
  assert.equal(sent.filter((x) => x[0] === 'Page.addScriptToEvaluateOnNewDocument').length, 1);
  assert.ok(sent[0][1].source.length > 100);
  assert.deepEqual(await internalApi.readCapture(page), []);
});

// ---- 가짜 페이지(스크립트 조각으로 응답을 고른다) ------------------------------
function makePage({ loggedIn = true, month = '2026-12', capture = [], apiFetchResult = null, scrape = null, onLoginState = false, loginState = null } = {}) {
  const calls = [];
  const page = {
    calls,
    state: { current: 'https://example.test/' },
    url: async () => page.state.current,
    goto: async (u) => { calls.push(['goto', u]); page.state.current = u; return u; },
    waitFor: async () => true,
    screenshot: async () => null,
    eval: async (expr) => {
      const s = String(expr);
      calls.push(['eval', s]);
      // 아고다 isLoggedIn(LOGIN_CHECK) — input[type="password"] 를 읽는다
      if (s.includes('venue') && s.includes('input[type="password"]')) {
        return loggedIn
          ? { url: page.state.current, hasPw: false, onLogin: false, venue: true }
          : { url: 'https://example.test/login', hasPw: true, onLogin: true, venue: false };
      }
      // 아고다 달력 월 표시(MONTH_SHOWN)
      if (/January/.test(s)) return month;
      // 네이버 파트너 isLoggedIn(LOGIN_CHECK)
      if (s.includes('venue')) {
        return loggedIn
          ? { url: page.state.current, hasPw: false, onLogin: false, venue: true }
          : { url: 'https://example.test/login', hasPw: true, onLogin: true, venue: false };
      }
      // 네이버 onLoginPage
      if (s.includes('nidlogin') && s.includes('hasPw')) return { url: page.state.current, onLogin: onLoginState, hasPw: onLoginState };
      // 캡처 읽기(READ_CAPTURE)
      if (s.includes('window.__stayopsApi') && s.includes('a.log.slice')) return typeof capture === 'function' ? capture() : capture;
      // 페이지 안 fetch(apiFetch)
      if (s.includes('new AbortController')) return typeof apiFetchResult === 'function' ? apiFetchResult(page) : apiFetchResult;
      // 아고다 DOM 스크래퍼
      if (s.includes('leafLines')) return scrape || { url: page.state.current, title: 'ARI Calendar', cells: [] };
      // 네이버 공개 달력 스크래퍼
      if (s.includes('soldOut')) return scrape || { url: page.state.current, days: [] };
      // guards.readLoginState — 캡차·2단계 판별용
      if (s.includes('challengeStage') || s.includes('challengeFrame')) {
        return loginState || { text: '네이버 예약', url: page.state.current, hasPassword: false, hasOtpInput: false, hasEntryButton: true, challengeStage: false, challengeFrame: false };
      }
      return null;
    },
  };
  return page;
}
const evalTexts = (page) => page.calls.filter((c) => c[0] === 'eval').map((c) => c[1]);
// apiFetch 평가 스크립트 안의 payload(JSON 문자열) 를 꺼내 객체로 돌려준다.
function payloadOf(script) {
  const m = /const payload = (.*);\n/.exec(script);
  if (!m) return null;
  const literal = JSON.parse(m[1]);
  return literal == null ? null : JSON.parse(literal);
}

// ---- ④ 아고다: 캡처 우선 + DOM 폴백 -----------------------------------------
test('아고다 읽기: 달력이 불러온 JSON 응답이 있으면 DOM 을 긁지 않고 internal-api 로 읽는다', async () => {
  const capture = [{ url: 'https://portal.agoda.com/api/ari/calendar?month=2026-12', method: 'GET', status: 200, json: AGODA_JSON }];
  const page = makePage({ capture });
  const r = await sites.byId('agoda').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.source, 'internal-api');
  assert.equal(r.via, 'internal-api');
  assert.equal(r.endpoint, 'https://portal.agoda.com/api/ari/calendar?month=2026-12');
  assert.equal(r.days['2026-12-13'].products[0].open, false);
  assert.equal(r.days['2026-12-14'].products[0].remaining, 1);
  assert.ok(!evalTexts(page).some((s) => s.includes('leafLines')), '캡처로 읽었으니 DOM 스크래퍼를 부르지 않는다');
});

test('아고다 읽기: 캡처가 비어 있으면 지금처럼 DOM 스크래핑으로 폴백한다(source:executor)', async () => {
  const page = makePage({
    capture: [],
    scrape: {
      url: 'https://portal.agoda.com/mldc/en-us/app/ari/calendar/84905909', title: 'ARI Calendar',
      cells: [{ date: '2026-12-13', lines: ['Mini Room', 'Closed', 'KRW 50,000'] }],
    },
  });
  const r = await sites.byId('agoda').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.source, 'executor');
  assert.equal(r.days['2026-12-13'].products[0].price, 50000);
  assert.ok(evalTexts(page).some((s) => s.includes('leafLines')), '폴백으로 DOM 스크래퍼를 부른다');
});

test('아고다 읽기: 설정된 read API 가 401/로그인 리다이렉트를 주면 session_expired 로 멈춘다', async () => {
  const page = makePage({
    capture: [],
    apiFetchResult: { networkOk: true, status: 401, url: 'https://portal.agoda.com/login', redirected: true, contentType: 'application/json', json: null, text: '' },
  });
  const api = { read: { url: 'https://portal.agoda.com/api/ari/calendar?month={{month}}', method: 'GET' } };
  const r = await sites.byId('agoda').readMonth(page, { month: '2026-12', api });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'session_expired');
  assert.ok(!evalTexts(page).some((s) => s.includes('leafLines')), '세션 만료면 DOM 폴백 없이 멈춘다');
});

// ---- ⑤ 아고다: update 템플릿으로 클릭 없이 쓰고 재조회로 확인 -------------------
test('아고다 쓰기: update 템플릿이 있으면 내부 API(PUT)로 반영하고, 갱신된 캡처로 재조회해 applied:true', async () => {
  const captureRef = { entries: [] };
  const page = makePage({
    capture: () => captureRef.entries,
    apiFetchResult: () => {
      captureRef.entries = [{
        url: 'https://portal.agoda.com/api/ari/calendar?month=2026-12', status: 200,
        json: { days: [
          { date: '2026-12-13', roomName: 'Mini Room', status: 'OPEN', remaining: 1, sellInclusiveRate: 45000 },
          { date: '2026-12-14', roomName: 'Mini Room', status: 'OPEN', remaining: 1, sellInclusiveRate: 45000 },
        ] },
      }];
      return { networkOk: true, status: 200, url: 'https://portal.agoda.com/api/ari/update', json: { ok: true } };
    },
  });
  const api = {
    update: {
      url: 'https://portal.agoda.com/api/{{propertyId}}/ari', method: 'PUT', batch: true,
      body: { dates: '{{dates}}', date: '{{date}}', open: '{{open}}', closed: '{{closed}}', allotment: '{{allotment}}', price: '{{price}}' },
    },
  };
  const rules = { mini: { open: true, allotment: 1, price: 45000 } };
  const r = await sites.byId('agoda').apply(page, { dates: ['2026-12-13', '2026-12-14'], rules, allowWrite: true, month: '2026-12', api });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.applied, true, JSON.stringify(r.evidence && r.evidence.verification));
  assert.equal(r.evidence.steps.via, 'internal-api');
  assert.equal(r.evidence.steps.method, 'PUT');
  assert.equal(r.evidence.steps.calls.length, 1, 'batch:true → 한 번에');
  assert.equal(r.evidence.steps.calls[0].ok, true);
  const fetchEval = evalTexts(page).find((s) => s.includes('new AbortController'));
  assert.ok(fetchEval, '페이지 안 fetch 를 썼다');
  const sent = payloadOf(fetchEval);
  assert.ok(sent, 'fetch 본문이 있다');
  assert.deepEqual(sent.dates, ['2026-12-13', '2026-12-14'], '날짜 배열이 치환된다');
  assert.equal(sent.open, true);
  assert.equal(sent.closed, false);
  assert.equal(sent.allotment, 1);
  assert.equal(sent.price, 45000);
  assert.ok(fetchEval.includes('/api/84905909/ari'), 'propertyId 가 URL 에 치환된다');
  assert.ok(!evalTexts(page).some((s) => s.includes('data-date')), '클릭(날짜 선택) 경로를 타지 않는다');
});

// ---- ⑥ 네이버: 캡처 우선 + DOM 폴백 + 캡차 --------------------------------- -
const NAVER_JSON = { data: { calendar: { days: [
  { date: '2026-12-13', rooms: [{ roomName: '디럭스', sellStatus: 'OPEN', stock: 5, price: 90000 }] },
  { date: '2026-12-14', rooms: [{ roomName: '디럭스', sellStatus: 'CLOSED', stock: 0 }] },
] } } };

test('네이버 읽기: 공개 달력이 불러온 JSON 응답이 있으면 DOM 을 긁지 않고 internal-api 로 읽는다', async () => {
  const page = makePage({ capture: [{ url: 'https://booking.naver.com/api/calendar', status: 200, json: NAVER_JSON }] });
  const r = await sites.byId('naver').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.source, 'internal-api');
  assert.equal(r.days['2026-12-13'].products[0].remaining, 5);
  assert.equal(r.days['2026-12-14'].products[0].open, false);
  assert.ok(!evalTexts(page).some((s) => s.includes('soldOut')), 'DOM 스크래퍼를 부르지 않는다');
});

test('네이버 읽기: 캡처가 비어 있으면 공개 달력 DOM 스크래핑으로 폴백한다(source:public-page)', async () => {
  const page = makePage({
    capture: [],
    scrape: { url: 'https://booking.naver.com/booking/5/bizes/878582/items/4979160', days: [{ text: '12.13(일) 5매', day: 13, soldOut: false, stock: '5' }] },
  });
  const r = await sites.byId('naver').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.source, 'public-page');
  assert.equal(r.days['2026-12-13'].products[0].remaining, 5);
});

test('네이버 읽기: 스크래핑도 비었고 화면이 캡차면 ui_changed 가 아니라 captcha_required 로 멈춘다', async () => {
  const page = makePage({
    capture: [],
    scrape: { url: 'https://booking.naver.com/booking/5/bizes/878582/items/4979160', days: [] },
    loginState: { text: '자동입력 방지 문자를 입력해 주세요', url: 'https://booking.naver.com/...', hasPassword: true, hasOtpInput: false, hasEntryButton: true, challengeStage: false, challengeFrame: false },
  });
  const r = await sites.byId('naver').readMonth(page, { month: '2026-12' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'captcha_required');
  assert.match(r.error, /캡차/);
});

// ---- ⑦ 네이버: update 템플릿으로 클릭 없이 쓰고 재조회로 확인 -------------------
test('네이버 쓰기: update 템플릿이 있으면 내부 API 로 재고 0(마감)을 반영하고, 갱신된 캡처로 재조회해 applied:true', async () => {
  const captureRef = { entries: [] };
  const page = makePage({
    capture: () => captureRef.entries,
    apiFetchResult: () => {
      captureRef.entries = [{
        url: 'https://booking.naver.com/api/calendar', status: 200,
        json: { days: [{ date: '2026-12-13', roomName: '디럭스', sellStatus: 'CLOSED', stock: 0 }] },
      }];
      return { networkOk: true, status: 200, url: 'https://partner.booking.naver.com/api/stock', json: { ok: true } };
    },
  });
  const api = {
    update: {
      url: 'https://partner.booking.naver.com/bizes/{{bizes}}/items/{{itemId}}/stock', method: 'POST',
      body: { dates: '{{dates}}', open: '{{open}}', stock: '{{stock}}', bizes: '{{bizes}}' },
    },
  };
  const r = await sites.byId('naver').apply(page, { dates: ['2026-12-13'], rules: { deluxe: { open: false } }, allowWrite: true, month: '2026-12', api });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.applied, true, JSON.stringify(r.evidence && r.evidence.verification));
  assert.equal(r.evidence.steps.via, 'internal-api');
  assert.equal(r.evidence.steps.stock, 0);
  assert.equal(r.evidence.live.source, 'internal-api');
  const fetchEval = evalTexts(page).find((s) => s.includes('new AbortController'));
  assert.ok(fetchEval, '페이지 안 fetch 를 썼다');
  const sent = payloadOf(fetchEval);
  assert.ok(sent, 'fetch 본문이 있다');
  assert.deepEqual(sent.dates, ['2026-12-13']);
  assert.equal(sent.open, false);
  assert.equal(sent.stock, 0, '재고 0(마감)이 치환된다');
  assert.equal(sent.bizes, '878582');
  assert.ok(fetchEval.includes('/bizes/878582/items/4979160/stock'), 'bizes·itemId 가 치환된다');
  assert.ok(!evalTexts(page).some((s) => s.includes('data-date')), '클릭(재고수정 창) 경로를 타지 않는다');
});

// ---- ⑧ 킵얼라이브 개선 -------------------------------------------------------
test('킵얼라이브: 기본 주기 40분 · 쓰기 대기 중 비켜 줌(write_queued) · 최근 실패는 연달아 깨우지 않는다', () => {
  assert.equal(keepalive.DEFAULT_INTERVAL_MS, 40 * 60 * 1000, '기본 주기 40분(30~45분 대역)');
  const now = Date.parse('2026-12-19T09:00:00Z');
  const healthy = { at: '2026-12-19T07:00:00Z', session: { ok: true, at: '2026-12-19T07:00:00Z' } };

  // close/open(bulk-apply 포함) 같은 쓰기 작업이 대기 중이면 유지 작업을 넣지 않는다.
  const wq = keepalive.decide({ channel: 'agoda', now, entry: healthy, session: { hasSession: true }, status: 'live', pendingJobs: 0, pendingWriteJobs: 1 });
  assert.equal(wq.run, false);
  assert.equal(wq.reason, 'write_queued');
  assert.equal(wq.state, 'write_queued');

  const due = keepalive.decide({ channel: 'agoda', now, entry: healthy, session: { hasSession: true }, status: 'live' });
  assert.equal(due.run, true);
  assert.equal(due.state, 'due');
  assert.ok(due.nextAt, '다음 확인 시각을 남긴다');

  const fresh = keepalive.decide({
    channel: 'agoda', now, entry: { at: new Date(now - 5 * 60000).toISOString(), session: { ok: true } },
    session: { hasSession: true }, status: 'live', intervalMs: 40 * 60000, freshMs: 26 * 60000,
  });
  assert.equal(fresh.reason, 'fresh');
  assert.ok(fresh.nextAt, 'fresh 도 다음 예정 시각을 남긴다');

  // 인증·보안 차단이 아닌 최근 실패 — 같은 주기 안에서는 다시 깨우지 않는다.
  const recentErr = keepalive.decide({
    channel: 'naver', now,
    entry: { at: '2026-12-19T05:00:00Z', errorAt: new Date(now - 3 * 60000).toISOString(), session: { ok: true }, error: '화면 구조 변경' },
    session: { hasSession: true }, status: 'live', errorCode: 'ui_changed',
  });
  assert.equal(recentErr.run, false);
  assert.equal(recentErr.reason, 'recent_error');
  assert.equal(recentErr.state, 'error');

  // 차단 코드는 recent_error 보다 먼저 — 절대 자동 재시도하지 않는다.
  const blocked = keepalive.decide({
    channel: 'naver', now,
    entry: { errorAt: new Date(now - 60000).toISOString(), session: { ok: false, code: 'captcha_required' } },
    session: { hasSession: false, code: 'captcha_required' }, status: 'error', errorCode: 'captcha_required',
  });
  assert.equal(blocked.run, false);
  assert.equal(blocked.reason, 'blocked');
  assert.equal(blocked.code, 'captcha_required');

  // 로그인 세션 만료는 사람이 다시 로그인해야 풀린다 — 현황이 아직 live 로 보여도 반복해서 깨우지 않는다.
  const expired = keepalive.decide({
    channel: 'agoda', now,
    entry: { at: new Date(now - 5 * 60000).toISOString(), errorAt: new Date(now - 60000).toISOString(), session: { ok: false, at: new Date(now - 60000).toISOString(), code: 'session_expired' } },
    session: { hasSession: false, code: 'session_expired' }, status: 'live', errorCode: 'session_expired',
  });
  assert.equal(expired.run, false);
  assert.equal(expired.reason, 'session_expired');
  assert.equal(expired.state, 'session_expired');
});

test('킵얼라이브 healthOf: 채널별 상태 개수와 전송 경로(집 PC 크롬/로컬 크롬)를 묶는다', () => {
  const now = Date.parse('2026-12-19T09:00:00Z');
  const decisions = [
    { channel: 'yeogi', run: true, reason: 'keepalive', state: 'due', code: null, nextAt: new Date(now).toISOString() },
    { channel: 'nol', run: false, reason: 'blocked', state: 'blocked', code: 'bot_challenge' },
    { channel: 'agoda', run: false, reason: 'write_queued', state: 'write_queued', code: null },
  ];
  const h = keepalive.healthOf(decisions, { now, intervalMs: 40 * 60000, freshMs: 1600000, homeAgentConnected: true });
  assert.equal(h.cadenceMinutes, 40);
  assert.equal(h.transport, 'home-agent');
  assert.equal(h.homeAgentConnected, true);
  assert.equal(h.counts.due, 1);
  assert.equal(h.counts.blocked, 1);
  assert.equal(h.counts.write_queued, 1);
  assert.equal(h.channels.find((c) => c.channel === 'nol').code, 'bot_challenge');
  assert.equal(keepalive.healthOf(decisions, { homeAgentConnected: false }).transport, 'local-executor');
  assert.equal(keepalive.healthOf(decisions).transport, null, '연결 여부를 모르면 추측하지 않는다');
});
