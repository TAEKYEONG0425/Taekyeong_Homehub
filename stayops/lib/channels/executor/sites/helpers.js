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
  const r = await page.eval(script);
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
  const r = await page.eval(script);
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
  const r = await page.eval(script);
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
  const r = await page.eval(script);
  return r && typeof r === 'object' ? r : { filled: false, rows: [] };
}

// 공통 로그인 폼 채우기 — '아이디 칸'을 숨은 칸(휴대폰 인증 등)과 헷갈리지 않게 고른다.
// (2026-12-12 여기어때 「아이디를 입력해주세요」 실패 원인 수정)
// 반환: { ok:true, idName, idPlaceholder, pwLength, why } 또는 { ok:false, code, reason, inputs }
async function fillLogin(page, { loginId, password } = {}) {
  const loginForm = require('../login-form');
  const desc = await page.eval(`(() => {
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
  const r = await page.eval(`(() => {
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
    const r = await page.eval(`(() => {
      const t = __s.bodyText();
      const m = /([^\\n]{0,40}(?:입력\s*해\s*주세요|입력해주세요|일치하지|틀렸|확인해\s*주세요|오류|잠겨|잠겼)[^\\n]{0,60})/.exec(t);
      return (m ? m[1] : t.slice(0, 160)) || '';
    })()`);
    return String(r || '').slice(0, 160);
  } catch (_) {
    return '';
  }
}

// 지금 화면의 증거(버튼 글자·본문 앞부분·주소) — 실패했을 때 그대로 남긴다.
async function evidence(page) {
  try {
    const r = await page.eval(`(() => {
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
  const r = await page.eval(script);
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
  const r = await page.eval(script);
  return r && typeof r === 'object' ? r : { clicked: false, days: [] };
}

// 화면 아래 확인창(확인/적용/저장)을 누른다. 없으면 false.
async function confirmDialog(page, labels = ['확인', '적용', '저장', '예', '네', 'OK', 'Save']) {
  const clicked = await page.eval(`(() => {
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

module.exports = { clickByText, chooseToggle, fillNear, fillRow, fillLogin, loginErrorText, evidence, evidenceLine, selectDays, clickInDay, confirmDialog, PANEL_SCOPE };
