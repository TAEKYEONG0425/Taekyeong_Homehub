import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fixMisrecognitions,
  koreanNumber,
  normalizeKoreanNumbers,
  normalizeSpeech,
  parseAmountMl,
  parseDiaperKind,
  parseDurationMinutes,
  parseFeedSide,
  parseFeedingMode,
  parseRelativeMinutes,
} from '../lib/voice-ko.mjs';

test('한국어 숫자 — 한글 수사를 숫자로', () => {
  assert.equal(koreanNumber('백이십'), 120);
  assert.equal(koreanNumber('이십오'), 25);
  assert.equal(koreanNumber('팔십'), 80);
  assert.equal(koreanNumber('십'), 10);
  assert.equal(koreanNumber('백'), 100);
  assert.equal(koreanNumber('스물다섯'), 25);
  assert.equal(koreanNumber('열다섯'), 15);
  assert.equal(koreanNumber('24'), 24);
  assert.equal(koreanNumber('아무말'), null);
});

test('숫자 정규화 — 단위가 붙은 말만 숫자로, 시간은 분으로 합친다', () => {
  assert.equal(normalizeKoreanNumbers('백이십'), '120');
  assert.equal(normalizeKoreanNumbers('팔십 미리'), '80미리');
  assert.equal(normalizeKoreanNumbers('이십오 분'), '25분');
  assert.equal(normalizeKoreanNumbers('한 시간 반'), '90분');
  assert.equal(normalizeKoreanNumbers('두 시간'), '120분');
  assert.equal(normalizeKoreanNumbers('세 시간'), '180분');
  assert.equal(normalizeKoreanNumbers('1시간 30분'), '90분');
  assert.equal(normalizeKoreanNumbers('열다섯 분'), '15분');
  // 숫자로 보이지 않는 한 글자 단어는 건드리지 않는다.
  assert.equal(normalizeKoreanNumbers('이불 좀 꺼'), '이불 좀 꺼');
  assert.equal(normalizeKoreanNumbers('사과 먹었어'), '사과 먹었어');
});

test('오인식 보정 — 분뉴·기저기·수연·모욕 같은 STT 실수를 모은다', () => {
  assert.match(fixMisrecognitions('부뉴 백이십'), /분유/);
  assert.match(fixMisrecognitions('기저기 응아'), /기저귀 응가/);
  assert.match(fixMisrecognitions('수연 타이머'), /수면 타이머/);
  assert.match(fixMisrecognitions('모욕 시켜'), /목욕/);
  assert.match(fixMisrecognitions('유측 팔십'), /유축/);
  assert.match(fixMisrecognitions('낮짐 잤어'), /낮잠/);
  assert.equal(normalizeSpeech('  “부뉴”   백이십 미리  '), '분유 120미리');
});

test('분량·시간·상대 시각 읽기', () => {
  assert.equal(parseAmountMl('분유 120ml'), 120);
  assert.equal(parseAmountMl('백이십 미리 먹였어'), 120);
  assert.equal(parseAmountMl('팔십 밀리리터'), 80);
  assert.equal(parseAmountMl('수유 90 먹였어'), 90);
  assert.equal(parseAmountMl('기저귀 갈았어'), null);

  assert.equal(parseDurationMinutes('한 시간 반'), 90);
  assert.equal(parseDurationMinutes('1시간 30분'), 90);
  assert.equal(parseDurationMinutes('사십 분'), 40);
  assert.equal(parseDurationMinutes('10분 전부터'), null, '전 시각은 길이가 아니다');
  assert.equal(parseDurationMinutes('그냥 기록'), null);

  assert.equal(parseRelativeMinutes('10분 전부터 잤어'), 10);
  assert.equal(parseRelativeMinutes('이십오 분 전에'), 25);
  assert.equal(parseRelativeMinutes('한 시간 전에'), 60);
  assert.equal(parseRelativeMinutes('방금 깼어'), 0);
  assert.equal(parseRelativeMinutes('낮잠 잤어'), null);
});

test('수유 방식·방향·기저귀 구분', () => {
  assert.equal(parseFeedingMode('분유 120'), 'formula');
  assert.equal(parseFeedingMode('모유 왼쪽'), 'breast');
  assert.equal(parseFeedingMode('유축 팔십'), 'pumped');
  assert.equal(parseFeedingMode('수유'), null);

  assert.equal(parseFeedSide('모유 왼쪽'), 'left');
  assert.equal(parseFeedSide('오른쪽 먹였어'), 'right');
  assert.equal(parseFeedSide('우유 먹였어'), null, '우유를 오른쪽으로 읽지 않는다');

  assert.equal(parseDiaperKind('소변'), 'pee');
  assert.equal(parseDiaperKind('응가'), 'poop');
  assert.equal(parseDiaperKind('대변'), 'poop');
  assert.equal(parseDiaperKind('둘 다'), 'both');
  assert.equal(parseDiaperKind('기저귀'), null);
});
