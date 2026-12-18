// StayOps — 네이버 스마트플레이스(예약) 실행 어댑터.
//
// 확인한 화면(2026-12-12, 해밀스테이 bizes 878582):
//   파트너센터  https://partner.booking.naver.com/bizes/878582
//     예약 탭 → 예약상품 → 상품(디럭스) → 일정/가격(가격수정·재고수정) · 일정설정(휴무일·임시 일정)
//   공개 예약   https://booking.naver.com/booking/5/bizes/878582/items/4979160
//     날짜별로 '오늘 마감' / '준비된 수량이 모두 매진되었습니다' / '5매' 가 보인다.
//
// 공개 도움말로 확인한 경로(네이버 스마트플레이스 사업주 고객센터, 2026-12):
//   - 예약상품 > 상품 선택 > 일정/가격 > [가격수정]·[재고수정] — 설정 즉시 적용.
//   - 일정설정 > 휴무일 — 그 날짜는 예약 불가(마감)로 최우선 적용.
//   - 숙박형은 일별 재고가 0이면 공개 달력에 '마감/매진'으로 보인다.
//   → StayOps 는 **재고 0 = 마감, 재고 N = 판매** 로 다룬다(한 가지 경로로 열기·닫기·객실 수를 모두 처리).
//   화면의 실제 입력칸(DOM)은 로그인 뒤에만 보여서, 아래 실행은 후보 셀렉터를 차례로 시도하고
//   끝까지 못 찾으면 화면 글자를 evidence 로 남기고 멈춘다.
//
// 읽기는 **공개 예약 페이지**로도 가능하다(로그인 없이 볼 수 있는 값). 그래서 쓰기 뒤 확인(재조회)도
// 공개 페이지로 한 번 더 본다 — 파트너센터 화면이 낯설어도 실제 손님 화면이 바뀌었는지 알 수 있다.
//
// 2026-12-19 — '자체 CMS 방식' 내부 API 우선(lib/channels/executor/internal-api.js):
//   ① 공개 달력·파트너센터가 스스로 불러온 JSON 응답을 캡처해 날짜별 재고·판매상태를 읽는다(source:'internal-api').
//   ② data/channels/naver-api.json(또는 STAYOPS_NAVER_API) 에 read/update 템플릿이 있으면
//      로그인된 크롬 안 fetch(쿠키 포함)로 직접 부른다. 쓰기 템플릿이 없으면 기존 DOM 클릭 경로 그대로.
//   ③ 캡차·2단계·로그인 화면은 captcha_required / otp_required / session_expired 로 구분해 멈춘다
//      (2026-12-19 Oracle IP 에서 네이버 영수증 캡차가 본 캡처 사례 포함).
//   ④ API·캡처에서 못 읽으면 지금까지의 공개 달력 DOM 스크래핑으로 안전하게 폴백한다.
'use strict';
const parsers = require('../parsers');
const helpers = require('./helpers');
const guards = require('../guards');
const internalApi = require('../internal-api');

const BIZ = '878582';
const ITEM = '4979160';
const LOGIN_URL = 'https://nid.naver.com/nidlogin.login';
const PARTNER_URL = `https://partner.booking.naver.com/bizes/${BIZ}`;
const PUBLIC_URL = `https://booking.naver.com/booking/5/bizes/${BIZ}/items/${ITEM}`;
const CAPABILITIES = { read: true, open: 'beta', close: 'beta', price: 'beta', allotment: 'beta', dayuse: false, multiDate: 'beta' };

// 내부 JSON → StayOps 상품 매핑(해밀스테이는 네이버 예약 상품이 디럭스 1개).
const API_SPEC = {
  channel: 'naver',
  defaultType: 'deluxe',
  defaultName: '디럭스',
  roomType: (name) => (/deluxe|디럭스|standard|스탠다드|twin|트윈|double|더블|room|객실/i.test(String(name || '')) ? 'deluxe' : null),
};
const API_EXCLUDE = /(login|nid\.naver|nidlogin|oauth|analytics|tracking|telemetry|beacon|metrics|receipt)/i;
const API_LOGIN_URL_RE = /(nid\.naver\.com|nidlogin|login|signin)/i;

// ---- 내부 API 우선 읽기 ------------------------------------------------------
async function readViaApi(page, { month, apiConfig } = {}) {
  const tpl = apiConfig && apiConfig.read;
  if (tpl && tpl.url) {
    const vars = {
      channel: 'naver', month, date: `${month}-01`, from: `${month}-01`, to: internalApi.monthEnd(month),
      bizes: BIZ, itemId: ITEM,
    };
    const r = await internalApi.callTemplate(page, tpl, vars, { siteName: '네이버', loginUrlRe: API_LOGIN_URL_RE });
    if (!r.ok) {
      if (internalApi.isBlockingCode(r.code)) return { ok: false, code: r.code, error: r.reason, via: 'internal-api' };
    } else {
      const data = internalApi.calendarFromApiResult(r, { month, spec: API_SPEC });
      if (data.count > 0) return { ok: true, days: data.days, url: r.url, via: 'internal-api', endpoint: r.url };
    }
  }
  const entries = await internalApi.readCapture(page);
  const found = internalApi.extractFromEntries(entries, { month, spec: API_SPEC, excludeRe: API_EXCLUDE });
  if (found.count > 0) return { ok: true, days: found.days, url: null, via: 'internal-api', endpoint: found.endpoints[0] || null };
  return { ok: false, code: 'no_api_data' };
}

// API 템플릿에 넣을 값 — 날짜/재고(0=마감)/상태.
function apiVars({ dates, date, month, rule, stock } = {}) {
  const list = Array.isArray(dates) ? dates.slice().sort() : [date];
  const open = rule && rule.open != null ? rule.open === true : null;
  const count = stock != null ? Number(stock) : (rule && rule.allotment != null ? Number(rule.allotment) : (open === false ? 0 : 1));
  return {
    channel: 'naver', month: month || null,
    date: date || list[0], dates: list, from: list[0], to: list[list.length - 1],
    open, closed: open == null ? null : !open,
    stock: count, remaining: count, allotment: count,
    price: rule && rule.price != null ? Number(rule.price) : null,
    bizes: BIZ, itemId: ITEM,
  };
}

// 설정된 update 템플릿으로 내부 API 쓰기. 실패하면 부르는 쪽이 DOM 경로로 폴백한다.
async function applyViaApi(page, { dates, rule, stock, apiConfig, month } = {}) {
  const tpl = apiConfig && apiConfig.update;
  const sorted = (dates || []).slice().sort();
  const perDate = tpl.perDate === true || (sorted.length > 1 && tpl.batch !== true);
  const groups = perDate ? sorted.map((d) => [d]) : [sorted];
  const steps = { via: 'internal-api', endpoint: tpl.url, method: String(tpl.method || 'POST').toUpperCase(), perDate, calls: [] };
  for (const group of groups) {
    const vars = apiVars({ dates: group, date: group[0], month, rule, stock });
    const r = await internalApi.callTemplate(page, tpl, vars, { siteName: '네이버', loginUrlRe: API_LOGIN_URL_RE });
    steps.calls.push({ date: group[0], dates: group.length > 1 ? group : undefined, ok: Boolean(r.ok), status: r.status == null ? null : r.status });
    if (!r.ok) return { ok: false, code: r.code, error: r.reason || '네이버 내부 API 적용에 실패했습니다.', steps };
  }
  return { ok: true, steps };
}

const SCRAPE_PUBLIC = `(() => {
  const days = [];
  const seen = new Set();
  const nodes = [...document.querySelectorAll('button,li,td,div')].filter((el) => {
    const t = el.innerText || '';
    return __s.isVisible(el) && /(마감|매진|[0-9]+[ \t]*매|예약 가능)/.test(t) && t.length < 140;
  });
  for (const el of nodes) {
    const t = __s.textOf(el);
    const key = t.slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    // '12.13(일) 5매' 처럼 월.일 표기가 있으면 뒤 숫자(일)를 쓴다.
    const md = /([0-9]{1,2})[.]([0-9]{1,2})/.exec(t);
    const m = md || /([0-9]{1,2})[ \t]*일/.exec(t) || /^([0-9]{1,2})(?![0-9])/.exec(t);
    days.push({ text: t, day: m ? Number(m[2] || m[1]) : null, soldOut: /마감|매진|판매[ \t]*종료/.test(t), stock: (/([0-9]+)[ \t]*매/.exec(t) || [])[1] || null });
  }
  return { url: location.href, days };
})()`;

const LOGIN_CHECK = `(() => {
  const t = (document.body ? document.body.innerText : '') || '';
  return { url: location.href, hasPw: !!document.querySelector('input[type="password"]'), onLogin: /nid\\.naver|nidlogin|login/i.test(location.href), venue: t.includes('예약') && (t.includes('해밀') || t.includes('예약상품')) };
})()`;

async function isLoggedIn(page) {
  const r = await page.eval(LOGIN_CHECK);
  if (!r || r.onLogin) return { ok: false, reason: '네이버 로그인 화면입니다(세션 만료).' };
  if (!r.venue) return { ok: false, reason: '네이버 파트너센터 업체 화면이 확인되지 않습니다.' };
  return { ok: true, url: r.url };
}

// 지금 화면이 네이버 로그인(nid.naver.com)인가 — 공개 달력이 로그인으로 리다이렉트되는 경우를 잡는다.
async function onLoginPage(page) {
  try {
    const r = await page.eval(`(() => ({
      url: location.href,
      onLogin: location.href.indexOf('nid.naver.com') >= 0 || location.href.indexOf('nidlogin') >= 0,
      hasPw: !!document.querySelector('input[type="password"]'),
    }))()`);
    return Boolean(r && (r.onLogin || r.hasPw));
  } catch (_) {
    return false;
  }
}

// 네이버 로그인 — 저장된 아이디/비밀번호가 있으면 **실제로 로그인해 본다**(2026-12-12 금콩 요청 #4).
//   예전에는 '기기 인증이 붙을 수 있다'는 이유로 자동 로그인을 아예 켜지 않아,
//   공개 달력이 nid.naver.com 으로 넘어가면 ui_changed 로만 끝났다.
//   기기 인증·2단계 인증·캡차·잠금은 풀지 않고 guards 로 **이유를 구분해** 멈춘다.
async function login(page, { loginId, password } = {}) {
  if (!page || typeof page.eval !== 'function') {
    return {
      ok: false, code: 'manual_login_required',
      reason: '네이버는 기기 인증/2단계 인증·캡차가 붙을 수 있어 실행기 화면에서 직접 로그인해야 합니다.',
      hint: '실행기 PC에서 partner.booking.naver.com 에 한 번 직접 로그인하면(새 기기 알림 확인 포함) 세션이 유지됩니다.',
    };
  }
  if (!loginId || !password) {
    return {
      ok: false, code: 'manual_login_required',
      reason: '네이버 아이디·비밀번호가 설정되어 있지 않습니다(기기 인증/2단계 인증이 필요할 수 있음).',
      hint: 'StayOps 설정 → 예약처 계정에 네이버 아이디/비밀번호를 넣으면 실행기가 다시 로그인을 시도합니다.',
    };
  }
  await page.goto(LOGIN_URL, { settleMs: 2000 });
  const pre = guards.classifyLoginPage(await guards.readLoginState(page), '네이버');
  if (pre.code === 'captcha_required' || pre.code === 'otp_required' || pre.code === 'account_locked' || pre.code === 'bot_challenge') {
    return { ok: false, code: pre.code, reason: pre.error, hint: pre.hint };
  }
  const filled = await helpers.fillLogin(page, { loginId, password });
  if (!filled.ok) return { ok: false, code: filled.code, reason: filled.reason, detail: filled.inputs || null };
  // 폼 제출 — 네이버는 로그인 버튼이 button#loginBtn_row(type=button) + JS 핸들러라서
  // 페이지 스크립트 합성 클릭(dispatchEvent)으로는 제출되지 않았다(2026-12-12 실서버).
  // 실제 CDP 마우스 클릭 → #pw Enter → btn.click()/requestSubmit() 순서로 확실히 제출한다.
  const submit = await helpers.submitLoginForm(page, { passwordSelector: '#pw' });
  try {
    // 로그인 화면(nid.naver.com)을 벗어나면 성공 후보 — 실제 업체 화면 여부는 부르는 쪽이 확인한다.
    await page.waitFor("location.href.indexOf('nid.naver.com') === -1 && location.href.indexOf('nidlogin') === -1", { timeoutMs: 25000, label: '네이버 로그인 완료' });
  } catch (_) {
    // 실패 증거는 세 가지뿐: 어떤 버튼을 눌렀는지 · 클릭 후 URL · 오류 요소 글자.
    // (페이지 본문 전체를 덤프하지 않는다 — 2026-12-12 금콩 요청 #2)
    const state = await helpers.loginSubmitState(page);
    const evidence = {
      clicked: submit.clicked || null,
      afterUrl: state.url || submit.afterUrl || null,
      errorText: state.errorText || submit.errorText || null,
    };
    // 기기 인증·캡차·잠금이면 그 코드로 멈춘다(비밀번호 재시도로 계정을 잠그지 않는다).
    const why = guards.classifyLoginPage(await guards.readLoginState(page), '네이버');
    if (why.code !== 'bad_credentials' && why.code !== 'login_failed') {
      return { ok: false, code: why.code, reason: why.error, hint: why.hint, evidence };
    }
    const fallback = evidence.clicked
      ? '로그인 버튼은 눌렀지만 로그인 화면에 그대로 있습니다.'
      : '로그인 버튼을 찾지 못해 폼을 제출하지 못했습니다.';
    return {
      ok: false, code: 'login_failed',
      reason: `네이버 로그인 실패: ${evidence.errorText || fallback}`,
      hint: '아이디/비밀번호를 확인해 주세요. 새 기기 인증·보안문자가 뜨면 실행기에서 한 번 직접 로그인해 주세요.',
      evidence,
    };
  }
  return { ok: true, url: await page.url() };
}

// 공개 예약 달력 읽기 — 평소에는 로그인 없이 읽힌다.
// 2026-12-12 실서버: 데이터센터 IP·새 브라우저에서는 공개 달력도 nid.naver.com 로그인으로 넘어간다.
//  → 그때 저장된 아이디/비밀번호가 있으면 login() 으로 실제 로그인하고, 대상 페이지로 **다시** 들어가 읽는다.
//    기기 인증·캡차로 막히면 ui_changed 가 아니라 otp_required / captcha_required / bot_challenge 로 알린다.
async function readPublic(page, { month, login: creds, api } = {}) {
  const apiConfig = internalApi.resolveApiConfig('naver', { api });
  await internalApi.ensureCapture(page);
  await page.goto(PUBLIC_URL, { settleMs: 3000 });
  let loggedIn = null;
  if (await onLoginPage(page)) {
    const attempt = await login(page, creds || {});
    if (!attempt.ok) {
      return {
        ok: false,
        code: attempt.code || 'login_required',
        error: `네이버 공개 달력이 로그인 화면으로 넘어갔고 자동 로그인에 실패했습니다: ${attempt.reason || '이유 미상'}`,
        hint: attempt.hint || null,
        // 실패 증거는 clicked·afterUrl·errorText 세 가지뿐(본문 덤프 없음).
        evidence: attempt.evidence || null,
        url: await page.url(),
      };
    }
    loggedIn = true;
    await page.goto(PUBLIC_URL, { settleMs: 3000 });
    if (await onLoginPage(page)) {
      return {
        ok: false, code: 'session_expired',
        error: '네이버 로그인은 되었지만 공개 예약 달력으로 다시 들어가지 못했습니다(로그인 화면으로 되돌아감).',
        hint: '실행기에서 partner.booking.naver.com 에 직접 로그인한 뒤 다시 조회해 주세요.',
        url: await page.url(),
      };
    }
  }
  // ① 내부 API 우선 — 페이지가 불러온 JSON 응답 캡처 또는 설정된 읽기 엔드포인트.
  const viaApi = await readViaApi(page, { month, apiConfig });
  if (viaApi.ok) {
    let href = null;
    try { if (typeof page.url === 'function') href = await page.url(); } catch (_) { /* 무시 */ }
    return {
      ok: true, month, days: viaApi.days, url: href || undefined,
      source: 'internal-api', via: viaApi.via, endpoint: viaApi.endpoint || null, loggedIn,
    };
  }
  if (viaApi.code && internalApi.isBlockingCode(viaApi.code)) {
    let href = null;
    try { if (typeof page.url === 'function') href = await page.url(); } catch (_) { /* 무시 */ }
    return { ok: false, code: viaApi.code, error: viaApi.error || '네이버 로그인 세션이 만료되었습니다.', url: href };
  }

  // ② 공개 달력 DOM 스크래핑(기존 경로)
  const raw = await page.eval(SCRAPE_PUBLIC);
  const days = {};
  for (const d of (raw && raw.days) || []) {
    if (!d.day) continue;
    const date = `${month}-${String(d.day).padStart(2, '0')}`;
    if (!days[date]) days[date] = { products: [] };
    days[date].products.push({
      name: '디럭스(공개 달력)', type: 'deluxe',
      state: d.soldOut ? '마감' : '판매',
      open: !d.soldOut,
      price: null,
      remaining: d.stock != null ? parsers.toNumber(d.stock) : (d.soldOut ? 0 : null),
      sold: null,
    });
  }
  if (!Object.keys(days).length) {
    // 화면이 캡차·2단계 인증·로그인 화면이면 그 코드로 멈춘다(2026-12-19 — Oracle IP 캡차 사례).
    try {
      const state = await guards.readLoginState(page);
      const cls = guards.classifyLoginPage(state, '네이버');
      if (internalApi.isBlockingCode(cls.code)) {
        return { ok: false, code: cls.code, error: cls.error, hint: cls.hint, url: raw && raw.url };
      }
      if (state && (state.hasPassword || /nid\.naver\.com|nidlogin/i.test(String(state.url || '')))) {
        return {
          ok: false, code: 'session_expired',
          error: '네이버 로그인 화면으로 되돌아갔습니다(세션 만료).',
          hint: '실행기에서 partner.booking.naver.com 에 직접 로그인한 뒤 다시 조회해 주세요.',
          url: raw && raw.url,
        };
      }
    } catch (_) { /* 분류 실패 시 기존 ui_changed */ }
    return {
      ok: false, code: 'ui_changed',
      error: '네이버 공개 예약 달력에서 날짜별 상태를 읽지 못했습니다.',
      detail: `nodes=${(raw && raw.days && raw.days.length) || 0}`,
      url: raw && raw.url,
    };
  }
  return { ok: true, month, days, url: raw && raw.url, source: 'public-page', loggedIn };
}

async function readMonth(page, { month, login: creds, api } = {}) {
  return readPublic(page, { month, login: creds, api });
}

// ---- 쓰기(재고로 열기·닫기·객실 수) ----------------------------------------
// 파트너센터가 로그인 화면으로 넘어가면 저장된 계정으로 login() 이 한 번 시도한다
// (ensureSession 이 이미 시도하지만, 그 사이 세션이 끊긴 경우를 위해 openStockDialog 도 확인한다).

// 파트너센터에서 상품의 '재고수정' 창까지 들어간다. 한 단계라도 못 찾으면 그 이름을 그대로 알린다.
async function openStockDialog(page) {
  const steps = [];
  const guard = await isLoggedIn(page);
  if (!guard.ok) {
    // 화면이 캡차·2단계·잠금이면 그 코드를 그대로 알린다(단순 session_expired 로 뭉개지 않는다).
    try {
      const state = await guards.readLoginState(page);
      const cls = guards.classifyLoginPage(state, '네이버');
      if (internalApi.isBlockingCode(cls.code)) return { ok: false, code: cls.code, error: cls.error, hint: cls.hint };
    } catch (_) { /* 분류 실패 시 기존 session_expired */ }
    return { ok: false, code: 'session_expired', error: guard.reason };
  }
  steps.push({ goto: PARTNER_URL });

  const tab = await helpers.clickByText(page, ['예약'], { exact: true });
  if (tab && tab.clicked) {
    steps.push({ tab: tab.label });
    try { await page.waitFor('true', { timeoutMs: 1500 }); } catch (_) { /* 무시 */ }
  }
  const items = await helpers.clickByText(page, ['예약상품', '예약 상품', '상품관리', '상품 관리']);
  if (items && items.clicked) {
    steps.push({ menu: items.label });
    try { await page.waitFor('true', { timeoutMs: 1800 }); } catch (_) { /* 무시 */ }
  }
  const product = await helpers.clickByText(page, ['디럭스', '미니룸', '객실', '숙박']);
  if (product && product.clicked) {
    steps.push({ product: product.label });
    try { await page.waitFor('true', { timeoutMs: 1800 }); } catch (_) { /* 무시 */ }
  }
  const priceTab = await helpers.clickByText(page, ['일정/가격', '일정·가격', '가격/재고', '일정 및 가격', '일정/재고']);
  if (priceTab && priceTab.clicked) {
    steps.push({ tab2: priceTab.label });
    try { await page.waitFor('true', { timeoutMs: 1500 }); } catch (_) { /* 무시 */ }
  }
  const stock = await helpers.clickByText(page, ['재고수정', '재고 수정', '재고']);
  if (!stock || !stock.clicked) {
    return {
      ok: false, code: 'ui_changed',
      error: `네이버 파트너센터에서 [재고수정]을 찾지 못했습니다(${helpers.evidenceLine(await helpers.evidence(page))}).`,
      steps,
      hint: '예약상품 → 상품 → 일정/가격 화면 이름이 다르면 알려 주시면 셀렉터를 맞추겠습니다.',
    };
  }
  steps.push({ stock: stock.label });
  try { await page.waitFor('!!__s.dialog() || /재고/.test(__s.bodyText())', { timeoutMs: 8000, label: '네이버 재고 창' }); } catch (_) { /* 아래에서 확인 */ }
  return { ok: true, steps };
}

// 재고수정 창에서 기간(시작~종료)과 재고 수를 넣는다.
async function fillStockDialog(page, { dates, stock }) {
  const sorted = dates.slice().sort();
  const start = sorted[0];
  const end = sorted[sorted.length - 1];
  const steps = {};

  let from = await helpers.fillNear(page, ['시작일', '시작 날짜', '기간 시작', '시작'], start, { type: 'date' });
  if (!from.filled) from = await helpers.fillNear(page, ['시작일', '시작 날짜', '기간 시작', '시작'], start);
  let to = await helpers.fillNear(page, ['종료일', '종료 날짜', '기간 종료', '종료', '끝'], end, { type: 'date' });
  if (!to.filled) to = await helpers.fillNear(page, ['종료일', '종료 날짜', '기간 종료', '종료', '끝'], end);
  if (!from.filled && !to.filled) {
    // 글자 없이 날짜 입력칸만 있는 창 — 순서(시작, 종료)로 넣는다.
    from = await helpers.fillNear(page, [], start, { type: 'date', index: 0 });
    to = await helpers.fillNear(page, [], end, { type: 'date', index: 1 });
  }
  if (!from.filled || !to.filled) {
    const ev = await helpers.evidence(page);
    return {
      ok: false, code: 'needs_check',
      error: `네이버 재고 창에서 기간(시작일·종료일) 입력칸을 찾지 못했습니다(${helpers.evidenceLine(ev)}).`,
      steps: { ...steps, filled: { from: from.filled, to: to.filled } },
    };
  }
  steps.period = `${start}~${end}`;

  const stockFilled = await helpers.fillNear(page, ['재고', '재고수량', '재고 수량', '수량', '남은 수량'], stock);
  if (!stockFilled.filled) {
    const ev = await helpers.evidence(page);
    return {
      ok: false, code: 'needs_check',
      error: `네이버 재고 창에서 재고 수량 입력칸을 찾지 못했습니다(${helpers.evidenceLine(ev)}).`,
      steps,
    };
  }
  steps.stock = stockFilled.label || '재고';

  const saved = await helpers.clickByText(page, ['적용', '저장', '확인'], { scope: helpers.PANEL_SCOPE, exact: false });
  if (!saved || !saved.clicked) {
    const ev = await helpers.evidence(page);
    return { ok: false, code: 'ui_changed', error: `네이버 재고 창의 저장(적용) 버튼을 찾지 못했습니다(${helpers.evidenceLine(ev)}).`, steps };
  }
  steps.save = saved.label;
  try { await page.waitFor('true', { timeoutMs: 1500 }); } catch (_) { /* 무시 */ }
  steps.confirmed = await helpers.confirmDialog(page, ['확인', '적용', '저장', '예']);
  try { await page.waitFor('true', { timeoutMs: 2500 }); } catch (_) { /* 무시 */ }
  return { ok: true, steps };
}

async function verify(page, { dates, rules, month, login: creds, api } = {}) {
  const after = await readPublic(page, { month, login: creds, api });
  if (!after.ok) return { after, verify: [], unknown: true, why: after.error };
  const verify = [];
  for (const date of dates) {
    const day = after.days[date];
    const prods = (day && day.products) || [];
    if (!prods.length) { verify.push({ date, ok: false, reason: '공개 달력에 그 날짜가 없음' }); continue; }
    const p = prods[0];
    for (const [type, rule] of Object.entries(rules || {})) {
      if (type !== 'deluxe') { verify.push({ date, type, ok: true, reason: '이 채널에 없는 상품(적용 대상 아님)' }); continue; }
      if (rule.open === false && !(p.open === false || p.remaining === 0)) verify.push({ date, type, ok: false, reason: '공개 달력에 아직 마감으로 보이지 않음' });
      else if (rule.open === true && p.open !== true) verify.push({ date, type, ok: false, reason: '공개 달력에 아직 판매로 보이지 않음' });
      else if (rule.allotment != null && p.remaining !== rule.allotment) verify.push({ date, type, ok: false, reason: `공개 달력 잔여 ${p.remaining == null ? '?' : p.remaining} ≠ ${rule.allotment}` });
      else if (rule.price != null) verify.push({ date, type, ok: false, reason: '공개 달력에 금액이 없어 확인할 수 없음(파트너센터에서 확인)' });
      else verify.push({ date, type, ok: true });
    }
  }
  return { after, verify, unknown: false };
}

async function apply(page, { dates, rules, allowWrite, month, login: creds, api } = {}) {
  if (!allowWrite) return { ok: false, code: 'not_allowed', error: '쓰기 허용(--allow-live)이 없어 실행하지 않았습니다.' };
  const types = Object.keys(rules || {});
  if (types.length === 0) return { ok: false, code: 'no_rules', error: '바꿀 항목이 없습니다.' };
  const opens = types.filter((t) => rules[t].open === true).length;
  const closes = types.filter((t) => rules[t].open === false).length;
  if (opens > 0 && closes > 0) {
    return { ok: false, code: 'unsupported_mix', error: '네이버는 한 번에 열기와 닫기를 섞어 적용할 수 없습니다(타입별로 나눠 실행).' };
  }
  const monthOf = month || String(dates[0]).slice(0, 7);
  const primary = Object.keys(rules).find((t) => rules[t].allotment != null || rules[t].price != null) || 'deluxe';
  const rule = rules[primary] || {};
  const stock = rule.open === false ? 0 : (rule.allotment != null ? rule.allotment : 1);
  const apiConfig = internalApi.resolveApiConfig('naver', { api });
  await internalApi.ensureCapture(page);

  await page.goto(PARTNER_URL, { settleMs: 2500 });

  // 내부 API 쓰기 템플릿이 설정되어 있으면 클릭 없이 먼저 시도한다(성공도 재조회로 확인).
  if (apiConfig && apiConfig.update && apiConfig.update.url) {
    const guard = await isLoggedIn(page);
    if (guard.ok) {
      const apiWrite = await applyViaApi(page, { dates, rule, stock, apiConfig, month: monthOf });
      if (apiWrite.ok) {
        const v = await verify(page, { dates, rules, month: monthOf, login: creds, api });
        const allOk = v.verify.length > 0 && v.verify.every((x) => x.ok);
        return {
          ok: true, applied: allOk,
          evidence: {
            live: v.after && v.after.ok ? { month: monthOf, days: v.after.days, url: v.after.url, source: v.after.source || 'public-page' } : null,
            verification: v.verify,
            steps: { ...apiWrite.steps, stock, dates, appliedType: primary, rules },
            note: allOk
              ? '내부 API로 반영했고 공개 예약 화면 재조회에서 확인되었습니다.'
              : (v.unknown
                ? `내부 API로 반영했지만 공개 예약 달력을 다시 읽지 못해 확인하지 못했습니다 — ${v.why || ''} 네이버 예약 화면에서 눈으로 확인해 주세요.`
                : '내부 API로 반영했지만 공개 예약 화면에서 확인되지 않았습니다(반영 지연일 수 있음 — 1~2분 뒤 다시 조회).'),
          },
        };
      }
      if (internalApi.isBlockingCode(apiWrite.code)) {
        return { ok: false, code: apiWrite.code, error: apiWrite.error || '네이버 내부 API 적용에 실패했습니다.', partial: { steps: apiWrite.steps || null } };
      }
      // endpoint_missing·api_error → 아래 DOM 경로로 폴백
    }
  }

  const opened = await openStockDialog(page);
  if (!opened.ok) return { ok: false, code: opened.code, error: opened.error, partial: { steps: opened.steps || null, hint: opened.hint || null } };
  const filled = await fillStockDialog(page, { dates, stock });
  if (!filled.ok) return { ok: false, code: filled.code, error: filled.error, partial: { steps: { ...opened.steps, ...filled.steps } } };

  const v = await verify(page, { dates, rules, month: monthOf, login: creds, api });
  const allOk = v.verify.length > 0 && v.verify.every((x) => x.ok);
  return {
    ok: true,
    applied: allOk,
    evidence: {
      live: v.after && v.after.ok ? { month: monthOf, days: v.after.days, url: v.after.url, source: 'public-page' } : null,
      verification: v.verify,
      steps: { ...opened.steps, ...filled.steps, stock, dates },
      note: allOk
        ? '공개 예약 화면 재조회에서 변경이 확인되었습니다.'
        : (v.unknown
          ? `실행(저장)은 했지만 공개 예약 달력을 다시 읽지 못해 확인하지 못했습니다 — ${v.why || ''} 네이버 예약 화면에서 눈으로 확인해 주세요.`
          : '실행했지만 공개 예약 화면에서 확인되지 않았습니다(반영 지연일 수 있음 — 1~2분 뒤 다시 조회).'),
    },
  };
}

module.exports = {
  id: 'naver', name: '네이버 스마트플레이스', kind: 'portal',
  partnerUrl: PARTNER_URL,
  publicUrl: PUBLIC_URL,
  bizes: BIZ,
  // 공개 예약 달력은 로그인 없이 읽힌다 — sync 작업은 세션 없이도 실행기를 통과한다.
  publicRead: true,
  loginUrl: LOGIN_URL,
  capabilities: CAPABILITIES,
  isLoggedIn, login, readMonth, readPublic, apply,
};
