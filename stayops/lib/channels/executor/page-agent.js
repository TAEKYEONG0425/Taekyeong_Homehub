// StayOps — 페이지 안에서 쓰는 작은 도구 모음(주입용 스크립트).
//
// 실행기(executor)가 페이지를 열 때 이 스크립트를 넣어 두고, 채널별 어댑터가
// `__s.byText('button','마감')` 처럼 사람이 보는 글자로 요소를 찾아 누른다.
// (CSS 클래스는 사이트 개편 때마다 바뀌지만, 화면에 보이는 글자는 잘 안 바뀐다.)
'use strict';

const SOURCE = `(() => {
  if (window.__s && window.__s.version === 3) return;
  const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  const isVisible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity || 1) > 0.05;
  };
  const textOf = (el) => norm(el && (el.innerText || el.textContent));
  const all = (sel) => [...document.querySelectorAll(sel)];
  const byText = (sel, text, opts) => {
    const exact = !opts || opts.exact !== false;
    const want = norm(text);
    return all(sel).filter((el) => {
      const t = textOf(el);
      const ok = exact ? t === want : t.includes(want);
      return ok && (!opts || opts.visible === false ? true : isVisible(el));
    });
  };
  const clickEl = (el) => {
    if (!el) return false;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) {}
    const r = el.getBoundingClientRect();
    const opt = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    try { el.dispatchEvent(new PointerEvent('pointerdown', opt)); } catch (_) {}
    el.dispatchEvent(new MouseEvent('mousedown', opt));
    try { el.dispatchEvent(new PointerEvent('pointerup', opt)); } catch (_) {}
    el.dispatchEvent(new MouseEvent('mouseup', opt));
    el.dispatchEvent(new MouseEvent('click', opt));
    try { el.focus(); } catch (_) {}
    return true;
  };
  const click = (sel, text, opts) => {
    const list = text == null ? all(sel) : byText(sel, text, opts);
    return clickEl(list[0]);
  };
  // input/textarea 값 넣기 — React·Vue 가 값 변경을 알아채도록 네이티브 setter 를 쓴다.
  const setValue = (el, v) => {
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    try { el.focus(); } catch (_) {}
    if (desc && desc.set) desc.set.call(el, String(v)); else el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return true;
  };
  // 글자로 입력칸 찾기: label/주변 텍스트가 맞는 input
  const inputsNear = (label, tag) => {
    const scope = tag || 'input';
    const want = norm(label);
    return all(scope).filter((inp) => {
      if (!isVisible(inp)) return false;
      const attrs = [inp.getAttribute('placeholder'), inp.getAttribute('aria-label'), inp.getAttribute('title'), inp.getAttribute('name')].map(norm).join(' ');
      if (attrs.includes(want)) return true;
      let p = inp.parentElement;
      for (let i = 0; i < 4 && p; i += 1) {
        if (textOf(p).includes(want)) return true;
        p = p.parentElement;
      }
      return false;
    });
  };
  const dialog = () => all('[role="dialog"], .modal, .layer_popup, [class*="Modal"], [class*="modal"]').filter(isVisible).pop() || null;
  const bodyText = () => norm(document.body ? document.body.innerText : '');
  // 달력 칸 글자를 줄 단위로 뽑는다(파싱은 Node 쪽에서 — 단위 테스트가 쉬워진다).
  const leafLines = (el) => {
    if (!el) return [];
    const out = [];
    const walk = (node) => {
      if (node.nodeType === 3) {
        const t = norm(node.textContent);
        if (t) out.push(t);
        return;
      }
      if (node.nodeType !== 1) return;
      const st = getComputedStyle(node);
      if (st.display === 'none' || st.visibility === 'hidden') return;
      const kids = [...node.childNodes];
      const hasElementKid = kids.some((k) => k.nodeType === 1);
      if (!hasElementKid) {
        const t = norm(node.textContent);
        if (t) out.push(t);
        return;
      }
      for (const k of kids) walk(k);
    };
    walk(el);
    return out;
  };
  window.__s = { version: 3, norm, isVisible, textOf, all, byText, click, clickEl, setValue, inputsNear, dialog, bodyText, leafLines };
})();`;

module.exports = { SOURCE };
