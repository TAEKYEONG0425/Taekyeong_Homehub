import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WAKE_ANSWER,
  WAKE_TIMEOUT_MS,
  WAKE_WORD,
  detectWake,
  isWakeOnly,
  normalizeWakeText,
  stripWake,
} from '../lib/wake.mjs';
import { createHarness, startTestServer } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('index.html');
const appjs = read('app.js');
const css = read('style.css');

/* ------------------------------------------------------------- 호출어 규칙 */

test('호출어 — "금콩아"와 흔한 오인식을 모두 알아듣는다', () => {
  const calls = [
    '금콩아', '금콩이야', '금콩야', '금콩이', '금콩',
    '금공아', '금공', '금꽁아', '김콩아', '김공아', '김콩',
    '끔콩아', '큼콩아', '금고아', '금코아',
    // 거실 스피커·TV 소리가 섞이면 ㄱ이 ㄴ·ㄸ으로 새기도 한다.
    '근콩아', '근콩', '긍콩아', '금통아',
    // 이름을 다 못 듣고 "콩아"만 남는 경우, 앞에 붙는 인사.
    '콩아', '하이 금콩', '오케이 금콩',
    '금 콩 아', '금 콩', '금콩 아', '금콩아!', '“금콩아”',
  ];
  for (const call of calls) {
    const found = detectWake(call);
    assert.equal(found.woken, true, `호출어를 놓쳤어요: ${call}`);
    assert.equal(found.command, '', `호출어만인데 명령이 붙었어요: ${call}`);
    assert.equal(isWakeOnly(call), true, `호출어만으로 보지 않았어요: ${call}`);
  }
});

test('호출어 — 앞에 붙는 감탄은 호출어가 아니라 앞말로 본다', () => {
  const found = detectWake('어, 금콩아 불 꺼줘');
  assert.equal(found.woken, true);
  assert.equal(found.phrase, '금콩아');
  assert.equal(found.command, '불 꺼줘');
});

test('호출어 + 명령을 한 번에 말하면 명령만 떼어 낸다', () => {
  const cases = [
    ['금콩아 거실 에어컨 꺼줘', '거실 에어컨 꺼줘'],
    ['금 콩 아 에어컨 켜줘', '에어컨 켜줘'],
    ['김공아 오늘 날씨', '오늘 날씨'],
    ['금콩아, 타이머 10분 시작', '타이머 10분 시작'],
    ['금콩아거실 불 꺼', '거실 불 꺼'],
    ['금공아! 분유 120ml 먹였어', '분유 120ml 먹였어'],
    ['근콩아 오늘 날씨 알려줘', '오늘 날씨 알려줘'],
    ['하이 금콩 거실 불 켜', '거실 불 켜'],
    ['오케이 금콩아 분유 60ml', '분유 60ml'],
    ['콩아 기저귀 갈았어', '기저귀 갈았어'],
  ];
  for (const [text, command] of cases) {
    const found = detectWake(text);
    assert.equal(found.woken, true, `호출어를 놓쳤어요: ${text}`);
    assert.equal(found.command, command, `명령 추출이 달라요: ${text}`);
    assert.equal(stripWake(text), command);
  }
});

test('호출어 — 관계없는 말에는 반응하지 않는다', () => {
  const unrelated = [
    '오늘 날씨 어때',
    '거실 불 꺼줘',
    '분유 120ml 먹였어',
    '기저귀 응가 갈았어',
    '금요일 일정 알려줘',
    '김치찌개 끓여줘',
    '금고 열어줘',
    '금공사에 전화해',
    '몬치치한테 금콩아라고 말해',
    '금 콩나물 사와',
    '콩나물 무쳐줘',
    '콩 아이스크림 사와',
    '콩알 하나 주워',
    '근처 마트 가자',
    '긍정적으로 생각해',
    '타이머 시작해줘',
  ];
  for (const text of unrelated) {
    const found = detectWake(text);
    assert.equal(found.woken, false, `엉뚱하게 호출어로 들었어요: ${text}`);
    assert.equal(found.command, '');
  }
});

test('호출어 — 문장 정리(따옴표·마침표·여러 칸)', () => {
  assert.equal(normalizeWakeText('  “금 콩 아”   거실  불  꺼  '), '금 콩 아 거실 불 꺼');
  assert.equal(normalizeWakeText('금콩아...'), '금콩아');
  assert.equal(normalizeWakeText(null), '');
  assert.equal(detectWake('금콩아... 거실 불 꺼.').command, '거실 불 꺼');
});

test('호출어 — 대답 문구와 명령 대기 시간', () => {
  assert.equal(WAKE_WORD, '금콩아');
  assert.equal(WAKE_ANSWER, '네, 말씀하세요.');
  assert.ok(WAKE_TIMEOUT_MS >= 10000 && WAKE_TIMEOUT_MS <= 12000, `대기 시간: ${WAKE_TIMEOUT_MS}`);
});

/* --------------------------------------------------------------- 화면 연결 */

test('상시 호출 — index.html에 토글·배지가 있고 모듈을 app.js보다 먼저 싣는다', () => {
  for (const id of ['wake-toggle', 'wake-state', 'wake-badge', 'wake-badge-text']) {
    assert.ok(html.includes(`id="${id}"`), `index.html에 #${id}가 없습니다.`);
  }
  assert.match(html, /id="wake-toggle"[^>]*role="switch"/);
  assert.match(html, /lib\/wake\.mjs/);
  assert.ok(
    html.indexOf('lib/wake.mjs') < html.indexOf('src="app.js'),
    '호출어 모듈이 app.js보다 먼저 실려야 합니다.',
  );
  // 클래식 스크립트인 app.js는 window.HomehubWake로 모듈을 쓴다.
  assert.match(read('lib/wake.mjs'), /window\.HomehubWake\s*=/);
  assert.match(appjs, /window\.HomehubWake/);
});

test('상시 호출 — app.js가 토글·배지·localStorage·에코 방지·복귀를 잇는다', () => {
  assert.match(appjs, /homehub\.wake/);
  assert.match(appjs, /TTS\.onSpeaking\(/);
  assert.match(appjs, /pointerdown', firstTouch/);
  assert.match(appjs, /visibilitychange/);
  assert.match(appjs, /pause\('manual'\)/);
  assert.match(appjs, /resume\('manual'\)/);
  assert.match(appjs, /MAX_RESTART_MS/);
  assert.match(appjs, /initWake\(\)/);
  assert.match(css, /\.wake-badge\[data-state="awake"\]/);
  assert.match(css, /body\.frame-photo \.wake-badge \{ display: none; \}/);
});

test('상시 호출 — 서버가 /lib/wake.mjs를 자바스크립트로 내보낸다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());
  const res = await fetch(`${s.base}/lib/wake.mjs`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /javascript/);
  const body = await res.text();
  assert.match(body, /export function detectWake/);
  // 나머지 서버 코드는 여전히 감춘다.
  assert.equal((await fetch(`${s.base}/lib/app.mjs`)).status, 404);
  assert.equal((await fetch(`${s.base}/server.mjs`)).status, 404);
});

test('상시 호출 — index.html의 app.js는 defer(또는 module)로 실려 모듈보다 먼저 실행되지 않는다', () => {
  const tag = html.match(/<script\b[^>]*\bsrc="app\.js[^"]*"[^>]*>/);
  assert.ok(tag, 'index.html에 app.js 스크립트 태그가 없습니다.');
  const attrs = tag[0];
  // type="module"은 표준상 항상 defer로 실행되므로, 동기 app.js가 먼저 돌면
  // window.HomehubWake가 아직 없어 supported()가 모든 브라우저에서 false가 된다.
  assert.ok(
    /\bdefer\b/.test(attrs) || /type="module"/.test(attrs),
    `app.js에 defer(또는 type="module")가 없습니다: ${attrs}`,
  );
  // 호출어 모듈도 여전히 module로 실려야 둘 다 "파싱 후" 순서(문서 순서)로 실행된다.
  assert.match(html, /<script\s+type="module"\s+src="lib\/wake\.mjs/);
});

test('상시 호출 — app.js·호출어 모듈·스타일의 캐시 버전이 같이 올라간다', () => {
  const version = (pattern) => {
    const found = html.match(pattern);
    assert.ok(found, `index.html에서 버전을 찾지 못했습니다: ${pattern}`);
    return found[1];
  };
  const app = version(/src="app\.js\?v=([^"]+)"/);
  const wake = version(/src="lib\/wake\.mjs\?v=([^"]+)"/);
  const style = version(/href="style\.css\?v=([^"]+)"/);
  assert.equal(new Set([app, wake, style]).size, 1, `버전이 다릅니다: app=${app} wake=${wake} style=${style}`);
  assert.equal(app, '2026-12-11f');
});

test('상시 호출 — app.js가 먼저 실행돼도 나중에 붙은 모듈을 알아본다(옛 캐시 대비)', () => {
  const FakeRec = fakeRecognition();
  // 일부러 HomehubWake 없이 app.js를 먼저 실행한다 — 옛 index.html이 캐시에 남은 상황.
  const { sandbox } = createHarness(html, { globals: { SpeechRecognition: FakeRec } });
  const engine = sandbox.HomeHub.Wake;
  assert.equal(engine.supported, false);
  assert.equal(engine.enable(), false, '모듈이 없는데 상시 호출을 켰다고 했어요');
  assert.equal(engine.state, 'unsupported');

  sandbox.HomehubWake = wakeApi; // 모듈이 늦게 도착 — 한 번 잡아 둔 core가 아니라 지금 값을 봐야 한다.
  assert.equal(engine.supported, true, '늦게 붙은 호출어 모듈(window.HomehubWake)을 못 알아봤어요');
  assert.equal(engine.enable(), true, '모듈이 붙었는데도 상시 호출을 켜지 못했어요');
  assert.equal(engine.on, true);
  const rec = FakeRec.instances.find((item) => item.continuous === true);
  assert.ok(rec, '모듈이 늦게 붙었을 때 인식기를 만들지 않았어요');

  heard(rec, '금콩아');
  assert.equal(engine.state, 'awake');
  assert.equal(engine.awaiting, true);
});

/* ------------------------------------------------- 화면 안에서의 동작(가짜 마이크) */

function fakeRecognition() {
  class FakeRec {
    constructor() {
      this.started = 0;
      this.aborted = 0;
      this.stopped = 0;
      FakeRec.instances.push(this);
    }
    start() {
      this.started += 1;
      if (this.onstart) this.onstart();
    }
    abort() {
      this.aborted += 1;
      if (this.onend) this.onend();
    }
    stop() {
      this.stopped += 1;
      if (this.onend) this.onend();
    }
  }
  FakeRec.instances = [];
  return FakeRec;
}

const heard = (rec, text, isFinal = true) => rec.onresult({
  resultIndex: 0,
  results: [{ 0: { transcript: text, confidence: 0.92 }, isFinal, length: 1 }],
});

function wakeHarness() {
  const FakeRec = fakeRecognition();
  const { sandbox, byId } = createHarness(html, {
    globals: { SpeechRecognition: FakeRec, HomehubWake: wakeApi },
  });
  const engine = sandbox.HomeHub.Wake;
  // 직접 마이크 버튼용 인식기(initVoice)도 같은 생성자로 만들어지므로,
  // 상시 호출은 continuous=true로 켠 쪽을 고른다.
  const rec = FakeRec.instances.find((item) => item.continuous === true) || FakeRec.instances.at(-1);
  return { sandbox, byId, engine, rec, FakeRec };
}

/* helpers.mjs의 createHarness는 window = sandbox라 모듈 네임스페이스를 그대로 넘긴다. */
const wakeApi = await import('../lib/wake.mjs');

test('상시 호출 — 켜면 듣기 시작하고, 호출어만 들으면 "네, 말씀하세요" 뒤 명령을 받는다', () => {
  const { engine, rec, byId } = wakeHarness();
  engine.enable();
  assert.equal(engine.on, true);
  assert.equal(rec.started, 1, '마이크를 켜지 않았어요');
  assert.equal(engine.state, 'idle');

  heard(rec, '금콩아');
  assert.equal(engine.state, 'awake');
  assert.equal(engine.awaiting, true);
  assert.match(byId.get('bubble-text').textContent, /말씀하세요/);

  heard(rec, '거실 불 꺼줘');
  assert.equal(engine.awaiting, false);
  assert.equal(engine.lastCommand, '거실 불 꺼줘');
});

test('상시 호출 — 호출어와 명령을 한 번에 말하면 바로 실행한다', () => {
  const { engine, rec } = wakeHarness();
  engine.enable();
  heard(rec, '김공아 오늘 날씨 알려줘');
  assert.equal(engine.lastCommand, '오늘 날씨 알려줘');
  assert.equal(engine.awaiting, false, '한 번에 말했으면 대기 모드로 가지 않습니다');
});

test('상시 호출 — 관계없는 말은 명령으로 만들지 않는다', () => {
  const { engine, rec } = wakeHarness();
  engine.enable();
  heard(rec, '오늘 날씨 어때');
  heard(rec, '거실 불 꺼줘');
  assert.equal(engine.lastCommand, '');
  assert.equal(engine.state, 'idle');
});

test('상시 호출 — 직접 마이크를 쓰는 동안 멈추고, 끝나면 다시 켠다', () => {
  const { engine, rec } = wakeHarness();
  engine.enable();
  engine.pause('manual');
  assert.equal(engine.state, 'paused');
  const aborted = rec.aborted;
  assert.ok(aborted >= 1);
  engine.resume('manual');
  assert.equal(engine.state, 'idle');
  assert.ok(rec.started >= 2, '다시 듣지 않았어요');
});

test('상시 호출 — 끄면 마이크를 놓고 상태를 꺼짐으로 둔다', () => {
  const { engine } = wakeHarness();
  engine.enable();
  engine.disable();
  assert.equal(engine.on, false);
  assert.equal(engine.state, 'off');
});

test('상시 호출 — 마이크 권한이 막히면 스스로 다시 켜지 않는다', () => {
  const { engine, rec } = wakeHarness();
  engine.enable();
  rec.onerror({ error: 'not-allowed' });
  assert.equal(engine.state, 'blocked');
  assert.equal(engine.on, false, '권한 거부는 토글을 꺼 두어야 합니다');
});

/* ------------------------------------------------- "들린 글자" (디버그 1줄) */

test('들린 글자 — 화면에 1줄이 있고, 설정 토글과 함께 캐시 버전이 올라간다', () => {
  for (const id of ['heard-line', 'heard-line-text', 'heard-toggle']) {
    assert.ok(html.includes(`id="${id}"`), `index.html에 #${id}가 없습니다.`);
  }
  // 대기 화면 오른쪽 배지 아래, 작은 1줄.
  assert.match(css, /\.heard-line \{/);
  assert.match(css, /body\.frame-photo \.heard-line \{ display: none; \}/);
  // 브라우저가 받아쓴 글자를 그 줄에 쓰고, 토글은 localStorage에 기억한다.
  assert.match(appjs, /homehub\.heard/);
  assert.match(appjs, /Heard\.set\(/);
  assert.match(read('lib/wake.mjs'), /WAKE_ALIASES/);
});

test('들린 글자 — 중간·확정 인식 결과를 그대로 보여 주고 토글로 숨긴다', () => {
  const { sandbox, byId, engine, rec } = wakeHarness();
  const Heard = sandbox.HomeHub.Heard;
  assert.equal(byId.get('heard-line').hidden, false, '기본은 보여야 합니다');

  engine.enable();
  heard(rec, '금공아', false); // 말하는 중간 결과
  assert.equal(byId.get('heard-line-text').textContent, '금공아');
  heard(rec, '금콩아 거실 불 꺼');
  assert.equal(byId.get('heard-line-text').textContent, '금콩아 거실 불 꺼');

  Heard.setOn(false);
  assert.equal(byId.get('heard-line').hidden, true);
  assert.equal(Heard.on, false);
  Heard.setOn(true);
  assert.equal(byId.get('heard-line').hidden, false);
});

/* --------------------------------------- 2단계 — 명령 오디오(Gemini 직통) */

function fakeStream() {
  return { getTracks: () => [{ stop() {} }] };
}

class FakeMediaRecorder {
  static instances = [];

  static isTypeSupported(type) {
    return /^audio\/(webm|mp4|ogg)/.test(String(type));
  }

  constructor(stream, options = {}) {
    this.stream = stream;
    this.mimeType = options.mimeType || '';
    this.state = 'inactive';
    FakeMediaRecorder.instances.push(this);
  }

  start() {
    this.state = 'recording';
    if (this.onstart) this.onstart();
  }

  /** 실제 브라우저처럼 마지막 조각을 먼저 주고 종료한다. */
  stop() {
    this.state = 'inactive';
    if (this.ondataavailable) {
      this.ondataavailable({ data: new Blob([new Uint8Array(4096).fill(7)], { type: this.mimeType || 'audio/webm' }) });
    }
    if (this.onstop) this.onstop();
  }
}

/** 오디오 2단계 하니스 — 가짜 MediaRecorder·마이크·fetch로 실제 흐름을 돌린다. */
function audioHarness(response = null) {
  const posted = [];
  const state = { response };
  const fetchImpl = async (url, init = {}) => {
    const payload = init.body ? JSON.parse(init.body) : null;
    posted.push({ url: String(url), payload });
    return {
      ok: true,
      status: 200,
      async json() {
        return state.response || {
          ok: true,
          handled: true,
          usedAi: true,
          mode: 'audio',
          transcript: '거실 불 꺼',
          speech: '거실 불 꺼로 할게요',
          intents: ['light.living.off'],
          commands: [],
          results: [],
        };
      },
    };
  };
  const FakeRec = fakeRecognition();
  const { sandbox, byId } = createHarness(html, {
    globals: {
      SpeechRecognition: FakeRec,
      HomehubWake: wakeApi,
      MediaRecorder: FakeMediaRecorder,
      Blob,
      btoa: (text) => Buffer.from(text, 'binary').toString('base64'),
      navigator: { userAgent: 'node-test', mediaDevices: { getUserMedia: async () => fakeStream() } },
    },
    fetch: fetchImpl,
  });
  const engine = sandbox.HomeHub.Wake;
  const rec = FakeRec.instances.find((item) => item.continuous === true) || FakeRec.instances.at(-1);
  return { sandbox, byId, engine, rec, posted, state };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test('2단계 오디오 — 호출어 뒤 명령은 녹음해 /api/voice-audio로 보낸다', async () => {
  const { sandbox, byId, engine, rec, posted } = audioHarness();
  sandbox.HomeHub.VoiceAudio.setServerInfo({ enabled: true, maxBytes: 4 * 1024 * 1024 });
  assert.equal(sandbox.HomeHub.VoiceAudio.ready(), true);

  engine.enable();
  heard(rec, '금콩아');
  assert.equal(engine.awaiting, true);
  await tick();

  const recorder = FakeMediaRecorder.instances.at(-1);
  assert.ok(recorder, '명령 목소리를 녹음하지 않았어요');
  assert.match(recorder.mimeType, /^audio\/webm/, '가능하면 webm(Opus)으로 녹음해야 합니다');

  recorder.stop();
  await tick();

  const audioPosts = posted.filter((item) => /\/api\/voice-audio$/.test(item.url));
  assert.equal(audioPosts.length, 1, '오디오를 한 번만 보내야 합니다');
  assert.match(audioPosts[0].payload.mimeType, /^audio\/webm/);
  assert.equal(Buffer.from(audioPosts[0].payload.audioBase64, 'base64').length, 4096);

  // 응답은 기존 /api/voice와 같은 모양 — 말풍선·들이 글자에 그대로 반영된다.
  assert.equal(engine.awaiting, false);
  assert.match(byId.get('bubble-text').textContent, /거실 불 꺼/);
  assert.equal(byId.get('heard-line-text').textContent, '거실 불 꺼');
});

test('2단계 오디오 — 서버에 Gemini 키가 없으면 녹음하지 않고 브라우저 인식으로 기다린다', async () => {
  const { sandbox, engine, rec } = audioHarness();
  sandbox.HomeHub.VoiceAudio.setServerInfo({ enabled: false });
  assert.equal(sandbox.HomeHub.VoiceAudio.ready(), false);

  engine.enable();
  const before = FakeMediaRecorder.instances.length;
  heard(rec, '금콩아');
  await tick();

  assert.equal(FakeMediaRecorder.instances.length, before, '키가 없는데 오디오를 녹음했어요');
  assert.equal(engine.awaiting, true, '브라우저 인식으로 명령을 기다려야 합니다');
});

test('2단계 오디오 — 전송이 실패하면 브라우저 인식 대기로 되돌아간다', async () => {
  const { sandbox, engine, rec } = audioHarness({
    ok: false,
    handled: false,
    fallback: 'voice',
    code: 'voice_audio_unconfigured',
    message: 'Gemini 음성 인식이 아직 연결되지 않았어요.',
  });
  sandbox.HomeHub.VoiceAudio.setServerInfo({ enabled: true });

  engine.enable();
  heard(rec, '금콩아');
  await tick();
  FakeMediaRecorder.instances.at(-1).stop();
  await tick();

  assert.equal(engine.awaiting, true, '실패하면 다시 브라우저 인식으로 들어야 합니다');
  assert.equal(sandbox.HomeHub.VoiceAudio.serverEnabled, false, '키가 없다는 걸 기억해야 합니다');
});

test('2단계 오디오 — MediaRecorder가 없는 브라우저는 예전처럼 브라우저 인식으로 듣는다', () => {
  const { sandbox, engine, rec } = wakeHarness();
  assert.equal(sandbox.HomeHub.VoiceAudio.supported, false);
  sandbox.HomeHub.VoiceAudio.setServerInfo({ enabled: true });
  assert.equal(sandbox.HomeHub.VoiceAudio.ready(), false);

  engine.enable();
  heard(rec, '금콩아');
  assert.equal(engine.awaiting, true);
  heard(rec, '거실 불 꺼줘');
  assert.equal(engine.lastCommand, '거실 불 꺼줘');
  assert.equal(engine.awaiting, false);
});
