/**
 * 하이브리드 AI 대화 — 파서가 못 읽은 자유 질문만 Gemini / OpenAI로 보낸다.
 *
 * 원칙
 *  - 정해진 명령(가전·타이머·일정·예약·모드)은 voice-parser·executor가 그대로 처리하고
 *    이 모듈은 아예 불리지 않는다 → 외부 AI 호출 0회(0원).
 *  - 자유 질문·복합 문장만 여기로 온다. 키가 없거나 429/5xx/시간 초과(기본 8초)면
 *    조용히 실패를 돌려주고, 화면은 기존 기본 안내 문구로 매끄럽게 폴백한다.
 *  - 키는 서버 안에서만 쓴다. 응답·로그·에러 문구에 키를 절대 담지 않는다.
 *  - AI의 답은 항상 '말'일 뿐이다. 답에 명령이 섞여도 실행하지 않는다
 *    (가스밸브·차량·도어락 같은 위험 동작은 어떤 경우에도 자동 실행 금지).
 *
 * 프로바이더
 *  - HOMEHUB_AI_PROVIDER=auto(기본) → 설정된 키로 자동 선택(Gemini 먼저, 없으면 OpenAI)
 *  - gemini  HOMEHUB_GEMINI_API_KEY 또는 GEMINI_API_KEY · HOMEHUB_GEMINI_MODEL(gemini-3.5-flash-lite)
 *  - openai  HOMEHUB_OPENAI_API_KEY 또는 OPENAI_API_KEY · HOMEHUB_OPENAI_MODEL(gpt-4o-mini)
 */
import { timeLabel } from './util.mjs';

/**
 * Gemini 기본 모델. 2026-12 기준 새 API 키에서 gemini-2.5-flash는 404(NOT_FOUND)로 막히고
 * 안내되는 모델이 gemini-3.5-flash-lite다.
 */
export const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
export const OPENAI_DEFAULT_MODEL = 'gpt-4o-mini';
/** TTS로 읽기 좋은 한 줄 길이(자) — 넘으면 문장 경계에서 자른다. */
export const AI_SPEECH_MAX_CHARS = 240;
export const AI_TIMEOUT_DEFAULT_MS = 8000;
/** 오디오 한 건은 올리고 받는 시간이 있어 더 기다린다. */
export const AI_AUDIO_TIMEOUT_DEFAULT_MS = 15000;
export const AI_PROVIDERS = ['auto', 'gemini', 'openai'];

/* --------------------------------------------- 음성 오디오(Gemini 직통) 검증 */

/**
 * /api/voice-audio가 받는 오디오 형식.
 * iPad·Chrome은 audio/webm(Opus), iOS Safari는 audio/mp4를 만든다.
 * 나머지는 링콩·다른 클라이언트가 보낼 수 있는 흔한 형식이다.
 */
export const VOICE_AUDIO_MIME_TYPES = ['audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav'];
/** 오디오 원본 바이트 상한(기본 4MB) — 5초짜리 Opus 녹음은 보통 100~300KB다. */
export const VOICE_AUDIO_MAX_BYTES = 4 * 1024 * 1024;
/** 이보다 짧으면 빈 녹음으로 본다(몇 바이트짜리 머리말만 온 경우). */
export const VOICE_AUDIO_MIN_BYTES = 256;
/** 전사 문장 길이 상한 — 이상하게 긴 응답이 화면·TTS로 새지 않게. */
export const VOICE_TRANSCRIPT_MAX_CHARS = 200;

export const VOICE_AUDIO_MESSAGES = {
  empty: '녹음된 소리가 비어 있어요. 다시 말씀해 주세요.',
  badBase64: '녹음 데이터를 읽지 못했어요. 다시 말씀해 주세요.',
  tooSmall: '녹음이 너무 짧아요. 버튼을 누른 뒤 바로 말씀해 주세요.',
  tooLarge: '녹음이 너무 길어요. 한 번에 짧게 말씀해 주세요.',
  badMime: '지원하지 않는 녹음 형식이에요. (audio/webm·audio/mp4 사용)',
  unconfigured: 'Gemini 음성 인식이 아직 연결되지 않았어요. 지금처럼 브라우저 음성 인식으로 계속할게요.',
  failed: '음성을 알아듣지 못했어요. 다시 말씀해 주세요.',
};

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

/**
 * 모델에게 주는 역할·말투·안전 규칙. 상황 정보는 [지금 홈허브 상황]으로 따로 붙는다.
 * - 기기 조작을 '했다'고 말하지 않게 한다(정해진 명령만 실제로 움직인다).
 * - 위험 행동(가스밸브 열기 등)의 방법을 알려 주지 않는다.
 */
const SYSTEM_PROMPT = [
  '너는 대구 집 거실 홈허브의 마스코트 비서 "몬치치"야.',
  '가족이 말로 물어본 것에 짧고 친근한 한국어 존댓말로 1~3문장만 답해.',
  'TTS로 읽어 주기 때문에 줄바꿈·이모지·마크다운·목록 없이 한 줄로 말해.',
  '',
  '규칙:',
  '- 아래 [지금 홈허브 상황]에 있는 것만 사실로 말하고, 없는 값은 모른다고 해. 지어내지 마.',
  '- 기기를 켜고 끄거나 예약·결제·차량·가스밸브를 조작했다고 말하지 마. 조작은 정해진 명령으로만 돼.',
  '  그런 부탁이면 "그건 \'거실 불 꺼\'처럼 정해진 명령으로 말해 주세요"라고 안내해.',
  '- 위험한 행동(가스밸브 열기, 차 시동·문 열기, 안전장치 끄기)의 방법을 알려 주지 마.',
  '- 아기 건강·안전은 단정하지 말고, 걱정되는 증상이면 소아과·병원 상담을 권해.',
].join('\n');

/**
 * 하이브리드 라우팅이 켜졌을 때(Home Assistant 설정·연결됨)의 역할 — 같은 안전 규칙 위에
 * 기기 조작 부탁은 아래 [명령 라우팅] JSON 형식으로만 내보내게 한다.
 */
const SYSTEM_PROMPT_HYBRID = [
  '너는 대구 집 거실 홈허브의 마스코트 비서 "몬치치"야.',
  '가족이 말로 물어본 것에 짧고 친근한 한국어 존댓말로 답해.',
  'TTS로 읽어 주기 때문에 줄바꿈·이모지·마크다운·목록 없이 한 줄로 말해.',
  '',
  '규칙:',
  '- 아래 [지금 홈허브 상황]에 있는 것만 사실로 말하고, 없는 값은 모른다고 해. 지어내지 마.',
  '- 기기 조작 부탁은 반드시 아래 [명령 라우팅]의 JSON 형식으로만 출력해. 말로만 했다고 하지 마.',
  '- 위험한 행동(가스밸브 열기, 차 시동·문 열기, 도어락·결제·안전장치 끄기)의 방법을 알려 주지 마.',
  '- 아기 건강·안전은 단정하지 말고, 걱정되는 증상이면 소아과·병원 상담을 권해.',
].join('\n');

/** 하이브리드 라우팅 — AI가 homebrain·ha 동작을 JSON으로 고르게 한다. */
const HYBRID_INSTRUCTION = [
  '[명령 라우팅]',
  '집안 기기를 켜고 끄거나 설정을 바꿔 달라는 부탁이면 아래 JSON 하나만 출력해(설명·코드블록 없이).',
  '{"speech":"짧은 한국어 안내 1문장","actions":[{"route":"homebrain","kind":"light","room":"bedroom2","action":"turn_off"},{"route":"ha","entity_id":"media_player.living_tv","action":"turn_on"}]}',
  '- route는 "homebrain" 또는 "ha"만. 한 문장에 두 기기를 말하면 actions에 둘 다 넣어.',
  '- homebrain: kind는 light·socket·heating, room은 living·bedroom1·bedroom2(안방)·bedroom3, action은 turn_on·turn_off·toggle(난방은 set_temperature·set_mode도, temperature는 5~40, mode는 off·heating·away·timer·schedule·hotwater·locked).',
  '- ha: entity_id는 [Home Assistant 기기] 목록의 값 그대로, action은 turn_on·turn_off·toggle·set_temperature·set_hvac_mode·set_brightness·volume_set·volume_mute·media_play·media_pause·media_play_pause·select_source·set_percentage·open_cover·close_cover·stop_cover·set_position 중 그 기기에 맞는 것만.',
  '- 목록에 없는 기기·동작은 만들지 마. 가스밸브 열기·차량·도어락·결제는 넣지 마.',
  '- 기기 조작이 아닌 일반 질문이면 {"speech":"1~3문장 답"}만 출력해.',
].join('\n');

/** 자유 질문으로 받아들일 최대 글자 수 — 길게 말해도 여기까지만 보낸다. */
const QUESTION_MAX_CHARS = 300;

function httpError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function textOf(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 모델 이름은 헤더·URL에 그대로 들어가므로 안전한 글자만 받는다. 아니면 기본값. */
export function safeModelName(value, fallback) {
  const raw = textOf(value);
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/.test(raw) ? raw : fallback;
}

/** HOMEHUB_AI_PROVIDER 값 정리 — 모르는 값은 auto. */
export function normalizeProvider(value) {
  const raw = textOf(value).toLowerCase();
  return AI_PROVIDERS.includes(raw) ? raw : 'auto';
}

/**
 * 설정에서 실제로 쓸 프로바이더·키·모델을 고른다. 키는 이 결과에만 담고 밖으로 내보내지 않는다.
 * auto는 Gemini 키가 있으면 Gemini, 없으면 OpenAI. 강제 지정했는데 그 키가 없으면
 * 다른 프로바이더로 슬쩍 넘어가지 않는다(설정한 대로 안 되면 configured: false).
 */
export function resolveProvider(config = {}) {
  const ai = config.ai || {};
  const geminiKey = textOf(ai.geminiKey);
  const openaiKey = textOf(ai.openaiKey);
  const geminiModel = safeModelName(ai.geminiModel, GEMINI_DEFAULT_MODEL);
  const openaiModel = safeModelName(ai.openaiModel, OPENAI_DEFAULT_MODEL);
  const wanted = normalizeProvider(ai.provider);
  const enabled = ai.enabled !== false;

  if (!enabled) return { enabled, provider: null, key: '', model: '' };

  if (wanted === 'gemini') {
    return { enabled, provider: 'gemini', key: geminiKey, model: geminiModel };
  }
  if (wanted === 'openai') {
    return { enabled, provider: 'openai', key: openaiKey, model: openaiModel };
  }
  // auto — 설정된 키로 고른다(Gemini 먼저).
  if (geminiKey) return { enabled, provider: 'gemini', key: geminiKey, model: geminiModel };
  if (openaiKey) return { enabled, provider: 'openai', key: openaiKey, model: openaiModel };
  return { enabled, provider: null, key: '', model: '' };
}

/** 응답·화면에 내보내는 정보 — 키는 절대 넣지 않는다. */
export function publicAiInfo(config = {}) {
  const resolved = resolveProvider(config);
  return {
    configured: Boolean(resolved.key),
    provider: resolved.provider,
    model: resolved.model,
  };
}

/**
 * 오디오 MIME 정리 — `audio/webm;codecs=opus`처럼 파라미터가 붙어 와도 기본 형식만 본다.
 * 허용 목록에 없으면 '' (부르는 쪽이 400으로 돌려준다).
 */
export function normalizeAudioMime(value) {
  const raw = textOf(value).split(';')[0].trim().toLowerCase();
  return VOICE_AUDIO_MIME_TYPES.includes(raw) ? raw : '';
}

/**
 * base64 문자열을 검사하고 바이트로 푼다.
 * - 공백·줄바꿈은 지운다(브라우저·스크립트마다 줄을 바꿔 넣는다).
 * - 길이를 먼저 보고 큰 것은 풀지 않는다(상한 방어).
 * - 돌려주는 data는 Gemini inlineData에 그대로 넣는 정리된 base64다.
 *
 * @returns {{ ok: true, data: string, bytes: number } | { ok: false, code: string, status: number, message: string }}
 */
export function decodeAudioBase64(value, { maxBytes = VOICE_AUDIO_MAX_BYTES, minBytes = VOICE_AUDIO_MIN_BYTES } = {}) {
  const raw = typeof value === 'string' ? value.replace(/\s+/g, '') : '';
  if (!raw) return { ok: false, code: 'voice_audio_empty', status: 400, message: VOICE_AUDIO_MESSAGES.empty };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 !== 0) {
    return { ok: false, code: 'voice_audio_bad_base64', status: 400, message: VOICE_AUDIO_MESSAGES.badBase64 };
  }
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : VOICE_AUDIO_MAX_BYTES;
  // 대략 크기로 먼저 자른다 — 풀기 전에 4MB 넘는 요청을 걸러 낸다.
  const approx = Math.floor((raw.length * 3) / 4);
  if (approx > limit + 3) return { ok: false, code: 'voice_audio_too_large', status: 413, message: VOICE_AUDIO_MESSAGES.tooLarge };
  const buffer = Buffer.from(raw, 'base64');
  if (!buffer.length) return { ok: false, code: 'voice_audio_empty', status: 400, message: VOICE_AUDIO_MESSAGES.empty };
  if (buffer.length < Math.max(1, Number(minBytes) || 1)) {
    return { ok: false, code: 'voice_audio_too_small', status: 400, message: VOICE_AUDIO_MESSAGES.tooSmall };
  }
  if (buffer.length > limit) return { ok: false, code: 'voice_audio_too_large', status: 413, message: VOICE_AUDIO_MESSAGES.tooLarge };
  return { ok: true, data: raw, bytes: buffer.length };
}

/** 키나 비밀처럼 보이는 조각이 답변에 섞여 나오면 지운다(방어적). */
export function redactSecrets(value, ...secrets) {
  let out = String(value || '');
  for (const secret of secrets) {
    const raw = textOf(secret);
    if (raw.length >= 8) out = out.split(raw).join('••••');
  }
  return out
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '••••')
    .replace(/sk-[A-Za-z0-9_-]{16,}/g, '••••');
}

/** 여러 줄·마크다운을 TTS가 읽기 좋은 한 줄로 다듬는다. */
export function oneLineSpeech(value) {
  return String(value || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_#>]+/g, ' ')
    .replace(/\s*\r?\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/g, '')
    .trim();
}

/** 길면 문장 경계(없으면 마지막 띄어쓰기)에서 자른다. */
export function clipSpeech(value, max = AI_SPEECH_MAX_CHARS) {
  const text = String(value || '');
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '), cut.lastIndexOf('다. '));
  if (sentence > max * 0.5) return cut.slice(0, sentence + 1).trim();
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.5 ? cut.slice(0, space) : cut).trim();
}

function formatMinutes(ms) {
  const minutes = Math.max(0, Math.round((Number(ms) || 0) / 60000));
  if (minutes < 60) return `${minutes}분`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}시간 ${rest}분` : `${hours}시간`;
}

/**
 * [지금 홈허브 상황] 블록 — 안전한 요약만 담는다(대구 날씨, 오늘 일정 제목, 켜진 가전,
 * 육아 타이머). app.mjs가 상태에서 만들어 넘기고, 여기서는 문장으로만 정리한다.
 */
export function formatContext(context = {}) {
  const lines = ['[지금 홈허브 상황]'];
  const clock = context.at ? timeLabel(context.at, context.timezone || 'Asia/Seoul') : '';
  const date = textOf(context.date) || (context.at ? new Date(context.at).toISOString().slice(0, 10) : '');
  if (date || clock) lines.push(`- 지금: ${[date, clock].filter(Boolean).join(' ')} (대구)`);

  const w = context.weather;
  if (w && typeof w === 'object') {
    const temp = Number.isFinite(Number(w.temp)) ? `${w.temp}도` : '';
    const range = Number.isFinite(Number(w.high)) || Number.isFinite(Number(w.low))
      ? `(최저 ${w.low ?? '?'}도 / 최고 ${w.high ?? '?'}도)`
      : '';
    const dust = w.dust ? `, 미세먼지 ${w.dust}` : '';
    lines.push(`- 날씨: ${textOf(w.place) || '대구'} ${temp} ${textOf(w.cond)}${range}${dust}`.replace(/\s+/g, ' '));
  }

  const events = Array.isArray(context.events) ? context.events : [];
  if (events.length) {
    const titles = events.slice(0, 8).map((e) => {
      const title = textOf(e?.title);
      if (!title) return '';
      return e?.time ? `${e.time} ${title}` : title;
    }).filter(Boolean);
    lines.push(`- 오늘 일정: ${titles.length ? titles.join(', ') : '없음'}`);
  } else if (context.date) {
    lines.push('- 오늘 일정: 없음');
  }

  const onDevices = Array.isArray(context.onDevices) ? context.onDevices.filter(Boolean) : [];
  lines.push(`- 켜져 있는 가전: ${onDevices.length ? onDevices.join(', ') : '없음'}`);

  const timers = Array.isArray(context.timers) ? context.timers : [];
  if (timers.length) {
    const items = timers.slice(0, 4).map((timer) => {
      const label = textOf(timer?.label) || '타이머';
      const elapsed = formatMinutes(timer?.elapsedMs);
      if (timer?.running) return `${label} ${elapsed}째 돌고 있음`;
      return `${label} ${elapsed} 기록하고 멈춤`;
    });
    lines.push(`- 육아 타이머: ${items.join(', ')}`);
  }

  const routines = Array.isArray(context.routines) ? context.routines.filter(Boolean) : [];
  if (routines.length) lines.push(`- 시간 예약: ${routines.slice(0, 6).join(', ')}`);

  /** 하이브리드 라우팅이 켜졌을 때만 — AI가 고를 수 있는 실제 기기 목록. */
  const homebrainDevices = Array.isArray(context.homebrainDevices) ? context.homebrainDevices.filter(Boolean) : [];
  if (homebrainDevices.length) {
    lines.push('[홈브레인 기기]');
    for (const line of homebrainDevices.slice(0, 24)) lines.push(String(line));
  }
  const haDevices = Array.isArray(context.haDevices) ? context.haDevices.filter(Boolean) : [];
  if (haDevices.length) {
    lines.push('[Home Assistant 기기]');
    for (const line of haDevices.slice(0, 40)) lines.push(String(line));
  }

  return lines.join('\n');
}

/** 자유 질문 한 건을 프로바이더에 보낼 본문으로 만든다. */
function buildPrompt({ question, context }) {
  const contextText = formatContext(context);
  return `${contextText}\n\n[가족의 말]\n${question}`;
}

/**
 * 오디오 한 건에 붙이는 지시 — 전사(transcript)·명령(command)·답(reply)을 한 JSON으로 받는다.
 * 명령을 여기서 실행하지는 않는다: 실행은 app.mjs가 기존 파서·executor로 판단한다.
 */
const AUDIO_INSTRUCTION = [
  '[할 일]',
  '첨부한 오디오는 가족이 "금콩아"라고 부른 뒤 이어서 말한 목소리야. 소음·사투리·억양이 섞여 있어도 문맥으로 가장 그럴듯하게 알아들어.',
  '1) 들린 말을 그대로 한국어로 옮겨 transcript에 적어.',
  '2) 그 말이 집안 기기·타이머·일정·예약 명령이면 실행기가 알아듣는 짧은 명령문으로 command에 적어.',
  '   예: "거실 불 꺼", "에어컨 24도", "분유 120ml 먹었어", "10분 뒤 거실 불 꺼 예약". 명령이 아니면 command는 빈 문자열.',
  '3) 명령이 아닌 질문·잡담이면 reply에 1~3문장 존댓말로 답해. 명령이면 reply는 빈 문자열.',
  '4) 소리가 안 들리거나 알아들을 수 없으면 transcript를 빈 문자열로 두고 reply에 "다시 말씀해 주세요."라고 적어.',
  '기기를 켜고 끄거나 예약·결제·차량·가스밸브를 조작했다고 말하지 마. 위험한 행동의 방법도 알려 주지 마.',
  '아래 JSON 하나만 출력해. 설명·코드블록 없이.',
  '{"transcript": "...", "command": "...", "reply": "..."}',
].join('\n');

/** 하이브리드 라우팅이 켜졌을 때의 오디오 지시 — actions로 homebrain·ha 동작을 고를 수 있다. */
const AUDIO_INSTRUCTION_HYBRID = [
  '[할 일]',
  '첨부한 오디오는 가족이 "금콩아"라고 부른 뒤 이어서 말한 목소리야. 소음·사투리·억양이 섞여 있어도 문맥으로 가장 그럴듯하게 알아들어.',
  '1) 들린 말을 그대로 한국어로 옮겨 transcript에 적어.',
  '2) 집안 기기 조작 부탁이면 [명령 라우팅] 규칙대로 actions에 넣고, 실행기가 알아듣는 짧은 명령문도 command에 적어.',
  '   예: {"route":"homebrain","kind":"light","room":"bedroom2","action":"turn_off"}, {"route":"ha","entity_id":"light.desk_lamp","action":"turn_on"}',
  '   [Home Assistant 기기] 목록에 있는 entity_id만 쓰고, 목록에 없거나 위험한 동작(가스밸브 열기·차량·도어락·결제)은 넣지 마.',
  '3) 기기 조작이 아닌 질문·잡담이면 reply에 1~3문장 존댓말로 답해. 기기 조작이면 reply는 빈 문자열.',
  '4) 소리가 안 들리거나 알아들을 수 없으면 transcript를 빈 문자열로 두고 reply에 "다시 말씀해 주세요."라고 적어.',
  '아래 JSON 하나만 출력해. 설명·코드블록 없이.',
  '{"transcript": "...", "command": "...", "reply": "...", "actions": [ ... ]}',
].join('\n');

/** 오디오 요청 본문 — inlineData로 소리를, text로 상황·지시를 함께 넣는다. */
function geminiAudioBody({ system, prompt, mimeType, data }) {
  return {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{
      role: 'user',
      parts: [
        { inlineData: { mimeType, data } },
        { text: prompt },
      ],
    }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 320,
    },
  };
}

/** 모델이 코드블록·설명을 붙여도 JSON만 꺼내 읽는다. 못 읽으면 답 전체를 reply로 본다. */
export function parseAudioAnswer(raw) {
  const source = String(raw || '').replace(/```[a-zA-Z]*/g, ' ').trim();
  if (!source) return { transcript: '', command: '', reply: '', actions: [] };
  const tryParse = (text) => {
    const open = text.indexOf('{');
    const close = text.lastIndexOf('}');
    if (open === -1 || close <= open) return null;
    try {
      return JSON.parse(text.slice(open, close + 1));
    } catch {
      return null;
    }
  };
  // actions의 entity_id·action에는 밑줄(_)이 들어간다 — oneLineSpeech로 밑줄을 지우기 전에
  // 원문에서 먼저 JSON을 읽는다. 원문이 깨진 JSON이면 예전처럼 한 줄로 다듬어 다시 시도한다.
  const parsed = tryParse(source) || tryParse(oneLineSpeech(source));
  if (parsed) {
    return {
      transcript: textOf(parsed.transcript).slice(0, VOICE_TRANSCRIPT_MAX_CHARS),
      command: textOf(parsed.command).slice(0, VOICE_TRANSCRIPT_MAX_CHARS),
      reply: textOf(parsed.reply),
      actions: Array.isArray(parsed.actions) ? parsed.actions : [],
    };
  }
  return { transcript: '', command: '', reply: oneLineSpeech(source), actions: [] };
}

/**
 * 하이브리드 라우팅 응답 — `{ speech, actions }` JSON만 꺼내 읽는다.
 * JSON이 아니면 말 전체를 speech로 본다(동작 없음).
 */
export function parseHybridAnswer(raw) {
  const text = String(raw || '').replace(/```[a-zA-Z]*/g, ' ').trim();
  if (!text) return { speech: '', actions: [] };
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1));
      const speech = textOf(parsed.speech) || textOf(parsed.reply) || textOf(parsed.message);
      return { speech, actions: Array.isArray(parsed.actions) ? parsed.actions : [] };
    } catch {
      /* JSON이 아니면 말 전체로 처리 */
    }
  }
  return { speech: oneLineSpeech(text), actions: [] };
}

/**
 * Gemini 요청 본문. thinkingConfig는 넣지 않는다 — gemini-3.5-flash-lite가
 * { thinkingBudget: 0 }을 400 INVALID_ARGUMENT로 거절한다(모델마다 허용 여부가 달라
 * 모든 모델에 통하는 본문만 보낸다).
 */
function geminiBody({ prompt, system }) {
  return {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.4,
      maxOutputTokens: 220,
    },
  };
}

function openaiBody({ prompt, system, model }) {
  return {
    model,
    temperature: 0.4,
    max_tokens: 220,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ],
  };
}

function geminiText(body) {
  const candidates = Array.isArray(body?.candidates) ? body.candidates : [];
  const parts = candidates[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return parts.map((part) => (typeof part?.text === 'string' ? part.text : '')).join(' ').trim();
  }
  return '';
}

function openaiText(body) {
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join(' ').trim();
  }
  return '';
}

/**
 * fetch + 제한 시간. fetch가 signal을 무시하는 구현이어도 timeout 경쟁으로 반드시 끝난다.
 * 상태 코드는 짧은 코드로만 바꾼다(응답 본문·키는 어디에도 남기지 않는다).
 */
async function postJson(fetchImpl, url, { headers, body, timeoutMs }) {
  const controller = new AbortController();
  let timer = null;
  const expired = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        /* 이미 끝난 요청 */
      }
      reject(httpError('ai_timeout'));
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });

  const work = (async () => {
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      throw httpError(controller.signal.aborted ? 'ai_timeout' : 'ai_network');
    }
    const status = Number(res?.status) || 0;
    if (status === 429) throw httpError('ai_rate_limited');
    if (status >= 500) throw httpError('ai_unavailable');
    if (status && (status < 200 || status >= 300)) throw httpError('ai_rejected');
    let raw = '';
    try {
      raw = await res.text();
    } catch {
      throw httpError('ai_network');
    }
    try {
      return raw ? JSON.parse(raw) : {};
    } catch {
      throw httpError('ai_bad_response');
    }
  })();
  // 경쟁에서 진 쪽의 거부가 처리되지 않은 채 남지 않게 한다.
  work.catch(() => {});

  try {
    return await Promise.race([work, expired]);
  } catch (error) {
    const code = typeof error?.code === 'string' && error.code.startsWith('ai_') ? error.code : 'ai_network';
    throw httpError(code);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * AI 대화 클라이언트.
 * @returns {{ configured: boolean, provider: string|null, model: string, publicInfo: Function, reply: Function }}
 */
export function createAiChat({ config = {}, fetchImpl = globalThis.fetch, logger = console } = {}) {
  const resolved = resolveProvider(config);
  const timeoutMs = Number(config.ai?.timeoutMs) > 0 ? Number(config.ai.timeoutMs) : AI_TIMEOUT_DEFAULT_MS;
  /** 오디오는 올리고 받는 시간이 있어 조금 더 기다린다(기본 15초). */
  const audioTimeoutMs = Number(config.voiceAudio?.timeoutMs) > 0
    ? Number(config.voiceAudio.timeoutMs)
    : Math.max(timeoutMs, AI_AUDIO_TIMEOUT_DEFAULT_MS);
  const system = SYSTEM_PROMPT;

  function info() {
    return publicAiInfo(config);
  }

  function fail(code) {
    return { ok: false, usedAi: false, provider: resolved.provider, model: resolved.model, code, speech: '' };
  }

  function warn(code) {
    try {
      logger?.warn?.(`[homehub] AI 답변 실패: ${code} (${resolved.provider || 'none'}/${resolved.model || '-'})`);
    } catch {
      /* 로그 실패는 무시 */
    }
  }

  /**
   * 자유 질문 한 건. 성공하면 { ok:true, usedAi:true, provider, model, speech, actions }.
   * hybrid:true(HA 설정·연결됨)이면 기기 조작 동작(actions)을 JSON으로 받아 함께 돌려준다.
   * 실패해도 던지지 않는다 — 부르는 쪽은 기본 안내 문구로 폴백하면 된다.
   */
  async function reply({ text = '', context = {}, hybrid = false } = {}) {
    const question = textOf(text).slice(0, QUESTION_MAX_CHARS);
    if (!question) return fail('ai_empty_question');
    if (!resolved.key || !resolved.provider) return fail('ai_not_configured');
    if (typeof fetchImpl !== 'function') return fail('ai_unavailable');

    const prompt = buildPrompt({ question, context });
    const system = hybrid ? `${SYSTEM_PROMPT_HYBRID}\n\n${HYBRID_INSTRUCTION}` : SYSTEM_PROMPT;
    let body;
    try {
      if (resolved.provider === 'gemini') {
        body = await postJson(
          fetchImpl,
          `${GEMINI_BASE}/models/${encodeURIComponent(resolved.model)}:generateContent`,
          {
            headers: { 'x-goog-api-key': resolved.key, accept: 'application/json' },
            body: geminiBody({ prompt, system }),
            timeoutMs,
          },
        );
      } else {
        body = await postJson(fetchImpl, OPENAI_URL, {
          headers: { authorization: `Bearer ${resolved.key}`, accept: 'application/json' },
          body: openaiBody({ prompt, system, model: resolved.model }),
          timeoutMs,
        });
      }
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'ai_network';
      warn(code);
      return fail(code);
    }

    const raw = resolved.provider === 'gemini' ? geminiText(body) : openaiText(body);
    const safeRaw = redactSecrets(raw, resolved.key);
    if (hybrid) {
      const parsed = parseHybridAnswer(safeRaw);
      const speech = clipSpeech(oneLineSpeech(parsed.speech));
      const actions = parsed.actions.slice(0, 8);
      if (!speech && !actions.length) {
        warn('ai_empty');
        return fail('ai_empty');
      }
      return {
        ok: true,
        usedAi: true,
        provider: resolved.provider,
        model: resolved.model,
        speech,
        actions,
      };
    }
    const speech = clipSpeech(oneLineSpeech(safeRaw));
    if (!speech) {
      warn('ai_empty');
      return fail('ai_empty');
    }
    return {
      ok: true,
      usedAi: true,
      provider: resolved.provider,
      model: resolved.model,
      speech,
      actions: [],
    };
  }

  /** 음성 오디오를 Gemini에 바로 넘길 수 있는 상태인지(키 있고, 프로바이더가 Gemini). */
  function audioReady() {
    return Boolean(resolved.key) && resolved.provider === 'gemini' && typeof fetchImpl === 'function';
  }

  /**
   * 오디오 한 건 → 전사 + 명령 후보 + 답. 정해진 명령인지 판단은 부르는 쪽(app.mjs)이 한다.
   * 실패해도 던지지 않는다 — 부르는 쪽은 브라우저 인식(/api/voice)으로 폴백한다.
   *
   * @returns {{ ok: boolean, code?: string, provider, model, transcript: string, command: string, reply: string, usedAi: boolean }}
   */
  async function understandAudio({ audioBase64 = '', mimeType = '', context = {}, hybrid = false } = {}) {
    const base = { provider: resolved.provider, model: resolved.model, transcript: '', command: '', reply: '', actions: [], usedAi: false };
    const type = normalizeAudioMime(mimeType);
    if (!type) return { ...base, ok: false, code: 'voice_audio_type' };
    if (!audioReady()) return { ...base, ok: false, code: 'voice_audio_unconfigured' };
    const decoded = decodeAudioBase64(audioBase64, { maxBytes: config.voiceAudio?.maxBytes });
    if (!decoded.ok) return { ...base, ok: false, code: decoded.code };

    const prompt = `${formatContext(context)}\n\n${hybrid ? AUDIO_INSTRUCTION_HYBRID : AUDIO_INSTRUCTION}`;
    const system = hybrid ? `${SYSTEM_PROMPT_HYBRID}\n\n${HYBRID_INSTRUCTION}` : SYSTEM_PROMPT;
    let body;
    try {
      body = await postJson(
        fetchImpl,
        `${GEMINI_BASE}/models/${encodeURIComponent(resolved.model)}:generateContent`,
        {
          headers: { 'x-goog-api-key': resolved.key, accept: 'application/json' },
          body: geminiAudioBody({ system, prompt, mimeType: type, data: decoded.data }),
          timeoutMs: audioTimeoutMs,
        },
      );
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'ai_network';
      warn(code);
      return { ...base, ok: false, code };
    }

    const raw = geminiText(body);
    // 응답이 통째로 비었으면 통신 문제 — 부르는 쪽이 브라우저 인식으로 폴백한다.
    // (응답은 왔는데 전사·명령·답이 모두 빈 것은 "못 알아들음"이라 아래에서 그대로 돌려준다.)
    if (!String(raw || '').trim()) {
      warn('ai_empty');
      return { ...base, ok: false, code: 'ai_empty' };
    }
    const parsed = parseAudioAnswer(redactSecrets(raw, resolved.key));
    const replyText = clipSpeech(oneLineSpeech(redactSecrets(parsed.reply, resolved.key)));
    return {
      ok: true,
      provider: resolved.provider,
      model: resolved.model,
      transcript: parsed.transcript,
      command: parsed.command,
      reply: replyText,
      actions: parsed.actions.slice(0, 8),
      usedAi: true,
    };
  }

  return {
    configured: Boolean(resolved.key),
    provider: resolved.provider,
    model: resolved.model,
    publicInfo: info,
    reply,
    understandAudio,
    audioReady,
  };
}
