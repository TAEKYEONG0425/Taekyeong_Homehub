// StayOps — 놀(NOL / 야놀자) 파트너 채널 어댑터. 실행 계획(plan)만 만든다.
//
// 2026-12-11 실제 화면 확인(대구 동성로 해밀스테이, partner.yanolja.com):
//   - 오늘 입실 예약: 대실 1 / 숙박 4
//   - 「오늘 판매마감」 영역: 대실·숙박 각각 「마감」 체크박스 (현재 "판매중입니다")
//   - 잔여 재고 표: 12.11 대실 1/2, 숙박 4/8 / 12.12 숙박 6/7 …
//   ⚠ 체크 즉시 적용될 수 있다. 브리지는 승인된 작업에서만 체크한다.

const bulkPlan = require('./bulk-plan');
const validateInput = require('./validate');

module.exports = {
  id: 'nol',
  name: '놀 (NOL)',
  kind: 'ota',
  partnerUrl: 'https://partner.yanolja.com/',
  loginUrl: 'https://partner.yanolja.com/',
  sessionHint: 'partner.yanolja.com 로그인 세션(신뢰기기 등록됨)',
  ui: {
    closeCheckbox: '오늘 판매마감 체크박스',
    stayTab: '숙박',
    dayuseTab: '대실',
  },
  plan(action, ctx = {}) {
    // 한 달 캘린더 일괄 적용(날짜 여럿 × 3타입) — 계획은 bulk-plan.js 한 곳에서 만든다.
    if (action === 'bulk-apply') return bulkPlan.plan(this, ctx);
    const date = ctx.date || null;
    if (action === 'close-today') {
      return {
        url: this.partnerUrl,
        date,
        steps: [
          { do: 'goto', url: this.partnerUrl },
          { do: 'verify', target: '업체가 「대구 동성로 해밀스테이」인지 확인' },
          { do: 'click', target: `숙박 오늘 판매마감 체크박스 (${date})` },
          { do: 'click', target: `대실 오늘 판매마감 체크박스 (${date})`, note: '대실을 운영하지 않는 날이면 건너뜀' },
          { do: 'verify', target: '두 항목이 마감 상태로 표시되는지' },
        ],
        confirmation: '판매마감 체크 반영',
      };
    }
    if (action === 'open-today') {
      return {
        url: this.partnerUrl,
        date,
        steps: [
          { do: 'goto', url: this.partnerUrl },
          { do: 'click', target: '숙박 마감 체크 해제' },
          { do: 'fill', target: '잔여 재고', value: ctx.remaining == null ? 1 : ctx.remaining },
          { do: 'verify', target: `잔여 재고 ${ctx.remaining == null ? 1 : ctx.remaining}로 표시` },
        ],
        confirmation: '잔여 1실 열림',
      };
    }
    if (action === 'sync') {
      return {
        url: this.partnerUrl,
        date,
        steps: [
          { do: 'goto', url: this.partnerUrl },
          { do: 'read', target: '오늘 입실 예약(대실/숙박)과 오늘 판매마감 상태' },
          { do: 'read', target: '잔여 재고 표(날짜별 대실/숙박 판매·총량)' },
        ],
        confirmation: '읽은 값은 evidence.text로 반환',
      };
    }
    return null;
  },
  // 공통 입력 검증(5개 예약처가 같은 규칙) — queue가 작업을 만들기 전에 부른다.
  validate(action, ctx) { return validateInput.validate(action, ctx); },
};
