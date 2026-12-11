import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness, startTestServer } from './helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STAGE_DIR = path.join(ROOT, 'monchhichi-homehub');
const stageHtml = fs.readFileSync(path.join(STAGE_DIR, 'index.html'), 'utf8');
const stageJs = fs.readFileSync(path.join(STAGE_DIR, 'app.js'), 'utf8');
const stageCss = fs.readFileSync(path.join(STAGE_DIR, 'style.css'), 'utf8');

const MOTION_FILES = ['idle', 'washer', 'dryer', 'baby', 'tv', 'ac'];

/** fetch는 `..`를 접어 버리므로, 주소를 그대로 보내는 요청을 따로 만든다. */
function rawGet(base, rawPath) {
  return new Promise((resolve, reject) => {
    const url = new URL(base);
    const req = http.request({ host: url.hostname, port: url.port, method: 'GET', path: rawPath }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

function pngSize(file) {
  const head = fs.readFileSync(file).subarray(0, 24);
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20), signature: head.subarray(1, 4).toString('ascii') };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('GET /monchhichi-homehub/ — 거실 무대 화면·스크립트·캐릭터 PNG를 서버가 내보낸다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const page = await fetch(`${s.base}/monchhichi-homehub/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') || '', /text\/html/);
  const html = await page.text();
  assert.match(html, /몬치치 거실/);
  assert.match(html, /src="app\.js"/);
  assert.match(html, /href="style\.css"/);
  assert.match(html, /class="back-link" href="\/"/, '무대에서 홈허브로 돌아가는 길이 없습니다.');

  // 무대는 주소로만 남기고, 대기 화면에서는 별도 무대 단추를 두지 않는다(대기 화면 하나만 쓴다).
  const rootHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.doesNotMatch(rootHtml, /href="\/monchhichi-homehub\/?"/, '홈허브 화면에 별도 몬치치 무대 단추가 남아 있습니다.');
  assert.doesNotMatch(rootHtml, /id="stage-btn"/, 'stage-btn 단추가 남아 있습니다.');

  const js = await fetch(`${s.base}/monchhichi-homehub/app.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type') || '', /javascript/);
  assert.match(await js.text(), /\/api\/status/);

  const css = await fetch(`${s.base}/monchhichi-homehub/style.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') || '', /text\/css/);

  const manifest = await fetch(`${s.base}/monchhichi-homehub/assets/motions/motions.json`);
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get('content-type') || '', /application\/json/);
  const pack = await manifest.json();
  const ids = pack.motions.map((m) => m.id);
  for (const id of ['idle', 'washer_done', 'dryer_done', 'baby_feed', 'tv_on', 'ac_on']) {
    assert.ok(ids.includes(id), `motions.json에 ${id} 모션이 없습니다.`);
  }

  // 매니페스트가 가리키는 PNG가 전부 같은 서버에서 열린다(404 없음).
  for (const motion of pack.motions) {
    const res = await fetch(`${s.base}/monchhichi-homehub/${motion.image}`);
    assert.equal(res.status, 200, `${motion.image}가 서빙되지 않습니다.`);
    assert.match(res.headers.get('content-type') || '', /image\/png/);
  }

  const idle = await fetch(`${s.base}/monchhichi-homehub/assets/motions/idle.png`);
  assert.equal(idle.status, 200);
  assert.ok(Number(idle.headers.get('content-length')) > 20 * 1024, 'idle.png가 빈 자리 표시용(886B)입니다.');
});

test('끝 슬래시가 없으면 무대 폴더로 302 — 상대 경로가 루트로 풀리지 않게', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const res = await fetch(`${s.base}/monchhichi-homehub`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/monchhichi-homehub/');

  const followed = await fetch(`${s.base}/monchhichi-homehub`);
  assert.equal(followed.status, 200);
  assert.match(await followed.text(), /몬치치 거실/);
});

test('무대 폴더를 벗어나는 주소·허용하지 않은 파일은 404 (path traversal 차단)', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const outside = [
    '/monchhichi-homehub/../server.mjs',
    '/monchhichi-homehub/%2e%2e/server.mjs',
    '/monchhichi-homehub/%2e%2e%2f%2e%2e%2flib%2fapp.mjs',
    '/monchhichi-homehub/..%2f..%2fpackage.json',
    '/monchhichi-homehub/assets/../../lib/config.mjs',
    '/monchhichi-homehub/%2e%2e%2f%2e%2e%2fdata%2fstate.json',
  ];
  for (const rawPath of outside) {
    const res = await rawGet(s.base, rawPath);
    assert.equal(res.status, 404, `${rawPath}가 404가 아닙니다 (${res.status}).`);
    assert.ok(!res.body.includes('createApp'), `${rawPath}가 서버 코드를 내보냈습니다.`);
  }

  // 화면에 필요 없는 확장자는 열리지 않는다(README·메모·상태 파일).
  for (const rawPath of ['/monchhichi-homehub/README.md', '/monchhichi-homehub/../README.md', '/monchhichi-homehub/data/state.json']) {
    const res = await rawGet(s.base, rawPath);
    assert.equal(res.status, 404, `${rawPath}가 열립니다.`);
  }

  // 기존 루트 화면은 그대로다.
  const root = await fetch(`${s.base}/`);
  assert.equal(root.status, 200);
  assert.match(await root.text(), /홈허브/);
});

test('캐릭터 PNG 여섯 장이 실제 몬치치 사진이다 (빈 투명 슬롯이 아니다)', async () => {
  for (const name of MOTION_FILES) {
    const file = path.join(STAGE_DIR, 'assets', 'motions', `${name}.png`);
    assert.ok(fs.existsSync(file), `${name}.png가 없습니다.`);
    const { width, height, signature } = pngSize(file);
    assert.equal(signature, 'PNG', `${name}.png가 PNG가 아닙니다.`);
    assert.ok(width >= 250 && height >= 320, `${name}.png가 너무 작습니다: ${width}x${height}`);
    assert.ok(fs.statSync(file).size > 60 * 1024, `${name}.png가 사실상 빈 파일입니다.`);
  }
});

test('무대 app.js는 서버가 실제로 가진 API·명령 규격만 쓴다', async () => {
  for (const endpoint of ['/api/status', '/api/thinq', '/api/thinq/events', '/api/command', '/api/voice', '/api/tts']) {
    assert.ok(stageJs.includes(endpoint), `무대가 ${endpoint}를 쓰지 않습니다.`);
  }
  // 예전 가정 스키마(없는 응답)는 남아 있으면 안 된다.
  assert.ok(!stageJs.includes('MOCK_STATUS'), '무대가 가짜 상태(MOCK_STATUS)를 아직 씁니다.');
  assert.ok(!/\.appliances\b/.test(stageJs), '무대가 /api/status에 없는 appliances를 읽습니다.');
  assert.ok(!stageJs.includes("apiGet('/api/baby')"), '무대가 수유 알림을 /api/baby에서 읽습니다(/api/status의 timerAlerts가 맞습니다).');

  // 실제 명령 규격(lib/commands.mjs).
  assert.match(stageJs, /route: 'thinqapp', target: 'tv', action: 'toggle'/);
  assert.match(stageJs, /route: 'thinq', target: 'climate\.living_aircon'/);
  assert.match(stageJs, /route: 'thinq', target: 'sensor\.living_washer'/);
  assert.match(stageJs, /route: 'thinq', target: 'sensor\.living_dryer'/);

  // 화면 조작 단추도 같은 이름을 쓴다.
  for (const act of ['tv-toggle', 'ac-toggle', 'washer-start', 'dryer-start']) {
    assert.ok(stageHtml.includes(`data-do="${act}"`), `index.html에 ${act} 단추가 없습니다.`);
  }
  assert.ok(stageCss.includes('.char-img'), 'style.css에 캐릭터 이미지 규칙이 없습니다.');
});

test('무대가 실제 서버 상태로 TV·에어컨·세탁기를 그린다', async (t) => {
  const s = await startTestServer({
    ttsSynthesize: async () => ({ audio: Buffer.from('ID3fake'), voice: 'ko-KR-SunHiNeural', cache: 'miss' }),
  });
  t.after(() => s.close());

  // 실제 명령으로 상태를 만든다 — 무대는 이 값을 받아서 그려야 한다.
  const ac = await s.post('/api/command', { route: 'thinq', target: 'climate.living_aircon', action: 'turn_on', params: { temperature: 26 } });
  assert.equal(ac.status, 200);
  assert.equal(ac.body.ok, true);
  const washer = await s.post('/api/command', { route: 'thinq', target: 'sensor.living_washer', action: 'start' });
  assert.equal(washer.body.ok, true);

  const fetchFor = (base) => async (target, init) => {
    const url = target.startsWith('http') ? target
      : target.startsWith('/') ? base + target
        : `${base}/monchhichi-homehub/${target}`;
    return fetch(url, init);
  };
  const { byId } = createHarness(stageHtml, {
    script: stageJs,
    fetch: fetchFor(s.base),
    globals: { Audio: class { play() { return Promise.resolve(); } } },
  });

  await wait(400);

  assert.equal(byId.get('acTemp').textContent, '26°C');
  assert.equal(byId.get('wind').hidden, false, '에어컨이 켜졌는데 바람 표시가 숨겨져 있습니다.');
  assert.equal(byId.get('acMode').textContent, '냉방');
  assert.equal(byId.get('tvScreen').textContent, '꺼짐');
  assert.match(byId.get('washerState').textContent, /세탁/);
  assert.match(byId.get('stageStatus').textContent, /연결됨/);
});

test('수유 시간이 되면 무대가 베이비 장면을 연다 (timerAlerts 기준)', async (t) => {
  const s = await startTestServer({
    ttsSynthesize: async () => ({ audio: Buffer.from('ID3fake'), voice: 'ko-KR-SunHiNeural', cache: 'miss' }),
  });
  t.after(() => s.close());

  // 200분 전에 수유를 기록한다 → 기본 간격 180분이 지나 알림이 due가 된다.
  const logged = await s.post('/api/timers/feeding/log', { amountMl: 120, mode: 'formula', backdateMinutes: 200 });
  assert.equal(logged.status, 200);
  const status = await s.get('/api/status');
  const feeding = status.body.timerAlerts.find((a) => a.id === 'feeding');
  assert.ok(feeding, '테스트 준비 실패 — 수유 알림이 없습니다.');
  assert.ok(['due', 'overdue'].includes(feeding.level));

  const fetchFor = (base) => async (target, init) => {
    const url = target.startsWith('http') ? target
      : target.startsWith('/') ? base + target
        : `${base}/monchhichi-homehub/${target}`;
    return fetch(url, init);
  };
  const { byId } = createHarness(stageHtml, {
    script: stageJs,
    fetch: fetchFor(s.base),
    globals: { Audio: class { play() { return Promise.resolve(); } } },
  });

  await wait(400);
  assert.match(byId.get('monchhichi').className, /at-crib/, '수유 알림인데 몬치치가 아기 침대로 가지 않았습니다.');
});

test('무대에서 보낸 기기 명령이 실제 서버 규격으로 처리된다', async (t) => {
  const s = await startTestServer({ ttsSynthesize: async () => ({ audio: Buffer.from('ID3fake'), voice: 'ko-KR-SunHiNeural', cache: 'miss' }) });
  t.after(() => s.close());

  // 무대 화면과 같은 출처(Origin)에서 보낸 POST는 허용되고, 그 결과가 상태에 남는다.
  const res = await s.post('/api/command', { route: 'thinq', target: 'climate.living_aircon', action: 'turn_on', params: { temperature: 24 } }, { origin: s.base });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  const after = await s.get('/api/status');
  assert.equal(after.body.devices.ac.on, true);

  // 다른 사이트에서 보낸 요청은 그대로 막힌다(무대 때문에 보안이 풀리면 안 된다).
  const blocked = await s.post('/api/command', { route: 'thinq', target: 'climate.living_aircon', action: 'turn_on' }, { origin: 'https://evil.example' });
  assert.equal(blocked.status, 403);

  // 무대 대답(voice)의 speech를 화면이 그대로 쓴다.
  const voice = await s.post('/api/voice', { text: '분유 120ml 먹였어' }, { origin: s.base });
  assert.equal(voice.status, 200);
  assert.ok(typeof voice.body.speech === 'string' && voice.body.speech.length > 0);
  // 무대는 결과 문구로 speech를 먼저 읽는다.
  assert.match(stageJs, /data\.speech \|\| data\.message/);
});
