/**
 * 대기 화면(/) 오른쪽 몬치치 슬롯 — 아기 몬치치(베비치치) 상황별 전환 검사.
 * - 우선순위: 세탁기·건조기 → 육아 타이머 → 밤(22:00~06:30·야간 모드) → 낮
 * - 이미지(src·data-situation)와 말풍선 문구가 실제 홈허브 상태를 따라 바뀌는지
 * - 16:9 세탁 사진이 찌그러지지 않게 하는 스타일(border-radius 24px·object-fit)이 있는지
 * - 별도 /monchhichi-homehub/ 링크·단추가 대기 화면에서 사라졌는지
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

/** 기기 시간대와 무관하게 '서울 hh:mm'을 만든다. */
function seoulAt(hour, minute = 0) {
  const d = new Date();
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), hour - 9, minute);
}

function dayKey(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fresh(sandbox) {
  const HH = sandbox.HomeHub;
  HH.setPanel('standby');
  HH.state.timerAlerts = [];
  HH.state.nightOverride = null;
  HH.state.washer = { status: 'idle', progress: 0 };
  HH.state.thinq = { ...HH.state.thinq, devices: [], lastLaundryDoneAt: null, lastLaundryKind: null, lastLaundryName: null };
  for (const id of Object.keys(HH.state.timers)) {
    HH.state.timers[id] = { ...HH.state.timers[id], running: false, startedAt: null, elapsedMs: 0, nextDueAt: null };
  }
  return HH;
}

/* ------------------------------------------------------------- 우선순위 */

test('베비치치 — 평소 낮에는 낮 사진과 다정한 말풍선', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  HH.state.weather = { place: '대구', temp: 12, cond: '맑음', icon: 'clear' };
  HH.state.dday = [];
  HH.state.events = [];

  const sit = HH.bebiSituationFor(seoulAt(14));
  assert.equal(sit.id, 'day');
  assert.equal(sit.src, 'assets/bebichhichi-day.png');
  assert.match(sit.bubble, /대구/);
  assert.match(sit.bubble, /12°/);
});

test('베비치치 — 22:00~06:30은 밤 사진, 06:31부터는 낮 사진', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  HH.state.weather = { place: '대구', temp: 5, cond: '맑음', icon: 'clear' };

  for (const [hour, minute] of [[22, 0], [23, 30], [0, 10], [6, 29]]) {
    const sit = HH.bebiSituationFor(seoulAt(hour, minute));
    assert.equal(sit.id, 'night', `${hour}:${minute}은 밤이어야 합니다.`);
    assert.equal(sit.src, 'assets/bebichhichi-night.png');
    assert.match(sit.bubble, /밤|조용히/);
  }
  assert.equal(HH.bebiSituationFor(seoulAt(6, 31)).id, 'day');
  assert.equal(HH.bebiSituationFor(seoulAt(15)).id, 'day');
});

test('베비치치 — 야간 모드를 켜면 한낮에도 밤 사진, 직접 끄면 밤에도 낮 사진', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);

  HH.state.nightOverride = true;
  assert.equal(HH.bebiSituationFor(seoulAt(14)).id, 'night');
  HH.state.nightOverride = false;
  assert.equal(HH.bebiSituationFor(seoulAt(2)).id, 'day');
});

test('베비치치 — 육아 타이머가 돌면 밤·낮보다 육아 사진이 먼저', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  const now = seoulAt(2);
  HH.state.timers.feeding = {
    ...HH.state.timers.feeding,
    running: true,
    startedAt: new Date(now - 40 * MIN).toISOString(),
    nextDueAt: new Date(now + 140 * MIN).toISOString(),
  };

  const sit = HH.bebiSituationFor(now);
  assert.equal(sit.id, 'baby');
  assert.equal(sit.src, 'assets/bebichhichi-baby.png');
  assert.match(sit.bubble, /수유/);
  assert.match(sit.bubble, /🍼/);
});

test('베비치치 — 타이머가 곧 돌아오면 남은 시간, 지났으면 챙기자고 말한다', async () => {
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

test('베비치치 — 육아 타이머보다 세탁기·건조기가 먼저다', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  const now = seoulAt(14);
  HH.state.timers.feeding = {
    ...HH.state.timers.feeding,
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

  const sit = HH.bebiSituationFor(now);
  assert.equal(sit.id, 'laundry');
  assert.equal(sit.src, 'assets/bebichhichi-laundry.png');
  assert.match(sit.bubble, /세탁기 32분 남았어요/);
});

test('베비치치 — 건조기·데모 세탁기·방금 완료도 빨래 사진으로 본다', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  const now = seoulAt(14);

  HH.state.thinq = {
    ...HH.state.thinq,
    devices: [{ id: 'd:1', alias: '건조기', kind: 'dryer', online: true, summary: { running: true, remainMinutes: 12 } }],
  };
  assert.match(HH.bebiSituationFor(now).bubble, /건조기 12분 남았어요/);

  // 데모 모드의 가상 세탁기
  fresh(sandbox);
  HH.state.washer = { status: 'running', progress: 40 };
  assert.equal(HH.bebiSituationFor(now).id, 'laundry');
  assert.match(HH.bebiSituationFor(now).bubble, /돌아가는 중이에요|남았어요/);

  // 방금 끝난 세탁 — 30분 동안은 빨래 사진, 그 뒤로는 평소로 돌아온다.
  fresh(sandbox);
  HH.state.washer = { status: 'done', progress: 100 };
  const done = HH.bebiSituationFor(now);
  assert.equal(done.id, 'laundry');
  assert.equal(done.state, 'done');
  assert.match(done.bubble, /세탁기 끝났어요/);
  assert.match(done.bubble, /빨래/);

  fresh(sandbox);
  HH.state.thinq = { ...HH.state.thinq, lastLaundryDoneAt: now - 10 * MIN, lastLaundryKind: 'washer', lastLaundryName: '세탁기' };
  assert.equal(HH.bebiSituationFor(now).id, 'laundry');
  assert.equal(HH.bebiSituationFor(now + 25 * MIN).id, 'day');
});

test('베비치치 — 오프라인 세탁기는 세탁 중으로 치지 않는다', async () => {
  const { sandbox } = createHarness(html);
  const HH = fresh(sandbox);
  HH.state.thinq = {
    ...HH.state.thinq,
    devices: [{ id: 'w:2', alias: '세탁기', kind: 'washer', online: false, summary: { running: true, remainMinutes: 5 } }],
  };
  assert.equal(HH.bebiSituationFor(seoulAt(14)).id, 'day');
});

/* ------------------------------------------------- 화면·말풍선 반영 */

test('베비치치 — 대기 화면 이미지·말풍선·스테이지 클래스가 상황을 따라간다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = fresh(sandbox);
  HH.state.weather = { place: '대구', temp: 9, cond: '맑음', icon: 'clear' };
  const img = byId.get('mascot-img');

  const day = HH.applyBebiSituation(seoulAt(14));
  assert.equal(day.id, 'day');
  assert.equal(img.getAttribute('src'), 'assets/bebichhichi-day.png');
  assert.equal(img.getAttribute('data-situation'), 'day');
  assert.equal(img.getAttribute('data-pose'), 'bebi-day');
  assert.match(img.alt, /베비치치/);
  assert.equal(HH.state.mascotSituation, 'day');

  HH.state.timers.sleep = {
    ...HH.state.timers.sleep,
    running: true,
    startedAt: new Date(seoulAt(20)).toISOString(),
    nextDueAt: new Date(seoulAt(23)).toISOString(),
  };
  HH.setStandbyBubble(seoulAt(20));
  assert.equal(img.getAttribute('src'), 'assets/bebichhichi-baby.png');
  assert.equal(img.getAttribute('data-situation'), 'baby');
  assert.match(byId.get('bubble-text').textContent, /수면/);
  assert.equal(byId.get('bubble').dataset.state, 'running');
});

test('베비치치 — 같은 사진이면 src를 다시 쓰지 않고, 육아 알림 말풍선이 먼저 온다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = fresh(sandbox);
  const img = byId.get('mascot-img');

  HH.applyBebiSituation(seoulAt(14));
  const writes = [];
  const original = img.setAttribute.bind(img);
  img.setAttribute = (name, value) => {
    if (name === 'src') writes.push(String(value));
    original(name, value);
  };
  HH.applyBebiSituation(seoulAt(14));
  assert.deepEqual(writes, [], '같은 상황에서 src를 다시 썼습니다(깜박임).');
  img.setAttribute = original;

  HH.state.timerAlerts = [{ id: 'feeding', level: 'due', mascot: '수유 시간이야! 지금 챙겨 줄까? 🍼', message: '수유 시간이 됐어요.' }];
  HH.setStandbyBubble(seoulAt(14));
  assert.equal(byId.get('bubble').dataset.state, 'alert');
  assert.match(byId.get('bubble-text').textContent, /수유 시간이야/);
});

test('베비치치 — 제어판으로 가면 기존 몬치치 포즈로 돌아온다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = fresh(sandbox);
  const img = byId.get('mascot-img');
  HH.state.weather = { place: '대구', temp: 20, cond: '맑음', icon: 'clear' };

  HH.applyBebiSituation(seoulAt(14));
  assert.equal(img.getAttribute('data-situation'), 'day');

  HH.setPanel('control');
  HH.applyMascotLook(seoulAt(12, 30));
  assert.equal(img.getAttribute('data-situation'), null);
  assert.equal(img.getAttribute('src'), 'assets/poses/monchhichi-lunch.png');
  assert.equal(img.getAttribute('data-pose'), 'lunch');
});

/* ------------------------------------------------------- 정적 검사 */

test('베비치치 — 네 장이 assets/에 있고 16:9 사진도 비율을 지킨다', () => {
  const sizes = {};
  for (const name of ['day', 'laundry', 'baby', 'night']) {
    const file = path.join(root, 'assets', `bebichhichi-${name}.png`);
    assert.ok(fs.existsSync(file), `assets/bebichhichi-${name}.png가 없습니다.`);
    const head = fs.readFileSync(file).subarray(0, 24);
    assert.equal(head.subarray(1, 4).toString('ascii'), 'PNG', `${name}이 PNG가 아닙니다.`);
    sizes[name] = { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
  }
  // 세탁 사진은 가로 16:9 — 찌그러지지 않게 object-fit으로만 맞춘다.
  const laundryRatio = sizes.laundry.width / sizes.laundry.height;
  assert.ok(laundryRatio > 1.6 && laundryRatio < 1.9, `세탁 사진 비율이 16:9가 아닙니다: ${laundryRatio}`);

  assert.match(css, /\.mascot-img\[data-situation\]\s*\{[^}]*border-radius:\s*24px/, '둥근 모서리(24px) 규칙이 없습니다.');
  assert.match(css, /\.mascot-img\[data-situation\][^{]*\{[^}]*object-fit:\s*contain/, 'object-fit 규칙이 없습니다.');
  assert.match(css, /\.mascot-img\[data-situation\][^{]*\{[^}]*box-shadow/, '부드러운 그림자 규칙이 없습니다.');
  assert.match(css, /\.mascot-img\[data-situation="laundry"\]/, '16:9 세탁 사진 전용 규칙이 없습니다.');
});

test('베비치치 — 대기 화면에 별도 /monchhichi-homehub/ 링크·단추가 없다', () => {
  assert.doesNotMatch(html, /href="\/monchhichi-homehub\/?"/, 'index.html에 무대 링크가 남아 있습니다.');
  assert.doesNotMatch(html, /id="stage-btn"/, 'index.html에 stage-btn 단추가 남아 있습니다.');
  assert.doesNotMatch(appjs, /monchhichi-homehub/, 'app.js가 무대 주소를 가리키고 있습니다.');
  assert.doesNotMatch(css, /\.stage-btn/, 'style.css에 stage-btn 규칙이 남아 있습니다.');
});

test('베비치치 — 캐시 버스트 버전이 index.html과 wake 테스트에서 같이 올라간다', () => {
  assert.match(html, /style\.css\?v=2026-12-11e/);
  assert.match(html, /src="app\.js\?v=2026-12-11e"/);
  assert.match(html, /src="lib\/wake\.mjs\?v=2026-12-11e"/);
  assert.doesNotMatch(html, /2026-12-11d/);
});
