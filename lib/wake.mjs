/**
 * "금콩아" 호출어(웨이크 워드) 인식 — 홈허브 상시 듣기의 순수 파서.
 *
 * 거실에서 부르는 말은 Web Speech API(ko-KR)를 거치며 흔들린다.
 *  - "금콩아"를 "금공아", "김콩아", "김공아", "금고아", "끔콩아"로 받아 적고,
 *  - "금 콩 아"처럼 음절 사이에 띄어쓰기를 넣고,
 *  - 끝에 마침표·따옴표를 붙인다.
 * 그래서 여기서는 (1) 문장을 한 번 정리하고 (2) 문장 **맨 앞**의 호출어만 찾아
 * 남은 말을 명령으로 돌려준다. 앞에서만 찾는 이유는 "몬치치한테 금콩아라고 말해"
 * 같은 문장이 엉뚱하게 명령으로 실행되지 않게 하기 위해서다.
 *
 * 실행은 하지 않는다 — 문자열 처리만 한다(브라우저·Node 양쪽에서 같은 규칙).
 * 브라우저에서는 index.html이 `<script type="module" src="lib/wake.mjs">`로 실어
 * window.HomehubWake로 쓰고, 서버는 같은 파일을 /lib/wake.mjs로 내보낸다.
 */

/** 부르는 이름 — 화면·안내 문구에서 쓴다. */
export const WAKE_WORD = '금콩아';

/**
 * 실제로 알아듣는 호출어 모양 — 설정 안내·문서·테스트가 함께 쓴다.
 * (규칙은 아래 정규식이 진짜이고, 이 목록은 "이렇게 불러도 된다"를 보여 주는 표본이다.)
 */
export const WAKE_ALIASES = [
  '금콩아', '금콩', '금콩이', '금콩이야', '금공아', '금공', '김콩아', '김콩', '김공아',
  '근콩아', '근콩', '긍콩아', '금코아', '금고아', '금통아', '끔콩아', '큼콩아',
  '콩아', '하이 금콩', '오케이 금콩', '금 콩 아',
];

/** 호출어만 들었을 때 대답하는 말. */
export const WAKE_ANSWER = '네, 말씀하세요.';

/** 호출어만 들은 뒤 명령을 기다리는 시간(ms). 10~12초 사이로 둔다. */
export const WAKE_TIMEOUT_MS = 11000;

/**
 * 호출어 앞에 붙는 감탄·호명. "어, 금콩아" "하이 금콩"처럼 자연스럽게 부른다.
 * 긴 것부터 두어야 "저기요"가 "저기"로 잘리지 않는다.
 */
const FILLERS = [
  '여보세요', '저기요', '잠깐만', '오케이', '헤이', '하이', '저기', '잠깐', '거기', '오키',
  '음', '흠', '어', '아', '야',
].sort((a, b) => b.length - a.length);

/** 호출어 앞 감탄은 여러 번 겹쳐도 받는다("어 아 금콩아"). */
const FILLER_PATTERN = `(?:${FILLERS.join('|')})[\\s]*`;

/**
 * 첫소리 — 금콩이 김콩·근콩·긍콩으로, 끔콩·큼콩으로도 들린다.
 * (거실 스피커·TV 소리가 섞이면 ㄱ이 ㄲ·ㄴ으로 새는 일이 잦아 넓게 둔다.)
 */
const HEAD = '(?:금|김|근|긍|끔|큼)';
/** 가운데 — 콩·공·꽁·쿵, 그리고 통("금통아"). */
const BODY = '(?:콩|공|꽁|쿵|통)';
/** 끝소리 — "금콩아/금콩야/금콩이/금콩이야/금콩아요". */
const TAIL = '(?:이야|이에요|아요|아|야|이|요)';
/**
 * 이름을 다 못 듣고 "콩아"만 남는 경우. 
 * 낱말 경계를 꼭 봐서 "콩나물"·"콩 아이스크림" 같은 말에 반응하지 않게 한다.
 */
const BARE = '콩\\s*(?:아|야)(?=\\s|$)';
/**
 * "금고아"·"금코아"처럼 ㅋ·ㄱ으로 새는 경우.
 * '금고'(금고 열어 줘)와 헷갈리지 않도록 아/야가 붙은 것만 호출어로 본다.
 */
const SOFT = '(?:금|김)\\s*(?:고|코)\\s*(?:아|야)';

/**
 * 문장 맨 앞의 호출어.
 *  - TAIL이 있으면("금콩아거실") 뒤에 바로 명령이 붙어도 된다.
 *  - TAIL이 없으면("금콩") 낱말 경계(공백·끝)에서만 인정해 "금공사" 같은 말을 막는다.
 */
const WAKE_RE = new RegExp(
  `^(?:${FILLER_PATTERN})*(`
  + `${HEAD}\\s*${BODY}\\s*${TAIL}`
  + `|${HEAD}\\s*${BODY}(?=\\s|$)`
  + `|${SOFT}`
  + `|${BARE}`
  + ')',
);

/** 문장부호·따옴표는 공백으로 — STT가 붙여 주는 ", . ! ?" 때문에 호출어가 잘리지 않게. */
const PUNCT = /[.,!?~…"'“”‘’`·:;(){}[\]<>\/\\|@#$%^&*_+=—–-]/g;

/**
 * 인식된 문장을 비교하기 좋게 정리한다.
 *   '  “금 콩 아”  거실  불  꺼  '  →  '금 콩 아 거실 불 꺼'
 * 음절 사이 공백은 그대로 두되, 여러 칸은 한 칸으로 줄인다.
 */
export function normalizeWakeText(raw) {
  return String(raw == null ? '' : raw)
    .normalize('NFKC')
    .replace(PUNCT, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 인식 문장에서 호출어를 찾는다.
 *
 * @returns {{
 *   woken: boolean,   // 호출어를 들었는지
 *   phrase: string,   // 들린 호출어 그대로("금 콩 아")
 *   command: string,  // 호출어 뒤에 이어 말한 명령("거실 에어컨 꺼줘"), 없으면 ''
 *   rest: string,     // command와 같음(읽기 편하게 둔 이름)
 *   text: string,     // 정리된 문장
 * }}
 */
export function detectWake(raw) {
  const text = normalizeWakeText(raw);
  const match = text.match(WAKE_RE);
  if (!match) return { woken: false, phrase: '', command: '', rest: '', text };
  const rest = text.slice(match[0].length).replace(/^[\s]+/, '');
  // 1번 그룹은 감탄("어")을 뺀 호출어만 담는다.
  return { woken: true, phrase: String(match[1] || match[0]).trim(), command: rest, rest, text };
}

/** 호출어만 있고 명령은 없는 문장인지("금콩아", "금콩아!"). */
export function isWakeOnly(raw) {
  const found = detectWake(raw);
  return found.woken && !found.command;
}

/** 문장 앞의 호출어를 떼어 낸 나머지(호출어가 없으면 원문 그대로). */
export function stripWake(raw) {
  const found = detectWake(raw);
  return found.woken ? found.command : normalizeWakeText(raw);
}

/* 브라우저에서는 index.html이 이 파일을 모듈로 실어 주고, 클래식 스크립트인 app.js가
   window.HomehubWake로 쓴다. Node(테스트)에서는 window가 없어 그냥 넘어간다. */
if (typeof window !== 'undefined') {
  window.HomehubWake = {
    WAKE_WORD,
    WAKE_ALIASES,
    WAKE_ANSWER,
    WAKE_TIMEOUT_MS,
    normalizeWakeText,
    detectWake,
    isWakeOnly,
    stripWake,
  };
}
