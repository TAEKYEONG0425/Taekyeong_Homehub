// StayOps — 아고다(portal.agoda.com = Partner Portal, 옛 YCS) 실제 실행 어댑터.
//
// 확인한 화면(2026-12-12, 숙소 84905909 · Mini Room 1322064232):
//   ARI 달력 https://portal.agoda.com/mldc/en-us/app/ari/calendar/84905909
//   12월 12일 셀: 사선 처리 + 우측 패널 판매 개폐 라디오 Closed / Remaining availability /
//   Sell inclusive rate / Save.
//
// 공개 문서로 확인한 조작 순서(Agoda Partner Hub · Property Partner Help Center, 2026-12):
//   - 주소: ycs.agoda.com 은 portal.agoda.com 으로 넘어간다(2026-11 확인). 화면 이름만 YCS/Partner Portal.
//   - Rates and availability >> Calendar → 날짜를 고른다(끌어서 여러 날짜).
//   - 객실을 Open 으로 두고 Remaining availability 에 팔 객실 수를 넣는다.
//   - 요금제를 Open 으로 두고 요금을 넣어야 'Bookable' 이 된다(요금제가 닫혀 있으면 잔여가 있어도 예약 불가).
//   - Save 는 값이 바뀌어야 눌린다. 저장 뒤 셀에 Bookable/Unbookable·'N left' 가 보인다.
//
// ⚠️ 이 서버(haemil)에서 portal.agoda.com 은 headless Chrome 으로 DOM 을 받지 못했다
//    (0바이트). 사내망/브라우저 지문 차단으로 보인다. 그래서 '읽기'는 계속 beta 이고,
//    로그인 세션이 없으면 session_expired 로 멈춘다.
//    아고다 로그인은 이메일로 오는 보안 링크를 눌러야 끝나므로 자동 로그인을 켜지 않았다
//    (실행기 PC에서 한 번 직접 로그인 → 그 프로필의 세션이 유지된다).
//
// 2026-12-19 — '자체 CMS 방식' 내부 API 우선(lib/channels/executor/internal-api.js):
//   ① 달력 화면이 스스로 불러온 JSON 응답을 캡처해 날짜별 재고·요금·판매상태를 읽는다(source:'internal-api').
//   ② data/channels/agoda-api.json(또는 STAYOPS_AGODA_API) 에 read/update 템플릿이 있으면
//      로그인된 크롬 안 fetch(쿠키 포함)로 직접 부른다. 쓰기 템플릿이 없으면 기존 DOM 클릭 경로 그대로.
//   ③ API·캡처에서 못 읽으면 지금까지의 DOM 스크래핑으로 안전하게 폴백한다.
'use strict';
const parsers = require('../parsers');
const helpers = require('./helpers');
const internalApi = require('../internal-api');

const BASE = 'https://portal.agoda.com';
const PROPERTY = '84905909';
const URL_CALENDAR = `${BASE}/mldc/en-us/app/ari/calendar/${PROPERTY}`;
const CAPABILITIES = { read: 'beta', open: true, close: true, price: 'beta', allotment: true, dayuse: false, multiDate: true };

// 내부 JSON → StayOps 상품 매핑(해밀스테이는 아고다에 미니룸 1개만 올라가 있다 — 2026-12-12 확인).
const API_SPEC = {
  channel: 'agoda',
  defaultType: 'mini',
  defaultName: '미니룸',
  roomType: (name) => { const r = roomOf(name); return r ? r.type : null; },
};
// 인증·분석용 잡음 응답은 달력 스캔에서 뺀다.
const API_EXCLUDE = /(login|logout|signin|sign-in|oauth|analytics|tracking|telemetry|beacon|metrics|audit)/i;
const API_LOGIN_URL_RE = /(login|signin|sign-in)/i;

// 객실 이름 → StayOps 타입. (해밀스테이는 아고다에 미니룸 1개만 올라가 있다 — 2026-12-12 확인)
const ROOMS = [
  { re: /mini\s*room|미니룸|미니/i, type: 'mini', name: '미니룸' },
  { re: /deluxe\s*\(?doobo|디럭스\s*\(도보/i, type: 'deluxe', name: '디럭스' },
  { re: /deluxe|디럭스|standard|twin|double|스탠다드|트윈|더블/i, type: 'deluxe', name: '디럭스' },
];
function roomOf(text) {
  for (const r of ROOMS) if (r.re.test(String(text || ''))) return r;
  return null;
}

// ---- 내부 API 우선 읽기 ------------------------------------------------------
// 반환: { ok:true, days, via:'internal-api', endpoint } | { ok:false, code } | { ok:false, code:'no_api_data' }
async function readViaApi(page, { month, apiConfig } = {}) {
  const tpl = apiConfig && apiConfig.read;
  if (tpl && tpl.url) {
    const vars = {
      channel: 'agoda', month, date: `${month}-01`, from: `${month}-01`, to: internalApi.monthEnd(month),
      propertyId: PROPERTY,
    };
    const r = await internalApi.callTemplate(page, tpl, vars, { siteName: '아고다', loginUrlRe: API_LOGIN_URL_RE });
    if (!r.ok) {
      if (internalApi.isBlockingCode(r.code)) return { ok: false, code: r.code, error: r.reason, via: 'internal-api' };
      // endpoint_missing·api_error 는 캡처/DOM 폴백으로 넘어간다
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

// API 템플릿에 넣을 값 — 날짜/상태/잔여/요금.
function apiVars({ dates, date, month, rule } = {}) {
  const list = Array.isArray(dates) ? dates.slice().sort() : [date];
  const open = rule && rule.open != null ? rule.open === true : null;
  return {
    channel: 'agoda', month: month || null, propertyId: PROPERTY,
    date: date || list[0], dates: list, from: list[0], to: list[list.length - 1],
    open, closed: open == null ? null : !open,
    allotment: rule && rule.allotment != null ? Number(rule.allotment) : null,
    remaining: rule && rule.allotment != null ? Number(rule.allotment) : null,
    price: rule && rule.price != null ? Number(rule.price) : null,
  };
}

// 설정된 update 템플릿으로 내부 API 쓰기(쿠키 포함 fetch). 실패하면 부르는 쪽이 DOM 으로 폴백한다.
async function applyViaApi(page, { dates, rule, apiConfig, month } = {}) {
  const tpl = apiConfig && apiConfig.update;
  const sorted = (dates || []).slice().sort();
  const perDate = tpl.perDate === true || (sorted.length > 1 && tpl.batch !== true);
  const groups = perDate ? sorted.map((d) => [d]) : [sorted];
  const steps = { via: 'internal-api', endpoint: tpl.url, method: String(tpl.method || 'POST').toUpperCase(), perDate, calls: [] };
  for (const group of groups) {
    const vars = apiVars({ dates: group, date: group[0], month, rule });
    const r = await internalApi.callTemplate(page, tpl, vars, { siteName: '아고다', loginUrlRe: API_LOGIN_URL_RE });
    steps.calls.push({ date: group[0], dates: group.length > 1 ? group : undefined, ok: Boolean(r.ok), status: r.status == null ? null : r.status });
    if (!r.ok) return { ok: false, code: r.code, error: r.reason || '아고다 내부 API 적용에 실패했습니다.', steps };
  }
  return { ok: true, steps };
}

// 날짜 셀(글자)만 뽑는다. data-date 속성이 있으면 그 값을 그대로 쓴다.
const SCRAPE = `(() => {
  const out = [];
  const seen = new Set();
  const push = (el, dateAttr) => {
    if (!el || !__s.isVisible(el)) return;
    const lines = __s.leafLines(el);
    const t = (lines || []).join(' ');
    if (!/(Closed|Open|Sold out|left|Bookable|Unbookable|KRW|₩|원)/i.test(t)) return;
    const key = (dateAttr || '') + '|' + t.slice(0, 80);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ date: dateAttr || null, lines });
  };
  [...document.querySelectorAll('[data-date]')].forEach((el) => push(el, el.getAttribute('data-date')));
  if (!out.length) [...document.querySelectorAll('td,[role="gridcell"]')].forEach((el) => push(el, null));
  return { url: location.href, title: document.title, cells: out };
})()`;

const LOGIN_CHECK = `(() => {
  const t = (document.body ? document.body.innerText : '') || '';
  return { url: location.href, hasPw: !!document.querySelector('input[type="password"]'), onLogin: /login|signin/i.test(location.href), venue: /84905909|Haemil|해밀|ARI|Calendar/i.test(t) };
})()`;

const MONTH_SHOWN = `(() => {
  const t = __s.bodyText();
  const m = /(January|February|March|April|May|June|July|August|September|October|November|December)\\s*(\\d{4})/i.exec(t);
  if (!m) return null;
  const names = ['january','february','march','april','may','june','july','august','september','october','november','december'];
  return m[2] + '-' + String(names.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0');
})()`;

async function isLoggedIn(page) {
  try {
    const r = await page.eval(LOGIN_CHECK);
    if (!r) return { ok: false, reason: '아고다 포털을 읽지 못했습니다.' };
    if (r.onLogin || (r.hasPw && !r.venue)) return { ok: false, reason: '아고다 파트너 포털 로그인 화면입니다(세션 만료).' };
    if (!r.venue) return { ok: false, reason: '아고다 ARI 달력 화면이 확인되지 않습니다.' };
    return { ok: true, url: r.url };
  } catch (err) {
    return { ok: false, reason: `아고다 포털 접속 실패: ${err.message}` };
  }
}

// 아고다 로그인: 이메일 보안 링크/추가 인증이 붙는다 → 자동 로그인하지 않는다.
// (guards.js 가 '직접 로그인 안내'로 바꿔 준다. 여기서는 이유만 정확히 남긴다.)
async function login() {
  return {
    ok: false,
    code: 'manual_login_required',
    reason: '아고다 파트너 포털은 이메일 인증(보안 로그인 링크)이 필요해 자동 로그인을 켜지 않았습니다. 실행기 PC에서 한 번 직접 로그인해 주세요.',
    hint: 'portal.agoda.com 에서 이메일로 받은 보안 링크를 눌러 로그인하면 그 브라우저 프로필의 세션이 유지됩니다.',
  };
}

async function openCalendar(page, month) {
  try {
    await page.goto(URL_CALENDAR, { settleMs: 3500 });
  } catch (err) {
    return { ok: false, code: 'ui_changed', error: `아고다 포털을 열지 못했습니다: ${err.message}` };
  }
  const check = await isLoggedIn(page);
  if (!check.ok) return { ok: false, code: 'session_expired', error: check.reason, url: check.url };
  // 요청한 달이 아니면 한 번만 달을 넘겨 본다(무한 클릭 금지).
  let shown = null;
  try { shown = await page.eval(MONTH_SHOWN); } catch (_) { shown = null; }
  if (shown && month && shown !== month) {
    const forward = shown < month;
    await helpers.clickByText(page, forward ? ['›', '>', 'Next'] : ['‹', '<', 'Previous'], { last: forward });
    try { await page.waitFor('true', { timeoutMs: 1500 }); } catch (_) { /* 무시 */ }
    try { shown = await page.eval(MONTH_SHOWN); } catch (_) { /* 무시 */ }
  }
  return { ok: true, url: check.url, shownMonth: shown || null };
}

// 한 달치 현황 읽기 — 내부 API/캡처 우선, 없으면 DOM 스크래핑 폴백.
async function readMonth(page, { month, api } = {}) {
  const apiConfig = internalApi.resolveApiConfig('agoda', { api });
  await internalApi.ensureCapture(page);
  const opened = await openCalendar(page, month);
  if (!opened.ok) return { ok: false, code: opened.code, error: opened.error, url: opened.url };

  const viaApi = await readViaApi(page, { month, apiConfig });
  if (viaApi.ok) {
    let href = opened.url;
    try { if (typeof page.url === 'function') href = (await page.url()) || href; } catch (_) { /* 무시 */ }
    return {
      ok: true, month, days: viaApi.days, url: href || opened.url,
      source: 'internal-api', via: viaApi.via, endpoint: viaApi.endpoint || null, shownMonth: opened.shownMonth || null,
    };
  }
  if (viaApi.code && internalApi.isBlockingCode(viaApi.code)) {
    return { ok: false, code: viaApi.code, error: viaApi.error || '아고다 로그인 세션이 만료되었습니다.', via: 'internal-api', url: opened.url };
  }

  const raw = await page.eval(SCRAPE);
  const days = {};
  let parsedCells = 0;
  for (const cell of (raw && raw.cells) || []) {
    const dateAttr = cell && typeof cell.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(cell.date) ? cell.date.slice(0, 10) : null;
    const day = dateAttr ? Number(dateAttr.slice(8, 10)) : parsers.dayOf(cell.lines, { month });
    if (!day) continue;
    const date = dateAttr || `${month}-${String(day).padStart(2, '0')}`;
    const products = productsOf(cell.lines);
    if (!products.length) continue;
    if (!days[date]) days[date] = { products: [] };
    days[date].products.push(...products);
    parsedCells += 1;
  }
  if (parsedCells === 0) {
    const shown = opened.shownMonth || null;
    const mismatch = Boolean(shown && month && shown !== month);
    return {
      ok: false,
      code: mismatch ? 'month_mismatch' : 'ui_changed',
      error: mismatch
        ? `아고다 달력이 ${shown} 로 열려 있어 ${month} 상태를 읽지 못했습니다(달 이동 버튼 확인 필요).`
        : '아고다 ARI 달력에서 셀 상태를 읽지 못했습니다(구조 변경/차단 의심 — 이 서버에서 portal.agoda.com DOM 미수신 이력).',
      detail: String((raw && raw.title) || '') + ' / cells=' + ((raw && raw.cells && raw.cells.length) || 0),
      url: raw && raw.url,
    };
  }
  return { ok: true, month, days, url: (raw && raw.url) || opened.url, source: 'executor' };
}

// 한 셀 안에 객실이 여러 개 적혀 있을 수 있어 객실 이름 단위로 잘라 파싱한다.
function productsOf(lines) {
  const tokens = parsers.normLines(lines);
  const marks = [];
  tokens.forEach((tok, i) => {
    const room = roomOf(tok);
    if (room && String(tok).length <= 30) marks.push({ i, room });
  });
  if (!marks.length) return parsers.parseAgodaCell(lines, '객실', 'deluxe');
  const out = [];
  marks.forEach((mark, k) => {
    const end = k + 1 < marks.length ? marks[k + 1].i : tokens.length;
    const block = tokens.slice(mark.i, end);
    out.push(...parsers.parseAgodaCell(block, mark.room.name, mark.room.type));
  });
  return out;
}

async function selectDates(page, dates, month) {
  for (const d of dates) {
    if (!String(d).startsWith(month)) return { ok: false, reason: `${d}는 ${month} 달력이 아닙니다(한 달 단위로만 선택).` };
  }
  let sel = await helpers.selectDays(page, dates, month, { requireText: 'Closed|Open|left|Bookable|Unbookable|KRW|원' });
  let via = sel.via;
  if (!sel.ok) {
    sel = await helpers.selectDays(page, dates, month);
    via = sel.ok ? `${sel.via}-loose` : 'none';
  }
  return {
    ok: sel.ok,
    hits: sel.hits,
    via,
    reason: sel.ok ? null : `${month} 달력에서 날짜 칸을 찾지 못했습니다(화면 구조 변경 의심).`,
  };
}

// 오른쪽 패널(날짜를 고르면 뜨는 판매 설정)이 그려질 때까지 기다린다.
async function waitPanel(page) {
  try {
    await page.waitFor(`/(Remaining availability|Sell inclusive rate|Closed|Unbookable)/i.test(__s.bodyText())`, { timeoutMs: 9000, label: '아고다 판매 패널' });
    return true;
  } catch (_) {
    return false;
  }
}

async function savePanel(page, steps) {
  const clicked = await helpers.clickByText(page, ['Save', 'SAVE', '저장', 'Apply'], { scope: helpers.PANEL_SCOPE, last: true });
  const viaPanel = Boolean(clicked && clicked.clicked);
  if (!viaPanel) {
    const body = await helpers.clickByText(page, ['Save', '저장'], { last: true });
    if (!body || !body.clicked) {
      return { ok: false, error: `아고다 저장(Save) 버튼을 찾지 못했습니다(${helpers.evidenceLine(await helpers.evidence(page))}).` };
    }
    steps.save = body.label || 'Save';
  } else {
    steps.save = clicked.label || 'Save';
    steps.saveScope = clicked.scope || 'panel';
  }
  try { await page.waitFor('true', { timeoutMs: 1500 }); } catch (_) { /* 무시 */ }
  steps.confirmed = await helpers.confirmDialog(page, ['Save', 'OK', '확인', '적용', '예']);
  try { await page.waitFor('true', { timeoutMs: 2500 }); } catch (_) { /* 무시 */ }
  return { ok: true };
}

// 패널에서 객실 하나(대표 규칙)를 열거나 닫고, 잔여 수·요금을 넣는다.
// 반환: { ok, steps } 또는 { ok:false, code, error }
async function applyPanel(page, { open, allotment, price }) {
  const steps = { open: open == null ? null : open, allotment: allotment == null ? null : allotment, price: price == null ? null : price };
  if (open === false) {
    const tog = await helpers.chooseToggle(page, ['Closed', 'Close', 'Unbookable', '판매 중지', '마감']);
    if (!tog.chosen) {
      const btn = await helpers.clickByText(page, ['Closed', 'Close'], { scope: helpers.PANEL_SCOPE, exact: true });
      if (!btn || !btn.clicked) {
        return { ok: false, code: 'ui_changed', error: `아고다 판매 패널에서 'Closed'(닫기)를 찾지 못했습니다(${helpers.evidenceLine(await helpers.evidence(page))}).` };
      }
      steps.closeVia = btn.label;
    } else {
      steps.closeVia = `${tog.kind}:${tog.label}`;
    }
  } else if (open === true) {
    const tog = await helpers.chooseToggle(page, ['Open', 'Bookable', '판매']);
    if (!tog.chosen) {
      const btn = await helpers.clickByText(page, ['Open'], { scope: helpers.PANEL_SCOPE, exact: true });
      if (!btn || !btn.clicked) {
        return { ok: false, code: 'ui_changed', error: `아고다 판매 패널에서 'Open'(열기)을 찾지 못했습니다(${helpers.evidenceLine(await helpers.evidence(page))}).` };
      }
      steps.openVia = btn.label;
    } else {
      steps.openVia = `${tog.kind}:${tog.label}`;
    }
  }
  if (allotment != null) {
    const filled = await helpers.fillNear(page, ['Remaining availability', 'Remaining', 'availability'], allotment);
    if (!filled.filled) {
      return { ok: false, code: 'ui_changed', error: `아고다 'Remaining availability'(잔여 객실 수) 입력칸을 찾지 못했습니다(${helpers.evidenceLine(await helpers.evidence(page))}).` };
    }
    steps.allotmentFilled = filled.label || 'Remaining availability';
  }
  if (price != null) {
    const filled = await helpers.fillNear(page, ['Sell inclusive rate', 'Rate', 'rate', '요금'], price);
    if (!filled.filled) {
      return { ok: false, code: 'ui_changed', error: `아고다 'Sell inclusive rate'(요금) 입력칸을 찾지 못했습니다(${helpers.evidenceLine(await helpers.evidence(page))}).` };
    }
    steps.priceFilled = filled.label || 'Sell inclusive rate';
    steps.note = '요금제가 닫혀 있으면 잔여 수가 있어도 예약 불가로 남습니다 — 재조회에서 Bookable 인지 확인합니다.';
  }
  const saved = await savePanel(page, steps);
  if (!saved.ok) return { ok: false, code: 'ui_changed', error: saved.error };
  return { ok: true, steps };
}

// 실행 후 다시 읽어 확인 — 사이트가 실제로 바뀐 경우에만 applied:true
async function verify(page, { dates, rules, month, api } = {}) {
  const after = await readMonth(page, { month, api });
  const verify = [];
  if (!after.ok) {
    return { after, verify: [], unknown: true, why: after.error };
  }
  for (const date of dates) {
    const day = after.days[date];
    if (!day) { verify.push({ date, ok: false, reason: '다시 읽은 값에 날짜가 없음' }); continue; }
    for (const [type, rule] of Object.entries(rules || {})) {
      const prods = (day.products || []).filter((p) => p.type === type);
      if (!prods.length) { verify.push({ date, type, ok: true, reason: '이 채널에 없는 상품(적용 대상 아님)' }); continue; }
      if (rule.open === false && !prods.every((p) => p.open === false)) verify.push({ date, type, ok: false, reason: '아직 닫히지 않음' });
      else if (rule.open === true && !prods.some((p) => p.open === true)) verify.push({ date, type, ok: false, reason: '아직 열리지 않음' });
      else if (rule.price != null && !prods.some((p) => p.price === rule.price)) verify.push({ date, type, ok: false, reason: '금액 미반영' });
      else if (rule.allotment != null && !prods.some((p) => p.remaining === rule.allotment)) verify.push({ date, type, ok: false, reason: '객실 수 미반영' });
      else verify.push({ date, type, ok: true });
    }
  }
  return { after, verify, unknown: false };
}

// 작업 실행 — 반드시 '실행 후 다시 읽어' 확인한다.
async function apply(page, { dates, rules, allowWrite, month, api } = {}) {
  if (!allowWrite) return { ok: false, code: 'not_allowed', error: '쓰기 허용(--allow-live)이 없어 실행하지 않았습니다.' };
  const types = Object.keys(rules || {});
  if (types.length === 0) return { ok: false, code: 'no_rules', error: '바꿀 항목이 없습니다.' };
  const opens = types.filter((t) => rules[t].open === true).length;
  const closes = types.filter((t) => rules[t].open === false).length;
  if (opens > 0 && closes > 0) {
    return { ok: false, code: 'unsupported_mix', error: '아고다는 한 번에 열기와 닫기를 섞어 적용할 수 없습니다(타입별로 나눠 실행).' };
  }
  const monthOf = month || String(dates[0]).slice(0, 7);
  const apiConfig = internalApi.resolveApiConfig('agoda', { api });
  await internalApi.ensureCapture(page);
  const opened = await openCalendar(page, monthOf);
  if (!opened.ok) return { ok: false, code: opened.code, error: opened.error };
  // 아고다에 올린 객실은 1개(미니룸) — 숫자가 필요한 대표 규칙 1개를 적용한다.
  const primary = Object.keys(rules).find((t) => rules[t].allotment != null || rules[t].price != null) || types[0];
  const rule = rules[primary] || {};

  // 내부 API 쓰기 템플릿이 설정되어 있으면 클릭 없이 먼저 시도한다(성공도 재조회로 확인).
  if (apiConfig && apiConfig.update && apiConfig.update.url) {
    const apiWrite = await applyViaApi(page, { dates, rule, apiConfig, month: monthOf });
    if (apiWrite.ok) {
      const v = await verify(page, { dates, rules, month: monthOf, api });
      const allOk = v.verify.length > 0 && v.verify.every((x) => x.ok);
      return {
        ok: true, applied: allOk,
        evidence: {
          live: v.after && v.after.ok ? { month: monthOf, days: v.after.days, url: v.after.url, source: v.after.source || 'executor' } : null,
          verification: v.verify,
          steps: { ...apiWrite.steps, appliedType: primary, rules },
          note: allOk
            ? '내부 API로 반영했고 재조회에서 변경이 확인되었습니다.'
            : (v.unknown
              ? `내부 API로 반영했지만 아고다 포털을 다시 읽지 못해 확인하지 못했습니다 — ${v.why || ''} 아고다 파트너 포털에서 눈으로 확인해 주세요.`
              : '내부 API로 반영했지만 재조회에서 확인되지 않았습니다 — 요금제(Open·요금)까지 확인해 주세요.'),
        },
      };
    }
    if (internalApi.isBlockingCode(apiWrite.code)) {
      return { ok: false, code: apiWrite.code, error: apiWrite.error || '아고다 내부 API 적용에 실패했습니다.', partial: { steps: apiWrite.steps || null } };
    }
    // endpoint_missing·api_error → 아래 DOM 클릭 경로로 폴백
  }

  const sel = await selectDates(page, dates, monthOf);
  if (!sel.ok) {
    return {
      ok: false, code: 'select_failed', error: sel.reason || '아고다 달력에서 날짜를 선택하지 못했습니다.',
      evidence: await helpers.evidence(page),
    };
  }
  const panel = await waitPanel(page);
  if (!panel) {
    return {
      ok: false, code: 'ui_changed',
      error: `날짜를 골랐지만 아고다 판매 패널이 뜨지 않았습니다(${helpers.evidenceLine(await helpers.evidence(page))}).`,
      detail: '패널에 Remaining availability / Save 가 없습니다.',
      partial: { selected: sel.hits, selectedVia: sel.via },
    };
  }
  // 대표 규칙(위에서 고른 primary/rule)을 패널에 적용한다.
  const done = await applyPanel(page, { open: rule.open, allotment: rule.allotment, price: rule.price });
  if (!done.ok) {
    return { ok: false, code: done.code, error: done.error, partial: { selected: sel.hits, selectedVia: sel.via, steps: done.steps || null } };
  }
  const v = await verify(page, { dates, rules, month: monthOf, api });
  const allOk = v.verify.length > 0 && v.verify.every((x) => x.ok);
  const evidence = {
    live: v.after && v.after.ok ? { month: monthOf, days: v.after.days, url: v.after.url, source: v.after.source || 'executor' } : null,
    verification: v.verify,
    steps: { ...done.steps, selected: sel.hits, selectedVia: sel.via, appliedType: primary, rules },
    note: allOk
      ? '실행 후 재조회에서 변경이 확인되었습니다.'
      : (v.unknown
        ? `실행(저장)은 했지만 아고다 포털을 이 서버에서 다시 읽지 못해 확인하지 못했습니다 — ${v.why || ''} 아고다 파트너 포털에서 눈으로 확인해 주세요.`
        : '실행했지만 재조회에서 확인되지 않았습니다 — 요금제(Open·요금)까지 확인해 주세요.'),
  };
  return { ok: true, applied: allOk, evidence };
}

module.exports = {
  id: 'agoda', name: '아고다', kind: 'ota',
  partnerUrl: URL_CALENDAR,
  loginUrl: 'https://portal.agoda.com/',
  capabilities: CAPABILITIES,
  calendarUrl: () => URL_CALENDAR,
  isLoggedIn, login, readMonth, apply,
};
