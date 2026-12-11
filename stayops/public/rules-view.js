// 가격 규칙 목록 — 행 HTML과 삭제 상태 계산을 한 곳에 모은다(화면·테스트 공용).
//
// 태경님 지적(2026-12-12, #39241): "규칙추가에서 규칙 삭제했는데 삭제 안되고
// 불투명하게 남네" — 삭제 버튼을 눌러도 규칙이 그대로(반투명) 남아 있었다.
//  - 행을 그리는 코드와 '삭제하면 목록에서 완전히 빠진다'는 규칙을 이 모듈로 옮겨
//    화면과 테스트가 같은 함수를 쓰게 한다.
//  - 삭제는 목록에서 그 행을 없앤다(사용중지 .off 로 남기지 않는다).
//    사용중지는 체크박스로만 하고, 삭제는 별도 버튼 + 두 번 눌러 확인.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsRulesView = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // 규칙 목록에서 완전히 제거한 새 배열 (원본은 건드리지 않는다)
  function removeRuleById(rules, id) {
    const list = Array.isArray(rules) ? rules : [];
    return list.filter(r => r.id !== id);
  }
  function findRule(rules, id) {
    const list = Array.isArray(rules) ? rules : [];
    return list.find(r => r.id === id) || null;
  }
  // 삭제 뒤에 남는 규칙들 — 삭제한 규칙이 하나도 없으면 null(서버에 없던 규칙)
  function afterDelete(rules, id) {
    const list = Array.isArray(rules) ? rules : [];
    if (!findRule(list, id)) return null;
    return removeRuleById(list, id);
  }

  function rulePeriodText(r, f) {
    const fmt = typeof f === 'function' ? f : (v => v);
    if (!r) return '';
    if (r.startDate && r.endDate && r.startDate !== r.endDate) return fmt(r.startDate) + '~' + fmt(r.endDate);
    if (r.startDate) return fmt(r.startDate) + (r.endDate ? '~' + fmt(r.endDate) : ' 하루');
    if (r.endDate) return '~' + fmt(r.endDate) + '까지';
    return '상시';
  }

  // 행 하나의 HTML. 삭제 버튼은 data-del-rule 하나만 두고(두 번 눌러 확인),
  // 삭제된 규칙은 이 HTML 자체가 목록에서 빠진다.
  function ruleRowHtml(r, opts) {
    const o = opts || {};
    const chName = o.channelName || (id => id);
    const period = rulePeriodText(r, o.fmtDate);
    // 값은 그대로 모아 두고 마지막에 한 번만 escape한다(두 번 escape하면 '&lt;='가
    // 글자 그대로 보인다 — 2026-12-12 화면 확인).
    const meta = [
      `임계값: 잔여 ${r.compare} ${r.threshold}실`,
      `범위: ${r.scope === 'type' ? '타입별' : '전체'}`,
      `인상 ${r.raisePct || 0}%`,
      `할인 ${r.lowerPct || 0}%`,
    ];
    if (r.raiseKrw) meta.push('+' + Number(r.raiseKrw).toLocaleString('ko-KR') + '원');
    meta.push('닫는 채널: ' + ((r.closeChannels || []).map(chName).join(', ') || '없음'));
    const statePill = r.enabled
      ? '<span class="rule-state on">사용 중</span>'
      : '<span class="rule-state off">사용 안 함</span>';
    return `<div class="rule-row${r.enabled ? '' : ' off'}" data-rule-row="${esc(r.id)}">
    <label class="rule-head"><input type="checkbox" data-rule="${esc(r.id)}" ${r.enabled ? 'checked' : ''}> <b>${esc(r.name)}</b>
      ${statePill}
      <span class="rule-period${r.startDate || r.endDate ? ' on' : ''}" title="적용 기간">${esc(period)}</span></label>
    <div class="rule-meta">${esc(meta.join(' · '))}</div>
    <button type="button" class="rule-del" data-del-rule="${esc(r.id)}" title="이 규칙 삭제">삭제</button>
  </div>`;
  }

  // 목록 전체 HTML (없으면 안내 한 줄)
  function rulesListHtml(rules, opts) {
    const list = Array.isArray(rules) ? rules : [];
    if (!list.length) return '<div class="summary">가격 규칙이 없습니다.</div>';
    return list.map(r => ruleRowHtml(r, opts)).join('');
  }

  return { removeRuleById, findRule, afterDelete, ruleRowHtml, rulesListHtml, rulePeriodText, esc };
});
