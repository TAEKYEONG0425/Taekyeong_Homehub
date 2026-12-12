// 가격 규칙 목록 — 행 HTML과 삭제 상태 계산을 한 곳에 모은다(화면·테스트 공용).
//
// 태경님 지적(2026-12-12, #39241): "규칙추가에서 규칙 삭제했는데 삭제 안되고
// 불투명하게 남네" — 삭제 버튼을 눌러도 규칙이 그대로(반투명) 남아 있었다.
//  - 행을 그리는 코드와 '삭제하면 목록에서 완전히 빠진다'는 규칙을 이 모듈로 옮겨
//    화면과 테스트가 같은 함수를 쓰게 한다.
//  - 삭제는 목록에서 그 행을 없앤다(사용중지 .off 로 남기지 않는다).
//    사용중지는 체크박스로만 하고, 삭제는 별도 버튼 + 두 번 눌러 확인.
//
// 2026-12-12 추가 — '경쟁사 만실 인상'(type: 'competitorSoldout') 규칙 행:
//  · 경쟁 숙소 이름/ID, 출처(여기어때), 인상 %, 인상액, 인상 상한(maxRaiseKrw)을 보여 준다.
//  · 상태 칩: '보류'(스냅샷 6시간 초과·없음) / '미리보기(실제 반영 대기)' / '조건 미충족'.
//  · 미리보기 전용이라는 사실을 행 안에 한 줄로 남긴다 — 실제 채널 가격은 바뀌지 않는다.
//  · 규칙 이름·경쟁 숙소 이름은 전부 esc()를 거친다(밖에서 온 값이 HTML이 되면 안 된다).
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

  const COMPETITOR_TYPE = 'competitorSoldout';
  const STATUS_HOLD = '보류';
  const STATUS_PREVIEW = '미리보기(실제 반영 대기)';
  const STATUS_NOT_MET = '조건 미충족';

  // 규칙 종류 — 옛 규칙(type 없음)은 잔여실 기준이다.
  function ruleKind(r) {
    return r && r.type === COMPETITOR_TYPE ? COMPETITOR_TYPE : 'residual';
  }
  function isCompetitorRule(r) {
    return ruleKind(r) === COMPETITOR_TYPE;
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

  // 상태 칩 class — 보류(회색) / 미리보기(주황) / 조건 미충족(옅은 회색).
  function statusClass(status) {
    if (status === STATUS_HOLD) return 'hold';
    if (status === STATUS_PREVIEW) return 'preview';
    return 'none';
  }
  // 상태 칩 HTML — 상태가 없으면(아직 계산 전) 아무것도 그리지 않는다.
  function statusPill(r) {
    const s = r && r.status;
    if (!s) return '';
    return `<span class="rule-status-pill ${statusClass(s)}" title="${esc(r.statusReason || '')}">${esc(s)}</span>`;
  }

  // 경쟁사 만실 규칙의 본문 — 경쟁 숙소·상한·인상액·상태 이유.
  function competitorMetaHtml(r, o) {
    const names = Array.isArray(r.competitorNames) && r.competitorNames.length
      ? r.competitorNames
      : (Array.isArray(r.competitorIds) && r.competitorIds.length ? r.competitorIds : []);
    const target = names.length ? names.join(', ') : '반경 내 전체 경쟁 숙소';
    const raise = [
      Number(r.raisePct) ? `인상 ${Number(r.raisePct)}%` : null,
      Number(r.raiseKrw) ? `+${Number(r.raiseKrw).toLocaleString('ko-KR')}원` : null,
    ].filter(Boolean).join(' · ') || '인상 없음';
    const cap = Number(r.maxRaiseKrw) > 0 ? `상한 ${Number(r.maxRaiseKrw).toLocaleString('ko-KR')}원` : '상한 없음';
    const source = r.competitorSource === 'yeogi' || !r.competitorSource ? '여기어때' : String(r.competitorSource);
    const head = `경쟁 숙소: ${target} · 출처 ${source} · ${raise} · ${cap}`;
    const line1 = `<div class="rule-meta">${esc(head)}</div>`;
    // 상태 이유(보류 사유·미리보기 계산) — 줄바꿈 없이 한 줄, 길면 CSS가 접는다.
    const reason = r.statusReason
      ? `<div class="rule-status-line ${statusClass(r.status)}">${esc(r.status)} — ${esc(r.statusReason)}</div>`
      : '';
    const note = '<div class="rule-hint">미리보기 전용 — 실제 채널 가격은 바뀌지 않습니다(사람이 채널 화면에서만 반영).</div>';
    return line1 + reason + note;
  }

  // 행 하나의 HTML. 삭제 버튼은 data-del-rule 하나만 두고(두 번 눌러 확인),
  // 삭제된 규칙은 이 HTML 자체가 목록에서 빠진다.
  function ruleRowHtml(r, opts) {
    const o = opts || {};
    const chName = o.channelName || (id => id);
    const period = rulePeriodText(r, o.fmtDate);
    const statePill = r.enabled
      ? '<span class="rule-state on">사용 중</span>'
      : '<span class="rule-state off">사용 안 함</span>';
    const competitor = isCompetitorRule(r);
    let body;
    if (competitor) {
      body = `<span class="rule-kind">경쟁사 만실 인상</span>${statusPill(r)}` + competitorMetaHtml(r, o);
    } else {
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
      body = `<div class="rule-meta">${esc(meta.join(' · '))}</div>`;
    }
    return `<div class="rule-row${r.enabled ? '' : ' off'}${competitor ? ' competitor' : ''}" data-rule-row="${esc(r.id)}">
    <label class="rule-head"><input type="checkbox" data-rule="${esc(r.id)}" ${r.enabled ? 'checked' : ''}> <b>${esc(r.name)}</b>
      ${statePill}
      <span class="rule-period${r.startDate || r.endDate ? ' on' : ''}" title="적용 기간">${esc(period)}</span></label>
    ${body}
    <button type="button" class="rule-del" data-del-rule="${esc(r.id)}" title="이 규칙 삭제">삭제</button>
  </div>`;
  }

  // 목록 전체 HTML (없으면 안내 한 줄)
  function rulesListHtml(rules, opts) {
    const list = Array.isArray(rules) ? rules : [];
    if (!list.length) return '<div class="summary">가격 규칙이 없습니다.</div>';
    return list.map(r => ruleRowHtml(r, opts)).join('');
  }

  return {
    removeRuleById, findRule, afterDelete, ruleRowHtml, rulesListHtml, rulePeriodText, esc,
    COMPETITOR_TYPE, STATUS_HOLD, STATUS_PREVIEW, STATUS_NOT_MET,
    ruleKind, isCompetitorRule, statusClass, statusPill,
  };
});
