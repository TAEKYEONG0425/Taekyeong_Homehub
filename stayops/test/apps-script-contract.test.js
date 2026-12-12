// StayOps — Apps Script(Code.gs) ↔ StayOps(calwebhook.js) 요청/응답 계약 검사. Run: npm test
//
// Apps Script는 이 저장소 밖(사장님 구글 계정)에 붙여 넣어 배포하므로 실행할 수 없다.
// 대신 Code.gs가 읽는 필드와 StayOps가 보내는 필드가 어긋나지 않는지,
// 'create' 응답(eventId)을 서버가 실제로 저장하는지를 한 곳에서 확인한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const calwebhook = require('../lib/calwebhook');

const CODE_GS = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');

// pushWrite가 실제로 보낸 요청 본문을 잡는다(네트워크 없음).
async function payloadOf(write) {
  const calls = [];
  const r = await calwebhook.pushWrite(
    { enabled: true, url: 'https://script.invalid/exec', secret: 's' },
    write,
    { fetchImpl: async (url, opts) => { calls.push(JSON.parse(opts.body)); return { status: 200, ok: true, text: async () => '{"ok":true,"eventId":"evt-1"}' }; } },
  );
  assert.equal(r.ok, true);
  return calls[0];
}

test('Code.gs: 다섯 가지 요청(제목·연장 upsert/delete·생성·삭제)을 모두 처리한다', () => {
  for (const piece of ["case 'upsertExtension'", "case 'deleteExtension'", "case 'create'", "function updateTitle", "function createAllDay", "function upsertExtension", "function deleteExtension"]) {
    assert.ok(CODE_GS.includes(piece), `Code.gs에 ${piece}가 있어야 함`);
  }
  // 응답은 항상 JSON 하나
  assert.match(CODE_GS, /ContentService\.createTextOutput/);
  assert.match(CODE_GS, /error: 'unauthorized'/);
});

test('Code.gs create: summary/title·date/startDate·endDate·allDay·description·key 별칭을 모두 받는다', () => {
  const fn = CODE_GS.slice(CODE_GS.indexOf('function createAllDay'), CODE_GS.indexOf('// ---- 도우미'));
  assert.ok(fn.length > 100);
  assert.match(fn, /body\.summary \|\| body\.title/);
  assert.match(fn, /body\.startDate \|\| body\.date/);
  assert.match(fn, /body\.endDate/);
  assert.match(fn, /body\.description/);
  assert.match(fn, /body\.key \|\| body\.bookingId/);
  assert.match(fn, /createAllDayEvent\(summary, parseYmd\(date\), parseYmd\(endDate\)/);
  assert.match(fn, /isRealYmd\(date\)/, '실제 달력 날짜만 받는다');
  assert.match(fn, /findByMarkerRange/, '같은 예약의 중복 일정 생성을 막는다');
  assert.match(fn, /created: false/, '이미 있으면 새로 만들지 않았다고 알린다');
});

test('Code.gs 연장·삭제: key/date/eventId 계약과 삭제 eventId 반환', () => {
  const upsert = CODE_GS.slice(CODE_GS.indexOf('function upsertExtension'), CODE_GS.indexOf('// ---- 3)'));
  assert.match(upsert, /body\.summary \|\| body\.title/);
  assert.match(upsert, /body\.startDate \|\| body\.date/);
  assert.match(upsert, /body\.colorId/);
  assert.match(upsert, /EXT_MARKER_PREFIX \+ cleanId\(body\.key/);
  const del = CODE_GS.slice(CODE_GS.indexOf('function deleteExtension'), CODE_GS.indexOf('// ---- 4)'));
  assert.match(del, /already_gone/);
  assert.match(del, /eventId: deletedId/, '실제로 지운 일정의 eventId를 돌려준다');
});

test('StayOps → Apps Script: 종류별 요청 본문이 Code.gs가 읽는 필드와 일치한다', async () => {
  const create = await payloadOf({
    kind: 'create', bookingId: 'B0001', summary: '[호실]디럭스-손님(현)',
    date: '2026-12-12', endDate: '2026-12-14', description: '[STAYOPS_BOOKING:B0001]',
  });
  assert.equal(create.action, 'create');
  for (const k of ['summary', 'date', 'endDate', 'allDay', 'description', 'key']) assert.ok(k in create, `create.${k}`);

  const ext = await payloadOf({ kind: 'extension', action: 'upsert', bookingId: 'B0002', summary: '301호 연장 1시간 30분 결제필요', date: '2026-12-12', colorId: '5' });
  assert.equal(ext.action, 'upsertExtension');
  for (const k of ['key', 'date', 'summary', 'colorId']) assert.ok(k in ext, `extension.${k}`);

  const extDel = await payloadOf({ kind: 'extension', action: 'delete', eventId: 'evt-9', bookingId: 'B0002', date: '2026-12-12' });
  assert.equal(extDel.action, 'deleteExtension');
  assert.equal(extDel.eventId, 'evt-9');

  const title = await payloadOf({ eventId: 'evt-3', newSummary: '302디럭스-손님(현)' });
  assert.deepEqual(Object.keys(title).sort(), ['eventId', 'newSummary', 'secret']);

  const del = await payloadOf({ kind: 'delete', eventId: 'evt-4', bookingId: 'B0003', date: '2026-12-12' });
  assert.equal(del.action, 'deleteExtension', '이미 배포된 Apps Script와 호환(삭제는 deleteExtension)');
  assert.equal(del.eventId, 'evt-4');
  assert.equal(del.key, 'B0003');
});

// ---- 반대 방향(캘린더 → StayOps): 설치형 트리거 onCalendarChange 구현·계약 검사 ----
// 2026-12-12 전수 점검에서 발견: lib/calinbound.js·README는 트리거 onCalendarChange가
// 이벤트 목록을 POST /api/calendar/webhook-sync 로 보낸다고 설명하는데,
// 저장소의 Code.gs에는 인버운드 함수가 없어 그 부분만 배포된 Apps Script에 손으로 있어야 했다.
// 이제 Code.gs가 그 구현을 함께 담고, 필드 이름이 서버(lib/calinbound.js)와 맞는지 확인한다.
test('Code.gs: 인버운드 onCalendarChange·설치 함수가 있고, 트리거가 없으면 아무 것도 보내지 않는다', () => {
  for (const piece of ['function onCalendarChange', 'function installInboundTrigger', 'function removeInboundTrigger', 'function inboundStatus']) {
    assert.ok(CODE_GS.includes(piece), `Code.gs에 ${piece}가 있어야 함`);
  }
  // 설치형 트리거는 캘린더 이벤트 업데이트로 단다(중복 방지로 기존 것은 지운다)
  assert.match(CODE_GS, /ScriptApp\.newTrigger\('onCalendarChange'\)/);
  assert.match(CODE_GS, /\.forUserCalendar\(SETUP\.CALENDAR_ID\)/);
  assert.match(CODE_GS, /\.onEventUpdated\(\)/);
  assert.match(CODE_GS, /deleteTrigger/);
  // SETUP이 비어 있으면 조용히 멈춘다(트리거를 잘못 달아도 외부로 안 나간다)
  const fn = CODE_GS.slice(CODE_GS.indexOf('function onCalendarChange'), CODE_GS.indexOf('function installInboundTrigger'));
  assert.match(fn, /stayops_url_not_set/);
  assert.match(fn, /secret_not_set/);
  assert.match(fn, /readEventsInChunks/, '구간을 나눠 읽는다');
  // 60일 뒤부터 550일 앞까지 — README 인버운드 구간
  assert.match(CODE_GS, /INBOUND_BACK_DAYS: 60/);
  assert.match(CODE_GS, /INBOUND_FORWARD_DAYS: 550/);
});

test('Code.gs 인버운드: 요청 본문·헤더가 서버(lib/calinbound.js)가 읽는 필드와 일치한다', () => {
  const push = CODE_GS.slice(CODE_GS.indexOf('function pushInbound'), CODE_GS.indexOf('// ---- 1) 예약 일정 제목만 바꾸기'));
  assert.match(push, /'\/api\/calendar\/webhook-sync'/, '서버 인버운드 경로');
  assert.match(push, /'X-Stayops-Cal-Secret'/, '인증은 헤더로');
  for (const k of ['events', 'window', 'mode', 'source', 'trigger']) {
    assert.match(push, new RegExp(`${k}:`), `본문 ${k}`);
  }
  // 이벤트 한 건 모양 — lib/calinbound.normalizeEvent가 받는 이름
  const ev = CODE_GS.slice(CODE_GS.indexOf('function inboundEvent'), CODE_GS.indexOf('function pushInbound'));
  for (const k of ['id', 'summary', 'start', 'end', 'allDay', 'description', 'location']) {
    assert.match(ev, new RegExp(`\\b${k}:`), `이벤트 ${k}`);
  }
  assert.match(ev, /isAllDayEvent/, '종일/시간 일정 구분');
  assert.match(ev, /getAllDayEndDate/, '종일 일정 끝(제외) 날짜 = 체크아웃');
  // 서버가 받는 이벤트로 실제로 정규화되는지 — 계약을 코드로 확인
  const calinbound = require('../lib/calinbound');
  const norm = calinbound.normalizeEvents({
    events: [{ id: 'abc123@google.com', summary: '306디럭스-김손님(현)도', start: '2026-12-20', end: '2026-12-22', allDay: true, description: '', location: '' }],
  });
  assert.equal(norm.length, 1);
  assert.equal(norm[0].id, 'abc123@google.com');
  assert.equal(norm[0].start, '2026-12-20');
  assert.equal(norm[0].end, '2026-12-22');
});
