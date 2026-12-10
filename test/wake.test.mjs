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
    '금공아', '금꽁아', '김콩아', '김공아', '끔콩아', '금고아', '금코아',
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
