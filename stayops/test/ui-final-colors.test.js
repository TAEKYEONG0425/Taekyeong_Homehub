// StayOps 최종 색상 + 주간 달력 밀도 테스트 — Node 내장만 사용. Run: npm test
//
// 태경님 확정(2026-12-12):
//  [채널 색 6종] 여기어때 #E53935 · 야놀자(놀) #1E88E5 · 꿀스테이 #EAB308 · 네이버 #03C75A
//                · 아고다 #7E57C2 · 현금/카드 #6B7280
//    → 채널 칩 · 범례 · 호실 카드 배지 · 일정 배지 전체에 같은 색
//  [호실 칸 배경 3종] 연장(노랑, 최우선) · 대실(연한 파랑 #eff6ff→#dbeafe) · 연박 2박 이상(안쪽 배경만 연한 연두 #DCFCE7, 테두리는 채널 색 유지)
//    → 대실 바탕은 2026-12-12 금콩 요청으로 흐린 보랏빛(#fafaff→#eff0ff)에서 연한 파랑(#eff6ff→#dbeafe)으로 바꿨다
//      (연박 연두 #DCFCE7와 대비가 선명하게). 테두리는 채널 색 그대로.
//  [주간 달력 밀도]
//   1) 날짜 칸 폭 = 컨테이너의 1/7 → 390px(폴드 접힘)에서도 정확히 7일(일주일)이 한 화면에
//   2) 펼침 상태는 구글 캘린더식 얇은 1줄 칩 최대 6개 + '··· (+N)' 요약 (전체는 [오늘 일정 보기])
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const RoomCard = require(path.join(PUBLIC, 'room-card.js'));

// 선택자 하나의 규칙 본문(중괄호 안)을 꺼낸다 — @media 안에 있는 것은 못 집는다.
function rule(selector, src = css) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp('(?:^|\\n)' + esc + '\\{', 'm').exec(src);
  if (!m) return '';
  const i = m.index + m[0].indexOf(selector);
  return src.slice(i, src.indexOf('}', i) + 1);
}
function mediaBlock(condition) {
  const i = css.indexOf('@media ' + condition + '{');
  if (i < 0) return '';
  // 중괄호 짝을 세어 블록 전체를 꺼낸다
  let depth = 0, j = css.indexOf('{', i);
  for (let k = j; k < css.length; k++) {
    if (css[k] === '{') depth++;
    else if (css[k] === '}') { depth--; if (depth === 0) return css.slice(i, k + 1); }
  }
  return '';
}

// ---- 채널 색 6종 -------------------------------------------------------------
const FINAL = {
  yeogi: '#E53935',
  nol: '#1E88E5',
  kkulstay: '#EAB308',
  naver: '#03C75A',
  agoda: '#7E57C2',
  cash: '#6B7280',
  card: '#6B7280',
};

test('채널 색 6종 — 호실 카드 배지(.rc-ch)·일간 일정 배지(.dv-ch)·미배정 배지(.un-ch)가 같은 색', () => {
  for (const [id, color] of Object.entries(FINAL)) {
    for (const prefix of ['rc-ch', 'dv-ch', 'un-ch']) {
      const r = rule(`.${prefix}.ch-${id}`);
      assert.ok(r, `.${prefix}.ch-${id} 규칙이 없음`);
      assert.match(r, new RegExp('background:' + color, 'i'), `.${prefix}.ch-${id} 가 ${color} 가 아님: ${r}`);
    }
  }
});

test('서버 채널 목록·화면 브랜드 표도 같은 6색 (칩·범례 색의 원본)', () => {
  assert.match(server, /\{ id: 'yeogi', name: '여기어때', color: '#E53935' \}/);
  assert.match(server, /\{ id: 'nol', name: '놀 \(NOL\)', color: '#1E88E5' \}/);
  assert.match(server, /\{ id: 'kkulstay', name: '꿀스테이', color: '#EAB308' \}/);
  assert.match(server, /\{ id: 'naver', name: '네이버', color: '#03C75A' \}/);
  assert.match(server, /\{ id: 'agoda', name: '아고다', color: '#7E57C2' \}/);
  assert.match(server, /\{ id: 'cash', name: '현금', color: '#6B7280', offline: true \}/);
  assert.match(server, /\{ id: 'card', name: '카드', color: '#6B7280', offline: true \}/);
  assert.match(app, /const CH_BRAND = \{ nol: '#1E88E5', yeogi: '#E53935', agoda: '#7E57C2', kkulstay: '#EAB308', naver: '#03C75A', google: '#4285F4', cash: '#6B7280', card: '#6B7280' \}/);
  // 예전 로고 색이 하나도 남지 않는다
  for (const old of ['#FF3478', '#FF3B5C', '#6C2FF2', '#FFB300', '#7B61FF', '#607D8B']) {
    assert.equal(css.includes(old), false, `style.css에 예전 색 ${old}`);
    assert.equal(app.includes(old), false, `app.js에 예전 색 ${old}`);
    assert.equal(server.includes(old), false, `server.js에 예전 색 ${old}`);
  }
});

test('주간 달력 칩도 같은 색을 쓴다 (칩 배경 = 채널 색 막대)', () => {
  // 칩은 --ch 변수로 채널 색을 받고, 색막대(.wc-bar)가 그 색을 칠한다
  assert.match(app, /<i class="wc-bar"><\/i>/);
  assert.match(app, /style="--ch:\$\{chColor\(b\.channel\)\}"/);
  assert.match(rule('.wc-bar'), /background:var\(--ch/);
});

// ---- 호실 칸 배경 3종 --------------------------------------------------------
test('호실 칸 배경: 연장 노랑(최우선) · 대실 연한 파랑(#dbeafe) · 연박은 안쪽만 연두(#DCFCE7)', () => {
  // 연장 — 기존 머스타드/연한 노랑 유지
  const ext = rule('#roomBoard .room-card.extended');
  assert.ok(ext, '연장 칸 규칙이 없음');
  assert.match(ext, /background:linear-gradient\(180deg,#F8DF86,#F4D56D/);
  // 대실 — 연한 파랑(#eff6ff→#dbeafe). 흐린 보랏빛(#fafaff/#eff0ff)은 2026-12-12 폐기
  const day = rule('.room-card.occupied.dayuse');
  assert.ok(day, '대실 칸 규칙이 없음');
  assert.match(day, /background:linear-gradient\(180deg,#eff6ff 0%,#dbeafe 100%\)/);
  assert.doesNotMatch(day, /#fafaff|#eff0ff/, '옛 보랏빛 바탕이 남아 있음');
  // 대실도 테두리는 건드리지 않는다(채널 색 유지)
  assert.doesNotMatch(day, /border/, '대실 칸이 테두리를 덮으면 채널 색이 사라진다');
  // 연박 — 안쪽 배경만 연한 연두
  const long = rule('#roomBoard .room-card.occupied.tone-long');
  assert.ok(long, '연박 칸(.tone-long) 규칙이 없음');
  assert.match(long, /#DCFCE7/i);
  assert.match(long, /background:linear-gradient/i);
  // 우선순위: 연장 규칙이 연박 규칙보다 뒤에 있어 같은 특이도에서 이긴다
  assert.ok(css.indexOf('#roomBoard .room-card.extended{') > css.indexOf('#roomBoard .room-card.occupied.tone-long{'),
    '연장(extended) 규칙이 연박(tone-long)보다 뒤에 있어야 최우선으로 칠해진다');
});

test('연박·대실·연장이 테두리를 덮지 않는다 — 채널 색 border-color 유지 회귀', () => {
  // 채널 색 테두리의 원본은 호실 카드 왼쪽 3px 막대(border-left: 3px solid var(--ch))
  assert.match(rule('.room-card.occupied'), /border-left:3px solid var\(--ch/);
  // 화면은 예약마다 --ch(채널 색)를 카드에 넣는다
  const cell = app.slice(app.indexOf('function occupiedCellHtml'), app.indexOf('function renderBoard() {'));
  assert.match(cell, /style="--ch:\$\{chColor\(b\.channel\)\}"/);

  const long = rule('#roomBoard .room-card.occupied.tone-long');
  // 1) border-color 단축 속성으로 네 변(왼쪽 채널 막대 포함)을 덮지 않는다
  assert.doesNotMatch(long, /[^-]border-color\s*:/, `연박 규칙이 border-color 를 덮고 있음: ${long}`);
  assert.doesNotMatch(long, /[^-]border\s*:/, `연박 규칙이 border 단축 속성을 덮고 있음: ${long}`);
  // 2) 왼쪽 막대는 채널 색 그대로 — 연두 테두리로 바뀌면 채널 색(야놀자 파랑 등)이 사라진다
  assert.match(long, /border-left-color:var\(--ch/);
  assert.doesNotMatch(long, /#86EFAC/i, '연박 규칙에 예전 연두 테두리(#86EFAC)가 남아 있음');

  // 3) style.css 어디에도 .tone-long 에 테두리 색을 칠하는 규칙이 없다 (앞으로 생겨도 잡아낸다)
  const rules = css.match(/[^{}]+\{[^{}]*\}/g) || [];
  const longRules = rules.filter(r => r.slice(0, r.indexOf('{')).includes('tone-long'));
  assert.ok(longRules.length > 0, '.tone-long 규칙을 하나도 찾지 못함');
  for (const r of longRules) {
    const body = r.slice(r.indexOf('{') + 1);
    assert.doesNotMatch(body, /[^-]border-color\s*:/, `tone-long 규칙이 테두리 색을 덮음: ${r}`);
    assert.doesNotMatch(body, /[^-]border\s*:/, `tone-long 규칙이 border 단축을 덮음: ${r}`);
    assert.doesNotMatch(body, /#86EFAC/i, `tone-long 규칙에 연두 테두리: ${r}`);
  }
  // 4) 연장(노랑)·대실(연한 파랑)도 같은 규칙 — 바탕만 칠하고 테두리 색은 채널 색에 맡긴다
  //    (태경님 2026-12-12 "아고다도 마찬가지 보라색에 내부만 초록이어야지" — 상태 색이 테두리를 이기면 안 된다)
  const states = [
    ['대실', '.room-card.occupied.dayuse'],
    ['연장', '#roomBoard .room-card.extended'],
  ];
  for (const [name, sel] of states) {
    const body = rule(sel);
    assert.ok(body, `${name} 규칙이 없음 (${sel})`);
    assert.match(body, /background/, `${name} 규칙은 바탕을 칠해야 함: ${body}`);
    assert.doesNotMatch(body, /[^-]border-color\s*:/, `${name} 규칙이 border-color 를 덮고 있음: ${body}`);
    assert.doesNotMatch(body, /[^-]border-left(-color)?\s*:/, `${name} 규칙이 왼쪽 막대 색을 덮고 있음: ${body}`);
  }
  // 연장은 여전히 맨 뒤 — 같은 특이도에서 연박/대실 바탕을 이긴다
  assert.ok(css.indexOf('#roomBoard .room-card.extended{') > css.indexOf('#roomBoard .room-card.occupied.tone-long{'),
    '연장(extended) 규칙이 연박(tone-long)보다 뒤에 있어야 노란 바탕이 이긴다');
  // style.css 어디에도 세 상태 클래스에 테두리 색을 칠하는 규칙이 없다 (앞으로 생겨도 잡아낸다)
  for (const cls of ['tone-long', '.room-card.occupied.dayuse', 'room-card.extended']) {
    const rules = (css.match(/[^{}]+\{[^{}]*\}/g) || []).filter(r => {
      const sel = r.slice(0, r.indexOf('{'));
      if (!sel.includes(cls)) return false;
      // .extended .rc-type 처럼 안쪽 배지 색은 그 카드 테두리가 아니다 — 제외
      return !/\.rc-[a-z]+$/.test(sel.trim());
    });
    assert.ok(rules.length > 0, `${cls} 규칙을 찾지 못함`);
    for (const r of rules) {
      const body = r.slice(r.indexOf('{') + 1);
      assert.doesNotMatch(body, /[^-]border-color\s*:/, `${cls} 규칙이 테두리 색을 덮음: ${r}`);
      assert.doesNotMatch(body, /[^-]border\s*:/, `${cls} 규칙이 border 단축을 덮음: ${r}`);
    }
  }

  // 5) 채널 색 6종이 모두 테두리 색으로 쓰이는 경로가 살아 있다 (칩 색 = --ch = 왼쪽 막대)
  for (const color of Object.values(FINAL)) {
    assert.ok(app.includes(color), `app.js 채널 색 표에 ${color} 가 없음`);
  }
});

test('칸 색은 room-card.js cellTone 한 곳에서 정하고 화면은 클래스만 붙인다', () => {
  assert.equal(typeof RoomCard.cellTone, 'function');
  assert.equal(RoomCard.cellTone({ kind: 'stay', checkIn: '2026-12-12', checkOut: '2026-12-14' }), 'long');
  assert.equal(RoomCard.cellTone({ kind: 'stay', checkIn: '2026-12-12', checkOut: '2026-12-13' }), 'single');
  assert.equal(RoomCard.cellTone({ kind: 'dayuse', checkIn: '2026-12-12', checkOut: '2026-12-12' }), 'dayuse');
  assert.equal(RoomCard.cellTone({ kind: 'stay', checkIn: '2026-12-12', checkOut: '2026-12-14', extension: { minutes: 90 } }), 'ext');
  // 화면: tone-long 클래스를 붙이고, 연장·대실은 기존 클래스가 맡는다
  const cell = app.slice(app.indexOf('function occupiedCellHtml'), app.indexOf('function renderBoard() {'));
  assert.match(cell, /tone === 'long' \? 'tone-long' : ''/);
  assert.match(cell, /RoomCard\.cellTone\(b\)/);
});

// ---- 주간 달력 밀도 1) 정확히 7일(일주일)이 한 화면 -------------------------
// 태경님 요청(2026-12-12, 금콩 경유): 고정 64px 대신 컨테이너 폭의 1/7 — 7칸이 꼭 차게.
test('주간 달력 칸 폭 = 컨테이너의 1/7 — 정확히 7일이 한 화면에 꽉 찬다', () => {
  // CSS 기본값은 컨테이너의 1/7 (고정 px 아님)
  assert.match(rule('.weekstrip'), /--wcal-cell:calc\(100% \/ 7\)/, '칸 폭 기본값은 1/7');
  assert.doesNotMatch(mediaBlock('(max-width:480px)'), /--wcal-cell:\d+px/, '좁은 화면에도 고정 px를 두지 않는다');
  // 화면은 gap 6개를 뺀 정확한 px로 다시 넣는다 — 7칸이 정확히 꽉 차게
  assert.match(app, /const WCAL_DAYS = 7;/);
  assert.match(app, /function syncWeekCellWidth\(\)/);
  assert.match(app, /const cell = \(box - gap \* \(WCAL_DAYS - 1\)\) \/ WCAL_DAYS;/);
  assert.match(app, /host\.style\.setProperty\('--wcal-cell', cell\.toFixed\(2\) \+ 'px'\)/);
  assert.match(app, /getComputedStyle\(grid\)\.columnGap/, '칸 사이 gap은 CSS에서 읽는다');
  assert.match(app, /\$\('#calendar'\)\.innerHTML = html;\n  syncWeekCellWidth\(\);/);
  // 회전·창 크기가 바뀌면 다시 맞춘다
  assert.match(app, /addEventListener\('resize', scheduleWeekCellWidth\)/);
  assert.match(app, /addEventListener\('orientationchange'/);
  // 가운데 고정 프레임·양쪽 패딩·스냅이 같은 변수를 쓴다 → 7칸과 정확히 일치
  assert.match(rule('.wcal-frame'), /width:var\(--wcal-cell\)/);
  assert.match(rule('.wcal-frame'), /left:50%/);
  assert.match(rule('.weekcal'), /scroll-snap-type:x mandatory/);
  assert.match(rule('.wday'), /scroll-snap-align:center/);
  assert.match(rule('.weekgrid'), /padding-inline:calc\(50% - var\(--wcal-cell,84px\) \/ 2\)/);
  // HTML 구조도 그대로 — 프레임은 날짜 스트립 위에 겹쳐 있다
  assert.match(html, /class="wcal-frame"/);
});

test('390px 폰에서 7칸이 꽉 차게 — 요일·날짜·건수·칩 글씨가 콤팩트하다', () => {
  const block = mediaBlock('(max-width:480px)');
  assert.ok(block, '480px 이하 미디어 블록이 없음');
  // 390px 카드 안쪽(≈350px)에서 7칸: 칸 약 47px — 글씨를 줄여 넘치지 않게
  const cell = (350 - 2 * 6) / 7;
  assert.ok(cell >= 44 && cell <= 52, `390px에서 한 칸 ${cell.toFixed(1)}px`);
  assert.match(block, /\.wday-head \.wd\{font-size:8px/);
  assert.match(block, /\.wday-head \.dd\{font-size:11px/);
  assert.match(block, /\.weekcal\.collapsed \.wday-head \.wc-count\{font-size:7\.5px/);
  assert.match(block, /\.wchip\{font-size:9px/);
  assert.match(block, /\.wmore\{font-size:8px/);
  // 640px 이하에서도 이름을 숨기지 않는다 — 호실 번호 + 이름을 말줄임으로 균일하게('303 김…')
  const narrow = mediaBlock('(max-width:640px)');
  assert.match(narrow, /\.wc-nights,\.wc-tag\{display:none\}/);
  assert.doesNotMatch(narrow, /\.wc-name[^}]*display:none/, '이름을 통째로 숨기지 않는다');
  assert.match(block, /\.wc-room\{font-size:9px\}/);
});

// ---- 주간 달력 칸 안 얇은 색칩 텍스트 정렬 (금콩 기준, 2026-12-12) -------------
test('얇은 색칩 글씨는 9px 한 줄 말줄임 — 어느 날이든 같은 분량으로 깔끔하게', () => {
  // 칩·호실·이름 모두 9px + nowrap·hidden·ellipsis
  const chip = rule('.wchip');
  assert.match(chip, /font-size:9px/);
  assert.match(chip, /white-space:nowrap/);
  assert.match(chip, /overflow:hidden/);
  assert.match(chip, /text-overflow:ellipsis/);
  const room = rule('.wc-room');
  assert.match(room, /font-size:9px/);
  assert.match(room, /flex:none/, '호실 번호는 늘 보인다');
  assert.match(room, /white-space:nowrap/);
  const name = rule('.wc-name');
  assert.match(name, /font-size:9px/);
  assert.match(name, /white-space:nowrap/);
  assert.match(name, /overflow:hidden/);
  assert.match(name, /text-overflow:ellipsis/);
  assert.match(name, /min-width:0/, '남는 만큼만 보여 주고 말줄임');
  // 9~10px 범위를 벗어나는 예전 크기는 없다
  assert.doesNotMatch(css, /\.wchip\{[^}]*font-size:9\.5px/);
  // 캐스케이드: 좁은 폰 칸 글씨 규칙은 (max-width:640px) 블록 **뒤**에 있어야 실제로 이긴다
  const i640 = css.indexOf('@media (max-width:640px){');
  const iNarrowChip = css.indexOf('.wchip{font-size:9px;height:15px');
  assert.ok(i640 > 0 && iNarrowChip > i640,
    '좁은 폰 칩 규칙이 640px 블록보다 뒤에 있어야 한다(같은 선택자는 나중 규칙이 이긴다)');
  assert.ok(css.lastIndexOf('@media (max-width:480px){', iNarrowChip) > i640, '480px 블록 안에 있어야 함');
  // 한 칸(≈47px, 390px 폰)에 '303 김*'까지는 반드시 들어간다 —
  // 9px에서 호실 3자(≈16px) + 이름 2자(18px) + 막대 2px + 여백 3px.
  const cell = 47;
  const fits = 3 * 5.2 + 2 + 2 * 9 + 2 + 3;
  assert.ok(fits <= cell, `'303 김*' 이 한 칸에 들어와야 함 (${fits.toFixed(1)}px / ${cell}px)`);
  // 이름이 3자 이상이면 마지막 글자가 '…'로 잘려 어느 날이든 같은 분량으로 보인다(구글 캘린더 월간 뷰와 같다)
  const threeChars = 3 * 5.2 + 2 + 3 * 9 + 2 + 3;
  assert.ok(threeChars > cell, '긴 이름은 말줄임되어 칸을 넘지 않는다');
});

// ---- 주간 달력 밀도 2) 컴팩트 요약 칩 ----------------------------------------
test('펼친 달력은 얇은 1줄 칩 최대 6개 + \'··· (+N)\' — 전체는 [오늘 일정 보기]', () => {
  // 최대 개수는 상수 한 곳
  assert.match(app, /const WEEK_CHIP_MAX = 6;/);
  const fn = app.slice(app.indexOf('function renderWeekly('), app.indexOf("// ---- 호실 카드판"));
  assert.match(fn, /const shown = list\.slice\(0, WEEK_CHIP_MAX\)/);
  assert.match(fn, /const hidden = list\.length - shown\.length/);
  assert.match(fn, /··· \(\+\$\{hidden\}\)/);
  assert.match(fn, /class="wmore"/);
  assert.match(fn, /aria-label="\$\{d\} 일간 객실판 보기, 예약 \$\{list\.length\}건"/);
  // '··· (+N)'을 누르면 그 날 [오늘 일정 보기]를 편다
  assert.match(app, /querySelectorAll\('\.wmore'\)/);
  assert.match(app, /setDailyOpen\(true\)/);
  // 칩은 얇은 1줄(고정 높이) · 한 줄 말줄임
  const chip = rule('.wchip');
  assert.match(chip, /height:16px/);
  assert.match(chip, /white-space:nowrap/);
  assert.match(chip, /overflow:hidden/);
  assert.match(rule('.wmore'), /height:16px/);
  // 예전 두꺼운 칩(색 배경 전체 + 1글자 배지)은 없다
  assert.doesNotMatch(app, /<span class="wc-ch">/);
  assert.doesNotMatch(fn, /background:' \+ chColor/);
});
