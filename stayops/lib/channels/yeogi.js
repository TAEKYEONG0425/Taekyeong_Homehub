// StayOps — 여기어때(Yeogi) 파트너 채널 어댑터. 실행 계획(plan)만 만든다.
//
// 2026-12-11 실제 화면 확인(동성로 해밀스테이, ad.goodchoice.kr/home):
//   - 오늘 객실 현황: 판매 4 · 잔여 5(숙박 4 / 대실 1) · 판매액 308,000원
//   - 객실별 표: 미니룸 / 디럭스 / 디럭스(도보전용)
//   - 빠른 설정: 「만실 설정(영업종료)」 「주차장 만차 설정」 「오늘 판매 마감(대실)」
//   - 상세: 「숙박 판매설정」 「대실 판매설정」
//   ⚠ 클릭 한 번에 실제 영업종료가 걸릴 수 있다. 브리지는 dryRun=false + 승인된 작업에서만 누른다.

const bulkPlan = require('./bulk-plan');
const validateInput = require('./validate');

module.exports = {
  id: 'yeogi',
  name: '여기어때',
  kind: 'ota',
  partnerUrl: 'https://ad.goodchoice.kr/home',
  loginUrl: 'https://ad.goodchoice.kr/login',
  sessionHint: 'ad.goodchoice.kr 로그인 세션(동성로 해밀스테이 업체 선택 상태)',
  ui: {
    quickSalesStop: '만실 설정(영업종료)',
    quickParkingFull: '주차장 만차 설정',
    quickDayuseStop: '오늘 판매 마감(대실)',
    staySettings: '숙박 판매설정',
    dayuseSettings: '대실 판매설정',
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
          { do: 'verify', target: '업체 선택이 「동성로 해밀스테이」인지 확인' },
          { do: 'click', target: '만실 설정(영업종료)' },
          { do: 'confirm-dialog', target: '확인 버튼', note: '확인창 문구를 evidence.text에 그대로 기록' },
          { do: 'verify', target: '오늘 잔여가 0(만실)으로 표시되는지' },
        ],
        confirmation: '만실 설정 반영(잔여 0)',
      };
    }
    if (action === 'open-today') {
      return {
        url: this.partnerUrl,
        date,
        steps: [
          { do: 'goto', url: this.partnerUrl },
          { do: 'click', target: '숙박 판매설정' },
          { do: 'fill', target: '오늘 판매 수량/잔여', value: ctx.remaining == null ? 1 : ctx.remaining },
          { do: 'click', target: '저장' },
          { do: 'verify', target: '오늘 잔여가 1 이상으로 표시되는지' },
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
          { do: 'read', target: '오늘 객실 현황(판매/잔여/판매액)과 객실별 표' },
          { do: 'read', target: '12시간 내 입실 예정 목록(손님·객실·시간)' },
        ],
        confirmation: '읽은 값은 evidence.text로 반환',
      };
    }
    return null;
  },
  // 공통 입력 검증(5개 예약처가 같은 규칙) — queue가 작업을 만들기 전에 부른다.
  validate(action, ctx) { return validateInput.validate(action, ctx); },
};
