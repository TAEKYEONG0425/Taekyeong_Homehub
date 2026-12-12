// StayOps — 실행기 공통 페이지 조작 도우미.
//
// 사이트마다 버튼 태그(button/a/[role=button]/input)와 달력 칸 구조가 달라서,
// '글자로 누르기'와 '날짜 칸 고르기'를 한 곳에 모아 5개 어댑터가 같은 방식으로 시도한다.
//  - 모두 실패하면 화면에 보이는 버튼 글자를 evidence로 돌려준다(화면 개편 진단용).
//  - 날짜는 data-date 속성을 먼저 보고, 없으면 달력 칸의 첫 글자(1~31)로 고른다.
'use strict';

// labels 중 하나를 글이 포함된 버튼/링크에서 찾아 누른다.
// 반환: { clicked:true, label } 또는 { clicked:false, labels:[보이는 버튼 글자…] }
async function clickByText(page, labels, { exact = false } = {}) {
  const list = (Array.isArray(labels) ? labels : [labels]).map((x) => String(x)).filter(Boolean);
  const script = `(() => {
    const labels = ${JSON.stringify(list)};
    const exact = ${exact ? 'true' : 'false'};
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const nodes = [...document.querySelectorAll('button,a,[role="button"],input[type="submit"],input[type="button"]')]
      .filter((el) => __s.isVisible(el));
    for (const label of labels) {
      const hit = nodes.find((el) => {
        const t = norm(el.innerText || el.value || '');
        return exact ? t === label : t.includes(label);
      });
      if (hit) { __s.clickEl(hit); return { clicked: true, label }; }
    }
    return { clicked: false, labels: nodes.map((el) => norm(el.innerText || el.value || '')).filter(Boolean).slice(0, 25) };
  })()`;
  const r = await page.eval(script);
  return r && typeof r === 'object' ? r : { clicked: false, labels: [] };
}

// 날짜 칸 고르기(한 달 안에서). 1) data-date 속성 → 2) 달력 칸 첫 글자.
// 반환: { ok, hits:[일…], via:'data-date'|'grid'|'none', labels? }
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
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const firstLine = (el) => {
      const lines = String(el.innerText || '').split(/\\r?\\n/).map(norm).filter(Boolean);
      return lines[0] || '';
    };
    // 1) data-date="2026-12-12" 같은 정확한 속성
    for (const d of days) {
      const full = month + '-' + String(Number(String(d).slice(8, 10))).padStart(2, '0');
      const el = document.querySelector('[data-date="' + full + '"]') || document.querySelector('[data-date="' + full + 'T00:00:00"]');
      if (el && __s.isVisible(el)) { __s.clickEl(el); hits.push(Number(full.slice(8, 10))); }
    }
    if (hits.length) return { hits, via: 'data-date' };
    // 2) 달력 칸(표·그리드)의 첫 글자가 날짜 숫자인 칸
    const want = days.map((d) => Number(String(d).slice(8, 10)));
    for (const el of document.querySelectorAll('table td, [role="gridcell"]')) {
      if (!__s.isVisible(el)) continue;
      if (mustRe && !mustRe.test(el.innerText || '')) continue;
      const m = /^(\\d{1,2})$/.exec(firstLine(el));
      if (!m) continue;
      const day = Number(m[1]);
      if (!want.includes(day)) continue;
      __s.clickEl(el);
      hits.push(day);
    }
    return { hits, via: hits.length ? 'grid' : 'none' };
  })()`;
  const r = await page.eval(script);
  const hits = r && Array.isArray(r.hits) ? r.hits : [];
  return { ok: hits.length > 0, hits, via: (r && r.via) || 'none' };
}

module.exports = { clickByText, selectDays };
