// 캘린더 제목 오타·띄어쓰기 관용 파싱 테스트 — Node 내장만 사용. Run: npm test
// 태경님 지적(2026-12-12 #39302): "근데 정해진 양식이 있잖아 만약 디럭스인데 디릭스라고
// 적히거나 좀 잘 못 적히면 어떡해?" — 오타 한 글자로 예약이 통째로 빠지면 안 된다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCalendarTitle, buildCalendarTitle, titleForRoom } = require('../lib/calendar');

test('디럭스 오타: 디릭스·디력스·딜럭스·디럭 모두 DLX', () => {
  for (const word of ['디릭스', '디력스', '딜럭스', '디럭']) {
    const p = parseCalendarTitle(`306${word}-홍길동(때)도`);
    assert.ok(p, word + ' 파싱 실패');
    assert.equal(p.typeId, 'DLX', word);
    assert.equal(p.roomNumber, '306');
    assert.equal(p.guestName, '홍길동');
    assert.equal(p.channel, 'yeogi');
    assert.equal(p.transport, 'walk');
    assert.equal(p.kind, 'stay');
    assert.equal(p.validRoom, true);
    assert.equal(p.typo, true, word + '는 표준 표기가 아니므로 typo=true');
  }
});

test('미니룸 오타: 미니륨·미니롬·미니르 모두 MINI', () => {
  for (const word of ['미니륨', '미니롬', '미니르', '미니룸', '미니']) {
    const p = parseCalendarTitle(`509${word}-김철수(야)차`);
    assert.ok(p, word + ' 파싱 실패');
    assert.equal(p.typeId, 'MINI', word);
    assert.equal(p.roomNumber, '509');
    assert.equal(p.guestName, '김철수');
    assert.equal(p.channel, 'nol');
    assert.equal(p.transport, 'car');
  }
});

test('대실 오타: 대쉴·데실도 대실(dayuse) + 시간 파싱', () => {
  for (const word of ['대쉴', '데실', '대실']) {
    const p = parseCalendarTitle(`307${word}-이영희(꿀)도 15-20`);
    assert.ok(p, word + ' 파싱 실패');
    assert.equal(p.kind, 'dayuse', word);
    assert.equal(p.typeId, null);
    assert.equal(p.roomNumber, '307');
    assert.equal(p.guestName, '이영희');
    assert.equal(p.channel, 'kkulstay');
    assert.deepEqual(p.timeRange, { startHour: 15, endHour: 20 });
  }
});

test('타입과 이름 사이가 -가 아니라 띄어쓰기여도 읽는다 (호실+타입이 확실할 때)', () => {
  const p = parseCalendarTitle('306디럭스 박민수(때)도');
  assert.ok(p, '띄어쓰기 제목 파싱 실패');
  assert.equal(p.roomNumber, '306');
  assert.equal(p.typeId, 'DLX');
  assert.equal(p.guestName, '박민수');
  assert.equal(p.channel, 'yeogi');
  assert.equal(p.transport, 'walk');
  assert.equal(p.spaceSeparated, true);
  // 호실과 타입 사이의 공백은 예전처럼 허용
  assert.equal(parseCalendarTitle('305 디럭스-김준재(야)차').roomNumber, '305');
});

test('띄어쓰기만 있고 호실도 채널도 없으면 예약으로 오해하지 않는다', () => {
  assert.equal(parseCalendarTitle('디럭스 김민'), null);
  assert.equal(parseCalendarTitle('대실 청소'), null);
  assert.equal(parseCalendarTitle('미니바 구매'), null);
  assert.equal(parseCalendarTitle('연장 1시간 30분'), null);
});

test('미배정(호실 없음)이어도 채널 코드가 있으면 읽는다', () => {
  const p = parseCalendarTitle('디릭스-김민(때)');
  assert.ok(p);
  assert.equal(p.roomNumber, null);
  assert.equal(p.typeId, 'DLX');
  assert.equal(p.channel, 'yeogi');
  assert.equal(p.validRoom, true);
});

test('예약이 아닌 일정은 지금처럼 null (개인·정산·회의·메모)', () => {
  for (const t of ['노르 회의', '해밀스테이 청소', '개인 일정 - 병원', '정산', '연장', '',
    '306이다영(이른입실)14시 2만 결재요망', '306디럭스홍길동(때)']) {
    assert.equal(parseCalendarTitle(t), null, JSON.stringify(t));
  }
});

test('오타 제목도 우리 호실 범위 검사를 그대로 한다', () => {
  const p = parseCalendarTitle('304디릭스-홍길동(네)도');
  assert.ok(p);
  assert.equal(p.roomNumber, '304');
  assert.equal(p.validRoom, false);
  assert.equal(p.typeId, 'DLX');
});

test('배정으로 호실을 바꿔도 오타 제목의 뒷부분이 변하지 않는다', () => {
  // 예전에는 오타 제목이 파싱되지 않아 제목을 새로 만들면서 손님 메모가 사라졌다.
  const t = titleForRoom({ calendarTitle: '306디릭스-홍길동(때)도 3257. 미리주차', typeId: 'DLX', kind: 'stay', guestName: '홍길동' }, '302');
  assert.equal(t, '302디릭스-홍길동(때)도 3257. 미리주차');
  // 호실 없는 오타 제목은 맨 앞에 호실만 붙는다
  assert.equal(titleForRoom({ calendarTitle: '디릭스-김민(때)', typeId: 'DLX', kind: 'stay', guestName: '김민' }, '301'), '301디릭스-김민(때)');
});

test('표준 표기는 typo=false, 시간·채널·이동수단 파싱은 예전 그대로', () => {
  const p = parseCalendarTitle('306대실-김동혁(꿀)차 18:30-23:30');
  assert.equal(p.typo, false);
  assert.equal(p.spaceSeparated, false);
  assert.deepEqual(p.timeRange, { startHour: 18, endHour: 23, startMin: 30, endMin: 30 });
  assert.equal(buildCalendarTitle({ roomNumber: '307', kind: 'dayuse', guestName: '전혜수', channel: 'nol', transport: 'walk', timeRange: { startHour: 15, endHour: 20 } }), '307대실-전혜수(야)도 15-20');
});
