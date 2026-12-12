// StayOps — 채널 관리 v2(카드형) 화면 회귀 테스트 (2026-12-12 태경 님 확정).
//
// 확정 시안: stayops-shots/spacious-clean.png — 390px 세로 스크롤 카드.
//   ① 날짜 카드: 7일 스트립(선택 날짜 다크 필) + 좌우 이동 + [달력] + [기간 일괄 변경]
//   ② 전체 판매 요약 + 맨 위 [전체 마감] · [전체 1개 열기]
//   ③ 예약처 5곳 독립 카드: 정식 색 배지 + 판매중/마감 + 스위치 + 타입별 `N판 / M남` + [-/+] + 금액
// 화면 코드는 서버 없이도 검사한다(문자열·함수 본문 검사).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');

const work = html.slice(html.indexOf('id="tab-work"'), html.indexOf('id="tab-pricing"', html.indexOf('id="tab-work"')));
const admin = work.slice(work.indexOf('id="channelAdmin"'));

function fnBody(name) {
  const i = app.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `${name} 함수가 없습니다`);
  const j = app.indexOf('\n}\n', i);
  assert.ok(j > i, `${name} 함수 끝을 찾지 못했습니다`);
  return app.slice(i, j + 2);
}

test('UI: 날짜 카드에 7일 스트립·좌우 이동·달력·기간 일괄 변경이 있다', () => {
  assert.match(admin, /id="chv2DateLabel"/);
  assert.match(admin, /id="chv2Days"[^>]*class="chv2-days"/);
  assert.match(admin, /id="chv2Prev"[^>]*>‹</);
  assert.match(admin, /id="chv2Next"[^>]*>›</);
  assert.match(admin, /id="chv2CalBtn"[^>]*>달력</);
  assert.match(admin, /id="chv2BulkBtn"[^>]*>기간 일괄 변경</);
  // 7칸 스트립은 CSS 그리드 7열, 선택 날짜는 다크 필
  assert.match(css, /\.chv2-days\{display:grid;grid-template-columns:repeat\(7/);
  assert.match(css, /\.chv2-day\.sel\{background:#1F1D1A\}/);
  const body = fnBody('renderChvDates');
  assert.match(body, /for \(let i = 0; i < 7; i\+\+\)/, '일곱 칸을 그린다');
  assert.match(body, /만실/, '만실 배지');
  assert.match(body, /남음/, '남은 실수 배지');
  assert.match(body, /마감/, '15실 자동 마감 배지');
});

test('UI: 전체 판매 요약과 맨 위 [전체 마감]·[전체 1개 열기] 버튼이 카드보다 위에 있다', () => {
  const label = admin.indexOf('id="chv2Summary"');
  const close = admin.indexOf('id="closeTodayBtn"');
  const open = admin.indexOf('id="openOneBtn"');
  const cards = admin.indexOf('id="chv2Cards"');
  assert.ok(label > 0 && close > label && open > close, '요약 → 전체 마감 → 전체 1개 열기 순서');
  assert.ok(cards > open, '빠른 버튼이 예약처 카드보다 위에 있어야 한다');
  assert.match(admin, /id="closeTodayBtn"[^>]*>전체 마감</);
  assert.match(admin, /id="openOneBtn"[^>]*>전체 1개 열기</);
  // 요약 문구: 디럭스 N/14 · 미니룸 M/2 · 대실 K건
  const sum = fnBody('renderChvSummary');
  assert.match(sum, /디럭스 \$\{soldDlx\}\/\$\{totalDlx\}/);
  assert.match(sum, /미니룸 \$\{soldMini\}\/\$\{totalMini\}/);
  assert.match(sum, /대실 \$\{dayuse\}건/);
});

test('UI: 예약처 5곳이 정식 이름·브랜드 색 카드로 세로로 이어진다', () => {
  const meta = /const CHV_META = \{([\s\S]*?)\n\};/.exec(app);
  assert.ok(meta, 'CHV_META가 없습니다');
  const want = {
    yeogi: ['여기어때', '#E53935'],
    nol: ['야놀자', '#1E88E5'],
    agoda: ['아고다', '#8E24AA'],
    naver: ['네이버', '#2E7D32'],
    kkulstay: ['꿀스테이', '#FBC02D'],
  };
  for (const [id, [name, color]] of Object.entries(want)) {
    assert.match(meta[1], new RegExp(`${id}: \\{ name: '${name}', color: '${color}'`), `${name} 색`);
  }
  assert.match(app, /const CHV_ORDER = \['yeogi', 'nol', 'agoda', 'naver', 'kkulstay'\]/);
  assert.match(fnBody('renderChvCards'), /class="chv2-brand" style="background:\$\{meta\.color\}/);
  // 카드: 둥근 화이트 카드 + 얇은 구분선, 과한 테두리 없음
  assert.match(css, /\.chv2-ch\{background:#fff;border-radius:18px/);
  assert.match(css, /\.chv2-row\{[^}]*border-top:1px solid #EFECE6/);
  assert.match(css, /\.chv2\{background:transparent;border:0/);
});

test('UI: 카드마다 판매중/마감 · 스위치 · 타입 3줄(판/남 · [-/+] · 금액)이 있다', () => {
  const body = fnBody('renderChvCards');
  assert.match(body, /chvSwitchHtml\(ch, open\)/, '채널 전체 열기/닫기 스위치');
  assert.match(body, /CHV_TYPES\.map/, '디럭스·미니룸·대실 3줄');
  assert.match(body, /\$\{soldTxt\}판 \/ \$\{remTxt\}남/, 'N판 / M남');
  assert.match(body, /m\.sold == null \? '<i>–<\/i>'/, '모르는 값은 –로 두고 0으로 꾸미지 않는다');
  assert.match(body, /data-step="-1"/);
  assert.match(body, /data-step="1"/);
  assert.match(body, /data-price-ch="\$\{ch\}" data-price-type="\$\{t\.id\}"/);
  assert.match(body, /미지원/, '대실 없는 예약처(아고다)는 미지원');
  assert.match(fnBody('chvStateText'), /판매중/);
  assert.match(fnBody('chvStateText'), /마감/);
});

test('UI: [-]·[+]는 그 예약처·타입 객실 수를 1실 바꿔 저장하고, 금액은 모달에서 저장한다', () => {
  const step = fnBody('chvStep');
  assert.match(step, /base \+ delta/);
  assert.match(step, /allotment: next/);
  assert.match(step, /open: next > 0/);
  assert.match(step, /chvApply\(\[ch\]/, '그 예약처 한 곳만 바꾼다');
  const apply = fnBody('chvApply');
  assert.match(apply, /'\/api\/channels\/calendar\/apply'/);
  assert.match(apply, /dates: \[chvDate\]/);
  assert.match(apply, /confirm: true/, '사장이 누른 조작은 실행 작업으로 큐에 넣는다');
  // 금액 모달
  assert.match(admin, /id="chvPriceModal"/);
  assert.match(admin, /id="chvPriceInput"/);
  assert.match(admin, /data-price="70000"/);
  const save = fnBody('chvSavePrice');
  assert.match(save, /\{ price \}/, '금액만 바꾸고 판매 상태는 건드리지 않는다');
  assert.match(app, /chvOpenPrice\(pr\.dataset\.priceCh, pr\.dataset\.priceType\)/);
});

test('UI: 스위치는 예약처 전체를 열거나 닫고, 전체 마감·전체 1개 열기는 5곳을 한 번에 다룬다', () => {
  const t = fnBody('chvToggleChannel');
  assert.match(t, /for \(const t of CHV_TYPES\)/);
  assert.match(t, /rules\[t\.id\] = \{ open \}/);
  // 전체 마감/열기는 기존 close-today·open-today(5곳) 그대로
  assert.match(app, /\$\('#closeTodayBtn'\)\.onclick/);
  assert.match(app, /\$\('#openOneBtn'\)\.onclick/);
  assert.match(app, /\/api\/channels\/close-today/);
  assert.match(app, /\/api\/channels\/open-today/);
  assert.match(app, /const d = chvDate \|\| baseDate \|\| todayStr;/, '고른 날짜 기준으로 마감한다');
});

test('UI: [기간 일괄 변경] 시트에서 기간(시작일~종료일)·평일/금/토·판매/금액/객실 수를 한 번에 바꾼다', () => {
  assert.match(admin, /id="chcalFrom"/);
  assert.match(admin, /id="chcalTo"/);
  const group = fnBody('chcalGroupDates');
  assert.match(group, /\$\('#chcalFrom'\)/);
  assert.match(group, /\$\('#chcalTo'\)/);
  assert.match(group, /weekday:\s*\[0,\s*1,\s*2,\s*3,\s*4\]/);
  assert.match(fnBody('chcalApplyRange'), /chcalSelected\.add\(d\)/);
  assert.match(app, /\$\('#chv2BulkBtn'\)\.onclick = chvOpenSheet/);
  assert.match(fnBody('chvOpenSheet'), /loadChannelCalendar\(\)/);
});

test('UI: 카드 값은 예약처에서 읽은 값 → 저장한 계획 → 우리 원장 순서로 채우고 출처를 숨기지 않는다', () => {
  const m = fnBody('chvRowModel');
  assert.match(m, /chvLiveType\(ch, type\.id\)/, '예약처 실시간 값 우선');
  assert.match(m, /chvPlanCell\(chvDate, ch, type\.id\)/, '없으면 StayOps 계획');
  assert.match(m, /chvSoldOn\(chvDate, type\.typeId, ch\)/, '판매 건수는 우리 원장');
  assert.match(m, /const planFresh = /, '사장이 방금 저장한 계획이 예약처보다 최신인지 판단');
  assert.match(m, /source = \(openFromPlan \|\| remFromPlan \|\| priceFromPlan\) \? 'plan'/, '출처 표시');
  assert.match(fnBody('renderChvCards'), /계획/, '계획값에는 계획 배지');
  // GET /api/channels/calendar 응답은 days[date].channels[ch][type] — 한 겹을 빠뜨리면
  // 카드가 저장한 계획을 못 읽는다(2026-12-12 실제로 났던 버그).
  assert.match(fnBody('chvPlanCell'), /day\.channels && day\.channels\[ch\]/, '계획 응답의 channels 한 겹');
  const live = fnBody('loadChannelLive');
  assert.match(live, /\/api\/channels\/live-status\?date=/);
  assert.match(live, /\/api\/channels\/calendar\?month=/);
  assert.match(live, /\/api\/channels\/status\?date=/, '실행기가 실제로 적용한 마감(todayClosed)도 받는다');
  assert.match(live, /want !== chvDate/, '늦게 온 옛 날짜 값은 버린다');
  // 예약처 화면을 못 읽어도 실행기가 마감을 적용했으면 '마감'으로 보여 준다
  assert.match(m, /chvStatus\[ch\] && chvStatus\[ch\]\.todayClosed === true\) open = false/);
});

// ---- 계산 회귀: [#42470] 5판 팔린 채널에 [+]를 눌러도 화면이 '0남'에 머물던 버그 ----------
// chvRowModel은 브라우저 전역(rooms·chvLive·chvPlan …)을 읽으므로, 함수 본문만 떼어
// 필요한 값만 가짜로 넣고 실행한다.
function rowModel({ live = null, plan = {}, ledgerSold = 0, liveAt = null, status = null } = {}) {
  const make = new Function(
    'chvLiveType', 'chvPlanCell', 'chvSoldOn', 'chvLiveChannel', 'chvStatus', 'chvDate', 'chvBasePrice', 'types',
    fnBody('chvRowModel') + '\nreturn chvRowModel;',
  );
  const fn = make(
    () => live,
    () => plan,
    () => ledgerSold,
    () => ({ id: 'yeogi', at: liveAt }),
    status,
    '2026-12-12',
    () => 70000,
    [],
  );
  return fn('yeogi', { id: 'deluxe', name: '디럭스', typeId: 'DLX' });
}

test('#42470: 예약처를 못 읽는 상태에서 5판 팔린 채널에 [+]를 누르면 1남 → 2남으로 1실씩 올라간다', () => {
  // 여기어때 세션 만료/대기 — live 값이 없고, 사장이 +를 눌러 저장한 계획만 있다.
  const first = rowModel({ ledgerSold: 5, plan: { open: true, allotment: 1, updatedAt: '2026-12-12T04:00:00.000Z' } });
  assert.equal(first.sold, 5, '판매 건수는 원장 그대로 5판');
  assert.equal(first.remaining, 1, '추가한 1실이 5판에 묻히지 않고 1남으로 보인다');
  assert.equal(first.baseAllot, 1, '[+]의 기준값도 1실');
  assert.equal(first.baseAllot + 1, 2, '[+] 한 번에 2실');
  assert.equal(first.source, 'plan', '아직 예약처에 읽힌 값이 아니므로 계획 배지');
  assert.ok(!/allot - ledgerSold/.test(fnBody('chvRowModel')), '팔린 실수를 빼지 않는다');

  const second = rowModel({ ledgerSold: 5, plan: { open: true, allotment: 2, updatedAt: '2026-12-12T04:00:10.000Z' } });
  assert.equal(second.remaining, 2, '두 번째 [+] 뒤에는 2남');
  assert.equal(second.baseAllot, 2);
  assert.equal(second.baseAllot - 1, 1, '[−] 한 번에 1실');
});

test('#42470: 계획이 없으면 0남이 아니라 –로 두고, [+]는 0 → 1 → 2로 시작한다', () => {
  const none = rowModel({ ledgerSold: 5 });
  assert.equal(none.remaining, null, '모르는 남은 실수를 0으로 꾸며내지 않는다');
  assert.equal(none.baseAllot, 0, '처음 [+]는 1실부터');
  const one = rowModel({ ledgerSold: 5, plan: { open: true, allotment: 1, updatedAt: '2026-12-12T04:00:00.000Z' } });
  const two = rowModel({ ledgerSold: 5, plan: { open: true, allotment: 2, updatedAt: '2026-12-12T04:00:00.000Z' } });
  assert.deepEqual([none.baseAllot, one.baseAllot, two.baseAllot], [0, 1, 2]);
  assert.deepEqual([one.remaining, two.remaining], [1, 2]);
});

test('#42470: 예약처에서 방금 읽은 값이 계획보다 최신이면 그 값을 보여 준다(계획이 덮어쓰지 않는다)', () => {
  const live = { open: true, remaining: 3, sold: 2, price: 70000 };
  // live를 읽은 때(05:00) > 계획 저장(04:00) → 예약처 값
  const oldPlan = rowModel({ live, liveAt: '2026-12-12T05:00:00.000Z', plan: { open: true, allotment: 1, updatedAt: '2026-12-12T04:00:00.000Z' } });
  assert.equal(oldPlan.remaining, 3, '예약처가 최신이면 예약처 남은 실수');
  assert.equal(oldPlan.source, 'live');
  assert.equal(oldPlan.baseAllot, 1, '기준값은 사장이 저장한 열어 둔 실수');
  // 사장이 눌러 계획을 더 나중에 저장(05:10) → 누른 결과가 바로 보인다
  const freshPlan = rowModel({ live, liveAt: '2026-12-12T05:00:00.000Z', plan: { open: true, allotment: 2, updatedAt: '2026-12-12T05:10:00.000Z' } });
  assert.equal(freshPlan.remaining, 2, '방금 누른 계획이 화면에 즉시 반영');
  assert.equal(freshPlan.source, 'plan');
  assert.equal(freshPlan.baseAllot, 2, '연속으로 눌러도 1실씩');
});

 test('UI: [-] [숫자] [+] 버튼 사이에 열어 둔 실수가 보인다', () => {
  const body = fnBody('renderChvCards');
  const minus = body.indexOf('class="chv2-minus"');
  const num = body.indexOf('class="chv2-stepnum');
  const plus = body.indexOf('class="chv2-plus"');
  assert.ok(minus > 0 && num > minus && plus > num, '[−] → 숫자 → [+] 순서');
  assert.match(body, /const stepNum = m\.remaining == null \? null : m\.remaining;/, '숫자는 남은(열어 둔) 실수, 모를 때는 비운다');
  assert.match(body, /stepNum == null \? '' : `<b class="chv2-stepnum/, '남은 실수를 알 때만 숫자를 그린다');
  assert.match(body, /planFresh \? ' fresh'/, '방금 저장한 값은 눈에 띄게');
  assert.match(css, /\.chv2-stepnum\{/, '숫자 칸 스타일');
  assert.match(css, /\.chv2-stepnum\.fresh\{/, '방금 저장한 값 스타일');
});

test('UI: 캐시 버스트(?v=)를 이 기능 이전보다 올렸다', () => {
  const appV = /src="app\.js\?v=(\d{8}[a-z])"/.exec(html);
  const cssV = /style\.css\?v=(\d{8}[a-z])/.exec(html);
  assert.ok(appV && appV[1] > '20261212l', `app.js 캐시 버스트: ${appV && appV[1]}`);
  assert.ok(cssV && cssV[1] > '20261212l', `style.css 캐시 버스트: ${cssV && cssV[1]}`);
});

test('UI: 실행기가 못 하는 조작(open/close=false)은 카드에 "자동 반영 미지원 — 계획만 저장"으로 밝힌다', () => {
  const body = fnBody('renderChvCards');
  assert.match(body, /liveCh\.capabilities/, 'live-status의 실행 능력을 카드가 본다');
  assert.match(body, /caps\.open === false && caps\.close === false/, '문자열(beta)은 미지원으로 보지 않는다');
  assert.match(body, /자동 반영은 아직 미지원 — 계획만 저장/);
  // same-origin API가 capabilities를 실제로 준다(화면이 볼 근거가 있다)
  assert.match(fnBody('loadChannelLive'), /\/api\/channels\/live-status\?date=/);
});
