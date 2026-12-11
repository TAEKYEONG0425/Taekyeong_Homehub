// 호실 카드 타입 라벨·연박 표기·월 바·영문 이름 한글 표기 테스트 — Node 내장만 사용. Run: npm test
// 태경님 요청(2026-12-11 실폰 사용 후):
//  - 호실 번호 옆에 상품 타입(디럭스/미니/미니↑), 2박 이상은 '디럭스-연박(2박)'처럼 박수까지
//  - 대실 시간은 손님 이름 옆('전혜수 15-20')
//  - 주간 달력 위에 월 표시 긴 바('2026년 12월 · 2027년 1월')
//  - 영문 예약자명 옆에 괄호로 한글 표기 — 원본 데이터는 건드리지 않는다
const { test } = require('node:test');
const assert = require('node:assert/strict');
const B = require('../public/board-meta.js');

const DLX_ROOM = { id: 'R302', number: '302', typeId: 'DLX' };
const MINI_ROOM = { id: 'R309', number: '309', typeId: 'MINI' };
const stay = (typeId, nights = 1) => ({
  id: 'B1', typeId, kind: 'stay',
  checkIn: '2026-12-11', checkOut: '2026-12-' + String(11 + nights).padStart(2, '0'),
});
const dayuse = (timeRange) => ({ id: 'B2', typeId: null, kind: 'dayuse', checkIn: '2026-12-11', checkOut: '2026-12-11', timeRange });

test('디럭스 예약은 디럭스 라벨', () => {
  const t = B.typeLabel(stay('DLX'), DLX_ROOM);
  assert.equal(t.kind, 'dlx');
  assert.equal(t.label, '디럭스');
});

test('미니룸 예약이 미니룸(309·509)에 있으면 일반 미니룸, 디럭스 방이면 미니룸↑', () => {
  const mini = B.typeLabel(stay('MINI'), MINI_ROOM);
  assert.equal(mini.kind, 'mini');
  assert.equal(mini.label, '미니룸');
  assert.doesNotMatch(mini.title, /업그레이드/);

  const up = B.typeLabel(stay('MINI'), DLX_ROOM);
  assert.equal(up.kind, 'mini-up');
  assert.equal(up.label, '미니룸↑');
  assert.match(up.title, /업그레이드/);
});

test('연박(2박 이상)은 박수를 함께: 디럭스-연박(2박) / 미니룸-연박(3박)', () => {
  assert.equal(B.typeLabel(stay('DLX', 2), DLX_ROOM).label, '디럭스-연박(2박)');
  assert.equal(B.typeLabel(stay('MINI', 3), MINI_ROOM).label, '미니룸-연박(3박)');
  assert.equal(B.typeLabel(stay('MINI', 2), DLX_ROOM).label, '미니룸↑-연박(2박)');
  // 1박은 박수 표기가 없다
  assert.equal(B.typeLabel(stay('DLX', 1), DLX_ROOM).label, '디럭스');
  // 박수는 박 단위 그대로 (체크인 12-11 · 체크아웃 12-14 → 3박)
  assert.equal(B.typeLabel({ id: 'X', typeId: 'DLX', kind: 'stay', checkIn: '2026-12-11', checkOut: '2026-12-14' }, DLX_ROOM).label, '디럭스-연박(3박)');
});

test('타입을 모르는 예약은 라벨 없음 (연박이면 연박(2박)만)', () => {
  assert.equal(B.typeLabel(stay(null, 1), DLX_ROOM), null);
  assert.equal(B.typeLabel(null, DLX_ROOM), null);
  const t = B.typeLabel(stay(null, 2), DLX_ROOM);
  assert.equal(t.kind, 'unknown');
  assert.equal(t.label, '연박(2박)');
});

test('대실은 타입 라벨이 대실, 시간은 이름 옆 표기(15-20)', () => {
  const t = B.typeLabel(dayuse({ startHour: 15, endHour: 20 }), DLX_ROOM);
  assert.equal(t.kind, 'day');
  assert.equal(t.label, '대실');
  assert.equal(B.dayHoursText(dayuse({ startHour: 15, endHour: 20 })), '15-20');
  assert.equal(B.dayHoursText(dayuse({ startHour: 9, endHour: 12 })), '9-12');
  // 서버 원본 문자열 시간대도 읽는다
  assert.equal(B.dayHoursText(dayuse('15:00–20:00')), '15-20');
  // stayType '대실'만 있어도 대실로 본다
  assert.equal(B.typeLabel({ id: 'X', stayType: '대실', checkIn: '2026-12-11' }, DLX_ROOM).kind, 'day');
  assert.equal(B.dayHoursText({ id: 'X', kind: 'stay' }), '');
});

test('주간 달력 건수: 숙박·대실을 나눠 표기', () => {
  assert.equal(B.countText(B.dayCounts([])), '-');
  assert.equal(B.countText(B.dayCounts([stay('DLX'), stay('MINI'), stay('DLX')])), '3건');
  assert.equal(B.countText(B.dayCounts([dayuse({ startHour: 15, endHour: 20 }), dayuse(null)])), '대2');
  assert.equal(B.countText(B.dayCounts([stay('DLX'), stay('MINI'), dayuse({ startHour: 15, endHour: 20 })])), '숙2·대1');
  assert.equal(B.countText(B.dayCounts([{ stayType: '숙박' }, { stayType: '대실' }])), '숙1·대1');
});

test('월 표시 바: 보이는 날짜의 달을 크게, 달이 바뀌면 함께 표기', () => {
  assert.equal(B.monthBarText(['2026-12-05', '2026-12-06', '2026-12-12']), '2026년 12월');
  assert.equal(B.monthBarText(['2026-12-28', '2026-12-31', '2027-01-01', '2027-01-03']), '2026년 12월 · 2027년 1월');
  // 달이 여러 번 섞여 나와도 한 번만
  assert.equal(B.monthBarText(['2026-11-30', '2026-12-01', '2026-11-29']), '2026년 11월 · 2026년 12월');
  assert.equal(B.monthBarText([]), '');
  assert.equal(B.monthBarText(null), '');
});

test('영문 이름 → 한글: 성을 앞으로 (킴·리·박 같은 한국식)', () => {
  assert.equal(B.formatGuestNameKo('daeseop kim'), 'daeseop kim(김대섭)');
  assert.equal(B.formatGuestNameKo('TAEHO LEE'), 'TAEHO LEE(이태호)');
  assert.equal(B.formatGuestNameKo('Jinhong Park'), 'Jinhong Park(박진홍)');
  assert.equal(B.formatGuestNameKo('DaBin Jang'), 'DaBin Jang(장다빈)');
  assert.equal(B.formatGuestNameKo('Seung Hyeok Cho'), 'Seung Hyeok Cho(조승혁)');
  assert.equal(B.formatGuestNameKo('BORAM KIM'), 'BORAM KIM(김보람)');
  assert.equal(B.formatGuestNameKo('JUN WOO PARK'), 'JUN WOO PARK(박준우)');
  assert.equal(B.formatGuestNameKo('kang minji'), 'kang minji(강민지)');
});

test('영문 이름 → 한글: 외국식 이름은 순서 그대로 음차', () => {
  assert.equal(B.formatGuestNameKo('Chia-Shin YANG'), 'Chia-Shin YANG(치아신 양)');
});

test('이미 한글인 이름·읽을 수 없는 이름은 그대로 둔다(중복 표기·추측 금지)', () => {
  assert.equal(B.formatGuestNameKo('정은재'), '정은재');
  assert.equal(B.formatGuestNameKo('최우혁(3809-7252)카드5.5만'), '최우혁(3809-7252)카드5.5만');
  assert.equal(B.formatGuestNameKo('김대섭(대섭)'), '김대섭(대섭)');
  assert.equal(B.formatGuestNameKo('Zzyzx Qwerty'), 'Zzyzx Qwerty');
  assert.equal(B.formatGuestNameKo(''), '');
  assert.equal(B.formatGuestNameKo(null), '');
});

// ---- 1박 기본 요금 (태경님 확정 2026-12-11) ---------------------------------
// 일~목(평일) 50,000원 / 금요일 65,000원 / 토요일 90,000원.
test('1박 기본 요금: 일~목 50,000 · 금 65,000 · 토 90,000', () => {
  assert.equal(B.nightlyRate('2026-12-13'), 50000); // 일
  assert.equal(B.nightlyRate('2026-12-14'), 50000); // 월
  assert.equal(B.nightlyRate('2026-12-15'), 50000); // 화
  assert.equal(B.nightlyRate('2026-12-16'), 50000); // 수
  assert.equal(B.nightlyRate('2026-12-17'), 50000); // 목
  assert.equal(B.nightlyRate('2026-12-18'), 65000); // 금
  assert.equal(B.nightlyRate('2026-12-19'), 90000); // 토
  assert.equal(B.nightlyRate(''), 50000);           // 날짜 없으면 평일
});

test('여러 박은 요일별 합계, 1박 평균은 반올림', () => {
  const q1 = B.stayQuote('2026-12-11', '2026-12-12'); // 금 1박
  assert.deepEqual({ nights: q1.nights, perNight: q1.perNight, total: q1.total }, { nights: 1, perNight: 65000, total: 65000 });
  const q2 = B.stayQuote('2026-12-18', '2026-12-20'); // 금 + 토 = 155,000
  assert.deepEqual({ nights: q2.nights, perNight: q2.perNight, total: q2.total }, { nights: 2, perNight: 77500, total: 155000 });
  const q3 = B.stayQuote('2026-12-17', '2026-12-20'); // 목 + 금 + 토 = 205,000
  assert.equal(q3.nights, 3);
  assert.equal(q3.total, 205000);
  assert.equal(q3.perNight, Math.round(205000 / 3));
  // 체크아웃이 없거나 같으면 1박으로 본다
  assert.equal(B.stayQuote('2026-12-19', '').total, 90000);
  assert.equal(B.stayQuote('2026-12-19', '2026-12-19').nights, 1);
  // 날짜가 없으면 0
  assert.equal(B.stayQuote('', '').nights, 0);
});

// ---- 호실 연장 표기 (태경님 2026-12-11) --------------------------------------
test('연장 시간 표기: 1시간 30분(12:30) · 3시간(14:00) · 5시간(16:00)', () => {
  assert.deepEqual(B.EXTENSION_OPTIONS.map(o => o.minutes), [90, 180, 300]);
  assert.equal(B.extensionUntil(90), '12:30');
  assert.equal(B.extensionUntil(180), '14:00');
  assert.equal(B.extensionUntil(300), '16:00');
  assert.equal(B.extensionLabel(90), '1시간 30분');
  assert.equal(B.extensionLabel(180), '3시간');
  assert.equal(B.extensionLabel(300), '5시간');
});

test('카드 연장 문구: 호실번호와 손님 이름 사이에 연장 시간·결제 상태', () => {
  assert.equal(B.extensionText({ minutes: 90, payment: 'needed' }), '연장 1시간 30분 (12:30) · 결제필요');
  assert.equal(B.extensionText({ minutes: 300, payment: 'paid' }), '연장 5시간 (16:00) · 결제완료');
  assert.equal(B.extensionText(null), '');
  assert.equal(B.extensionText({}), '');
  // 서버가 until을 같이 저장하면 그 값을 그대로 쓴다
  assert.equal(B.extensionText({ minutes: 90, until: '13:00', payment: 'paid' }), '연장 1시간 30분 (13:00) · 결제완료');
});

// ---- 잔여 객실 상태 문구 (태경님 2026-12-12) -----------------------------------
//  - 0실 이하 → '마감' (예: '미니룸 0/2실 · 마감', '잔여 0/16실 · 마감')
//  - 1실 → '마감 임박'
test('잔여 0실은 마감, 1실은 마감 임박 — 타입별 잔여 칩', () => {
  const zero = B.remainStatus(0, 2, { kind: 'chip' });
  assert.equal(zero.label, '마감');
  assert.equal(zero.tone, 'danger');
  assert.equal(zero.badgeText, '잔여 0/2실 · 마감');

  const one = B.remainStatus(1, 2, { kind: 'chip' });
  assert.equal(one.label, '마감 임박');
  assert.equal(one.tone, 'danger');

  const two = B.remainStatus(2, 14, { kind: 'chip' });
  assert.equal(two.label, '주의');
  assert.equal(two.tone, 'warn');

  const many = B.remainStatus(5, 14, { kind: 'chip' });
  assert.equal(many.label, '');
  assert.equal(many.tone, '');
});

test('머리말 잔여 배지도 0실은 마감, 1실은 마감 임박', () => {
  assert.equal(B.remainStatus(0, 16).badgeText, '잔여 0/16실 · 마감');
  assert.equal(B.remainStatus(0, 16).label, '마감');
  assert.equal(B.remainStatus(1, 16).badgeText, '잔여 1/16실 · 마감 임박');
  assert.equal(B.remainStatus(1, 16).label, '마감 임박');
  assert.equal(B.remainStatus(2, 16).label, '마감 임박');
  assert.equal(B.remainStatus(4, 16).label, '거의 만실');
  assert.equal(B.remainStatus(5, 16).label, '');
  assert.equal(B.remainStatus(-1, 16).label, '마감', '음수도 마감');
});
