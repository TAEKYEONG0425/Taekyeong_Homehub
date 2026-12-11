// 해밀(StayOps) front-end — 주간 달력 + 호실 카드판 + 미배정 배정 UI.
const $ = s => document.querySelector(s);
const fmt = n => n.toLocaleString('ko-KR') + '원';
const ROOMS_SCREEN_DEFAULT = 'https://williams-dive-contributing-aspects.trycloudflare.com/';
let rooms = [], types = [], channels = [], bookings = [], rules = [], comps = [];
let unassigned = []; // 미배정 예약 (호실 미지정: "디럭스-/미니-/대실-" 제목)
let radiusKm = 3;
let baseDate = null; // 주간 달력 기준일 (첫 로드에서 오늘로 초기화)
let todayStr = null;
let selectedUnassignedId = null; // 터치 배정: 선택된 미배정 예약

async function api(path, opts) { const r = await fetch(path, opts); const t = await r.json().catch(() => ({})); if (!r.ok) throw new Error(t.error || r.status); return t; }
function chColor(id) { const c = channels.find(x => x.id === id); return c ? c.color : '#999'; }
function chName(id) { const c = channels.find(x => x.id === id); return c ? c.name : id; }
// 채널 한 글자 배지 (야·때·아·꿀·네)
const CH_SHORT = { yeogi: '때', nol: '야', agoda: '아', kkulstay: '꿀', naver: '네', google: '구', manual: '직' };
function chShort(id) { return CH_SHORT[id] || chName(id); }
// 날짜는 로컬 성분으로만 계산한다. (예전 toISOString() 방식은 KST에서 하루 밀려
// addDays가 같은 날짜를 돌려주고, 아래 반복문이 무한루프로 화면이 멈췄다.)
function parseYmd(s) { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); }
function ymdStr(dt) { return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`; }
function addDays(s, n) { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymdStr(d); }
function dateList(base, n) { return Array.from({ length: n }, (_, i) => addDays(base, i)); }
function weekdayOf(d) { return ['일', '월', '화', '수', '목', '금', '토'][parseYmd(d).getDay()]; }
function todayLocal() { return ymdStr(new Date()); }

document.querySelectorAll('.tab').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
  document.querySelectorAll('.tabpage').forEach(x => x.classList.remove('active'));
  b.classList.add('active'); $('#tab-' + b.dataset.tab).classList.add('active');
  if (b.dataset.tab === 'competitors') renderComps(); // 숨김 상태에선 위치 계산이 0이 되므로 탭이 보인 뒤 다시 그린다
});

// 3단 메뉴: 예약관리 / 객실관리 / 설정
document.querySelectorAll('.maintab').forEach(b => b.onclick = async () => {
  document.querySelectorAll('.maintab').forEach(x => x.classList.remove('active'));
  document.querySelectorAll('.mainpage').forEach(x => x.classList.remove('active'));
  b.classList.add('active'); $('#main-' + b.dataset.main).classList.add('active');
  if (b.dataset.main === 'rooms') await loadRoomsTab();
  if (b.dataset.main === 'settings') await loadSettings();
});

async function loadRoomsTab() {
  let url = ROOMS_SCREEN_DEFAULT;
  try {
    const s = await api('/api/settings');
    if (s.externalUrls?.roomsScreen) url = s.externalUrls.roomsScreen;
  } catch (e) { /* 서버 설정 없으면 기본 주소 */ }
  $('#roomsScreenUrl').textContent = url;
  $('#roomsScreenLink').href = url;
  await loadRoomsControl();
}

async function loadRoomsControl() {
  const list = await api('/api/rooms-control');
  const tb = document.querySelector('#roomControlTable tbody');
  tb.innerHTML = list.map(r => `<tr><td>${r.number}호</td><td>${types.find(t => t.id === r.typeId)?.name || '미확인'}</td><td>${{ free: '빈 방', occupied: '입실 중', checkedin: '입실 완료', cleaning: '청소 중' }[r.status] || r.status}</td><td>${r.booking ? r.booking.guestName + (r.booking.kind === 'dayuse' ? ' (대실 ' + (r.booking.timeRange ? r.booking.timeRange.startHour + '-' + r.booking.timeRange.endHour + '시' : '') + ')' : '') : '—'}</td><td><button data-ctl="checkin" data-room="${r.id}">입실</button> <button data-ctl="checkout" data-room="${r.id}">퇴실</button> <button data-ctl="clean" data-room="${r.id}">청소</button></td></tr>`).join('');
  tb.querySelectorAll('[data-ctl]').forEach(btn => btn.onclick = async () => {
    await api('/api/rooms-control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roomId: btn.dataset.room, action: btn.dataset.ctl }) });
    await loadRoomsControl();
  });
}

async function loadSettings() {
  const s = await api('/api/settings');
  $('#setRoomsScreen').value = s.externalUrls?.roomsScreen || '';
  $('#setDashboard').value = s.externalUrls?.dashboard || '';
  $('#setRadius').value = s.competitorRadiusKm ?? 3;
  // 채널 연동 설정 (백엔드 없으면 기본값/확인 중)
  const ac = $('#setAutoClose');
  if (ac) ac.checked = s.autoCloseChannels === true;
  const accounts = s.channelAccounts || {};
  for (const id of CHANNEL_ORDER) {
    const input = $('#setAcct-' + id);
    if (input) input.placeholder = accounts[id] ? ('저장됨: ' + maskAccount(accounts[id])) : '현행 유지 (비워두면 그대로)';
  }
  renderBridgeStatus(s.bridge || bridgeInfo);
}
function maskAccount(v) {
  const s = String(v || '');
  if (s.length <= 2) return '••';
  return s.slice(0, 2) + '•••' + s.slice(-1);
}
function renderBridgeStatus(bridge) {
  const el = $('#bridgeStatus');
  if (!el) return;
  if (!bridge) { el.textContent = '브리지 연결 상태: 확인 중 (채널 백엔드 준비 중)'; return; }
  const on = bridge.connected === true || bridge.online === true;
  const last = bridge.lastPresenceAt || bridge.lastSeenAt || bridge.lastPresence || null;
  el.textContent = '브리지 연결 상태: ' + (on ? '연결됨' : '끊김') + (last ? ' · 마지막 presence ' + last : ' · 마지막 presence —');
}
$('#settingsForm').onsubmit = async e => {
  e.preventDefault();
  const accounts = {};
  for (const id of CHANNEL_ORDER) {
    const input = $('#setAcct-' + id);
    const v = input ? input.value.trim() : '';
    if (v) accounts[id] = v; // 비워두면 현행 유지 (보내지 않음)
  }
  await api('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ externalUrls: { roomsScreen: $('#setRoomsScreen').value, dashboard: $('#setDashboard').value }, competitorRadiusKm: Number($('#setRadius').value) || 3, autoCloseChannels: $('#setAutoClose') ? $('#setAutoClose').checked : false, channelAccounts: accounts }) });
  $('#settingsMsg').textContent = '저장됨';
  // 객실관리 탭 임베드 주소도 바로 바꾼다
  const url = $('#setRoomsScreen').value || ROOMS_SCREEN_DEFAULT;
  $('#roomsScreenUrl').textContent = url;
  $('#roomsScreenLink').href = url;
};

let isSampleData = true;
let dateDefaultsApplied = false;
async function loadAll() {
  const st = await api('/api/status');
  isSampleData = !!st.sampleData;
  todayStr = st.today;
  // 첫 로드에서 '오늘' 기준으로 달력·수기 예약 날짜를 맞춘다 (하드코딩 날짜 방지).
  if (!dateDefaultsApplied) {
    dateDefaultsApplied = true;
    baseDate = st.today;
    if ($('#fIn')) $('#fIn').value = st.today;
    if ($('#fOut')) $('#fOut').value = addDays(st.today, 1);
  }
  $('#motelName').textContent = st.motelName;
  // 실제 캘린더 데이터면 머리말의 '샘플 데이터' 표기를 바꾼다.
  const badge = $('#dataBadge'), note = $('#dataNote');
  if (badge && note) {
    if (st.sampleData) {
      badge.textContent = '샘플 데이터';
      note.textContent = '이 화면의 예약·가격·경쟁가 숫자는 모두 샘플/데모 데이터입니다. 실제 예약이 아닙니다.';
    } else {
      badge.textContent = '실데이터';
      note.textContent = '예약은 구글 캘린더에서 가져온 실제 예약입니다. 가격 규칙·경쟁가는 아직 샘플/미확정입니다.';
    }
  }
  const rb = $('#remainBadge');
  const rem = st.remainingToday, tot = st.roomsTotal;
  if (rem <= 0) { rb.className = 'remain-badge danger'; rb.textContent = '만실 0/' + tot + '실'; }
  else if (rem <= 2) { rb.className = 'remain-badge danger'; rb.textContent = '잔여 ' + rem + '/' + tot + '실 · 마감 임박'; }
  else if (rem <= 4) { rb.className = 'remain-badge warn'; rb.textContent = '잔여 ' + rem + '/' + tot + '실 · 거의 만실'; }
  else { rb.className = 'remain-badge'; rb.textContent = '잔여 ' + rem + '/' + tot + '실'; }
  rb.title = '오늘 기준 · 대실 포함 잔여';
  ({ rooms, roomTypes: types } = await api('/api/rooms'));
  channels = await api('/api/channels');
  const allBookings = await api('/api/bookings');
  // roomId 없는 예약 + 백엔드가 미배정으로 표시한 예약은 미배정으로 분리
  bookings = allBookings.filter(b => b.roomId && b.assignment !== 'unassigned');
  unassigned = allBookings.filter(b => !b.roomId || b.assignment === 'unassigned').map(normalizeUnassigned);
  await loadUnassigned(); // 백엔드 미배정 API 시도, 없으면 mock
  rules = await api('/api/pricing/rules');
  comps = await api('/api/competitors?radiusKm=' + radiusKm);
  await loadChannelStatus();
  await loadChannelJobs();
  $('#legend').innerHTML = channels.map(c => `<span class="lg"><i style="background:${c.color}"></i>${c.name.replace(' (NOL)', '')}</span>`).join('');
  const tf = $('#typeFilter'); tf.innerHTML = '<option value="">전체</option>' + types.map(t => `<option value="${t.id}">${t.name}</option>`).join('');
  const cf = $('#channelFilter'); cf.innerHTML = '<option value="">전체</option>' + channels.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
  $('#fChannel').innerHTML = channels.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
  $('#simType').innerHTML = types.map(t => `<option value="${t.id}">${t.name} (${fmt(t.basePrice)})</option>`).join('');
  renderDateNav(); renderWeekly(); renderBoard(); renderUnassigned(); renderKpis(); renderBookings(); renderRules(); renderComps();
  $('#bookingCount').textContent = '확정 ' + bookings.length + '건';
}

// 헤더 요약(숙박·대실·미배정) — 기준일에 맞춰 갱신
function renderKpis() {
  const day = baseDate || todayStr;
  const stay = bookings.filter(b => b.status === 'confirmed' && b.kind !== 'dayuse' && b.checkIn <= day && day < b.checkOut).length;
  const dayuse = bookings.filter(b => b.status === 'confirmed' && b.kind === 'dayuse' && b.checkIn === day).length;
  const un = unassigned.length;
  const s = $('#kpiStay'), d = $('#kpiDayuse'), u = $('#kpiUnassigned');
  if (s) s.innerHTML = '숙박 <b>' + stay + '</b>';
  if (d) d.innerHTML = '대실 <b>' + dayuse + '</b>';
  if (u) { u.innerHTML = '미배정 <b>' + un + '</b>'; u.classList.toggle('has', un > 0); }
}

function renderDateNav() {
  const m = Number(baseDate.slice(5, 7)), d = Number(baseDate.slice(8));
  $('#dateLabel').innerHTML = m + '/' + d + ' <span class="dw">(' + weekdayOf(baseDate) + ')</span>'
    + (baseDate === todayStr ? ' <span class="today-dot">오늘</span>' : '');
}

// ---- 미배정 예약 ------------------------------------------------------------
// 캘린더 제목 포맷: [호실][타입/대실]-[이름]([채널])([도/차]) [시간]
// 예: "306디럭스-황선민(때)도" (배정됨) / "미니-윤승주(때)차" (미배정)
// 채널 코드: (때)=여기어때 (야)=놀/야놀자 (아)=아고다 (꿀)=꿀스테이 (네)=네이버
const CH_CODE = { '때': 'yeogi', '야': 'nol', '아': 'agoda', '꿀': 'kkulstay', '네': 'naver' };
const TYPE_CODE = { '디럭스': 'DLX', '미니': 'MINI', '대실': null };
function normalizeUnassigned(b) {
  const title = b.title || b.summary || b.guestName || '미배정 예약';
  const m = title.match(/^(디럭스|미니|대실)-(.+?)\((때|야|아|꿀|네)\)(도|차)?(?:\s+(\d{1,2})-(\d{1,2}))?/);
  let typeId = b.typeId || null, channel = b.channel || 'manual', guestName = b.guestName || '';
  let stayType = '숙박', timeRange = b.timeRange || null, transport = null;
  if (m) {
    typeId = TYPE_CODE[m[1]] !== undefined ? TYPE_CODE[m[1]] : typeId;
    guestName = m[2] || guestName;
    channel = CH_CODE[m[3]] || channel;
    transport = m[4] || null;
    stayType = m[1] === '대실' ? '대실' : '숙박';
    if (m[5] && m[6]) timeRange = m[5].padStart(2, '0') + ':00–' + m[6].padStart(2, '0') + ':00';
  }
  return { id: b.id, title, typeId, stayType, channel, guestName: guestName || title, checkIn: b.checkIn, checkOut: b.checkOut, timeRange, transport, mock: !!b.mock };
}
// 샘플 모드에서 미배정 목록이 비어 있을 때만 쓰는 화면 확인용 데이터.
// 실제 백엔드(쿵: 구글 캘린더 파서 + POST /api/bookings/:id/assign-room)가 올라오면
// /api/bookings/unassigned 응답을 쓰게 되고 이 mock은 안 뜬다.
function mockUnassigned() {
  return [
    { id: 'U0001', title: '미니-윤승주(때)차', typeId: 'MINI', stayType: '숙박', channel: 'yeogi', guestName: '윤승주', checkIn: '2026-12-11', checkOut: '2026-12-12', transport: '차', mock: true },
    { id: 'U0002', title: '디럭스-정효진(때)도', typeId: 'DLX', stayType: '숙박', channel: 'yeogi', guestName: '정효진', checkIn: '2026-12-11', checkOut: '2026-12-12', transport: '도', mock: true },
    { id: 'U0003', title: '대실-김민수(야)도 15-20', typeId: null, stayType: '대실', channel: 'nol', guestName: '김민수', checkIn: '2026-12-12', checkOut: '2026-12-13', timeRange: '15:00–20:00', transport: '도', mock: true },
  ];
}
async function loadUnassigned() {
  // 미배정은 /api/bookings의 assignment:'unassigned'(roomId 없음)에서 이미 분리해 왔다.
  // 예전 /api/bookings/unassigned 호출은 서버에 없어 404 콘솔 오류만 만들었다.
  if (!unassigned.length && isSampleData) unassigned = mockUnassigned();
}
// 방 크기 순서: 미니(1) < 디럭스(2). 미니 손님은 디럭스 방에도 배정 가능(실제 캘린더에도 302·305·506 같은 디럭스 호실에 미니 손님이 있음).
// 반대로 디럭스 예약을 미니 방에 넣는 것만 막는다. 대실·타입 미확인은 막지 않음.
const TYPE_RANK = { MINI: 1, DLX: 2 };
function typeFits(bookingTypeId, roomTypeId) {
  if (!bookingTypeId || !roomTypeId) return true;
  const b = TYPE_RANK[bookingTypeId], r = TYPE_RANK[roomTypeId];
  if (b === undefined || r === undefined) return bookingTypeId === roomTypeId;
  return r >= b;
}
// 해당 미배정 예약 기간에 비어 있는 방 (들어갈 수 있는 크기인 것만; 대실은 아무 방)
function freeRoomsFor(u) {
  return rooms.filter(r => typeFits(u.typeId, r.typeId) &&
    (!u.checkIn || !u.checkOut || !bookings.some(b => b.roomId === r.id && b.status === 'confirmed' && b.checkIn < u.checkOut && u.checkIn < b.checkOut)));
}
function renderUnassigned() {
  const n = unassigned.length;
  $('#unassignedCount').textContent = n + '건';
  const wrap = $('#unassignedList');
  if (!n) { wrap.innerHTML = '<div class="empty-note">미배정 예약이 없습니다.</div>'; return; }
  wrap.innerHTML = unassigned.map(u => {
    const free = freeRoomsFor(u);
    const typeName = u.typeId ? (types.find(t => t.id === u.typeId)?.name || u.typeId) : '대실';
    const inD = u.checkIn ? u.checkIn.slice(5, 7) + '/' + u.checkIn.slice(8) : '';
    const outD = u.checkOut ? u.checkOut.slice(5, 7) + '/' + u.checkOut.slice(8) : '';
    const dateStr = inD ? inD + (outD && outD !== inD ? '–' + outD : '') : '날짜 미정';
    return `<div class="un-card${selectedUnassignedId === u.id ? ' selected' : ''}" draggable="true" data-uid="${u.id}" style="--ch:${chColor(u.channel)}" title="${u.title}">
      <div class="un-top"><span class="un-name">${u.guestName || u.title}</span><span class="un-ch" style="background:${chColor(u.channel)}">${chShort(u.channel)}</span></div>
      <div class="un-meta">${typeName} · ${u.stayType}${u.timeRange ? ' ' + u.timeRange : ''}${u.transport ? ' · ' + (u.transport === '차' ? '차량' : '도보') : ''}</div>
      <div class="un-meta2">${dateStr} · ${chName(u.channel)}</div>
      <div class="assign-row">
        <select data-room-sel="${u.id}">${free.length ? free.map(r => `<option value="${r.id}">${r.number}호 (${types.find(t => t.id === r.typeId)?.name || ''})</option>`).join('') : '<option value="">배정 가능한 방 없음</option>'}</select>
        <button data-assign="${u.id}" ${free.length ? '' : 'disabled'}>배정</button>
      </div>
    </div>`;
  }).join('');
  wrap.querySelectorAll('[data-assign]').forEach(btn => btn.onclick = (e) => {
    e.stopPropagation();
    const u = unassigned.find(x => x.id === btn.dataset.assign);
    const sel = wrap.querySelector(`[data-room-sel="${u.id}"]`);
    if (u && sel && sel.value) assignRoom(u.id, sel.value);
  });
  wrap.querySelectorAll('.un-card').forEach(card => {
    // 터치 배정: 카드를 누르면 선택되고, 빈 방 카드를 누르면 바로 배정된다
    card.onclick = (e) => {
      if (e.target.closest('select,button')) return;
      selectUnassigned(card.dataset.uid);
    };
    card.ondragstart = e => { e.dataTransfer.setData('text/plain', card.dataset.uid); card.classList.add('dragging'); };
    card.ondragend = () => card.classList.remove('dragging');
  });
}
function selectUnassigned(id) {
  selectedUnassignedId = id;
  document.querySelectorAll('.un-card').forEach(c => c.classList.toggle('selected', c.dataset.uid === id));
  $('#roomBoard').classList.toggle('assigning', !!id);
  const u = unassigned.find(x => x.id === id);
  showAssignMsg(`선택됨: ${u ? (u.guestName || u.title) : id} — 아래 호실 카드판의 빈 방을 눌러주세요.`);
  const board = $('#roomBoard');
  if (board && window.innerWidth > 1000) board.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function showAssignMsg(text, isErr) {
  const el = $('#assignMsg');
  el.style.display = 'block';
  el.textContent = text;
  el.style.borderColor = isErr ? '#ef9a9a' : '#a5d6a7';
}
async function assignRoom(id, roomId) {
  const u = unassigned.find(x => x.id === id);
  if (!u) return;
  const room = rooms.find(r => r.id === roomId);
  if (!room) return showAssignMsg('방을 찾을 수 없어요.', true);
  if (!typeFits(u.typeId, room.typeId)) return showAssignMsg('미니 방은 작아서 디럭스 예약을 넣을 수 없어요.', true);
  if (!freeRoomsFor(u).some(r => r.id === roomId)) return showAssignMsg(`${room.number}호는 ${u.checkIn}~${u.checkOut}에 이미 예약이 있어요.`, true);
  try {
    await api('/api/bookings/' + id + '/assign-room', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roomId }) });
    unassigned = unassigned.filter(x => x.id !== id);
    selectedUnassignedId = null;
    showAssignMsg(`배정 완료: ${u.title} → ${room.number}호`);
    await loadAll();
  } catch (err) {
    // 백엔드 assign API 아직 없음 → mock 배정 (화면에서만 반영, 데모용)
    if (u.mock) {
      const typeId = u.typeId || room.typeId;
      const type = types.find(t => t.id === typeId);
      bookings.push({ id: u.id, roomId, typeId, channel: u.channel, guestName: u.guestName, checkIn: u.checkIn, checkOut: u.checkOut, pricePerNight: type ? type.basePrice : 0, totalPrice: 0, status: 'confirmed', source: 'mock-unassigned' });
      unassigned = unassigned.filter(x => x.id !== id);
      selectedUnassignedId = null;
      showAssignMsg(`배정됨 (mock — 백엔드 API가 아직 없어서 화면에서만 반영, 새로고침하면 사라짐): ${u.title} → ${room.number}호`);
      renderDateNav(); renderWeekly(); renderBoard(); renderUnassigned(); renderBookings();
    } else {
      showAssignMsg('배정 실패: ' + err.message, true);
    }
  }
}

// ---- 겹침·오버부킹 판정 (프론트 기준) ----------------------------------------
// 같은 호실에 2팀이 겹치면 "방 이동"으로만 표시한다. 진짜 "오버부킹"은
// 해당 날짜 숙박(대실 제외) 총합이 16실을 초과할 때만 표시한다.
function occupiesOn(b, d) {
  return b.status === 'confirmed' && (b.kind === 'dayuse' ? b.checkIn === d : (b.checkIn <= d && d < b.checkOut));
}
function overnightCount(d) {
  return bookings.filter(b => b.status === 'confirmed' && b.kind !== 'dayuse' && b.checkIn <= d && d < b.checkOut).length;
}
function overbookedDates(dates) {
  return new Set(dates.filter(d => overnightCount(d) > 16));
}
function bookingOverbooked(b) {
  if (b.kind === 'dayuse') return false;
  for (let d = b.checkIn; d < b.checkOut; d = addDays(d, 1)) if (overnightCount(d) > 16) return true;
  return false;
}
function bookingHasMove(b) {
  if (!b.roomId) return false;
  const days = b.kind === 'dayuse' ? [b.checkIn] : dateList(b.checkIn, Math.max(1, Math.round((new Date(b.checkOut + 'T00:00:00') - new Date(b.checkIn + 'T00:00:00')) / 86400000)));
  return days.some(d => bookings.some(x => x !== b && x.roomId === b.roomId && occupiesOn(x, d)));
}
// 기준일 기준 찬 방 수 (대실 포함)
function occupiedCount(d) {
  return rooms.filter(r => bookings.some(b => b.roomId === r.id && occupiesOn(b, d))).length;
}

// ---- 15/15 자동 마감 + 조기퇴실 +1실 열기 --------------------------------------
let extraOpened = new Set(); // mock으로 +1실 연 날짜들 (백엔드 extraRoomOpen API 전까지 화면에서만 유지)
function renderCloseBar() {
  const bar = $('#closeBar'), btn = $('#extraOpenBtn'), msg = $('#closeMsg');
  const occ = occupiedCount(baseDate);
  if (extraOpened.has(baseDate)) {
    bar.style.display = '';
    btn.disabled = true;
    msg.textContent = `${baseDate} +1실 열림 (mock — 화면에서만 반영)`;
  } else if (occ >= 15) {
    bar.style.display = '';
    const free = rooms.length - occ;
    btn.disabled = free <= 0;
    msg.textContent = free > 0 ? `기준일 ${baseDate} ${occ}실 찼어요. 빈 방 ${free}실이 있어 열 수 있어요.` : `기준일 ${baseDate} 빈 방이 없어요. 조기퇴실이 생기면 열 수 있어요.`;
  } else {
    bar.style.display = 'none';
  }
}

// ---- 5개 채널 연동 ----------------------------------------------------------
// 쿵 백엔드 /api/channels/* 스펙 그대로. API가 아직 없으면 "미연결/확인 중"으로만
// 표시하고, 가짜 연결/성공을 꾸미지 않는다. 실제 외부 마감/오픈 테스트 금지.
// 실제 enqueue는 confirm:true일 때만 서버가 받아들인다.
const CHANNEL_ORDER = ['agoda', 'yeogi', 'nol', 'kkulstay', 'naver'];
let channelStatus = null; // GET /api/channels/status 응답 (배열 또는 {channels, bridge})
let channelJobs = [];
let bridgeInfo = null;

function chStatusById(id) {
  if (!channelStatus) return null;
  const list = Array.isArray(channelStatus) ? channelStatus : channelStatus.channels;
  return (list || []).find(s => s.id === id) || null;
}
function fmtSyncTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d)) return '—';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
async function loadChannelStatus() {
  try {
    const data = await api('/api/channels/status');
    channelStatus = data;
    if (data && !Array.isArray(data) && data.bridge) bridgeInfo = data.bridge;
  } catch (e) { channelStatus = null; }
  renderChannelBadges();
}
function renderChannelBadges() {
  const wrap = $('#channelBadges');
  if (!wrap) return;
  wrap.innerHTML = CHANNEL_ORDER.map(id => {
    const meta = channels.find(c => c.id === id);
    const name = meta ? meta.name.replace(' (NOL)', '') : id;
    const color = meta ? meta.color : '#999';
    const s = chStatusById(id);
    if (!s) return `<span class="ch-chip unknown" title="${name} · 미연결/확인 중"><i class="dot"></i><span class="ch-name">${name}</span><span class="ch-meta">확인 중</span></span>`;
    const on = !!s.hasSession;
    const bits = [on ? '연결됨' : '미연결'];
    if (s.lastSyncAt) bits.push('동기화 ' + fmtSyncTime(s.lastSyncAt));
    if (s.pendingJobs) bits.push('대기 ' + s.pendingJobs + '건');
    if (s.todayClosed) bits.push('오늘 마감');
    if (s.lastError) bits.push('오류: ' + s.lastError);
    const tip = name + ' · ' + bits.join(' · ');
    const closed = s.todayClosed ? '<span class="ch-closed">마감</span>' : '';
    const pend = s.pendingJobs ? `<span class="ch-pend" title="대기 ${s.pendingJobs}건">${s.pendingJobs}</span>` : '';
    const metaTxt = s.lastSyncAt ? fmtSyncTime(s.lastSyncAt) : (on ? '연결' : '미연결');
    return `<span class="ch-chip ${on ? 'on' : 'off'}" style="--ch:${on ? color : '#e06a6a'}" title="${tip}" aria-label="${tip}"><i class="dot"></i><span class="ch-name">${name}</span>${closed}${pend}<span class="ch-meta">${metaTxt}</span></span>`;
  }).join('');
}

const JOB_STATUS_KO = { needs_approval: '승인 필요', queued: '대기중', pending_bridge: '브리지 대기중', claimed: '진행 준비', running: '실행 중', done: '완료', failed: '실패' };
const JOB_ACTION_KO = { 'close-today': '오늘 만실 마감', 'open-today': '1실 열기', 'sync': '채널 동기화', 'update-price': '가격 변경' };
async function loadChannelJobs() {
  let list = [], anyOk = false;
  for (const q of ['/api/channels/jobs?limit=20', '/api/channels/jobs?status=pending_bridge&limit=20']) {
    try {
      const r = await api(q);
      anyOk = true;
      const arr = Array.isArray(r) ? r : (Array.isArray(r.jobs) ? r.jobs : []);
      const seen = new Set(list.map(j => j.id));
      for (const j of arr) if (!seen.has(j.id)) { list.push(j); seen.add(j.id); }
    } catch (e) { /* 이 쿼리 실패 — 다른 쿼리 결과만 사용 */ }
  }
  list.sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
  channelJobs = list.slice(0, 20);
  renderChannelJobs(anyOk);
}
function renderChannelJobs(anyOk) {
  const wrap = $('#jobList');
  const cnt = $('#jobCount');
  if (!wrap) return;
  if (!anyOk) {
    if (cnt) cnt.textContent = '확인 중';
    wrap.innerHTML = '<div class="summary">작업 목록을 불러올 수 없어요 (채널 백엔드 준비 중). 실제 작업이 아닙니다.</div>';
    return;
  }
  if (cnt) cnt.textContent = channelJobs.length + '건';
  const tt = $('#jobsToggleText');
  if (tt && !jobsOpen) tt.textContent = '실행 작업 ' + channelJobs.length + '건 보기';
  if (!channelJobs.length) { wrap.innerHTML = '<div class="summary">최근 채널 실행 작업이 없습니다.</div>'; return; }
  wrap.innerHTML = channelJobs.map(j => {
    const st = JOB_STATUS_KO[j.status] || j.status;
    const act = JOB_ACTION_KO[j.action] || j.action;
    const dry = j.dryRun ? '<span class="dryrun-tag">모의 실행</span>' : '';
    const err = j.status === 'failed' && j.error ? `<div class="job-error">실패 사유: ${j.error}</div>` : '';
    const ev = j.evidence && j.evidence.url ? `<div class="job-evidence"><a href="${j.evidence.url}" target="_blank" rel="noopener">${j.evidence.title || '증거 보기'}</a></div>` : '';
    const plan = j.plan && j.plan.url ? `<div class="job-meta">대상: ${j.plan.url}</div>` : '';
    const when = j.updatedAt || j.createdAt || '';
    return `<div class="job-card"><div class="job-head"><b>${chName(j.channel)}</b><span>${act}</span>${dry}<span class="job-status ${j.status}">${st}</span></div>
      <div class="job-meta">${j.date || ''}${j.roomType ? ' · ' + j.roomType : ''} · 시도 ${j.attempts ?? 0}회 · 요청 ${j.requestedBy || '—'} · ${when}</div>${plan}${err}${ev}</div>`;
  }).join('');
}
function describeChannelResult(r) {
  if (!r) return '';
  if (r.dryRun) return '모의 실행 — 실제 반영 안 됨' + (r.summary ? ' (' + r.summary + ')' : '');
  if (r.jobId) return '작업 ' + r.jobId + ' 접수됨';
  if (r.message) return r.message;
  return '요청됨';
}
function channelActionMsg(text, isErr) {
  const el = $('#channelActionMsg');
  if (el) { el.textContent = text; el.style.color = isErr ? '#b71c1c' : ''; }
}
// 실제 마감: 확인 다이얼로그를 한 번 더 띄우고 confirm:true로 보낸다.
$('#closeTodayBtn').onclick = () => {
  const d = baseDate || todayStr;
  $('#closeConfirmText').textContent = `${d} 5개 채널(아고다·여기어때·놀·꿀스테이·네이버)을 모두 만실 마감할까요? 실제 외부 사이트에 반영됩니다.`;
  $('#closeConfirmMsg').textContent = '';
  $('#closeConfirmModal').style.display = 'flex';
};
$('#closeCancelBtn').onclick = () => { $('#closeConfirmModal').style.display = 'none'; };
$('#closeConfirmModal').onclick = (e) => { if (e.target.id === 'closeConfirmModal') $('#closeConfirmModal').style.display = 'none'; };
$('#closeDryRunBtn').onclick = async () => {
  try {
    const r = await api('/api/channels/close-today', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: baseDate || todayStr, dryRun: true }) });
    $('#closeConfirmMsg').textContent = '모의 실행 결과: ' + describeChannelResult(r);
  } catch (err) { $('#closeConfirmMsg').textContent = '모의 실행 실패: ' + err.message + ' (백엔드 준비 중일 수 있어요)'; }
};
$('#closeConfirmBtn').onclick = async () => {
  try {
    const r = await api('/api/channels/close-today', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: baseDate || todayStr, confirm: true }) });
    $('#closeConfirmModal').style.display = 'none';
    channelActionMsg('마감 요청됨: ' + describeChannelResult(r));
    await loadChannelStatus(); await loadChannelJobs();
  } catch (err) { $('#closeConfirmMsg').textContent = '마감 실패: ' + err.message; }
};
$('#openOneBtn').onclick = async () => {
  try {
    const r = await api('/api/channels/open-today', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: baseDate || todayStr, confirm: true }) });
    channelActionMsg('1실 열기 요청됨: ' + describeChannelResult(r));
    await loadChannelStatus(); await loadChannelJobs();
  } catch (err) { channelActionMsg('1실 열기 실패: ' + err.message + ' (백엔드 준비 중일 수 있어요)', true); }
};
$('#syncBtn').onclick = async () => {
  try {
    const r = await api('/api/channels/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channels: CHANNEL_ORDER, dateFrom: baseDate || todayStr, dateTo: addDays(baseDate || todayStr, 6) }) });
    channelActionMsg('동기화 요청됨: ' + describeChannelResult(r));
    await loadChannelStatus(); await loadChannelJobs();
  } catch (err) { channelActionMsg('동기화 실패: ' + err.message + ' (백엔드 준비 중일 수 있어요)', true); }
};
let jobsOpen = false;
function setJobsOpen(open) {
  jobsOpen = open;
  const btn = $('#jobsToggle'), body = $('#jobsBody'), txt = $('#jobsToggleText');
  if (btn) btn.setAttribute('aria-expanded', String(open));
  if (body) body.hidden = !open;
  if (txt) txt.textContent = open ? '채널 실행 작업 접기' : '실행 작업 ' + channelJobs.length + '건 보기';
}
$('#jobsToggle').onclick = () => {
  setJobsOpen(!jobsOpen);
  if (jobsOpen) loadChannelJobs();
};
$('#jobRefreshBtn').onclick = async () => { await loadChannelJobs(); };

// ---- 주간 달력 (일자로 길게 7일) — 연박은 하나의 긴 바로 이어서 표시 --------
function bookingsOn(d, roomId) {
  const cf = $('#channelFilter').value;
  return bookings.filter(b => b.status === 'confirmed'
    && (!roomId || b.roomId === roomId)
    && (b.kind === 'dayuse' ? b.checkIn === d : (b.checkIn <= d && d < b.checkOut))
    && (!cf || b.channel === cf));
}
// 예약은 날짜 칸마다 따로 그리지 않고, 체크인~체크아웃-1박을 하나의 바로
// 날짜 칸에 걸쳐 한 번만 그린다. 대실은 당일 1칸.
function dayIdx(dates, d) {
  return Math.round((new Date(d + 'T00:00:00') - new Date(dates[0] + 'T00:00:00')) / 86400000);
}
function visibleInWeek(b, dates) {
  const start = dates[0], end = dates[dates.length - 1];
  if (b.kind === 'dayuse') return b.checkIn >= start && b.checkIn <= end;
  return b.checkIn <= end && b.checkOut > start;
}
function barSpan(b, dates) {
  const n = dates.length;
  if (b.kind === 'dayuse') {
    const i = Math.max(0, Math.min(n - 1, dayIdx(dates, b.checkIn)));
    return { start: i, span: 1, contL: false, contR: false };
  }
  const start = Math.max(0, dayIdx(dates, b.checkIn));
  const end = Math.min(n - 1, dayIdx(dates, b.checkOut) - 1);
  return { start, span: Math.max(1, end - start + 1), contL: b.checkIn < dates[0], contR: dayIdx(dates, b.checkOut) > n };
}
function assignLanes(bars) {
  const lanes = [];
  for (const bar of bars) {
    let li = lanes.findIndex(lane => !lane.some(o => o.start <= bar.end && bar.start <= o.end));
    if (li === -1) { lanes.push([bar]); li = lanes.length - 1; }
    else lanes[li].push(bar);
    bar.lane = li;
  }
  return lanes.length;
}
function renderWeekly() {
  const dates = dateList(baseDate, 7);
  const tf = $('#typeFilter').value;
  const cf = $('#channelFilter').value;
  const roomById = Object.fromEntries(rooms.map(r => [r.id, r]));
  const obDates = overbookedDates(dates);
  const visible = bookings.filter(b => b.status === 'confirmed'
    && (!cf || b.channel === cf)
    && (!tf || !b.roomId || !roomById[b.roomId] || !roomById[b.roomId].typeId || roomById[b.roomId].typeId === tf)
    && visibleInWeek(b, dates));
  // 체크인 순, 긴 연박 먼저 (레인이 예쁘게 쌓이게)
  visible.sort((a, b) => a.checkIn.localeCompare(b.checkIn) || b.checkOut.localeCompare(a.checkOut) || (a.id < b.id ? -1 : 1));
  const bars = visible.map(b => {
    const s = barSpan(b, dates);
    return { b, ...s, end: s.start + s.span - 1, lane: 0 };
  });
  assignLanes(bars);
  let html = '<div class="weekgrid">';
  dates.forEach((d, i) => {
    const ob = obDates.has(d);
    html += `<div class="weekday-head${d === todayStr ? ' today' : ''}" style="grid-column:${i + 1};grid-row:1" title="${d} (${weekdayOf(d)})"><span class="wd">${weekdayOf(d)}</span><span class="dd">${Number(d.slice(8))}</span>${ob ? '<span class="ob-badge" title="오버부킹">!</span>' : ''}</div>`;
  });
  if (!bars.length) {
    html += '<div class="wempty" style="grid-column:1 / -1;grid-row:2">예약 없음</div>';
  } else {
    for (const bar of bars) {
      const b = bar.b;
      const isDay = b.kind === 'dayuse';
      const move = bookingHasMove(b);
      const cls = 'wbk-bar' + (isDay ? ' dayuse' : '') + (move ? ' move' : '');
      const tag = isDay && b.timeRange
        ? `<span class="wbk-tag">대실 ${b.timeRange.startHour}–${b.timeRange.endHour}</span>`
        : (move ? '<span class="wbk-tag">이동</span>' : '');
      const contL = bar.contL ? '<span class="wbk-cont">◀</span>' : '';
      const contR = bar.contR ? '<span class="wbk-cont">▶</span>' : '';
      const tip = `${chName(b.channel)} · ${b.guestName || ''} · ${b.roomId ? roomNo(b.roomId) : '미배정'} · ${b.checkIn}~${b.checkOut}${isDay && b.timeRange ? ` · 대실 ${b.timeRange.startHour}-${b.timeRange.endHour}시` : ''}${move ? ' · 방 이동 필요' : ''}`;
      html += `<div class="${cls}" data-bid="${b.id}" data-start="${b.checkIn}" data-nights="${bar.span}" style="grid-column:${bar.start + 1} / span ${bar.span};grid-row:${bar.lane + 2};${isDay ? '' : 'background:' + chColor(b.channel)}" title="${tip}">${contL}<span class="wbk-ch">${chShort(b.channel)}</span><span class="wbk-room">${b.roomId ? roomNo(b.roomId).replace('호', '') : '미정'}</span><span class="wbk-name">${b.guestName || ''}</span>${tag}${contR}</div>`;
    }
  }
  html += '</div>';
  $('#calendar').innerHTML = html;
  const end = dates[dates.length - 1];
  const inRange = bookings.filter(b => b.status === 'confirmed' && b.checkIn <= end && baseDate < b.checkOut).length;
  const obList = [...obDates].map(d => `${d} 숙박 ${overnightCount(d)}건`).join(', ');
  $('#summary').innerHTML = `<b>${baseDate} ~ ${end} (7일)</b> · 예약 ${inRange}건 · 표시 객실 ${rooms.length}개${isSampleData ? ' (샘플)' : ''}${obList ? ` · <b style="color:red">오버부킹: ${obList}</b>` : ''}`;
  // 타입별 잔여 (기준일): 대실 포함 — 헤더 '잔여'와 같은 기준
  const typeChips = types.map(t => {
    const tRooms = rooms.filter(r => r.typeId === t.id);
    if (!tRooms.length) return '';
    const tRem = tRooms.filter(r => !bookings.some(x => x.roomId === r.id && x.status === 'confirmed' && (x.kind === 'dayuse' ? x.checkIn === baseDate : (x.checkIn <= baseDate && baseDate < x.checkOut)))).length;
    const low = tRem < tRooms.length; // 전실이 비어 있으면 경고 아님
    const cls = low && tRem <= 1 ? 'chip danger' : low && tRem <= 2 ? 'chip warn' : 'chip';
    const warn = low && tRem <= 1 ? ' · 마감 임박' : low && tRem <= 2 ? ' · 주의' : '';
    return `<span class="${cls}" title="${t.name} 잔여 (대실 포함)">${t.name} ${tRem}/${tRooms.length}실${warn}</span>`;
  }).join('');
  $('#typeRemain').innerHTML = typeChips;
  renderCloseBar();
}

// ---- 호실 카드판 (3층·5층) --------------------------------------------------
const FLOORS = [['3층', ['301', '302', '303', '305', '306', '307', '308', '309']], ['5층', ['501', '502', '503', '505', '506', '507', '508', '509']]];
function renderBoard() {
  const tf = $('#typeFilter').value;
  let html = '';
  for (const [floorName, nums] of FLOORS) {
    const floorRooms = nums.map(n => rooms.find(r => r.number === n)).filter(Boolean)
      .filter(r => !tf || !r.typeId || r.typeId === tf);
    if (!floorRooms.length) continue;
    const floorOcc = floorRooms.filter(r => bookings.some(b => b.roomId === r.id && occupiesOn(b, baseDate))).length;
    html += `<div class="floor"><div class="floor-head"><b>${floorName}</b><span>투숙 ${floorOcc} · 빈 방 ${floorRooms.length - floorOcc}</span></div><div class="board">`;
    for (const r of floorRooms) {
      const hits = bookingsOn(baseDate, r.id);
      if (hits.length) {
        const b = hits[0];
        const isDay = b.kind === 'dayuse';
        const move = hits.length > 1 || bookingHasMove(b);
        const cls = ['room-card', 'occupied', isDay ? 'dayuse' : '', move ? 'move' : ''].filter(Boolean).join(' ');
        const dayTag = isDay ? `<span class="rc-tag day">대실${b.timeRange ? ' ' + b.timeRange.startHour + '–' + b.timeRange.endHour : ''}</span>` : '';
        const moveTag = move ? '<span class="rc-tag move">이동</span>' : '';
        const tip = `${r.number}호 · ${chName(b.channel)} · ${b.guestName || ''}${isDay ? ' · 대실' : ''}${move ? ' · 방 이동 필요' : ''}`;
        html += `<div class="${cls}" style="--ch:${chColor(b.channel)}" title="${tip}">
          <div class="rc-top"><span class="rc-no">${r.number}</span><span class="rc-chip">${chShort(b.channel)}</span></div>
          <span class="rc-name">${b.guestName || '—'}</span>
          <span class="rc-tags">${dayTag}${moveTag}</span>
        </div>`;
      } else {
        html += `<div class="room-card free droptarget" data-room="${r.id}" data-date="${baseDate}" title="${r.number}호 빈 방"><span class="rc-no">${r.number}</span><span class="rc-empty">빈 방</span></div>`;
      }
    }
    html += '</div></div>';
  }
  $('#roomBoard').innerHTML = html;
  $('#roomBoard').classList.toggle('assigning', !!selectedUnassignedId);
  const occAll = rooms.filter(r => bookings.some(b => b.roomId === r.id && occupiesOn(b, baseDate))).length;
  const bs = $('#boardSub');
  if (bs) bs.textContent = `${baseDate.slice(5, 7)}/${baseDate.slice(8)} (${weekdayOf(baseDate)})${baseDate === todayStr ? ' · 오늘' : ''} · 빈 방 ${rooms.length - occAll}`;
  // 미배정 카드 드롭: 빈 방 카드에 떨어뜨리면 해당 방으로 배정
  document.querySelectorAll('#roomBoard .droptarget').forEach(cell => {
    cell.ondragover = e => { e.preventDefault(); cell.classList.add('drop-ok'); };
    cell.ondragleave = () => cell.classList.remove('drop-ok');
    cell.ondrop = e => {
      e.preventDefault(); cell.classList.remove('drop-ok');
      const uid = e.dataTransfer.getData('text/plain');
      if (uid) assignRoom(uid, cell.dataset.room);
    };
    // 터치 배정: 미배정 손님을 먼저 선택한 뒤 빈 방 카드를 누르면 배정
    cell.onclick = () => {
      if (!selectedUnassignedId) {
        showAssignMsg(cell.dataset.room.replace(/^R/, '') + '호 빈 방 — 배정할 미배정 손님을 먼저 선택하세요.');
        $('#unassignedCard')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      assignRoom(selectedUnassignedId, cell.dataset.room);
    };
  });
}

function roomNo(id) { const r = rooms.find(x => x.id === id); return (r ? r.number : String(id).replace(/^R/, '')) + '호'; }
function renderBookings() {
  const tb = document.querySelector('#bookingTable tbody');
  tb.innerHTML = bookings.map(b => `<tr><td>${b.id}${bookingOverbooked(b) ? ' <b style="color:red">오버부킹</b>' : ''}${bookingHasMove(b) ? ' <b style="color:#e65100">방 이동</b>' : ''}</td><td>${b.roomId ? b.roomId.replace('R', '') + '호' : '미배정'}</td><td>${chName(b.channel)}</td><td>${b.guestName}${b.kind === 'dayuse' ? ' (대실' + (b.timeRange ? ' ' + b.timeRange.startHour + '-' + b.timeRange.endHour + '시' : '') + ')' : ''}${b.transport === 'walk' ? ' 도보' : b.transport === 'car' ? ' 차량' : ''}</td><td>${b.checkIn} ~ ${b.checkOut}</td><td>${b.pricePerNight == null ? '대실(요금 미정)' : fmt(b.pricePerNight) + '/박'}</td><td>${b.status}${b.assignment === 'unassigned' ? ' · 미배정' : ''}</td><td>${b.status === 'confirmed' ? `<button data-cancel="${b.id}">취소</button>` : ''}</td></tr>`).join('');
  tb.querySelectorAll('[data-cancel]').forEach(btn => btn.onclick = async () => { await api('/api/bookings/' + btn.dataset.cancel, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'cancelled' }) }); await loadAll(); });
}

function renderRules() {
  $('#rules').innerHTML = rules.map(r => `<div class="summary"><label><input type="checkbox" data-rule="${r.id}" ${r.enabled ? 'checked' : ''}> <b>${r.name}</b></label><br>임계값: 잔여 ${r.compare} ${r.threshold}실 · 범위: ${r.scope === 'type' ? '타입별' : '전체'} · 인상 ${r.raisePct || 0}% · 할인 ${r.lowerPct || 0}% · 닫는 채널: ${(r.closeChannels || []).map(chName).join(', ') || '없음'}</div>`).join('');
  document.querySelectorAll('[data-rule]').forEach(cb => cb.onchange = async () => { const r = rules.find(x => x.id === cb.dataset.rule); await api('/api/pricing/rules', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...r, enabled: cb.checked }) }); await loadAll(); });
}

function renderComps() {
  const ours = types.find(t => t.id === 'DLX')?.basePrice || 85000;
  const inR = comps.filter(c => c.inRadius);
  const avg = inR.length ? Math.round(inR.reduce((s, c) => s + c.prices.weekday, 0) / inR.length) : 0;
  const rec = Math.round(avg * 1.0);
  $('#compTable tbody').innerHTML = comps.map(c => {
    const diff = c.prices.weekday - ours;
    return `<tr><td>${c.name}${c.inRadius ? '' : ' (반경 밖)'}</td><td>${c.distanceKm}km</td><td>${fmt(c.prices.weekday)}</td><td>${fmt(c.prices.weekend)}</td><td>${fmt(c.prices.sameDay)}</td><td>${diff > 0 ? '+' : ''}${fmt(diff)}</td><td>${c.inRadius ? fmt(rec) : '—'}</td></tr>`;
  }).join('');
  const max = Math.max(1, ours, ...comps.map(c => c.prices.weekday));
  const inSorted = [...inR].sort((a, b) => b.prices.weekday - a.prices.weekday);
  const minP = inR.length ? Math.min(...inR.map(c => c.prices.weekday)) : 0;
  const maxP = inR.length ? Math.max(...inR.map(c => c.prices.weekday)) : 0;
  const barHtml = (price, label, sub, cls) =>
    `<div class="bar ${cls}"><span class="val">${fmt(price)}</span><div class="barwrap"><i style="height:${Math.max(2, Math.round(price / max * 100))}px"></i></div><span class="lbl">${label}<br>${sub}</span></div>`;
  $('#compChart').innerHTML =
    barHtml(ours, '우리(디럭스)', '기준', 'ours') +
    inSorted.map(c => barHtml(c.prices.weekday, c.name, c.distanceKm + 'km', '')).join('') +
    (avg > 0 ? `<div class="avg-line" id="avgLine"><span>평균 ${fmt(avg)}</span></div>` : '') +
    `<div class="summary">반경 ${radiusKm}km 내 ${inR.length}곳 · 평일 최저 ${fmt(minP)} · 최고 ${fmt(maxP)} · 평균 ${fmt(avg)} · 추천 평일가 ${fmt(rec)} (평균 기준, 최종 가격은 사장 결정)</div>`;
  // 평균선 위치: 실제 렌더된 막대 영역 기준으로 측정해 배치 (반응형 대응)
  const avgEl = document.getElementById('avgLine');
  if (avgEl) {
    const chartEl = $('#compChart');
    const wrap = chartEl.querySelector('.barwrap');
    if (wrap) {
      const cr = chartEl.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
      avgEl.style.top = (wr.bottom - cr.top - avg / max * 100) + 'px';
    }
  }
}

$('#typeFilter').onchange = () => { renderWeekly(); renderBoard(); };
$('#channelFilter').onchange = () => { renderWeekly(); renderBoard(); };
$('#prevBtn').onclick = () => { baseDate = addDays(baseDate, -7); renderDateNav(); renderWeekly(); renderBoard(); };
$('#nextBtn').onclick = () => { baseDate = addDays(baseDate, 7); renderDateNav(); renderWeekly(); renderBoard(); };

// 예약 추가 모달: 호실이 아니라 상품 타입(디럭스/미니/대실)으로 받는다. 호실은 미배정으로 들어간다.
function openAddModal() { $('#addModal').style.display = 'flex'; }
$('#addOpenBtn').onclick = openAddModal;
$('#fabAdd').onclick = openAddModal;
$('#kpiUnassigned').onclick = () => {
  const el = $('#unassignedCard');
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
};
$('#addCloseBtn').onclick = () => { $('#addModal').style.display = 'none'; };
$('#addModal').onclick = (e) => { if (e.target.id === 'addModal') $('#addModal').style.display = 'none'; };
$('#fType').onchange = () => { $('#fTimeWrap').style.display = $('#fType').value === 'DAYUSE' ? '' : 'none'; };

$('#addForm').onsubmit = async e => {
  e.preventDefault();
  const type = $('#fType').value;
  const isDayuse = type === 'DAYUSE';
  const checkIn = $('#fIn').value, checkOut = isDayuse ? checkIn : $('#fOut').value;
  const body = { typeId: isDayuse ? null : type, kind: isDayuse ? 'dayuse' : 'stay', channel: $('#fChannel').value, guestName: $('#fGuest').value, checkIn, checkOut, pricePerNight: isDayuse ? null : Number($('#fPrice').value) };
  if (isDayuse) body.timeRange = { startHour: Number($('#fStartHour').value), endHour: Number($('#fEndHour').value) };
  try {
    await api('/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    $('#addMsg').textContent = '예약 추가됨 (미배정으로 들어갔어요)';
    $('#addModal').style.display = 'none';
    await loadAll();
  } catch (err) { $('#addMsg').textContent = '실패: ' + err.message; }
};

// 15/15 마감: 조기퇴실로 방이 비었을 때만 수동 +1실 열기 (백엔드 extraRoomOpen API 전까지 mock)
$('#extraOpenBtn').onclick = async () => {
  try {
    await api('/api/rooms/extra-open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: baseDate }) });
    extraOpened.add(baseDate);
    showAssignMsg(`${baseDate} +1실 열림`);
  } catch (err) {
    extraOpened.add(baseDate);
    showAssignMsg(`${baseDate} +1실 열림 (mock — 백엔드 API가 아직 없어서 화면에서만 반영)`);
  }
  renderCloseBar();
};

$('#ruleForm').onsubmit = async e => {
  e.preventDefault();
  await api('/api/pricing/rules', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: $('#rName').value, threshold: Number($('#rThreshold').value), compare: $('#rCompare').value, scope: $('#rScope').value, raisePct: Number($('#rRaise').value), lowerPct: Number($('#rLower').value), closeChannels: [] }) });
  await loadAll();
};

$('#simBtn').onclick = async () => {
  const r = await api('/api/pricing/simulate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: $('#simDate').value, typeId: $('#simType').value }) });
  $('#simOut').innerHTML = `<div class="summary"><b>시뮬레이션 (dry-run)</b> · ${r.date} ${r.typeName} · 기본가 ${fmt(r.basePrice)} → 적용가 <b>${fmt(r.price)}</b> · 잔여 ${r.remaining}/${r.total}실<br>채널: ${r.channels.map(c => c.name + (c.open ? '(열림)' : '(닫힘)')).join(', ')}<br><pre>${r.log.join('\n')}</pre></div>`;
};

$('#radiusBtn').onclick = async () => { radiusKm = Number($('#radiusInput').value) || 3; comps = await api('/api/competitors?radiusKm=' + radiusKm); renderComps(); };
$('#compForm').onsubmit = async e => {
  e.preventDefault();
  await api('/api/competitors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: $('#cName').value, distanceKm: Number($('#cDist').value), prices: { weekday: Number($('#cWeekday').value), weekend: Number($('#cWeekend').value), sameDay: Number($('#cSame').value) } }) });
  comps = await api('/api/competitors?radiusKm=' + radiusKm); renderComps();
};
$('#icsBtn').onclick = async () => {
  const r = await api('/api/calendar/ics', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: $('#icsText').value });
  $('#icsOut').innerHTML = `<div class="summary">파싱됨 ${r.parsed}건 (dry-run, 확정 안 함)<br>${r.events.map(e => `${e.summary} · ${e.checkIn} ~ ${e.checkOut}`).join('<br>') || '이벤트 없음'}</div>`;
};

loadAll();
