// 일간 일정 UI + 4개 서브 탭 구성 검사 — Node 내장만 사용. Run: npm test
//  - [이번주] 바로 옆에 [오늘 일정] 버튼이 있고, 주간 달력 아래 일간 일정 패널이 있다
//  - 패널의 제목 줄은 말줄임이 없고 길게 줄바꿈된다(짤리지 않음)
//  - 헤밀 앱 하단 [설정]과 겹치던 웹 서브 탭 '설정'은 4개 탭에서 빠졌다(2026-12-12 #39216)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');

test('[오늘 일정] 버튼이 [이번주] 바로 옆(다음)에 있다', () => {
  const today = html.indexOf('id="weekTodayBtn"');
  const daily = html.indexOf('id="weekDailyBtn"');
  assert.ok(today > 0, '이번주 버튼 없음');
  assert.ok(daily > today, '오늘 일정 버튼이 이번주 뒤에 없음');
  // 두 버튼 사이에 다른 버튼이 끼어 있지 않다
  const between = html.slice(today, daily);
  assert.ok((between.match(/<button/g) || []).length <= 1, '이번주와 오늘 일정 사이에 다른 버튼이 있음');
  assert.match(html, /id="weekDailyBtn"[^>]*aria-expanded="false"/);
  assert.match(html, /id="weekDailyBtn"[^>]*aria-controls="dailyView"/);
});

test('주간 달력 바로 아래에 일간 일정 패널이 있고 기본은 접혀 있다', () => {
  const cal = html.indexOf('id="calendar"');
  const panel = html.indexOf('id="dailyView"');
  assert.ok(panel > cal, '일간 패널이 주간 달력 뒤에 없음');
  assert.match(html, /<section id="dailyView" class="daily-view" hidden/);
  assert.match(html, /id="dailyList"/);
  assert.match(html, /id="dailyTitle"/);
  assert.match(html, /id="dailySummary"/);
  assert.match(html, /id="dailyTodayBtn"/);
  // 스크립트 로드 순서: board-meta → daily-view → app
  assert.ok(html.indexOf('daily-view.js') > 0 && html.indexOf('daily-view.js') < html.indexOf('app.js'));
  assert.ok(html.indexOf('rules-view.js') > 0 && html.indexOf('rules-view.js') < html.indexOf('app.js'));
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

test('[오늘 일정] 핸들러: 열기/접기·날짜 따라 갱신·오늘 보기', () => {
  assert.match(app, /#weekDailyBtn'\)\.onclick/);
  assert.match(app, /setDailyOpen\(!dailyOpen\)/);
  assert.match(app, /function renderDailyView\(/);
  assert.match(app, /DailyView\.buildSchedule\(/);
  // 날짜를 바꾸면 펼친 패널도 그 날 일정으로 바뀐다
  const fn = app.slice(app.indexOf('function setBaseDate('), app.indexOf('function setBaseDate(') + 500);
  assert.match(fn, /if \(dailyOpen\) renderDailyView\(\)/);
  // 오늘 보기 pill
  assert.match(app, /#dailyTodayBtn/);
});

test('가격 규칙 삭제가 브라우저 확인창(confirm)에 막히지 않는다', () => {
  // 앱 WebView에서 window.confirm()이 false로 끝나 삭제가 조용히 취소되던 문제
  assert.doesNotMatch(app, /[^.\w]confirm\s*\(/, 'window.confirm() 사용');
  assert.match(app, /btn\.dataset\.armed/, '두 번 눌러 확인하는 삭제 확인이 없음');
  assert.match(app, /RulesView\.removeRuleById|rules\.filter\(x => x\.id !== id\)/);
});
