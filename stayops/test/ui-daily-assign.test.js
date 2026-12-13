// [오늘 일정] 미배정 카드 → 바로 호실 배정: 화면 연결(UI) 테스트. Run: npm test
//
// 태경님 요청(2026-12-13, 금콩 경유):
//   "'오늘 일정'에 미배정 예약이 있으면 그 카드를 누르면 바로 빈 방을 골라
//    배정할 수 있는 드롭다운이 나오게 해 줘. 이미 방이 있는 카드는 그대로 두고."
//
// 화면이 실제로 이렇게 붙어 있는지 본다.
//  1) assign-options.js를 daily-view 다음·app.js 앞에서 불러온다 + 캐시 버스트
//  2) 미배정 카드에만 [호실 배정] 버튼·드롭다운(기본 hidden)이 붙는다
//  3) 드롭다운은 빈 방 먼저(assign-options.js 순서 그대로) + 사용 중은 '사용 중(이름)' 표시
//  4) [배정 확정]은 기존 배정 API(assignRoom → POST /api/bookings/:id/assign-room)를 그대로 쓴다
//     — 사용 중인 방은 겹쳐 배정(stack), 나머지는 일반 배정
//  5) 배정 안내는 오늘 일정 자리(#dailyMsg)에도 보인다
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
const options = fs.readFileSync(path.join(PUBLIC, 'assign-options.js'), 'utf8');

test('assign-options.js 를 daily-view.js 다음·app.js 앞에서 불러온다 (캐시 버스트 포함)', () => {
  const tag = /<script src="assign-options\.js\?v=(\d{8}[a-z])"><\/script>/.exec(html);
  assert.ok(tag, 'assign-options.js script 태그가 없습니다');
  assert.ok(tag[1] >= '20261213e', `캐시 버스트가 이 기능 이전 버전입니다: ${tag[1]}`);
  const daily = html.indexOf('src="daily-view.js');
  const opts = html.indexOf('src="assign-options.js');
  const main = html.indexOf('src="app.js');
  assert.ok(daily > 0 && daily < opts, 'daily-view.js 다음에 불러와야 합니다');
  assert.ok(opts < main, 'app.js 보다 먼저 불러와야 합니다 (app.js가 StayOpsAssignOptions를 쓴다)');
  // app.js·style.css 도 이번 변경으로 캐시를 올린다
  assert.ok(/src="app\.js\?v=(\d{8}[a-z])"/.exec(html)[1] >= '20261213e');
  assert.ok(/style\.css\?v=(\d{8}[a-z])/.exec(html)[1] >= '20261213e');
});

test('오늘 일정 안에 배정 안내 줄(#dailyMsg)이 있다', () => {
  const body = html.slice(html.indexOf('id="dailyBody"'), html.indexOf('id="dailyBody"') + 1600);
  assert.match(body, /id="dailyList"/);
  assert.match(body, /id="dailyMsg"[^>]*role="status"/);
  assert.match(body, /id="dailyMsg"[^>]*style="display:none"/);
});

test('미배정 카드에만 [호실 배정] 버튼·드롭다운이 붙고 기본은 접힘', () => {
  // 미배정 행만 u를 찾아 버튼·패널을 붙인다
  assert.match(app, /const u = r\.kind === 'unassigned' \? unassigned\.find\(x => x\.id === r\.id\) : null;/);
  assert.match(app, /data-assign-open="\$\{escHtml\(r\.id\)\}"/);
  assert.match(app, /id="dvAssign-\$\{id\}" data-assign-for="\$\{id\}"\$\{open \? '' : ' hidden'\}/);
  // 카드 판(article) 자체도 미배정·펼침일 때만 클래스를 얻는다 — 배정된 카드 레이아웃은 그대로
  assert.match(app, /\$\{u \? ' assignable' : ''\}\$\{open \? ' open' : ''\}/);
  // 접힌 패널은 hidden 이라 오늘 일정 높이를 밀지 않는다
  assert.match(css, /\.dv-assign\[hidden\]\{display:none\}/);
});

test('드롭다운은 빈 방 먼저 + 사용 중/1박 이동 구분 (assign-options.js 계산)', () => {
  assert.match(app, /const AssignOptions = \(typeof window !== 'undefined' && window\.StayOpsAssignOptions\) \|\| null;/);
  assert.match(app, /AssignOptions\.roomChoices\(\{ booking: u, rooms, bookings \}\)/);
  // optgroup 구성·"사용 중(이름)"·"1박 손님 이동" 표기는 assign-options.js 한 곳에서 만든다
  assert.match(app, /AssignOptions\.selectOptionsHtml\(info, \{ typeLabel \}\)/);
  assert.match(options, /function optionText\(item, typeName\)/);
  assert.match(options, /· 사용 중\(\$\{who\}\)/);
  assert.match(options, /· 1박 손님 이동/);
  assert.match(options, /\{ key: 'free', label: '빈 방' \}/);
  assert.match(options, /\{ key: 'chain', label: '1박 손님 이동 후 배정' \}/);
  assert.match(options, /\{ key: 'busy', label: '사용 중 · 겹쳐 배정' \}/);
  // 후보가 없으면 빈 목록이 아니라 안내 문구
  assert.match(app, /배정할 수 있는 호실이 없습니다\./);
});

test('[배정 확정]은 기존 배정 API 그대로 — 사용 중인 방만 겹쳐 배정(stack)', () => {
  assert.match(app, /function confirmDailyAssign\(id\)/);
  assert.match(app, /const state = opt \? opt\.dataset\.state : '';/);
  assert.match(app, /return assignRoom\(id, roomId, \{ stack: state === 'busy' \}\);/);
  // assignRoom 은 호실 카드판과 같은 API 를 쓴다
  assert.match(app, /'\/api\/bookings\/' \+ id \+ '\/assign-room'/);
  // 호실을 안 고르고 누르면 안내만 — 서버로 보내지 않는다
  assert.match(app, /배정할 호실을 먼저 선택해 주세요\./);
});

test('미배정 카드를 누르면 펼쳐지고, 배정된 카드는 예전처럼 아무 동작도 하지 않는다', () => {
  // 목록을 다시 그려도 살아 있게 #dailyList 한 곳에서 위임
  assert.match(app, /function initDailyAssign\(\)/);
  assert.match(app, /list\.dataset\.assignBound/);
  assert.match(app, /list\.addEventListener\('click'/);
  // 미배정 카드(assignable)만 토글 — 호실이 있는 카드는 그대로
  assert.match(app, /const row = e\.target\.closest\('\.dv-row\.assignable'\);/);
  assert.match(app, /setDailyAssignOpen\(dailyAssignOpenId === id \? null : id\)/);
  // 드롭다운 안 클릭(호실 선택)으로 접히지 않는다
  assert.match(app, /if \(e\.target\.closest\('\.dv-assign'\)\) return;/);
  // 목록을 다시 그린 뒤에도 펼침 상태 유지 / 카드가 사라지면(배정됨) 자동으로 닫힘
  assert.match(app, /if \(dailyAssignOpenId && !schedule\.rows\.some\(r => r\.id === dailyAssignOpenId && r\.kind === 'unassigned'\)\) dailyAssignOpenId = null;/);
});

test('배정 안내가 오늘 일정 자리에서도 보인다 (#dailyMsg)', () => {
  assert.match(app, /const dm = \$\('#dailyMsg'\);/);
  assert.match(app, /dm\.classList\.toggle\('err', !!isErr\)/);
});

test('버튼·드롭다운 스타일 — 한 손으로 누르기 좋은 크기', () => {
  const block = css.slice(css.indexOf('.dv-row.unassigned.assignable'), css.indexOf('.dv-msg.err'));
  assert.match(block, /\.dv-assign-btn\{/);
  assert.match(block, /font-size:10\.5px;font-weight:900/);
  assert.match(block, /\.dv-assign-select\{[\s\S]{0,220}font-size:12px/);
  assert.match(block, /\.dv-assign-go\.ready\{background:#1f7a4d/);
  assert.match(css, /\.dv-msg\{[^}]*border-radius:9px/);
});
