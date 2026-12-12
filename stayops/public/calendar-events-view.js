// 구글 캘린더 일반 일정(예약이 아닌 일정) 카드 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 태경님 요청(2026-12-12, 금콩 경유): 예약관리 화면 '메모' 카드 **바로 위**에
// 구글 캘린더의 점검·청소·비품·메모성 일정을 그 날짜 것만 보여 준다.
//   "주간 달력에서 날짜를 누르면 호실 카드판·미배정과 함께 그 날 일반 일정도 같이 바뀐다"
//
// 이 모듈은 **그리기 재료**만 만든다(DOM 없이 테스트 가능): 배지 문구, 행 HTML,
// 빈 날 문구, 머리 배지(날짜 · N건). 서버(lib/calevents.js)가 정렬해 보내지만
// 화면에서 한 번 더 같은 규칙으로 정렬한다(오래된 캐시·수기 주입 대비).
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsCalEventsView = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

  function pad2(n) { return String(n).padStart(2, '0'); }

  // 'YYYY-MM-DD' → { y, m, d } (문자열만 보고 자른다 — 시간대에 흔들리지 않게)
  function parts(date) {
    const s = String(date == null ? '' : date).slice(0, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return null;
    return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), iso: s };
  }
  function dayLabel(date) {
    const p = parts(date);
    if (!p) return '';
    const dt = new Date(p.y, p.m - 1, p.d);
    return `${p.m}/${p.d} (${WEEKDAYS[dt.getDay()]})`;
  }
  function md(date) {
    const p = parts(date);
    return p ? `${p.m}/${p.d}` : '';
  }

  function escapeHtml(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // 종일 일정은 '종일', 시간 일정은 '14:00~15:00' (끝 시각이 없으면 '14:00')
  function badgeText(ev) {
    if (!ev) return '';
    if (ev.allDay || !ev.startTime) return '종일';
    const end = ev.endTime ? `~${ev.endTime}` : '';
    return `${ev.startTime}${end}`;
  }

  // 같은 규칙으로 정렬 — 종일 먼저, 그 다음 시작 시각, 같으면 제목
  function sortEvents(list) {
    return (Array.isArray(list) ? list.slice() : []).sort((a, b) => {
      if (!!a.allDay !== !!b.allDay) return a.allDay ? -1 : 1;
      const at = a.allDay ? '' : String(a.startTime || '');
      const bt = b.allDay ? '' : String(b.startTime || '');
      if (at !== bt) return at < bt ? -1 : 1;
      return String(a.title || '').localeCompare(String(b.title || ''), 'ko');
    });
  }

  // 기간이 여러 날인 종일 일정은 '12/11~12/13'을 작게 덧붙인다(그날이 중간이어도 보이게).
  function spanText(ev) {
    if (!ev || !ev.allDay) return '';
    const s = parts(ev.date), e = parts(ev.endDate);
    if (!s || !e) return '';
    const last = new Date(e.y, e.m - 1, e.d);
    last.setDate(last.getDate() - 1); // 구글 종일 일정의 end 는 '끝나는 날(제외)'
    const lastIso = `${last.getFullYear()}-${pad2(last.getMonth() + 1)}-${pad2(last.getDate())}`;
    if (lastIso <= s.iso) return '';
    return `${md(s.iso)}~${md(lastIso)}`;
  }

  function rowHtml(ev) {
    const span = spanText(ev);
    const metaBits = [];
    if (span) metaBits.push(span);
    if (ev && ev.location) metaBits.push(ev.location);
    const meta = metaBits.length ? `<div class="ce-meta">${escapeHtml(metaBits.join(' · '))}</div>` : '';
    return `<li class="ce-item${ev && ev.allDay ? ' allday' : ''}">
      <span class="ce-when${ev && ev.allDay ? ' allday' : ''}">${escapeHtml(badgeText(ev))}</span>
      <div class="ce-main">
        <div class="ce-title">${escapeHtml(ev && ev.title)}</div>
        ${meta}
      </div>
    </li>`;
  }

  function emptyText() { return '등록된 일반 일정이 없습니다'; }
  function emptyHtml() { return `<li class="ce-empty">${emptyText()}</li>`; }

  // 목록 전체 HTML — 없으면 한 줄짜리 빈 안내
  function listHtml(list) {
    const rows = sortEvents(list);
    if (!rows.length) return emptyHtml();
    return rows.map(rowHtml).join('');
  }

  // 머리 배지: '12/12 · 2건' (건수 0이면 '12/12 · 0건')
  function headBadge(date, count) {
    const label = md(date);
    const n = Number.isFinite(count) ? count : (Array.isArray(count) ? count.length : 0);
    return `${label ? label + ' · ' : ''}${n}건`;
  }

  // 카드 머리 부제: 오늘이면 '오늘', 아니면 날짜(요일)
  function headSub(date, today) {
    const label = dayLabel(date);
    if (!label) return '구글 캘린더 · 예약이 아닌 일정';
    return `${date === today ? '오늘 · ' : ''}${label} · 예약이 아닌 일정`;
  }

  return {
    badgeText, sortEvents, rowHtml, listHtml, emptyText, emptyHtml,
    headBadge, headSub, dayLabel, md, spanText, escapeHtml, parts,
  };
});
