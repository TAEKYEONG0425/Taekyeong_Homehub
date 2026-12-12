// StayOps — 꿀스테이(Coolstay) PMS 채널 어댑터. 실행 계획(plan)만 만든다.
//
// 2026-12-11 실제 화면 확인(대구 대봉 해밀스테이, pms.coolstay.co.kr/motel-biz-pc/dashboard):
//   - 빠른 설정 체크박스: 「오늘 숙박 만실(오늘 숙박 영업 종료)」 「오늘 대실 만실」 「오늘 주차장 만차」
//   - 오늘 숙박 표: 디럭스 잔여 1, 미니룸 잔여 1 / 버튼 「숙박 판매」 「숙박 마감」
//   - 오늘 대실 표: 디럭스 잔여 2, 「마감 3시간 STAY」 / 버튼 「대실 판매」 「대실 마감」
//
// 2026-12-12 판매캘린더도 확인: https://pms.coolstay.co.kr/motel-biz-pc/calendar
//   숙박/대실 탭 → 날짜 칸 선택 → 하단 [숙박 마감]/[숙박 판매] (대실은 [대실 마감]/[대실 판매]).
//   실행기(lib/channels/executor/sites/kkulstay.js)가 탭 → 날짜 → 버튼 순서로 누른다.
//   객실 수·금액 입력 창은 구조가 아직 확정되지 않아 beta 이고, 못 찾으면 needs_check 로 멈춘다.

const bulkPlan = require('./bulk-plan');
const validateInput = require('./validate');

module.exports = {
  id: 'kkulstay',
  name: '꿀스테이',
  kind: 'pms',
  partnerUrl: 'https://pms.coolstay.co.kr/motel-biz-pc/dashboard',
  loginUrl: 'https://pms.coolstay.co.kr/',
  sessionHint: 'pms.coolstay.co.kr 로그인 세션(대구 대봉 해밀스테이)',
  ui: {
    stayTab: '숙박',
    dayuseTab: '대실',
    calendarUrl: 'https://pms.coolstay.co.kr/motel-biz-pc/calendar',
    stayFullCheckbox: '오늘 숙박 만실(오늘 숙박 영업 종료)',
    dayuseFullCheckbox: '오늘 대실 만실(오늘 대실 영업 종료)',
    parkingFullCheckbox: '오늘 주차장 만차',
    stayCloseButton: '숙박 마감',
    dayuseCloseButton: '대실 마감',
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
          { do: 'verify', target: '업체가 「대구 대봉 해밀스테이」인지 확인' },
          { do: 'click', target: '오늘 숙박 만실 체크박스' },
          { do: 'click', target: '오늘 대실 만실 체크박스', note: '대실 미운영이면 건너뜀' },
          { do: 'verify', target: '두 항목이 만실로 표시되는지' },
        ],
        confirmation: '만실 체크 반영',
      };
    }
    if (action === 'open-today') {
      return {
        url: this.partnerUrl,
        date,
        steps: [
          { do: 'goto', url: this.partnerUrl },
          { do: 'click', target: '오늘 숙박 만실 체크 해제' },
          { do: 'fill', target: '객실별 판매 수량', value: ctx.remaining == null ? 1 : ctx.remaining },
          { do: 'click', target: '숙박 판매' },
          { do: 'verify', target: '숙박 잔여가 1 이상으로 표시되는지' },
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
          { do: 'read', target: '오늘 숙박/대실 표(객실명·판매·잔여·판매금액)' },
          { do: 'read', target: '12시간 내 입실 예정 내역과 이번 달 예약 수' },
        ],
        confirmation: '읽은 값은 evidence.text로 반환',
      };
    }
    return null;
  },
  // 공통 입력 검증(5개 예약처가 같은 규칙) — queue가 작업을 만들기 전에 부른다.
  validate(action, ctx) { return validateInput.validate(action, ctx); },
};
