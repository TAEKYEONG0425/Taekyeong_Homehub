// StayOps — 파트너센터 '내부 API' 우선 읽기·쓰기 공통 도구.
//
// 왜 필요한가(2026-12-19 태경 님 승인 — 5개 예약처 "자체 CMS 방식"):
//   지금까지 실행기(아고다·네이버)는 화면 글자(DOM)를 긁고 버튼을 눌러 조작했다.
//   화면은 개편되면 깨지고, 클릭·대기 때문에 느리다.
//   이미 로그인된 실제 크롬 안에서(집 PC 크롬 = 같은 쿠키·같은 회선) 페이지가 스스로 쓰는
//   JSON API를 그대로 쓰면 더 정확하고 가볍다.
//
// 이 파일이 제공하는 것
//   ① 네트워크 응답 캡처(CAPTURE_SOURCE) — 페이지가 fetch/XHR 로 받는 JSON 응답을
//      window.__stayopsApi.log 에 남긴다(새 문서에도 먼저 심는다: Page.addScriptToEvaluateOnNewDocument).
//      → 아직 내부 엔드포인트를 몰라도 '화면이 이미 불러온 JSON'에서 재고·요금·판매상태를 읽을 수 있다.
//   ② 페이지 안 fetch(apiFetch) — 로그인 쿠키(credentials:'include')와 같은 출처로
//      직접 내부 API를 부른다. 응답 분류(classifyApiResult)로 session_expired / captcha_required /
//      bot_challenge / account_locked / otp_required / endpoint_missing 을 구분한다.
//   ③ 달력 JSON 스캐너(scanJsonForDays · extractFromEntries) — 필드 이름이 조금 달라도
//      날짜(Y-m-d)·판매상태(open/closed/status) · 잔여(allotment/remaining) · 요금(price/rate) ·
//      판매수(sold) 를 찾아 StayOps 표준 days 로 옮긴다. 못 찾으면 null(추측으로 성공 꾸미지 않는다).
//   ④ 직접 API 설정(resolveApiConfig · callTemplate) — 채널별 data/channels/<id>-api.json 또는
//      환경변수 STAYOPS_<CHANNEL>_API(JSON) 로 읽기/쓰기 엔드포인트 템플릿을 넣으면 그 길로 간다.
//      설정이 없으면 캡처(읽기)만 쓰고, 쓰기는 기존 DOM 경로로 안전하게 돌아간다.
//
// 안전 규칙
//   · 테스트는 실제 사이트를 열지 않는다 — 가짜 page.eval 응답만 쓴다.
//   · 응답 본문은 로그·메모리에 오래 쌓지 않는다(상한: 요청 30건, 본문 120KB).
//   · 인증·보안 차단 코드는 자동 재시도하지 않는다(status-text.BLOCK_CODES 와 같은 규칙).
'use strict';
const fs = require('fs');
const path = require('path');
const guards = require('./guards');

const CAPTURE_VERSION = 1;
const MAX_LOG = 30;
const MAX_BODY = 120000;

// 페이지에 심는 캡처 스크립트 — fetch / XMLHttpRequest 로 받은 JSON 응답만 남긴다.
// (HTML·이미지·스크립트는 버린다 — 메모리 보호)
const CAPTURE_SOURCE = `(() => {
  try {
    if (window.__stayopsApi && window.__stayopsApi.version === ${CAPTURE_VERSION}) return;
    const MAX_LOG = ${MAX_LOG};
    const MAX_BODY = ${MAX_BODY};
    const api = window.__stayopsApi || { version: ${CAPTURE_VERSION}, log: [], seq: 0 };
    api.log = Array.isArray(api.log) ? api.log : [];
    const push = (entry) => {
      try {
        entry.id = ++api.seq;
        entry.at = Date.now();
        api.log.push(entry);
        if (api.log.length > MAX_LOG) api.log.splice(0, api.log.length - MAX_LOG);
      } catch (_) {}
    };
    const record = (req) => {
      try {
        const ct = String(req.contentType || '');
        const raw = String(req.text == null ? '' : req.text);
        let json = null;
        let text = null;
        if (raw.length <= MAX_BODY) {
          const head = raw.slice(0, 40).replace(/^[\\s\\uFEFF]+/, '');
          if (/json/i.test(ct) || head.charAt(0) === '{' || head.charAt(0) === '[') {
            try { json = JSON.parse(raw); } catch (_) { json = null; }
          }
        }
        if (json == null) text = raw.slice(0, 400);
        push({
          url: String(req.url || ''), method: String(req.method || 'GET').toUpperCase(),
          status: Number(req.status) || 0, contentType: ct, size: raw.length,
          truncated: raw.length > MAX_BODY, json, text,
        });
      } catch (_) {}
    };
    if (typeof window.fetch === 'function' && !window.fetch.__stayopsWrapped) {
      const origFetch = window.fetch.bind(window);
      const wrapped = function (input, init) {
        const opts = init || {};
        const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
        const method = opts.method || (input && input.method) || 'GET';
        const p = origFetch(input, init);
        try {
          p.then((res) => {
            try {
              const ct = res.headers && res.headers.get ? (res.headers.get('content-type') || '') : '';
              if (!/json/i.test(ct)) return;
              res.clone().text().then((text) => {
                record({ url: res.url || url, method, status: res.status, contentType: ct, text });
              }).catch(() => {});
            } catch (_) {}
          }).catch(() => {});
        } catch (_) {}
        return p;
      };
      wrapped.__stayopsWrapped = true;
      try { window.fetch = wrapped; } catch (_) {}
    }
    const XP = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    if (XP && !XP.__stayopsWrapped) {
      const origOpen = XP.open;
      const origSend = XP.send;
      XP.open = function (method, url) {
        this.__stayopsReq = { method, url };
        return origOpen.apply(this, arguments);
      };
      XP.send = function () {
        const req = this.__stayopsReq || {};
        this.addEventListener('load', () => {
          try {
            const ct = (this.getResponseHeader && (this.getResponseHeader('content-type') || '')) || '';
            if (!/json/i.test(ct)) return;
            let text = '';
            if (this.responseType === '' || this.responseType === 'text') text = this.responseText;
            else { try { text = JSON.stringify(this.response); } catch (_) { text = ''; } }
            record({ url: this.responseURL || req.url || '', method: req.method || 'GET', status: this.status, contentType: ct, text: String(text || '') });
          } catch (_) {}
        });
        return origSend.apply(this, arguments);
      };
      XP.__stayopsWrapped = true;
    }
    window.__stayopsApi = api;
  } catch (_) {}
})()`;

const PRESENT_CHECK = `Boolean(window.__stayopsApi && window.__stayopsApi.version === ${CAPTURE_VERSION})`;
const READ_CAPTURE = `(() => {
  const a = window.__stayopsApi;
  if (!a || !Array.isArray(a.log)) return null;
  return a.log.slice(-${MAX_LOG});
})()`;
const CLEAR_CAPTURE = `(() => {
  const a = window.__stayopsApi;
  if (!a) return false;
  a.log = [];
  return true;
})()`;

// 페이지 인스턴스마다 '새 문서에 캡처 스크립트 심기'는 한 번만.
const installed = new WeakSet();

async function ensureCapture(page) {
  if (!page || typeof page.eval !== 'function') return false;
  if (!installed.has(page)) {
    installed.add(page);
    if (typeof page.send === 'function') {
      try { await page.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE_SOURCE }); } catch (_) { /* 구버전·가짜 페이지 무시 */ }
    }
  }
  try {
    const present = await page.eval(PRESENT_CHECK);
    if (present === true) return true;
  } catch (_) { /* 새 문서 로딩 중 */ }
  try { await page.eval(CAPTURE_SOURCE); return true; } catch (_) { return false; }
}

async function readCapture(page) {
  if (!page || typeof page.eval !== 'function') return [];
  try {
    const r = await page.eval(READ_CAPTURE);
    return Array.isArray(r) ? r : [];
  } catch (_) { return []; }
}

async function clearCapture(page) {
  if (!page || typeof page.eval !== 'function') return false;
  try { return (await page.eval(CLEAR_CAPTURE)) === true; } catch (_) { return false; }
}

// 페이지 안(로그인된 실제 크롬)에서 같은 출처로 fetch — 쿠키는 credentials:'include' 로 자동 첨부.
async function apiFetch(page, { url, method = 'GET', headers = null, body = null, timeoutMs = 12000 } = {}) {
  if (!page || typeof page.eval !== 'function') return { networkOk: false, status: 0, url: String(url || ''), error: 'no_page' };
  if (!url) return { networkOk: false, status: 0, url: '', error: 'no_url' };
  const script = `(async () => {
    const target = ${JSON.stringify(String(url))};
    const verb = ${JSON.stringify(String(method || 'GET').toUpperCase())};
    const extraHeaders = ${JSON.stringify(headers && typeof headers === 'object' ? headers : {})};
    const payload = ${body == null ? 'null' : JSON.stringify(body)};
    const limitMs = ${Number(timeoutMs) > 0 ? Number(timeoutMs) : 12000};
    const ctl = new AbortController();
    const timer = setTimeout(() => { try { ctl.abort(); } catch (_) {} }, limitMs);
    try {
      const init = { method: verb, credentials: 'include', headers: Object.assign({}, extraHeaders), signal: ctl.signal };
      if (payload != null && verb !== 'GET' && verb !== 'HEAD') init.body = payload;
      const res = await fetch(target, init);
      const ct = (res.headers && res.headers.get ? (res.headers.get('content-type') || '') : '');
      const raw = await res.text();
      clearTimeout(timer);
      let data = null;
      try { data = JSON.parse(raw); } catch (_) { data = null; }
      return {
        networkOk: true, status: res.status, url: res.url || target, redirected: Boolean(res.redirected),
        contentType: ct, json: data, text: data == null ? String(raw || '').slice(0, 1600) : null, length: String(raw || '').length,
      };
    } catch (err) {
      clearTimeout(timer);
      return { networkOk: false, status: 0, url: target, error: String((err && err.message) || err).slice(0, 200) };
    }
  })()`;
  let r = null;
  try { r = await page.eval(script); } catch (err) {
    return { networkOk: false, status: 0, url: String(url), error: String((err && err.message) || err).slice(0, 200) };
  }
  if (!r || typeof r !== 'object') return { networkOk: false, status: 0, url: String(url), error: 'empty_response' };
  return r;
}

const BLOCKING_CODES = new Set(['session_expired', 'captcha_required', 'otp_required', 'account_locked', 'bot_challenge', 'manual_login_required']);
function isBlockingCode(code) { return BLOCKING_CODES.has(String(code || '')); }

const DEFAULT_LOGIN_URL_RE = /(login|signin|sign-in|\/auth\/|nid\.naver\.com|nidlogin)/i;

// 응답 하나를 사람이 읽을 코드로 옮긴다(순수 함수).
function classifyApiResult(res, { siteName = '파트너센터', loginUrlRe = DEFAULT_LOGIN_URL_RE } = {}) {
  if (!res || res.networkOk === false) {
    return { ok: false, code: 'api_unavailable', reason: `${siteName}: 내부 API 호출에 실패했습니다(${(res && res.error) || '응답 없음'}).` };
  }
  const status = Number(res.status) || 0;
  const finalUrl = String(res.url || '');
  const text = String(res.text || '');
  if ((loginUrlRe && loginUrlRe.test(finalUrl)) || status === 401) {
    return { ok: false, code: 'session_expired', reason: `${siteName}: 로그인 세션이 만료되었습니다(내부 API ${status || '리다이렉트'}).` };
  }
  if (status === 403) {
    return { ok: false, code: 'session_expired', reason: `${siteName}: 내부 API 접근이 거부되었습니다(세션/권한 확인 필요, ${status}).` };
  }
  if (status === 404 || status === 405 || status === 501) {
    return { ok: false, code: 'endpoint_missing', reason: `${siteName}: 내부 API 주소를 사용할 수 없습니다(${status}).` };
  }
  if (guards.CHALLENGE_PAT.test(text)) return { ok: false, code: 'bot_challenge', reason: `${siteName}: 봇 차단(보안 확인) 화면이 응답했습니다.` };
  if (guards.CAPTCHA_PAT.test(text)) return { ok: false, code: 'captcha_required', reason: `${siteName}: 자동입력 방지(캡차) 화면이 응답했습니다.` };
  if (guards.LOCK_PAT.test(text)) return { ok: false, code: 'account_locked', reason: `${siteName}: 계정이 잠긴 것으로 보입니다.` };
  if (status === 0 || status >= 500) {
    return { ok: false, code: 'api_unavailable', reason: `${siteName}: 내부 API 오류(${status || '무응답'}).` };
  }
  if (status >= 400) {
    return { ok: false, code: 'api_error', reason: `${siteName}: 내부 API가 ${status}로 응답했습니다.` };
  }
  if (res.json == null && /type=["']password["']|로그인\s*화면/.test(text)) {
    return { ok: false, code: 'session_expired', reason: `${siteName}: 로그인 화면으로 되돌아갔습니다.` };
  }
  return { ok: true, code: null, reason: null };
}

// ---- 직접 API 설정 ---------------------------------------------------------
function defaultDataDir() {
  return process.env.STAYOPS_DATA_DIR
    ? path.resolve(process.env.STAYOPS_DATA_DIR)
    : path.resolve(__dirname, '..', '..', '..', 'data');
}
function envKeyOf(channelId) {
  return `STAYOPS_${String(channelId || '').toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API`;
}
// 우선순위: 파일(data/channels/<id>-api.json) → 환경변수(JSON) → 호출 때 넘긴 api(테스트·즉석)
function resolveApiConfig(channelId, { api = null, dataDir = null, env = process.env } = {}) {
  let cfg = null;
  const file = path.join(dataDir ? path.resolve(dataDir) : defaultDataDir(), 'channels', `${channelId}-api.json`);
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') cfg = parsed;
    }
  } catch (_) { cfg = null; }
  const rawEnv = env && env[envKeyOf(channelId)];
  if (rawEnv) {
    try {
      const parsed = JSON.parse(String(rawEnv));
      if (parsed && typeof parsed === 'object') cfg = { ...(cfg || {}), ...parsed };
    } catch (_) { /* 잘못된 환경변수는 무시(조용히 DOM 경로로 간다) */ }
  }
  if (api && typeof api === 'object') cfg = { ...(cfg || {}), ...api };
  return cfg && typeof cfg === 'object' ? cfg : null;
}

function cloneValue(v) {
  if (Array.isArray(v)) return v.map(cloneValue);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = cloneValue(x);
    return out;
  }
  return v;
}

const PLACEHOLDER_EXACT = /^\{\{\s*([A-Za-z0-9_]+)\s*\}\}$/;
const PLACEHOLDER_ANY = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

// "{{key}}" 처럼 문자열 전체가 자리표시자면 값의 타입(배열·숫자·불리언)을 그대로 살린다.
// 문자열 안에 섞여 있으면 문자열로 치환한다.
function substitute(template, vars = {}) {
  if (template == null) return template;
  if (typeof template === 'string') {
    const exact = PLACEHOLDER_EXACT.exec(template.trim());
    if (exact) {
      const v = vars[exact[1]];
      return v === undefined ? null : cloneValue(v);
    }
    return template.replace(PLACEHOLDER_ANY, (m, k) => {
      const v = vars[k];
      if (v === undefined || v == null) return '';
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
    });
  }
  if (Array.isArray(template)) return template.map((t) => substitute(t, vars));
  if (typeof template === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(template)) out[k] = substitute(v, vars);
    return out;
  }
  return template;
}

function buildRequest(template, vars = {}, { defaultMethod = 'GET' } = {}) {
  const sub = substitute(template || {}, vars);
  const url = typeof sub.url === 'string' ? sub.url : '';
  const method = String(sub.method || defaultMethod).toUpperCase();
  const headers = (sub.headers && typeof sub.headers === 'object' && !Array.isArray(sub.headers)) ? { ...sub.headers } : {};
  let body = null;
  if (sub.body != null && method !== 'GET' && method !== 'HEAD') {
    if (typeof sub.body === 'string') body = sub.body;
    else {
      body = JSON.stringify(sub.body);
      const hasCt = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
      if (!hasCt) headers['content-type'] = 'application/json';
    }
  }
  return { url, method, headers, body };
}

// 설정된 템플릿으로 내부 API를 한 번 부른다. 반환: { ok, code, reason, status, url, json, method }
async function callTemplate(page, template, vars, { siteName = '파트너센터', loginUrlRe = DEFAULT_LOGIN_URL_RE } = {}) {
  const req = buildRequest(template, vars);
  if (!req.url) return { ok: false, code: 'api_config_invalid', reason: `${siteName}: 내부 API 설정에 url 이 없습니다.`, status: null };
  const res = await apiFetch(page, { url: req.url, method: req.method, headers: req.headers, body: req.body });
  const cls = classifyApiResult(res, { siteName, loginUrlRe });
  return { ...cls, status: res.status == null ? null : res.status, url: res.url || req.url, json: res.json == null ? null : res.json, method: req.method };
}

// ---- 달력 JSON 스캐너 -------------------------------------------------------
// 사이트마다 필드 이름이 달라서(날짜·판매상태·잔여·요금·판매수) 후보 이름을 넓게 잡고,
// 날짜가 붙은 객체에서만 값을 꺼낸다. 확실하지 않은 값은 null 로 둔다(0으로 꾸미지 않는다).
function normKey(k) { return String(k == null ? '' : k).toLowerCase().replace(/[^a-z0-9]/g, ''); }
function keySet(list) { return new Set(list.map(normKey)); }

const DATE_KEYS = keySet([
  'date', 'staydate', 'targetdate', 'businessdate', 'calendardate', 'checkin', 'checkindate', 'checkinday',
  'ymd', 'fromdate', 'startdate', 'datekey', 'daydate', 'stayday', 'targetday', 'day',
]);
const OPEN_DIRECT_KEYS = keySet(['isopen', 'open', 'opened', 'bookable', 'sellable', 'saleavailable', 'onsale', 'openflag']);
const CLOSED_DIRECT_KEYS = keySet(['isclosed', 'closed', 'stopsell', 'stopsales', 'soldout', 'isstopsell', 'closedflag', 'closeflag', 'closeyn', 'soldoutyn', 'isstop']);
const STATUS_KEYS = keySet(['status', 'state', 'sellstatus', 'salestatus', 'statuscode', 'roomstatus', 'availabilitystatus', 'statecode']);
const REMAINING_KEYS = keySet([
  'remaining', 'remainingallotment', 'allotment', 'availability', 'inventory', 'stock', 'remain', 'remaincount',
  'availablecount', 'roomcount', 'vacant', 'unsoldcount', 'availableqty', 'qty', 'remainingcount', 'remainqty',
  'availcount', 'availqty', 'balanceroom', 'remainroom', 'remainingroom', 'available', 'freecount',
]);
const PRICE_KEYS = keySet([
  'price', 'rate', 'amount', 'sellrate', 'sellinclusiverate', 'inclusiverate', 'dailyrate', 'roomrate', 'netrate',
  'bar', 'rateamount', 'priceamount', 'totalprice', 'nightlyrate', 'sellingprice', 'saleprice', 'baseprice',
  'roomprice', 'dailyprice', 'cost',
]);
const SOLD_KEYS = keySet(['sold', 'soldcount', 'booked', 'bookedcount', 'reservedcount', 'occupied', 'occupiedcount', 'soldqty', 'bookedqty', 'soldrooms']);
const NAME_KEYS = keySet(['roomname', 'roomtypename', 'roomnameen', 'roomtype', 'name', 'typename', 'room', 'itemname', 'productname', 'displayname', 'title', 'label']);

const OPEN_TRUE_TOKENS = new Set(['open', 'opened', 'y', 'yes', 'true', '1', 'bookable', 'available', 'on', 'sale', 'selling', 'active', '판매', '판매중', '예약가능', '가능', '열림', '영업중']);
const OPEN_FALSE_TOKENS = new Set(['closed', 'close', 'n', 'no', 'false', '0', 'unbookable', 'unavailable', 'off', 'soldout', 'stop', 'stopsell', 'stopselling', 'inactive', 'blocked', 'disabled', '마감', '매진', '중지', '판매중지', '판매종료', '불가', '닫힘', '휴무', '숨김']);

function toOpen(v) {
  if (v === true) return true;
  if (v === false) return false;
  if (typeof v === 'number') {
    if (v === 1) return true;
    if (v === 0) return false;
    return null;
  }
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (!s) return null;
    if (OPEN_TRUE_TOKENS.has(s)) return true;
    if (OPEN_FALSE_TOKENS.has(s)) return false;
    if (/^open/.test(s) || /bookable$/.test(s)) return true;
    if (/^close|^stop|soldout|unbook/.test(s)) return false;
  }
  return null;
}

function truthyFlag(v) {
  if (v === true) return true;
  if (v === false) return false;
  if (typeof v === 'number') return v === 1 ? true : (v === 0 ? false : null);
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (['y', 'yes', 'true', '1', 'on', 'closed', 'stopsell', 'soldout', 'stop'].includes(s)) return true;
    if (['n', 'no', 'false', '0', 'off', 'open', 'sell'].includes(s)) return false;
  }
  return null;
}

function parseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean' || v == null) return null;
  const m = String(v).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

function pickNumber(obj, keys) {
  for (const [k, v] of Object.entries(obj)) {
    if (!keys.has(normKey(k))) continue;
    if (v == null || v === '' || typeof v === 'object') continue;
    const n = parseNumber(v);
    if (n != null) return n;
  }
  return null;
}

function pickString(obj, keys) {
  for (const [k, v] of Object.entries(obj)) {
    if (!keys.has(normKey(k))) continue;
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 60);
  }
  return null;
}

function openFrom(obj) {
  for (const [k, v] of Object.entries(obj)) {
    if (!OPEN_DIRECT_KEYS.has(normKey(k))) continue;
    const b = toOpen(v);
    if (b != null) return b;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (!CLOSED_DIRECT_KEYS.has(normKey(k))) continue;
    const b = truthyFlag(v);
    if (b != null) return !b;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (!STATUS_KEYS.has(normKey(k))) continue;
    const b = toOpen(v);
    if (b != null) return b;
  }
  return null;
}

// 날짜 값·키를 YYYY-MM-DD 로. (연도 2000~2100 밖이면 날짜로 보지 않는다 — 긴 숫자 ID 오탐 방지)
function normDate(v) {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const ms = v > 1e12 ? v : (v > 1e9 ? v * 1000 : 0);
    if (!ms) return null;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return null;
    const y = d.getUTCFullYear();
    if (y < 2000 || y > 2100) return null;
    return `${y}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (!m) m = /^(\d{4})(\d{2})(\d{2})(?:$|[T\s])/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const da = Number(m[3]);
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || da < 1 || da > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
}

function metricsOf(obj, spec) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const open = openFrom(obj);
  const remaining = pickNumber(obj, REMAINING_KEYS);
  const price = pickNumber(obj, PRICE_KEYS);
  const sold = pickNumber(obj, SOLD_KEYS);
  if (open == null && remaining == null && price == null && sold == null) return null;
  const rawName = pickString(obj, NAME_KEYS);
  const known = rawName && typeof spec.roomType === 'function' ? spec.roomType(rawName) : null;
  const type = known || spec.defaultType || null;
  if (!type) return null;
  return {
    name: known ? rawName : (spec.defaultName || rawName || type),
    type,
    state: open === false ? '마감' : (open === true ? (remaining === 0 ? '매진' : '판매') : null),
    open,
    price: price != null && price > 0 ? Math.round(price) : null,
    remaining: remaining != null ? Math.round(remaining) : null,
    sold: sold != null ? Math.round(sold) : null,
  };
}

// 같은 날짜·같은 타입은 한 상품으로 합친다(요금제가 여러 줄로 와도 잔여가 부풀지 않게).
function addProduct(days, date, m, spec) {
  if (!date || !m || !m.type) return;
  if (spec.month && !String(date).startsWith(spec.month)) return;
  const day = days[date] || (days[date] = { products: [] });
  const existing = day.products.find((p) => p.type === m.type);
  if (!existing) { day.products.push({ ...m }); return; }
  for (const f of ['open', 'remaining', 'price', 'sold']) if (m[f] != null) existing[f] = m[f];
  if (m.name && m.name !== spec.defaultName && (!existing.name || existing.name === spec.defaultName)) existing.name = m.name;
  existing.state = existing.open === false ? '마감' : (existing.open === true ? (existing.remaining === 0 ? '매진' : '판매') : existing.state || null);
}

// JSON 하나에서 날짜별 상품을 찾는다(재귀 탐색, 깊이·방문 수 상한).
function scanJsonForDays(json, { month = null, spec = {}, maxNodes = 20000 } = {}) {
  const days = {};
  const ctx = { ...spec, month };
  let visited = 0;
  const walk = (node, inheritedDate, depth) => {
    if (node == null || depth > 12 || visited > maxNodes) return;
    visited += 1;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, inheritedDate, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;
    let curDate = inheritedDate;
    for (const [k, v] of Object.entries(node)) {
      if (!DATE_KEYS.has(normKey(k))) continue;
      const d = normDate(v);
      if (d) { curDate = d; break; }
    }
    if (curDate) {
      const m = metricsOf(node, ctx);
      if (m) addProduct(days, curDate, m, ctx);
    }
    for (const [k, v] of Object.entries(node)) {
      if (v == null || typeof v !== 'object') continue;
      const keyDate = normDate(k);
      walk(v, keyDate || curDate, depth + 1);
    }
  };
  walk(json, null, 0);
  return days;
}

// 캡처한 응답 목록에서 달력 데이터를 찾는다.
//   반환: { days, count, endpoints:[찾아낸 응답 주소…] }
function extractFromEntries(entries, { month = null, spec = {}, urlRe = null, excludeRe = null } = {}) {
  const days = {};
  const endpoints = [];
  for (const e of (Array.isArray(entries) ? entries : [])) {
    if (!e || e.json == null) continue;
    const url = String(e.url || '');
    if (excludeRe && excludeRe.test(url)) continue;
    if (urlRe && !urlRe.test(url)) continue;
    const status = Number(e.status) || 0;
    if (status && (status < 200 || status >= 300)) continue;
    const found = scanJsonForDays(e.json, { month, spec });
    const dates = Object.keys(found);
    if (!dates.length) continue;
    for (const date of dates) for (const p of found[date].products) addProduct(days, date, p, { ...spec, month });
    if (url) endpoints.push(url);
  }
  return { days, count: Object.keys(days).length, endpoints: [...new Set(endpoints)].slice(0, 5) };
}

// apiFetch 결과(JSON)에서 달력 데이터를 읽는다.
function calendarFromApiResult(res, { month = null, spec = {} } = {}) {
  if (!res || res.json == null) return { days: {}, count: 0, endpoints: [] };
  const days = scanJsonForDays(res.json, { month, spec });
  return { days, count: Object.keys(days).length, endpoints: res.url ? [res.url] : [] };
}

// "YYYY-MM" 의 마지막 날짜(YYYY-MM-DD)
function monthEnd(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!m) return null;
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return `${m[1]}-${m[2]}-${String(last).padStart(2, '0')}`;
}

module.exports = {
  CAPTURE_VERSION, MAX_LOG, MAX_BODY, CAPTURE_SOURCE, READ_CAPTURE, CLEAR_CAPTURE,
  ensureCapture, readCapture, clearCapture, apiFetch,
  classifyApiResult, isBlockingCode, BLOCKING_CODES, DEFAULT_LOGIN_URL_RE,
  resolveApiConfig, envKeyOf, substitute, buildRequest, callTemplate, defaultDataDir,
  scanJsonForDays, extractFromEntries, calendarFromApiResult, monthEnd,
  normDate, toOpen, parseNumber,
  // 테스트에서 규칙을 직접 확인할 수 있게
  DATE_KEYS, REMAINING_KEYS, PRICE_KEYS, SOLD_KEYS, OPEN_DIRECT_KEYS, CLOSED_DIRECT_KEYS, STATUS_KEYS,
};
