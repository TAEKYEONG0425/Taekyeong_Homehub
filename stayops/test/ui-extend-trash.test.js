// 연장 취소·입실 취소 네모 버튼 · 미배정 휴지통 · +1실 열기 제거 — 화면 배선 검사. Run: npm test
//
// 태경님 요청(2026-12-12):
//  1) 연장 3개는 1줄 3등분, 칸 안 두 줄 (진동·점선은 test/ui-drop-hints.test.js가 본다).
//  2) 연장취소·입실취소는 **바로 아래 좌우 네모 버튼** — 눌러서 처리.
//  3) `미배정` 칸 바로 아래 **휴지통** — 미배정 예약 카드를 끌어다 놓으면 삭제.
//  4) `+1실 열기` 버튼·배너는 StayOps에서 완전히 제거.
// 서버 동작은 trash-delete.test.js가 본다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');

function rule(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp('(?:^|\\n)' + esc + '\\s*(?:,[^{]*)?\\{([^}]*)\\}', 'm').exec(css);
  return m ? m[0] : '';
}

test('연장 3개는 1줄 3등분 — 칸 안은 2줄(시간 / (시:분))', () => {
  assert.match(rule('.extend-row-time'), /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  const chips = [...html.matchAll(/<button type="button" class="ext-chip" data-ext="(\d+)" draggable="true"><span class="ext-lbl">([^<]+)<\/span><small class="ext-time">(\([^<]+\))<\/small><\/button>/g)];
  assert.deepEqual(chips.map(c => c[1]), ['90', '180', '300'], '시간 칩 3개가 한 줄에 없다');
  assert.deepEqual(chips.map(c => c[2]), ['1시간 30분', '3시간', '5시간']);
  assert.deepEqual(chips.map(c => c[3]), ['(12:30)', '(14:00)', '(16:00)']);
});

test('연장취소·입실취소·퇴실은 바로 아래 네모 버튼 3개', () => {
  const manage = html.slice(html.indexOf('extend-row extend-row-manage'), html.indexOf('id="extendHint"'));
  assert.match(manage, /class="ext-chip cancel" data-ext="cancel" draggable="true"/);
  assert.match(manage, /class="ext-chip vacate" data-ext="vacate"/);
  assert.match(manage, /class="ext-chip checkout" data-ext="checkout"/);
  assert.match(manage, /연장 취소[\s\S]*입실 취소[\s\S]*퇴실/, '좌: 연장 취소 · 가운데: 입실 취소 · 우: 퇴실');
  assert.match(rule('.extend-row-manage'), /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  // 둥근 칩이 아니라 각진 네모 버튼 — 좌우 두 칸이 같은 폭
  const sq = rule('.extend-row-manage .ext-chip');
  assert.match(sq, /border-radius:9px/, '취소 버튼이 아직 둥근 칩 모양');
  assert.match(sq, /width|min-height/);
  // 두 버튼 모두 눌러서 선택(그 뒤 호실 카드 탭) — 기존 동작 그대로
  assert.match(app, /chip\.onclick = \(e\) => \{[\s\S]*?setExtendSelection\(/);
});

test('미배정 칸 바로 아래 휴지통 + 드롭하면 확인 창 → DELETE', () => {
  // 위치: 미배정 목록 다음, 카드판 안내문(boardHint)보다 위 = 미배정 칸 바로 아래
  const un = html.indexOf('id="unassignedList"');
  const trash = html.indexOf('id="trashZone"');
  const hint = html.indexOf('id="boardHint"');
  assert.ok(un > 0 && trash > un && hint > trash, '휴지통은 미배정 칸 바로 아래에 있다');
  assert.match(html, /id="trashZone"[\s\S]*?🗑️[\s\S]*?여기로 끌어다 놓으면 미배정 예약 삭제/);
  // 점선 테두리 + 드래그 중 강조(미배정 카드를 끌면 can-drop, 위에 올리면 drop-trash)
  assert.match(rule('.trash-zone'), /border:1\.5px dashed/);
  assert.match(rule('.trash-zone.can-drop'), /border-color:#C0392B/);
  assert.match(css, /\.trash-zone\.drop-trash\{[^}]*border:2px dashed #C62828/);
  // 판정·실행: 미배정 카드만 'trash' → 확인 창
  const dropState = app.slice(app.indexOf('function dropStateFor'), app.indexOf('function handleDropOn'));
  assert.match(dropState, /if \(el && el\.id === 'trashZone'\) \{\s*if \(dragPayload\.kind !== 'u'\) return 'no';/);
  assert.match(app, /if \(el && el\.id === 'trashZone'\) \{\s*el\.classList\.toggle\('drop-trash', st === 'trash'\);/);
  const drop = app.slice(app.indexOf('function handleDropOn'), app.indexOf('function applyDropHints'));
  assert.match(drop, /if \(el\.id === 'trashZone'\)[\s\S]*?openTrashConfirm\(id\)/);
  // 드래그 시작 즉시 휴지통도 후보로 깨어난다(미배정 카드일 때만)
  const paint = app.slice(app.indexOf('function paintDropHints()'), app.indexOf('function setDropHover'));
  assert.match(paint, /trash\.classList\.toggle\('can-drop', dragPayload\.kind === 'u'\)/);
  // 확인 창 → DELETE /api/bookings/:id
  assert.match(html, /id="trashModal"[\s\S]*?id="trashConfirmBtn"[\s\S]*?id="trashCancelBtn"/);
  const del = app.slice(app.indexOf('async function deleteUnassignedBooking'), app.indexOf('function initTrashZone'));
  assert.match(del, /api\('\/api\/bookings\/' \+ encodeURIComponent\(id\), \{ method: 'DELETE' \}\)/);
  assert.match(app, /#trashConfirmBtn'\)\.onclick = \(\) => \{ if \(pendingTrash\) deleteUnassignedBooking\(pendingTrash\.id\); \}/);
  // HTML5 드래그(마우스)·터치 모두 같은 handleDropOn으로
  assert.match(app, /function initTrashZone[\s\S]*?el\.ondrop = e => \{[\s\S]*?handleDropOn\(el, kind, id\)/);
  assert.match(app, /const trash = el\.closest\('#trashZone'\);\s*if \(trash && dragPayload && dragPayload\.kind === 'u'\) return trash;/);
  // 드래그가 끝나면 휴지통 강조도 지운다
  const clear = app.slice(app.indexOf('function clearDropHighlight'), app.indexOf('function touchDropTargetAt'));
  assert.match(clear, /'drop-trash'/);
  assert.match(clear, /can-drop/);
});

test('+1실 열기 버튼·배너는 StayOps에서 완전히 제거', () => {
  for (const [name, src] of [['index.html', html], ['app.js', app], ['style.css', css]]) {
    assert.doesNotMatch(src, /\+1실/, `${name}에 +1실 문구가 남아 있으면 안 됨`);
  }
  assert.doesNotMatch(html, /extraOpenBtn|closeBar|closeMsg/);
  assert.doesNotMatch(app, /extraOpenBtn|renderCloseBar|extraOpened/);
  assert.doesNotMatch(css, /#extraOpenBtn|#closeBar/);
});
