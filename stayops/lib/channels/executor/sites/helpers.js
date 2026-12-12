// StayOps — 실행기 공통 페이지 조작 도우미.
//
// 사이트마다 버튼 태그(button/a/[role=button]/input)와 달력 칸 구조가 달라서,
// '글자로 누르기'와 '날짜 칸 고르기'를 한 곳에 모아 5개 어댑터가 같은 방식으로 시도한다.
//  - 모두 실패하면 화면에 보이는 버튼 글자를 evidence로 돌려준다(화면 개편 진단용).
//  - 날짜는 data-date 속성을 먼저 보고, 없으면 달력 칸의 첫 글자(1~31)로 고른다.
//
// 2026-12-12 추가(아고다·꿀스테이·네이버 쓰기):
//  - clickByText 에 scope(패널/모달 안에서만 찾기)를 붙였다. 오른쪽 패널의 [Save] 를
//    페이지 다른 곳의 같은 글자 대신 패널 안에서 누르기 위해서다.
//  - chooseToggle: 라디오/체크박스(Open·Closed·숙박 만실 같은)를 글자로 고른다.
//  - fillNear: 'Remaining availability' 처럼 입력칸 옆 글자로 값을 넣는다.
//  - evidence: 실패했을 때 지금 화면의 버튼 글자·본문 일부를 그대로 돌려준다.
//    (실기기에서 한 번만 보고 셀렉터를 고칠 수 있게 — 추측으로 성공 꾸미지 않는다.)
'use strict';

const pageAgent = require('../page-agent');

// ---- 페이지 도구(__s) 재주입 -------------------------------------------------
// 2026-12-12 haemil 실서버: '직접 로그인' 창(cdp.attach)에서 자동 입력이
//  `ReferenceError: __s is not defined` 로 통째로 실패했다. 원인은 페이지가 한 번 다시
//  그려질 때(__s 가 지워질 때) 페이지 도구가 사라지는 것이었다.
//  → 부르기 전에 한 번 확인해 없으면 넣고, `__s` 오류가 나면 넣고 **한 번 더** 시도한다.
//  (cdp.bindPage 도 새 문서마다 넣지만, 그 경로를 쓰지 않는 호출도 있어 여기서도 막는다.)
const AGENT_PRESENT = '(typeof window.__s !== "undefined" && window.__s && window.__s.version === 3)';
function missingAgent(err) {
  const m = String((err && err.message) || err || '');
  if (/__s is not defined|__s is not a function/.test(m)) return true;
  return /Cannot read propert.*of undefined \(reading '(isVisible|clickEl|setValue|bodyText|dialog|norm|textOf|all|byText)'\)/.test(m);
}
async function ensureAgent(page) {
  try {
    if ((await page.eval(AGENT_PRESENT)) === true) return false;
  } catch (_) { /* 새 문서 로딩 중 — 그대로 넣는다 */ }
  await page.eval(pageAgent.SOURCE);
  return true;
}
async function evalWithAgent(page, expression, { retries = 1 } = {}) {
  let lastErr = null;
  for (let i = 0; i <= retries; i += 1) {
    try {
      return await page.eval(expression);
    } catch (err) {
      lastErr = err;
      if (i >= retries || !missingAgent(err)) throw err;
      try { await ensureAgent(page); } catch (_) { /* 다시 넣지 못하면 원래 오류를 돌려준다 */ }
    }
  }
  throw lastErr;
}

const PANEL_SCOPE = ['[role="dialog"]', 'aside', '[class*="drawer"]', '[class*="Drawer"]', '[class*="panel"]', '[class*="Panel"]', '[class*="side"]', '[class*="Side"]'];

function scopeExpr(scope) {
  const list = scope == null ? [] : (Array.isArray(scope) ? scope : [scope]);
  return JSON.stringify(list);
}

// labels 중 하나를 글이 포함된 버튼/링크에서 찾아 누른다.
// scope 를 주면 그 안에서 먼저 찾고, 없으면 문서 전체에서 찾는다.
// avoid: 이 글자가 들어간 버튼은 건너뛴다 — 예) '숙박 판매'를 찾을 때 '숙박 판매설정'을 누르지 않게.
// 반환: { clicked:true, label } 또는 { clicked:false, labels:[보이는 버튼 글자…] }
async function clickByText(page, labels, { exact = false, scope = null, last = false, avoid = null } = {}) {
  const list = (Array.isArray(labels) ? labels : [labels]).map((x) => String(x)).filter(Boolean);
  const avoidList = (avoid == null ? [] : (Array.isArray(avoid) ? avoid : [avoid])).map((x) => String(x)).filter(Boolean);
  const script = `(() => {
    const labels = ${JSON.stringify(list)};
    const avoids = ${JSON.stringify(avoidList)};
    const exact = ${exact ? 'true' : 'false'};
    const last = ${last ? 'true' : 'false'};
    const scopes = ${scopeExpr(scope)};
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const sel = 'button,a,[role="button"],input[type="submit"],input[type="button"],label';
    const visible = (root) => [...root.querySelectorAll(sel)].filter((el) => __s.isVisible(el));
    const pick = (nodes) => {
      for (const label of labels) {
        const hits = nodes.filter((el) => {
          const t = norm(el.innerText || el.value || '');
          if (avoids.some((a) => t.includes(a))) return false;
          return exact ? t === label : t.includes(label);
        });
        if (hits.length) return { el: last ? hits[hits.length - 1] : hits[0], label };
      }
      return null;
    };
    for (const s of scopes) {
      const root = [...document.querySelectorAll(s)].filter(__s.isVisible).pop();
      if (!root) continue;
      const hit = pick(visible(root));
      if (hit) { __s.clickEl(hit.el); return { clicked: true, label: hit.label, scope: s }; }
    }
    const nodes = visible(document);
    const hit = pick(nodes);
    if (hit) { __s.clickEl(hit.el); return { clicked: true, label: hit.label }; }
    return { clicked: false, labels: nodes.map((el) => norm(el.innerText || el.value || '')).filter(Boolean).slice(0, 25) };
  })()`;
  const r = await evalWithAgent(page, script);
  return r && typeof r === 'object' ? r : { clicked: false, labels: [] };
}

// 라디오·체크박스·토글을 글자로 고른다(아고다 Open/Closed, 꿀스테이 만실 체크 등).
// 1) input[type=radio|checkbox] 의 label[for]·closest label·주변 글자
// 2) 그래도 없으면 글자가 정확히 같은 button/span/li/label
// 반환: { chosen:true, label, kind } 또는 { chosen:false, labels:[보이는 글자…] }
async function chooseToggle(page, labels, { scope = PANEL_SCOPE } = {}) {
  const list = (Array.isArray(labels) ? labels : [labels]).map((x) => String(x)).filter(Boolean);
  const script = `(() => {
    const labels = ${JSON.stringify(list)};
    const scopes = ${scopeExpr(scope)};
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const lower = (s) => norm(s).toLowerCase();
    const roots = [];
    for (const s of scopes) {
      const root = [...document.querySelectorAll(s)].filter(__s.isVisible).pop();
      if (root) roots.push(root);
    }
    roots.push(document.body);
    for (const root of roots) {
      const inputs = [...root.querySelectorAll('input[type="radio"],input[type="checkbox"]')].filter(__s.isVisible);
      for (const label of labels) {
        const want = lower(label);
        const hit = inputs.find((inp) => {
          const id = inp.getAttribute('id');
          const lab = (id && document.querySelector('label[for="' + id + '"]')) || (inp.closest ? inp.closest('label') : null);
          const own = lower((lab && lab.innerText) || '') + ' ' + lower(inp.getAttribute('aria-label') || '');
          if (own.includes(want)) return true;
          let p = inp.parentElement;
          for (let i = 0; i < 3 && p; i += 1) {
            if (lower(p.innerText || '').includes(want)) return true;
            p = p.parentElement;
          }
          return false;
        });
        if (hit) {
          if (!hit.checked) __s.clickEl(hit);
          return { chosen: true, label, kind: 'input' };
        }
      }
    }
    // 글자만 있는 토글(버튼/스팬) — 정확히 같은 글자만 고른다(셀 글자 오클릭 방지)
    for (const root of roots) {
      const nodes = [...root.querySelectorAll('button,[role="button"],label,span,li')].filter(__s.isVisible);
      for (const label of labels) {
        const hit = nodes.find((el) => lower(el.innerText) === lower(label));
        if (hit) { __s.clickEl(hit); return { chosen: true, label, kind: 'text' }; }
      }
    }
    const shown = [...document.querySelectorAll('button,[role="button"]')].filter(__s.isVisible)
      .map((el) => norm(el.innerText)).filter(Boolean).slice(0, 20);
    return { chosen: false, labels: shown };
  })()`;
  const r = await evalWithAgent(page, script);
  return r && typeof r === 'object' ? r : { chosen: false, labels: [] };
}

// 입력칸에 값을 넣는다 — placeholder·aria-label·name·주변 글자로 찾는다.
// 반환: { filled:true, label, kind:'near'|'index', index } 또는 { filled:false, inputs:[…] }
async function fillNear(page, labels, value, { scope = PANEL_SCOPE, index = null, type = null } = {}) {
  const list = (Array.isArray(labels) ? labels : [labels]).map((x) => String(x)).filter(Boolean);
  const script = `(() => {
    const labels = ${JSON.stringify(list)};
    const value = ${JSON.stringify(String(value))};
    const index = ${index == null ? 'null' : String(Number(index))};
    const type = ${JSON.stringify(type)};
    const scopes = ${scopeExpr(scope)};
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const lower = (s) => norm(s).toLowerCase();
    const roots = [];
    for (const s of scopes) {
      const root = [...document.querySelectorAll(s)].filter(__s.isVisible).pop();
      if (root) roots.push(root);
    }
    roots.push(document.body);
    const inputs = (root) => [...root.querySelectorAll(type ? 'input[type="' + type + '"]' : 'input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]),textarea')]
      .filter((el) => __s.isVisible(el) && !el.disabled && !el.readOnly);
    for (const root of roots) {
      const list = inputs(root);
      for (const label of labels) {
        const want = lower(label);
        const hit = list.find((inp) => {
          const attrs = lower([inp.getAttribute('placeholder'), inp.getAttribute('aria-label'), inp.getAttribute('title'), inp.getAttribute('name')].map(norm).join(' '));
          if (attrs.includes(want)) return true;
          let p = inp.parentElement;
          for (let i = 0; i < 5 && p; i += 1) {
            if (lower(p.innerText || '').includes(want)) return true;
            p = p.parentElement;
          }
          return false;
        });
        if (hit) { __s.setValue(hit, value); return { filled: true, label, kind: 'near', previous: hit.value }; }
      }
      if (index != null && list[index]) {
        const el = list[index];
        __s.setValue(el, value);
        return { filled: true, label: null, kind: 'index', index };
      }
    }
    const fallback = inputs(document.body);
    return { filled: false, inputs: fallback.map((i) => norm(i.getAttribute('placeholder') || i.getAttribute('name') || '')).filter(Boolean).slice(0, 15) };
  })()`;
  const r = await evalWithAgent(page, script);
  return r && typeof r === 'object' ? r : { filled: false, inputs: [] };
}

// 표·목록의 한 줄(객실 이름이 적힌 행) 안 입력칸에 값을 넣는다.
// 꿀스테이·네이버처럼 '객실 이름 + 수량·금액 입력칸' 표가 있는 화면용.
// 반환: { filled:true, row, label } 또는 { filled:false, rows:[찾은 행 글자…] }
async function fillRow(page, { rowLabels = [], inputLabels = [], value, index = 0, scope = PANEL_SCOPE } = {}) {
  const rows = (Array.isArray(rowLabels) ? rowLabels : [rowLabels]).map((x) => String(x)).filter(Boolean);
  const cols = (Array.isArray(inputLabels) ? inputLabels : [inputLabels]).map((x) => String(x)).filter(Boolean);
  const script = `(() => {
    const rowLabels = ${JSON.stringify(rows)};
    const inputLabels = ${JSON.stringify(cols)};
    const value = ${JSON.stringify(String(value))};
    const index = ${Number(index) || 0};
    const scopes = ${scopeExpr(scope)};
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const lower = (s) => norm(s).toLowerCase();
    const roots = [];
    for (const s of scopes) {
      const root = [...document.querySelectorAll(s)].filter(__s.isVisible).pop();
      if (root) roots.push(root);
    }
    roots.push(document.body);
    for (const root of roots) {
      const blocks = [...root.querySelectorAll('tr,li,div')].filter((el) => __s.isVisible(el));
      for (const label of rowLabels) {
        const want = lower(label);
        const hit = blocks.find((el) => {
          if (!lower(el.innerText || '').includes(want)) return false;
          return [...el.querySelectorAll('input,textarea')].some((i) => __s.isVisible(i));
        });
        if (!hit) continue;
        const inputs = [...hit.querySelectorAll('input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]),textarea')]
          .filter((i) => __s.isVisible(i) && !i.disabled && !i.readOnly);
        if (!inputs.length) continue;
        let target = null;
        for (const col of inputLabels) {
          const w = lower(col);
          target = inputs.find((inp) => {
            const attrs = lower([inp.getAttribute('placeholder'), inp.getAttribute('aria-label'), inp.getAttribute('name'), inp.getAttribute('title')].map(norm).join(' '));
            if (attrs.includes(w)) return true;
            let p = inp.parentElement;
            for (let i = 0; i < 3 && p && p !== hit; i += 1) { if (lower(p.innerText || '').includes(w)) return true; p = p.parentElement; }
            return false;
          }) || null;
          if (target) break;
        }
        if (!target) target = inputs[Math.min(index, inputs.length - 1)];
        __s.setValue(target, value);
        return { filled: true, row: label, label: norm(target.getAttribute('placeholder') || target.getAttribute('name') || ''), index: inputs.indexOf(target) };
      }
    }
    const shown = [...document.querySelectorAll('tr,li')].filter(__s.isVisible).map((el) => norm(el.innerText || '').slice(0, 60)).filter(Boolean).slice(0, 10);
    return { filled: false, rows: shown };
  })()`;
  const r = await evalWithAgent(page, script);
  return r && typeof r === 'object' ? r : { filled: false, rows: [] };
}

// 공통 로그인 폼 채우기 — '아이디 칸'을 숨은 칸(휴대폰 인증 등)과 헷갈리지 않게 고른다.
// (2026-12-12 여기어때 「아이디를 입력해주세요」 실패 원인 수정)
// 반환: { ok:true, idName, idPlaceholder, pwLength, why } 또는 { ok:false, code, reason, inputs }
async function fillLogin(page, { loginId, password } = {}) {
  const loginForm = require('../login-form');
  // 페이지 도구(__s)가 없으면 먼저 넣는다 — 없이 돌리면 ReferenceError 로 통째로 실패한다.
  try { await ensureAgent(page); } catch (_) { /* 아래 evalWithAgent 가 다시 시도한다 */ }
  const desc = await evalWithAgent(page, `(() => {
    return [...document.querySelectorAll('input')].map((el, i) => ({
      index: i,
      type: String(el.type || 'text').toLowerCase(),
      name: el.name || '',
      placeholder: el.placeholder || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      visible: __s.isVisible(el),
      disabled: Boolean(el.disabled),
      readOnly: Boolean(el.readOnly),
    }));
  })()`);
  const pick = loginForm.pickLoginFields(Array.isArray(desc) ? desc : []);
  if (pick.id == null || pick.pw == null) {
    return {
      ok: false, code: 'ui_changed',
      reason: '로그인 화면에서 아이디/비밀번호 입력칸을 찾지 못했습니다(화면 개편 의심).',
      inputs: (Array.isArray(desc) ? desc : []).filter((i) => i.visible).slice(0, 10),
    };
  }
  const r = await evalWithAgent(page, `(() => {
    const all = [...document.querySelectorAll('input')];
    const idEl = all[${pick.id}];
    const pwEl = all[${pick.pw}];
    if (!idEl || !pwEl) return null;
    __s.setValue(idEl, ${JSON.stringify(String(loginId))});
    __s.setValue(pwEl, ${JSON.stringify(String(password))});
    return { idValue: idEl.value, idName: idEl.name || '', idPlaceholder: idEl.placeholder || '', pwLength: String(pwEl.value || '').length };
  })()`);
  if (!r) return { ok: false, code: 'ui_changed', reason: '로그인 입력칸을 읽지 못했습니다.', inputs: [] };
  if (r.idValue !== String(loginId)) {
    return {
      ok: false, code: 'id_not_filled',
      reason: `아이디 칸(${r.idName || r.idPlaceholder || `input#${pick.id}`})에 값이 들어가지 않았습니다 — 사이트가 입력을 되돌렸습니다.`,
      hint: pick.why === 'before-password' ? '아이디 칸 후보가 비밀번호 앞 칸으로 잡혔습니다.' : null,
      inputs: (Array.isArray(desc) ? desc : []).filter((i) => i.visible).slice(0, 10),
    };
  }
  return { ok: true, idName: r.idName, idPlaceholder: r.idPlaceholder, pwLength: r.pwLength, why: pick.why };
}

// 로그인 직후 화면에 남아 있는 오류 문구를 읽는다(예: "아이디를 입력해주세요.").
async function loginErrorText(page) {
  try {
    const r = await evalWithAgent(page, `(() => {
      const t = __s.bodyText();
      const m = /([^\\n]{0,40}(?:입력\s*해\s*주세요|입력해주세요|일치하지|틀렸|확인해\s*주세요|오류|잠겨|잠겼)[^\\n]{0,60})/.exec(t);
      return (m ? m[1] : t.slice(0, 160)) || '';
    })()`);
    return String(r || '').slice(0, 160);
  } catch (_) {
    return '';
  }
}

// ---- 로그인 폼 제출(실제 마우스 클릭 → Enter → JS 폴백) ------------------------
// 2026-12-12 haemil 실서버: 네이버 nidlogin.login 은 아이디·비밀번호가 채워진 채
// 로그인 화면에 그대로 남고 login_failed 가 났다. 원인은 **폼 제출이 일어나지 않은 것** —
// 페이지 스크립트로 만든 합성 클릭(dispatchEvent(new MouseEvent('click')))은 브라우저가
// 진짜 사용자 입력으로 보지 않아서, `<button type="button">` + JS 핸들러 구조의
// 로그인 버튼에서는 아무 일도 일어나지 않는다.
// 실제 네이버 화면(2026-12-12 브라우저로 확인): form[name=frmNIDLogin] 안에 #id·#pw 가 있고,
//   로그인 버튼은 button#loginBtn_row(type=button, 보임) / button#loginBtn_column(숨김).
//   → ① 버튼 중심 좌표를 구해 CDP 실제 마우스 클릭(Input.dispatchMouseEvent)
//     ② 화면이 그대로면 #pw 포커스 + Enter 키(Input.dispatchKeyEvent)
//     ③ 그래도 그대로면 btn.click() / form.requestSubmit() 폴백
// 남기는 증거는 **어느 경로로 눌렀는지(clicked) · 클릭 후 URL(afterUrl) · 화면 오류 요소 글자(errorText)**
// 세 가지뿐이다(페이지 본문 전체를 덤프하지 않는다).
const LOGIN_SUBMIT_SELECTORS = ['#loginBtn_row', '#loginBtn_column', '#log\\.login', 'button[type="submit"]', 'input[type="submit"]'];
const LOGIN_SUBMIT_LABELS = ['로그인', '로그인하기', 'Sign in', 'Log in'];
// 화면의 '오류 안내' 요소만 고른다 — 보이는 것이고 글자가 짧은 것만(본문 덤프 방지).
const LOGIN_ERROR_SELECTORS = ['#err_common', '.form_message.error', '.form_message', '[role="alert"]', '[class*="error_message"]', '[class*="error"]'];

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function submitLabel(sel, id, text) {
  if (id) return `button#${id}`;
  const t = String(text || '').slice(0, 20);
  if (t) return `button:${t}`;
  return `selector:${sel}`;
}

// 제출 버튼을 찾아 화면 좌표까지 돌려준다.
// CSS 후보(네이버 #loginBtn_row 등)를 먼저 보고, 없으면 보이는 버튼 글자로 찾는다.
// 반환: { ok:true, label, tag, id, text, x, y, w, h, disabled } 또는 { ok:false, seen:[보이는 버튼 글자…] }
async function loginSubmitControl(page, { selectors = LOGIN_SUBMIT_SELECTORS, labels = LOGIN_SUBMIT_LABELS } = {}) {
  const r = await evalWithAgent(page, `(() => {
    const selectors = ${JSON.stringify(selectors)};
    const labels = ${JSON.stringify(labels)};
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const boxOf = (el) => {
      if (!el || !el.getBoundingClientRect) return null;
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) { /* 무시 */ }
      const r = el.getBoundingClientRect();
      if (!(r.width > 0) || !(r.height > 0)) return null;
      const st = getComputedStyle(el);
      if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity || 1) <= 0.05) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    };
    const describe = (el, sel) => {
      const box = boxOf(el);
      if (!box) return null;
      return {
        ok: true, selector: sel, tag: el.tagName, id: el.id || '',
        text: norm(el.innerText || el.value || '').slice(0, 30),
        disabled: Boolean(el.disabled), ...box,
      };
    };
    for (const sel of selectors) {
      let el = null;
      try { el = document.querySelector(sel); } catch (_) { el = null; }
      if (!el) continue;
      const d = describe(el, sel);
      if (d) return d;
    }
    const nodes = [...document.querySelectorAll('button,a,[role="button"],input[type="submit"],input[type="button"]')].filter(__s.isVisible);
    for (const label of labels) {
      const want = norm(label);
      const hit = nodes.find((n) => norm(n.innerText || n.value || '') === want)
        || nodes.find((n) => norm(n.innerText || n.value || '').includes(want));
      if (!hit) continue;
      const d = describe(hit, 'text:' + want);
      if (d) return d;
    }
    return { ok: false, seen: nodes.map((n) => norm(n.innerText || n.value || '')).filter(Boolean).slice(0, 12) };
  })()`);
  if (r && r.ok) {
    return { ...r, label: submitLabel(r.selector, r.id, r.text) };
  }
  return { ok: false, seen: (r && r.seen) || [] };
}

// 입력칸에 포커스를 준다(Enter 제출용). 반환: { ok, label }
async function focusField(page, { selectors = ['#pw', 'input[type="password"]'] } = {}) {
  const r = await evalWithAgent(page, `(() => {
    const selectors = ${JSON.stringify(selectors)};
    for (const sel of selectors) {
      let el = null;
      try { el = document.querySelector(sel); } catch (_) { el = null; }
      if (!el || !__s.isVisible(el)) continue;
      try { el.focus(); } catch (_) { /* 무시 */ }
      return { ok: document.activeElement === el, label: el.id ? '#' + el.id : sel, tag: el.tagName };
    }
    return { ok: false };
  })()`);
  return r && typeof r === 'object' ? r : { ok: false };
}

// 마지막 수단 — 페이지 안에서 버튼.click() → form.requestSubmit()/form.submit().
async function jsSubmitLogin(page, { selectors = LOGIN_SUBMIT_SELECTORS, labels = LOGIN_SUBMIT_LABELS } = {}) {
  const r = await evalWithAgent(page, `(() => {
    const selectors = ${JSON.stringify(selectors)};
    const labels = ${JSON.stringify(labels)};
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const findBtn = () => {
      for (const sel of selectors) {
        let el = null;
        try { el = document.querySelector(sel); } catch (_) { el = null; }
        if (el && __s.isVisible(el)) return el;
      }
      const nodes = [...document.querySelectorAll('button,a,[role="button"],input[type="submit"],input[type="button"]')].filter(__s.isVisible);
      for (const label of labels) {
        const want = norm(label);
        const hit = nodes.find((n) => norm(n.innerText || n.value || '') === want)
          || nodes.find((n) => norm(n.innerText || n.value || '').includes(want));
        if (hit) return hit;
      }
      return null;
    };
    const btn = findBtn();
    if (btn) {
      __s.clickEl(btn);
      return { clicked: 'js-click', target: btn.id ? 'button#' + btn.id : norm(btn.innerText || btn.value || '').slice(0, 20) };
    }
    const form = document.querySelector('form');
    if (form && typeof form.requestSubmit === 'function') {
      try { form.requestSubmit(); return { clicked: 'requestSubmit', target: form.getAttribute('name') || form.getAttribute('id') || 'form' }; } catch (_) { /* 아래로 */ }
    }
    if (form && typeof form.submit === 'function') {
      try { form.submit(); return { clicked: 'form-submit', target: form.getAttribute('name') || form.getAttribute('id') || 'form' }; } catch (_) { /* 없음 */ }
    }
    return { clicked: null };
  })()`);
  return r && typeof r === 'object' ? r : { clicked: null };
}

// 제출 직후 화면 상태 — 주소·비밀번호칸 유무·**오류 요소 글자만**.
// 본문 전체(innerText)는 읽지 않는다: evidence 가 길어지고 민감한 글자가 섞인다.
async function loginSubmitState(page, { errorSelectors = LOGIN_ERROR_SELECTORS } = {}) {
  let r = null;
  try {
    r = await evalWithAgent(page, `(() => {
      const errorSelectors = ${JSON.stringify(errorSelectors)};
      const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
      const seen = new Set();
      const texts = [];
      for (const sel of errorSelectors) {
        let list = [];
        try { list = [...document.querySelectorAll(sel)]; } catch (_) { list = []; }
        for (const el of list) {
          if (!__s.isVisible(el)) continue;
          const t = norm(el.innerText || el.textContent || '');
          if (!t || t.length > 120 || seen.has(t)) continue;
          seen.add(t);
          texts.push(t);
        }
      }
      return {
        url: location.href,
        hasPassword: !!document.querySelector('input[type="password"]'),
        errorText: texts.slice(0, 3).join(' / ').slice(0, 200) || null,
      };
    })()`);
  } catch (_) {
    // 제출 직후 페이지가 이동 중이면 eval 이 실패한다 — 던지지 않고 '모름'으로 돌려준다.
    return { url: null, hasPassword: null, errorText: null, moving: true };
  }
  if (r && typeof r === 'object') return r;
  return { url: null, hasPassword: null, errorText: null };
}

// 로그인 폼 제출 — 실제 마우스 클릭 → Enter → JS 폴백 순서로 시도하고,
// 어느 경로로 눌렀는지·클릭 후 URL·오류 요소 글자를 돌려준다.
// 반환: { clicked, method, attempts, afterUrl, errorText, changed }
//   clicked  예) 'mouse:button#loginBtn_row' / 'enter:#pw' / 'js-click' / 두 개를 이어 붙인 값 / null
async function submitLoginForm(page, {
  selectors = LOGIN_SUBMIT_SELECTORS,
  labels = LOGIN_SUBMIT_LABELS,
  passwordSelector = '#pw',
  waitMs = 8000,
  pollMs = 400,
} = {}) {
  const attempts = [];
  const before = await loginSubmitState(page);
  const startUrl = before.url;
  // 가짜 페이지(단위 테스트)는 page.send 가 없다 — 실제 입력을 보낼 수 없으니 기다리지 않고 JS 폴백으로 간다.
  const canReal = typeof page.send === 'function';
  let target = { ok: false, seen: [] };
  try { target = await loginSubmitControl(page, { selectors, labels }); } catch (_) { target = { ok: false, seen: [] }; }
  let clicked = null;
  let method = null;

  const waitChanged = async (ms) => {
    const deadline = Date.now() + ms;
    let last = before;
    while (Date.now() < deadline) {
      await sleepMs(pollMs);
      last = await loginSubmitState(page);
      // 페이지가 이동 중(eval 실패)이면 제출이 일어난 것으로 본다.
      if (last.moving) return { changed: true, state: last };
      if (last.url !== startUrl || last.errorText || last.hasPassword === false) return { changed: true, state: last };
    }
    return { changed: false, state: last };
  };

  // ① 실제 마우스 클릭(사람이 누르는 것과 같은 신뢰된 입력)
  if (canReal && target.ok) {
    const x = Math.round(target.x);
    const y = Math.round(target.y);
    try {
      if (typeof page.mouseClick === 'function') await page.mouseClick(x, y);
      else {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
      }
      clicked = `mouse:${target.label}`;
      method = 'mouse';
      attempts.push({ how: 'mouse', target: target.label, x, y });
      const w = await waitChanged(waitMs);
      if (w.changed) return { clicked, method: 'mouse', attempts, afterUrl: w.state.url, errorText: w.state.errorText, changed: true };
    } catch (err) {
      attempts.push({ how: 'mouse', error: String((err && err.message) || err).slice(0, 120) });
    }
  } else if (!target.ok) {
    attempts.push({ how: 'mouse', skipped: 'submit_button_not_found', seen: target.seen || [] });
  } else {
    attempts.push({ how: 'mouse', skipped: 'page.send 없음(실제 입력 불가)' });
  }

  // ② 비밀번호 칸 포커스 + Enter
  if (canReal) {
    let focused = { ok: false };
    try { focused = await focusField(page, { selectors: [passwordSelector, 'input[type="password"]'] }); } catch (_) { focused = { ok: false }; }
    if (focused.ok) {
      try {
        if (typeof page.pressKey === 'function') await page.pressKey('Enter');
        else {
          const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' };
          await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter });
          await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter, text: undefined, unmodifiedText: undefined });
        }
        clicked = clicked ? `${clicked}|enter` : `enter:${focused.label}`;
        method = 'enter';
        attempts.push({ how: 'enter', field: focused.label });
        const w = await waitChanged(Math.max(2000, Math.round(waitMs / 2)));
        if (w.changed) return { clicked, method: 'enter', attempts, afterUrl: w.state.url, errorText: w.state.errorText, changed: true };
      } catch (err) {
        attempts.push({ how: 'enter', error: String((err && err.message) || err).slice(0, 120) });
      }
    } else {
      attempts.push({ how: 'enter', skipped: 'password_field_not_found' });
    }
  }

  // ③ 페이지 안 폴백 — btn.click() / form.requestSubmit()
  let fb = { clicked: null };
  try { fb = await jsSubmitLogin(page, { selectors, labels }); } catch (_) { fb = { clicked: null }; }
  if (fb && fb.clicked) {
    clicked = clicked ? `${clicked}|${fb.clicked}` : fb.clicked;
    method = fb.clicked;
    attempts.push({ how: fb.clicked, target: fb.target || null });
    if (canReal) {
      const w = await waitChanged(Math.max(2000, Math.round(waitMs / 2)));
      return { clicked, method: fb.clicked, attempts, afterUrl: w.state.url, errorText: w.state.errorText, changed: w.changed };
    }
  }

  const after = await loginSubmitState(page);
  return {
    clicked: clicked || null,
    method,
    attempts,
    afterUrl: after.url || startUrl || null,
    errorText: after.errorText || null,
    changed: Boolean(after.url && startUrl && after.url !== startUrl) || Boolean(after.errorText) || after.hasPassword === false,
  };
}

// 지금 화면의 증거(버튼 글자·본문 앞부분·주소) — 실패했을 때 그대로 남긴다.
async function evidence(page) {
  try {
    const r = await evalWithAgent(page, `(() => {
      const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
      const buttons = [...document.querySelectorAll('button,a,[role="button"],label')].filter(__s.isVisible)
        .map((el) => norm(el.innerText || el.value || '')).filter(Boolean);
      const inputs = [...document.querySelectorAll('input:not([type="hidden"]),textarea')].filter(__s.isVisible)
        .map((el) => norm(el.getAttribute('placeholder') || el.getAttribute('name') || el.getAttribute('type') || '')).filter(Boolean);
      return {
        url: location.href,
        title: document.title,
        buttons: [...new Set(buttons)].slice(0, 20),
        inputs: [...new Set(inputs)].slice(0, 12),
        text: norm(document.body ? document.body.innerText : '').slice(0, 300),
      };
    })()`);
    return r && typeof r === 'object' ? r : { url: null, title: null, buttons: [], inputs: [], text: '' };
  } catch (_) {
    return { url: null, title: null, buttons: [], inputs: [], text: '' };
  }
}

// evidence 를 오류 문구용 한 줄로 줄인다.
function evidenceLine(ev, { maxButtons = 6, maxText = 90 } = {}) {
  if (!ev) return '';
  const parts = [];
  if (ev.buttons && ev.buttons.length) parts.push(`보이는 버튼: ${ev.buttons.slice(0, maxButtons).join(' / ')}`);
  if (ev.inputs && ev.inputs.length) parts.push(`입력칸: ${ev.inputs.slice(0, 5).join(' / ')}`);
  if (ev.text) parts.push(`화면 글자: ${String(ev.text).slice(0, maxText)}`);
  return parts.join(' · ');
}

// 날짜 칸 고르기(한 달 안에서). ① data-date 속성 → ② 표·그리드 칸의 첫 글자(날짜 숫자)
// ③ 글자로만 된 div 그리드(꿀스테이 판매캘린더처럼 div 로 그린 달력) — 이때는 requireText 로 좁힌다.
//   요일 헤더 7칸('일 월 화 수 목 금 토')은 날짜로 보지 않는다(2026-12-12 꿀스테이 cells=7 오탐).
// 반환: { ok, hits:[일…], via:'data-date'|'grid'|'grid-div'|'none', labels? }
async function selectDays(page, days, month, { requireText = null } = {}) {
  const list = (Array.isArray(days) ? days : []).map((d) => String(d)).filter(Boolean);
  const must = requireText ? String(requireText) : '';
  const script = `(() => {
    const days = ${JSON.stringify(list)};
    const month = ${JSON.stringify(String(month))};
    const must = ${JSON.stringify(must)};
    let mustRe = null;
    try { mustRe = must ? new RegExp(must) : null; } catch (_) { mustRe = null; }
    const hits = [];
    const norm = (s) => String(s == null ? '' : s).replace(/[ \\t\\n\\u00a0]+/g, ' ').trim();
    const firstLine = (el) => {
      const lines = String(el.innerText || '').split(/[\\r\\n]+/).map(norm).filter(Boolean);
      return lines[0] || '';
    };
    const WEEKDAY = /^(일|월|화|수|목|금|토)(요일)?$|^(sun|mon|tue|wed|thu|fri|sat)$/i;
    const DATE_LINE = /^([0-9]{1,2})(?:[.]([0-9]{1,2}))?(?:일)?$/;
    const dayOfEl = (el) => {
      const lines = String(el.innerText || '').split(/[\\r\\n]+/).map(norm).filter(Boolean);
      for (const t of lines.slice(0, 3)) {
        if (WEEKDAY.test(t)) return null;
        const m = DATE_LINE.exec(t);
        if (m) return Number(m[2] || m[1]);
      }
      return null;
    };
    // 1) data-date="2026-12-12" 같은 정확한 속성
    for (const d of days) {
      const full = month + '-' + String(Number(String(d).slice(8, 10))).padStart(2, '0');
      const els = [...document.querySelectorAll('[data-date="' + full + '"],[data-date="' + full + 'T00:00:00"]')]
        .filter(__s.isVisible);
      if (els.length) { els.forEach((el) => __s.clickEl(el)); hits.push(Number(full.slice(8, 10))); }
    }
    if (hits.length) return { hits, via: 'data-date' };
    const want = days.map((d) => Number(String(d).slice(8, 10)));
    const pick = (nodes) => {
      for (const el of nodes) {
        if (!__s.isVisible(el)) continue;
        const day = dayOfEl(el);
        if (!day || !want.includes(day)) continue;
        if (mustRe && !mustRe.test(el.innerText || '')) continue;
        __s.clickEl(el);
        hits.push(day);
      }
    };
    // 2) 표·그리드 칸
    pick([...document.querySelectorAll('table td, [role="gridcell"], td')]);
    if (hits.length) return { hits, via: 'grid' };
    // 3) div 로 그린 달력 — requireText 가 있을 때만(아무 div나 누르지 않게)
    if (mustRe) {
      const all = [...document.querySelectorAll('div, li')].filter((el) => {
        const t = el.innerText || '';
        return t.length < 1600 && mustRe.test(t);
      });
      const inner = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
      pick(inner);
      if (hits.length) return { hits, via: 'grid-div' };
    }
    return { hits, via: 'none' };
  })()`;
  const r = await evalWithAgent(page, script);
  const hits = r && Array.isArray(r.hits) ? r.hits : [];
  return { ok: hits.length > 0, hits, via: (r && r.via) || 'none' };
}

// 날짜 칸 안의 버튼('변경' 등)을 누른다 — 꿀스테이는 칸마다 [변경] 버튼이 있어
// 페이지 전체에서 첫 번째 '변경'을 누르면 엉뚱한 날짜를 고친다.
// 반환: { clicked:true, day, label } 또는 { clicked:false, days:[찾은 일…] }
async function clickInDay(page, { dates = [], month, labels = ['변경'] } = {}) {
  const list = (Array.isArray(dates) ? dates : [dates]).map((d) => String(d)).filter(Boolean);
  const script = `(() => {
    const dates = ${JSON.stringify(list)};
    const month = ${JSON.stringify(String(month || ''))};
    const labels = ${JSON.stringify((Array.isArray(labels) ? labels : [labels]).map(String))};
    const norm = (s) => String(s == null ? '' : s).replace(/[ \\t\\n\\u00a0]+/g, ' ').trim();
    const WEEKDAY = /^(일|월|화|수|목|금|토)(요일)?$|^(sun|mon|tue|wed|thu|fri|sat)$/i;
    const DATE_LINE = /^([0-9]{1,2})(?:[.]([0-9]{1,2}))?(?:일)?$/;
    const linesOf = (el) => String(el.innerText || '').split(/[\\r\\n]+/).map(norm).filter(Boolean);
    const dayOfEl = (el) => {
      const lines = linesOf(el);
      for (const t of lines.slice(0, 3)) {
        if (WEEKDAY.test(t)) return null;
        const m = DATE_LINE.exec(t);
        if (m) return Number(m[2] || m[1]);
      }
      return null;
    };
    const want = dates.map((d) => Number(String(d).slice(8, 10)));
    const cells = [...document.querySelectorAll('table td, [role="gridcell"], td, div, li')]
      .filter((el) => __s.isVisible(el) && (el.innerText || '').length < 1600);
    const inner = cells.filter((el) => !cells.some((o) => o !== el && el.contains(o)));
    const found = [];
    for (const el of inner) {
      const day = dayOfEl(el);
      if (!day || !want.includes(day)) continue;
      found.push(day);
      const btn = [...el.querySelectorAll('button,[role="button"],a,label,span')]
        .filter(__s.isVisible)
        .find((b) => labels.some((l) => norm(b.innerText || b.value || '') === l));
      if (btn) { __s.clickEl(btn); return { clicked: true, day, label: norm(btn.innerText || btn.value || '') }; }
    }
    return { clicked: false, days: found };
  })()`;
  const r = await evalWithAgent(page, script);
  return r && typeof r === 'object' ? r : { clicked: false, days: [] };
}

// 화면 아래 확인창(확인/적용/저장)을 누른다. 없으면 false.
async function confirmDialog(page, labels = ['확인', '적용', '저장', '예', '네', 'OK', 'Save']) {
  const clicked = await evalWithAgent(page, `(() => {
    const labels = ${JSON.stringify(labels)};
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const d = __s.dialog();
    if (!d) return false;
    const btn = [...d.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"],a')]
      .filter(__s.isVisible)
      .find((b) => labels.some((l) => norm(b.innerText || b.value || '') === l || norm(b.innerText || b.value || '').includes(l)));
    return btn ? __s.clickEl(btn) : false;
  })()`);
  return Boolean(clicked);
}

module.exports = {
  clickByText, chooseToggle, fillNear, fillRow, fillLogin, loginErrorText, evidence, evidenceLine,
  selectDays, clickInDay, confirmDialog, PANEL_SCOPE,
  // 페이지 도구(__s) 재주입 — cdp.attach 로 붙은 창에서도 자동 입력이 실패하지 않게.
  evalWithAgent, ensureAgent, missingAgent, AGENT_PRESENT,
  // 로그인 폼 실제 제출(네이버 nidlogin.login 처럼 합성 클릭으로 제출되지 않는 화면)
  loginSubmitControl, submitLoginForm, loginSubmitState, focusField, jsSubmitLogin,
  LOGIN_SUBMIT_SELECTORS, LOGIN_SUBMIT_LABELS, LOGIN_ERROR_SELECTORS,
};
