// StayOps — 영업일(비즈니스 데이) 계산. 브라우저(app.js)·서버(server.js)·Node 테스트가 함께 쓴다.
//
// 태경님 요청(2026-12-12): "자정 말고 오전 11시에 날짜가 넘어가게 해 줘.
//   10시 59분까지는 전날이 오늘."
// 숙소 영업은 퇴실 11시에 한 단이 끝난다. 그래서 00:00~10:59에 앱을 열면
// 아직 **어제 영업일**이 이어지고 있고, 어제 들어온 숙박·대실 카드가 그대로 보여야 한다.
//   - 10:59:59 까지 → 영업일 = 달력상 전날
//   - 11:00:00 부터 → 영업일 = 달력상 오늘
//
// 시간대: KST는 서머타임이 없어 UTC+9 고정 오프셋으로 계산한다.
// (실행 환경 TZ=Asia/Seoul에 기대지 않고, 테스트에서 임의의 순간을 넣어도 같은 결과)
//
// 대실은 영업일이 바뀌거나 종료 시각이 지나도 카드에서 지우지 않는다(태경님 정정:
// 캘린더에서 실제로 취소·삭제된 예약만 사라진다). 그래서 여기서는 날짜·시각만 다룬다.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsBusinessDay = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const KST_OFFSET_MS = 9 * 60 * 60 * 1000; // UTC+9 (서머타임 없음)
  const BUSINESS_START_HOUR = 11;           // 영업일 경계: 매일 11:00 KST

  function pad2(n) { return String(n).padStart(2, '0'); }
  function ymd(v) {
    const s = String(v == null ? '' : v).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  }
  function toMs(now) {
    if (now instanceof Date) return now.getTime();
    if (typeof now === 'number') return now;
    if (typeof now === 'string') { const t = Date.parse(now); return Number.isFinite(t) ? t : Date.now(); }
    return Date.now();
  }

  // KST 기준 연·월·일·시·분 → { y, m, d, hour, minute, date: 'YYYY-MM-DD', minutes }
  function kstParts(now) {
    const t = new Date(toMs(now) + KST_OFFSET_MS);
    const y = t.getUTCFullYear(), m = t.getUTCMonth() + 1, d = t.getUTCDate();
    const hour = t.getUTCHours(), minute = t.getUTCMinutes();
    return { y, m, d, hour, minute, date: `${y}-${pad2(m)}-${pad2(d)}`, minutes: hour * 60 + minute };
  }

  // 'YYYY-MM-DD' + 일수 → 'YYYY-MM-DD' (UTC 성분만 쓴다: 시간대와 무관)
  function addDays(dateStr, n) {
    const s = ymd(dateStr);
    if (!s) return '';
    const t = new Date(Date.parse(s + 'T00:00:00Z') + Number(n || 0) * 86400000);
    return t.toISOString().slice(0, 10);
  }

  // 영업일 = 11:00 KST 이전이면 전날, 11:00 부터는 오늘. → 'YYYY-MM-DD'
  function businessToday(now) {
    const p = kstParts(now);
    return p.hour < BUSINESS_START_HOUR ? addDays(p.date, -1) : p.date;
  }
  // 달력상 오늘(KST) — 영업일과 다를 수 있다(00:00~10:59).
  function calendarToday(now) { return kstParts(now).date; }
  // 이 날짜가 지금 영업일인가 (달력 선택일이 영업일인지 판단할 때)
  function isBusinessToday(dateStr, now) {
    const s = ymd(dateStr);
    return !!s && s === businessToday(now);
  }
  // 지금 KST 시각 'HH:MM' / 자정부터 지난 분
  function nowText(now) { const p = kstParts(now); return `${pad2(p.hour)}:${pad2(p.minute)}`; }
  function nowMinutes(now) { return kstParts(now).minutes; }

  return {
    KST_OFFSET_MS,
    BUSINESS_START_HOUR,
    kstParts,
    addDays,
    businessToday,
    calendarToday,
    isBusinessToday,
    nowText,
    nowMinutes,
  };
});
