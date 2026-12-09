/**
 * 한국어 음성 입력 정리 — 숫자 정규화 · 흔한 오인식 보정 · 시간/분량/상대 시각 읽기.
 *
 * Web Speech API(ko-KR)는 "백이십 미리", "한 시간 반", "이십오 분"처럼 숫자를 말로 주고,
 * 조용한 거실에서 "분뉴", "기저기", "수연"처럼 비슷한 소리로 잘못 받아 적기도 한다.
 * 파서(lib/voice-parser.mjs)가 규칙을 단순하게 유지하도록, 여기서 문장을 한 번 다듬는다.
 * 실행은 하지 않는다 — 순수 문자열 처리만 한다.
 */

/* ------------------------------------------------------------------ 숫자 */

const SINO_DIGIT = { 영: 0, 공: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const SINO_UNIT = { 십: 10, 백: 100, 천: 1000 };
const NATIVE = {
  한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9,
  열: 10, 스물: 20, 서른: 30, 마흔: 40, 쉰: 50, 예순: 60, 일흔: 70, 여든: 80, 아흔: 90,
};
const SINO_CHARS = '영공일이삼사오육칠팔구십백천';
const NATIVE_CHARS = '한다섯여섯일곱여덟아홉열스물서른마흔쉰예순일흔여든아흔두세네';
const NUM_RUN = `[${SINO_CHARS}${NATIVE_CHARS}]+`;
/** 숫자 뒤에 붙어야 뜻이 분명해지는 단위. 이 단위가 있을 때만 글자를 숫자로 바꾼다. */
const COUNT_UNIT = '시간|분|초|개|번|알|미리|밀리리터|밀리|ml|cc|도|퍼센트|프로|시|숟가락|스푼';

/** '24', '이십사', '스물넷', '열다섯' 같은 한 토큰을 숫자로. 못 읽으면 null. */
export function koreanNumber(token) {
  const value = String(token == null ? '' : token).trim();
  if (!value) return null;
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);

  // 고유어는 두 글자 이상도 있어서 긴 단어부터 떼어 낸다("열다섯" = 열 + 다섯).
  const natives = Object.keys(NATIVE).sort((a, b) => b.length - a.length);
  let rest = value;
  let nativeTotal = 0;
  let progressed = true;
  while (rest && progressed) {
    progressed = false;
    for (const word of natives) {
      if (!rest.startsWith(word)) continue;
      nativeTotal += NATIVE[word];
      rest = rest.slice(word.length);
      progressed = true;
      break;
    }
  }
  if (!rest) return nativeTotal;

  let total = nativeTotal;
  let current = 0;
  for (const ch of rest) {
    if (SINO_DIGIT[ch] !== undefined) {
      current = SINO_DIGIT[ch];
    } else if (SINO_UNIT[ch] !== undefined) {
      total += (current || 1) * SINO_UNIT[ch];
      current = 0;
    } else if (NATIVE[ch] !== undefined) {
      total += NATIVE[ch];
      current = 0;
    } else {
      return null;
    }
  }
  const result = total + current;
  return Number.isFinite(result) ? result : null;
}

/**
 * 문장 안의 한국어 숫자를 아라비아 숫자로 바꾼다.
 *   "백이십 미리"   → "120 미리"
 *   "한 시간 반"     → "90분"
 *   "이십오 분 전"   → "25 분 전"
 *   "세 시간"        → "180분"
 * 단위가 붙은 숫자만 바꾸므로 "이", "사" 같은 한 글자 단어를 숫자로 오해하지 않는다.
 */
export function normalizeKoreanNumbers(raw) {
  let text = String(raw == null ? '' : raw);

  // 1) 고유어 시간: "한 시간" → "1시간"
  text = text.replace(new RegExp(`(${Object.keys(NATIVE).join('|')})\\s*(시간|시)`, 'g'), (m, word, unit) => {
    const n = NATIVE[word];
    return n === undefined ? m : `${n}${unit}`;
  });

  // 2) 단위가 붙은 한글 숫자: "이십오 분", "팔십 미리", "백이십ml"
  text = text.replace(new RegExp(`(${NUM_RUN})\\s*(${COUNT_UNIT})`, 'gi'), (m, run, unit) => {
    const n = koreanNumber(run);
    return n === null ? m : `${n}${unit}`;
  });

  // 3) 시간+분(+반)은 분으로 합친다: "1시간 30분"·"1시간 반"·"2시간" → "90분"·"120분"
  text = text.replace(/(\d{1,3})\s*시간(?:\s*(\d{1,2})\s*분)?\s*(반)?/g, (m, hours, minutes, half) => {
    const total = Number(hours) * 60 + (minutes ? Number(minutes) : 0) + (half ? 30 : 0);
    return Number.isFinite(total) ? `${total}분` : m;
  });

  // 4) 단위 없이 홀로 남은 한글 숫자: 십·백이 들어간 덩어리만 바꾼다("백이십" → 120).
  text = text.replace(new RegExp(NUM_RUN, 'g'), (run) => {
    if (run.length < 2 || !/[십백천]/.test(run)) return run;
    const n = koreanNumber(run);
    return n === null ? run : String(n);
  });

  return text;
}

/* -------------------------------------------------------------- 오인식 보정 */

/**
 * 조용한 방에서 자주 나오는 STT 오인식·구어체 변형. 긴 표현을 먼저 바꾼다.
 * 같은 뜻의 단어를 하나로 모으는 것이 목적이므로, 파서는 정규식 한 줄로 판단할 수 있다.
 */
const SPEECH_FIXES = [
  // 수유
  [/부뉴|분뉴|분유우|분류|분뉴우/g, '분유'],
  [/모우|모유우|모유우유/g, '모유'],
  [/유측|유촉|유추|짠유/g, '유축'],
  [/젖병|젓병|젖볍/g, '젖병'],
  [/직수|직쑤/g, '직수'],
  // 기저귀
  [/기저기|기저긔|기저구|기저기이|기즈기/g, '기저귀'],
  [/응아|응가아|앙가|응까|똥까|똥꼬/g, '응가'],
  [/쉬야|쉬아|쉬야아|오줌아/g, '쉬'],
  [/대변우|대변아/g, '대변'],
  // 목욕
  [/모욕|목요|목육|모육/g, '목욕'],
  // 수면
  [/수연|수면우|숨면|수몐/g, '수면'],
  [/낮짐|낮쟘|낮잠아|낫잠/g, '낮잠'],
  [/밤짐|밤쟘|밤잠아|받잠/g, '밤잠'],
  [/잤어요|잣어|잣어요|잤서|잤슴/g, '잤어'],
  [/깨써|깻어|깨쓰|깨수/g, '깼어'],
  // 방향
  [/왼짝|왼족|왼쪼|좌측|좌촉|좌츨/g, '왼쪽'],
  [/오른짝|오른족|오른쪼|우측|우촉|우츨/g, '오른쪽'],
  // 시간 표현
  [/벙큼|방끔|방금우|바금|방금으/g, '방금'],
  [/짐깨|즤금|지그음/g, '지금'],
  // 취소
  [/취소우|취쇼|치소|되돌리|되돌려|무뤄/g, '취소'],
];

/** 흔한 STT 오인식·구어체를 표준 단어로 모은다. */
export function fixMisrecognitions(raw) {
  let text = String(raw == null ? '' : raw);
  for (const [pattern, replacement] of SPEECH_FIXES) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

/** 파서에 넣기 전 문장 정리 — 따옴표·군더더기 제거, 오인식 보정, 숫자 정규화, 공백 정리. */
export function normalizeSpeech(raw) {
  const base = String(raw == null ? '' : raw)
    .replace(/[“”‘’"'`]/g, '')
    .replace(/[\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalizeKoreanNumbers(fixMisrecognitions(base))
    .replace(/\s+/g, ' ')
    .trim();
}

/* ----------------------------------------------------------- 시간·분량 읽기 */

/** "90분"·"1시간30분"·"1시간 반" 등을 분으로. '10분 전'처럼 상대 시각은 빼다. 못 읽으면 null. */
export function parseDurationMinutes(raw) {
  const text = normalizeKoreanNumbers(String(raw == null ? '' : raw));
  const minute = text.match(/(\d{1,3})\s*분(?!\s*(?:전|뒤|후))/);
  const hour = text.match(/(\d{1,2})\s*시간/);
  if (hour) return Number(hour[1]) * 60 + (minute ? Number(minute[1]) : 0);
  if (minute) return Number(minute[1]);
  if (/반\s*(?:시간|시간짜리)/.test(text)) return 30;
  return null;
}

/** "120ml"·"백이십 미리"·"분유 120"처럼 수유량을 읽는다. 없으면 null. */
export function parseAmountMl(raw) {
  const text = normalizeKoreanNumbers(String(raw == null ? '' : raw));
  const unit = text.match(/(\d{1,4})\s*(?:ml|미리|밀리리터|밀리|씨씨|cc)/i);
  if (unit) return Number(unit[1]);
  const eaten = text.match(/(\d{1,4})\s*(?:먹였|먹었|먹임|먹어|마셨|마심)/);
  if (eaten) return Number(eaten[1]);
  const loose = text.match(/(?:수유|분유|모유|유축|이유식|양)\s*(?:은|는|이|가|을|를)?\s*(\d{1,4})/);
  return loose ? Number(loose[1]) : null;
}

/**
 * "10분 전부터", "5분 전에", "한 시간 전" 같은 상대 시각을 분으로.
 * "방금"·"지금"·"막"은 0분. 시간 표현이 없으면 null.
 */
export function parseRelativeMinutes(raw) {
  const text = normalizeKoreanNumbers(String(raw == null ? '' : raw));
  const past = text.match(/(\d{1,3})\s*분\s*(?:전|전에|전부터|전쯤|전부터였|전부터인데|전부)/);
  if (past) return Number(past[1]);
  const hours = text.match(/(\d{1,2})\s*시간\s*전/);
  if (hours) return Number(hours[1]) * 60;
  if (/(?:방금|지금|막\s|이제\s*막|아까\s*방금)/.test(text)) return 0;
  return null;
}

/** 기저귀 구분 — 소변/대변/둘 다. */
export function parseDiaperKind(raw) {
  const text = String(raw == null ? '' : raw);
  const both = /(?:둘\s*다|둘다|같이|소변\s*(?:이랑|랑|하고)\s*대변|대변\s*(?:이랑|랑|하고)\s*소변|응가\s*(?:랑|하고)\s*쉬)/.test(text);
  if (both) return 'both';
  const poop = /(?:대변|응가|똥)/.test(text);
  const pee = /(?:소변|쉬|오줌)/.test(text);
  if (poop && !pee) return 'poop';
  if (pee && !poop) return 'pee';
  if (poop && pee) return 'both';
  return null;
}

/** 수유 방식 — 모유/분유/유축. 방향은 따로 읽는다. */
export function parseFeedingMode(raw) {
  const text = String(raw == null ? '' : raw);
  if (/(?:유축|짠유)/.test(text)) return 'pumped';
  if (/(?:분유|젖병)/.test(text)) return 'formula';
  if (/(?:모유|직수|젖\s*(?:물|먹))/.test(text)) return 'breast';
  return null;
}

/** 모유 수유 방향 — 왼쪽/오른쪽. */
export function parseFeedSide(raw) {
  const text = String(raw == null ? '' : raw);
  if (/(?:왼쪽|좌측|왼편|왼손|왼짝)/.test(text)) return 'left';
  if (/(?:오른쪽|우측|오른편|오른손)/.test(text)) return 'right';
  return null;
}
