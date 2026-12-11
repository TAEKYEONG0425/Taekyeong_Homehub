// StayOps front-end — sample data only.
const $ = s => document.querySelector(s);
const fmt = n => n.toLocaleString('ko-KR') + '원';
let rooms = [], types = [], channels = [], bookings = [], rules = [], comps = [];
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

// 3단 메뉴 뼈대: 예약관리 / 객실관리 / 설정 (프론트 다듬기는 콩 담당)
document.querySelectorAll('.maintab').forEach(b => b.onclick = async () => {
  document.querySelectorAll('.maintab').forEach(x => x.classList.remove('active'));
  document.querySelectorAll('.mainpage').forEach(x => x.classList.remove('active'));
  b.classList.add('active'); $('#main-' + b.dataset.main).classList.add('active');
  if (b.dataset.main === 'rooms') await loadRoomsControl();
  if (b.dataset.main === 'settings') await loadSettings();
});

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
}
$('#settingsForm').onsubmit = async e => {
  e.preventDefault();
  await api('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ externalUrls: { roomsScreen: $('#setRoomsScreen').value, dashboard: $('#setDashboard').value }, competitorRadiusKm: Number($('#setRadius').value) || 3 }) });
  $('#settingsMsg').textContent = '저장됨';
};

let isSampleData = true;
let dateDefaultsApplied = false;
async function loadAll() {
  const st = await api('/api/status');
  isSampleData = !!st.sampleData;
  // 첫 로드에서 '오늘' 기준으로 달력·수기 예약 날짜를 맞춘다 (하드코딩 날짜 방지).
  if (!dateDefaultsApplied) {
    dateDefaultsApplied = true;
    if ($('#baseDate')) $('#baseDate').value = st.today;
    if ($('#fIn')) $('#fIn').value = st.today;
    if ($('#fOut')) $('#fOut').value = addDays(st.today, 1);
  }
  $('#motelName').textContent = st.motelName + ' · 오늘 ' + st.today + ' · 잔여 ' + st.remainingToday + '/' + st.roomsTotal + '실'
    + (st.overbookedCount ? ' · 오버부킹 ' + st.overbookedCount + '건' : '') + (st.unassignedCount ? ' · 미배정 ' + st.unassignedCount + '건' : '');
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
  if (rem <= 0) { rb.className = 'remain-badge danger'; rb.textContent = '만실 — 잔여 0실'; }
  else if (rem <= 2) { rb.className = 'remain-badge danger'; rb.textContent = '잔여 ' + rem + '실 — 마감 임박!'; }
  else if (rem <= 4) { rb.className = 'remain-badge warn'; rb.textContent = '잔여 ' + rem + '실 — 얼마 안 남음'; }
  else { rb.className = 'remain-badge'; rb.textContent = '잔여 ' + rem + '실 / 총 ' + tot + '실'; }
  ({ rooms, roomTypes: types } = await api('/api/rooms'));
  channels = await api('/api/channels');
  bookings = await api('/api/bookings');
  rules = await api('/api/pricing/rules');
  comps = await api('/api/competitors?radiusKm=' + radiusKm);
  $('#legend').innerHTML = channels.map(c => `<span style="background:${c.color}">${c.name}</span>`).join('');
  const tf = $('#typeFilter'); tf.innerHTML = '<option value="">전체</option>' + types.map(t => `<option value="${t.id}">${t.name}</option>`).join('');
  const cf = $('#channelFilter'); cf.innerHTML = '<option value="">전체</option>' + channels.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
  $('#fRoom').innerHTML = rooms.map(r => `<option value="${r.id}">${r.number}호 (${types.find(t => t.id === r.typeId)?.name || ''})</option>`).join('');
  $('#fChannel').innerHTML = channels.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
  $('#simType').innerHTML = types.map(t => `<option value="${t.id}">${t.name} (${fmt(t.basePrice)})</option>`).join('');
  renderCalendar(); renderBookings(); renderRules(); renderComps();
}

function renderCalendar() {
  const view = $('#viewSel').value;
  const days = view === 'day' ? 1 : view === 'week' ? 7 : 14;
  const base = $('#baseDate').value || new Date().toISOString().slice(0, 10);
  const dates = dateList(base, days);
  const tf = $('#typeFilter').value, cf = $('#channelFilter').value;
  // 타입 미확인 객실(null)은 어떤 타입 필터에서도 함께 보여준다 (호실별 타입 확정 전).
  const list = rooms.filter(r => !tf || !r.typeId || r.typeId === tf);
  let html = '<div class="cal-row cal-head"><div>객실</div>' + dates.map(d => `<div>${d.slice(5)}<br>${['일','월','화','수','목','금','토'][new Date(d + 'T00:00:00').getDay()]}</div>`).join('') + '</div>';
  let remTotal = 0, occTotal = 0;
  for (const r of list) {
    html += `<div class="cal-row"><div>${r.number}호</div>`;
    for (const d of dates) {
      // 대실은 체크인 당일에만 표시한다 (checkOut === checkIn).
      // 같은 방·같은 날 예약이 2건 이상이면(오버부킹) 전부 보여 주고 '중복'으로 표시한다.
      const hits = bookings.filter(x => x.roomId === r.id && x.status === 'confirmed'
        && (x.kind === 'dayuse' ? x.checkIn === d : (x.checkIn <= d && d < x.checkOut))
        && (!cf || x.channel === cf));
      if (hits.length) {
        occTotal++;
        const b = hits[0];
        const tag = b.kind === 'dayuse' && b.timeRange ? ' (대실 ' + b.timeRange.startHour + '-' + b.timeRange.endHour + '시)' : '';
        const extra = hits.length > 1
          ? `<br><b style="font-size:11px">중복 ${hits.length}건</b>` : '';
        html += `<div class="cell booked${hits.length > 1 ? ' conflict' : ''}" style="background:${chColor(b.channel)}" title="${hits.map(x => x.id + ' ' + x.guestName).join(' / ')}">${chName(b.channel)}<br>${b.guestName}${tag}${extra}</div>`;
      }
      else { remTotal++; html += `<div class="cell free">빈 방</div>`; }
    }
    html += '</div>';
  }
  $('#calendar').innerHTML = html;
  $('#summary').innerHTML = `<b>${base} ~ ${dates[dates.length - 1]}</b> · 표시 객실 ${list.length}개 · 빈 방 셀 ${remTotal} · 예약 셀 ${occTotal} · 점유율 ${Math.round(occTotal / Math.max(1, occTotal + remTotal) * 100)}%${isSampleData ? ' (샘플)' : ''}`;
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
  tb.innerHTML = bookings.map(b => `<tr><td>${b.id}${b.overbooked ? ' <b style="color:red">오버부킹</b>' : ''}</td><td>${b.roomId ? b.roomId.replace('R', '') + '호' : '미배정'}</td><td>${chName(b.channel)}</td><td>${b.guestName}${b.kind === 'dayuse' ? ' (대실' + (b.timeRange ? ' ' + b.timeRange.startHour + '-' + b.timeRange.endHour + '시' : '') + ')' : ''}${b.transport === 'walk' ? ' 도보' : b.transport === 'car' ? ' 차량' : ''}</td><td>${b.checkIn} ~ ${b.checkOut}</td><td>${b.pricePerNight == null ? '대실(요금 미정)' : fmt(b.pricePerNight) + '/박'}</td><td>${b.status}${b.assignment === 'unassigned' ? ' · 미배정' : ''}</td><td>${b.status === 'confirmed' ? `<button data-cancel="${b.id}">취소</button>` : ''}</td></tr>`).join('');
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
