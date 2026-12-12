// 대실(현장 수기 예약) 시간 계산 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 해밀스테이는 **5시간 대실만** 운영한다(태경님 2026-12-13 확정).
//  - `+ 예약 추가`에서 유형을 `대실`로 고르면 시작 시각은 지금(KST)을 30분 단위로 올림한 값,
//    종료 시각은 시작 + 5시간으로 채운다.
//  - 시작 시각을 바꾸면 종료 시각을 다시 +5시간으로 맞춘다(둘 다 직접 고칠 수 있다).
//  - 자정을 넘겨도 된다 — 예: 21:00 ~ 02:00.
//  - 저장은 기존 예약 객체의 timeRange({startHour, startMin?, endHour, endMin?}) 형식 그대로.
//    분이 0이고 자정을 넘지 않으면 예전처럼 {startHour, endHour}로만 적는다('15-20' 제목 유지).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsDayUseTime = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const DEFAULT_HOURS = 5;
  const DAY_MINUTES = 24 * 60;

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  // '14:30' / '9:05' / '14' → { hour, min } · 형식이 아니면 null
  function parseHHMM(value) {
    if (value == null) return null;
    const m = String(value).trim().match(/^(\d{1,2})(?::(\d{1,2}))?$/);
    if (!m) return null;
    const hour = Number(m[1]);
    const min = m[2] == null ? 0 : Number(m[2]);
    if (!(hour >= 0 && hour <= 23) || !(min >= 0 && min <= 59)) return null;
    return { hour, min };
  }

  // { hour: 9, min: 5 } → '09:05'
  function formatHHMM(p) {
    const hour = Math.max(0, Math.min(23, Number((p && p.hour) || 0)));
    const min = Math.max(0, Math.min(59, Number((p && p.min) || 0)));
    return String(hour).padStart(2, '0') + ':' + String(min).padStart(2, '0');
  }

  // 지금 시각을 KST(Asia/Seoul)로 — 기기·브라우저 시간대와 상관없이 한국 시각을 쓴다.
  function nowKstParts(date) {
    const d = date instanceof Date ? date : new Date();
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(d);
      const hour = Number((parts.find(p => p.type === 'hour') || {}).value);
      const min = Number((parts.find(p => p.type === 'minute') || {}).value);
      if (Number.isFinite(hour) && Number.isFinite(min)) {
        // 일부 환경은 자정을 24시로 준다 — 0시로 바꾼다.
        return { hour: hour % 24, min: Math.max(0, Math.min(59, min)) };
      }
    } catch (_) { /* Intl 없는 환경은 기기 시각으로 */ }
    return { hour: d.getHours(), min: d.getMinutes() };
  }

  // 30분 단위로 올림 — 14:00은 그대로, 14:01은 14:30, 23:50은 00:00(다음 날).
  function roundUpTo30(p) {
    const total = (Number((p && p.hour) || 0) * 60) + Number((p && p.min) || 0);
    const up = Math.ceil(Math.max(0, total) / 30) * 30;
    return { hour: Math.floor((up % DAY_MINUTES) / 60), min: up % 60 };
  }

  // 시간 더하기 — 자정을 넘기면 24시간으로 감싼다(21:00 + 5h → 02:00).
  function addHours(p, hours) {
    const total = (Number((p && p.hour) || 0) * 60) + Number((p && p.min) || 0) + Number(hours || 0) * 60;
    const wrapped = ((total % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
    return { hour: Math.floor(wrapped / 60), min: wrapped % 60 };
  }

  // 대실 기본값: 지금(KST)을 30분 단위로 올림한 시작 ~ +5시간 종료
  function defaultRange(date) {
    const start = roundUpTo30(nowKstParts(date));
    return { start, end: addHours(start, DEFAULT_HOURS) };
  }

  // 시작 시각이 끝보다 늦으면 자정을 넘긴 것(21:00 ~ 02:00)
  function crossesMidnight(start, end) {
    if (!start || !end) return false;
    return (end.hour * 60 + end.min) < (start.hour * 60 + start.min);
  }

  // 입력한 두 시각 → 저장용 timeRange. 형식이 틀리면 null.
  function toTimeRange(start, end) {
    if (!start || !end) return null;
    const sh = num(start.hour), sm = num(start.min || 0);
    const eh = num(end.hour), em = num(end.min || 0);
    if (sh == null || eh == null) return null;
    if (!(sh >= 0 && sh <= 23) || !(eh >= 0 && eh <= 23)) return null;
    if (!(sm >= 0 && sm <= 59) || !(em >= 0 && em <= 59)) return null;
    // 분이 있거나 자정을 넘기면 분까지 적는다 — 캘린더 제목도 '21:00-02:00'로 보인다.
    const withMin = sm !== 0 || em !== 0 || crossesMidnight(start, end);
    return withMin
      ? { startHour: sh, startMin: sm, endHour: eh, endMin: em }
      : { startHour: sh, endHour: eh };
  }

  // 화면에 보여 줄 '14:00 ~ 19:00'
  function rangeText(start, end) {
    if (!start || !end) return '';
    return formatHHMM(start) + ' ~ ' + formatHHMM(end);
  }

  return {
    DEFAULT_HOURS,
    parseHHMM,
    formatHHMM,
    nowKstParts,
    roundUpTo30,
    addHours,
    defaultRange,
    crossesMidnight,
    toTimeRange,
    rangeText,
  };
});
