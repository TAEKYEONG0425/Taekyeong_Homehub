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
// 가짜 DOM에 그려 보려고 함수 하나를 그대로 떼어 낸다(매개변수까지 살린다)
function fnExpr(name) {
  const at = app.indexOf(`function ${name}(`);
  const p0 = app.indexOf('(', at);
  const p1 = app.indexOf(')', p0);
  return `function (${app.slice(p0 + 1, p1)}) ` + fnBody(name);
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

// ---- ③ 미배정 있는 날 빨간 동그라미 (태경님 2026-12-14) ----------------------
// "월간 달력에서 미배정 있는 날은 빨간색 동그라미로 표시해주면 좋겠는데"
const vm = require('node:vm');
const UnassignedFilter = require('../public/unassigned-filter.js');

// app.js의 실제 함수(unassignedCountOn·renderMonthCal)를 그대로 떼어 가짜 격자에 그려 본다.
// (정적 검사만으로는 "배정되면 동그라미가 사라지는지"를 확인할 수 없다)
function mountMonthCal(init) {
  const grid = { innerHTML: '', querySelectorAll: () => [] };
  const title = { textContent: '' };
  const ctx = {
    UnassignedFilter,
    unassigned: [],
    bookings: [],
    occupiesOn: () => false,
    monthCalMonth: '2026-12',
    baseDate: '2026-12-14',
    todayStr: '2026-12-14',
    $: sel => (sel === '#monthCalGrid' ? grid : sel === '#monthCalTitle' ? title : null),
    monthOfDay: d => String(d || '').slice(0, 7),
    monthTitle: ym => ym,
    addDays: (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); },
    weekdayOf: d => '일월화수목금토'[new Date(d + 'T00:00:00Z').getUTCDay()],
    escHtml: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    pickMonthDay: () => {},
  };
  Object.assign(ctx, init || {});
  vm.createContext(ctx);
  // fnBody는 { ... }를 돌려준다 → 함수 식으로 만들어 전역에 심는다
  for (const name of ['monthDayCount', 'unassignedCountOn', 'renderMonthCal']) {
    vm.runInContext(`var ${name} = ${fnExpr(name)}`, ctx);
  }
  ctx.renderMonthCal();
  return { ctx, grid, html: () => grid.innerHTML };
}
// 그 날짜 칸의 <button ...> 여는 태그 / 안쪽 마크업
function mcOpen(html, day) {
  return (html.match(new RegExp('<button [^>]*data-day="' + day + '"[^>]*>')) || [''])[0];
}
function mcInner(html, day) {
  const m = html.match(new RegExp('<button [^>]*data-day="' + day + '"[^>]*>([\\s\\S]*?)</button>'));
  return m ? m[1] : '';
}
function hasUn(html, day) {
  return /\bun\b/.test((mcOpen(html, day).match(/class="([^"]*)"/) || [])[1] || '');
}

test('미배정 판정은 주간 달력·미배정 목록과 같은 unassigned-filter 를 쓴다', () => {
  const body = fnBody('unassignedCountOn');
  assert.match(body, /UnassignedFilter\.onDate\(unassigned, day\)/, '주간/월간·미배정 목록과 같은 판정 함수');
  assert.match(body, /if \(!day\) return 0/);
  assert.match(app, /const unc = unassignedCountOn\(day\);/, '월간 격자가 날마다 미배정 건수를 센다');
});

test('미배정이 있는 날만 빨간 동그라미(un 클래스 + 빨간 원 + 건수 배지)', () => {
  const m = mountMonthCal({
    unassigned: [
      { id: 'U1', checkIn: '2026-12-11', checkOut: '2026-12-13', kind: 'stay' },        // 11·12 두 날
      { id: 'U2', checkIn: '2026-12-20', checkOut: '2026-12-20', kind: 'dayuse' },      // 대실은 그날만
    ],
  });
  const html = m.html();
  // 숙박 12/11~12/13 → 11일·12일 밤 (체크아웃 날 13일은 제외)
  assert.ok(hasUn(html, '2026-12-11'), '11일(숙박 첫날)');
  assert.ok(hasUn(html, '2026-12-12'), '12일(숙박 둘째 날)');
  assert.ok(!hasUn(html, '2026-12-13'), '체크아웃 날은 미배정 없음');
  assert.ok(!hasUn(html, '2026-12-10'), '미배정 없는 날에는 동그라미가 없다');
  assert.ok(hasUn(html, '2026-12-20'), '대실은 입실일 하루만');
  assert.ok(!hasUn(html, '2026-12-21'), '대실 다음 날은 아니다');
  // 건수 배지 · 읽어 주는 이름
  assert.match(mcInner(html, '2026-12-11'), /<span class="mc-un" aria-hidden="true">1<\/span>/);
  assert.match(mcOpen(html, '2026-12-11'), /aria-label="[^"]*미배정 1건/);
  assert.ok(!/mc-un/.test(mcInner(html, '2026-12-10')), '미배정 없는 날에는 배지도 없다');
});

test('배정이 끝나 미배정이 0건이 되면 다시 그릴 때 빨간 동그라미가 즉시 사라진다', () => {
  const m = mountMonthCal({
    unassigned: [{ id: 'U1', checkIn: '2026-12-12', checkOut: '2026-12-13', kind: 'stay' }],
  });
  assert.ok(hasUn(m.html(), '2026-12-12'), '배정 전에는 동그라미');
  // 호실 배정 → 미배정 배열에서 빠지고 화면을 다시 그린다(assignRoom의 0초 낙관적 UI와 같은 순서)
  m.ctx.unassigned = m.ctx.unassigned.filter(x => x.id !== 'U1');
  m.ctx.renderMonthCal();
  const after = m.html();
  assert.ok(!hasUn(after, '2026-12-12'), '배정 뒤에는 그 날 동그라미가 없다');
  assert.ok(!/mc-un/.test(after), '건수 배지도 남지 않는다');
  assert.ok(!/\bun\b/.test(after.match(/class="mc-day[^"]*"/g).join(' ')), '어느 날에도 un 클래스가 남지 않는다');
});

test('배정·취소 즉시 주간·월간 달력 모두 다시 그린다 (0초 낙관적 UI)', () => {
  const paint = fnBody('paintBoardInstant');
  // paintBoardInstant: 배정·미배정 삭제 때 주간(renderWeekly)과 월간 격자를 함께 즉시 갱신
  assert.match(paint, /renderDateNav\(\); renderWeekly\(\);/);
  assert.match(paint, /if \(monthCalOpen\) renderMonthCal\(\);/);
  // 주간 달력 렌더(loadAll·날짜 이동)에서도 펼쳐져 있으면 같은 값으로 다시 그린다
  assert.match(fnBody('renderWeekly'), /if \(monthCalOpen\) renderMonthCal\(\);/);
});

test('빨간 동그라미는 오늘·선택일·이번 주간 색 위에서도 보이고, 344px 에서도 칸을 넘치지 않는다', () => {
  // 날짜 숫자에 빨간 원 테두리 + 우상단 빨간 배지
  assert.match(rule('.mc-day.un .mc-num'), /border:1\.8px solid var\(--red\)/);
  assert.match(rule('.mc-day.un .mc-num'), /border-radius:50%/);
  assert.match(rule('.mc-day.un .mc-num'), /color:var\(--red\)!important/, '선택일(노란 글씨) 위에서도 빨강');
  assert.match(rule('.mc-day.un .mc-un'), /position:absolute/);
  assert.match(rule('.mc-day.un .mc-un'), /background:var\(--red\)/);
  assert.match(rule('.mc-day'), /position:relative/, '배지는 칸 기준으로 붙는다');
  // 범례에도 미배정
  assert.match(html, /<i class="sw un"><\/i>미배정/);
  // 344px 접힘 — 원·배지만 한 단계 작게(칸 높이·7칸 그리드는 그대로)
  const mob = mediaBlock(480);
  assert.match(mob, /\.mc-day\.un \.mc-num\{width:17px;height:17px/);
  assert.match(mob, /\.mc-day\.un \.mc-un\{[^}]*height:11px/);
});

// ---- ④ 주간 달력 날짜 옆 미배정 빨간 점 (태경님 2026-12-14 추가) ---------------
// "주간 달력에서도 날짜 옆에 예를들어 금 11 옆에 빨간색 점 동그라미를 넣어서
//  미배정이 있는걸 볼 수 있게 하자 매번 월간달력만 볼건 아니니까"

// renderWeekly를 가짜 DOM에 그려 본다 — 날짜 칸 머리(`금 11 ●`)가 그대로 나온다
function mountWeekStrip(init) {
  const cal = { innerHTML: '', querySelectorAll: () => [] };
  const remain = { innerHTML: '' };
  const ctx = {
    UnassignedFilter,
    unassigned: [],
    bookings: [],
    rooms: [],
    types: [],
    occupiesOn: () => false,
    overbookedDates: () => new Set(),
    BoardMeta: null,
    parseYmd: d => new Date(d + 'T00:00:00Z'),
    dateList: (s, n) => Array.from({ length: n }, (_, i) => {
      const t = new Date(s + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + i); return t.toISOString().slice(0, 10);
    }),
    calStart: '2026-12-14', calEnd: '2026-12-20',
    weekExpanded: true, weekDates: [],
    baseDate: '2026-12-14', todayStr: '2026-12-14',
    monthCalOpen: false, scrollSelecting: false, WEEK_CHIP_MAX: 6,
    $: sel => (sel === '#calendar' ? cal
      : sel === '#typeRemain' ? remain
        : sel === '#typeFilter' || sel === '#channelFilter' ? { value: '' } : null),
    ensureCalRange: () => {},
    syncWeekCellWidth: () => 0,
    centerSelectedDay: () => {},
    updateMonthBar: () => {},
    setWeekExpanded: () => {},
    setBaseDate: () => {},
    renderCalendarEvents: () => {},
    loadCalendarEvents: () => {},
    focusRoomBoard: () => {},
    setDailyOpen: () => {},
    renderMonthCal: () => {},
    weekdayOf: d => '일월화수목금토'[new Date(d + 'T00:00:00Z').getUTCDay()],
    roomNo: id => String(id).replace('R', '') + '호',
    chName: id => id, chColor: () => '#999', guestDisplay: () => '', guestShort: () => '',
    bookingHasMove: () => false, dayuseTimeLabel: () => '',
  };
  Object.assign(ctx, init || {});
  vm.createContext(ctx);
  for (const name of ['unassignedCountOn', 'renderWeekly']) {
    vm.runInContext(`var ${name} = ${fnExpr(name)}`, ctx);
  }
  ctx.renderWeekly();
  return { ctx, cal, html: () => cal.innerHTML };
}
// 날짜 칸 머리 안의 <span class="dd">…</span> (금 11 ●)
function weekHeads(html) {
  const out = {};
  for (const m of html.matchAll(/class="wday[^"]*" data-day="([0-9-]+)"[\s\S]*?<span class="dd">([\s\S]*?)<\/span>/g)) out[m[1]] = m[2];
  return out;
}
function weekDot(html, day) {
  const dd = weekHeads(html)[day] || '';
  return (/<i class="wd-un"[^>]*title="미배정 (\d+)건"/.exec(dd) || [])[1] || '';
}

test('주간 달력: 미배정 있는 날은 날짜 숫자 옆에 빨간 점 — "금 11 ●"', () => {
  const m = mountWeekStrip({
    unassigned: [
      { id: 'U1', checkIn: '2026-12-16', checkOut: '2026-12-18', kind: 'stay' },   // 16·17 두 날
      { id: 'U3', checkIn: '2026-12-16', checkOut: '2026-12-17', kind: 'stay' },   // 16일에 겹쳐 2건
      { id: 'U2', checkIn: '2026-12-20', checkOut: '2026-12-20', kind: 'dayuse' }, // 대실은 그날만
    ],
  });
  const html = m.html();
  assert.equal(weekDot(html, '2026-12-16'), '2', '그날 미배정 2건');
  assert.equal(weekDot(html, '2026-12-17'), '1', '연박 둘째 날도 점');
  assert.equal(weekDot(html, '2026-12-18'), '', '체크아웃 날은 미배정 없음');
  assert.equal(weekDot(html, '2026-12-20'), '1', '대실은 입실일 하루만');
  assert.equal(weekDot(html, '2026-12-14'), '', '미배정 없는 날은 점 없음');
  assert.equal(weekDot(html, '2026-12-19'), '', '미배정 없는 날은 점 없음');
  // 점은 날짜 숫자 칸(.dd) 안에 붙어 줄바꿈·높이 밀림이 없다
  assert.match(weekHeads(html)['2026-12-16'], /^16<i class="wd-un"/, '숫자 바로 뒤에 점');
  assert.equal((html.match(/wd-un/g) || []).length, 3, '점은 미배정 있는 세 날에만');
});

test('주간 달력도 배정이 끝나면 그 날 빨간 점이 즉시 사라진다', () => {
  const m = mountWeekStrip({
    unassigned: [{ id: 'U1', checkIn: '2026-12-16', checkOut: '2026-12-17', kind: 'stay' }],
  });
  assert.equal(weekDot(m.html(), '2026-12-16'), '1', '배정 전에는 점');
  // 호실 배정 → 미배정에서 빠지고 다시 그린다(assignRoom 0초 낙관적 UI와 같은 순서)
  m.ctx.unassigned = m.ctx.unassigned.filter(x => x.id !== 'U1');
  m.ctx.renderWeekly();
  assert.equal(weekDot(m.html(), '2026-12-16'), '', '배정 뒤에는 점이 없다');
  assert.ok(!/wd-un/.test(m.html()), '어느 날에도 점이 남지 않는다');
});

test('주간 점은 344px 접힘에서 숫자 옆에 머물고(밀림·줄바꿈 없음) 빨간색이다', () => {
  const dot = rule('.wday-head .dd .wd-un');
  assert.match(dot, /width:6px;height:6px/);
  assert.match(dot, /border-radius:50%/);
  assert.match(dot, /background:var\(--red\)/);
  assert.match(dot, /display:inline-block/, '숫자와 같은 줄에 인라인으로 붙는다(접힘 column 모드에서도 줄이 안 늘어난다)');
  const mob = mediaBlock(480);
  assert.match(mob, /\.wday-head \.dd \.wd-un\{width:5px;height:5px/);
  // 기존 주간 달력 접근성 문구는 그대로(다른 테스트·화면 읽기와 약속)
  assert.match(app, /aria-label="\$\{d\} 일간 객실판 보기, 예약 \$\{list\.length\}건"/);
});
