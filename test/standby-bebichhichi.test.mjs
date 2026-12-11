/**
 * 대기 화면(/) 오른쪽 몬치치 슬롯 — 기본은 원래 몬치치, 육아 때만 베비치치 검사.
 * - 낮·밤(22:00~06:30·야간 모드)·세탁기/건조기 가동·완료 = assets/monchhichi-cutout.png
 *   (세탁 안내는 사진을 바꾸지 않고 말풍선으로 남은 시간·완료를 알린다)
 * - 수유·유축·이유식 등 육아 타이머가 돌 때만 assets/bebichhichi-baby.png
 * - is-bebi(둥근 카드 초상)는 베비치치 사진이 뜰 때만 붙고, 컷아웃은 빛무리·그림자를 그대로 쓴다
 * - 이미지(src·data-situation)와 말풍선 문구가 실제 홈허브 상태를 따라 바뀌는지
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('index.html');
const appjs = read('app.js');
const css = read('style.css');

const MIN = 60 * 1000;
const CUTOUT = 'assets/monchhichi-cutout.png';
const BABY = 'assets/bebichhichi-baby.png';

/** 기기 시간대와 무관하게 '서울 hh:mm'을 만든다. */
function seoulAt(hour, minute = 0) {
  const d = new Date();
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), hour - 9, minute);
}

function fresh(sandbox) {
  const HH = sandbox.HomeHub;
  HH.setPanel('standby');
  HH.state.timerAlerts = [];
  HH.state.nightOverride = null;
  HH.state.washer = { status: 'idle', progress: 0 };
  HH.state.thinq = { ...HH.state.thinq, devices: [], lastLaundryDoneAt: null, lastLaundryKind: null, lastLaundryName: null };
  HH.state.weather = { place: '대구', temp: 12, cond: '맑음', icon: 'clear' };
  HH.state.dday = [];
  HH.state.events = [];
  for (const id of Object.keys(HH.state.timers)) {
    HH.state.timers[id] = { ...HH.state.timers[id], running: false, startedAt: null, elapsedMs: 0, nextDueAt: null };
  }
  return HH;
}

function stageOf(sandbox) {
  return sandbox.document.querySelector('.mascot-stage');
}

/* --------------------------------------------- 기본은 원래 몬치치 */

test('대기 화면 — 평소 낮은 원래 몬치치 컷아웃과 포즈에 맞춘 말풍선', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);

  const sit = HH.standbySituationFor(seoulAt(14));
  assert.equal(sit.id, 'day');
  assert.equal(sit.src, CUTOUT);
  assert.match(sit.bubble, /책|📖/);
});

test('대기 화면 — 22:00~06:30은 원래 몬치치의 밤 인사, 06:31부터는 낮', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);

  for (const [hour, minute] of [[22, 0], [23, 30], [0, 10], [6, 29]]) {
    const sit = HH.standbySituationFor(seoulAt(hour, minute));
    assert.equal(sit.id, 'night', `${hour}:${minute}은 밤이어야 합니다.`);
    assert.equal(sit.src, CUTOUT, `${hour}:${minute} 밤에도 원래 몬치치여야 합니다.`);
    assert.match(sit.bubble, /밤|조용히/);
  }
  assert.equal(HH.standbySituationFor(seoulAt(6, 31)).id, 'day');
  assert.equal(HH.standbySituationFor(seoulAt(15)).id, 'day');
});

test('대기 화면 — 야간 모드를 켜면 한낮에도 밤, 직접 끄면 밤에도 낮 (사진은 늘 원래 몬치치)', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);

  HH.state.nightOverride = true;
  const night = HH.standbySituationFor(seoulAt(14));
  assert.equal(night.id, 'night');
  assert.equal(night.src, CUTOUT);

  HH.state.nightOverride = false;
  const day = HH.standbySituationFor(seoulAt(2));
  assert.equal(day.id, 'day');
  assert.equal(day.src, CUTOUT);
});

test('대기 화면 — 세탁기·건조기가 돌아도 사진은 원래 몬치치, 말풍선만 세탁 안내', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  const now = seoulAt(14);
  HH.state.thinq = {
    ...HH.state.thinq,
    devices: [
      { id: 'w:1', alias: '세탁기', kind: 'washer', online: true, summary: { running: true, remainMinutes: 32 } },
    ],
  };

  const sit = HH.standbySituationFor(now);
  assert.equal(sit.id, 'laundry');
  assert.equal(sit.src, CUTOUT, '세탁기 가동 중에도 베비치치가 아니라 원래 몬치치여야 합니다.');
  assert.match(sit.bubble, /세탁기 32분 남았어요/);
  assert.equal(sit.state, 'running');
});

test('대기 화면 — 건조기·데모 세탁기·방금 완료도 원래 몬치치 + 빨래 말풍선', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  const now = seoulAt(14);

  HH.state.thinq = {
    ...HH.state.thinq,
    devices: [{ id: 'd:1', alias: '건조기', kind: 'dryer', online: true, summary: { running: true, remainMinutes: 12 } }],
  };
  const dryer = HH.standbySituationFor(now);
  assert.equal(dryer.id, 'laundry');
  assert.equal(dryer.src, CUTOUT);
  assert.match(dryer.bubble, /건조기 12분 남았어요/);

  // 데모 모드의 가상 세탁기
  fresh(sandbox);
  HH.state.washer = { status: 'running', progress: 40 };
  const demo = HH.standbySituationFor(now);
  assert.equal(demo.id, 'laundry');
  assert.equal(demo.src, CUTOUT);
  assert.match(demo.bubble, /돌아가는 중이에요|남았어요/);

  // 방금 끝난 세탁 — 30분 동안은 빨래 완료 말풍선, 그 뒤로는 평소로 돌아온다.
  fresh(sandbox);
  HH.state.washer = { status: 'done', progress: 100 };
  const done = HH.standbySituationFor(now);
  assert.equal(done.id, 'laundry');
  assert.equal(done.src, CUTOUT);
  assert.equal(done.state, 'done');
  assert.match(done.bubble, /세탁기 끝났어요/);
  assert.match(done.bubble, /빨래/);

  fresh(sandbox);
  HH.state.thinq = { ...HH.state.thinq, lastLaundryDoneAt: now - 10 * MIN, lastLaundryKind: 'washer', lastLaundryName: '세탁기' };
  assert.equal(HH.standbySituationFor(now).id, 'laundry');
  assert.equal(HH.standbySituationFor(now).src, CUTOUT);
  assert.equal(HH.standbySituationFor(now + 25 * MIN).id, 'day');
});

test('대기 화면 — 오프라인 세탁기는 세탁 중으로 치지 않는다', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  HH.state.thinq = {
    ...HH.state.thinq,
    devices: [{ id: 'w:2', alias: '세탁기', kind: 'washer', online: false, summary: { running: true, remainMinutes: 5 } }],
  };
  const sit = HH.standbySituationFor(seoulAt(14));
  assert.equal(sit.id, 'day');
  assert.equal(sit.src, CUTOUT);
});

/* --------------------------------------- 육아 타이머일 때만 베비치치 */

test('대기 화면 — 수유 타이머가 돌면 밤에도 베비치치 아기 사진', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  const now = seoulAt(2);
  HH.state.timers.feeding = {
    ...HH.state.timers.feeding,
    running: true,
    startedAt: new Date(now - 40 * MIN).toISOString(),
    nextDueAt: new Date(now + 140 * MIN).toISOString(),
  };

  const sit = HH.standbySituationFor(now);
  assert.equal(sit.id, 'baby');
  assert.equal(sit.src, BABY);
  assert.match(sit.bubble, /수유/);
  assert.match(sit.bubble, /🍼/);
});

test('대기 화면 — 유축·이유식(solid) 타이머도 베비치치, 세탁기 안내보다 먼저다', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  const now = seoulAt(14);
  HH.state.timers.solid = {
    ...HH.state.timers.solid,
    running: true,
    startedAt: new Date(now - 10 * MIN).toISOString(),
    nextDueAt: new Date(now + 170 * MIN).toISOString(),
  };
  HH.state.thinq = {
    ...HH.state.thinq,
    devices: [
      { id: 'w:1', alias: '세탁기', kind: 'washer', online: true, summary: { running: true, remainMinutes: 32 } },
    ],
  };

  const sit = HH.standbySituationFor(now);
  assert.equal(sit.id, 'baby');
  assert.equal(sit.src, BABY);
  assert.match(sit.bubble, /유축/);
});

test('대기 화면 — 타이머가 곧 돌아오면 남은 시간, 지났으면 챙기자고 말한다', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  const now = seoulAt(14);

  HH.state.timers.diaper = {
    ...HH.state.timers.diaper,
    running: true,
    startedAt: new Date(now - 100 * MIN).toISOString(),
    nextDueAt: new Date(now + 20 * MIN).toISOString(),
  };
  assert.match(HH.babyCareLine(now), /기저귀 시간이 20분 남았어요/);

  HH.state.timers.diaper = { ...HH.state.timers.diaper, nextDueAt: new Date(now - 7 * MIN).toISOString() };
  assert.match(HH.babyCareLine(now), /기저귀 시간이 지났어요/);
});

/* ------------------------------------------------- 화면·말풍선 반영 */

test('대기 화면 — 이미지·data-situation·is-bebi가 상황을 따라간다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = fresh(sandbox);
  const img = byId.get('mascot-img');
  const stage = stageOf(sandbox);

  // 낮 — 원래 몬치치 컷아웃, 카드 클래스 없음
  const day = HH.applyStandbySituation(seoulAt(14));
  assert.equal(day.id, 'day');
  assert.equal(img.getAttribute('src'), CUTOUT);
  assert.equal(img.getAttribute('data-situation'), 'day');
  assert.equal(img.getAttribute('data-pose'), 'base');
  assert.match(img.alt, /몬치치/);
  assert.equal(stage.classList.contains('is-bebi'), false, '원래 몬치치일 때는 is-bebi가 없어야 합니다.');
  assert.equal(HH.state.mascotSituation, 'day');

  // 육아 타이머 — 베비치치 카드
  HH.state.timers.sleep = {
    ...HH.state.timers.sleep,
    running: true,
    startedAt: new Date(seoulAt(20)).toISOString(),
    nextDueAt: new Date(seoulAt(23)).toISOString(),
  };
  HH.setStandbyBubble(seoulAt(20));
  assert.equal(img.getAttribute('src'), BABY);
  assert.equal(img.getAttribute('data-situation'), 'baby');
  assert.equal(img.getAttribute('data-pose'), 'bebi-baby');
  assert.match(img.alt, /베비치치/);
  assert.equal(stage.classList.contains('is-bebi'), true, '베비치치일 때만 is-bebi가 붙어야 합니다.');
  assert.match(byId.get('bubble-text').textContent, /수면/);
  assert.equal(byId.get('bubble').dataset.state, 'running');
});

test('대기 화면 — 같은 사진이면 src를 다시 쓰지 않고, 육아 알림 말풍선이 먼저 온다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = fresh(sandbox);
  const img = byId.get('mascot-img');

  HH.applyStandbySituation(seoulAt(14));
  const writes = [];
  const original = img.setAttribute.bind(img);
  img.setAttribute = (name, value) => {
    if (name === 'src') writes.push(String(value));
    original(name, value);
  };
  HH.applyStandbySituation(seoulAt(14));
  assert.deepEqual(writes, [], '같은 상황에서 src를 다시 썼습니다(깜박임).');
  img.setAttribute = original;

  HH.state.timerAlerts = [{ id: 'feeding', level: 'due', mascot: '수유 시간이야! 지금 챙겨 줄까? 🍼', message: '수유 시간이 됐어요.' }];
  HH.setStandbyBubble(seoulAt(14));
  assert.equal(byId.get('bubble').dataset.state, 'alert');
  assert.match(byId.get('bubble-text').textContent, /수유 시간이야/);
});

test('대기 화면 — 제어판으로 가면 기존 몬치치 포즈로 돌아온다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = fresh(sandbox);
  const img = byId.get('mascot-img');
  const stage = stageOf(sandbox);
  HH.state.weather = { place: '대구', temp: 20, cond: '맑음', icon: 'clear' };

  HH.applyStandbySituation(seoulAt(14));
  assert.equal(img.getAttribute('data-situation'), 'day');

  HH.state.timers.feeding = {
    ...HH.state.timers.feeding,
    running: true,
    startedAt: new Date(seoulAt(13)).toISOString(),
    nextDueAt: new Date(seoulAt(16)).toISOString(),
  };
  HH.applyStandbySituation(seoulAt(14));
  assert.equal(stage.classList.contains('is-bebi'), true);

  HH.setPanel('control');
  HH.applyMascotLook(seoulAt(12, 30));
  assert.equal(img.getAttribute('data-situation'), null);
  assert.equal(img.getAttribute('src'), 'assets/poses/monchhichi-lunch.png');
  assert.equal(img.getAttribute('data-pose'), 'lunch');
  assert.equal(stage.classList.contains('is-bebi'), false, '제어판에서는 카드 초상 스타일이 남으면 안 됩니다.');
});

/* ------------------------------------------------------- 정적 검사 */

test('대기 화면 — 기본 컷아웃과 아기 사진이 assets/에 있다', () => {
  for (const file of [CUTOUT, BABY]) {
    const full = path.join(root, file);
    assert.ok(fs.existsSync(full), `${file}가 없습니다.`);
    const head = fs.readFileSync(full).subarray(0, 24);
    assert.equal(head.subarray(1, 4).toString('ascii'), 'PNG', `${file}이 PNG가 아닙니다.`);
  }
});

test('대기 화면 — 베비치치 카드 스타일은 is-bebi(육아 때)에만 걸린다', () => {
  assert.match(
    css,
    /\.mascot-stage\.is-bebi\s+\.mascot-img\[data-situation\]\s*\{[^}]*border-radius:\s*24px/,
    'is-bebi 한정 둥근 모서리(24px) 규칙이 없습니다.',
  );
  assert.match(
    css,
    /\.mascot-stage\.is-bebi\s+\.mascot-img\[data-situation\][^{]*\{[^}]*object-fit:\s*contain/,
    'is-bebi 한정 object-fit 규칙이 없습니다.',
  );
  assert.match(
    css,
    /\.mascot-stage\.is-bebi\s+\.mascot-img\[data-situation\][^{]*\{[^}]*box-shadow/,
    'is-bebi 한정 그림자 규칙이 없습니다.',
  );
  // 순수 [data-situation] 규칙이 남아 컷아웃에도 카드 스타일이 걸리면 안 된다(줄 맨앞 규칙 기준).
  assert.doesNotMatch(
    css,
    /^\.mascot-img\[data-situation\][^{]*\{/m,
    'is-bebi 없이 모든 [data-situation] 이미지에 카드 스타일이 걸려 있습니다.',
  );
  assert.doesNotMatch(css, /data-situation="laundry"/, '세탁 사진 전용 카드 규칙이 남아 있습니다.');
});

test('대기 화면 — 세탁·밤·낮에는 베비치치 사진을 쓰지 않는다', () => {
  assert.doesNotMatch(appjs, /bebichhichi-(day|night|laundry)\.png/, 'app.js가 베비치치 낮·밤·세탁 사진을 아직 씁니다.');
  assert.doesNotMatch(html, /bebichhichi-(day|night|laundry)\.png/, 'index.html이 베비치치 낮·밤·세탁 사진을 아직 씁니다.');
  assert.match(appjs, /BEBICHICHI\s*=\s*\{[^}]*bebichhichi-baby\.png/s, '베비치치 아기 사진 정의가 없습니다.');
});

test('대기 화면 — 별도 /monchhichi-homehub/ 링크·단추가 없다', () => {
  assert.doesNotMatch(html, /href="\/monchhichi-homehub\/?"/, 'index.html에 무대 링크가 남아 있습니다.');
  assert.doesNotMatch(html, /id="stage-btn"/, 'index.html에 stage-btn 단추가 남아 있습니다.');
  assert.doesNotMatch(appjs, /monchhichi-homehub/, 'app.js가 무대 주소를 가리키고 있습니다.');
  assert.doesNotMatch(css, /\.stage-btn/, 'style.css에 stage-btn 규칙이 남아 있습니다.');
});

test('대기 화면 — 캐시 버스트 버전이 index.html과 wake 테스트에서 같이 올라간다', () => {
  assert.match(html, /style\.css\?v=2026-12-11f/);
  assert.match(html, /src="app\.js\?v=2026-12-11f"/);
  assert.match(html, /src="lib\/wake\.mjs\?v=2026-12-11f"/);
  assert.doesNotMatch(html, /2026-12-11e/);
});
