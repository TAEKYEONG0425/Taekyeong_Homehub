// 예약 · 작업 탭 정리 + 설정 맨 밑 이동 회귀 테스트 — Node 내장만 사용. Run: npm test
//
// 태경 님 요청(2026-12-12):
//  ① [예약 · 작업] 탭에서는 [실행 작업 보기]·[구글 캘린더 가져오기]를 없애고,
//     남은 [예약 목록 보기]는 기본 접힘으로 둔다(탭 첫 화면이 깔끔하게).
//  ② [실행 작업 보기]·[구글 캘린더 가져오기]는 설정 화면(#tab-settings) 맨 밑으로 옮기고
//     둘 다 기본 접힘(details 에 open 없음 · jobsBody hidden)으로 둔다.
//  ③ DOM 을 옮겨도 화면(app.js) 배선 — .ics 파싱 버튼/입력, 실행 작업 토글·새로고침·목록 렌더,
//     예약 목록 토글 — 이 그대로 살아 있어야 한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');

// 탭 하나의 마크업만 잘라 낸다 — 섹션 id 부터 다음 tabpage 시작(마지막 탭이면 </main>) 전까지.
function tabBlock(id) {
  const start = html.indexOf(`id="${id}"`);
  assert.ok(start >= 0, `#${id} 섹션이 없습니다`);
  const next = html.indexOf('<section id="tab-', start + 10);
  const end = next >= 0 && next < html.indexOf('</main>', start) ? next : html.indexOf('</main>', start);
  assert.ok(end > start, `#${id} 블록 끝을 찾지 못했습니다`);
  return html.slice(start, end);
}

// ---- ① 예약 · 작업 탭 ---------------------------------------------------------
test('예약 · 작업 탭에서 [실행 작업 보기]·[구글 캘린더 가져오기]가 빠졌다', () => {
  const work = tabBlock('tab-work');
  assert.doesNotMatch(work, /id="jobsToggle"/, '실행 작업 토글이 아직 예약 · 작업 탭에 있음');
  assert.doesNotMatch(work, /id="jobsBody"/, '실행 작업 본문이 아직 예약 · 작업 탭에 있음');
  assert.doesNotMatch(work, /id="jobList"/);
  assert.doesNotMatch(work, /id="jobRefreshBtn"/);
  assert.doesNotMatch(work, /id="icsText"/, '.ics 입력칸이 아직 예약 · 작업 탭에 있음');
  assert.doesNotMatch(work, /id="icsBtn"/, '.ics 파싱 버튼이 아직 예약 · 작업 탭에 있음');
  assert.doesNotMatch(work, /id="icsOut"/);
  assert.doesNotMatch(work, /(구글 캘린더|Google Calendar) 가져오기/, '가져오기 섹션 제목이 남아 있음');
  // 채널 관리·예약 목록은 이 탭에 그대로 남는다
  assert.match(work, /id="channelAdmin"/);
  assert.match(work, /id="bookingsToggle"/);
});

test('예약 · 작업 탭의 [예약 목록 보기]는 기본 접힘', () => {
  const work = tabBlock('tab-work');
  const btn = /<button id="bookingsToggle"[^>]*>/.exec(work);
  assert.ok(btn, '예약 목록 토글이 없음');
  assert.match(btn[0], /aria-expanded="false"/, '기본이 펼침(aria-expanded=true)');
  const body = /<div id="bookingsBody"[^>]*>/.exec(work);
  assert.ok(body, '예약 목록 본문이 없음');
  assert.match(body[0], /\bhidden\b/, '본문에 hidden 이 없어 처음부터 펼쳐져 보임');
  assert.match(work, /id="bookingsToggleText">\s*예약 목록 보기\s*</, '닫힌 상태 글자가 [예약 목록 보기]가 아님');
  // 화면도 처음에 접힌 상태로 시작한다
  assert.match(app, /setBookingsOpen\(false\)/, 'setBookingsOpen(false) 초기 호출이 없음');
  assert.doesNotMatch(app, /setBookingsOpen\(true\)/, '기본 펼침 호출이 남아 있음');
});

// ---- ② 설정 맨 밑 ------------------------------------------------------------
test('설정 화면 맨 밑에 [실행 작업 보기]·[구글 캘린더 가져오기]가 기본 접힘으로 있다', () => {
  const set = tabBlock('tab-settings');
  assert.match(set, /id="jobsToggle"/, '설정에 실행 작업 토글이 없음');
  assert.match(set, /id="jobsBody"/);
  assert.match(set, /id="icsText"/, '설정에 .ics 입력칸이 없음');
  assert.match(set, /id="icsBtn"/);
  // 설정 폼·채널 파트너 계정 카드 뒤 = 설정 화면 맨 밑
  assert.ok(set.indexOf('id="settingsForm"') < set.indexOf('id="jobsToggle"'), '설정 폼보다 위에 있음');
  assert.ok(set.indexOf('id="partnerAccounts"') < set.indexOf('id="jobsToggle"'), '파트너 계정보다 위에 있음');
  assert.ok(set.indexOf('id="jobsToggle"') < set.indexOf('id="icsText"'), '실행 작업 → 캘린더 가져오기 순서가 아님');
  // 실행 작업: 토글 닫힘 + 본문 hidden
  const jbtn = /<button id="jobsToggle"[^>]*>/.exec(set);
  assert.ok(jbtn, '실행 작업 토글이 없음');
  assert.match(jbtn[0], /aria-expanded="false"/, '실행 작업이 기본 펼침');
  const jbody = /<div id="jobsBody"[^>]*>/.exec(set);
  assert.match(jbody[0], /\bhidden\b/, '실행 작업 본문에 hidden 이 없음');
  // 캘린더 가져오기: <details> 에 open 없음
  const det = /<details[^>]*>/.exec(set);
  assert.ok(det, '캘린더 가져오기 details 가 없음');
  assert.equal(det[0], '<details>', `details 에 open 속성이 남아 있음: ${det[0]}`);
  assert.doesNotMatch(set, /<details[^>]*\bopen\b/);
  // 화면도 처음에 접힌 상태
  assert.match(app, /setJobsOpen\(false\)/, 'setJobsOpen(false) 초기 호출이 없음');
  assert.doesNotMatch(app, /setJobsOpen\(true\)/, '기본 펼침 호출이 남아 있음');
});

test('옮긴 두 섹션은 주소 끝 #settings 로 연 설정 화면에서 닿는다', () => {
  // 웹 서브 탭에서는 설정을 뺐지만(헤밀 앱 하단 [설정]과 겹침), #settings 로는 열린다
  assert.match(app, /function openHashTab\(\)/);
  assert.match(app, /location\.hash/);
  assert.match(app, /'settings'/, '#settings 해시 처리 없음');
  assert.match(app, /addEventListener\('hashchange', openHashTab\)/);
  assert.match(app, /\nopenHashTab\(\);/, '첫 로드에서 해시를 보지 않음');
  assert.match(app, /page\.classList\.add\('active'\)/);
});

// ---- ③ DOM 이동 뒤 배선 ------------------------------------------------------
test('DOM 을 옮겨도 실행 작업·.ics·예약 목록 배선이 살아 있다', () => {
  // .ics 가져오기
  assert.match(app, /\$\('#icsBtn'\)\.onclick/, '.ics 파싱 버튼 배선이 끊김');
  assert.match(app, /\$\('#icsText'\)\.value/);
  assert.match(app, /\$\('#icsOut'\)\.innerHTML/);
  assert.match(app, /\/api\/calendar\/ics/);
  // 실행 작업 보기
  assert.match(app, /\$\('#jobsToggle'\)\.onclick/);
  assert.match(app, /\$\('#jobRefreshBtn'\)\.onclick/);
  assert.match(app, /const wrap = \$\('#jobList'\)/, '실행 작업 목록 렌더가 끊김');
  assert.match(app, /function renderChannelJobs\(anyOk\)/);
  // 펼치면 목록을 새로 받아 온다
  const toggle = app.slice(app.indexOf("$('#jobsToggle').onclick"), app.indexOf("$('#jobsToggle').onclick") + 160);
  assert.match(toggle, /if \(jobsOpen\) loadChannelJobs\(\);/);
  // 닫힌 동안 제목은 '실행 작업 N건 보기'
  assert.match(app, /'실행 작업 ' \+ channelJobs\.length \+ '건 보기'/);
  // 예약 목록 토글
  assert.match(app, /\$\('#bookingsToggle'\)\.onclick/);
  assert.match(app, /function setBookingsOpen\(open\)/);
});

// ---- ④ 캐시 버스트 -----------------------------------------------------------
test('index.html 캐시 버스트를 올렸다 (style.css·app.js 같은 버전)', () => {
  const cssV = /style\.css\?v=([0-9a-z]+)/.exec(html);
  const appV = /app\.js\?v=([0-9a-z]+)/.exec(html);
  assert.ok(cssV && appV, 'style.css/app.js 버전 쿼리가 없음');
  assert.equal(cssV[1], appV[1], 'style.css 와 app.js 캐시 버전이 어긋남');
  assert.ok(appV[1] > '20261212j', `캐시 버스트가 올라가지 않았습니다: ${appV[1]}`);
});

// ---- ⑤ 상단 요약 줄 새로고침 [↻] ------------------------------------------------
test('상단 요약 줄 오른쪽 끝에 동그란 새로고침 [↻] 가 있다', () => {
  const kpis = html.slice(html.indexOf('class="hdr-kpis"'), html.indexOf('</div>', html.indexOf('class="hdr-kpis"')));
  assert.match(kpis, /id="topRefreshBtn"/, '상단 요약 줄에 새로고침 버튼이 없음');
  // 미배정 오른쪽 = 요약 줄 맨 끝
  assert.ok(kpis.indexOf('id="kpiUnassigned"') < kpis.indexOf('id="topRefreshBtn"'), '미배정 왼쪽에 있음');
  const btn = /<button id="topRefreshBtn"[^>]*>/.exec(kpis);
  assert.ok(btn, '버튼 태그를 찾지 못함');
  assert.match(btn[0], /type="button"/);
  assert.match(btn[0], /aria-label="새로고침"/);
  // 동그란 모양·오른쪽 끝 정렬 + 로딩 회전
  const r = /(?:^|\n)\.top-refresh\{[^}]*\}/m.exec(css);
  assert.ok(r, '.top-refresh 규칙이 없음');
  assert.match(r[0], /border-radius:50%/);
  assert.match(r[0], /margin-left:auto/);
  assert.match(css, /\.top-refresh\.loading\{[^}]*animation:top-refresh-spin/);
  assert.match(css, /@keyframes top-refresh-spin\{/);
  assert.match(css, /\.top-refresh:disabled\{[^}]*opacity/);
});

test('새로고침을 누르면 loadAll() 로 바로 다시 받고, 받는 동안 회전·잠금', () => {
  const at = app.indexOf("$('#topRefreshBtn').onclick");
  assert.ok(at >= 0, '새로고침 버튼 배선이 없음');
  const body = app.slice(at, app.indexOf('};', at) + 2);
  assert.match(body, /await loadAll\(\)/, 'loadAll() 을 부르지 않음');
  assert.match(body, /classList\.add\('loading'\)/);
  assert.ok(body.indexOf("classList.add('loading')") < body.indexOf('await loadAll()'), '로딩 표시가 새로고침보다 먼저여야 함');
  assert.match(body, /finally\s*\{[^}]*classList\.remove\('loading'\)/, '끝나면 로딩 표시를 풀어야 함');
  assert.match(body, /disabled = true/);
  assert.match(body, /disabled = false/);
});
