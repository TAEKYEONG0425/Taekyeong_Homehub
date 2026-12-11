// StayOps — 날짜 유틸 (로컬 시간대 기준, KST 안전)
// 이전에는 new Date(s + 'T00:00:00') + toISOString()을 썼는데, KST(+9)에서는
// 로컬 자정이 전날 15:00Z라 toISOString()이 **하루 전 날짜**를 돌려줬다.
// 그래서 자동 배정·15실 차단·오버부킹 판정이 전부 어긋났다(테스트 5개 실패).
// 여기서는 로컬 연·월·일 성분만 써서 시간대와 무관하게 같은 날짜를 돌려준다.
// 실행 환경은 TZ=Asia/Seoul로 고정한다(systemd Environment, npm test).

function parseYmd(s) {
  const str = String(s == null ? '' : s).slice(0, 10);
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date(NaN);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}
function ymd(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
// Date 객체 또는 'YYYY-MM-DD...' 문자열을 'YYYY-MM-DD'로.
function fmt(v) {
  if (v instanceof Date) return ymd(v);
  return String(v == null ? '' : v).slice(0, 10);
}
function todayStr(now = new Date()) { return ymd(now); }
function addDays(s, n) {
  const dt = parseYmd(s);
  dt.setDate(dt.getDate() + Number(n || 0));
  return ymd(dt);
}
function nights(a, b) { return Math.round((parseYmd(b) - parseYmd(a)) / 86400000); }
function weekday(s) { return parseYmd(s).getDay(); }
function datesInRange(checkIn, checkOut) {
  const out = [];
  if (!checkIn || !checkOut) return out;
  for (let cur = parseYmd(checkIn); cur < parseYmd(checkOut); cur.setDate(cur.getDate() + 1)) out.push(ymd(cur));
  return out;
}
function isoNow(now = new Date()) { return now.toISOString(); }

// 영업일(비즈니스 데이) — 자정이 아니라 매일 11:00 KST에 날짜가 넘어간다.
// 계산은 public/business-day.js 한 곳에서만(브라우저·서버·테스트가 같은 함수).
const businessDay = require('../public/business-day');
function businessToday(now = new Date()) { return businessDay.businessToday(now); }

module.exports = { parseYmd, ymd, fmt, todayStr, addDays, nights, weekday, datesInRange, isoNow, businessToday };
