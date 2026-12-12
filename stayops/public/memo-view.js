// 공용 메모(예약 목록 위 메모 카드) 날짜·고정 규칙 — 브라우저(app.js)·서버(server.js)·Node 테스트가 함께 쓴다.
//
// 태경님 요청(2026-12-12): "메모를 날짜별로 보고 싶다. 그 날짜에 적은 메모만 보이고,
//   내일로 넘어가면 안 보이게. 그리고 중요한 메모는 압정(📌)으로 맨 위에 고정해 두면
//   날짜가 바뀌어도 계속 보이게."
//
// 규칙(한 곳에서만 정한다):
//  1) 메모 날짜 = memo.date(YYYY-MM-DD). 예전에 date 없이 저장된 메모는 작성 시각(memo.at)을
//     **영업일(11:00 KST 기준)** 로 바꿔 그 날짜에 붙인다 — 자정에 적은 메모도 화면이
//     보여 주던 영업일(전날)에 남아 유실되지 않는다(lib/dates.js businessToday와 같은 규칙).
//  2) 목록에 보이는 메모 = 그 날짜(date) 메모 + 고정(pinned) 메모(날짜 무관).
//  3) 정렬 = 고정 메모 먼저, 그 안에서 최신 작성순. 그 아래에 그 날짜 메모를 최신순으로.
//  4) 300건 정리(trim)에서도 고정 메모는 지우지 않는다 — 오래된 고정 메모가 조용히 사라지면
//     '고정'의 뜻이 없어진다.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsMemoView = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  let BusinessDay = root.StayOpsBusinessDay || root.BusinessDay || null;
  if (!BusinessDay && typeof require === 'function') {
    try { BusinessDay = require('./business-day'); } catch (_) { BusinessDay = null; }
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  // 'YYYY-MM-DD'만 유효한 날짜로 본다(시간·시간대에 흔들리지 않게 문자열만 검사).
  function validDate(v) {
    const s = String(v == null ? '' : v).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
    const t = new Date(s + 'T00:00:00Z');
    return Number.isFinite(t.getTime()) && t.toISOString().slice(0, 10) === s ? s : '';
  }

  // KST 기준 영업일. business-day 모듈을 못 읽으면(아주 예전 캐시) 달력 KST 날짜로 대신한다.
  function businessDateOf(iso) {
    const t = Date.parse(String(iso == null ? '' : iso));
    if (!Number.isFinite(t)) return '';
    if (BusinessDay && typeof BusinessDay.businessToday === 'function') return BusinessDay.businessToday(t);
    return new Date(t + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }

  // 메모가 붙는 날짜 — 저장된 date가 있으면 그것, 없으면 작성 시각의 영업일.
  function memoDate(memo) {
    if (!memo) return '';
    const d = validDate(memo.date);
    if (d) return d;
    const at = memo.at || memo.createdAt;
    return businessDateOf(at);
  }

  function isPinned(memo) { return !!(memo && memo.pinned === true); }

  function atMs(memo) {
    const t = Date.parse(String((memo && memo.at) || ''));
    return Number.isFinite(t) ? t : 0;
  }

  // 고정 먼저 → 그 안에서 최신순. (같은 시각이면 id 내림차순 — 결과가 늘 같게)
  function compare(a, b) {
    const pa = isPinned(a), pb = isPinned(b);
    if (pa !== pb) return pa ? -1 : 1;
    const d = atMs(b) - atMs(a);
    if (d !== 0) return d;
    return String((b && b.id) || '').localeCompare(String((a && a.id) || ''));
  }
  function sortMemos(list) { return (Array.isArray(list) ? list.slice() : []).sort(compare); }

  // 그 날짜를 볼 때 보여 줄 메모 — 고정은 날짜와 상관없이 늘 함께.
  function visibleMemos(list, date) {
    const day = validDate(date);
    const src = Array.isArray(list) ? list : [];
    if (!day) return sortMemos(src);
    return sortMemos(src.filter(m => isPinned(m) || memoDate(m) === day));
  }
  // 화면이 바로 쓰는 목록(보이는 것 + 정렬).
  const viewList = visibleMemos;

  // '12/11' — 고정 메모가 어느 날 적은 것인지 카드에 표시할 때.
  function dateBadge(memo) {
    const d = memoDate(memo);
    if (!d) return '';
    return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  }
  // '12/11 (금)' — 메모 카드 머리의 기준일 표시.
  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  function dayLabel(date) {
    const d = validDate(date);
    if (!d) return '';
    const dt = new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
    return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))} (${WEEKDAYS[dt.getDay()]})`;
  }
  // 작성 시각 표시(연도가 다르면 앞에 붙임) — 브라우저 로컬 시간(=KST) 기준.
  function whenText(iso, now) {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '';
    const n = now instanceof Date ? now : new Date();
    const y = d.getFullYear() === n.getFullYear() ? '' : d.getFullYear() + '.';
    return `${y}${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  // 300건 정리 — 오래된 것부터 지우되 고정 메모는 남긴다.
  function trimMemos(list, max) {
    const src = Array.isArray(list) ? list : [];
    const cap = Number(max) > 0 ? Number(max) : 300;
    if (src.length <= cap) return src.slice();
    const keep = sortMemos(src);
    const pinnedCount = keep.filter(isPinned).length;
    if (pinnedCount >= cap) return keep.filter(isPinned).slice(0, cap);
    const out = [];
    let free = cap - pinnedCount;
    for (const m of keep) {
      if (isPinned(m)) { out.push(m); continue; }
      if (free > 0) { out.push(m); free -= 1; }
    }
    return sortMemos(out);
  }

  return {
    validDate,
    businessDateOf,
    memoDate,
    isPinned,
    sortMemos,
    visibleMemos,
    viewList,
    dateBadge,
    dayLabel,
    whenText,
    trimMemos,
  };
});
