/**
 * 대기 화면 레이아웃 회귀 검사 — 아래가 잘리고 스크롤되지 않던 문제.
 *
 * 두 칸(아이패드 가로)에서는 왼쪽 패널이 화면 높이에 묶여 안에서 스크롤되고,
 * 한 칸(세로·폰)에서는 문서 전체가 스크롤되어야 한다. 예전에는 min-height만 있어서
 * 내용만큼 늘어난 뒤 body의 overflow:hidden에 아래가 잘렸다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const appjs = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

const flat = (value) => value.replace(/\s+/g, ' ').trim();

/** selector의 선언 블록을 모두 찾는다(미디어 쿼리 안쪽 포함). */
function blocks(selector, source = css) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  return [...source.matchAll(re)].map((match) => flat(match[1]));
}

/** 미디어 쿼리 블록 안쪽만 잘라 낸다. */
function media(query) {
  const start = css.indexOf(`@media ${query}`);
  assert.notEqual(start, -1, `미디어 쿼리가 없습니다: ${query}`);
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(css.indexOf('{', start) + 1, i);
    }
  }
  throw new Error(`미디어 쿼리를 닫지 못했습니다: ${query}`);
}

function has(selector, declaration, source = css) {
  const needle = flat(declaration);
  return blocks(selector, source).some((body) => body.includes(needle));
}

function missing(selector, declarations, source = css) {
  return declarations.filter((declaration) => !has(selector, declaration, source));
}

test('대기 화면 두 칸 — 왼쪽 패널 높이가 화면에 묶인다', () => {
  // 예전: .shell·.pane은 min-height:100dvh, .standby는 min-height:100%뿐 → 내용만큼 늘어남.
  assert.deepEqual(
    missing('.app[data-panel="standby"] .shell', ['height: 100dvh', 'min-height: 0']),
    [],
    '두 칸 틀(.shell)이 화면 높이에 묶여야 합니다.',
  );
  assert.deepEqual(
    missing('.app[data-panel="standby"] .pane', ['height: 100%', 'min-height: 0']),
    [],
    '가운데 pane이 화면 높이에 묶여야 합니다.',
  );
  assert.deepEqual(
    missing('.app[data-panel="standby"] .side', ['height: 100%', 'min-height: 0']),
    [],
    '몬치치 쪽(.side)도 같은 높이를 써야 합니다.',
  );
  assert.deepEqual(
    missing('.standby', ['height: 100%', 'min-height: 0', 'overflow: hidden']),
    [],
    '.standby가 부모 높이를 넘지 않아야 합니다.',
  );
});

test('대기 화면 두 칸 — 왼쪽 패널이 세로 스크롤 컨테이너이고 카드가 찌그러지지 않는다', () => {
  assert.deepEqual(
    missing('.standby-left', [
      'overflow-y: auto',
      'overscroll-behavior: contain',
      'height: 100%',
      'min-height: 0',
      '-webkit-overflow-scrolling: touch',
    ]),
    [],
    '.standby-left가 화면 안에서 스크롤되어야 합니다(예전에는 overflow-y:auto여도 높이가 내용만큼 늘어 무력했다).',
  );

  // flex-shrink:0 — 스크롤 영역에서 카드가 납작하게 눌리는 대신 자연스럽게 아래로 흐른다.
  for (const selector of ['.standby-views', '.standby-view']) {
    assert.ok(
      has(selector, 'flex: 1 0 auto'),
      `${selector}는 줄어들지 않아야 합니다(flex: 1 0 auto).`,
    );
  }
});

test('대기 화면 — 한 칸(세로·폰) 레이아웃은 문서 전체가 스크롤된다', () => {
  const stacked = media('(max-width: 820px), (max-width: 1000px) and (orientation: portrait)');
  assert.ok(flat(stacked).includes('body.panel-standby { overflow: auto; }'), '한 칸에서는 body가 스크롤되어야 합니다.');
  for (const selector of ['.app[data-panel="standby"] .shell', '.app[data-panel="standby"] .pane', '.app[data-panel="standby"] .standby', '.standby-left']) {
    assert.ok(has(selector, 'height: auto', stacked), `${selector}는 한 칸에서 내용 높이를 따라야 합니다.`);
  }
});

test('대기 화면 — 가로가 짧은 화면은 다시 두 칸 + 안쪽 스크롤', () => {
  const short = media('(max-height: 520px) and (min-width: 620px)');
  assert.ok(flat(short).includes('body.panel-standby { overflow: hidden; }'), '짧은 가로에서는 body를 잠급니다.');
  assert.ok(has('.app[data-panel="standby"] .shell', 'height: 100dvh', short), '짧은 가로 셸 높이가 화면에 묶여야 합니다.');
  assert.ok(has('.app[data-panel="standby"] .pane', 'height: 100%', short), '짧은 가로 pane 높이가 셸을 따라야 합니다.');
  assert.ok(has('.app[data-panel="standby"] .standby', 'height: 100%', short), '짧은 가로 .standby 높이가 pane을 따라야 합니다.');
});

test('대기 화면 — 안내 바와 탭이 스크롤 영역 안에 함께 있다', () => {
  const left = html.slice(html.indexOf('id="standby-left"'));
  const end = left.indexOf('id="control"');
  const fixture = left.slice(0, end);
  for (const id of ['standby-tab-clock', 'standby-tab-photo', 'standby-clock', 'standby-photo', 'standby-open']) {
    assert.ok(fixture.includes(`id="${id}"`), `#${id}가 .standby-left 안에 있어야 합니다.`);
  }
  assert.ok(fixture.includes('class="standby-tabs"'), '탭 줄이 .standby-left 안에 있어야 합니다.');
});

test('대기 화면 — 탭을 바꾸면 스크롤을 맨 위로 되돌린다', () => {
  const start = appjs.indexOf('function setStandbyTab');
  assert.notEqual(start, -1, 'setStandbyTab이 없습니다.');
  const body = appjs.slice(start, appjs.indexOf('function scheduleIdleReturn', start));
  assert.ok(body.includes("$('#standby-left')"), '탭 전환 시 왼쪽 패널을 찾아야 합니다.');
  assert.ok(body.includes('scrollTop = 0'), '탭 전환 시 스크롤을 맨 위로 되돌려야 합니다.');
  assert.ok(body.includes('window.scrollTo'), '한 칸 레이아웃의 문서 스크롤도 되돌려야 합니다.');
});

test('대기 화면 — 잘림을 만드는 overflow:hidden이 스크롤 영역을 덮지 않는다', () => {
  // body는 두 칸에서 잠그되, 실제 스크롤은 .standby-left가 맡는다.
  assert.ok(flat(css).includes('body.panel-standby { overflow: hidden;'), '두 칸에서는 body 스크롤을 잠급니다.');
  // .standby가 overflow:hidden이어도 .standby-left는 auto여야 한다(위 테스트에서 확인).
  assert.ok(has('.standby', 'overflow: hidden'), '.standby는 넘친 내용을 밖으로 흘리지 않아야 합니다.');
  assert.ok(has('.standby-left', 'overflow-y: auto'), '.standby-left가 그 내용을 받아 스크롤해야 합니다.');
});
