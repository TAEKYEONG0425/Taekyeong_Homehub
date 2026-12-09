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

const KO_DIGITS = { 영: 0, 공: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const KO_NATIVE = {
  하나: 1, 한: 1, 둘: 2, 두: 2, 셋: 3, 세: 3, 넷: 4, 네: 4,
  다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9,
  열: 10, 스물: 20, 서른: 30, 마흔: 40, 쉰: 50,
};
const NUM_CHARS = '영공일이삼사오육칠팔구십백스물서른마흔쉰한두세네다섯여섯일곱여덟아홉열넷셋둘하나';
const NUM_TOKEN = `(\\d{1,3}(?:\\.\\d+)?|[${NUM_CHARS}]{1,6})`;

const TIMER_PATTERNS = [
  { id: 'feeding', re: /(?:수유|분유|모유|젖병|분유량)/ },
  { id: 'sleep', re: /(?:낮잠|수면|잠들|잤|재웠|재우|잠\s*(?:타이머|시작|기록|멈춰|일시정지|리셋))/ },
  { id: 'diaper', re: /(?:기저귀|응가|오줌|대변|소변)/ },
  { id: 'bath', re: /(?:목욕)/ },
  { id: 'solid', re: /(?:이유식|유축)/ },
];

const AGENT_PATTERNS = [
  { id: 'homebrain', re: /홈브레인/ },
  { id: 'imaju', re: /이마주/ },
  { id: 'nocktown', re: /노크타운/ },
];

export function normalizeText(raw) {
  return String(raw || '')
    .replace(/[“”‘’"'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** '24', '이십사', '스물넷' → 숫자. 못 읽으면 null. */
export function koreanNumber(token) {
  const value = String(token || '').trim();
  if (!value) return null;
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);
  let total = 0;
  let current = 0;
  for (const ch of value) {
    if (KO_DIGITS[ch] !== undefined) {
      current = KO_DIGITS[ch];
    } else if (ch === '십') {
      total += (current || 1) * 10;
      current = 0;
    } else if (ch === '백') {
      total += (current || 1) * 100;
      current = 0;
    } else if (KO_NATIVE[ch] !== undefined) {
      total += KO_NATIVE[ch];
      current = 0;
    } else {
      return null;
    }
  }
  return total + current;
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

function amountOf(text) {
  const direct = matchNumber(text, 'ml|미리|밀리리터|밀리|씨씨|cc');
  if (direct !== null) return direct;
  const eaten = text.match(new RegExp(`${NUM_TOKEN}\\s*(?:먹였|먹었|먹임)`, 'i'));
  return eaten ? koreanNumber(eaten[1]) : null;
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
  if (/(?:안방|침실)/.test(text)) {
    return command('scene.bedroom', 'scene', 'scene', 'apply', { scene: 'bedroom' });
  }
  if (/(?:외출|나갈게|집\s*비워|다녀올게)/.test(text)) {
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

function parseWeather(text) {
  if (/(?:날씨|기온|미세\s*먼지|미세먼지|덥|춥)/.test(text)) {
    return command('weather.get', 'system', 'weather', 'get');
  }
  return null;
}

function parseTimer(text) {
  const found = TIMER_PATTERNS.find((item) => item.re.test(text));
  if (!found) {
    if (/타이머/.test(text) && /(?:상태|알려|목록|뭐야|조회)/.test(text)) {
      return command('timer.status', 'timer', 'all', 'status');
    }
    return null;
  }
  let action = null;
  if (/(?:리셋|초기화|처음부터|새로\s*시작)/.test(text)) action = 'reset';
  else if (/(?:일시\s*정지|정지|중지|멈춰|멈춤|스톱|그만|잠깐\s*멈)/.test(text)) action = 'pause';
  else if (/(?:언제|얼마나|상태|알려|뭐야|조회|어때|남았|기록\s*(?:보여|알려|조회))/.test(text)) action = 'status';
  else if (/(?:했어|했습니다|했음|먹였|먹었|먹임|잤어|잤음|잠들었|재워|재웠|쌌|갈았|갔다\s*왔|완료|기록|끝났|방금|막\s)/.test(text)) action = 'log';
  else if (/(?:시작|재생|돌려|스타트|켜|시켜)/.test(text)) action = 'start';

  if (action === 'status') return command(`timer.status`, 'timer', found.id, 'status');
  if (!action) return command(`timer.status`, 'timer', found.id, 'status');
  if (action === 'log') {
    const amountMl = amountOf(text);
    return command(`timer.${action}`, 'timer', found.id, action, amountMl === null ? {} : { amountMl });
  }
  if (action === 'reset') {
    const record = /(?:기록|저장)/.test(text) && !/(?:기록\s*보여|기록\s*알려)/.test(text);
    return command(`timer.${action}`, 'timer', found.id, action, record ? { record: true } : {});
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

function parseLight(text) {
  const percent = percentOf(text);
  const brightnessMatch = text.match(/(?:밝기|밝게)\s*(?:를|은|는)?\s*(\d{1,3})/);
  const brightness = percent !== null ? percent : brightnessMatch ? Number(brightnessMatch[1]) : null;
  if (/(?:꺼|끄|어둡|내려|off)/i.test(text)) {
    return command('light.off', 'ha', 'light.living_room', 'turn_off');
  }
  if (brightness !== null) {
    return command('light.on', 'ha', 'light.living_room', 'turn_on', { brightness_pct: clampNumber(brightness, 0, 100) });
  }
  if (/(?:켜|밝|올려|on)/i.test(text)) {
    return command('light.on', 'ha', 'light.living_room', 'turn_on');
  }
  return null;
}

function parseAc(text) {
  const temp = temperatureOf(text);
  const modeMatch = text.match(/(냉방|제습|송풍|자동|난방)/);
  const mode = modeMatch ? modeMatch[1] : null;
  const params = {};
  if (temp !== null) params.temperature = clampNumber(temp, 16, 30);
  if (mode) params.mode = mode;
  if (/(?:꺼|끄|종료|off)/i.test(text)) {
    return command('ac.off', 'thinq', 'climate.living_aircon', 'turn_off');
  }
  if (/(?:켜|틀|on)/i.test(text)) {
    return command('ac.on', 'thinq', 'climate.living_aircon', 'turn_on', params);
  }
  if (temp !== null) {
    return command('ac.temperature', 'thinq', 'climate.living_aircon', 'set_temperature', { temperature: params.temperature });
  }
  if (mode) {
    return command('ac.mode', 'thinq', 'climate.living_aircon', 'set_hvac_mode', { mode });
  }
  return null;
}

function parseWasher(text) {
  if (/(?:멈|정지|중지|일시)/.test(text)) {
    return command('washer.pause', 'thinq', 'sensor.living_washer', 'pause');
  }
  if (/(?:시작|돌려|켜|빨래)/.test(text)) {
    return command('washer.start', 'thinq', 'sensor.living_washer', 'start');
  }
  return null;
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

function parseDevice(text) {
  const candidates = [
    { re: /(?:자동차|시동|블루링크|차\s*문|공조|차\s*(?:켜|꺼|잠|열))/, parse: parseCar },
    { re: /(?:tv|티비|티브이|텔레비전|넷플릭스|유튜브|유투브|hdmi|외부\s*입력|볼륨|음소거|소리)/i, parse: parseTv },
    { re: /(?:불|조명|전등|램프|스탠드|밝기)/, parse: parseLight },
    { re: /(?:에어컨|에어콘|냉방|제습|송풍|냉장고)/, parse: parseAc },
    { re: /(?:세탁기|세탁|빨래)/, parse: parseWasher },
    { re: /(?:컴퓨터|피씨|pc|데스크탑|데스크톱|본체)/i, parse: parsePc },
    { re: /(?:홈브레인|이마주|노크타운)/, parse: parseAgent },
  ];
  for (const item of candidates) {
    if (!item.re.test(text)) continue;
    const parsed = item.parse(text);
    if (parsed) return parsed;
  }
  return null;
}

/** 한 덩어리 문장 → 한 명령. 못 읽으면 null. */
export function parseSingle(raw) {
  const text = normalizeText(raw);
  if (!text) return null;
  return parseNorr(text) || parseScene(text) || parseWeather(text) || parseTimer(text) || parseDevice(text);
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
export function parseVoice(raw) {
  const text = normalizeText(raw).slice(0, 500);
  if (!text) return { ok: false, text: '', commands: [], intents: [], reason: 'empty' };

  for (const parts of candidateSplits(text)) {
    const parsed = parts.map(parseSingle);
    if (parsed.every(Boolean)) {
      return {
        ok: true,
        text,
        commands: parsed.map((p) => p.command),
        intents: parsed.map((p) => p.intent),
      };
    }
  }

  const single = parseSingle(text);
  if (!single) return { ok: false, text, commands: [], intents: [], reason: 'unparsed' };
  return { ok: true, text, commands: [single.command], intents: [single.intent] };
}
