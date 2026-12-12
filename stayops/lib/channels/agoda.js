// StayOps — 아고다(Agoda) 파트너 채널 어댑터.
//
// 이 파일은 "무엇을 어떻게 바꿀지"의 실행 계획(plan)만 만든다. 실제 사이트 조작은
// 금콩 브라우저 브리지가 세션을 들고 수행한다 (오라클·haemil 1GB 서버에서
// Chromium을 돌리지 않는다). 자격증명·쿠키는 여기 저장하지 않는다.
//
// 2026-12-11 실제 화면 확인(대구 동성로 해밀스테이, 파트너 ID 84905909):
//   대시보드 https://portal.agoda.com/mldc/en-us/app/reporting/dashboard/84905909
//   달력     https://portal.agoda.com/mldc/en-us/app/ari/calendar/84905909
//   달력에서 날짜를 고르면 아래 패널이 뜬다:
//     - 객실 미니룸 (1322064232) / 요금제 Room Only (22677652)
//     - 판매 개폐 라디오 Open / Closed
//     - Remaining availability 입력, Sell inclusive rate 입력
//     - Save 버튼(값이 바뀌어야 활성화)
//
// 2026-12-12 공개 문서 확인: portal.agoda.com 이 곧 YCS(옛 이름) = Partner Portal 이다.
//   Rates and availability >> Calendar 에서 날짜를 골라 Open/Closed·Remaining availability·요금을 넣고 Save.
//   객실이 Bookable 이 되려면 '객실 Open + 잔여 수 + 열린 요금제(요금)' 세 가지가 모두 필요하다.
//   실행기(lib/channels/executor/sites/agoda.js)가 이 순서대로 누른다.

const bulkPlan = require('./bulk-plan');
const validateInput = require('./validate');

module.exports = {
  id: 'agoda',
  name: '아고다',
  kind: 'ota',
  partnerUrl: 'https://portal.agoda.com/mldc/en-us/app/ari/calendar/84905909',
  loginUrl: 'https://portal.agoda.com/',
  sessionHint: 'portal.agoda.com 로그인 세션(금콩 브라우저 프로필) — 이메일 보안 링크로 1회 직접 로그인 필요',
  ui: {
    dateCellSelector: '[data-date="%DATE%"]',
    closedRadioLabel: 'Closed',
    openRadioLabel: 'Open',
    remainingInput: 'Remaining availability',
    rateInput: 'Sell inclusive rate',
    saveButton: 'Save',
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
          { do: 'click', target: `달력에서 ${date} 날짜 셀` },
          { do: 'click', target: '판매 개폐 라디오 Closed', note: '이미 Closed면 다시 누르지 말고 저장 생략' },
          { do: 'click', target: 'Save', confirm: '저장 확인창/토스트 문구를 evidence.text에 기록' },
          { do: 'verify', target: `${date} 셀이 Closed로 표시되는지` },
        ],
        confirmation: 'Save 후 셀 상태가 Closed',
      };
    }
    if (action === 'open-today') {
      return {
        url: this.partnerUrl,
        date,
        steps: [
          { do: 'goto', url: this.partnerUrl },
          { do: 'click', target: `달력에서 ${date} 날짜 셀` },
          { do: 'click', target: '판매 개폐 라디오 Open' },
          { do: 'fill', target: 'Remaining availability', value: ctx.remaining == null ? 1 : ctx.remaining, note: '1실 열기는 잔여 1' },
          { do: 'click', target: 'Save' },
          { do: 'verify', target: `${date} 셀이 1 left로 표시되는지` },
        ],
        confirmation: 'Save 후 셀 상태가 1 left',
      };
    }
    if (action === 'sync') {
      return {
        url: this.partnerUrl.replace('/app/ari/calendar/', '/app/reporting/dashboard/'),
        date,
        steps: [
          { do: 'goto', url: 'https://portal.agoda.com/mldc/en-us/app/reporting/dashboard/84905909' },
          { do: 'read', target: '오늘 체크인/체크아웃/취소 수와 이번 달 예약·매출' },
          { do: 'goto', url: this.partnerUrl },
          { do: 'read', target: `${date} 기준 날짜별 잔여(1 left / Closed / Sold out)와 요금` },
        ],
        confirmation: '읽은 값은 evidence.text로 반환, 이 어댑터는 예약을 자동 생성하지 않는다',
      };
    }
    return null;
  },
  // 공통 입력 검증(5개 예약처가 같은 규칙) — queue가 작업을 만들기 전에 부른다.
  validate(action, ctx) { return validateInput.validate(action, ctx); },
};
