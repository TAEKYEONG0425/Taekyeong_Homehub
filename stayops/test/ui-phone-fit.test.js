// 좁은 폰·글꼴이 큰 폰(안드로이드 WebView)에서 화면이 깨지던 2가지 — 회귀 방지 테스트. Run: npm test
//
// 태경님 지적(2026-12-13, 어머님 폰 실사진):
//  1) '예약 추가' 모달이 오른쪽으로 삐져나가 ✕·[닫기]가 화면 밖으로 나갔고,
//     키보드가 올라오면 아래쪽이 키보드에 가렸다.
//  2) 일반(큰글씨 꺼진) 4열 호실 카드에서 '301 여기어때'·'305 아고다' 배지가 호실 번호를 덮었고,
//     연장 [1시간 30분] 칩이 '1시간 3…'으로 잘렸다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');

// 선택자 하나의 선언부를 꺼낸다 — 줄 맨 앞에서 시작하는 규칙만 본다
// (미디어 블록 안에 들여쓴 규칙이나 '... .rc-top{' 처럼 앞에 다른 선택자가 붙은 규칙은 건너뛴다).
// 같은 선택자가 여러 번이면 마지막(실제로 이기는) 규칙을 쓴다.
function rule(sel) {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?:^|\\n)' + esc + '\\{([^}]*)\\}', 'g');
  let m, last = null;
  while ((m = re.exec(css))) last = m[1];
  return last || '';
}

// ---- 1) 모달: 화면 밖으로 나가지 않고, 키보드가 올라오면 그 안에서 스크롤 ----------
test('모달 상자는 폭을 넘지 않는다 (min-width:0 + max-width 제한 + 가로 스크롤 숨김)', () => {
  const box = rule('.modal-box');
  assert.ok(box, '.modal-box 규칙이 없음');
  assert.match(box, /min-width:0/, 'flex 자식 min-width:auto 때문에 내용만큼 넓어지던 문제');
  assert.match(box, /box-sizing:border-box/);
  assert.match(box, /width:100%/);
  assert.match(box, /max-width:min\(460px,100%\)/, '화면보다 넓어지지 않게 상한을 건다');
  assert.match(box, /overflow-x:hidden/, '가로 스크롤·가로 넘침 금지');
  assert.match(box, /overflow-y:auto/, '세로는 상자 안에서 스크롤');
  // 오래된 WebView를 위한 vh 폴백 + 동적 뷰포트(dvh)
  assert.match(box, /max-height:88vh/);
  assert.match(box, /max-height:min\(88dvh,100%\)/);
});

test('모달 안 입력·선택·버튼도 상자 폭을 넘지 않는다', () => {
  const form = rule('.modal-box .form');
  assert.match(form, /min-width:0/);
  assert.match(form, /max-width:100%/);
  const field = rule('.modal-box .form input,.modal-box .form select');
  assert.match(field, /width:100%/);
  assert.match(field, /max-width:100%/);
  assert.match(field, /min-width:0/);
  assert.match(field, /box-sizing:border-box/);
  assert.match(rule('.modal-box .form label'), /min-width:0/);
  assert.match(rule('.modal-box .form button'), /max-width:100%/);
  // 대실 시간(시작~종료)은 좁으면 아래로 내려간다
  assert.match(rule('.modal-box .dayuse-time'), /flex-wrap:wrap/);
});

test('모달 높이는 키보드까지 반영한 보이는 높이(--app-vv-h)를 쓰고, 넘치면 안에서 스크롤', () => {
  const modal = rule('.modal');
  assert.match(modal, /height:var\(--app-vv-h,100%\)/, '키보드가 올라온 만큼 줄어든 높이를 쓴다');
  assert.match(modal, /top:var\(--app-vv-top,0\)/, '보이는 영역의 위쪽에 맞춘다');
  assert.match(modal, /width:var\(--app-vv-w,auto\)/, '확대해도 보이는 폭을 넘지 않는다');
  assert.match(modal, /left:var\(--app-vv-left,0\)/);
  assert.match(modal, /overflow:hidden/);
  assert.match(modal, /position:fixed/);
  assert.match(modal, /inset:0/);
  // index.html 이 visualViewport 로 변수를 채운다
  assert.match(html, /--app-vv-h/, 'index.html 에 보이는 높이를 넣는 스크립트가 있어야 함');
  assert.match(html, /visualViewport/);
  assert.match(html, /addEventListener\('resize', sync\)/);
  assert.match(html, /addEventListener\('scroll', sync\)/);
});

// ---- 2) 좁은 폰 4열 카드: 호실 번호가 배지에 가리지 않는다 ----------------------
test('호실 번호는 예약처 배지에 절대 가리지 않는다', () => {
  // 첫 줄은 넘친 내용이 카드 밖으로 새지 않게 자른다
  assert.match(rule('.rc-top'), /overflow:hidden/);
  // 번호+상품 배지는 제 폭 밑으로 눌리지 않는다(min-content)
  assert.match(rule('.rc-head'), /min-width:min-content/, '번호가 제 폭보다 좁게 눌리면 배지 밑으로 깔린다');
  // 예약처 배지가 먼저 줄어들며 말줄임으로 양보한다
  const ch = rule('.rc-ch');
  assert.match(ch, /flex:0 1 auto/);
  assert.match(ch, /min-width:0/);
  assert.match(ch, /text-overflow:ellipsis/);
  assert.match(rule('body.large-text-mode #roomBoard .rc-ch'), /flex:0 1 auto/, '큰글씨 모드도 배지가 양보');
});

test('≤480px 일반 모드: 예약처 배지를 줄이고, 연장 [1시간 30분] 칩이 잘리지 않게 글씨·여백 축소', () => {
  const narrow = css.slice(css.lastIndexOf('@media (max-width:480px)'));
  assert.ok(narrow.length > 100, '좁은 폰 전용 블록이 없음');
  assert.match(narrow, /body:not\(\.large-text-mode\) \.rc-ch\{[^}]*font-size:7px/, '좁은 폰에서는 배지 글씨를 한 단계 줄인다');
  assert.match(narrow, /body:not\(\.large-text-mode\) \.rc-ch\{[^}]*max-width:52%/, '배지는 카드 폭의 절반까지만');
  assert.match(narrow, /body:not\(\.large-text-mode\) \.ext-chip\{padding:6px 4px\}/, '칩 좌우 여백 축소');
  assert.match(narrow, /\.ext-row-time \.ext-chip \.ext-lbl\{font-size:11px/, '연장 시간 글씨 축소');
  assert.match(narrow, /\.modal:not\(\.chv2-modal\):not\(\.manual-login-modal\)\{padding:10px 8px\}/, '모달 좌우 여백도 줄여 상자를 넓게');
});

// ---- 3) 캐시 버스트 통일 --------------------------------------------------------
test('style.css·모든 스크립트의 캐시 버전이 20261216c 로 같다', () => {
  const versions = [...html.matchAll(/\?v=([0-9a-z]+)/g)].map(m => m[1]);
  assert.ok(versions.length >= 10);
  for (const v of versions) assert.equal(v, '20261216c', `캐시 버전이 어긋남: ${v}`);
});
