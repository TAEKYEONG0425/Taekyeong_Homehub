// StayOps — 채널 관리 '한 달 캘린더 일괄 적용' 실행 계획(plan).
//
// queue.createJobs(state, { channels, action: 'bulk-apply', dates, rules })가
// 어댑터의 plan()을 부를 때 이 파일이 계획을 만든다. 실제 사이트 조작은 하지 않는다.
// 브리지(bridge/worker.js)는 plan.dates + plan.rules를 읽어 파트너센터 달력에서
// 날짜별로 판매 개폐·금액·객실 수를 바꾼다(드라이버가 연결된 실행기에서만).
//
// 계획에 날짜×타입 단계를 전부 펼쳐 넣지 않는 이유:
//   한 달(31일) × 5곳 × 3타입 = 465단계가 작업마다 저장돼 state.json이 커진다.
//   날짜 목록과 규칙만 담고, 펼치는 일은 실행기가 한다.
const { TYPES, TYPE_LABEL } = require('./calendar');

function bulkSteps(adapter, { dates, rules }) {
  const steps = [
    { do: 'goto', url: adapter.partnerUrl },
    { do: 'verify', target: '업체 선택이 「동성로 해밀스테이」인지 확인' },
  ];
  for (const type of TYPES) {
    const r = rules[type];
    if (!r) continue;
    steps.push({
      do: 'bulk',
      roomType: type,
      label: TYPE_LABEL[type],
      dates: dates.slice(),
      open: r.open,
      price: r.price,
      allotment: r.allotment,
      target: `${dates.length}일 ${TYPE_LABEL[type]} 판매 설정 일괄 변경`,
    });
  }
  steps.push({ do: 'verify', target: `${dates.length}일 변경 결과(개폐·금액·잔여)를 읽어 evidence에 기록` });
  return steps;
}

function plan(adapter, ctx = {}) {
  const dates = Array.isArray(ctx.dates) ? ctx.dates.filter(Boolean) : [];
  const rules = ctx.rules || {};
  if (dates.length === 0) return null;
  if (!TYPES.some((t) => rules[t])) return null;
  return {
    url: adapter.partnerUrl,
    date: dates[0],
    dates: dates.slice(),
    rules,
    steps: bulkSteps(adapter, { dates, rules }),
    confirmation: `${dates.length}일 × ${TYPES.filter((t) => rules[t]).map((t) => TYPE_LABEL[t]).join('·')} 일괄 반영`,
  };
}

module.exports = { plan, bulkSteps };
