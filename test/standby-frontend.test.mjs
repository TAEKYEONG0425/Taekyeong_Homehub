/**
 * 대기 화면(디지털 액자) 프론트 검사 — 가짜 DOM에서 app.js를 실제로 돌린다.
 * - 한 번 터치로 왼쪽만 제어판으로 펼쳐지고, 액자 모드로 돌아오는지
 * - D-day·오늘 일정·타이머 요약·사진 슬라이드쇼가 서버 응답대로 그려지는지
 * - 화면 복귀(resumeSync) 때 startedAt 기준으로 다시 계산하는지
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness, startTestServer } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('index.html');
const appjs = read('app.js');
const css = read('style.css');

const MIN = 60 * 1000;
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();
const dayKey = (offsetDays) => {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

test('대기 화면 — 기본은 액자, 왼쪽을 터치하면 제어판, 액자 모드로 복귀', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const HH = sandbox.HomeHub;
  assert.ok(HH, 'HomeHub 전역이 없습니다.');

  assert.equal(HH.panel, 'standby');
  assert.equal(byId.get('app').dataset.panel, 'standby');
  assert.equal(byId.get('standby').hidden, false);
  assert.equal(byId.get('control').hidden, true);

  HH.setPanel('control');
  assert.equal(HH.panel, 'control');
  assert.equal(byId.get('app').dataset.panel, 'control');
  assert.equal(byId.get('standby').hidden, true);
  assert.equal(byId.get('control').hidden, false);
  // 몬치치는 모드를 바꿔도 같은 노드 그대로다.
  assert.ok(byId.get('mascot-img'), '몬치치 이미지 노드가 사라졌습니다.');

  HH.setPanel('standby');
  assert.equal(HH.panel, 'standby');
  assert.equal(byId.get('standby').hidden, false);
  assert.equal(byId.get('control').hidden, true);
  assert.equal(HH.CONFIG.idleReturnMs, 60000);
});

test('대기 화면 — D-day 라벨·정렬·빈 상태', async () => {
  const { sandbox, byId } = createHarness(html);
  const HH = sandbox.HomeHub;

  const applied = HH.applyStandby({
    date: dayKey(0),
    dday: [
      { id: 'd1', title: '푸꾸옥 여행', date: dayKey(51), diffDays: 51, label: 'D-51' },
      { id: 'd2', title: '규리 생일', date: dayKey(0), diffDays: 0, label: 'D-DAY' },
      { id: 'd3', title: '첫 돌', date: dayKey(-19), diffDays: -19, label: 'D+19' },
    ],
    schedule: { date: dayKey(0), events: [] },
    photos: [],
  });
  assert.equal(applied, true);

  const listHtml = byId.get('dday-list').innerHTML;
  assert.ok(listHtml.includes('D-DAY'), listHtml);
  assert.ok(listHtml.includes('D-51'), listHtml);
  assert.ok(listHtml.includes('D+19'), listHtml);
  assert.equal(byId.get('dday-empty').hidden, true);
  assert.equal(byId.get('dday-card').dataset.count, '3');

  // 다가오는 날이 먼저(가까운 순), 지난 날은 뒤에(최근 순)
  const order = [...listHtml.matchAll(/data-tone="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['today', 'future', 'past']);
  assert.ok(listHtml.indexOf('규리 생일') < listHtml.indexOf('푸꾸옥 여행'));

  // 서버 라벨이 없어도 날짜로 계산한다.
  assert.equal(HH.ddayLabel({ date: dayKey(51) }), 'D-51');
  assert.equal(HH.ddayLabel({ date: dayKey(0) }), 'D-DAY');
  assert.equal(HH.ddayLabel({ date: dayKey(-3) }), 'D+3');
  assert.equal(HH.diffDaysLocal(dayKey(5)), 5);

  // 비우면 안내 문구
  HH.applyStandby({ dday: [], schedule: { date: dayKey(0), events: [] }, photos: [] });
  assert.equal(byId.get('dday-empty').hidden, false);
});

test('대기 화면 — 오늘 일정만 시각 순으로 그린다', async () => {
  const { sandbox, byId } = createHarness(html);
  const HH = sandbox.HomeHub;

  HH.applyStandby({
    date: dayKey(0),
    dday: [],
    schedule: {
      date: dayKey(0),
      events: [
        { id: 'e1', title: '저녁 약속', date: dayKey(0), time: '19:00' },
        { id: 'e2', title: '디지털 리뷰 미팅', date: dayKey(0), time: '09:00' },
        { id: 'e3', title: '종일 준비', date: dayKey(0), time: null },
      ],
    },
    photos: [],
  });

  const listHtml = byId.get('today-list').innerHTML;
  assert.ok(listHtml.indexOf('09:00') < listHtml.indexOf('19:00'), '시각 순이 아닙니다.');
  assert.ok(listHtml.includes('종일'), '종일 일정 표시가 없습니다.');
  assert.equal(byId.get('today-count').textContent, '3');
  assert.equal(byId.get('today-empty').hidden, true);
  assert.deepEqual(HH.todayEvents().map((event) => event.title), ['디지털 리뷰 미팅', '저녁 약속', '종일 준비']);

  // 다른 날 일정은 오늘 카드에 섞이지 않는다.
  HH.applyStandby({
    date: dayKey(0),
    dday: [],
    schedule: { date: dayKey(0), events: [{ id: 'e9', title: '내일 병원', date: dayKey(1), time: '10:00' }] },
    photos: [],
  });
  assert.equal(byId.get('today-list').innerHTML.includes('내일 병원'), false);
  assert.equal(byId.get('today-empty').hidden, false);
});

test('대기 화면 — 돌아가는 타이머만 요약 배지로, 경과는 시작 시각에서 다시 계산', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;

  // 기록이 없으면 배지 없음
  assert.equal(HH.standbyTimerBadges().length, 0);
  HH.renderStandby();
  assert.equal(byId.get('standby-timers').hidden, true);

  HH.state.timers.feeding.running = true;
  HH.state.timers.feeding.startedAt = iso(-45 * MIN);
  HH.state.timers.feeding.nextDueAt = iso(135 * MIN);
  HH.renderStandby();

  const badges = HH.standbyTimerBadges();
  assert.equal(badges.length, 1);
  assert.equal(badges[0].id, 'feeding');
  assert.equal(badges[0].main, '45분째');
  assert.match(badges[0].sub, /남음/);
  assert.equal(byId.get('standby-timers').hidden, false);
  const listHtml = byId.get('standby-timer-list').innerHTML;
  assert.ok(listHtml.includes('수유'), listHtml);
  assert.ok(listHtml.includes('45분째'), listHtml);

  // 틱이 멈춰 있던 시간이 지나도 startedAt 기준으로 값이 늘어난다(사파리 백그라운드).
  const later = Date.now() + 30 * MIN;
  assert.equal(HH.standbyTimerBadges(later)[0].main, '1시간 15분째');
});

test('디지털 액자 — 사진 순환·숨김 제외', async () => {
  const { sandbox, byId } = createHarness(html);
  const HH = sandbox.HomeHub;

  HH.applyStandby({
    dday: [],
    schedule: { date: dayKey(0), events: [] },
    photos: [
      { id: 'p1', name: '가족사진', visible: true, src: '/api/photos/p1/file' },
      { id: 'p2', name: '아기방', visible: true, src: '/api/photos/p2/file' },
      { id: 'p3', name: '숨긴 사진', visible: false, src: '/api/photos/p3/file' },
    ],
    slideshow: { intervalSec: 8, count: 2 },
  });

  assert.deepEqual(HH.framePhotos().map((photo) => photo.id), ['p1', 'p2']);
  assert.equal(HH.state.slideshowSec, 8);
  assert.equal(byId.get('frame-photo').getAttribute('src'), '/api/photos/p1/file');
  assert.equal(byId.get('frame-empty').hidden, true);
  assert.equal(byId.get('frame-caption').textContent, '가족사진');

  assert.equal(HH.nextPhotoIndex(1, 2), 0);
  assert.equal(HH.nextPhotoIndex(0, 2), 1);
  assert.equal(HH.prevPhotoIndex(0, 2), 1);
  assert.equal(HH.nextPhotoIndex(0, 0), 0);

  HH.stepFrame(1);
  assert.equal(byId.get('frame-photo').getAttribute('src'), '/api/photos/p2/file');
  HH.stepFrame(1);
  assert.equal(byId.get('frame-photo').getAttribute('src'), '/api/photos/p1/file');

  // 탭을 바꿔도 사진이 유지된다.
  HH.setStandbyTab('photo');
  assert.equal(byId.get('standby-photo').hidden, false);
  assert.equal(byId.get('standby-clock').hidden, true);
  assert.equal(HH.state.standbyTab, 'photo');
  HH.setStandbyTab('clock');
  assert.equal(byId.get('standby-photo').hidden, true);
});

test('대기 화면 — 화면이 돌아오면 서버 상태로 다시 맞춘다', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const liveFetch = (url, init) => fetch(server.base + url, init);
  const { sandbox } = createHarness(html, { fetch: liveFetch });
  await new Promise((resolve) => setTimeout(resolve, 90));
  const HH = sandbox.HomeHub;
  assert.equal(HH.state.backend, 'live');

  // 서버 쪽에 타이머가 32분 전에 시작된 것으로 저장돼 있다면,
  // 화면 틱이 멈춰 있었어도 복귀할 때 그 시작 시각에서 계산해야 한다.
  await HH.timerAction('feeding', 'start');
  server.app.state.timers.feeding.startedAt = new Date(Date.now() - 32 * MIN).toISOString();

  await server.post('/api/dday', { title: '복귀 확인 여행', date: dayKey(30) });
  await HH.resumeSync();

  const badges = HH.standbyTimerBadges();
  assert.equal(badges.length >= 1, true, '복귀 뒤 타이머 배지가 없습니다.');
  assert.match(badges[0].main, /32분째|33분째/, badges[0].main);
  assert.ok(HH.state.dday.some((item) => item.title === '복귀 확인 여행'), '복귀 뒤 D-day가 동기화되지 않았습니다.');
  assert.equal(HH.state.backend, 'live');
});

test('대기 화면 — index.html·app.js·style.css에 필요한 조각이 있다', () => {
  for (const id of ['standby', 'standby-left', 'standby-clock-hm', 'standby-date', 'dday-list', 'today-list',
    'standby-timer-list', 'standby-tab-photo', 'frame-photo', 'frame-file', 'frame-manage',
    'standby-open', 'standby-sheet', 'frame-btn', 'control']) {
    assert.ok(html.includes(`id="${id}"`), `index.html에 #${id}가 없습니다.`);
  }

  // 화면 복귀 경로(사파리 백그라운드)
  for (const needle of ['visibilitychange', 'pageshow', "'focus'", 'resumeSync', 'startedAt']) {
    assert.ok(appjs.includes(needle), `app.js에 ${needle} 처리가 없습니다.`);
  }
  assert.ok(appjs.includes('loadStandby'), 'app.js에 대기 화면 동기화가 없습니다.');
  assert.ok(css.includes('.app[data-panel="standby"]'), 'style.css에 대기 화면 규칙이 없습니다.');
  assert.ok(css.includes('@keyframes monch-breathe'), '몬치치 숨쉬기 모션이 없습니다.');
  assert.ok(css.includes('prefers-reduced-motion'), '모션 줄이기 설정 대응이 없습니다.');
});

test('액자 모드 — 왼쪽 패널이 화면 높이 안에서 스크롤되고, 사진 틀이 화면을 다 먹지 않는다', () => {
  const block = (selector) => {
    const start = css.indexOf(`${selector} {`);
    assert.ok(start >= 0, `style.css에 ${selector} 규칙이 없습니다.`);
    return css.slice(start, css.indexOf('}', start));
  };

  // 패널이 화면 높이에 묶여야 그 안에서 스크롤이 생긴다(예전에는 내용만큼 늘어나 잘렸다).
  const pane = block('.app[data-panel="standby"] .pane');
  assert.match(pane, /height:\s*100dvh/);
  assert.match(pane, /overflow:\s*hidden/);

  const left = block('.standby-left');
  assert.match(left, /overflow-y:\s*auto/);
  assert.match(left, /-webkit-overflow-scrolling:\s*touch/);
  assert.match(left, /min-height:\s*0/);

  // 사진 틀은 뷰포트에 맞춰 높이를 묶는다 — 작은 화면에서 사진 혼자 화면을 다 먹지 않게.
  const frame = block('.frame');
  assert.match(frame, /height:\s*clamp\(/);
  assert.match(frame, /max-height:\s*46/);

  // 사진 관리 목록에 안쪽 스크롤이 다시 생기면 아래쪽 버튼까지 내려갈 수 없다.
  const manage = block('.frame-manage');
  assert.ok(!manage.includes('max-height'), '사진 관리 목록이 다시 안쪽에서 잘립니다.');
  assert.ok(!manage.includes('overflow-y'), '사진 관리 목록에 안쪽 스크롤이 다시 생겼습니다.');
});

// 탭을 바꾸면 그 보기의 처음부터 보여 준다 — 패널이 스크롤되면서 스크롤 위치가 남을 수 있다.
test('액자 모드 — 탭을 바꾸면 왼쪽 패널이 맨 위로 돌아간다', async () => {
  const { sandbox, byId } = createHarness(html);
  const HH = sandbox.HomeHub;
  const left = byId.get('standby-left');
  let scrolled = 0;
  left.scrollTo = (options) => { scrolled = options && typeof options.top === 'number' ? options.top : 0; };
  left.scrollTop = 240;

  HH.setStandbyTab('photo');
  assert.equal(scrolled, 0);
  assert.equal(HH.state.standbyTab, 'photo');

  // scrollTo가 없는 브라우저에서는 scrollTop을 직접 되돌린다.
  delete left.scrollTo;
  left.scrollTop = 240;
  HH.setStandbyTab('clock');
  assert.equal(left.scrollTop, 0);
});

test('대기 화면 — 날씨 위젯은 기온·최저/최고·미세먼지를 보여 주고, 값이 없으면 숨는다', async () => {
  const { sandbox, byId } = createHarness(html);
  const HH = sandbox.HomeHub;

  HH.applyStandby({
    dday: [],
    schedule: { date: dayKey(0), events: [] },
    photos: [],
    weather: {
      place: '대구',
      temp: 7.4,
      cond: '흐림',
      icon: 'cloudy',
      high: 9.6,
      low: 1.2,
      dust: '보통',
      pm10Grade: '보통',
      pm25Grade: '나쁨',
      stale: false,
    },
  });

  assert.equal(byId.get('standby-weather-temp').textContent, '7');
  assert.equal(byId.get('standby-weather-place').textContent, '대구');
  assert.equal(byId.get('standby-weather-cond').textContent, '흐림');
  const extra = byId.get('standby-weather-extra').textContent;
  assert.ok(extra.includes('최저 1°'), extra);
  assert.ok(extra.includes('최고 10°'), extra);
  assert.ok(extra.includes('미세먼지 보통'), extra);
  assert.ok(extra.includes('초미세 나쁨'), extra);
  assert.equal(byId.get('standby-weather').hidden, false);
  assert.equal(byId.get('standby-weather').dataset.stale, 'false');

  // 통신이 끊겨 마지막 값을 쓰는 중이면 조용히 표시만 바꾼다.
  HH.applyStandby({
    dday: [],
    schedule: { date: dayKey(0), events: [] },
    photos: [],
    weather: { place: '대구', temp: 7.4, cond: '흐림', icon: 'cloudy', high: 9.6, low: 1.2, dust: '보통', stale: true },
  });
  assert.equal(byId.get('standby-weather').dataset.stale, 'true');
  assert.equal(byId.get('standby-weather-temp').textContent, '7');

  // 값이 아예 없으면 자리를 차지하지 않고 숨는다.
  HH.state.weather.temp = null;
  HH.renderStandbyWeather();
  assert.equal(byId.get('standby-weather').hidden, true);
});

test('디지털 액자 — 넘기는 간격을 10~30초에서 고르고 서버에 저장한다', async () => {
  const calls = [];
  const fetchStub = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body || null });
    if (String(url).includes('/api/frame/settings') && init.method === 'POST') {
      const asked = Number(JSON.parse(init.body || '{}').intervalSec);
      const sec = Math.min(30, Math.max(10, Math.round(asked)));
      calls[calls.length - 1].savedSec = sec;
      return { ok: true, status: 200, async json() { return { ok: true, slideshow: { intervalSec: sec, minSec: 10, maxSec: 30, count: 3 }, message: `사진을 ${sec}초마다 넘겨요.` }; } };
    }
    const payload = { ok: true };
    return { ok: true, status: 200, async json() { return payload; } };
  };
  const { sandbox, byId } = createHarness(html, { fetch: fetchStub });
  const HH = sandbox.HomeHub;
  HH.state.backend = 'live';

  HH.applyStandby({
    dday: [],
    schedule: { date: dayKey(0), events: [] },
    photos: [],
    slideshow: { intervalSec: 15, count: 3 },
  });
  assert.equal(HH.state.slideshowSec, 15);
  assert.equal(byId.get('frame-interval').value, '15');

  await HH.setFrameInterval(20);
  const saved = calls.find((call) => call.method === 'POST' && call.url.includes('/api/frame/settings'));
  assert.ok(saved, '간격 저장 요청이 없습니다.');
  assert.deepEqual(JSON.parse(saved.body), { intervalSec: 20 });
  assert.equal(HH.state.slideshowSec, 20);
  assert.equal(byId.get('frame-interval').value, '20');

  // 30초를 넘거나 10초보다 짧으면 범위 안으로 자른다.
  await HH.setFrameInterval(90);
  assert.equal(HH.state.slideshowSec, 30);
  await HH.setFrameInterval(1);
  assert.equal(HH.state.slideshowSec, 10);
});

test('디지털 액자 — 사진 고르기는 여러 장을 받는다', () => {
  assert.match(html, /id="frame-file"[^>]*multiple/, '사진을 한 번에 여러 장 고를 수 있어야 합니다.');
  assert.ok(css.includes('.frame-settings select'), '간격 선택상자 스타일이 없습니다.');
  // 기본값(12초)이 선택지에 없으면 화면에 빈 칸으로 보인다.
  const options = [...html.matchAll(/<option value="(\d+)"/g)].map((m) => Number(m[1]));
  assert.ok(options.includes(12), `간격 선택지에 기본값 12초가 없습니다: ${options.join(', ')}`);
  assert.deepEqual(options, [10, 12, 15, 20, 30]);
});

test('디지털 액자 — 읽지 못한 사진은 건너 뛰고, 남는 자리는 같은 사진 배경으로 채운다', async () => {
  const { sandbox, byId } = createHarness(html);
  const HH = sandbox.HomeHub;

  HH.applyStandby({
    dday: [],
    schedule: { date: dayKey(0), events: [] },
    photos: [
      { id: 'p1', name: '가족사진', visible: true, src: '/api/photos/p1/file' },
      { id: 'p2', name: '아기방', visible: true, src: '/api/photos/p2/file' },
    ],
    slideshow: { intervalSec: 10, count: 2 },
  });

  // 액자 뒤 배경도 같은 사진을 쓴다(세로 사진을 가로 액자에 띄울 때 양옆이 비지 않게).
  const backdrop = byId.get('frame-backdrop');
  assert.equal(backdrop.style.backgroundImage, 'url("/api/photos/p1/file")');
  assert.equal(backdrop.classList.contains('is-on'), true);

  // 파일이 지워졌거나 끊긴 업로드라 브라우저가 못 읽으면, 빈 칸 대신 다음 사진으로 넘어간다.
  HH.framePhotoFailed('/api/photos/p1/file');
  assert.equal(byId.get('frame-photo').getAttribute('src'), '/api/photos/p2/file');
  assert.equal(backdrop.style.backgroundImage, 'url("/api/photos/p2/file")');
  assert.equal(byId.get('frame-caption').textContent, '아기방');

  // 남은 사진도 못 읽으면 그 사진을 그대로 둔다(빈 화면으로 돌지 않는다).
  HH.framePhotoFailed('/api/photos/p2/file');
  assert.equal(byId.get('frame-photo').getAttribute('src'), '/api/photos/p2/file');

  // 다시 그려도 깨진 사진으로 돌아가지 않는다.
  HH.applyStandby({ date: dayKey(0), photos: [
    { id: 'p1', name: '가족사진', visible: true, src: '/api/photos/p1/file' },
    { id: 'p2', name: '아기방', visible: true, src: '/api/photos/p2/file' },
  ] });
  assert.notEqual(byId.get('frame-photo').getAttribute('src'), '/api/photos/p1/file');
});

test('사진 올리기 — 화면에서 열 수 없는 HEIC는 무엇을 하면 되는지 알려 준다', async () => {
  const { sandbox } = createHarness(html);
  const HH = sandbox.HomeHub;
  // 아이폰 HEIC: 브라우저가 열지 못해 그대로 보내면 서버가 415로 돌려보낸다.
  // 그 전에 'JPG로 저장해서 올려 달라'고 알려 주고, 올린 척하지 않는다.
  const uploaded = await HH.uploadPhotoFile({ name: 'IMG_0001.heic', type: 'image/heic', size: 4096 });
  assert.equal(uploaded, null);
  assert.equal(HH.state.photos.length, 0);
});
