// 일간 일정(오늘 일정) 계산 테스트 — Node 내장만 사용. Run: npm test
// 태경님 요청(2026-12-12 #39203): 주간 달력에서 일간으로도 보고, 제목이 잘리지 않고 전체 보이게.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../public/daily-view.js');
const B = require('../public/board-meta.js');

const rooms = [
  { id: 'R305', number: '305', typeId: 'DLX' },
  { id: 'R306', number: '306', typeId: 'DLX' },
  { id: 'R309', number: '309', typeId: 'MINI' },
  { id: 'R501', number: '501', typeId: 'DLX' },
];
const channelName = id => ({ yeogi: '여기어때', nol: '야놀자', agoda: '아고다', manual: '직접', naver: '네이버' }[id] || id);
const opts = { rooms, types: [], channelName };

const LONG_TITLE_1 = '306이다영(이른입실)14시 2만 결재요망';
const LONG_TITLE_2 = '305미니-차유미(때)차 3257. 미리주차';

const bookings = [
  {
    id: 'B1', roomId: 'R306', typeId: 'DLX', channel: 'yeogi', guestName: '이다영',
    checkIn: '2026-12-11', checkOut: '2026-12-13', pricePerNight: 85000, status: 'confirmed',
    kind: 'stay', calendarTitle: LONG_TITLE_1,
  },
  {
    id: 'B2', roomId: 'R305', typeId: 'MINI', channel: 'yeogi', guestName: '차유미',
    checkIn: '2026-12-12', checkOut: '2026-12-13', pricePerNight: 85000, status: 'confirmed',
    kind: 'stay', calendarTitle: LONG_TITLE_2, transport: '차',
    extension: { minutes: 90, payment: 'need' },
  },
  {
    id: 'B3', roomId: 'R501', typeId: 'DLX', channel: 'nol', guestName: '김민수',
    checkIn: '2026-12-12', checkOut: '2026-12-12', status: 'confirmed', kind: 'dayuse',
    timeRange: { startHour: 15, endHour: 20 }, pricePerNight: 30000,
    calendarTitle: '대실-김민수(야)도 15-20',
  },
  // 체크아웃 날(12/13)에는 안 나와야 한다
  {
    id: 'B4', roomId: 'R309', typeId: 'MINI', channel: 'agoda', guestName: '박민',
    checkIn: '2026-12-11', checkOut: '2026-12-12', pricePerNight: 45000, status: 'confirmed',
    kind: 'stay', calendarTitle: '309박민(아)',
  },
  // 취소 예약은 빠진다
  {
    id: 'B5', roomId: 'R306', typeId: 'DLX', channel: 'manual', guestName: '취소',
    checkIn: '2026-12-12', checkOut: '2026-12-13', status: 'cancelled', kind: 'stay',
  },
];
const unassigned = [
  { id: 'U1', typeId: 'MINI', stayType: '숙박', kind: 'stay', channel: 'yeogi', guestName: '윤승주',
    checkIn: '2026-12-12', checkOut: '2026-12-13', title: '미니-윤승주(때)차' },
  { id: 'U2', typeId: 'DLX', stayType: '숙박', kind: 'stay', channel: 'naver', guestName: '다른날',
    checkIn: '2026-12-19', checkOut: '2026-12-20', title: '디럭스-다른날(네)' },
];

test('선택한 날짜의 확정 예약·미배정만 모은다 (체크아웃 날·취소 제외)', () => {
  const s = D.buildSchedule({ date: '2026-12-12', bookings, unassigned, ...opts });
  const ids = s.rows.map(r => r.id);
  assert.deepEqual(ids, ['B2', 'B1', 'B3', 'U1']); // 305 → 306 → 501(대실) → 미배정
  assert.equal(s.summary.total, 4);
  assert.equal(s.summary.stay, 2);
  assert.equal(s.summary.day, 1);
  assert.equal(s.summary.unassigned, 1);
});

test('원문 캘린더 제목을 한 글자도 자르지 않고 그대로 담는다 (말줄임 없음)', () => {
  const s = D.buildSchedule({ date: '2026-12-12', bookings, unassigned, ...opts });
  const r1 = s.rows.find(r => r.id === 'B1');
  const r2 = s.rows.find(r => r.id === 'B2');
  assert.equal(r1.title, LONG_TITLE_1);
  assert.equal(r2.title, LONG_TITLE_2);
  // 제목이 잘렸는지 알려 주는 표시(…·ellipsis)가 값에 섞이면 안 된다
  for (const r of s.rows) assert.doesNotMatch(r.title, /(…|\.\.\.)$/);
  // 손님 이름·원문 제목이 따로 보존된다
  assert.equal(r1.guest, '이다영');
});

test('행마다 호실·타입·채널 풀네임·기간·요금이 채워진다', () => {
  const s = D.buildSchedule({ date: '2026-12-12', bookings, unassigned, ...opts });
  const r1 = s.rows.find(r => r.id === 'B1');
  assert.equal(r1.roomNumber, '306');
  assert.equal(r1.roomLabel, '306');
  assert.equal(r1.typeLabel, '디럭스-연박(2박)');
  assert.equal(r1.channelName, '여기어때');
  assert.equal(r1.when, '12/11~12/13 · 2박');
  assert.match(r1.priceText, /1박 85,000원/);
  assert.match(r1.priceText, /2박 합계 170,000원/);

  const r2 = s.rows.find(r => r.id === 'B2');
  assert.equal(r2.typeLabel, '미니룸↑', '미니룸 예약이 디럭스 방(305)에 있으면 미니룸↑');
  assert.match(r2.when, /차량/);
});

test('대실은 시간과 요금이 붙고, 미배정은 호실 대신 미배정으로 나온다', () => {
  const s = D.buildSchedule({ date: '2026-12-12', bookings, unassigned, ...opts });
  const day = s.rows.find(r => r.id === 'B3');
  assert.equal(day.kind, 'dayuse');
  assert.equal(day.typeLabel, '대실');
  assert.match(day.when, /12\/12 대실 15-20시/);
  assert.equal(day.priceText, '30,000원');
  // 대실은 타입 라벨이 '대실' 하나 (화면에서 같은 배지를 두 번 붙이지 않는다)
  assert.equal(day.typeLabel, '대실');

  const un = s.rows.find(r => r.id === 'U1');
  assert.equal(un.kind, 'unassigned');
  assert.equal(un.roomLabel, '미배정');
  assert.equal(un.title, '미니-윤승주(때)차');
  assert.equal(un.channelName, '여기어때');
  // 미배정은 항상 마지막
  assert.equal(s.rows[s.rows.length - 1].kind, 'unassigned');
});

test('차/도(캘린더 표기 car/walk)는 차량/도보로 읽힌다', () => {
  const mk = transport => D.rowOf({ id: 'X', roomId: 'R306', typeId: 'DLX', channel: 'naver', guestName: '홍',
    checkIn: '2026-12-12', checkOut: '2026-12-13', status: 'confirmed', kind: 'stay', transport }, '2026-12-12', opts);
  assert.match(mk('car').when, /차량/);
  assert.match(mk('walk').when, /도보/);
  assert.match(mk('차').when, /차량/);
  assert.match(mk('도').when, /도보/);
});

test('연장은 "연장 1시간 30분 (12:30) · 결제필요"로 행에 담긴다', () => {
  const s = D.buildSchedule({ date: '2026-12-12', bookings, unassigned, ...opts });
  const r2 = s.rows.find(r => r.id === 'B2');
  assert.equal(r2.extensionText, '연장 1시간 30분 (12:30) · 결제필요');
  assert.equal(r2.extensionPaid, false);
  assert.equal(s.summary.extensions, 1);
});

test('머리글·요약 문구', () => {
  const s = D.buildSchedule({ date: '2026-12-12', bookings, unassigned, ...opts });
  assert.equal(D.headerText('2026-12-12', s.summary), '12/12 (토) 전체 일정 · 4건');
  assert.equal(D.summaryText(s.summary), '숙박 2 · 대실 1 · 미배정 1 · 연장 1');
  assert.equal(D.headerText('2026-12-13', { total: 0 }), '12/13 (일) 전체 일정 · 0건');
  assert.equal(D.summaryText({ total: 0 }), '일정 없음');
  assert.equal(D.emptyText('2026-12-13'), '12/13 (일)에 잡힌 예약이 없습니다.');
});

test('빈 날은 행이 없고, 체크아웃 다음 날에는 안 나온다', () => {
  const s = D.buildSchedule({ date: '2026-12-13', bookings: bookings.filter(b => b.id === 'B1'), unassigned: [], ...opts });
  assert.equal(s.rows.length, 0);
});

test('연박은 체크인~체크아웃 전날까지 각 날짜에 나오고, 체크아웃 당일에는 빠진다', () => {
  const in12 = D.buildSchedule({ date: '2026-12-12', bookings, unassigned: [], ...opts }).rows.map(r => r.id);
  assert.ok(in12.includes('B1'), '12/12에는 12/11~13 연박이 있음');
  assert.ok(!in12.includes('B4'), 'B4는 12/12이 체크아웃 당일이라 12/12에는 없다');
  const out13 = D.buildSchedule({ date: '2026-12-13', bookings, unassigned: [], ...opts }).rows.map(r => r.id);
  assert.ok(!out13.includes('B1'), '체크아웃 당일(12/13)에는 안 나옴');
  assert.ok(!out13.includes('B3'), '대실은 그 날 하루만');
});

test('시각이 바뀌어도 요일 표기는 한국 기준 그대로', () => {
  assert.equal(D.dayLabel('2026-12-12'), '12/12 (토)');
  assert.equal(D.dayLabel('2026-12-13'), '12/13 (일)');
  assert.equal(D.dayLabel('2026-01-01'), '1/1 (목)');
  // board-meta와 같은 답을 준다
  assert.equal(B.extensionText({ minutes: 180, payment: 'paid' }), '연장 3시간 (14:00) · 결제완료');
});
