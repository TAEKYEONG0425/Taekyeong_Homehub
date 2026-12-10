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
export const AI_PROVIDERS = ['auto', 'gemini', 'openai'];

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

  return lines.join('\n');
}

/** 자유 질문 한 건을 프로바이더에 보낼 본문으로 만든다. */
function buildPrompt({ question, context }) {
  const contextText = formatContext(context);
  return `${contextText}\n\n[가족의 말]\n${question}`;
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
   * 자유 질문 한 건. 성공하면 { ok:true, usedAi:true, provider, model, speech }.
   * 실패해도 던지지 않는다 — 부르는 쪽은 기본 안내 문구로 폴백하면 된다.
   */
  async function reply({ text = '', context = {} } = {}) {
    const question = textOf(text).slice(0, QUESTION_MAX_CHARS);
    if (!question) return fail('ai_empty_question');
    if (!resolved.key || !resolved.provider) return fail('ai_not_configured');
    if (typeof fetchImpl !== 'function') return fail('ai_unavailable');

    const prompt = buildPrompt({ question, context });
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
    const speech = clipSpeech(oneLineSpeech(redactSecrets(raw, resolved.key)));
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
    };
  }

  return {
    configured: Boolean(resolved.key),
    provider: resolved.provider,
    model: resolved.model,
    publicInfo: info,
    reply,
  };
}
