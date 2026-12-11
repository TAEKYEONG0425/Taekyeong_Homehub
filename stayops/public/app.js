// StayOps front-end — sample data only.
const $ = s => document.querySelector(s);
const fmt = n => n.toLocaleString('ko-KR') + '원';
let rooms = [], types = [], channels = [], bookings = [], rules = [], comps = [];
let unassigned = []; // 미배정 예약 (호실 미지정: "디럭스-/미니-/대실-" 제목)
let radiusKm = 3;

async function api(path, opts) { const r = await fetch(path, opts); const t = await r.json().catch(() => ({})); if (!r.ok) throw new Error(t.error || r.status); return t; }
function chColor(id) { const c = channels.find(x => x.id === id); return c ? c.color : '#999'; }
function chName(id) { const c = channels.find(x => x.id === id); return c ? c.name : id; }
function addDays(s, n) { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }
function dateList(base, n) { return Array.from({ length: n }, (_, i) => addDays(base, i)); }

document.querySelectorAll('.tab').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
  document.querySelectorAll('.tabpage').forEach(x => x.classList.remove('active'));
  b.classList.add('active'); $('#tab-' + b.dataset.tab).classList.add('active');
  if (b.dataset.tab === 'competitors') renderComps(); // 숨김 상태에선 위치 계산이 0이 되므로 탭이 보인 뒤 다시 그린다
});

async function loadAll() {
  const st = await api('/api/status');
  $('#motelName').textContent = st.motelName + ' · 오늘 ' + st.today + ' · 잔여 ' + st.remainingToday + '/' + st.roomsTotal + '실';
  const rb = $('#remainBadge');
  const rem = st.remainingToday, tot = st.roomsTotal;
  if (rem <= 0) { rb.className = 'remain-badge danger'; rb.textContent = '만실 — 잔여 0실'; }
  else if (rem <= 2) { rb.className = 'remain-badge danger'; rb.textContent = '잔여 ' + rem + '실 — 마감 임박!'; }
  else if (rem <= 4) { rb.className = 'remain-badge warn'; rb.textContent = '잔여 ' + rem + '실 — 얼마 안 남음'; }
  else { rb.className = 'remain-badge'; rb.textContent = '잔여 ' + rem + '실 / 총 ' + tot + '실'; }
  ({ rooms, roomTypes: types } = await api('/api/rooms'));
  channels = await api('/api/channels');
  const allBookings = await api('/api/bookings');
  // roomId 없는 예약은 미배정으로 분리 (백엔드가 나중에 그렇게 내려줄 수 있음)
  bookings = allBookings.filter(b => b.roomId);
  unassigned = allBookings.filter(b => !b.roomId).map(normalizeUnassigned);
  await loadUnassigned(); // 백엔드 미배정 API 시도, 없으면 mock
  rules = await api('/api/pricing/rules');
  comps = await api('/api/competitors?radiusKm=' + radiusKm);
  $('#legend').innerHTML = channels.map(c => `<span style="background:${c.color}">${c.name}</span>`).join('');
  const tf = $('#typeFilter'); tf.innerHTML = '<option value="">전체</option>' + types.map(t => `<option value="${t.id}">${t.name}</option>`).join('');
  const cf = $('#channelFilter'); cf.innerHTML = '<option value="">전체</option>' + channels.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
  $('#fRoom').innerHTML = rooms.map(r => `<option value="${r.id}">${r.number}호 (${types.find(t => t.id === r.typeId)?.name || ''})</option>`).join('');
  $('#fChannel').innerHTML = channels.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
  $('#simType').innerHTML = types.map(t => `<option value="${t.id}">${t.name} (${fmt(t.basePrice)})</option>`).join('');
  renderCalendar(); renderBookings(); renderRules(); renderComps(); renderUnassigned();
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
// 백엔드 미배정 API가 아직 없어서 화면 확인용 mock 데이터.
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
  try {
    const list = await api('/api/bookings/unassigned');
    const seen = new Set(unassigned.map(u => u.id));
    for (const b of (Array.isArray(list) ? list : [])) {
      const u = normalizeUnassigned(b);
      if (!seen.has(u.id)) { unassigned.push(u); seen.add(u.id); }
    }
    return;
  } catch (e) { /* 백엔드 미구현: mock으로 동작 확인 */ }
  if (!unassigned.length) unassigned = mockUnassigned();
}
// 해당 미배정 예약 기간에 비어 있는 방 (타입 일치하는 것만; 대실은 아무 방)
function freeRoomsFor(u) {
  return rooms.filter(r => (!u.typeId || r.typeId === u.typeId) &&
    (!u.checkIn || !u.checkOut || !bookings.some(b => b.roomId === r.id && b.status === 'confirmed' && b.checkIn < u.checkOut && u.checkIn < b.checkOut)));
}
function renderUnassigned() {
  const n = unassigned.length;
  $('#unassignedCount').textContent = n + '건';
  const wrap = $('#unassignedList');
  if (!n) { wrap.innerHTML = '<div class="summary">미배정 예약이 없습니다.</div>'; return; }
  wrap.innerHTML = unassigned.map(u => {
    const free = freeRoomsFor(u);
    const typeName = u.typeId ? (types.find(t => t.id === u.typeId)?.name || u.typeId) : '대실(아무 방)';
    return `<div class="un-card" draggable="true" data-uid="${u.id}" style="border-left-color:${chColor(u.channel)}">
      <div class="un-title">${u.title}</div>
      <div class="un-meta">${chName(u.channel)} · ${typeName} · ${u.stayType}${u.timeRange ? ' ' + u.timeRange : ''}${u.transport ? ' · ' + (u.transport === '차' ? '차량' : '도보') : ''} · ${u.checkIn || ''} ~ ${u.checkOut || ''}</div>
      <div class="assign-row">
        <select data-room-sel="${u.id}">${free.length ? free.map(r => `<option value="${r.id}">${r.number}호 (${types.find(t => t.id === r.typeId)?.name || ''})</option>`).join('') : '<option value="">배정 가능한 방 없음</option>'}</select>
        <button data-assign="${u.id}" ${free.length ? '' : 'disabled'}>배정</button>
      </div>
    </div>`;
  }).join('');
  wrap.querySelectorAll('[data-assign]').forEach(btn => btn.onclick = () => {
    const u = unassigned.find(x => x.id === btn.dataset.assign);
    const sel = wrap.querySelector(`[data-room-sel="${u.id}"]`);
    if (u && sel && sel.value) assignRoom(u.id, sel.value);
  });
  wrap.querySelectorAll('.un-card').forEach(card => {
    card.ondragstart = e => { e.dataTransfer.setData('text/plain', card.dataset.uid); card.classList.add('dragging'); };
    card.ondragend = () => card.classList.remove('dragging');
  });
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
  if (u.typeId && room.typeId !== u.typeId) return showAssignMsg(`타입이 달라요: ${u.title}은(는) ${types.find(t => t.id === u.typeId)?.name || u.typeId} 전용이에요.`, true);
  if (!freeRoomsFor(u).some(r => r.id === roomId)) return showAssignMsg(`${room.number}호는 ${u.checkIn}~${u.checkOut}에 이미 예약이 있어요.`, true);
  try {
    await api('/api/bookings/' + id + '/assign-room', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roomId }) });
    unassigned = unassigned.filter(x => x.id !== id);
    showAssignMsg(`배정 완료: ${u.title} → ${room.number}호`);
    await loadAll();
  } catch (err) {
    // 백엔드 assign API 아직 없음 → mock 배정 (화면에서만 반영, 데모용)
    if (u.mock) {
      const typeId = u.typeId || room.typeId;
      const type = types.find(t => t.id === typeId);
      bookings.push({ id: u.id, roomId, typeId, channel: u.channel, guestName: u.guestName, checkIn: u.checkIn, checkOut: u.checkOut, pricePerNight: type ? type.basePrice : 0, totalPrice: 0, status: 'confirmed', source: 'mock-unassigned' });
      unassigned = unassigned.filter(x => x.id !== id);
      showAssignMsg(`배정됨 (mock — 백엔드 API가 아직 없어서 화면에서만 반영, 새로고침하면 사라짐): ${u.title} → ${room.number}호`);
      renderCalendar(); renderBookings(); renderUnassigned();
    } else {
      showAssignMsg('배정 실패: ' + err.message, true);
    }
  }
}

function renderCalendar() {
  const view = $('#viewSel').value;
  const days = view === 'day' ? 1 : view === 'week' ? 7 : 14;
  const base = $('#baseDate').value || '2026-12-11';
  const dates = dateList(base, days);
  const tf = $('#typeFilter').value, cf = $('#channelFilter').value;
  const list = rooms.filter(r => !tf || r.typeId === tf);
  let html = '<div class="cal-row cal-head"><div>객실</div>' + dates.map(d => `<div>${d.slice(5)}<br>${['일','월','화','수','목','금','토'][new Date(d + 'T00:00:00').getDay()]}</div>`).join('') + '</div>';
  let remTotal = 0, occTotal = 0;
  for (const r of list) {
    html += `<div class="cal-row"><div>${r.number}호</div>`;
    for (const d of dates) {
      const bs = bookings.filter(x => x.roomId === r.id && x.status === 'confirmed' && x.checkIn <= d && d < x.checkOut && (!cf || x.channel === cf));
      if (bs.length) {
        occTotal++;
        // 셀 안에 예약 건마다 채널 + 손님 이름을 세로로 쌓아서 표시 (건수 많으면 셀이 세로로 길어짐)
        html += `<div class="cell booked" title="${bs.map(b => b.id + ' ' + (b.guestName || '')).join(', ')}">` + bs.map(b => `<div class="bk" style="background:${chColor(b.channel)}"><span class="bk-ch">${chName(b.channel)}</span>${b.guestName ? `<br><span class="bk-name">${b.guestName}</span>` : ''}</div>`).join('') + '</div>';
      }
      else { remTotal++; html += `<div class="cell free droptarget" data-room="${r.id}" data-date="${d}">빈 방</div>`; }
    }
    html += '</div>';
  }
  $('#calendar').innerHTML = html;
  // 미배정 카드 드롭: 빈 방 칸에 떨어뜨리면 해당 방으로 배정
  document.querySelectorAll('#calendar .droptarget').forEach(cell => {
    cell.ondragover = e => { e.preventDefault(); cell.classList.add('drop-ok'); };
    cell.ondragleave = () => cell.classList.remove('drop-ok');
    cell.ondrop = e => {
      e.preventDefault(); cell.classList.remove('drop-ok');
      const uid = e.dataTransfer.getData('text/plain');
      if (uid) assignRoom(uid, cell.dataset.room);
    };
  });
  $('#summary').innerHTML = `<b>${base} ~ ${dates[dates.length - 1]}</b> · 표시 객실 ${list.length}개 · 빈 방 셀 ${remTotal} · 예약 셀 ${occTotal} · 점유율 ${Math.round(occTotal / Math.max(1, occTotal + remTotal) * 100)}% (샘플)`;
  // 타입별 잔여 (기준일 기준): 1실 이하 빨강, 2실 이하 주황
  const typeChips = types.map(t => {
    const tRooms = list.filter(r => r.typeId === t.id);
    if (!tRooms.length) return '';
    const tRem = tRooms.filter(r => !bookings.some(x => x.roomId === r.id && x.status === 'confirmed' && x.checkIn <= base && base < x.checkOut)).length;
    const low = tRem < tRooms.length; // 전실이 비어 있으면 경고 아님
    const cls = low && tRem <= 1 ? 'chip danger' : low && tRem <= 2 ? 'chip warn' : 'chip';
    const warn = low && tRem <= 1 ? ' — 얼마 안 남음!' : low && tRem <= 2 ? ' — 주의' : '';
    return `<span class="${cls}">${t.name} 잔여 ${tRem}/${tRooms.length}실${warn}</span>`;
  }).join('');
  $('#typeRemain').innerHTML = typeChips;
}

function roomNo(id) { const r = rooms.find(x => x.id === id); return (r ? r.number : String(id).replace(/^R/, '')) + '호'; }
function renderBookings() {
  const tb = document.querySelector('#bookingTable tbody');
  tb.innerHTML = bookings.map(b => `<tr><td>${b.id}</td><td>${roomNo(b.roomId)}</td><td>${chName(b.channel)}</td><td>${b.guestName}</td><td>${b.checkIn} ~ ${b.checkOut}</td><td>${fmt(b.pricePerNight)}/박</td><td>${b.status}</td><td>${b.status === 'confirmed' ? `<button data-cancel="${b.id}">취소</button>` : ''}</td></tr>`).join('');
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

$('#viewSel').onchange = renderCalendar; $('#typeFilter').onchange = renderCalendar; $('#channelFilter').onchange = renderCalendar; $('#baseDate').onchange = renderCalendar;
$('#prevBtn').onclick = () => { $('#baseDate').value = addDays($('#baseDate').value, -7); renderCalendar(); };
$('#nextBtn').onclick = () => { $('#baseDate').value = addDays($('#baseDate').value, 7); renderCalendar(); };

$('#addForm').onsubmit = async e => {
  e.preventDefault();
  try {
    await api('/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roomId: $('#fRoom').value, channel: $('#fChannel').value, guestName: $('#fGuest').value, checkIn: $('#fIn').value, checkOut: $('#fOut').value, pricePerNight: Number($('#fPrice').value) }) });
    $('#addMsg').textContent = '예약 추가됨 (샘플)'; await loadAll();
  } catch (err) { $('#addMsg').textContent = '실패: ' + err.message; }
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
