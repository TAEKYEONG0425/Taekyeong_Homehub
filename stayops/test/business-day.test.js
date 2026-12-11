// 영업일(비즈니스 데이) 11:00 KST 경계 테스트 — Node 내장만 사용. Run: npm test
// 태경님 요청(2026-12-12): "자정 말고 오전 11시에 날짜가 넘어가게, 10:59까지는 전날이 오늘."
//  - 10:59:59 KST 까지 → 영업일 = 달력상 전날
//  - 11:00:00 KST 부터 → 영업일 = 달력상 오늘
//  - 시간대에 기대지 않게 UTC 순간(ISO)으로 넣어 검증한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const BD = require('../public/business-day.js');
const D = require('../lib/dates.js');

// KST 시각을 UTC ISO 문자열로 (KST = UTC+9)
const kst = (s) => new Date(Date.parse(s + '+09:00'));

test('10:59:59까지는 전날이 영업일, 11:00:00부터 오늘이 영업일', () => {
  assert.equal(BD.businessToday(kst('2026-12-12T10:59:59')), '2026-12-11');
  assert.equal(BD.businessToday(kst('2026-12-12T10:59:00')), '2026-12-11');
  assert.equal(BD.businessToday(kst('2026-12-12T00:00:00')), '2026-12-11');
  assert.equal(BD.businessToday(kst('2026-12-12T09:30:00')), '2026-12-11');
  assert.equal(BD.businessToday(kst('2026-12-12T11:00:00')), '2026-12-12');
  assert.equal(BD.businessToday(kst('2026-12-12T23:59:59')), '2026-12-12');
});

test('달력상 오늘과 영업일은 00:00~10:59에 하루 다르다', () => {
  const early = kst('2026-12-12T03:20:00');
  assert.equal(BD.calendarToday(early), '2026-12-12');
  assert.equal(BD.businessToday(early), '2026-12-11');
  assert.equal(BD.isBusinessToday('2026-12-11', early), true);
  assert.equal(BD.isBusinessToday('2026-12-12', early), false);
});

test('월·연 경계도 11시 기준으로 넘어간다', () => {
  assert.equal(BD.businessToday(kst('2027-01-01T06:00:00')), '2026-12-31');
  assert.equal(BD.businessToday(kst('2027-01-01T11:00:00')), '2027-01-01');
});

test('시간대(TZ)와 상관없이 같은 KST 순간은 같은 영업일', () => {
  // UTC로 표현한 같은 순간 = 2026-12-11T16:30:00Z (KST 12-12 01:30)
  const iso = '2026-12-11T16:30:00Z';
  assert.equal(BD.businessToday(iso), '2026-12-11');
  assert.equal(BD.businessToday(Date.parse(iso)), '2026-12-11');
  assert.equal(BD.nowText(iso), '01:30');
  assert.equal(BD.nowMinutes(iso), 90);
});

test('lib/dates.js도 같은 영업일을 돌려준다 (서버가 쓰는 경로)', () => {
  const early = kst('2026-12-12T08:00:00');
  assert.equal(D.businessToday(early), '2026-12-11');
  assert.equal(D.businessToday(kst('2026-12-12T11:00:00')), '2026-12-12');
  // 기존 fmt(달력일)는 그대로 — 영업일과 구분해 쓴다
  assert.equal(D.fmt(early), '2026-12-12');
});

test('영업일 모듈은 날짜·시각만 다룬다 (대실을 시간으로 지우지 않는다)', () => {
  // 태경님 정정(2026-12-12): 대실은 종료 시각이 지나도 카드 윗단에 그대로 유지.
  // 예약이 취소·삭제되어 목록에서 빠질 때만 1단으로 돌아간다.
  assert.equal(BD.dayuseExpired, undefined);
  assert.equal(BD.dayuseEnd, undefined);
});
