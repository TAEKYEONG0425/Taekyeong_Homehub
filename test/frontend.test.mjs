import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { TIMER_DEFS as SERVER_TIMER_DEFS } from '../lib/timers.mjs';
import { startTestServer } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('index.html');
const appjs = read('app.js');
const css = read('style.css');
const readme = read('README.md');
const apiDoc = read('docs/API.md');

/* ------------------------------------------------------------- 가짜 DOM */

function createHarness(sourceHtml, options = {}) {
  const byId = new Map();
  const selectorEls = new Map();

  function makeClassList() {
    const set = new Set();
    return {
      add: (...names) => names.forEach((n) => set.add(n)),
      remove: (...names) => names.forEach((n) => set.delete(n)),
      toggle: (name, force) => {
        const on = force === undefined ? !set.has(name) : Boolean(force);
        if (on) set.add(name);
        else set.delete(name);
        return on;
      },
      contains: (name) => set.has(name),
    };
  }

  function register(id) {
    if (!byId.has(id)) byId.set(id, createEl('div', id));
    return byId.get(id);
  }

  function createEl(tag = 'div', id = '') {
    const node = {
      tagName: String(tag).toUpperCase(),
      id,
      className: '',
      textContent: '',
      value: '',
      hidden: false,
      disabled: false,
      complete: true,
      naturalWidth: 0,
      dataset: {},
      attrs: {},
      children: [],
      childElementCount: 0,
      style: { setProperty() {}, width: '' },
      classList: makeClassList(),
      _html: '',
      setAttribute(name, value) { node.attrs[name] = String(value); },
      getAttribute(name) { return name in node.attrs ? node.attrs[name] : null; },
      removeAttribute(name) { delete node.attrs[name]; },
      addEventListener() {},
      removeEventListener() {},
      appendChild(child) {
        node.children.push(child);
        node.childElementCount = node.children.length;
        return child;
      },
      remove() {},
      focus() {},
      closest() { return null; },
      querySelector() { return createEl('div'); },
      querySelectorAll() { return []; },
    };
    Object.defineProperty(node, 'innerHTML', {
      get() { return node._html; },
      set(value) {
        node._html = String(value);
        const ids = [...node._html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
        node.children = ids.map((childId) => register(childId));
        node.childElementCount = node.children.length;
      },
    });
    return node;
  }

  for (const match of sourceHtml.matchAll(/\bid="([^"]+)"/g)) register(match[1]);

  const document = {
    hidden: false,
    readyState: 'complete',
    activeElement: null,
    body: createEl('body'),
    documentElement: createEl('html'),
    createElement: (tag) => createEl(tag),
    getElementById: (id) => register(id),
    querySelector(selector) {
      if (selector.startsWith('#')) return register(selector.slice(1));
      if (!selectorEls.has(selector)) selectorEls.set(selector, createEl('div'));
      return selectorEls.get(selector);
    },
    querySelectorAll() { return []; },
    addEventListener() {},
  };

  const sandbox = {
    console,
    document,
    localStorage: { getItem: () => null, setItem() {} },
    fetch: options.fetch || (() => Promise.reject(new Error('offline'))),
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    AbortController,
    URL,
    encodeURIComponent,
    decodeURIComponent,
    Math,
    Date,
    JSON,
    Promise,
    navigator: { userAgent: 'node-test' },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(appjs, sandbox, { filename: 'app.js' });

  return { sandbox, document, byId };
}

/* ---------------------------------------------------------------- 정적 검사 */

test('프론트 — index.html 태그 균형과 필수 영역', () => {
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<!DOCTYPE[^>]*>/i, '');
  const stack = [];
  for (const match of body.matchAll(/<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)\s*>/g)) {
    const closing = match[1] === '/';
    const tag = match[2].toLowerCase();
    const selfClosing = match[4] === '/';
    if (voidTags.has(tag) || selfClosing) continue;
    if (closing) {
      assert.equal(stack.pop(), tag, `닫는 태그 불일치: </${tag}>`);
    } else {
      stack.push(tag);
    }
  }
  assert.deepEqual(stack, [], '닫히지 않은 태그가 있습니다.');

  for (const id of ['timer-grid', 'timer-summary', 'mic-btn', 'voice-input', 'voice-form', 'tts-btn', 'log-sheet', 'log-save']) {
    assert.ok(html.includes(`id="${id}"`), `index.html에 #${id}가 없습니다.`);
  }
});

test('프론트 — app.js가 참조하는 DOM id가 모두 존재', () => {
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const generatedIds = new Set([...appjs.matchAll(/\bid="([^"${}]+)"/g)].map((m) => m[1]));
  const refs = new Set();
  for (const match of appjs.matchAll(/\$\('#([a-zA-Z0-9_-]+)'\)/g)) refs.add(match[1]);
  for (const match of appjs.matchAll(/getElementById\('([^']+)'\)/g)) refs.add(match[1]);

  const missing = [...refs].filter((id) => !htmlIds.has(id) && !generatedIds.has(id));
  assert.deepEqual(missing, [], `존재하지 않는 DOM id 참조: ${missing.join(', ')}`);
});

test('프론트 — data-act마다 handleAction 분기가 있음', () => {
  const acts = new Set([...appjs.matchAll(/data-act="([^"]+)"/g)].map((m) => m[1]));
  assert.ok(acts.has('timer:start'));
  for (const act of acts) {
    assert.ok(appjs.includes(`case '${act}':`), `handleAction에 '${act}' 분기가 없습니다.`);
  }
});

test('프론트 — 시크릿·특정 LAN IP가 없고 일반 예시를 씀', () => {
  const all = `${html}\n${appjs}\n${css}\n${readme}`;
  assert.ok(!/amk_[A-Za-z0-9_-]{8,}/.test(all), '방 열쇠처럼 보이는 값이 있습니다.');
  assert.ok(!/X-Mailbox-Key/i.test(all), '방 열쇠 헤더가 프론트/문서에 있습니다.');
  assert.ok(!/192\.168\.\d{1,3}\.\d{1,3}/.test(all), '특정 LAN IP가 남아 있습니다.');
  assert.ok(`${appjs}\n${readme}`.includes('192.168.0.x'), '일반 예시 192.168.0.x를 안내해야 합니다.');
});

test('프론트 — CSS 중괄호 균형과 반응형 브레이크포인트', () => {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const open = (stripped.match(/{/g) || []).length;
  const close = (stripped.match(/}/g) || []).length;
  assert.equal(open, close, 'CSS 중괄호가 맞지 않습니다.');

  for (const width of ['1180px', '900px', '620px', '480px']) {
    assert.ok(css.includes(`max-width: ${width}`), `${width} 브레이크포인트가 없습니다.`);
  }
  const mobile = css.slice(css.indexOf('@media (max-width: 480px)'));
  assert.ok(/\.timer-grid\s*{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/.test(mobile), '폰 폭에서 타이머가 1열이 아닙니다.');
  assert.ok(/\.timer-btn\s*{[^}]*min-height:\s*4[4-9]px/.test(css), '타이머 버튼 터치 영역이 44px 미만입니다.');
});

test('프론트 — 서버 타이머 정의와 id·라벨·아이콘·간격 일치', () => {
  const appDefs = [...appjs.matchAll(/\{ id: '([a-z]+)', label: '([^']+)', short: '([^']+)', icon: '([^']+)', intervalMinutes: (\d+)/g)]
    .map((m) => ({ id: m[1], label: m[2], short: m[3], icon: m[4], intervalMinutes: Number(m[5]) }));
  assert.deepEqual(appDefs.map((d) => d.id), SERVER_TIMER_DEFS.map((d) => d.id));
  for (const serverDef of SERVER_TIMER_DEFS) {
    const appDef = appDefs.find((d) => d.id === serverDef.id);
    assert.equal(appDef.label, serverDef.label, `${serverDef.id} 라벨`);
    assert.equal(appDef.short, serverDef.short, `${serverDef.id} 짧은 이름`);
    assert.equal(appDef.icon, serverDef.icon, `${serverDef.id} 아이콘`);
    assert.equal(appDef.intervalMinutes, serverDef.intervalMinutes, `${serverDef.id} 간격`);
  }
});

test('프론트 — 음성·타이머 엔드포인트가 문서 계약과 맞음', () => {
  for (const endpoint of ['/api/voice', '/api/timers', '/api/timers/alerts', '/api/status']) {
    assert.ok(apiDoc.includes(endpoint), `docs/API.md에 ${endpoint}가 없습니다.`);
    assert.ok(appjs.includes(endpoint), `app.js에 ${endpoint}가 없습니다.`);
  }
  assert.ok(appjs.includes("recognition.lang = 'ko-KR'"), '음성 인식 언어가 ko-KR이 아닙니다.');
  assert.ok(appjs.includes('speechSynthesis'), 'TTS가 연결되지 않았습니다.');
});

/* ---------------------------------------------------------------- 런타임 검사 */

test('프론트 — 앱 부팅·타이머 5개 렌더·상태 전이', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 30));

  const HH = sandbox.HomeHub;
  assert.ok(HH, 'HomeHub 전역이 없습니다.');

  const grid = byId.get('timer-grid');
  assert.equal((grid.innerHTML.match(/class="timer-tile"/g) || []).length, 5, '타이머 타일이 5개가 아닙니다.');
  assert.ok(grid.innerHTML.includes('data-timer="feeding"'));
  assert.equal(byId.get('timer-feeding-main').textContent, '—');

  await HH.timerAction('feeding', 'start');
  assert.equal(HH.state.timers.feeding.running, true);
  assert.equal(byId.get('timer-feeding-chip').textContent, '돌아가는 중');
  assert.equal(byId.get('timer-feeding-toggle').dataset.act, 'timer:pause');
  assert.notEqual(byId.get('timer-feeding-main').textContent, '—');

  HH.state.timers.feeding.startedAt = new Date(Date.now() - 45 * 60000).toISOString();
  const running = HH.timerView(HH.state.timers.feeding);
  assert.equal(running.status, 'running');
  assert.equal(running.unit, '남음');
  assert.ok(running.sub.startsWith('45분 경과'), running.sub);

  await HH.timerAction('feeding', 'pause');
  const paused = HH.timerView(HH.state.timers.feeding);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.chip, '일시정지');
  assert.equal(paused.unit, '경과');
  assert.ok(paused.main.includes('분'), paused.main);

  await HH.timerAction('feeding', 'log', { amountMl: 80, note: '분유' });
  const t = HH.state.timers.feeding;
  assert.equal(t.running, false);
  assert.equal(t.elapsedMs, 0);
  assert.ok(t.lastRecordedAt);
  assert.equal(t.history.at(-1).kind, 'log');
  assert.equal(t.history.at(-1).amountMl, 80);
  assert.ok(Date.parse(t.nextDueAt) > Date.now());
  const logged = HH.timerView(t);
  assert.equal(logged.status, 'idle');
  assert.equal(logged.unit, '남음');
  assert.ok(logged.sub.includes('80ml'), logged.sub);

  await HH.timerAction('feeding', 'reset');
  assert.equal(HH.state.timers.feeding.elapsedMs, 0);
});

test('프론트 — 실행 중 타이머 경과 시간이 두 번 더해지지 않음(회귀)', async () => {
  const { sandbox, byId } = createHarness(html);
  const HH = sandbox.HomeHub;
  const now = Date.now();
  const MIN = 60 * 1000;
  const startedAt = new Date(now - 45 * MIN).toISOString();

  // 서버 lib/timers.mjs의 snapshotTimer는 elapsedMs에 진행 중 구간까지 더해 내려준다.
  const applied = HH.applyTimers({
    timers: [{
      id: 'feeding', label: '수유·분유', short: '수유', icon: '🍼', intervalMinutes: 180,
      running: true, startedAt, elapsedMs: 45 * MIN, lastRecordedAt: null,
      nextDueAt: new Date(now + 135 * MIN).toISOString(), history: [],
    }],
    alerts: [],
  });
  assert.equal(applied, true);

  const t = HH.state.timers.feeding;
  assert.equal(t.running, true);
  assert.ok(t.elapsedMs < MIN, `진행 구간이 기준값에 남았습니다: ${t.elapsedMs}ms`);

  const view = HH.timerView(t);
  assert.ok(view.sub.startsWith('45분 경과'), view.sub);
  assert.ok(!view.sub.includes('1시간 30분'), view.sub);
  assert.ok(byId.get('timer-feeding-sub').textContent.startsWith('45분 경과'), byId.get('timer-feeding-sub').textContent);
  assert.ok(!byId.get('timer-feeding-sub').textContent.includes('1시간 30분'), byId.get('timer-feeding-sub').textContent);
  assert.equal(byId.get('timer-feeding-chip').textContent, '돌아가는 중');

  // 일시정지로 10분 쌓인 타이머를 이어 45분째 돌리는 중 → 서버 elapsedMs는 55분, 화면도 55분.
  HH.applyTimers({
    timers: [{
      id: 'feeding', label: '수유·분유', short: '수유', icon: '🍼', intervalMinutes: 180,
      running: true, startedAt, elapsedMs: 55 * MIN, lastRecordedAt: null,
      nextDueAt: new Date(now + 135 * MIN).toISOString(), history: [],
    }],
    alerts: [],
  });
  const resumed = HH.state.timers.feeding;
  assert.ok(Math.abs(resumed.elapsedMs - 10 * MIN) < 1000, `기준 누적값: ${resumed.elapsedMs}ms`);
  const resumedView = HH.timerView(resumed);
  assert.ok(resumedView.sub.startsWith('55분 경과'), resumedView.sub);
  assert.ok(!resumedView.sub.includes('1시간 40분'), resumedView.sub);
});

test('프론트 — 임박/초과 알림과 한국어 문구', () => {
  const { sandbox } = createHarness(html);
  const HH = sandbox.HomeHub;
  const now = Date.now();
  HH.state.timers.feeding.lastRecordedAt = new Date(now - 185 * 60000).toISOString();
  HH.state.timers.feeding.nextDueAt = new Date(now - 5 * 60000).toISOString();

  const alerts = HH.localAlerts(now);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].id, 'feeding');
  assert.equal(alerts[0].level, 'overdue');
  assert.equal(alerts[0].mascotSituation, 'timer_overdue');
  assert.ok(alerts[0].speech.includes('지났어요'), alerts[0].speech);
  assert.ok(alerts[0].mascot.includes('🍼'), alerts[0].mascot);

  HH.state.timers.sleep.lastRecordedAt = new Date(now - 145 * 60000).toISOString();
  HH.state.timers.sleep.nextDueAt = new Date(now + 5 * 60000).toISOString();
  const soon = HH.localAlerts(now).find((a) => a.id === 'sleep');
  assert.equal(soon.level, 'soon');
  assert.equal(soon.minutes, 5);
});

test('프론트 — 데모 모드 말 명령(타이머 시작·기록·조회)', async () => {
  const { sandbox } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;

  const cases = [
    ['분유 타이머 시작해', { type: 'timer', action: 'start', id: 'feeding' }],
    ['수유 80ml 먹였어', { type: 'timer', action: 'log', id: 'feeding', amount: 80 }],
    ['기저귀 갈았어', { type: 'timer', action: 'log', id: 'diaper' }],
    ['방금 아기 낮잠 잤어', { type: 'timer', action: 'log', id: 'sleep' }],
    ['수유 멈춰', { type: 'timer', action: 'pause', id: 'feeding' }],
    ['목욕 리셋', { type: 'timer', action: 'reset', id: 'bath' }],
    ['거실 불 꺼', { type: 'light', action: 'off' }],
    ['차 문 잠가', { type: 'car', action: 'lock' }],
    ['외출 모드', { type: 'scene', scene: 'away' }],
  ];
  for (const [text, expected] of cases) {
    const got = HH.parseCommand(text);
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(got && got[key], value, `"${text}" → ${JSON.stringify(got)}`);
    }
  }

  await HH.handleText('분유 타이머 시작해');
  assert.equal(HH.state.timers.feeding.running, true);
  await HH.handleText('수유 90ml 먹였어');
  assert.equal(HH.state.timers.feeding.history.at(-1).amountMl, 90);
});

test('프론트 — 실서버 연동: 타이머 조작·음성·릴레이 pending', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const liveFetch = (url, init) => fetch(server.base + url, init);
  const { sandbox, byId } = createHarness(html, { fetch: liveFetch });
  await new Promise((resolve) => setTimeout(resolve, 80));

  const HH = sandbox.HomeHub;
  assert.equal(HH.state.backend, 'live', '실서버 모드로 붙지 않았습니다.');
  assert.equal((byId.get('timer-grid').innerHTML.match(/class="timer-tile"/g) || []).length, 5);

  await HH.timerAction('feeding', 'start');
  assert.equal(HH.state.timers.feeding.running, true);
  assert.equal(byId.get('timer-feeding-chip').textContent, '돌아가는 중');

  const voice = await HH.handleText('수유 60ml 먹였어');
  assert.equal(voice.handled, true);
  assert.equal(HH.state.timers.feeding.running, false);
  assert.equal(HH.state.timers.feeding.history.at(-1).amountMl, 60);
  assert.ok(HH.state.timers.feeding.lastRecordedAt);
  assert.equal(byId.get('timer-feeding-chip').textContent, '대기');

  const unknown = await HH.handleText('오늘 기분이 좋아');
  assert.equal(unknown.handled, false);

  await HH.handleText('차 문 잠가');
  assert.equal(HH.state.car.locked, true, '차량 카드가 낙관 상태로 유지되지 않았습니다.');
  assert.ok(HH.pendingRelayCount >= 1, '링콩 대기 표시가 켜지지 않았습니다.');
});
