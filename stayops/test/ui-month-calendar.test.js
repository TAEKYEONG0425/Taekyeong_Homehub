// 접이식 월간달력 + 미배정 배정 팝업 — 회귀 방지 테스트. Run: npm test
//
// 태경님 요청(2026-12-14):
//  ① "해밀에 예약관리창 주간달력 위에 접은 상태로 월간달력도 넣어두자.
//     월간달력에서 해당일을 누르면 아래 주간달력에서 그 주차의 그날짜로 가게 해줘"
//  ② "미배정이 있는 경우 아래 미배정 건수 옆에 버튼을 만들고, 버튼을 누르면 팝업창이 떠서
//     거기서 미배정을 일간 캘린더처럼 드롭다운을 넣어 배정해 줄 수 있게 하자"
//
// 화면을 띄우지 않고 마크업·CSS·스크립트 규칙을 고정한다(390·344·673px 실제 눌러 보기로 확인했다).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');

// 선택자 하나의 선언부 — 줄 맨 앞에서 시작하는 규칙만(미디어 블록 안은 건너뛴다), 마지막 규칙이 이긴다
function rule(sel) {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?:^|\\n)' + esc + '\\{([^}]*)\\}', 'g');
  let m, last = null;
  while ((m = re.exec(css))) last = m[1];
  return last || '';
}
// 같은 폭의 미디어 블록이 여러 군데에 흩어져 있다 — 전부 이어 붙여 본다
function mediaBlock(maxWidth) {
  const key = `@media (max-width:${maxWidth}px)`;
  let out = '', from = 0, found = false;
  for (;;) {
    const start = css.indexOf(key, from);
    if (start < 0) break;
    found = true;
    let i = css.indexOf('{', start), depth = 0, end = -1;
    for (let j = i; j < css.length; j++) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    out += css.slice(i, end) + '\n';
    from = end + 1;
  }
  assert.ok(found, `${key} 블록이 없다`);
  return out;
}
function section(from, to) {
  const a = html.indexOf(from), b = html.indexOf(to, a + 1);
  assert.ok(a >= 0 && b > a, `${from} ~ ${to} 구간을 찾지 못함`);
  return html.slice(a, b);
}
function fnBody(name) {
  const at = app.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} 함수가 없다`);
  let i = app.indexOf('{', at), depth = 0;
  for (let j = i; j < app.length; j++) {
    if (app[j] === '{') depth++;
    else if (app[j] === '}') { depth--; if (depth === 0) return app.slice(i, j + 1); }
  }
  return '';
}

// ---- ① 접이식 월간달력 ------------------------------------------------------
test('월간달력 토글 바는 주간 달력(날짜 스트립) 바로 위의 버튼이고, 격자는 기본 접힘(hidden)', () => {
  // 바 → 격자 → 날짜 스트립(#calendar) 순서: 월간달력이 주간달력 위에 있다
  const iBar = html.indexOf('id="calMonthBar"');
  const iPanel = html.indexOf('id="monthCalPanel"');
  const iCal = html.indexOf('id="calendar"');
  assert.ok(iBar > 0, '월간달력 토글 바가 없다');
  assert.ok(iBar < iPanel && iPanel < iCal, '월간달력은 주간 달력 위에 있어야 한다');
  const bar = section('id="calMonthBar"', '<div id="monthCalPanel"');
  assert.match(html, /<button id="calMonthBar"/, '토글 바는 키보드·터치로 누를 수 있는 button 이어야 한다');
  assert.match(bar, /aria-expanded="false"/, '기본은 접힘');
  assert.match(bar, /aria-controls="monthCalPanel"/);
  assert.match(bar, /id="calWeekRange"/, '주간 범위 표기는 월간달력 펼침 때 숨기려고 같은 바 안에 둔다');
  const panel = section('id="monthCalPanel"', '<div class="weekstrip"');
  assert.match(panel, /class="monthcal" hidden/, '기본은 접힌 상태(격자를 그리지 않는다)');
  assert.match(panel, /id="monthCalPrev"[\s\S]*id="monthCalTitle"[\s\S]*id="monthCalNext"/, '이전·다음 달 이동');
  assert.match(panel, /id="monthCalGrid"/);
  // 일~토 (주간 달력과 같은 일요일 시작)
  assert.match(panel, /<span>일<\/span><span>월<\/span><span>화<\/span><span>수<\/span><span>목<\/span><span>금<\/span><span>토<\/span>/);
  // 오늘·보고 있는 날짜·이번 주간을 무엇으로 구분하는지 범례
  assert.match(panel, /보고 있는 날짜/);
  assert.match(panel, /오늘/);
  assert.match(panel, /이번 주간/);
});

test('월간 격자는 7칸 고정(넘침 없음) — 폭이 모자라면 칸이 같이 줄어든다', () => {
  assert.match(rule('.mc-grid'), /grid-template-columns:repeat\(7,minmax\(0,1fr\)\)/);
  assert.match(rule('.mc-week'), /grid-template-columns:repeat\(7,minmax\(0,1fr\)\)/);
  assert.match(rule('.monthcal'), /min-width:0/);
  assert.match(rule('.monthcal'), /overflow:hidden/);
  assert.match(rule('.monthcal[hidden]'), /display:none/, 'hidden 속성이 display:flex 같은 규칙에 먹히지 않게');
  assert.match(rule('.mc-day'), /min-height:(3|4)\dpx/);
  assert.match(rule('.mc-day'), /min-width:0/);
  // 좁은 폰(≤480px)에서 여백·글씨만 줄인다
  const mob = mediaBlock(480);
  assert.match(mob, /\.mc-day\{min-height:3\dpx/);
  assert.match(mob, /\.mc-(grid|week),\s*\.mc-(week|grid)\{gap:2px\}/);
});

test('월간달력은 기본 접힘이고, 날짜를 누르면 주간 달력 그 날짜로 이동한 뒤 다시 접힌다', () => {
  assert.match(app, /var monthCalOpen = false;/);
  const open = fnBody('setMonthCalOpen');
  assert.match(open, /panel\.hidden = !monthCalOpen/);
  assert.match(open, /monthCalMonth = monthOfDay\(baseDate \|\| todayStr/, '펼칠 때는 보고 있는 날짜의 달부터');
  assert.match(open, /renderMonthCal\(\)/);
  const pick = fnBody('pickMonthDay');
  assert.match(pick, /setBaseDate\(day\)/, '누른 날짜가 기준일(주간 달력 가운데)로 간다');
  assert.match(pick, /centerSelectedDay\(\)/, '그 날짜가 스트립 가운데로 스크롤된다');
  assert.match(pick, /setMonthCalOpen\(false\)/, '고른 뒤 격자는 다시 접힌다');
  assert.match(pick, /scrollSelecting = true/, '이동 중 스트립 감시가 다른 날로 바꾸지 않게');
});

test('월간 격자는 오늘·보고 있는 날짜·이번 주간을 구분하고, 그 날 예약 건수를 보여 준다', () => {
  const render = fnBody('renderMonthCal');
  assert.match(render, /cls\.push\('today'\)/);
  assert.match(render, /cls\.push\('sel'\)/);
  assert.match(render, /day >= weekFrom && day <= weekTo\) cls\.push\('inweek'\)/, '주간 달력이 보는 7일(선택일 -3~+3)');
  assert.match(render, /data-day="\$\{day\}"/);
  assert.match(render, /aria-label=/);
  assert.match(render, /monthDayCount\(day\)/);
  // 격자 배경이 예약 건수에 끌려 늘어나지 않게 — 칸은 7칸 그리드 안에서만
  assert.match(css, /\.mc-day\.inweek\{background:#f8f0db/);
  assert.match(css, /\.mc-day\.sel\{background:linear-gradient\(180deg,#fdf0cf,#f8e6b8\)/);
  assert.match(css, /\.mc-day\.today\{box-shadow:inset 0 0 0 1\.5px var\(--gold\)\}/);
});

test('펼친 동안 월 바는 격자와 같은 달을 가리키고, 주간 범위 표기는 숨긴다', () => {
  const bar = fnBody('updateMonthBar');
  assert.match(bar, /if \(monthCalOpen\) \{/);
  assert.match(bar, /monthTitle\(monthCalMonth \|\| monthOfDay/);
  assert.match(bar, /range\.textContent = ''/);
  assert.match(bar, /bar\.title = '월간 달력 접기'/);
  // 펼친 채로 예약·날짜가 바뀌면 격자도 다시 그린다
  assert.match(app, /if \(monthCalOpen\) renderMonthCal\(\);/, 'loadAll·날짜 변경 뒤 격자 갱신');
});

test('정적 자산 캐시 버스팅을 올렸다 (app.js·style.css 같은 버전)', () => {
  const vCss = (html.match(/style\.css\?v=([0-9a-z]+)/) || [])[1];
  const vApp = (html.match(/app\.js\?v=([0-9a-z]+)/) || [])[1];
  assert.ok(vCss && vApp, 'v= 값이 없다');
  assert.equal(vCss, vApp, '스타일과 스크립트 버전이 어긋난다');
  assert.ok(vCss >= '20261214', `이번 변경(2026-12-14)보다 오래된 버전이다: ${vCss}`);
});

// ---- ② 미배정 배정 팝업 -----------------------------------------------------
test('미배정 건수 옆에 [배정] 버튼 — 1건 이상일 때만 보인다', () => {
  const head = section('class="un-block"', 'id="unassignedList"');
  const iCnt = head.indexOf('id="unassignedCount"');
  const iBtn = head.indexOf('id="unAssignOpenBtn"');
  assert.ok(iCnt > 0 && iBtn > iCnt, '미배정 건수 바로 뒤에 [배정] 버튼');
  assert.match(head, /id="unAssignOpenBtn"[^>]*hidden/, '기본은 숨김(0건)');
  assert.match(head, />배정</, '버튼 글씨는 [배정]');
  const sync = fnBody('syncUnAssignButton');
  assert.match(sync, /btn\.hidden = n === 0/, '0건이면 숨긴다');
  assert.match(app, /function renderUnassigned\(\) \{\n[\s\S]{0,300}syncUnAssignButton\(\)/, '목록을 그릴 때마다 버튼 상태를 맞춘다');
  assert.match(rule('.un-assign-btn[hidden]'), /display:none/, 'hidden 이 display 규칙에 먹히지 않게');
});

test('팝업: 미배정마다 빈 호실 드롭다운 + [배정] — 오늘 일정(assign-options)과 같은 규칙', () => {
  const modal = section('id="unAssignModal"', 'id="manualLoginModal"');
  assert.match(modal, /id="unAssignList"/);
  assert.match(modal, /id="unAssignMsg"/);
  assert.match(modal, /id="unAssignClose"/);
  const row = fnBody('unAssignRowHtml');
  assert.match(row, /AssignOptions\.roomChoices\(\{ booking: u, rooms, bookings \}\)/);
  assert.match(row, /AssignOptions\.selectOptionsHtml\(info, \{ typeLabel \}\)/);
  assert.match(row, /class="ua-sel"/);
  assert.match(row, /data-ua-go=/);
  assert.match(row, /빈 방 \$\{free\}실 — 호실 선택/);
  // 배정은 카드판·오늘 일정과 같은 API — 사용 중인 방은 겹쳐 배정
  const go = fnBody('unAssignGo');
  assert.match(go, /assignRoom\(id, roomId, \{ stack: state === 'busy' \}\)/);
  assert.match(go, /renderUnAssignModal\(\)/, '배정 뒤 남은 미배정만 다시 그린다');
  assert.match(go, /syncUnAssignButton\(\)/);
  assert.match(go, /미배정이 모두 배정됐습니다/);
  assert.match(app, /initUnAssignModal\(\);/, '버튼·닫기·드롭다운 배선');
});

test('팝업도 좁은 폰에서 가로로 넘치지 않는다 (드롭다운 min-width:0)', () => {
  assert.match(rule('.ua-sel'), /min-width:0/);
  assert.match(rule('.ua-sel'), /max-width:100%/);
  assert.match(rule('.ua-pick'), /min-width:0/);
  assert.match(rule('.ua-box'), /max-width:min\(520px,100%\)/);
  assert.match(rule('.ua-row'), /min-width:0/);
  const mob = mediaBlock(480);
  assert.match(mob, /\.ua-sel\{font-size:12px/);
  assert.match(mob, /\.ua-go\{padding:6px 10px/);
});
