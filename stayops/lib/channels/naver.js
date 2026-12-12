// StayOps — 네이버 스마트플레이스(예약) 채널 어댑터. 실행 계획(plan)만 만든다.
//
// 2026-12-11 실제 화면 확인(해밀스테이, partner.booking.naver.com/bizes/878582):
//   - 로그인 정상(업체 「해밀스테이」), 상단 탭: 업체정보 / 예약 / 리뷰 / 고객 / 통계
//   - 예약 화면 미리보기 주소는 booking.naver.com/booking/3/bizes/844793 로
//     스마트플레이스 bizes(878582)와 번호가 다르다. 예약 재고/마감은 「예약」 탭에서 다룬다.
//   - 현재 예약 0건, 리뷰 0건(미노출 상태).
//
// 2026-12-12 공개 도움말 확인(스마트플레이스 사업주 고객센터):
//   예약상품 > 상품 선택 > 일정/가격 > [가격수정]·[재고수정] (설정 즉시 적용) / 일정설정 > 휴무일.
//   숙박형은 일별 재고가 0이면 공개 달력에 마감·매진으로 보인다 → StayOps 는 '재고 0 = 마감'으로 다룬다.
//   실행기(lib/channels/executor/sites/naver.js)가 재고수정 창에서 기간·재고를 넣고 저장한다.

const bulkPlan = require('./bulk-plan');
const validateInput = require('./validate');

module.exports = {
  id: 'naver',
  name: '네이버',
  kind: 'ota',
  partnerUrl: 'https://partner.booking.naver.com/bizes/878582',
  bookingUrl: 'https://partner.booking.naver.com/bizes/878582/booking',
  publicBookingUrl: 'https://booking.naver.com/booking/3/bizes/844793',
  loginUrl: 'https://partner.booking.naver.com/',
  sessionHint: 'partner.booking.naver.com 로그인 세션(xorud8584 운영자 권한)',
  ui: {
    bookingTab: '예약',
    itemsMenu: '예약상품',
    scheduleTab: '일정/가격',
    stockEdit: '재고수정',
    settingsTab: '업체정보',
    statusToggle: '예약 가능/불가(노출) 토글',
  },
  plan(action, ctx = {}) {
    // 한 달 캘린더 일괄 적용(날짜 여럿 × 3타입) — 계획은 bulk-plan.js 한 곳에서 만든다.
    if (action === 'bulk-apply') return bulkPlan.plan(this, ctx);
    const date = ctx.date || null;
    if (action === 'close-today') {
      return {
        url: this.bookingUrl,
        date,
        steps: [
          { do: 'goto', url: this.partnerUrl },
          { do: 'click', target: '상단 탭 「예약」' },
          { do: 'verify', target: '예약 bizes가 878582인지 844793인지 확인해 evidence.text에 기록' },
          { do: 'click', target: `${date} 재고 0(마감) 설정` },
          { do: 'confirm-dialog', target: '확인', note: '적용/저장 후 공개 예약 달력에 마감으로 보이는지 재조회' },
          { do: 'verify', target: `${date} 재고가 마감으로 표시되는지` },
        ],
        confirmation: '판매 중지 반영',
      };
    }
    if (action === 'open-today') {
      return {
        url: this.bookingUrl,
        date,
        steps: [
          { do: 'goto', url: this.bookingUrl },
          { do: 'click', target: `${date} 판매 재개` },
          { do: 'fill', target: '재고 수량', value: ctx.remaining == null ? 1 : ctx.remaining, note: '실행기는 일정/가격 > 재고수정 창에서 기간·재고를 넣는다' },
          { do: 'verify', target: `${date} 재고가 1 이상으로 표시되는지` },
        ],
        confirmation: '잔여 1실 열림',
      };
    }
    if (action === 'sync') {
      return {
        url: this.bookingUrl,
        date,
        steps: [
          { do: 'goto', url: this.partnerUrl },
          { do: 'click', target: '상단 탭 「예약」' },
          { do: 'read', target: '예약 목록(오늘 이후)과 재고/노출 상태' },
          { do: 'read', target: '예약 화면 미리보기 URL(booking/3/bizes/…) 확인' },
        ],
        confirmation: '읽은 값은 evidence.text로 반환',
      };
    }
    return null;
  },
  // 공통 입력 검증(5개 예약처가 같은 규칙) — queue가 작업을 만들기 전에 부른다.
  validate(action, ctx) { return validateInput.validate(action, ctx); },
};
