// StayOps — 대실 기본 요금 (태경 님 2026-12-13)
//
//  "'오늘 일정'에서 대실(502 정인경·503 백지환) 카드에 요금이 안 나온다.
//   대실 요금은 30,000원이야."
//
//  - 대실(dayuse) 예약의 요금이 비어 있으면(0 · null · undefined · '') 기본 30,000원으로 채운다.
//  - 채널(야놀자·여기어때·꿀스테이…)이나 수기 입력으로 실제 금액(25,000 · 35,000 …)이 이미
//    들어 있는 대실은 **그 금액을 그대로 둔다** — 여기서 덮어쓰지 않는다.
//  - 화면 표시용 값은 public/board-meta.js 의 DAYUSE_DEFAULT_PRICE 와 같은 수다
//    (브라우저는 lib/ 를 불러올 수 없어 그쪽에 한 번 더 적어 두었다. test/dayuse-default-price.test.js 가 둘을 비교한다).
const DAYUSE_DEFAULT_PRICE = 30000;

// '50,000원' · '50000' · 50000 처럼 들어온 요금을 원 단위 정수로 (없으면 0)
function toWon(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : 0;
  const n = Number(String(v).replace(/[,\s원₩]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function isDayuse(b) {
  return !!b && (b.kind === 'dayuse' || b.stayType === '대실');
}

// 이 대실 예약에 채워 줄 기본 요금 — 이미 금액이 있으면 null(= 채우지 않음)
function missingDayusePrice(b, fallback) {
  if (!isDayuse(b)) return null;
  // 캘린더에서 들어온 예약은 금액을 지어내지 않는다(태경님 2026-12-16 "예약 문자에 가격없으면 가격 적지마" · "싹 빼").
  //   제목에 적힌 금액('카드5만')은 화면이 직접 읽어 보여 주고(public/booking-price.js), 없으면 비워 둔다.
  if (isInbound(b)) return null;
  if (toWon(b.pricePerNight) > 0) return null;
  const price = toWon(fallback);
  return price > 0 ? price : DAYUSE_DEFAULT_PRICE;
}
// 캘린더(구글 일정·ICS)에서 들어온 예약인가
function isInbound(b) {
  return !!b && (b.source === 'calendar' || b.source === 'ics');
}

// 요금이 비어 있는 대실 예약에만 기본 요금을 채운다(제자리 수정 후 같은 객체를 돌려준다).
//   totalPrice 도 비어 있으면 요금 한 건과 같게 둔다 — 호실 카드의 결제 금액(amount→totalPrice→
//   pricePerNight)과 정산이 같은 값을 보게 하기 위해서다. 이미 값이 있으면 건드리지 않는다.
function fillDayusePrice(b, fallback) {
  const price = missingDayusePrice(b, fallback);
  if (price == null) return b;
  b.pricePerNight = price;
  if (toWon(b.totalPrice) <= 0) b.totalPrice = price;
  return b;
}

// 표시용 — 대실이면 비어 있어도 기본 요금을 돌려준다.
//   단 캘린더 유입 예약은 돌려주지 않는다 — 그 기본가가 실제 결제액처럼 보이던 문제(2026-12-16 "싹 빼").
function dayusePriceOf(b, fallback) {
  if (!b) return 0;
  const own = toWon(b.pricePerNight);
  if (own > 0) return isInbound(b) ? 0 : own;
  if (!isDayuse(b)) return 0;
  if (isInbound(b)) return 0;
  const price = toWon(fallback);
  return price > 0 ? price : DAYUSE_DEFAULT_PRICE;
}

module.exports = { DAYUSE_DEFAULT_PRICE, toWon, isDayuse, isInbound, missingDayusePrice, fillDayusePrice, dayusePriceOf };
