/**
 * 대기 화면(디지털 액자) API 테스트 — D-day · 오늘 일정 · 사진 업로드/조회/삭제.
 * 실제 HTTP 서버를 포트 0으로 띄워 확인하고, 사진은 JSON이 아니라 원본 바이트로 보낸다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer, tempDir } from './helpers.mjs';
import { ddayLabel, ddayText, dayStamp, diffDaysFromToday } from '../lib/dday.mjs';

const DAY = 86_400_000;
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** 아주 작은 JPEG 모형 — SOI + SOF0(가로 512 · 세로 256) + 데이터. 매직 바이트·크기 검사용. */
function fakeJpeg({ width = 512, height = 256 } = {}) {
  const sof = Buffer.alloc(19);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3;
  for (let i = 0; i < 3; i += 1) {
    sof[10 + i * 3] = i + 1;
    sof[11 + i * 3] = 0x11;
    sof[12 + i * 3] = 0;
  }
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.alloc(32, 0x11), Buffer.from([0xff, 0xd9])]);
}

/** 원본 바이트 POST. fetch는 이미지 바이트·Origin을 마음대로 못 넣으므로 raw http를 쓴다. */
function sendRaw(base, { method = 'POST', path: pathname = '/api/photos', headers = {}, body = null } = {}) {
  const url = new URL(base + pathname);
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        agent: false,
        headers: {
          ...(payload ? { 'content-length': payload.length } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(buffer.toString('utf8'));
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, buffer, body: json });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.end(payload);
    else req.end();
  });
}

function dateIn(days) {
  return dayStamp(Date.now() + days * DAY, 'Asia/Seoul');
}

test('D-day — 라벨 계산(오늘·미래·과거·연말 경계)', () => {
  assert.equal(ddayLabel(0), 'D-DAY');
  assert.equal(ddayLabel(51), 'D-51');
  assert.equal(ddayLabel(-3), 'D+3');
  assert.equal(ddayText(0), '오늘');
  assert.equal(ddayText(1), '1일 남음');
  assert.equal(ddayText(-2), '2일 지남');

  // 12월 31일 밤에 본 1월 1일은 D-1 (홈허브 시간대 기준)
  const newYearEve = Date.parse('2026-12-31T14:30:00Z'); // 2026-12-31 23:30 KST
  assert.equal(diffDaysFromToday('2027-01-01', newYearEve, 'Asia/Seoul'), 1);
  assert.equal(dayStamp(newYearEve, 'Asia/Seoul'), '2026-12-31');
});

test('D-day — 추가·수정·삭제와 정렬, 잘못된 값 거부', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const upcoming = await s.post('/api/dday', { title: '푸꾸옥 여행', date: dateIn(51), note: '가족 여행' });
  assert.equal(upcoming.status, 201, JSON.stringify(upcoming.body));
  assert.equal(upcoming.body.ok, true);
  assert.equal(upcoming.body.item.label, 'D-51');
  assert.equal(upcoming.body.item.daysText, '51일 남음');

  const today = await s.post('/api/dday', { title: '규리 생일', date: dateIn(0) });
  assert.equal(today.body.item.label, 'D-DAY');
  assert.equal(today.body.item.isDday, true);

  const past = await s.post('/api/dday', { title: '입사 기념일', date: dateIn(-3) });
  assert.equal(past.body.item.label, 'D+3');

  const list = await s.get('/api/dday');
  assert.equal(list.status, 200);
  // 처음 켠 홈허브에는 기본 D-day(금콩이 만나는 날)가 함께 있다 — 사용자가 넣은 것만 본다.
  const mine = list.body.items.filter((item) => item.title !== '금콩이 만나는 날');
  assert.deepEqual(mine.map((item) => item.label), ['D-DAY', 'D-51', 'D+3']);

  const edited = await s.post(`/api/dday/${upcoming.body.item.id}`, { title: '푸꾸옥 가족 여행', date: dateIn(10) });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.item.title, '푸꾸옥 가족 여행');
  assert.equal(edited.body.item.label, 'D-10');
  assert.equal(edited.body.items.find((item) => item.id === upcoming.body.item.id).label, 'D-10');

  const removed = await s.post(`/api/dday/${today.body.item.id}/delete`);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.ok, true);
  assert.ok(!removed.body.items.some((item) => item.id === today.body.item.id));

  const missing = await s.post('/api/dday/dday_nope/delete');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.ok, false);

  const noTitle = await s.post('/api/dday', { date: dateIn(3) });
  assert.equal(noTitle.status, 400);
  assert.match(noTitle.body.message, /이름/);

  const badDate = await s.post('/api/dday', { title: '잘못된 날짜', date: '2026-02-31' });
  assert.equal(badDate.status, 400);
  assert.match(badDate.body.message, /YYYY-MM-DD/);

  const badEdit = await s.post(`/api/dday/${upcoming.body.item.id}`, { date: '내일' });
  assert.equal(badEdit.status, 400);

  // 상태 파일에도 남고, 서버를 다시 띄워도 그대로다.
  assert.equal(s.app.state.dday.filter((item) => item.title !== '금콩이 만나는 날').length, 2);
});

test('D-day — 서버를 다시 띄워도 목록이 남는다', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = await startTestServer({ dataDir: dir });
  const created = await first.post('/api/dday', { title: '첫 돌', date: dateIn(200) });
  assert.equal(created.status, 201);
  await first.close({ cleanup: false });

  const second = await startTestServer({ dataDir: dir });
  t.after(() => second.close({ cleanup: true }));
  const list = await second.get('/api/dday');
  const mine = list.body.items.filter((item) => item.title !== '금콩이 만나는 날');
  assert.equal(mine.length, 1);
  assert.equal(mine[0].title, '첫 돌');
  assert.equal(mine[0].label, 'D-200');
});

test('오늘 일정 — 날짜별 저장·시각 정렬·수정·삭제', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const evening = await s.post('/api/schedule', { title: '저녁 약속', time: '19:00' });
  assert.equal(evening.status, 201, JSON.stringify(evening.body));
  assert.equal(evening.body.item.date, dateIn(0));

  const morning = await s.post('/api/schedule', { title: '디지털 리뷰 미팅', time: '09:00' });
  assert.equal(morning.status, 201);

  const noTime = await s.post('/api/schedule', { title: '종일 준비' });
  assert.equal(noTime.status, 201);
  assert.equal(noTime.body.item.time, null);

  const tomorrow = await s.post('/api/schedule', { title: '병원', date: dateIn(1), time: '10:30' });
  assert.equal(tomorrow.status, 201);

  const todayList = await s.get('/api/schedule');
  assert.equal(todayList.status, 200);
  assert.equal(todayList.body.date, dateIn(0));
  assert.deepEqual(todayList.body.events.map((event) => event.title), ['디지털 리뷰 미팅', '저녁 약속', '종일 준비']);

  const otherDay = await s.get(`/api/schedule?date=${dateIn(1)}`);
  assert.deepEqual(otherDay.body.events.map((event) => event.title), ['병원']);

  const updated = await s.post(`/api/schedule/${evening.body.item.id}`, { time: '08:30', title: '아침 약속' });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.item.time, '08:30');
  assert.deepEqual(updated.body.events.map((event) => event.title), ['아침 약속', '디지털 리뷰 미팅', '종일 준비']);

  const removed = await s.post(`/api/schedule/${morning.body.item.id}/delete`);
  assert.equal(removed.status, 200);
  assert.ok(!removed.body.events.some((event) => event.id === morning.body.item.id));

  const badTime = await s.post('/api/schedule', { title: '잘못된 시각', time: '25:00' });
  assert.equal(badTime.status, 400);
  assert.match(badTime.body.message, /HH:MM/);

  const noTitle = await s.post('/api/schedule', { time: '11:00' });
  assert.equal(noTitle.status, 400);

  const missing = await s.post('/api/schedule/evt_nope/delete');
  assert.equal(missing.status, 404);
});

test('디지털 액자 — 사진 업로드·조회·숨김·삭제', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const upload = await sendRaw(s.base, {
    headers: { 'content-type': 'image/png' },
    body: TINY_PNG,
    path: '/api/photos?name=%EC%95%84%EA%B8%B0',
  });
  assert.equal(upload.status, 201, upload.buffer.toString('utf8'));
  assert.equal(upload.body.ok, true);
  const photo = upload.body.photo;
  assert.equal(photo.mime, 'image/png');
  assert.equal(photo.name, '아기');
  assert.equal(photo.width, 1);
  assert.equal(photo.height, 1);
  assert.equal(photo.visible, true);
  assert.match(photo.src, /^\/api\/photos\/[A-Za-z0-9_-]+\/file$/);

  // 파일은 data/frame-photos/ 에만 생기고, 이름은 서버가 만든다(경로 순회 불가).
  const frameDir = path.join(s.dataDir, 'frame-photos');
  const files = fs.readdirSync(frameDir);
  assert.equal(files.length, 1);
  assert.equal(files[0], `${photo.id}.png`);

  const list = await s.get('/api/photos');
  assert.equal(list.status, 200);
  assert.equal(list.body.photos.length, 1);
  assert.equal(list.body.slideshow.count, 1);

  const file = await sendRaw(s.base, { method: 'GET', path: photo.src });
  assert.equal(file.status, 200);
  assert.equal(file.headers['content-type'], 'image/png');
  assert.deepEqual(file.buffer, TINY_PNG);

  // 두 번째 사진(JPEG) — 크기를 읽어 액자 비율을 잡는다.
  const jpeg = await sendRaw(s.base, { headers: { 'content-type': 'image/jpeg' }, body: fakeJpeg() });
  assert.equal(jpeg.status, 201, jpeg.buffer.toString('utf8'));
  assert.equal(jpeg.body.photo.mime, 'image/jpeg');
  assert.equal(jpeg.body.photo.width, 512);
  assert.equal(jpeg.body.photo.height, 256);

  // 숨기면 슬라이드쇼에서 빠진다.
  const hidden = await s.post(`/api/photos/${photo.id}`, { visible: false });
  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.photo.visible, false);
  const afterHide = await s.get('/api/photos');
  assert.equal(afterHide.body.slideshow.count, 1);
  assert.equal(afterHide.body.photos.find((item) => item.id === photo.id).visible, false);

  // 지우면 파일도 같이 사라지고 조회는 404.
  const removed = await s.post(`/api/photos/${photo.id}/delete`);
  assert.equal(removed.status, 200);
  assert.ok(!fs.existsSync(path.join(frameDir, `${photo.id}.png`)));
  const gone = await sendRaw(s.base, { method: 'GET', path: photo.src });
  assert.equal(gone.status, 404);
  const missing = await s.post('/api/photos/p_nope/delete');
  assert.equal(missing.status, 404);
});

test('디지털 액자 — 사진이 아니거나 너무 크면 받지 않는다', async (t) => {
  const s = await startTestServer({ env: { HOMEHUB_PHOTO_MAX_KB: '4' } });
  t.after(() => s.close());

  const text = await sendRaw(s.base, { headers: { 'content-type': 'text/plain' }, body: 'hello' });
  assert.equal(text.status, 415);

  const multipart = await sendRaw(s.base, {
    headers: { 'content-type': 'multipart/form-data; boundary=x' },
    body: 'x',
  });
  assert.equal(multipart.status, 415);

  // Content-Type만 image/png이고 내용은 사진이 아닌 경우
  const fake = await sendRaw(s.base, { headers: { 'content-type': 'image/png' }, body: Buffer.from('not a photo at all') });
  assert.equal(fake.status, 415);
  assert.match(fake.body.message, /JPG/);

  const empty = await sendRaw(s.base, { headers: { 'content-type': 'image/png' }, body: null });
  assert.equal(empty.status, 400);

  // 4KB 한도를 넘는 사진은 413 (연결 리셋 없이 JSON)
  const huge = Buffer.concat([TINY_PNG, Buffer.alloc(8 * 1024, 0x41)]);
  const tooBig = await sendRaw(s.base, { headers: { 'content-type': 'image/png' }, body: huge });
  assert.equal(tooBig.status, 413, tooBig.buffer.toString('utf8'));
  assert.match(tooBig.body.message, /너무 커요/);

  const health = await s.get('/api/health');
  assert.equal(health.body.ok, true);
});

test('디지털 액자 — 교차 출처 업로드·경로 순회 차단', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  const crossSite = await sendRaw(s.base, {
    headers: { 'content-type': 'image/png', 'sec-fetch-site': 'cross-site' },
    body: TINY_PNG,
  });
  assert.equal(crossSite.status, 403);

  const evilOrigin = await sendRaw(s.base, {
    headers: { 'content-type': 'image/png', origin: 'https://evil.example', 'sec-fetch-site': 'same-site' },
    body: TINY_PNG,
  });
  assert.equal(evilOrigin.status, 403);

  const sameOrigin = await sendRaw(s.base, {
    headers: { 'content-type': 'image/png', origin: s.base, 'sec-fetch-site': 'same-origin' },
    body: TINY_PNG,
  });
  assert.equal(sameOrigin.status, 201, sameOrigin.buffer.toString('utf8'));

  for (const attack of [
    '/api/photos/..%2F..%2Fstate.json/file',
    '/api/photos/%2e%2e%2fstate/file',
    '/api/photos/..%2Fstate/file',
    '/api/photos/state/file',
  ]) {
    const res = await sendRaw(s.base, { method: 'GET', path: attack });
    assert.equal(res.status, 404, attack);
  }

  // 상태 파일·서버 코드는 여전히 정적으로 노출되지 않는다.
  for (const pathname of ['/data/state.json', '/data/frame/x.png', '/lib/photos.mjs']) {
    const res = await sendRaw(s.base, { method: 'GET', path: pathname });
    assert.equal(res.status, 404, pathname);
  }
});

test('GET /api/standby · /api/status — 대기 화면 요약을 함께 준다', async (t) => {
  const s = await startTestServer();
  t.after(() => s.close());

  await s.post('/api/dday', { title: '푸꾸옥 여행', date: dateIn(51) });
  await s.post('/api/schedule', { title: '저녁 약속', time: '19:00' });
  const upload = await sendRaw(s.base, { headers: { 'content-type': 'image/png' }, body: TINY_PNG });
  assert.equal(upload.status, 201);

  const standby = await s.get('/api/standby');
  assert.equal(standby.status, 200);
  assert.equal(standby.body.ok, true);
  assert.equal(standby.body.date, dateIn(0));
  assert.equal(standby.body.dday[0].label, 'D-51');
  assert.equal(standby.body.schedule.events[0].title, '저녁 약속');
  assert.equal(standby.body.photos.length, 1);
  assert.equal(standby.body.slideshow.intervalSec, 12);
  assert.equal(standby.body.slideshow.count, 1);

  const status = await s.get('/api/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.standby.date, dateIn(0));
  assert.equal(status.body.standby.dday.filter((item) => item.title !== '금콩이 만나는 날').length, 1);
  assert.equal(status.body.standby.schedule.events.length, 1);
  assert.equal(status.body.standby.photos.length, 1);
  // 상태 응답에는 사진 바이트가 실리지 않는다.
  assert.equal(status.body.standby.photos[0].bytes > 0, true);
  assert.equal(status.body.standby.photos[0].buffer, undefined);
  assert.equal(status.body.timers.length, 5);
});
