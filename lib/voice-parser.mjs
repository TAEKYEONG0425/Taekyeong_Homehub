/**
 * 한국어 음성·자연어 명령 파서.
 *
 * 입력 예:
 *   "분유 타이머 시작해"      → timer feeding start
 *   "거실 불 꺼"              → ha light turn_off
 *   "방금 아기 낮잠 잤어"      → timer sleep log
 *   "에어컨 24도로 해 줘"      → thinq climate set_temperature
 *   "외출 모드"               → scene away
 *   "차 시동 걸어"            → agent vehicle.primary engine_start (링콩 릴레이)
 *
 * 결과는 `{ ok, commands: [{route,target,action,params}], intents }`.
 * 실행은 하지 않는다 — 실행은 commands.mjs가 맡는다.
 */
import { clampNumber } from './util.mjs';
import {
  koreanNumber,
  normalizeSpeech,
  parseAmountMl,
  parseDiaperKind,
  parseDurationMinutes,
  parseFeedSide,
  parseFeedingMode,
  parseRelativeMinutes,
} from './voice-ko.mjs';
import { dayStamp } from './dday.mjs';

const NUM_CHARS = '영공일이삼사오육칠팔구십백스물서른마흔쉰한두세네다섯여섯일곱여덟아홉열넷셋둘하나';
const NUM_TOKEN = `(\\d{1,3}(?:\\.\\d+)?|[${NUM_CHARS}]{1,6})`;
export { koreanNumber };

const TIMER_PATTERNS = [
  { id: 'feeding', re: /(?:수유|분유|모유|젖병|분유량|직수)/ },
  { id: 'sleep', re: /(?:낮잠|밤잠|수면|잠들|잤|잠잤|재웠|재우|깼|깨서|잠\s*(?:타이머|시작|기록|멈춰|일시정지|리셋))/ },
  { id: 'diaper', re: /(?:기저귀|응가|오줌|대변|소변|(?:^|\s)쉬(?:\s|했|야|봤|갔|$)|(?:^|\s)똥(?:\s|쌌|갔|$))/ },
  { id: 'bath', re: /(?:목욕)/ },
  { id: 'solid', re: /(?:이유식|유축)/ },
];

const AGENT_PATTERNS = [
  { id: 'homebrain', re: /홈브레인/ },
  { id: 'imaju', re: /이마주/ },
  { id: 'nocktown', re: /노크타운/ },
];

/** 따옴표 제거 → 오인식 보정 → 한국어 숫자 정규화까지 한 번에. */
export function normalizeText(raw) {
  return normalizeSpeech(raw).slice(0, 500);
}

function matchNumber(text, unitPattern) {
  const re = new RegExp(`${NUM_TOKEN}\\s*(?:${unitPattern})`, 'i');
  const m = text.match(re);
  if (!m) return null;
  return koreanNumber(m[1]);
}

function temperatureOf(text) {
  return matchNumber(text, '도|℃|도로');
}

function percentOf(text) {
  return matchNumber(text, '%|퍼센트|프로');
}

function volumeOf(text) {
  let m = text.match(new RegExp(`(?:볼륨|소리)\\s*,?\\s*(?:을|를|은|는)?\\s*${NUM_TOKEN}`, 'i'));
  if (m) return koreanNumber(m[1]);
  m = text.match(new RegExp(`${NUM_TOKEN}\\s*(?:으로|로)?\\s*(?:볼륨|소리)`, 'i'));
  return m ? koreanNumber(m[1]) : null;
}

function command(intent, route, target, action, params = {}) {
  return { intent, command: { route, target, action, params } };
}

function parseNorr(text) {
  if (!/(?:노르|norr|비서방)/i.test(text)) return null;
  if (!/(?:보내|전달|남겨|올려|써\s*줘|알려)/.test(text)) return null;
  let body = text
    .replace(/^(?:@?노르|norr|비서방)\s*(?:에|한테|로|으로)?\s*/i, '')
    .replace(/(?:을|를)?\s*(?:노르|norr|비서방)\s*(?:에|한테|로)?\s*/i, '')
    .replace(/(?:보내|전달|남겨|올려|써|알려)\s*(?:줘|주세요|줄래|봐)?\s*[.?!~]*$/i, '')
    .trim();
  if (!body) body = text;
  return command('norr.post', 'norr', 'norr.room', 'post', { text: body });
}

function parseScene(text) {
  if (/(?:취침|잘\s*자|자러|굿나잇|잘래|수면\s*모드)/.test(text)) {
    return command('scene.sleep', 'scene', 'scene', 'apply', { scene: 'sleep' });
  }
  // "침실2 불 켜"·"안방 난방 켜"처럼 **기기 조작**이 섮인 말은 씬이 아니다.
  const DEVICE_NOUN = /(?:불|조명|전등|램프|밝기|난방|온돌|환기|가스|콘센트|멀티탭|티비|tv|볼륨|음소거|에어컨|세탁기|건조기|식기세척기|스타일러|냉장고)/i;
  if (/(?:안방|침실)/.test(text) && !DEVICE_NOUN.test(text)) {
    return command('scene.bedroom', 'scene', 'scene', 'apply', { scene: 'bedroom' });
  }
  if (/(?:외출|나갈게|집\s*비워|다녀올게)/.test(text) && !/(?:난방|온돌|콘센트|멀티탭)/.test(text)) {
    return command('scene.away', 'scene', 'scene', 'apply', { scene: 'away' });
  }
  if (/(?:귀가|들어갈게|현관)/.test(text)) {
    return command('scene.entry', 'scene', 'scene', 'apply', { scene: 'entry' });
  }
  if (/(?:거실\s*모드|영화\s*모드)/.test(text)) {
    return command('scene.living', 'scene', 'scene', 'apply', { scene: 'living' });
  }
  if (/(?:차\s*모드|드라이브)/.test(text)) {
    return command('scene.car', 'scene', 'scene', 'apply', { scene: 'car' });
  }
  return null;
}

/**
 * 일정 추가 — "내일 병원 일정 추가해줘" 처럼 **일정/스케줄/캘린더**라는 말과 **추가·등록** 동사가
 * 함께 있을 때만 받는다(다른 말을 일정으로 잘못 알아듣지 않게).
 * 시간대는 보내지 않는다 — 타임트리에는 종일 일정으로 올라간다.
 */
const SCHEDULE_NOUN = /(?:일정|스케줄|캘린더|달력)/;
const SCHEDULE_VERB = /(?:추가|등록|넣어|넣|적어|적|잡아|올려|올리|기록|써\s*줘|써줘)/;
const WEEKDAY_INDEX = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 };
const DAY_MS = 86_400_000;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function shiftDay(base, days, timeZone) {
  return dayStamp(Date.parse(`${base}T12:00:00+09:00`) + days * DAY_MS, timeZone);
}

/** 말 속에서 날짜를 찾는다. 못 찾으면 null(=오늘로 둔다). */
function scheduleDateOf(text, { baseDay, timeZone }) {
  const add = (n) => shiftDay(baseDay, n, timeZone);
  if (/글피/.test(text)) return add(3);
  if (/모레|모래/.test(text)) return add(2);
  if (/(?:내일|명일)/.test(text)) return add(1);
  if (/(?:오늘|금일)/.test(text)) return baseDay;

  const monthDay = text.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  if (monthDay) {
    const month = Number(monthDay[1]);
    const day = Number(monthDay[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const year = Number(baseDay.slice(0, 4));
      const thisYear = `${year}-${pad2(month)}-${pad2(day)}`;
      return thisYear < baseDay ? `${year + 1}-${pad2(month)}-${pad2(day)}` : thisYear;
    }
  }

  const after = text.match(/(\d{1,2})\s*일\s*(?:뒤|후|이따)/);
  if (after) return add(Number(after[1]));

  const weekday = text.match(/(다음\s*주|담주|이번\s*주|이번주)?\s*(일|월|화|수|목|금|토)\s*요일/);
  if (weekday) {
    const target = WEEKDAY_INDEX[weekday[2]];
    const today = new Date(`${baseDay}T00:00:00Z`).getUTCDay();
    const diff = (target - today + 7) % 7;
    return add(diff + (/다음\s*주|담주/.test(weekday[1] || '') ? 7 : 0));
  }

  const dayOnly = text.match(/(?<![\d월])(\d{1,2})\s*일(?!\s*(?:뒤|후))/);
  if (dayOnly) {
    const day = Number(dayOnly[1]);
    if (day >= 1 && day <= 31) {
      const same = `${baseDay.slice(0, 7)}-${pad2(day)}`;
      if (same >= baseDay) return same;
      const nextMonth = new Date(Date.parse(`${baseDay}T00:00:00Z`) + 32 * DAY_MS).toISOString().slice(0, 7);
      return `${nextMonth}-${pad2(day)}`;
    }
  }
  return null;
}

/** 날짜·시각·"일정"·동사를 걷어 내고 남은 말을 일정 이름으로 쓴다. */
function scheduleTitleOf(text) {
  return text
    .replace(/(?:일정|스케줄|캘린더|달력)\s*(?:에다|에|으로|로)?/g, ' ')
    .replace(/(?:다음\s*주|담주|이번\s*주|이번주)?\s*(?:일|월|화|수|목|금|토)\s*요일/g, ' ')
    .replace(/\d{1,2}\s*월\s*\d{1,2}\s*일/g, ' ')
    .replace(/\d{1,2}\s*일\s*(?:뒤|후|이따)?/g, ' ')
    .replace(/(?:오늘|금일|내일|명일|모레|모래|글피)/g, ' ')
    .replace(/(?:오전|오후|아침|점심|저녁|밤|새벽)\s*\d{1,2}\s*시(?:\s*\d{1,2}\s*분)?/g, ' ')
    .replace(/\d{1,2}\s*시(?:\s*\d{1,2}\s*분)?\s*(?:반)?/g, ' ')
    .replace(/\d{1,2}\s*:\s*\d{2}/g, ' ')
    .replace(/(?:추가|등록|넣어|넣|적어|적|잡아|올려|올리|기록|써\s*줘|써줘)(?:해)?\s*(?:줘|주세요|줘요|줄래|봐|줘라)?/g, ' ')
    .replace(/(?:좀|제발|하나만|하나)/g, ' ')
    .replace(/[.?!~,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?:에다|에서|에)$/g, '')
    .trim();
}

function parseSchedule(text, { nowMs = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  if (!SCHEDULE_NOUN.test(text) || !SCHEDULE_VERB.test(text)) return null;
  // 조회·삭제 의도는 일정 추가가 아니다.
  if (/(?:알려|보여|뭐야|언제|지워|삭제|취소)/.test(text)) return null;
  const baseDay = dayStamp(nowMs, timeZone);
  const date = scheduleDateOf(text, { baseDay, timeZone }) || baseDay;
  const title = scheduleTitleOf(text).slice(0, 60);
  if (!title) return null;
  return command('schedule.add', 'schedule', 'event', 'add', { title, date });
}

/* ------------------------------------------------ 시간 예약(루틴) */

const ROUTINE_TRIGGER = /(?:예약|루틴|반복|매일|평일|주말|매주)/;
const HWATIME = /(?:(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분?)?|(\d{1,2})\s*:\s*(\d{2}))/;

/** "밤 11시", "오전 8시 30분", "7:40" → 'HH:MM'. 못 읽으면 null. */
export function routineTimeOf(text) {
  const m = HWATIME.exec(text);
  if (!m) return null;
  let hour = m[1] !== undefined ? Number(m[1]) : Number(m[3]);
  const minute = m[2] !== undefined ? Number(m[2]) : m[4] !== undefined ? Number(m[4]) : 0;
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour > 24 || minute > 59) return null;
  const at = m.index ?? 0;
  const front = text.slice(Math.max(0, at - 6), at);
  const night = /(?:밤|자정)/.test(front);
  const pm = night || /(?:오후|저녁)/.test(front);
  const am = /(?:오전|아침|새벽|상오)/.test(front);
  if (night && hour === 12) hour = 0;
  else if (pm && hour < 12) hour += 12;
  else if (am && hour === 12) hour = 0;
  if (hour === 24) hour = 0;
  return `${pad2(hour)}:${pad2(minute)}`;
}

/**
 * "매일 아침 7시 40분에 티비 켜줘 예약" · "평일 아침 7시에 난방 켜줘 예약"
 * · "내일 오전 8시에 거실 에어컨 켜줘 예약" — 시간·반복·기기·동작을 한 번에 읽어
 * 예약 등록(route 'routine')으로 넘긴다. 기기를 못 찾으면 null(다른 파서가 맡는다).
 */
export function parseRoutine(text, { nowMs = Date.now(), timeZone = 'Asia/Seoul' } = {}) {
  if (!ROUTINE_TRIGGER.test(text)) return null;
  const time = routineTimeOf(text);
  if (!time) return null;

  let type = 'daily';
  let date = null;
  let days = [];
  const weekly = text.match(/매주\s*([일월화수목금토](?:\s*(?:[·,]|과|와)?\s*[일월화수목금토])*)\s*(?:요일)?/);
  if (weekly) {
    type = 'weekdays';
    days = [...weekly[1].matchAll(/[일월화수목금토]/g)].map((m) => WEEKDAY_INDEX[m[0]]);
  } else if (/평일/.test(text)) {
    type = 'weekdays';
    days = [1, 2, 3, 4, 5];
  } else if (/주말/.test(text)) {
    type = 'weekdays';
    days = [0, 6];
  } else if (!/매일/.test(text)) {
    // "내일·오늘·모레·12월 15일"처럼 날짜를 말했으면 한 번만 하는 예약이다.
    const baseDay = dayStamp(nowMs, timeZone);
    const explicit = scheduleDateOf(text, { baseDay, timeZone });
    if (explicit) {
      type = 'once';
      date = explicit;
    }
  }

  const parsed = parseDevice(text);
  if (!parsed) return null;
  let { route, target, action, params } = parsed.command;
  if (route === 'ha') {
    // Home Assistant 이름 대신 ThinQ 앱 기기로 옮긴다(링콩 릴레이 — 집의 실제 경로).
    const appTarget = { 'media_player.living_tv': 'tv', 'light.living_room': 'light.living' }[target];
    if (!appTarget) return null;
    route = 'thinqapp';
    target = appTarget;
  }
  if (route !== 'thinq' && route !== 'thinqapp') return null;

  return command('routine.add', 'routine', 'routine', 'add', {
    route,
    target,
    action,
    params: params && typeof params === 'object' ? params : {},
    type,
    time,
    ...(date ? { date } : {}),
    ...(type === 'weekdays' ? { days } : {}),
  });
}

function parseWeather(text) {
  if (/(?:날씨|기온|미세\s*먼지|미세먼지|덥|춥)/.test(text)) {
    return command('weather.get', 'system', 'weather', 'get');
  }
  return null;
}

/**
 * "지금 몇 시야?"·"오늘 며칠이야?"·"무슨 요일이야?" — 외부 API도 AI도 없이
 * 서버 시계(Asia/Seoul)만으로 바로 한국어 답을 만든다(비용 0원).
 * 일정·예약·알람·타이머 이야기가 섞이면 시계 질문이 아니므로 넘기지 않는다.
 */
function parseClock(text) {
  if (/(?:일정|예약|알람|타이머|루틴|리마인더)/.test(text)) return null;
  const timeQuestion = /몇\s*시(?:\s*야|\s*예요|\s*에요|\s*인가요|\s*입니까|\s*지|\s*니|\s*인지)/.test(text)
    || /(?:지금|현재)\s*(?:시간|시각)/.test(text)
    || /(?:시간|시각)\s*(?:알려|불어|어때)/.test(text)
    || /^몇\s*시\s*$/.test(text);
  if (timeQuestion) return command('time.now', 'system', 'clock', 'now');

  const dateQuestion = /(?:오늘|지금|현재)\s*(?:며칠|몇\s*일|날짜|무슨\s*요일|요일)/.test(text)
    || /무슨\s*요일/.test(text)
    || /(?:며칠|날짜)\s*(?:이야|이에요|인가요|인지|알려)/.test(text);
  if (dateQuestion) return command('date.today', 'system', 'clock', 'today');
  return null;
}

/** "마지막 수유 언제야?" · "오늘 분유 몇 미리?" · "아기 얼마나 잤어?" 같은 조회 질문을 고른다. */
function queryMetricOf(text) {
  if (/(?:마지막|최근)\s*(?:수유|분유|모유|먹|잠|수면)/.test(text)) {
    return /(?:잠|수면)/.test(text) ? 'last_sleep' : 'last_feeding';
  }
  if (/(?:오늘|지금까지).*(?:분유|수유|모유|유축|미리|ml)/i.test(text) && /(?:몇|얼마|총|양)/.test(text)) return 'today_feeding';
  if (/(?:깨시|깨어\s*있는|안\s*자고|깬\s*지)/.test(text)) return 'awake';
  if (/(?:기저귀).*(?:몇|얼마나|횟수)/.test(text) || /(?:몇|얼마나)\s*번.*기저귀/.test(text)) return 'diaper_today';
  if (/(?:얼마나|몇\s*시간|총).*(?:잤|잠|수면)/.test(text) || /(?:잤|잠|수면).*(?:얼마나|몇\s*시간|총)/.test(text)) return 'sleep_total';
  if (/(?:육아|아기|요약|오늘\s*기록).*(?:상태|알려|요약|어때)/.test(text)) return 'summary';
  return null;
}

/** 수유 방식·방향, 기저귀 구분, 과거 시점 보정을 params로 모은다. */
function timerLogParams(text, id) {
  const params = {};
  const amountMl = parseAmountMl(text);
  if (amountMl !== null) params.amountMl = amountMl;

  if (id === 'feeding' || id === 'solid') {
    const mode = parseFeedingMode(text);
    const side = parseFeedSide(text);
    if (mode) params.mode = mode;
    if (side) {
      params.side = side;
      if (!params.mode) params.mode = 'breast';
    }
  }
  if (id === 'diaper') {
    const kind = parseDiaperKind(text);
    if (kind) params.diaper = kind;
  }

  // 수면·목욕처럼 "얼마나 했는지"를 말하는 기록은 길이를 함께 남긴다.
  if (id === 'sleep' || id === 'bath' || id === 'solid') {
    const duration = parseDurationMinutes(text);
    if (duration !== null && duration > 0) params.durationMinutes = duration;
  }

  const back = parseRelativeMinutes(text);
  if (back !== null && back > 0) params.backdateMinutes = back;
  return params;
}

function parseTimer(text) {
  // 1) 되돌리기 — "방금 거 취소해 줘" / "마지막 기록 되돌려"
  if (/(?:취소|되돌려|되돌리|무르)/.test(text) || (/(?:지워|삭제)/.test(text) && /(?:방금|아까|마지막|조금\s*전)/.test(text))) {
    const found = TIMER_PATTERNS.find((item) => item.re.test(text));
    return command('timer.undo', 'timer', found ? found.id : 'all', 'undo');
  }

  const found = TIMER_PATTERNS.find((item) => item.re.test(text));
  if (!found) {
    if (/타이머/.test(text) && /(?:상태|알려|목록|뭐야|조회)/.test(text)) {
      return command('timer.status', 'timer', 'all', 'status');
    }
    const metric = queryMetricOf(text);
    if (metric) return command(`timer.query`, 'timer', 'all', 'query', { metric });
    return null;
  }

  // 2) 조회 질문 — 기록을 남기는 명령보다 먼저 본다.
  const metric = queryMetricOf(text);
  if (metric && /(?:\?|언제|얼마나|몇|알려|뭐야|어때|횟수)/.test(text)) {
    return command('timer.query', 'timer', found.id, 'query', { metric });
  }

  let action = null;
  if (/(?:리셋|초기화|처음부터|새로\s*시작)/.test(text)) action = 'reset';
  else if (/(?:일시\s*정지|정지|중지|멈춰|멈춤|스톱|그만|잠깐\s*멈)/.test(text)) action = 'pause';
  else if (/(?:언제|얼마나|상태|알려|뭐야|조회|어때|남았|기록\s*(?:보여|알려|조회))/.test(text)) action = 'status';
  else if (/(?:했어|했습니다|했음|먹였|먹었|먹임|잤어|잤음|잠들었|잤|잔|재워|재웠|쌌|갈았|갔다\s*왔|완료|기록|끝났|방금|막\s|깼|깨서)/.test(text)) action = 'log';
  else if (/(?:시작|재생|돌려|스타트|켜|시켜)/.test(text)) action = 'start';

  if (action === 'status') return command(`timer.status`, 'timer', found.id, 'status');
  if (!action) {
    const guess = timerLogParams(text, found.id);
    // "유축 팔십 미리"처럼 동사 없이 분량·구분만 말해도 기록으로 받는다.
    if (guess.amountMl !== undefined || guess.diaper || guess.mode) {
      return command('timer.log', 'timer', found.id, 'log', guess);
    }
    return command(`timer.status`, 'timer', found.id, 'status');
  }
  if (action === 'log') return command('timer.log', 'timer', found.id, 'log', timerLogParams(text, found.id));
  if (action === 'reset') {
    const record = /(?:기록|저장)/.test(text) && !/(?:기록\s*보여|기록\s*알려)/.test(text);
    return command(`timer.${action}`, 'timer', found.id, action, record ? { record: true } : {});
  }
  if (action === 'start') {
    const params = {};
    const back = parseRelativeMinutes(text);
    if (back !== null && back > 0) params.backdateMinutes = back;
    return command('timer.start', 'timer', found.id, 'start', params);
  }
  return command(`timer.${action}`, 'timer', found.id, action);
}

function parseCar(text) {
  const temp = temperatureOf(text);
  if (/문/.test(text)) {
    const unlock = /(?:열어|열|풀어|해제)/.test(text);
    return command(`car.${unlock ? 'unlock' : 'lock'}`, 'agent', 'vehicle.primary', unlock ? 'unlock' : 'lock');
  }
  if (/(?:시동|엔진)/.test(text)) {
    const off = /(?:꺼|끄|종료|정지|스톱)/.test(text);
    if (off) return command('car.engine_stop', 'agent', 'vehicle.primary', 'engine_stop');
    return command('car.engine_start', 'agent', 'vehicle.primary', 'engine_start');
  }
  if (/(?:공조|에어컨|에어콘|히터|난방|냉방)/.test(text)) {
    const off = /(?:꺼|끄|종료|정지)/.test(text);
    const params = temp === null ? {} : { temperature: temp };
    return command(`car.climate_${off ? 'off' : 'on'}`, 'agent', 'vehicle.primary', off ? 'climate_off' : 'climate_on', params);
  }
  if (/(?:상태|어때|어떻게|잠겨)/.test(text)) {
    return command('car.status', 'agent', 'vehicle.primary', 'status');
  }
  return null;
}

function parseTv(text) {
  if (/(?:음소거|무음)/.test(text) || /(?:소리|볼륨)\s*(?:를|을|좀)?\s*(?:꺼|끄)/.test(text)) {
    const muted = !/(?:해제|풀|다시\s*켜)/.test(text);
    return command(`tv.mute`, 'ha', 'media_player.living_tv', 'volume_mute', { muted });
  }
  const volume = volumeOf(text);
  if (volume !== null) {
    return command('tv.volume', 'ha', 'media_player.living_tv', 'volume_set', { volume: clampNumber(volume, 0, 100) });
  }
  if (/(?:볼륨|소리)\s*(?:를|을|좀)?\s*(?:올려|높여|크게)/.test(text)) {
    return command('tv.volume_up', 'ha', 'media_player.living_tv', 'volume_step', { delta: 10 });
  }
  if (/(?:볼륨|소리)\s*(?:를|을|좀)?\s*(?:줄여|낮춰|작게)/.test(text)) {
    return command('tv.volume_down', 'ha', 'media_player.living_tv', 'volume_step', { delta: -10 });
  }
  if (/넷플릭스/.test(text)) {
    return command('tv.source', 'ha', 'media_player.living_tv', 'select_source', { source: 'Netflix' });
  }
  if (/(?:유튜브|유투브)/.test(text)) {
    return command('tv.source', 'ha', 'media_player.living_tv', 'select_source', { source: 'YouTube' });
  }
  const hdmi = text.match(/hdmi\s*([12])/i);
  if (hdmi) {
    return command('tv.source', 'ha', 'media_player.living_tv', 'select_source', { source: `HDMI ${hdmi[1]}` });
  }
  if (/(?:꺼|끄|종료|off)/i.test(text)) {
    return command('tv.off', 'ha', 'media_player.living_tv', 'turn_off');
  }
  if (/(?:켜|틀|on|재생)/i.test(text)) {
    return command('tv.on', 'ha', 'media_player.living_tv', 'turn_on');
  }
  return null;
}

function parseLight(text, options = {}) {
  const percent = percentOf(text);
  const brightnessMatch = text.match(/(?:밝기|밝게)\s*(?:를|은|는)?\s*(\d{1,3})/);
  const brightness = percent !== null ? percent : brightnessMatch ? Number(brightnessMatch[1]) : null;
  const room = roomOf(text) || 'living';
  const target = `light.${room}`;
  const off = /(?:꺼|끄|어둡|내려|off)/i.test(text);
  const on = /(?:켜|밝|올려|on)/i.test(text);
  /**
   * 홈브레인 계정이 설정된 집은 서버가 조명을 직접 켜고 끈다(폰 릴레이 없이).
   * 밝기는 홈브레인 API에 없으므로, 밝기를 말했으면 예전처럼 ThinQ 앱(링콩) 길로 보낸다.
   */
  if (options.homebrain && !unknownRoomOf(text) && (off || (on && brightness === null))) {
    return command(
      `light.${room}.${off ? 'off' : 'on'}`,
      'homebrain',
      `homebrain.light.${room}`,
      off ? 'turn_off' : 'turn_on',
    );
  }
  if (off) {
    return command(`light.${room}.off`, 'thinqapp', target, 'turn_off');
  }
  if (brightness !== null) {
    return command(`light.${room}.on`, 'thinqapp', target, 'turn_on', { brightness_pct: clampNumber(brightness, 0, 100) });
  }
  if (on) {
    return command(`light.${room}.on`, 'thinqapp', target, 'turn_on');
  }
  return null;
}

/**
 * 방 이름 → 기기 id 접미사(living · bedroom1~3). 이름이 없으면 null.
 * 이 단지 도면에서 안방(큰방)은 방2라서 같은 방으로 부른다
 * ("안방 난방 켜줘"와 "방2 난방 켜줘"가 같은 기기를 움직이게).
 */
function roomOf(text) {
  if (/거실/.test(text)) return 'living';
  if (/(?:안방|부부방|큰방)/.test(text)) return 'bedroom2';
  const named = text.match(/(?:침실|방)\s*([123])/);
  if (named) return `bedroom${named[1]}`;
  const numbered = text.match(/([123])\s*번\s*(?:방|침실)/);
  if (numbered) return `bedroom${numbered[1]}`;
  return null;
}

/**
 * 홈브레인 목록에 없는 방 이름(주방·욕실 등) — 모르는 방을 거실로 잘못 잡지 않게 한다.
 * 안방은 roomOf가 방2로 읽으므로 여기서 걸리지 않는다.
 */
function unknownRoomOf(text) {
  return /(?:주방|부엌|화장실|욕실|아이방|서재|베란다|드레스룸)/.test(text) && !roomOf(text);
}

/**
 * 난방 켜기·끄기 — "거실 난방 켜", "방1 난방 꺼", "안방 난방 켜줘".
 * 홈브레인 계정이 설정된 집은 서버가 직접 켜고 끄고(모드 0=OFF · 1=난방중),
 * 설정이 없으면 예전처럼 ThinQ 앱(링콩)으로 보낸다.
 */
function parseHeat(text, options = {}) {
  if (!/(?:난방|온돌)/.test(text)) return null;
  if (/(?:에어컨|에어콘|공조|히터)/.test(text)) return null;
  if (unknownRoomOf(text)) return null;
  const room = roomOf(text) || 'living';
  const off = /(?:꺼|끄|종료|정지|off)/i.test(text);
  const on = /(?:켜|틀|가동|on)/i.test(text);
  if (!off && !on) return null;
  const suffix = off ? 'off' : 'on';
  const action = off ? 'turn_off' : 'turn_on';
  if (options.homebrain) return command(`heat.${room}.${suffix}`, 'homebrain', `homebrain.heating.${room}`, action);
  return command(`heat.${room}.${suffix}`, 'thinqapp', `heat.${room}`, action);
}

/** 음성에서 쓰는 난방 모드 말 → 앱 모드 이름. */
const HEATING_MODE_WORDS = [
  { re: /외출/, mode: 'away' },
  { re: /예약/, mode: 'schedule' },
  { re: /타이머/, mode: 'timer' },
  { re: /온수/, mode: 'hotwater' },
  { re: /(?:잠금|잠가|잠그)/, mode: 'locked' },
];

/**
 * 홈브레인 콘센트 — "거실 콘센트 꺼", "안방 콘센트 켜줘".
 * 콘센트는 새 어휘라 기존 ThinQ 앱 기기와 겹치지 않는다.
 */
function parseSocket(text) {
  if (!/(?:콘센트|멀티탭)/.test(text)) return null;
  if (unknownRoomOf(text)) return null;
  const room = roomOf(text) || 'living';
  if (/(?:꺼|끄|종료|정지|off)/i.test(text)) return command(`socket.${room}.off`, 'homebrain', `homebrain.socket.${room}`, 'turn_off');
  if (/(?:켜|틀|on)/i.test(text)) return command(`socket.${room}.on`, 'homebrain', `homebrain.socket.${room}`, 'turn_on');
  return null;
}

/**
 * 홈브레인 난방 온도·모드 — "거실 난방 22도", "방2 난방 외출 모드로 해 줘".
 * 온도·모드는 홈브레인 계정이 설정된 집에서만 홈브레인으로 보낸다
 * (설정이 없으면 파서가 잡지 않고, 켜기·끄기는 parseHeat이 예전 길로 보낸다).
 */
function parseHeatSetting(text, options = {}) {
  if (!options.homebrain) return null;
  if (!/(?:난방|온돌)/.test(text)) return null;
  if (/(?:에어컨|에어콘|공조|히터|\b차\b)/.test(text)) return null;
  if (unknownRoomOf(text)) return null;
  const room = roomOf(text) || 'living';
  const temp = temperatureOf(text);
  const mode = HEATING_MODE_WORDS.find((item) => item.re.test(text));
  if (temp === null && !mode) return null;
  if (temp !== null) {
    return command(`heat.${room}.temperature`, 'homebrain', `homebrain.heating.${room}`, 'set_temperature', {
      temperature: clampNumber(temp, 5, 40),
    });
  }
  return command(`heat.${room}.mode`, 'homebrain', `homebrain.heating.${room}`, 'set_mode', { mode: mode.mode });
}

/** "홈브레인 거실 조명 켜"처럼 홈브레인을 직접 말할 때 — 조명·콘센트·난방. */
function parseHomebrain(text) {
  if (!/홈브레인/.test(text)) return null;
  const kind = /(?:콘센트|멀티탭)/.test(text) ? 'socket'
    : /(?:난방|온돌)/.test(text) ? 'heating'
      : /(?:불|조명|전등|램프|밝기)/.test(text) ? 'light' : '';
  if (!kind) return null;
  if (unknownRoomOf(text)) return null;
  const room = roomOf(text) || 'living';
  if (kind === 'heating') {
    const temp = temperatureOf(text);
    if (temp !== null) {
      return command(`heat.${room}.temperature`, 'homebrain', `homebrain.heating.${room}`, 'set_temperature', {
        temperature: clampNumber(temp, 5, 40),
      });
    }
  }
  if (/(?:꺼|끄|종료|정지|off)/i.test(text)) return command(`${kind}.${room}.off`, 'homebrain', `homebrain.${kind}.${room}`, 'turn_off');
  if (/(?:켜|틀|on)/i.test(text)) return command(`${kind}.${room}.on`, 'homebrain', `homebrain.${kind}.${room}`, 'turn_on');
  return null;
}

/** 세대 환기시스템. */
function parseVent(text) {
  if (!/(?:환기)/.test(text)) return null;
  if (/(?:꺼|끄|종료|정지|off)/i.test(text)) return command('vent.off', 'thinqapp', 'vent', 'turn_off');
  if (/(?:켜|가동|돌려|on)/i.test(text)) return command('vent.on', 'thinqapp', 'vent', 'turn_on');
  return null;
}

/** 주방 가스밸브 — 닫기(잠그기)만. 열기는 서버가 안전 규칙으로 막는다. */
function parseGas(text) {
  if (!/(?:가스\s*밸브|가스밸브|가스\s*차단|가스\s*잠)/.test(text)) return null;
  const wantsOpen = /(?:열|열어|풀|해제)/.test(text) && !/(?:닫|잠|잠가|끄|꺼|차단)/.test(text);
  return command(`gas.${wantsOpen ? 'open' : 'close'}`, 'thinqapp', 'gas', wantsOpen ? 'turn_on' : 'turn_off');
}

function parseAc(text) {
  const target = acTarget(text);
  const temp = temperatureOf(text);
  const modeMatch = text.match(/(냉방|제습|송풍|자동|난방)/);
  const mode = modeMatch ? modeMatch[1] : null;
  const wind = windOf(text);
  const params = {};
  if (temp !== null) params.temperature = clampNumber(temp, 18, 30);
  if (mode && !(wind && /바람/.test(text) && mode === '자동')) params.mode = mode;
  if (wind) params.wind = wind;
  const wantsWind = wind && /(?:바람|세기|풍량|약풍|강풍|송풍)/.test(text);

  if (/(?:꺼|끄|종료|off)/i.test(text)) {
    return command('ac.off', 'thinq', target, 'turn_off');
  }
  // "한 도 올려"·"두 도 내려" — 지금 목표 온도에서 증감.
  const up = /(?:올려|올리|높여|높이)/.test(text);
  const down = /(?:내려|내리|낮춰|낮추)/.test(text);
  if ((up || down) && /도/.test(text)) {
    const amount = temp !== null && temp >= 1 && temp <= 5 ? temp : 1;
    return command('ac.temperature_step', 'thinq', target, 'temperature_step', { delta: up ? amount : -amount });
  }
  if (wantsWind && !/(?:켜|틀|on)/.test(text)) {
    return command('ac.wind', 'thinq', target, 'set_fan_mode', { wind });
  }
  if (/(?:켜|틀|on)/i.test(text)) {
    return command('ac.on', 'thinq', target, 'turn_on', params);
  }
  if (temp !== null) {
    return command('ac.temperature', 'thinq', target, 'set_temperature', { temperature: params.temperature });
  }
  if (mode) {
    return command('ac.mode', 'thinq', target, 'set_hvac_mode', { mode });
  }
  if (wantsWind) {
    return command('ac.wind', 'thinq', target, 'set_fan_mode', { wind });
  }
  return null;
}

/** 방 이름(거실·안방·침실N…) → 에어컨 기기 target. 방을 말하지 않으면 거실. */
function acTarget(text) {
  const room = acRoomOf(text);
  if (!room || room === '거실') return 'climate.living_aircon';
  return `thinq.${room}에어컨`;
}

function acRoomOf(text) {
  if (/(?:안방|부부방|큰방)/.test(text)) return '안방';
  const bedroom = text.match(/침실\s*([123])/);
  if (bedroom) return `침실${bedroom[1]}`;
  if (/아기방|육아방/.test(text)) return '아기방';
  if (/서재|공부방/.test(text)) return '서재';
  if (/거실/.test(text)) return '거실';
  if (/주방|부엌/.test(text)) return '주방';
  return null;
}

/** 바람 세기 말 → 약·중·강·자동. */
function windOf(text) {
  if (/(?:바람|풍량|세기|풍).*(?:자동)|자동.*(?:바람|풍량)/.test(text)) return '자동';
  if (/(?:세게|강하게|강풍|센\s*바람|터보|강으로)/.test(text)) return '강';
  if (/(?:약하게|약풍|살랑|조용|은은|약으로)/.test(text)) return '약';
  if (/(?:중간|중풍|보통|중으로)/.test(text)) return '중';
  return null;
}

/** 세탁기·건조기·식기세척기·스타일러 — 상태·남은 시간·끄기·코스 시작·전기 사용량. */
const LAUNDRY_COURSE_WORDS = [
  '에어드라이', '1시간고속', '30분고속', '아기옷', '통세척', '리프레시', '계절옷',
  '표준', '강력', '섬세', '울', '살균', '이불', '수건', '셔츠', '정장', '교복',
  '고속', '절전', '야간', '열풍', '온풍', '송풍', '패딩', '니트', '청바지',
].sort((a, b) => b.length - a.length);

/** 문장에서 코스 이름(표준·울·아기옷…)을 집어낸다 — 긴 이름을 먼저 본다. */
function laundryCourseOf(text) {
  const flat = String(text || '').replace(/\s+/g, '');
  for (const word of LAUNDRY_COURSE_WORDS) {
    if (flat.includes(word)) return word;
  }
  return null;
}

function parseLaundry(text) {
  const kind = /(?:세탁기|세탁|빨래)/.test(text) ? 'washer'
    : /(?:건조기|건조)/.test(text) ? 'dryer'
      : /(?:식기세척기|식기\s*세척|설거지)/.test(text) ? 'dishwasher'
        : /스타일러/.test(text) ? 'styler'
          : null;
  if (!kind) return null;
  const targets = {
    washer: 'sensor.living_washer',
    dryer: 'sensor.living_dryer',
    dishwasher: 'sensor.living_dishwasher',
    styler: 'sensor.living_styler',
  };
  const target = targets[kind];
  if (/(?:전기|전력|전기세|와트|kwh)/i.test(text)) {
    return command(`${kind}.energy`, 'thinq', target, 'energy');
  }
  if (/(?:얼마나|몇\s*분|몇\s*시간|남았|남아|끝났|끝나|다\s*됐|완료|상태|돌아가|돌고|어때|언제)/.test(text)) {
    return command(`${kind}.query`, 'thinq', target, 'query');
  }
  if (/(?:꺼|끄|종료|정지|멈춰|스톱)/.test(text)) {
    return command(`${kind}.off`, 'thinq', target, 'turn_off');
  }
  if (/(?:시작|돌려|돌리|켜|빨래)/.test(text)) {
    const course = laundryCourseOf(text);
    return command(`${kind}.start`, 'thinq', target, 'start', course ? { course } : {});
  }
  return command(`${kind}.query`, 'thinq', target, 'query');
}

/** 냉장고 — 온도 조절(냉장실·냉동실)·문 열림·전기 사용량. */
function parseFridge(text) {
  if (!/(?:냉장고|냉장실|냉동실)/.test(text)) return null;
  const target = 'sensor.living_refrigerator';
  const location = /냉동/.test(text) ? '냉동실' : /냉장실/.test(text) ? '냉장실' : null;
  const temp = fridgeTempOf(text);
  if (location && temp !== null) {
    return command('fridge.temperature', 'thinq', target, 'set_fridge_temperature', { location, temperature: temp });
  }
  if (/(?:전기|전력|전기세|와트|kwh)/i.test(text)) {
    return command('fridge.energy', 'thinq', target, 'energy');
  }
  return command('fridge.query', 'thinq', target, 'query');
}

/** "냉동실 영하 18도"·"-18도"·"3도" — 냉동은 음수로 받는다. */
function fridgeTempOf(text) {
  const below = text.match(/(?:영하|마이너스)\s*([0-9]{1,2})\s*도/);
  if (below) return -Number(below[1]);
  const minus = text.match(/-\s*([0-9]{1,2})\s*도/);
  if (minus) return -Number(minus[1]);
  return temperatureOf(text);
}

function parsePc(text) {
  if (/(?:켜|부팅|깨워|wake)/i.test(text)) {
    return command('pc.wake', 'wol', 'switch.desk_pc', 'wake');
  }
  return null;
}

function parseAgent(text) {
  const found = AGENT_PATTERNS.find((item) => item.re.test(text));
  if (!found) return null;
  const status = /(?:상태|어때|온라인|있어)/.test(text);
  return command(
    `agent.${status ? 'status' : 'call'}`,
    'agent',
    found.id,
    status ? 'status' : 'call',
    status ? {} : { text },
  );
}

function parseDevice(text, options = {}) {
  const candidates = [
    { re: /(?:자동차|시동|블루링크|차\s*문|공조|차\s*(?:켜|꺼|잠|열))/, parse: parseCar },
    { re: /(?:가스\s*밸브|가스밸브|가스\s*차단|가스\s*잠)/, parse: parseGas },
    { re: /환기/, parse: parseVent },
    { re: /홈브레인/, parse: parseHomebrain },
    { re: /(?:콘센트|멀티탭)/, parse: parseSocket },
    { re: /(?:난방|온돌)/, parse: (part) => parseHeatSetting(part, options) || parseHeat(part, options) },
    { re: /(?:tv|티비|티브이|텔레비전|넷플릭스|유튜브|유투브|hdmi|외부\s*입력|볼륨|음소거|소리)/i, parse: parseTv },
    { re: /(?:불|조명|전등|램프|스탠드|밝기)/, parse: (part) => parseLight(part, options) },
    { re: /(?:냉장고|냉장실|냉동실)/, parse: parseFridge },
    { re: /(?:세탁기|세탁|빨래|건조기|건조|식기세척기|식기\s*세척|설거지|스타일러)/, parse: parseLaundry },
    { re: /(?:에어컨|에어콘|냉방|제습|송풍)/, parse: parseAc },
    { re: /(?:컴퓨터|피씨|pc|데스크탑|데스크톱|본체)/i, parse: parsePc },
    { re: /(?:홈브레인|이마주|노크타운)/, parse: parseAgent },
  ];
  for (const item of candidates) {
    if (!item.re.test(text)) continue;
    const parsed = item.parse(text, options);
    if (parsed) return parsed;
  }
  return null;
}

/** 한 덩어리 문장 → 한 명령. 못 읽으면 null. */
export function parseSingle(raw, options = {}) {
  const text = normalizeText(raw);
  if (!text) return null;
  // 시계는 가장 마지막 — "세탁기 남은 시간 알려줘"·"수유 시간 알려줘"처럼 기기·타이머 질문에
  // 섞여 들어온 '시간'을 가로채지 않도록 다른 규칙이 먼저 읽는다.
  return parseNorr(text) || parseRoutine(text, options) || parseSchedule(text, options) || parseScene(text) || parseWeather(text) || parseTimer(text) || parseDevice(text, options) || parseClock(text);
}

function candidateSplits(text) {
  const splits = [];
  const comma = text.split(/\s*(?:,\s*|그리고\s+)/).map((s) => s.trim()).filter(Boolean);
  if (comma.length > 1) splits.push(comma);
  const gogo = text.split(/(?<=[켜끄틀꺼해줘])고\s+/).map((s) => s.trim()).filter(Boolean);
  if (gogo.length > 1) splits.push(gogo);
  const hago = text.split(/\s+하고\s+/).map((s) => s.trim()).filter(Boolean);
  if (hago.length > 1) splits.push(hago);
  return splits;
}

/**
 * 문장 전체 파싱(여러 명령 지원).
 * @returns {{ok:boolean, text:string, commands:Array, intents:Array, reason?:string}}
 */
export function parseVoice(raw, options = {}) {
  const text = normalizeText(raw).slice(0, 500);
  if (!text) return { ok: false, text: '', commands: [], intents: [], reason: 'empty' };

  for (const parts of candidateSplits(text)) {
    const parsed = parts.map((part) => parseSingle(part, options));
    if (parsed.every(Boolean)) {
      return {
        ok: true,
        text,
        commands: parsed.map((p) => p.command),
        intents: parsed.map((p) => p.intent),
      };
    }
  }

  const single = parseSingle(text, options);
  if (!single) return { ok: false, text, commands: [], intents: [], reason: 'unparsed' };
  return { ok: true, text, commands: [single.command], intents: [single.intent] };
}
