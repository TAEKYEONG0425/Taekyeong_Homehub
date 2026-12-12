// StayOps — SMP 객실 상태 '일괄처리' 매크로 (퇴실·공실 / 숙박입실 / 대실입실)
//
// 그림
//   [해밀 앱]  POST /api/front-viewer/smp-macro
//                { action: 'checkout_empty'|'checkin_stay'|'checkin_day',
//                  scope: 'room'|'rooms'|'floor3'|'floor5'|'all', room: '302',
//                  rooms: ['302','305','501'] }
//        │
//        ▼
//   [이 모듈]  클릭 단계(steps)를 만들어 400ms 간격으로 하나씩 보낸다
//        │  frontViewerHub.control('smp', { action:'click', x, y })
//        ▼
//   [프런트 PC] HaemilViewer.exe 가 SMP 1번 창에 실제 클릭을 넣는다
//
// 클릭 순서(실화면 사진 4장으로 확인한 순서)
//   1) 도구 → 일괄처리          … '객실 상태 변경' 팝업이 열린다
//   2) 대상 선택                 … 전체선택 / 층별·호실 체크박스
//   3) 동작                      … 퇴실→예(Y)→공실→예(Y)→닫기
//                                  숙박입실→예(Y)→닫기
//                                  대실입실→예(Y)→닫기
//   · rooms(여러 호실)를 받으면 그 호실들의 체크박스를 팝업 행 순서(위→아래)대로 하나씩 누른다.
//     중복은 빼고, 순서는 요청에 적힌 순서가 아니라 SMP_ROOMS(팝업 행) 순서를 따른다.
//
// 좌표의 기준
//   x·y 는 **PC 원본 SMP 창의 클라이언트 영역**(제목줄·테두리 제외) 기준 0~1 비율이다.
//   HaemilViewer.exe 의 InputSender.ClientPoint() 가 GetClientRect 로 창 크기를 받아
//   x = round(nx * (w-1)), y = round(ny * (h-1)) 로 바꿔 클릭하므로 이 기준과 같다.
//
// 좌표를 어떻게 쟀나 (실화면 사진 4장)
//   · 도구 / 일괄처리        : 0-camera-ddb3818071fe456db51bbf20f9b9551b.jpg (도구 드롭다운)
//   · 팝업·체크박스·버튼·예(Y) : 1-camera-2fb05374e4d043739111c2801bd95ce3.jpg
//   · 전체 호실판·창 경계·행 간격 : 2-camera-d4ae25e7518945408f4dc690c023510c.jpg
//   사진은 손으로 든 폰으로 찍은 비스듬한 화면이라 원근이 남아 있다.
//   그래서 아래 좌표는 ±2~3% 정도의 오차를 가진 **추정값**이다.
//   실제 프런트 PC 화면에서 한 번 확인한 뒤 SMP_MACRO_COORDS 값만 고치면 전체가 따라온다.
'use strict';

// 4호가 없는 16실 — 화면의 행 순서 그대로(3층 8실 → 5층 8실).
const SMP_ROOMS = ['301', '302', '303', '305', '306', '307', '308', '309',
  '501', '502', '503', '505', '506', '507', '508', '509'];

const SCOPE_ROOMS = {
  floor3: SMP_ROOMS.slice(0, 8),   // 301~309 8실
  floor5: SMP_ROOMS.slice(8),      // 501~509 8실
};

const ACTIONS = ['checkout_empty', 'checkin_stay', 'checkin_day'];
// 기존 단건·층별·전체 범위. 여러 호실은 scope 대신 rooms 배열로 받는다(scope 생략 또는 scope:'rooms'/'room').
const SCOPES = ['room', 'floor3', 'floor5', 'all'];
const ROOMS_SCOPE = 'rooms';

// ---- 좌표 테이블 -----------------------------------------------------------
// 모양만 보고 고칠 수 있게 한 곳에 모아 둔다. 값은 모두 0~1 비율.
const SMP_MACRO_COORDS = {
  // 1단계 — 위쪽 메뉴
  menu: {
    tools: { x: 0.040, y: 0.0135 },   // '도구'
    bulk: { x: 0.085, y: 0.0630 },    // '일괄처리' (도구를 누르면 아래로 열리는 항목)
  },
  // 2단계 — '객실 상태 변경' 팝업
  popup: {
    selectAll: { x: 0.229, y: 0.278 },  // '전체선택'
    rows: {
      x: 0.243,          // 301호 체크박스의 x
      firstY: 0.374,     // 301호 체크박스의 y
      pitch: 0.0219,     // 한 행 간격(16행이 같은 간격)
      driftX: -0.00028,  // 아래로 갈수록 사진에서 살짝 왼쪽 — 행당 x 보정
    },
    buttons: {
      dayCheckin: { x: 0.576, y: 0.331 },   // '대실입실'
      stayCheckin: { x: 0.575, y: 0.382 },  // '숙박입실'
      checkout: { x: 0.572, y: 0.525 },     // '퇴실'
      cancelIn: { x: 0.572, y: 0.578 },     // '입실취소'
      clean: { x: 0.571, y: 0.665 },        // '정소지시'
      empty: { x: 0.571, y: 0.715 },        // '공실'
      close: { x: 0.571, y: 0.842 },        // '닫기'
    },
    // 확인 창 — '1개 객실의 퇴실을 진행하시겠습니까?' [예(Y)] [아니오(N)]
    confirm: {
      yes: { x: 0.423, y: 0.638 },
      no: { x: 0.452, y: 0.638 },
    },
  },
  stepDelayMs: 400,
};

// 동작별로 누를 버튼 순서. key 는 buttons(또는 confirm)의 키.
const ACTION_STEPS = {
  checkout_empty: [
    { key: 'checkout', label: '퇴실' },
    { key: 'confirm', label: '예(Y)' },
    { key: 'empty', label: '공실' },
    { key: 'confirm', label: '예(Y)' },
    { key: 'close', label: '닫기' },
  ],
  checkin_stay: [
    { key: 'stayCheckin', label: '숙박입실' },
    { key: 'confirm', label: '예(Y)' },
    { key: 'close', label: '닫기' },
  ],
  checkin_day: [
    { key: 'dayCheckin', label: '대실입실' },
    { key: 'confirm', label: '예(Y)' },
    { key: 'close', label: '닫기' },
  ],
};

function round4(n) { return Math.round(Number(n) * 1e4) / 1e4; }

// 요청을 하나의 모양으로 맞춘다.
//  · 본문에 rooms 가 있으면 scope 는 'rooms' 로 본다 — scope 생략 · 'rooms' · 'room' 모두 같은 뜻.
//  · rooms 가 없으면 예전 그대로 scope/room 을 쓴다(단건·층별·전체 호환).
function normalizeRequest(body) {
  const b = body || {};
  const hasRooms = b.rooms != null;
  const action = String(b.action || '').trim();
  const rawScope = String(b.scope || '').trim();
  const room = String(b.room == null ? '' : b.room).trim();
  const roomsIsArray = !hasRooms || Array.isArray(b.rooms);
  const rooms = (hasRooms && roomsIsArray)
    ? b.rooms.map((v) => String(v == null ? '' : v).trim())
    : [];
  const scope = hasRooms ? ROOMS_SCOPE : rawScope;
  return { action, scope, rawScope, room, rooms, hasRooms, roomsIsArray };
}

// rooms 배열을 팝업 행 순서대로(중복 없이) 정리한다. SMP_MACRO_COORDS 의 행 순서 = SMP_ROOMS.
function dedupeRooms(rooms) {
  const want = new Set((rooms || []).map((v) => String(v).trim()));
  return SMP_ROOMS.filter((r) => want.has(r));
}

// 요청 본문이 쓸 만한지 — 문제가 있으면 {status, code, error}, 좋으면 null.
function validateRequest(body) {
  const r = normalizeRequest(body);
  if (!ACTIONS.includes(r.action)) {
    return { status: 400, code: 'bad_action', error: `action 은 ${ACTIONS.join(' / ')} 중 하나여야 합니다.` };
  }
  if (r.hasRooms) {
    if (!r.roomsIsArray) {
      return { status: 400, code: 'bad_rooms', error: 'rooms 는 호실 번호 배열이어야 합니다. 예: ["302", "305", "501"]' };
    }
    if (!r.rooms.length) {
      return { status: 400, code: 'bad_rooms', error: 'rooms 가 비어 있습니다. 호실을 하나 이상 넣어 주세요.' };
    }
    const unknown = [...new Set(r.rooms.filter((x) => !SMP_ROOMS.includes(x)))];
    if (unknown.length) {
      return {
        status: 400, code: 'bad_rooms',
        error: `rooms 에 없는 호실이 있습니다: ${unknown.join(', ')} — ${SMP_ROOMS.join(', ')} 중에서 골라 주세요(4호 없음).`,
      };
    }
    return null;
  }
  if (r.scope === ROOMS_SCOPE) {
    return { status: 400, code: 'bad_rooms', error: 'scope 가 rooms 이면 rooms 배열을 함께 보내 주세요. 예: ["302", "305"]' };
  }
  if (!SCOPES.includes(r.scope)) {
    return { status: 400, code: 'bad_scope', error: `scope 는 ${[...SCOPES, ROOMS_SCOPE].join(' / ')} 중 하나여야 합니다(여러 호실은 rooms 배열).` };
  }
  if (r.scope === 'room' && !SMP_ROOMS.includes(r.room)) {
    return { status: 400, code: 'bad_room', error: `room 은 ${SMP_ROOMS.join(', ')} 중 하나여야 합니다(4호 없음).` };
  }
  return null;
}

// 이번에 누를 호실 목록. rooms 를 주면 그 목록(중복 제거·행 순서)이 우선한다.
function targetRooms(scope, room, rooms) {
  if (Array.isArray(rooms) && rooms.length) return dedupeRooms(rooms);
  if (scope === ROOMS_SCOPE) return [];
  if (scope === 'all') return SMP_ROOMS.slice();
  if (scope === 'room') return [String(room)];
  return SCOPE_ROOMS[scope] ? SCOPE_ROOMS[scope].slice() : [];
}

// 호실 하나의 체크박스 좌표(행 번호로 계산).
function rowPoint(roomIndex, coords = SMP_MACRO_COORDS) {
  const rows = coords.popup.rows;
  return {
    x: round4(rows.x + rows.driftX * roomIndex),
    y: round4(rows.firstY + rows.pitch * roomIndex),
  };
}

// 클릭 단계 목록을 만든다 — 실제 전송은 createMacro().run() 이 한다.
//  반환: [{ step, label, x, y }]
function buildSteps({ action, scope, room, rooms }, coords = SMP_MACRO_COORDS) {
  const steps = [];
  // rooms 배열이 있으면 여러 호실 선택으로 본다(scope 생략·'rooms'·'room' 모두).
  const effScope = Array.isArray(rooms) && rooms.length ? ROOMS_SCOPE : scope;
  const push = (step, label, p) => steps.push({ step, label, x: round4(p.x), y: round4(p.y) });

  // 1) 도구 → 일괄처리 → '객실 상태 변경' 팝업
  push('menu', '도구', coords.menu.tools);
  push('menu', '일괄처리', coords.menu.bulk);

  // 2) 대상 선택
  if (effScope === 'all') {
    push('select', '전체선택', coords.popup.selectAll);
  } else {
    for (const r of targetRooms(effScope, room, rooms)) {
      push('select', `${r}호`, rowPoint(SMP_ROOMS.indexOf(r), coords));
    }
  }

  // 3) 동작 — 퇴실·공실 / 숙박입실 / 대실입실 (+ 확인 창 예(Y), 닫기)
  for (const st of (ACTION_STEPS[action] || [])) {
    const p = st.key === 'confirm' ? coords.popup.confirm.yes : coords.popup.buttons[st.key];
    push('action', st.label, p);
  }
  return steps;
}

// ---- 실행기 ---------------------------------------------------------------
//  hub         : lib/front-viewer/hub.js 의 FrontViewerHub (control() 을 쓴다)
//  stepDelayMs : 단계 사이 간격(기본 400ms, 테스트에서 짧게 주입)
// 한 번에 하나만 — 실행 중에 또 들어오면 409(macro_busy).
function createMacro(options = {}) {
  const hub = options.hub || null;
  const coords = options.coords || SMP_MACRO_COORDS;
  const envDelay = Number(process.env.STAYOPS_SMP_MACRO_STEP_MS);
  const delayFromEnv = Number.isFinite(envDelay) && envDelay >= 0 ? envDelay : null;
  const baseDelay = options.stepDelayMs != null && Number.isFinite(Number(options.stepDelayMs))
    ? Math.max(0, Number(options.stepDelayMs))
    : delayFromEnv != null ? delayFromEnv : coords.stepDelayMs;
  const sleep = typeof options.sleep === 'function' ? options.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  let running = null;   // 실행 중이면 진행 상태
  let lastRun = null;   // 마지막 실행 결과(진단용)

  function busyInfo() {
    if (!running) return null;
    const lastLabel = running.clicks.length ? running.clicks[running.clicks.length - 1].label : '준비 중';
    return {
      ok: false, status: 409, code: 'macro_busy',
      error: `이미 매크로가 실행 중입니다(${running.action} · ${lastLabel} 까지 진행). 끝난 뒤에 다시 불러 주세요.`,
      running: { action: running.action, scope: running.scope, room: running.room, rooms: running.rooms || [], done: running.clicks.length, total: running.steps.length },
    };
  }

  // dryRun: 좌표만 계산해 돌려준다(클릭은 보내지 않는다) — 실화면에서 미리 확인할 때.
  async function run(request) {
    const bad = validateRequest(request);
    if (bad) return { ...bad, ok: false };
    const norm = normalizeRequest(request);
    const { action, room, rooms } = norm;
    const scope = norm.hasRooms ? ROOMS_SCOPE : norm.scope;
    const steps = buildSteps({ action, scope, room, rooms }, coords);
    const dryRun = Boolean(request && request.dryRun);
    const startedAt = now();
    const out = {
      ok: true, action, scope,
      room: scope === 'room' ? String(room) : null,
      rooms: targetRooms(scope, room, rooms),
      steps, count: steps.length, stepDelayMs: baseDelay,
      dryRun,
    };
    if (dryRun) return { ...out, elapsedMs: 0 };

    const already = busyInfo();
    if (already) return already;
    if (!hub || typeof hub.control !== 'function') {
      return { ok: false, status: 500, code: 'no_hub', error: '프런트 화면 허브를 찾지 못했습니다.' };
    }

    running = { action, scope, room, rooms: out.rooms, startedAt, steps, clicks: [] };
    const where = scope === ROOMS_SCOPE ? ' ' + out.rooms.join(',') : (room ? ' ' + room : '');
    log(`  매크로 시작 — ${action} · ${scope}${where} (${steps.length}단계)`);
    const clicks = [];
    try {
      for (let i = 0; i < steps.length; i += 1) {
        const s = steps[i];
        if (i > 0) await sleep(baseDelay);
        const sent = hub.control('smp', { action: 'click', x: s.x, y: s.y });
        if (!sent || sent.status !== 200) {
          const failed = {
            ok: false,
            status: (sent && sent.status) || 502,
            code: (sent && sent.code) || 'control_failed',
            error: (sent && sent.error) || `'${s.label}' 클릭을 프런트 PC 로 보내지 못했습니다.`,
            action, scope, room: scope === 'room' ? String(room) : null,
            clicks, count: clicks.length,
            failedStep: { index: i, step: s.step, label: s.label, x: s.x, y: s.y },
            elapsedMs: now() - startedAt,
          };
          log(`  매크로 중단 — ${s.label} 전송 실패 (${failed.code})`);
          lastRun = { ...failed, at: new Date().toISOString() };
          return failed;
        }
        clicks.push({ index: i, step: s.step, label: s.label, x: s.x, y: s.y, at: new Date(now()).toISOString() });
        running.clicks = clicks;
      }
    } finally {
      running = null;
    }

    const done = { ...out, clicks, elapsedMs: now() - startedAt };
    lastRun = { ...done, at: new Date().toISOString() };
    log(`  매크로 끝 — ${action} ${steps.length}단계 (${done.elapsedMs}ms)`);
    return done;
  }

  return {
    run,
    busy: busyInfo,
    buildSteps: (req) => buildSteps(req, coords),
    get running() { return running ? { action: running.action, scope: running.scope, room: running.room, rooms: running.rooms || [], done: running.clicks.length, total: running.steps.length } : null; },
    get lastRun() { return lastRun; },
    coords,
    stepDelayMs: baseDelay,
  };
}

module.exports = {
  SMP_ROOMS, SCOPE_ROOMS, ACTIONS, SCOPES, ROOMS_SCOPE, SMP_MACRO_COORDS, ACTION_STEPS,
  buildSteps, validateRequest, normalizeRequest, targetRooms, dedupeRooms, rowPoint, createMacro, round4,
};
