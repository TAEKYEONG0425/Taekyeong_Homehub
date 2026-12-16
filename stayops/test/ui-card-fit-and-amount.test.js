// 호실 카드판 정리 — (1) 호실 번호가 연장/퇴실 배지에 가리지 않는다 (2) 연장+2팀 카드가 슬롯을 넘지 않는다
// (3) 구글 캘린더에서 온 예약은 카드판에 금액을 그리지 않는다. Run: npm test
//
// 태경님 지적(2026-12-13, 금콩 전달 · 실서버 스크린샷):
//  - 306(이다영 연장 5시간)·503(채수현 연장 3시간) 노란 카드에서 [연장][퇴실] 배지가 호실 번호를 덮었다.
//  - 연장+2팀 카드가 연장 안내 줄·금액 줄 때문에 슬롯 높이를 넘쳐 같은 줄 307·501·502·505 정렬이 어긋났다.
//  - 가격은 StayOps에서 직접 넣은 현장 건(source!=='calendar')만 카드에 보이고,
//    캘린더 유입 건(B0148 '503디럭스-채수현(때)차5012')은 채널이 cash여도 금액을 숨긴다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');

// ---- 1) 호실 번호를 배지가 덮지 않는다 --------------------------------------
test('호실 번호는 줄어들지 않고, 연장 카드의 배지는 번호 뒤에 온다 (배지가 번호를 가리지 않음)', () => {
  assert.match(css, /\.rc-no\{flex:none;white-space:nowrap/, '호실 번호는 flex로 줄지 않는다');
  assert.match(css, /\.rc-top\{display:flex;align-items:flex-start/, '첫 줄은 번호·배지가 한 줄에 서는 기본 배치');
  assert.match(css, /\.room-card\{[^}]*overflow:hidden/, '카드 밖으로 내용이 넘치지 않는다');
  // 연장 카드에서는 연장·퇴실 배지가 채널 배지와 같은 줄에 서지 않는다 — 채널 배지를 빼서 번호 자리를 비운다
  assert.doesNotMatch(css, /\.rc-top\{display:flex;flex-wrap:wrap/, '첫 줄이 줄바꿈되면 일반 카드의 채널 배지 위치가 바뀈다');
});

test('연장 카드는 번호 + [연장] + [퇴실]만 첫 줄에 두고, 채널·상품 배지는 카드에서 뺀다', () => {
  const cell = app.slice(app.indexOf('function occupiedCellHtml'), app.indexOf('function renderBoard()'));
  assert.match(cell, /const headHtml = `<span class="rc-head">\$\{p\.showRoomNo \? `<span class="rc-no">\$\{room\.number\}<\/span>` : ''\}\$\{carry \? '' : typeTag\}<\/span>`;/);
  assert.match(cell, /const chHtml = carry \? '' : `<span class="rc-ch/, '연장 카드에는 채널 배지를 넣지 않는다');
  assert.match(cell, /const carryTagHtml = carry \? '<span class="rc-carry-tag"/);
  // 첫 줄 순서: 호실 번호 → 연장 태그 → 퇴실 버튼 → (연장 카드가 아니면) 채널 배지
  assert.match(cell, /<div class="rc-top">\$\{headHtml\}\$\{carryTagHtml\}\$\{outBtn\}\$\{chHtml\}<\/div>/);
  // 채널·상품 타입은 title 툴팁에 남는다
  assert.match(cell, /tipParts = \[`\$\{room\.number\}호`, chName\(b\.channel\), guestDisplay\(b\.guestName\)\]/);
});

// ---- 2) 2단 슬롯 높이를 넘지 않는다 -----------------------------------------
test('2단 묶음은 슬롯 두 칸 높이로 고정 — 카드가 커져 다른 방을 밀지 않는다', () => {
  assert.match(css, /\.room-group\.two-tier\{min-height:calc\(var\(--rc-slot,\d+px\) \* 2 \+ 4px\);height:calc\(var\(--rc-slot,\d+px\) \* 2 \+ 4px\)\}/);
  assert.match(css, /\.room-group\.two-tier \.room-card\{flex:1 1 0;min-height:0;overflow:hidden\}/);
  // 연장 안내는 최대 2줄(넘치는 글은 툴팁) — 3~4줄로 늘어나 카드를 밀지 않게
  assert.match(css, /\.rc-ext\{[^}]*-webkit-line-clamp:2;overflow:hidden/, '연장 안내 줄 수를 제한');
});

test('연장 카드 압축 배치 — 이름·금액 한 줄, 연장 안내 2줄', () => {
  assert.match(css, /#roomBoard \.room-card\.carry-over\{padding:3px 5px;gap:1px\}/);
  assert.match(css, /#roomBoard \.room-card\.carry-over \.rc-line\{flex-wrap:nowrap/, '이름·금액은 한 줄');
  assert.match(css, /#roomBoard \.room-card\.carry-over \.rc-name\{flex:1 1 auto;min-width:0;[^}]*-webkit-line-clamp:1\}/);
  assert.match(css, /#roomBoard \.room-card\.carry-over \.rc-ext\{font-size:8\.5px/);
  assert.match(css, /#roomBoard \.room-card\.carry-over \.rc-carry-tag\{font-size:8px/, '배지를 조금 줄여 한 줄에 들어가게');
  assert.match(css, /#roomBoard \.room-card\.carry-over \.rc-out-btn\{font-size:8px/);
});

// ---- 3) 캘린더 유입 예약은 카드판에 금액을 그리지 않는다 ----------------------
const RoomCard = require('../public/room-card.js');

const base = {
  id: 'B0148', roomId: 'R503', typeId: 'DLX', kind: 'stay', status: 'confirmed',
  guestName: '채수현', checkIn: '2026-12-12', checkOut: '2026-12-13',
  channel: 'cash', totalPrice: 85000, pricePerNight: 85000,
};

test('캘린더 유입(source:calendar) 현금 건은 카드판 금액을 숨긴다 (B0148)', () => {
  const b = { ...base, source: 'calendar' };
  const label = RoomCard.guestNameWithAmount(b);
  assert.equal(label.name, '채수현');
  assert.equal(label.amountText, '', '카드판에 85,000원이 붙으면 안 된다');
  assert.equal(label.amount, 0);
  assert.equal(RoomCard.isCalendarSourced(b), true);
});

test('직접 등록한 현장 건은 그대로 금액을 보여 준다', () => {
  const manual = { ...base, id: 'B-M', guestName: '현장손님', source: 'manual' };
  assert.equal(RoomCard.guestNameWithAmount(manual).amountText, '85,000원');
  // source가 없는 예전 예약도 현장 건으로 본다
  const legacy = { ...base, id: 'B-L', guestName: '옛손님' };
  assert.equal(RoomCard.guestNameWithAmount(legacy).amountText, '85,000원');
  // 카드(카드 결제) 채널도 같다
  assert.equal(RoomCard.guestNameWithAmount({ ...base, id: 'B-C', guestName: '카드손님', channel: 'card', source: 'manual' }).amountText, '85,000원');
  // 이름에 금액을 적어 둔 건은 그대로 둔다(금액 덧붙이지 않음)
  assert.equal(RoomCard.guestNameWithAmount({ ...base, id: 'B-N', guestName: '카드5만', source: 'manual' }).amountText, '');
});

test('오늘 일정 목록도 같은 규칙 — 캘린더 유입 예약의 기본가는 그리지 않는다', () => {
  const DailyView = require('../public/daily-view.js');
  const b = { ...base, source: 'calendar' };
  const row = DailyView.rowOf(b, '2026-12-12', { rooms: [{ id: 'R503', number: '503', typeId: 'DLX' }], types: [] });
  assert.equal(row.priceText, '', '오늘 일정에도 서버가 채운 기본가는 남기지 않는다(2026-12-16 "싹 빼")');
});

test('카드 한 장에 금액이 없다 — 캘린더 유입 예약으로 그려도', () => {
  const card = RoomCard.buildCard({
    room: { id: 'R503', number: '503', typeId: 'DLX' },
    hits: [{ ...base, source: 'calendar' }],
    date: '2026-12-12',
  });
  assert.equal(card.cells.length, 1);
  assert.equal(RoomCard.guestNameWithAmount(card.cells[0].booking).amountText, '');
});

// ---- 4) 캐시 버스트 -----------------------------------------------------------
test('이번 변경으로 정적 파일 버전을 올렸다 (모든 ?v= 한 값)', () => {
  const vers = [...html.matchAll(/\?v=(\d{8}[a-z])/g)].map(m => m[1]);
  assert.ok(vers.length > 10);
  assert.equal(new Set(vers).size, 1, `버전이 섞여 있다: ${[...new Set(vers)].join(', ')}`);
  assert.ok(vers[0] >= '20261213g', `버전이 낡음: ${vers[0]}`);
});

// ---- 5) 큰글씨 모드: 첫 줄 한 줄 고정 + 노란 연장 카드 글씨 확대 (태경 님 2026-12-13) ----
//  실폰 캡처: 301·303 은 `301 [미니룸↑]` / `[여기어때]` 처럼 두 줄로 접혀 손님 이름이
//  아래로 밀렸고(305 처럼 한 줄이어야 함), 306·503 노란 연장 카드는 주변 카드보다
//  호실번호·이름·연장 문구가 작았다(기본 압축값이 큰글씨에서도 그대로 남아 있었다).
//  폭 계산은 한글 1.0em · 숫자 0.56em · 화살표 0.78em 어림값으로 한다(기기 폰트 차이 여유 포함).
const px = (re, src = css) => {
  const m = src.match(re);
  assert.ok(m, `규칙을 찾지 못함: ${re}`);
  return parseFloat(m[1]);
};
const rule = (sel) => {
  const i = css.indexOf(sel + '{');
  assert.ok(i >= 0, `규칙이 없다: ${sel}`);
  return css.slice(i + sel.length + 1, css.indexOf('}', i));
};
const num = (body, prop) => {
  const m = body.match(new RegExp(prop + ':(-?[\\d.]+)px'));
  assert.ok(m, `${prop} 없음: ${body}`);
  return parseFloat(m[1]);
};

test('큰글씨 모드 첫 줄(호실번호 · 상품배지 · 예약처)은 두 줄로 접히지 않는다', () => {
  assert.match(rule('body.large-text-mode #roomBoard .rc-top'), /flex-wrap:nowrap/, '첫 줄은 한 줄 고정');
  const head = rule('body.large-text-mode #roomBoard .rc-head');
  assert.match(head, /flex-wrap:nowrap/, '호실번호+상품배지도 한 줄 — 미니룸↑가 아래로 내려가지 않는다');
  assert.match(head, /min-width:0/, '자리가 모자라면 줄지어 말줄임으로 받는다');
  // 접힌 폰 2열(360px) 기준 카드 안쪽 폭 ≈ 129px, 펼친 폴드 4열(673dp) ≈ 125px
  const SLOT = 125;
  const no = rule('body.large-text-mode #roomBoard .rc-no');
  const type = rule('body.large-text-mode #roomBoard .rc-type');
  const ch = rule('body.large-text-mode #roomBoard .rc-ch');
  const noW = 3 * num(no, 'font-size') * 0.56;
  // padding:1px 4px → 가로 여백 4px*2
  const typePad = parseFloat(type.match(/padding:1px ([\d.]+)px/)[1]);
  const chPad = parseFloat(ch.match(/padding:1px ([\d.]+)px/)[1]);
  const typeText = 3 * num(type, 'font-size') + num(type, 'font-size') * 0.78;
  const chText = 4 * num(ch, 'font-size');
  const tracking = (num(type, 'font-size') * 0.05 * 4) + (num(ch, 'font-size') * 0.04 * 4);
  const total = noW + typeText + 2 * typePad + chText + 2 * chPad - tracking + 4; // +4 = rc-top/rc-head 간격
  assert.ok(total <= SLOT, `첫 줄 폭 ${total.toFixed(1)}px > 카드 안쪽 ${SLOT}px — 두 줄로 접힌다`);
  // 호실 번호·손님 이름은 큰글씨 그대로 (배지만 미세 축소)
  assert.ok(num(no, 'font-size') >= 18, '호실 번호는 큰글씨 유지');
  assert.ok(px(/body\.large-text-mode \.rc-name\{font-size:([\d.]+)px/) >= 15, '손님 이름은 큰글씨 유지');
});

test('큰글씨 모드 노란 연장 카드(306·503)는 주변 카드만큼 크게, 슬롯 86px은 넘지 않는다', () => {
  const P = 'body.large-text-mode #roomBoard .room-card.carry-over ';
  const no = num(rule(P + '.rc-no'), 'font-size');
  const name = num(rule(P + '.rc-name'), 'font-size');
  const ext = num(rule(P + '.rc-ext'), 'font-size');
  const tag = num(rule(P + '.rc-carry-tag'), 'font-size');
  // 기본 압축값(12.5 · 11.5 · 8.5 · 8)보다 확실히 크다
  assert.ok(no >= 17, `호실 번호 ${no}px`);
  assert.ok(name >= 13.5, `이름 ${name}px`);
  assert.ok(ext >= 10.5, `연장 문구 ${ext}px`);
  assert.ok(tag >= 9.5, `[연장] 배지 ${tag}px`);
  // 503처럼 두 칸이 세로로 서도 칸 높이(접힌 폰 2단 80px · 펼친 화면 86px)를 넘지 않는다
  const box = rule('body.large-text-mode #roomBoard .room-card.carry-over');
  const padY = num(box, 'padding');
  const lineTop = no * 1.45;          // 호실번호 줄
  const lineName = name * 1.14;       // 이름 줄
  const lineExt = ext * 1.16 * 2;     // 연장 안내 최대 2줄(rc-ext line-clamp:2)
  const height = lineTop + lineName + lineExt + 2 * padY + 2 /*gap*/ + 2 /*테두리*/;
  assert.ok(height <= 80, `노란 카드 높이 ${height.toFixed(1)}px > 2단 칸 80px — 잘린다`);
});

// 같은 미디어쿼리가 파일 곳곳에 여러 번 나오므로 블록을 모두 모아 본다
const mediaBlock = (q) => {
  const out = [];
  let i = 0;
  while ((i = css.indexOf('@media ' + q, i)) >= 0) {
    const start = css.indexOf('{', i);
    let depth = 0, j = start;
    for (; j < css.length; j++) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}' && --depth === 0) break;
    }
    out.push(css.slice(start + 1, j));
    i = j + 1;
  }
  assert.ok(out.length >= 1, `미디어쿼리 없음: ${q}`);
  return out.join('\n');
};

// ---- 6) 큰글씨 모드 접힌 화면(<=480px): 배지는 호실 번호 옆 한 줄 -----------------
//  태경 님 2026-12-13 실폰 캡처: 301 [미니룸↑] · 302 [디럭스] · 303 [미니룸↑] · 305 [디럭스]
//  배지가 전부 아랫줄로 떨어졌다. 원인은 아래 480px 블록의 `.rc-head{flex-direction:column}`
//  (좁은 폰 일반 글씨용)이 큰글씨 모드에도 걸린 것 — 큰글씨 규칙엔 flex-direction 이 없었다.
test('큰글씨 모드 접힌 화면(<=480px)에서도 상품 배지는 호실 번호 옆 한 줄', () => {
  const head = rule('body.large-text-mode #roomBoard .rc-head');
  assert.match(head, /flex-direction:row/, '큰글씨 #roomBoard .rc-head 에 flex-direction:row 를 명시');
  assert.doesNotMatch(head, /flex-direction:column/, '큰글씨에서 column 이면 배지가 아랫줄로 떨어진다');
  const type = rule('body.large-text-mode #roomBoard .rc-type');
  assert.match(type, /align-self:center/, '배지는 호실 번호와 같은 줄 가운데');
  assert.match(type, /margin-top:0/, '배지에 위 여백을 주지 않는다');
  // 좁은 화면의 세로 배치 규칙은 일반 글씨에만(:not(.large-text-mode)) 걸려야 한다
  const narrow = mediaBlock('(max-width:480px)');
  const cols = [...narrow.matchAll(/([^{}]+)\{flex-direction:column[^{}]*\}/g)].map(m => m[1].trim());
  assert.ok(cols.length >= 1, '좁은 폰 일반 글씨용 세로 배치 규칙은 남아 있다');
  for (const sel of cols) {
    assert.match(sel, /:not\(\.large-text-mode\)/, `이 규칙이 큰글씨 모드에도 걸린다: ${sel}`);
  }
});

// ---- 7) 배지가 한 줄로 올라간 만큼 이름/연장 문구를 키운다 (태경 님 2026-12-13) ----

test('큰글씨 모드 손님 이름 — 일반 18px, 접힌 화면 17px', () => {
  const name = px(/body\.large-text-mode \.rc-name\{font-size:([\d.]+)px/);
  assert.ok(name >= 18, `일반 큰글씨 이름 ${name}px < 18px`);
  const m = mediaBlock('(max-width:480px)').match(/body\.large-text-mode \.rc-name\{font-size:([\d.]+)px\}/);
  assert.ok(m, '접힌 화면의 큰글씨 이름 크기 규칙이 없다');
  assert.ok(parseFloat(m[1]) >= 17, `접힌 화면 이름 ${m[1]}px < 17px`);
  // 노란 연장 카드: 1단이면 15px, 2·3단 묶음 칸은 높이가 반틈이라 14px 유지
  const one = num(rule('body.large-text-mode #roomBoard .room-group:not(.two-tier) .room-card.carry-over .rc-name'), 'font-size');
  assert.ok(one >= 15, `1단 연장 카드 이름 ${one}px < 15px`);
  assert.equal(num(rule('body.large-text-mode #roomBoard .room-card.carry-over .rc-name'), 'font-size'), 14);
});

test('연장 문구 — 1단 연장 카드(306)는 12.5px, 2·3단 묶음 칸(503)은 11px 로 잘림 방지', () => {
  const one = num(rule('body.large-text-mode #roomBoard .room-group:not(.two-tier) .room-card.carry-over .rc-ext'), 'font-size');
  assert.ok(one >= 12.5, `1단 연장 카드 연장 문구 ${one}px < 12.5px`);
  const tier = num(rule('body.large-text-mode #roomBoard .room-card.carry-over .rc-ext'), 'font-size');
  assert.ok(tier >= 11 && tier <= 11.5, `2단 칸 연장 문구 ${tier}px — 11~11.5px 로 둔다`);
  // 2단 묶음의 칸은 슬롯 반틈 높이에 갇혀 있어 키운 글씨가 잘린다
  assert.match(css, /\.room-group\.two-tier \.room-card\{flex:1 1 0;min-height:0;overflow:hidden\}/);
});
