// 일간 일정(오늘 일정) UI + 4개 서브 탭 구성 검사 — Node 내장만 사용. Run: npm test
//  - [오늘 일정 보기 · N건]은 **주간 달력 카드 하단(날짜 스트립 바로 아래)** 접이식 바다
//    (태경님 2026-12-12 정정: 메모 아래가 아니라 달력 바로 아래, 기본은 접힘)
//  - 기본은 접힘, 누르면 선택한 날짜의 원문 제목이 잘리지 않고 전체 펼쳐진다
//  - 날짜를 바꾸면 바의 건수·일정도 그 날로 연동된다
//  - 가운데 고정 프레임 + 스냅 스크롤, 월 바 옆 주간 범위(12.08 ~ 12.14)
//  - 헤밀 앱 하단 [설정]과 겹치던 웹 서브 탭 '설정'은 4개 탭에서 빠졌다(2026-12-12 #39216)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');

test('[이번주] 옆에서 [오늘 일정] 버튼이 빠졌다 (주간 달력 머리글은 이번주·▾만)', () => {
  assert.equal(html.indexOf('id="weekDailyBtn"'), -1, '오늘 일정 버튼이 아직 주간 달력 머리글에 있음');
  assert.equal(html.indexOf('week-daily'), -1, 'week-daily 스타일/클래스가 남아 있음');
  const today = html.indexOf('id="weekTodayBtn"');
  const toggle = html.indexOf('id="weekToggle"');
  assert.ok(today > 0 && toggle > today, '이번주 다음에 달력 펼침 버튼이 있어야 함');
  const between = html.slice(today, toggle);
  assert.ok((between.match(/<button/g) || []).length <= 1, '이번주와 ▾ 사이에 다른 버튼이 끼어 있음');
});

test('일간 패널은 주간 달력 카드 하단(날짜 스트립 바로 아래)에 있고 기본은 접힘', () => {
  const weekStart = html.indexOf('id="weekCard"');
  const boardStart = html.indexOf('id="roomBoard"');
  const week = html.slice(weekStart, boardStart);
  assert.ok(weekStart > 0, '주간 달력 카드 없음');
  assert.match(week, /id="dailyView"/, '일간 패널이 주간 달력 카드 안에 있어야 함');
  // 날짜 스트립(#calendar) 바로 아래
  assert.ok(week.indexOf('id="calendar"') < week.indexOf('id="dailyView"'), '날짜 스트립 아래에 있어야 함');
  // 메모 카드 아래(예전 자리)에는 없다
  const afterMemo = html.slice(html.indexOf('id="memoCard"'));
  assert.doesNotMatch(afterMemo, /id="dailyView"/, '메모 아래에 일간 패널이 남아 있음');
  // 접이식 바: 기본은 접힘(aria-expanded=false, body hidden)
  assert.match(html, /id="dailyToggle"[^>]*aria-expanded="false"/);
  assert.match(html, /id="dailyBody"[^>]*hidden/);
  assert.match(html, /id="dailyToggle"[\s\S]{0,400}오늘 일정 보기/);
  assert.match(html, /id="dailyCount"[^>]*>· 0건</);
  assert.match(html, /id="dailyList"/);
  assert.match(html, /id="dailySummary"/);
  assert.match(html, /id="dailyTodayBtn"/);
});

test('가운데 고정 선택 프레임 + 스냅 스크롤 주간 달력', () => {
  // 고정 프레임: 가로 정중앙, 클릭은 통과(pointer-events:none)
  assert.match(html, /class="wcal-frame"/);
  const frame = css.slice(css.indexOf('.wcal-frame{'), css.indexOf('.wcal-frame{') + 420);
  assert.match(frame, /left:50%/);
  assert.match(frame, /transform:translateX\(-50%\)/);
  assert.match(frame, /pointer-events:none/);
  assert.match(frame, /border:2px solid var\(--gold\)/);
  // 날짜 스트립은 가로 스냅 스크롤 + 첫날·마지막 날 중앙 정렬용 양쪽 패딩
  assert.match(css, /\.weekcal\{[^}]*scroll-snap-type:x mandatory/);
  assert.match(css, /\.wday\{scroll-snap-align:center\}/);
  assert.match(css, /\.weekgrid\{[^}]*padding-inline:calc\(50% - var\(--wcal-cell,84px\) \/ 2\)/);
  // 스크롤이 멈추면 가운데 들어온 날짜가 선택된다
  assert.match(app, /function dayAtStripCenter\(/);
  assert.match(app, /function selectDayAtStripCenter\(/);
  assert.match(app, /calSnapTimer = setTimeout\(\(\) => \{ calSnapTimer = 0; selectDayAtStripCenter\(\); \}, 140\)/);
  // 탭하면 그 칸이 가운데로 부드럽게 굴러가며 선택된다
  assert.match(app, /centerSelectedDay\(true\)/);
});

test('월 바 오른쪽에 주간 범위 (MM.DD ~ MM.DD) — 스크롤과 함께 하루씩 움직인다', () => {
  assert.match(html, /id="calMonthBar"[\s\S]{0,200}id="calWeekRange"/);
  const fn = app.slice(app.indexOf('function updateMonthBar('), app.indexOf('function updateMonthBar(') + 1400);
  assert.match(fn, /const center = dayAtStripCenter\(\) \|\| baseDate/);
  assert.match(fn, /mdDot\(addDays\(center, -3\)\)/);
  assert.match(fn, /\(\$\{mdDot\(addDays\(center, -3\)\)\} ~ \$\{mdDot\(addDays\(center, 3\)\)\}\)/);
  assert.match(app, /function mdDot\(day\)/);
  assert.match(css, /\.cal-weekrange\{/);
  // 스크롤할 때마다(rAF) 월 바를 다시 계산한다
  assert.match(app, /requestAnimationFrame\(\(\) => \{ monthBarRaf = 0; updateMonthBar\(\); \}\)/);
});

test('주간 달력 머리의 보조 문구·군더더기 요약을 없앴다', () => {
  assert.doesNotMatch(html, /좌우로 끝없이 넘기기/);
  assert.doesNotMatch(html, /좌우 스크롤/);
  assert.doesNotMatch(html, /id="summary"/, '예약·객실 요약 줄은 없앤다');
  assert.doesNotMatch(html, /id="unassignedDay"/, '미배정 줄의 기준일 문구는 없앤다');
  assert.doesNotMatch(app, /기준일 \$\{baseDate\} ~/, '기준일 요약 문구가 남아 있음');
});

test('스크립트 로드 순서: business-day → board-meta → room-card → daily-view → app', () => {
  const i = (f) => html.indexOf(f);
  assert.ok(i('business-day.js') > 0, 'business-day.js 없음');
  assert.ok(i('board-meta.js') > i('business-day.js'));
  assert.ok(i('room-card.js') > i('board-meta.js'));
  assert.ok(i('daily-view.js') > i('room-card.js'));
  assert.ok(i('app.js') > i('daily-view.js'));
  assert.ok(i('rules-view.js') > 0 && i('rules-view.js') < i('app.js'));
});

test('일간 패널 제목은 자르지 않고 줄바꿈한다 (nowrap·ellipsis 없음)', () => {
  const rule = css.slice(css.indexOf('.dv-row .dv-title{'), css.indexOf('.dv-row .dv-title{') + 400);
  assert.match(rule, /word-break:break-word/);
  assert.match(rule, /overflow-wrap:anywhere/);
  assert.doesNotMatch(rule, /text-overflow:ellipsis/);
  assert.doesNotMatch(rule, /white-space:nowrap/);
  // 주간 달력 칸은 그대로 말줄임(좁은 칸) — 일간 패널만 전체 보기
  assert.match(css, /\.wchip\{[^}]*white-space:nowrap/);
});

test('접이식 바 핸들러: 열기/접기·날짜 연동·건수 표시·오늘 보기', () => {
  assert.match(app, /#dailyToggle'\)\.onclick/);
  assert.match(app, /setDailyOpen\(!dailyOpen\)/);
  assert.match(app, /function renderDailyView\(/);
  assert.match(app, /DailyView\.buildSchedule\(/);
  // 건수는 접힌 상태에서도 계산해 바에 보여 준다
  assert.match(app, /dailyButtonLabel\(schedule\.summary\)/);
  assert.match(app, /\.textContent = '· ' \+ total \+ '건'/);
  // 날짜를 바꾸면 아래 바의 건수와 펼친 목록도 그 날로 바뀐다
  const fn = app.slice(app.indexOf('function setBaseDate('), app.indexOf('function setBaseDate(') + 500);
  assert.match(fn, /renderDailyView\(\)/);
  // 오늘 보기 pill
  assert.match(app, /#dailyTodayBtn/);
});

test('웹 서브 탭은 4개만 — 중복 설정 탭이 빠졌다', () => {
  const nav = html.slice(html.indexOf('id="subNav"'), html.indexOf('</nav>'));
  const tabs = [...nav.matchAll(/data-tab="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(tabs, ['calendar', 'pricing', 'competitors', 'work']);
  assert.ok(!tabs.includes('settings'), '설정 탭이 아직 남아 있음');
  assert.doesNotMatch(nav, /설정/);
});

test('모바일 보기 <select>도 4개 선택지 (설정 없음)', () => {
  const sel = html.slice(html.indexOf('id="viewSelect"'), html.indexOf('</select>', html.indexOf('id="viewSelect"')));
  const opts = [...sel.matchAll(/<option value="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(opts, ['calendar', 'pricing', 'competitors', 'work']);
  assert.doesNotMatch(sel, /설정/);
});

test('설정 화면과 저장 API는 남아 있다 (탭에서만 뺀다)', () => {
  assert.match(html, /id="tab-settings"/, '설정 화면 DOM이 사라짐');
  assert.match(html, /id="settingsForm"/);
  assert.match(app, /\/api\/settings/);
  assert.match(app, /\/api\/channels\/credentials/);
});

test('가격 규칙 삭제가 브라우저 확인창(confirm)에 막히지 않는다', () => {
  // 앱 WebView에서 window.confirm()이 false로 끝나 삭제가 조용히 취소되던 문제
  assert.doesNotMatch(app, /[^.\w]confirm\s*\(/, 'window.confirm() 사용');
  assert.match(app, /btn\.dataset\.armed/, '두 번 눌러 확인하는 삭제 확인이 없음');
  assert.match(app, /RulesView\.removeRuleById|rules\.filter\(x => x\.id !== id\)/);
});
