/**
 * 사진 액자 모드 개편 · 몬치치 시간대/날씨 포즈 검사.
 * - 사진 액자를 고르면 사진이 화면을 다 쓰고, 관리 버튼은 제어판 안에만 있는지
 * - 사진 올리기·모드 전환·파일 input 터치가 제어판으로 튀지 않도록 한 가드가 있는지
 * - 사진 자체를 터치하면 제어판으로 들어가는지
 * - 하단 바의 시계·오늘 일정 1~2줄·활성 알림
 * - 시간대(서울) + 날씨(비/눈·추위) + 일정에 따른 몬치치 포즈와 추천 멘트
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness, startTestServer } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('index.html');
const appjs = read('app.js');
const css = read('style.css');

const MIN = 60 * 1000;

/** 기기 시간대와 무관하게 '서울 hh:mm'을 만든다. */
function seoulAt(hour, minute = 0, dayOffset = 0) {
  const d = new Date(Date.now() + dayOffset * 86400000);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), hour - 9, minute);
}

function dayKey(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const POSES = ['water', 'read', 'lunch', 'workout', 'dinner', 'relax', 'sleep', 'cold', 'rain'];

/* ---------------------------------------------------- HTML 중첩 검사(의존성 없이) */

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/**
 * index.html에서 id로 요소 하나를 찾아 그 요소와 조상 목록을 돌려준다.
 * 조상의 hidden은 "이 요소가 [hidden] 안에 있는가"를 정적으로 보기 위한 것이다.
 * 반환: { tag, id, hidden, ancestors: [{ tag, id, hidden }] } 또는 null
 */
function locateElement(source, id) {
  const cleaned = source.replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  const tagRe = /<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  let match;
  while ((match = tagRe.exec(cleaned))) {
    const [, closing, rawName, rawAttrs] = match;
    const tag = rawName.toLowerCase();
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].tag === tag) { stack.length = i; break; }
      }
      continue;
    }
    const idMatch = /\bid\s*=\s*"([^"]+)"/.exec(rawAttrs);
    const element = {
      tag,
      id: idMatch ? idMatch[1] : '',
      hidden: /\shidden(?=[\s/>=]|$)/.test(` ${rawAttrs}`),
    };
    if (element.id === id) return { ...element, ancestors: stack.slice() };
    if (!/\/\s*$/.test(rawAttrs) && !VOID_TAGS.has(tag)) stack.push(element);
  }
  return null;
}

/** index.html의 모든 <input type="file"> id */
function fileInputIds(source) {
  return [...source.matchAll(/<input\b((?:"[^"]*"|[^>])*)>/g)]
    .filter((m) => /\btype\s*=\s*"file"/.test(m[1]))
    .map((m) => (/\bid\s*=\s*"([^"]+)"/.exec(m[1]) || [])[1])
    .filter(Boolean);
}

/* ------------------------------------------------------------ 화면 구조 */

test('사진 액자 모드 — 사진이 화면을 다 쓰고 관리 버튼은 제어판 안에 있다', () => {
  const photoView = html.slice(html.indexOf('id="standby-photo"'), html.indexOf('<!-- ------------------------------------------------------------ 제어판 -->'));
  assert.ok(photoView.length > 0, '사진 액자 보기가 없습니다.');
  // 액자 화면에는 사진·하단 바만 — 사진 올리기/관리 행은 없다.
  assert.ok(!photoView.includes('id="frame-add"'), '액자 화면에 사진 올리기 버튼이 남아 있습니다.');
  assert.ok(!photoView.includes('id="frame-manage"'), '액자 화면에 사진 관리 목록이 남아 있습니다.');
  assert.ok(!photoView.includes('frame-actions'), '액자 화면에 관리 버튼 줄이 남아 있습니다.');
  // 하단 바: 시계·일정·알림·모드 전환
  for (const id of ['frame-footer', 'frame-clock', 'frame-date', 'frame-agenda', 'frame-alerts', 'frame-mode-switch']) {
    assert.ok(photoView.includes(`id="${id}"`), `액자 하단 바에 #${id}가 없습니다.`);
  }
  assert.ok(/id="frame-mode-switch"[^>]*data-act="standby:tab"[^>]*data-tab="clock"/.test(photoView), '모드 전환 버튼이 일정 모드로 연결되지 않았습니다.');

  // 사진 자체를 터치하면 제어판으로 (하단 바·화살표는 각자 data-act를 가진다)
  assert.ok(/id="frame-open"[^>]*data-act="frame:open-control"/.test(photoView), '사진 터치가 제어판으로 연결되지 않았습니다.');
  assert.ok(css.includes('.frame-open'), '사진 위 제어판 열기 버튼 스타일이 없습니다.');
  assert.ok(/id="frame-prev"[^>]*data-act="frame:prev"/.test(photoView), '이전 사진 버튼이 없습니다.');
  assert.ok(/id="frame-next"[^>]*data-act="frame:next"/.test(photoView), '다음 사진 버튼이 없습니다.');

  // 관리 도구는 제어판의 '액자 사진' 섹션 안에 있다.
  const control = html.slice(html.indexOf('id="frame-control"'), html.indexOf('id="sec-agent-title"'));
  for (const id of ['frame-add', 'frame-interval', 'frame-list', 'frame-list-empty', 'frame-view-btn']) {
    assert.ok(control.includes(`id="${id}"`), `제어판 액자 사진 섹션에 #${id}가 없습니다.`);
  }
});

test('사진 액자 모드 — 왼쪽 위 “사진 수정” 버튼이 사진을 가리지 않고 #frame-open보다 위에 있다', () => {
  const photoView = html.slice(html.indexOf('id="standby-photo"'), html.indexOf('<!-- ------------------------------------------------------------ 제어판 -->'));
  const editAt = photoView.indexOf('id="frame-edit-btn"');
  assert.ok(editAt > photoView.indexOf('id="frame"'), '#frame-edit-btn이 #frame 안에 없습니다.');
  assert.ok(editAt < photoView.indexOf('id="frame-footer"'), '#frame-edit-btn이 사진(#frame) 밖에 있습니다.');
  assert.ok(/id="frame-edit-btn"[^>]*data-act="frame:edit"/.test(photoView), '#frame-edit-btn이 data-act="frame:edit"로 연결되지 않았습니다.');
  assert.ok(photoView.includes('사진 수정'), '버튼 글자 “사진 수정”이 없습니다.');

  // 스타일 — 왼쪽 위·작은 반투명 알약·흰 글씨, 그리고 사진을 덮은 #frame-open(z-index: 1)보다 위.
  const cssAt = css.indexOf('.frame-edit {');
  assert.ok(cssAt >= 0, 'style.css에 .frame-edit 규칙이 없습니다.');
  const editCss = css.slice(cssAt, css.indexOf('}', cssAt) + 1);
  const openAt = css.indexOf('.frame-open {');
  const openCss = css.slice(openAt, css.indexOf('}', openAt) + 1);
  assert.match(openCss, /z-index:\s*1/, '#frame-open의 z-index가 1이 아니게 바뀌었습니다.');
  for (const [pattern, why] of [
    [/top:\s*14px/, '왼쪽 위(top:14px)에 있지 않습니다.'],
    [/left:\s*14px/, '왼쪽 위(left:14px)에 있지 않습니다.'],
    [/z-index:\s*3/, 'z-index: 3이 아니라 #frame-open과 겹칩니다.'],
    [/position:\s*absolute/, '사진 위에 겹쳐 놓이지 않습니다.'],
    [/rgba\(20, 24, 28, \.42\)/, '반투명 배경(rgba(20, 24, 28, .42))이 아닙니다.'],
    [/backdrop-filter:\s*blur\(8px\)/, 'backdrop-filter: blur(8px)가 없습니다.'],
    [/color:\s*#fff/, '흰 글씨가 아닙니다.'],
    [/border-radius:\s*999px/, '알약 모양이 아닙니다.'],
  ]) {
    assert.match(editCss, pattern, why);
  }
  // 접근성 — 터치 영역이 작아도 무엇을 하는지 읽을 수 있어야 한다.
  const editTag = photoView.slice(editAt, photoView.indexOf('>', editAt) + 1);
  assert.match(editTag, /aria-label="[^"]+"/, '버튼에 aria-label이 없습니다.');
});

test('사진 액자 모드 — “사진 수정”을 누르면 제어판의 액자 사진으로 부드럽게 이동한다', async () => {
  const { sandbox, document, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;

  // 액자를 보던 중에 누르는 버튼이다.
  HH.setPanel('standby');
  HH.setStandbyTab('photo');

  const scrolled = [];
  byId.get('frame-control').scrollIntoView = (options) => scrolled.push(options);
  let focused = 0;
  byId.get('frame-add').focus = () => { focused += 1; };

  await HH.handleAction('frame:edit', byId.get('frame-edit-btn'));

  assert.equal(HH.panel, 'control', '제어판으로 전환되지 않았습니다.');
  assert.equal(byId.get('control').hidden, false, '#control이 보이지 않습니다.');
  assert.equal(byId.get('standby').hidden, true, '#standby가 그대로 남아 있습니다.');
  assert.equal(scrolled.length, 1, '#frame-control로 스크롤하지 않았습니다.');
  assert.equal(scrolled[0].behavior, 'smooth', '부드러운 스크롤이 아닙니다.');
  assert.equal(scrolled[0].block, 'start', '섹션 처음으로 맞추지 않았습니다.');
  assert.equal(focused, 1, '사진 올리기 버튼에 초점을 주지 않았습니다.');

  // 제어판 위에 붙은 상단 바(.topbar)가 섹션 제목·'사진 올리기'를 가리지 않게 그 높이만큼 띄운다.
  const originalQuerySelector = document.querySelector;
  document.querySelector = (selector) => (
    selector === '.topbar'
      ? { getBoundingClientRect: () => ({ height: 106.2 }) }
      : originalQuerySelector.call(document, selector)
  );
  await HH.handleAction('frame:edit', byId.get('frame-edit-btn'));
  document.querySelector = originalQuerySelector;
  assert.equal(byId.get('frame-control').style.scrollMarginTop, '120px', '상단 바 높이만큼 섹션을 띄우지 않았습니다.');

  // 스크롤 위치가 없는 환경(가짜 DOM·구형 브라우저)에서도 터지지 않는다.
  delete byId.get('frame-control').scrollIntoView;
  await HH.handleAction('frame:edit', byId.get('frame-edit-btn'));
  assert.equal(HH.panel, 'control');
});

test('사진 액자 모드 — 터치 전파 가드가 살아 있다(제어판으로 튀지 않게)', () => {
  // 파일 input의 click()이 #standby-left까지 올라가 제어판을 열던 문제
  assert.ok(appjs.includes("$('#frame-file')?.addEventListener('click'"), '파일 input click 전파 차단이 없습니다.');
  const guard = appjs.slice(appjs.indexOf("$('#standby-left')?.addEventListener('click'"));
  const guardBody = guard.slice(0, guard.indexOf('});'));
  assert.match(guardBody, /closest\('\[data-act\], \[data-no-control\], button, a, input, label, select, textarea, option'\)/, '조작 요소 가드가 없습니다.');
  assert.match(guardBody, /closest\('\.frame-footer'\)/, '하단 바 가드가 없습니다.');
  assert.match(guardBody, /state\.standbyTab === 'photo'/, '사진 모드 빈 곳 가드가 없습니다.');
  // 모드 전환·이전/다음은 data-act로 처리되어 handleAction에서 끝난다(제어판으로 가지 않는다).
  for (const act of ['standby:tab', 'frame:prev', 'frame:next', 'frame:add', 'frame:edit']) {
    assert.ok(appjs.includes(`case '${act}':`), `handleAction에 '${act}' 분기가 없습니다.`);
  }
});

test('사진 올리기 — #frame-file이 [hidden] 조상 밖에 있다(제어판에서 창이 열린다)', () => {
  const frameFile = locateElement(html, 'frame-file');
  assert.ok(frameFile, 'index.html에 #frame-file이 없습니다.');
  assert.equal(frameFile.tag, 'input', '#frame-file은 <input>이어야 합니다.');

  // display:none인 조상 안에 있으면 iOS Safari·Android WebView가 .click()으로 파일 선택창을 열지 않는다.
  const hiddenAncestors = frameFile.ancestors.filter((a) => a.hidden).map((a) => a.id || a.tag);
  assert.deepEqual(hiddenAncestors, [], `#frame-file이 [hidden] 조상(${hiddenAncestors.join(', ')}) 안에 있어 사진 고르기 창이 열리지 않습니다.`);

  // 제어판(#control)에서도 대기 화면(#standby)에서도 숨김 조상이 되지 않도록 몸통 바깥에 둔다.
  for (const id of ['standby-photo', 'standby', 'control', 'app']) {
    assert.ok(!frameFile.ancestors.some((a) => a.id === id), `#frame-file이 #${id} 안에 있습니다 — ${id} 바깥으로 옮겨야 합니다.`);
  }

  // .sr-only는 display:none/visibility:hidden이 아니라 1px 클립이어야 .click()이 산다.
  const srOnlyAt = css.indexOf('.sr-only');
  assert.ok(srOnlyAt >= 0, 'style.css에 .sr-only 규칙이 없습니다.');
  const srOnly = css.slice(srOnlyAt, css.indexOf('}', srOnlyAt) + 1);
  assert.ok(!/display\s*:\s*none/.test(srOnly), '.sr-only가 display:none이면 iOS Safari가 파일 선택창을 열지 않습니다.');
  assert.ok(!/visibility\s*:\s*hidden/.test(srOnly), '.sr-only가 visibility:hidden이면 파일 선택창이 열리지 않습니다.');
});

test('사진 올리기 — 제어판의 사진 올리기가 #frame-file을 연다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;
  const file = byId.get('frame-file');
  const opened = [];
  // 터치로 여는 창은 .click() 한 번 — 숨은 조상 없이 input이 살아 있으면 이 호출이 창을 연다.
  file.click = () => opened.push('click');
  await HH.handleAction('frame:add', byId.get('frame-add'));
  assert.deepEqual(opened, ['click'], '제어판의 사진 올리기가 파일 선택창을 열지 않았습니다.');
});

test('파일 input 감사 — 화면에서 여는 파일 input이 숨은 조상 안에 있지 않다', () => {
  const ids = fileInputIds(html);
  assert.ok(ids.includes('frame-file'), 'index.html에서 #frame-file을 찾지 못했습니다.');
  assert.ok(ids.includes('timetree-ics-file'), 'index.html에서 #timetree-ics-file을 찾지 못했습니다.');

  // 제어판(#control)은 열 때 app.js가 hidden을 풀고, 타임트리 .ics 입력은 모드를 'ics'로 고를 때
  // #timetree-pane-ics의 hidden을 푼다(사용자가 보이는 입력을 직접 누르므로 문제 없음).
  // 그 밖의 숨은 조상은 회귀로 본다 — 영구히 숨은 컨테이너에 넣으면 파일 선택창이 열리지 않는다.
  const runtimeToggled = {
    control: /control\.hidden\s*=\s*next/, // if (control) control.hidden = next !== 'control'
    'timetree-pane-ics': /ics\.hidden\s*=\s*mode/, // if (ics) ics.hidden = mode !== 'ics'
  };
  for (const id of ids) {
    const info = locateElement(html, id);
    assert.ok(info, `#${id}를 index.html에서 찾지 못했습니다.`);
    const hiddenAncestors = info.ancestors.filter((a) => a.hidden).map((a) => a.id || a.tag);
    const unexpected = hiddenAncestors.filter((name) => !(runtimeToggled[name] && runtimeToggled[name].test(appjs)));
    assert.deepEqual(unexpected, [], `#${id}이 [hidden] 조상(${unexpected.join(', ')}) 안에 있습니다 — 파일 선택창이 열리지 않습니다.`);
  }
});

test('사진 액자 모드 — 전체 화면 규칙과 하단 바 스타일이 있다', () => {
  for (const needle of ['body.frame-photo .app[data-panel="standby"] .shell', 'body.frame-photo .standby-tabs', '.frame-footer', '.frame-clock', '.frame-agenda', '.frame-alert', '.frame-mode']) {
    assert.ok(css.includes(needle), `style.css에 ${needle} 규칙이 없습니다.`);
  }
  const photoShell = css.slice(css.indexOf('body.frame-photo .app[data-panel="standby"] .shell'), css.indexOf('}', css.indexOf('body.frame-photo .app[data-panel="standby"] .shell')));
  assert.match(photoShell, /grid-template-columns:\s*minmax\(0, 1fr\)/, '사진 모드에서 몬치치 자리를 내주지 않습니다.');
});

/* -------------------------------------------------------------- 동작 */

test('사진 액자 모드 — 탭을 고르면 전체 화면 표시가 켜지고 돌아오면 꺼진다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;
  const body = sandbox.document.body;

  HH.setStandbyTab('photo');
  assert.equal(HH.state.standbyTab, 'photo');
  assert.equal(byId.get('app').dataset.standbyTab, 'photo');
  assert.equal(body.classList.contains('frame-photo'), true, 'body.frame-photo가 켜지지 않았습니다.');

  HH.setStandbyTab('clock');
  assert.equal(byId.get('app').dataset.standbyTab, 'clock');
  assert.equal(body.classList.contains('frame-photo'), false, '일정 모드로 돌아왔는데 frame-photo가 남아 있습니다.');

  // 제어판으로 가면 사진 모드 표시는 꺼진다(대기 화면이 아니므로).
  HH.setStandbyTab('photo');
  HH.setPanel('control');
  assert.equal(body.classList.contains('frame-photo'), false);
  HH.setPanel('standby');
  assert.equal(body.classList.contains('frame-photo'), true);
});

test('사진 액자 모드 — 하단 바에 오늘 일정 1~2줄과 활성 알림만 보여 준다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;

  HH.applyStandby({
    date: dayKey(0),
    dday: [],
    schedule: {
      date: dayKey(0),
      events: [
        { id: 'e1', title: '디지털 리뷰 미팅', date: dayKey(0), time: '09:00' },
        { id: 'e2', title: '저녁 약속', date: dayKey(0), time: '19:00' },
        { id: 'e3', title: '병원', date: dayKey(0), time: '15:00' },
      ],
    },
    photos: [],
  });

  const agenda = byId.get('frame-agenda').innerHTML;
  assert.ok(agenda.includes('09:00') && agenda.includes('디지털 리뷰 미팅'), agenda);
  assert.ok(agenda.includes('15:00') && agenda.includes('병원'), agenda);
  assert.ok(!agenda.includes('저녁 약속'), '일정은 두 줄까지만 보여야 합니다.');
  assert.ok(agenda.includes('외 1개'), '남은 일정 수를 알려 주지 않습니다.');

  // 일정이 없으면 조용한 안내 한 줄
  HH.applyStandby({ date: dayKey(0), dday: [], schedule: { date: dayKey(0), events: [] }, photos: [] });
  assert.match(byId.get('frame-agenda').innerHTML, /일정이 없어요/);

  // 활성 알림 — 챙길 타이머가 있으면 알약으로
  const now = Date.now();
  HH.state.timers.feeding.lastRecordedAt = new Date(now - 185 * MIN).toISOString();
  HH.state.timers.feeding.nextDueAt = new Date(now - 5 * MIN).toISOString();
  HH.state.timerAlerts = HH.localAlerts(now);
  HH.renderStandby(now);
  const alerts = byId.get('frame-alerts').innerHTML;
  assert.ok(alerts.includes('수유'), alerts);
  assert.ok(alerts.includes('지남'), alerts);
  assert.equal(byId.get('frame-alerts').hidden, false);
  assert.ok(alerts.includes('data-act="panel:control"'), '알림을 누르면 제어판으로 가야 합니다.');

  // 알림이 없으면 자리를 차지하지 않는다.
  HH.state.timers.feeding.nextDueAt = new Date(now + 120 * MIN).toISOString();
  HH.state.timerAlerts = [];
  HH.renderStandby(now);
  assert.equal(byId.get('frame-alerts').hidden, true);
});

test('사진 액자 모드 — 하단 시계는 서울 기준으로 흐른다', async () => {
  const { sandbox, byId } = createHarness(html);
  const HH = sandbox.HomeHub;
  HH.renderStandby(seoulAt(7, 5));
  assert.equal(byId.get('frame-clock').textContent, '07:05');
  assert.match(byId.get('frame-date').textContent, /월 .*일 .*요일/);
});

test('사진 액자 모드 — 제어판의 액자 사진 섹션에서 액자로 돌아온다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;

  HH.setPanel('control');
  HH.openFrameView();
  assert.equal(HH.panel, 'standby');
  assert.equal(HH.state.standbyTab, 'photo');
  assert.equal(byId.get('standby-photo').hidden, false);
  assert.equal(sandbox.document.body.classList.contains('frame-photo'), true);
});

/* ------------------------------------------------ 몬치치 시간대·날씨 포즈 */

test('몬치치 포즈 — 시간대별로 9장이 제자리에 있다', async () => {
  const { sandbox } = createHarness(html);
  const HH = sandbox.HomeHub;

  const cases = [
    [6, 'water'], [9, 'water'],
    [10, 'read'], [11, 'read'], [14, 'read'], [15, 'read'],
    [12, 'lunch'], [13, 'lunch'],
    [16, 'workout'], [17, 'workout'],
    [18, 'dinner'], [19, 'dinner'],
    [20, 'relax'], [22, 'relax'],
    [23, 'sleep'], [2, 'sleep'], [5, 'sleep'],
  ];
  for (const [hour, pose] of cases) {
    assert.equal(HH.poseIdForHour(hour), pose, `${hour}시 포즈`);
  }

  // 날씨를 모르면 시간대 포즈만 본다.
  HH.state.weather = { temp: null, cond: '맑음', icon: 'clear' };
  assert.equal(HH.monchPoseFor(seoulAt(7)).id, 'water');
  assert.equal(HH.monchPoseFor(seoulAt(20)).id, 'relax');
});

test('몬치치 포즈 — 비·눈이면 우산, 추우면 잠바(아침·외출), 그 밖에는 시간대', async () => {
  const { sandbox } = createHarness(html);
  const HH = sandbox.HomeHub;

  HH.state.weather = { temp: 20, cond: '비', icon: 'rain' };
  assert.equal(HH.monchPoseFor(seoulAt(13)).id, 'rain');
  assert.match(HH.monchPoseFor(seoulAt(13)).advice, /우산 챙겨서 나가세요/);

  HH.state.weather = { temp: 20, cond: '많은 눈', icon: 'snow' };
  assert.equal(HH.monchPoseFor(seoulAt(13)).id, 'rain');

  HH.state.weather = { temp: 4, cond: '맑음', icon: 'clear' };
  // 아침 06~11시는 추위 포즈
  assert.equal(HH.monchPoseFor(seoulAt(7)).id, 'cold');
  assert.match(HH.monchPoseFor(seoulAt(7)).advice, /따뜻한 잠바/);
  // 한낮에는 시간대 포즈
  assert.equal(HH.monchPoseFor(seoulAt(13)).id, 'lunch');
  // 영하 권이면 언제든
  HH.state.weather = { temp: 2, cond: '맑음', icon: 'clear' };
  assert.equal(HH.monchPoseFor(seoulAt(13)).id, 'cold');

  // 10도 이하 + 두 시간 안 외출 일정 = 잠바
  HH.state.weather = { temp: 8, cond: '맑음', icon: 'clear' };
  HH.applyStandby({
    date: dayKey(0),
    dday: [],
    schedule: { date: dayKey(0), events: [{ id: 'e1', title: '유치원', date: dayKey(0), time: '15:00' }] },
    photos: [],
  });
  const outing = HH.monchPoseFor(seoulAt(14, 10));
  assert.equal(outing.id, 'cold', '외출 일정이 있는 추운 날은 잠바 포즈여야 합니다.');
  assert.equal(outing.src, 'assets/poses/monchhichi-cold.png');

  // 먼 일정은 잠바를 앞당기지 않는다.
  HH.applyStandby({
    date: dayKey(0),
    dday: [],
    schedule: { date: dayKey(0), events: [{ id: 'e2', title: '저녁 약속', date: dayKey(0), time: '19:00' }] },
    photos: [],
  });
  assert.equal(HH.monchPoseFor(seoulAt(14, 10)).id, 'read');

  // 11도 이상이면 잠바가 아니다.
  HH.state.weather = { temp: 12, cond: '맑음', icon: 'clear' };
  assert.equal(HH.monchPoseFor(seoulAt(7)).id, 'water');
});

test('몬치치 포즈 — 화면 이미지와 추천 멘트가 바뀐다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;

  HH.state.weather = { temp: 20, cond: '맑음', icon: 'clear' };
  HH.applyStandby({ date: dayKey(0), dday: [], schedule: { date: dayKey(0), events: [] }, photos: [] });
  const pose = HH.applyMascotPose(seoulAt(12, 30));
  assert.equal(pose.id, 'lunch');
  assert.equal(byId.get('mascot-img').getAttribute('src'), 'assets/poses/monchhichi-lunch.png');
  assert.equal(byId.get('mascot-img').getAttribute('data-pose'), 'lunch');
  assert.match(byId.get('mascot-img').alt || '', /점심/);

  // 추운 아침에는 잠바 포즈와 "따뜻한 잠바" 멘트가 준비된다(제어판 포즈).
  HH.state.weather = { temp: 3, cond: '맑음', icon: 'clear' };
  const cold = HH.monchPoseFor(seoulAt(7, 30));
  assert.equal(cold.id, 'cold');
  assert.match(cold.advice, /따뜻한 잠바/);

  // 세탁이 끝났으면 대기 화면에는 원래 몬치치가 그대로 있고 빨래 안내를 말한다.
  HH.state.washer.status = 'done';
  HH.setPanel('standby');
  HH.setStandbyBubble(seoulAt(7, 30));
  assert.equal(byId.get('mascot-img').getAttribute('src'), 'assets/monchhichi-cutout.png');
  assert.match(byId.get('bubble-text').textContent, /빨래/);
  HH.state.washer.status = 'idle';
});

test('몬치치 톡 — 제어판은 기본 포즈, 대기 화면은 지금 초상을 지킨다', async () => {
  const { sandbox, byId } = createHarness(html);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const HH = sandbox.HomeHub;
  HH.setPanel('control');
  HH.state.weather = { temp: 20, cond: '맑음', icon: 'clear' };
  HH.applyMascotPose(seoulAt(12));
  assert.equal(byId.get('mascot-img').getAttribute('data-pose'), 'lunch');

  HH.mascotBoop();
  assert.equal(byId.get('mascot-img').getAttribute('src'), 'assets/monchhichi-cutout.png');
  assert.equal(byId.get('mascot-img').getAttribute('data-pose'), 'base');
  assert.ok(String(byId.get('bubble-text').textContent || '').length > 0);

  // 대기 화면에서는 지금 초상(낮이면 원래 몬치치)을 그대로 두고 말풍선만 반응한다.
  HH.setPanel('standby');
  HH.applyStandbySituation(seoulAt(13));
  const before = byId.get('mascot-img').getAttribute('src');
  assert.equal(before, 'assets/monchhichi-cutout.png');
  HH.mascotBoop();
  assert.equal(byId.get('mascot-img').getAttribute('src'), before);
  assert.equal(byId.get('mascot-img').getAttribute('data-situation'), 'day');
});

test('몬치치 포즈 — 9장이 assets/poses에 있고 서버가 내보낸다', async (t) => {
  for (const pose of POSES) {
    const file = path.join(root, 'assets', 'poses', `monchhichi-${pose}.png`);
    assert.ok(fs.existsSync(file), `assets/poses/monchhichi-${pose}.png가 없습니다.`);
    assert.ok(fs.statSync(file).size > 10 * 1024, `${pose} 이미지가 비어 있습니다.`);
  }
  // 원본 폴백은 그대로 둔다.
  assert.ok(fs.existsSync(path.join(root, 'assets', 'monchhichi.png')), '기본 폴백 이미지가 사라졌습니다.');

  const server = await startTestServer();
  t.after(() => server.close());
  for (const pose of ['water', 'cold', 'rain']) {
    const res = await fetch(`${server.base}/assets/poses/monchhichi-${pose}.png`);
    assert.equal(res.status, 200, `/assets/poses/monchhichi-${pose}.png가 200이 아닙니다.`);
    assert.equal(res.headers.get('content-type'), 'image/png');
  }
  // assets 밖으로 나가는 요청은 막힌다.
  const escape = await fetch(`${server.base}/assets/../lib/app.mjs`);
  assert.notEqual(escape.status, 200);
});

test('액자 사진 — 어떤 비율의 사진이든 액자 안에 잘리지 않고 다 보인다', () => {
  const photoView = html.slice(html.indexOf('id="standby-photo"'), html.indexOf('<!-- ------------------------------------------------------------ 제어판 -->'));
  // 사진 뒤에 같은 사진의 흐린 배경이 있어, 세로 사진을 가로 액자에 띄워도 양옆이 비지 않는다.
  assert.ok(photoView.includes('id="frame-backdrop"'), '액자에 사진 배경(#frame-backdrop)이 없습니다.');
  assert.ok(photoView.indexOf('id="frame-backdrop"') < photoView.indexOf('id="frame-photo"'), '사진 배경이 사진보다 뒤(먼저)에 있어야 합니다.');

  // 사진은 액자에 absolute+inset:0 으로 딱 맞춘다.
  //  - 액자 모드에서 .frame의 height가 auto라서(높이를 flex로 받는다) height:100%가 풀리지 않는다.
  //    그대로 두면 세로 사진이 제 비율 높이(액자보다 몇 배 큼)로 커져 overflow: hidden에 위쪽만 남는다.
  const at = css.indexOf('.frame-photo {');
  assert.ok(at >= 0, 'style.css에 .frame-photo 규칙이 없습니다.');
  const rule = css.slice(at, css.indexOf('}', at) + 1);
  assert.match(rule, /position:\s*absolute/, '사진이 액자 안에서 absolute로 놓이지 않습니다.');
  assert.match(rule, /inset:\s*0/, '사진이 액자에 inset:0으로 맞춰지지 않습니다.');
  assert.match(rule, /object-fit:\s*contain/, '사진을 잘라내지 않고 다 보여 주려면 object-fit: contain이어야 합니다.');
  assert.ok(!/object-fit:\s*cover/.test(rule), 'object-fit: cover는 세로 사진의 위·아래를 잘라 냅니다.');

  // 사진 배경도 같은 자리를 채우고, 액자는 여전히 넘치는 부분을 자른다(둥근 모서리 유지).
  assert.ok(css.includes('.frame-backdrop'), 'style.css에 .frame-backdrop 규칙이 없습니다.');
  const frameAt = css.indexOf('.frame {');
  const frameRule = css.slice(frameAt, css.indexOf('}', frameAt) + 1);
  assert.match(frameRule, /overflow:\s*hidden/, '.frame이 넘치는 사진을 자르지 않습니다.');
  assert.match(frameRule, /position:\s*relative/, '.frame이 사진의 기준(position: relative)이 아닙니다.');
});
