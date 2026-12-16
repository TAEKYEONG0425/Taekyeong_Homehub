// 해밀(StayOps) front-end — 주간 달력 + 호실 카드판 + 미배정 배정 UI.
const $ = s => document.querySelector(s);
const fmt = n => n.toLocaleString('ko-KR') + '원';
const ROOMS_SCREEN_DEFAULT = 'https://williams-dive-contributing-aspects.trycloudflare.com/';
let rooms = [], types = [], channels = [], bookings = [], rules = [], comps = [];
// 대실 기본 요금 — 서버 /api/rooms 의 dayusePrice(30,000원)를 받아 둔다.
// 서버가 아직 안 내려주면 board-meta.js 의 같은 값(DAYUSE_DEFAULT_PRICE)을 쓴다.
let dayusePrice = 0;
let unassigned = []; // 미배정 예약 (호실 미지정: "디럭스-/미니-/대실-" 제목)
// 대실 줄 방 (태경님 2026-12-16) — 서버 /api/status 의 dayuseQueue.
// 항목: { roomId, roomNumber, title:'302호 대실 줄 방', fromDate, calendarDate, calendarState }
let dayuseQueue = [];
let radiusKm = 3;
// 사장이 [반경 적용]으로 직접 고르기 전에는 서버 설정(settings.competitorRadiusKm)을 따른다.
// (예전에는 설정 화면에 저장한 반경이 대시보드·수집 기본값에 반영되지 않았다 — 2026-12-12 점검)
let radiusUserSet = false;
let baseDate = null; // 주간 달력 기준일 (첫 로드에서 오늘로 초기화)
let todayStr = null;
let selectedUnassignedId = null; // 터치 배정: 선택된 미배정 예약
let dailyOpen = false; // [오늘 일정] 일간 일정 패널 펼침 여부
let dailyAssignOpenId = null; // [오늘 일정]에서 호실 선택 드롭다운을 펼친 미배정 카드 id
// 구글 캘린더 일반 일정(점검·청소·비품·메모성) — 지금 보고 있는 날짜치만 들고 있는다.
let generalEvents = [];
let generalEventsDate = null;
let generalEventsSyncedAt = null;
let generalEventsReq = 0; // 날짜를 빠르게 넘길 때 늦게 온 응답이 새 날짜를 덮어쓰지 않게
let dragPayload = null; // 지금 끌고 있는 카드 {kind:'u'|'b', id} — 드롭 가능/불가 판정에 쓴다
let carryOverSig = null; // 퇴실일 연장 줄 서명 — 1분 감시에서 이 값이 바뀌면 카드판을 다시 그린다
// 미배정 날짜 판정은 unassigned-filter.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
const UnassignedFilter = (typeof window !== 'undefined' && window.StayOpsUnassigned) || null;
// 호실 카드 타입 배지·주간 달력 건수 표기는 board-meta.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
const BoardMeta = (typeof window !== 'undefined' && window.StayOpsBoardMeta) || null;
// '실제로 확인된 금액' 판정은 booking-price.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
// — 캘린더 유입 예약의 기본가(85,000·45,000·30,000)를 금액처럼 그리지 않는다(태경님 2026-12-16 "싹 빼").
const BookingPrice = (typeof window !== 'undefined' && window.StayOpsBookingPrice) || null;
// 터치 드래그 시작 규칙(1초 꾹 누르기)은 touch-dnd.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
const TouchDnd = (typeof window !== 'undefined' && window.StayOpsTouchDnd) || null;
// 대실 시간(현장 5시간 대실) 계산은 dayuse-time.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
const DayUseTime = (typeof window !== 'undefined' && window.StayOpsDayUseTime) || null;
// 대실 줄 방 롱프레스(1초)·팝업 메뉴 규칙은 room-press.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
const RoomPress = (typeof window !== 'undefined' && window.StayOpsRoomPress) || null;
// 대실 시간 표기('15-20시' · '14:30-19:30')도 board-meta.js 한 곳에서만 만든다.
function dayuseTimeLabel(b) {
  if (!b) return '';
  if (BoardMeta && BoardMeta.dayHoursDisplay) return BoardMeta.dayHoursDisplay(b);
  if (BoardMeta && BoardMeta.dayHoursText) return BoardMeta.dayHoursText(b);
  const tr = b.timeRange;
  if (!tr || typeof tr === 'string' || tr.startHour == null || tr.endHour == null) return '';
  return tr.startHour + '-' + tr.endHour;
}
// 일간 일정(오늘 일정) 계산은 daily-view.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
const DailyView = (typeof window !== 'undefined' && window.StayOpsDailyView) || null;
// [오늘 일정] 미배정 카드 → 호실 후보(빈 방 우선·사용 중 구분) 계산은 assign-options.js 한 곳에서만
// (서버 테스트도 같은 파일을 쓴다. 겹침 기준은 서버 assign-room과 같다.)
const AssignOptions = (typeof window !== 'undefined' && window.StayOpsAssignOptions) || null;
// 캘린더 일반 일정(메모 위 카드) 그리기는 calendar-events-view.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
const CalEventsView = (typeof window !== 'undefined' && window.StayOpsCalEventsView) || null;
// 영업일(11:00 KST 기준) 계산은 business-day.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
const BusinessDay = (typeof window !== 'undefined' && window.StayOpsBusinessDay) || null;
// 메모 날짜·고정(📌) 규칙은 memo-view.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
const MemoView = (typeof window !== 'undefined' && window.StayOpsMemoView) || null;
// 호실 카드 위·아래 2단 구성·방 이동 판정은 room-card.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
const RoomCard = (typeof window !== 'undefined' && window.StayOpsRoomCard) || null;
// 퇴실일 연장 손님의 '체크아웃 연장 줄' 판정은 checkout-extension.js 한 곳에서만 (서버 테스트도 같은 파일을 쓴다)
const CheckoutExt = (typeof window !== 'undefined' && window.StayOpsCheckoutExtension) || null;
// 가격 규칙 행·삭제 계산은 rules-view.js 한 곳에서만 (페이지 DOM 없이도 테스트할 수 있다)
const RulesView = (typeof window !== 'undefined' && window.StayOpsRulesView) || null;
const LONG_PRESS_MS = TouchDnd ? TouchDnd.LONG_PRESS_MS : 1000;
const TOUCH_SLOP_PX = TouchDnd ? TouchDnd.TOUCH_SLOP_PX : 10;
const ARMING_MS = TouchDnd ? TouchDnd.ARMING_MS : 250;
// 펼친 주간 달력 한 칸에 보이는 얇은 칩 최대 개수 — 넘으면 '··· (+N)' 한 줄로 접는다.
// (태경님 2026-12-12: 구글 캘린더처럼 컴팩트하게, 전체는 [오늘 일정 보기]에서)
const WEEK_CHIP_MAX = 6;

async function api(path, opts) { const r = await fetch(path, opts); const t = await r.json().catch(() => ({})); if (!r.ok) throw new Error(t.error || r.status); return t; }
function chColor(id) { const c = channels.find(x => x.id === id); return c ? c.color : '#999'; }
function chName(id) { const c = channels.find(x => x.id === id); return c ? c.name : id; }
// 채널 한 글자 배지 (주간 달력 칩: 야·때·아·꿀·네)
const CH_SHORT = { yeogi: '때', nol: '야', agoda: '아', kkulstay: '꿀', naver: '네', google: '구', cash: '현', card: '카' };
function chShort(id) { return CH_SHORT[id] || chName(id); }
// 호실 카드용 채널 풀네임 배지 — 태경님 최종 채널 색상 6종(2026-12-12):
//   여기어때 #E53935 · 야놀자 #1E88E5 · 꿀스테이 #EAB308 · 네이버 #03C75A · 아고다 #7E57C2 · 현금/카드 #6B7280
// '직접/전화'(manual)는 폐지 — 현장 결제는 현금(cash)·카드(card) 둘로 나뉜다.
const CH_FULL = { nol: '야놀자', yeogi: '여기어때', agoda: '아고다', kkulstay: '꿀스테이', naver: '네이버', google: '구글', cash: '현금', card: '카드' };
const CH_CLASS = { nol: 'ch-nol', yeogi: 'ch-yeogi', agoda: 'ch-agoda', kkulstay: 'ch-kkulstay', naver: 'ch-naver', google: 'ch-google', cash: 'ch-cash', card: 'ch-card' };
const CH_BRAND = { nol: '#1E88E5', yeogi: '#E53935', agoda: '#7E57C2', kkulstay: '#EAB308', naver: '#03C75A', google: '#4285F4', cash: '#6B7280', card: '#6B7280' };
// 현금·카드는 둘 다 회색으로 통일한다(태경님 2026-12-12) — 색이 아니라 배지 글자('현금'·'카드')로 구분한다.
function chFull(id) { return CH_FULL[id] || chName(id); }
function chBrand(id) { return CH_BRAND[id] || chColor(id); }
// 채널을 모를 때는 회색(현금·카드와 같은 색)으로 그린다 — 예전 '직접'(보라회색)은 없앴다.
function chBadgeClass(id) { return CH_CLASS[id] || 'ch-cash'; }
// 캘린더 제목에서 딸려온 채널·차량·메모(\"차유미(때)차 3257. 미리주\")를 카드용 이름으로 정리
function guestShort(name) {
  if (!name) return '—';
  const s = String(name).replace(/\s*\((때|야|아|꿀|네|현|카)\)[\s\S]*$/, '').trim();
  return s || String(name);
}
// 카드·목록에 보이는 이름: 영문 예약자면 옆에 괄호로 한글을 붙인다 — 'daeseop kim(김대섭)'
// (원본 guestName·캘린더 제목은 건드리지 않는다. 변환은 board-meta.js)
function guestDisplay(name) {
  const s = guestShort(name);
  return BoardMeta && BoardMeta.formatGuestNameKo ? BoardMeta.formatGuestNameKo(s) : s;
}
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
  document.querySelector('.toolbar')?.classList.toggle('not-calendar', b.dataset.tab !== 'calendar');
  if ($('#viewSelect')) $('#viewSelect').value = b.dataset.tab;
  // 달력 탭으로 돌아오면 숨어 있는 동안(폭 0) 못 잰 칸 폭을 다시 맞춘다
  if (b.dataset.tab === 'calendar') scheduleWeekCellWidth();
  if (b.dataset.tab === 'competitors') renderComps(); // 숨김 상태에선 위치 계산이 0이 되므로 탭이 보인 뒤 다시 그린다
  if (b.dataset.tab === 'settings') loadSettings();      // 웹 설정(채널·요금)은 #settings 로만 연다
});
// 모바일: 헤더의 서브탭 대신 툴바의 '보기' 선택으로 같은 전환
$('#viewSelect').onchange = (e) => {
  const t = document.querySelector('.tab[data-tab="' + e.target.value + '"]');
  if (t) t.click();
  const page = $('#tab-' + e.target.value);
  if (page) page.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

// 3단 메뉴(예약관리/객실관리/설정)는 헤밀 앱 하단 탭과 겹쳐서 웹에서는 없앴다.
// 웹 상단 서브 탭 4개(통합 달력 · 가격 엔진 · 경쟁가 대시보드 · 예약 · 작업)로만 쓴다.
// '설정'도 헤밀 앱 하단 [설정]과 겹치므로 웹 탭에서 뺐다(2026-12-12 #39216)
// — 화면과 저장 API는 남겨 두고 주소 끝 #settings 로만 열 수 있게 한다.
// ([실행 작업 보기]·[구글 캘린더 가져오기]도 설정 화면 맨 밑으로 옮겼다 — 2026-12-12 태경 님 요청.)
function openHashTab() {
  const h = (location.hash || '').replace(/^#/, '');
  if (h !== 'settings' && h !== 'tab-settings') return;
  const page = $('#tab-settings');
  if (!page) return;
  document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
  document.querySelectorAll('.tabpage').forEach(x => { if (x !== page) x.classList.remove('active'); });
  page.classList.add('active');
  document.querySelector('.toolbar')?.classList.add('not-calendar');
  loadSettings();
}
window.addEventListener('hashchange', openHashTab);
async function loadRoomsTab() {
  // (옛 웹 객실관리 탭은 헤밀 앱 하단 '객실관리'와 중복이라 화면에서 뺐다. 링크만 설정에 남긴다.)
}

async function loadSettings() {
  const s = await api('/api/settings');
  $('#setRoomsScreen').value = s.externalUrls?.roomsScreen || '';
  $('#setDashboard').value = s.externalUrls?.dashboard || '';
  $('#setRadius').value = s.competitorRadiusKm ?? 3;
  // 채널 연동 설정 (백엔드 없으면 기본값/확인 중)
  const ac = $('#setAutoClose');
  if (ac) ac.checked = s.autoCloseChannels === true;
  // 파트너 계정은 아래 채널별 카드(loadPartnerAccounts → /api/channels/credentials)에서만
  // 아이디·비밀번호를 다룬다. 예전의 #setAcct-* 입력칸·channelAccounts 필드는 화면에서도
  // 서버에서도 쓰지 않아 없앴다(비밀번호는 data/channel-secrets.json 한 곳에만).
  renderBridgeStatus(s.bridge || bridgeInfo);
  loadHomeAgentStatus();
  loadPartnerAccounts();
}

// ---- 채널 파트너 계정 패널 --------------------------------------------------
// 아이디만 화면에 보여주고 비밀번호는 절대 렌더링하지 않는다(마스킹만).
// 로그인·비밀번호는 금고(vault)에 있고 브리지가 직접 쓰기 때문에,
// 웹 화면·서버 state.json·GitHub 어디에도 평문이 남지 않는다.
const PARTNER_CHANNELS = [
  { id: 'agoda', name: '아고다', loginId: 'wldnjs8584@naver.com', note: '숙소 ID 84905909', url: 'https://portal.agoda.com/' },
  { id: 'yeogi', name: '여기어때', loginId: 'xorud8584', note: '동성로 해밀스테이 업체', url: 'https://ad.goodchoice.kr/' },
  { id: 'nol', name: '놀 (NOL)', loginId: 'xorud8584@naver.com', note: '대구 동성로 해밀스테이', url: 'https://partner.yanolja.com/' },
  { id: 'kkulstay', name: '꿀스테이', loginId: 'xorud8584', note: '대구 대봉 해밀스테이', url: 'https://pms.coolstay.co.kr/' },
  { id: 'naver', name: '네이버 스마트플레이스', loginId: 'xorud8584', note: 'bizes 878582 · haemil-stay', url: 'https://partner.booking.naver.com/bizes/878582' },
];
let partnerStatus = null;
let channelCreds = {};
async function loadPartnerAccounts() {
  try { partnerStatus = await api('/api/channels/status'); } catch (_) { partnerStatus = null; }
  try {
    const c = await api('/api/channels/credentials');
    channelCreds = Object.fromEntries(((c && c.channels) || []).map(x => [x.id, x]));
  } catch (_) { channelCreds = {}; }
  renderPartnerAccounts();
}
function renderPartnerAccounts() {
  const wrap = $('#partnerAccounts');
  if (!wrap) return;
  const byId = Object.fromEntries(((partnerStatus && partnerStatus.channels) || []).map(c => [c.id, c]));
  const bridgeOn = Boolean(partnerStatus && partnerStatus.bridge && partnerStatus.bridge.connected);
  // 직접 로그인(원격 화면) 창이 열려 있으면 맨 위에 진행 중 안내를 둔다 — 브리지가 쉬고 있다는 사실을 숨기지 않는다.
  const ml = (partnerStatus && partnerStatus.manualLogin) || null;
  const mlBanner = ml && ml.active ? `<div class="ml-banner" data-manual-banner="1">
      <b>🔑 ${manualLoginName(ml.channelId)} 직접 로그인 진행 중</b>
      <span>${ml.startedAt ? '열린 시각 ' + String(ml.startedAt).replace('T', ' ').slice(5, 16) + ' · ' : ''}브리지 일시 중지</span>
      <span class="ml-banner-actions">
        <button type="button" class="btn-ghost" data-manual-open="1">화면 다시 열기</button>
        <button type="button" class="btn-gold" data-manual-done="1">로그인 완료 · 닫기</button>
      </span>
    </div>` : '';
  wrap.innerHTML = mlBanner + PARTNER_CHANNELS.map(p => {
    const c = byId[p.id] || {};
    const cred = channelCreds[p.id] || {};
    const loginId = cred.loginId || p.loginId || '';
    const pwSet = Boolean(cred.passwordSet);
    const stateText = c.hasSession ? '세션 연결됨' : c.configured ? '계정 준비됨(세션 없음)' : '미준비';
    const cls = c.hasSession ? 'ok' : c.configured ? 'warn' : 'off';
    const last = c.lastSyncAt ? String(c.lastSyncAt).replace('T', ' ').slice(5, 16) : '—';
    const pending = c.pendingJobs ? ` · 대기 ${c.pendingJobs}` : '';
    return `<div class="partner-row" data-ch="${p.id}">
      <div class="pn"><b>${p.name}</b><span class="pn-note">${p.note}</span>
        <a class="plink" href="${(c.partnerUrl || p.url)}" target="_blank" rel="noopener noreferrer">파트너센터 바로가기 ↗</a></div>
      <div class="pid"><span class="lbl">아이디</span><input class="cred-id" data-id="${p.id}" value="${loginId.replace(/"/g, '&quot;')}" placeholder="아이디 입력"></div>
      <div class="ppw"><span class="lbl">비밀번호 <button type="button" class="eye" data-eye="${p.id}" aria-label="비밀번호 보기" title="비밀번호 보기/숨기기">👁️</button></span>
        <input class="cred-pw" data-pw="${p.id}" type="password" autocomplete="new-password" placeholder="${pwSet ? '저장됨 — 👁️로 확인' : '직접 입력 시 눈 버튼으로 확인'}"></div>
      <div class="pst"><span class="pill ${cls}">${stateText}</span><span class="pn-note">연결 확인 ${last}${pending}</span></div>
      <div class="pact">
        <button type="button" class="btn-ghost" data-save="${p.id}">저장</button>
        <button type="button" class="btn-ghost" data-check="${p.id}">연결 확인</button>
        <button type="button" class="btn-ghost" data-sync="${p.id}">동기화</button>
        <button type="button" class="btn-ghost manual-login-btn" data-manual="${p.id}" title="원격 화면에서 직접 로그인 — 브리지와 같은 크롬 프로필에 세션을 남깁니다">🔑 직접 로그인</button>
      </div>
    </div>`;
  }).join('') + `<p class="hint">브리지 상태: ${bridgeOn ? '연결됨' : '끊김'} · 아이디+비밀번호는 <b>haemil 서버 data/channel-secrets.json(권한 600)</b>에만 저장되고 GitHub에는 올라가지 않습니다. 배포 시 data/ 폴더는 제외되어 덮어써지지 않습니다.</p>`;

  // 👁️ 비밀번호 보기/숨기기 (값은 눌렀을 때만 서버에서 가져온다)
  wrap.querySelectorAll('[data-eye]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.eye;
      const inp = wrap.querySelector(`[data-pw="${id}"]`);
      if (!inp) return;
      if (inp.type === 'text') { inp.type = 'password'; btn.textContent = '👁️'; return; }
      if (!inp.value) {
        try {
          const r = await api('/api/channels/' + id + '/credentials?reveal=1');
          inp.value = r.password || '';
          if (!r.password) showSettingsMsg('저장된 비밀번호가 없습니다. 직접 입력해 주세요.');
        } catch (err) { showSettingsMsg('비밀번호 조회 실패: ' + err.message, true); return; }
      }
      inp.type = 'text';
      btn.textContent = '🙈';
    };
  });
  // 저장 → POST /api/channels/:id/credentials (서버 로컬 파일에만)
  wrap.querySelectorAll('[data-save]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.save;
      const idInp = wrap.querySelector(`[data-id="${id}"]`);
      const pwInp = wrap.querySelector(`[data-pw="${id}"]`);
      const body = { loginId: idInp ? idInp.value.trim() : '' };
      if (pwInp && pwInp.value) body.password = pwInp.value;
      btn.disabled = true;
      try {
        await api('/api/channels/' + id + '/credentials', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        showSettingsMsg(`${PARTNER_CHANNELS.find(x => x.id === id).name}: 저장됨 (서버 로컬 파일에만)`);
        if (pwInp) { pwInp.value = ''; pwInp.type = 'password'; }
        await loadPartnerAccounts();
      } catch (err) {
        showSettingsMsg('저장 실패: ' + err.message, true);
      } finally { btn.disabled = false; }
    };
  });
  // 연결 확인
  wrap.querySelectorAll('[data-check]').forEach(btn => {
    btn.onclick = async () => {
      btn.disabled = true;
      try { await loadPartnerAccounts(); } finally { btn.disabled = false; }
    };
  });
  // 동기화 — 파트너센터에서 오늘 재고·예약을 다시 읽는 작업을 큐에 넣는다
  wrap.querySelectorAll('[data-sync]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.sync;
      const name = PARTNER_CHANNELS.find(x => x.id === id).name;
      btn.disabled = true;
      try {
        const r = await api('/api/channels/' + id + '/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
        const job = (r.jobs && r.jobs[0]) || null;
        showSettingsMsg(`${name}: ${job ? '작업 ' + job.id + ' (' + job.status + ')' : (r.note || '동기화 요청됨')}`);
        await loadPartnerAccounts();
      } catch (err) {
        showSettingsMsg('동기화 실패: ' + err.message, true);
      } finally { btn.disabled = false; }
    };
  });
  // 🔑 직접 로그인 — noVNC 원격 화면을 띄우고, 로그인하는 동안 브리지를 멈춘다
  wrap.querySelectorAll('[data-manual]').forEach(btn => {
    btn.onclick = () => openManualLogin(btn.dataset.manual);
  });
  wrap.querySelectorAll('[data-manual-done]').forEach(btn => {
    btn.onclick = () => finishManualLogin();
  });
  wrap.querySelectorAll('[data-manual-open]').forEach(btn => {
    btn.onclick = () => showManualLoginModal(ml, ml && ml.channelId);
  });
}
function showSettingsMsg(text, isErr) {
  const el = $('#settingsMsg');
  if (!el) return;
  el.textContent = text;
  el.style.color = isErr ? '#c62828' : '#0d7a4b';
}

// ---- 채널 직접 로그인(noVNC 원격 화면) ---------------------------------------
// 왜 필요한가: 놀·네이버·여기어때는 데이터센터 IP·자동 브라우저에 봇 검사(Cloudflare)나 2차 인증을
// 띄워 저장된 아이디/비밀번호로는 로그인이 막힌다. 사장님이 원격 화면에서 직접 로그인하면 그 세션(쿠키)이
// 브리지와 **같은 크롬 프로필**에 남아, 이후 실행기 작업이 그 세션을 그대로 쓴다.
// 창이 열려 있는 동안 서버는 브리지를 멈춘다(state.bridgePaused) — 같은 프로필을 두 크롬이 쓰면 깨진다.
//  path=vnc/websockify: 프록시가 /vnc/ 아래로 websockify 를 넘겨 주므로 noVNC 기본 상대경로로는 붙지 않는다.
const MANUAL_LOGIN_VNC = '/vnc/vnc.html?autoconnect=1&resize=scale&reconnect=1&path=vnc/websockify';
let manualLoginViewState = null;
function manualLoginName(id) {
  if (!id) return '채널';
  const p = PARTNER_CHANNELS.find(x => x.id === id);
  if (p) return p.name;
  return (typeof CHV_META !== 'undefined' && CHV_META[id] && CHV_META[id].name) || id;
}
function manualLoginNotify(text, isErr) {
  showSettingsMsg(text, isErr);
  if (typeof chvMsg === 'function' && $('#chv2Cards')) chvMsg(text, isErr);
}
function showManualLoginModal(view, channelId) {
  const modal = $('#manualLoginModal');
  if (!modal) return;
  manualLoginViewState = view || manualLoginViewState;
  const id = channelId || (view && view.channelId) || null;
  const name = manualLoginName(id);
  const title = $('#manualLoginTitle');
  if (title) title.textContent = `${name} 직접 로그인`;
  const started = view && view.startedAt ? String(view.startedAt).replace('T', ' ').slice(5, 16) : '';
  const hint = $('#manualLoginHint');
  if (hint) hint.textContent = `원격 화면에서 ${name} 파트너센터에 로그인해 주세요${started ? ` (창 연 시각 ${started})` : ''}. 로그인하는 동안 브리지는 새 작업을 가져가지 않습니다. [로그인 완료 · 닫기]를 누르면 창을 닫고 세션을 1회 확인합니다.`;
  // 서버가 준 vncUrl(없으면 기본값)을 그대로 쓴다 — 쿼리를 잘라 버리면 path=vnc/websockify 가 사라져
  // noVNC 가 엉뚱한 곳으로 붙으려다 까만 화면이 된다. 쿼리가 없는 값에만 기본 파라미터를 붙인다.
  const vncBase = (view && view.vncUrl) || MANUAL_LOGIN_VNC;
  const url = vncBase.includes('?') ? vncBase : `${vncBase}?autoconnect=1&resize=scale`;
  const frame = $('#manualLoginFrame');
  if (frame && frame.getAttribute('src') !== url) frame.src = url;
  const tab = $('#manualLoginOpenTab');
  if (tab) tab.href = url;
  const msg = $('#manualLoginMsg');
  if (msg) msg.textContent = '화면이 안 보이면 서버의 원격 화면(Xvfb :99 + noVNC)이 켜져 있는지 확인해 주세요.';
  modal.style.display = 'flex';
}
function hideManualLoginModal() {
  const modal = $('#manualLoginModal');
  if (modal) modal.style.display = 'none';
  const frame = $('#manualLoginFrame');
  if (frame) frame.src = 'about:blank';
}
async function openManualLogin(channelId) {
  if (!channelId) return;
  const name = manualLoginName(channelId);
  const btn = document.querySelector(`[data-manual="${channelId}"]`);
  if (btn) btn.disabled = true;
  manualLoginNotify(`${name}: 직접 로그인 화면을 여는 중…`);
  try {
    const r = await api('/api/channels/manual-login/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channelId }),
    });
    showManualLoginModal(r, r.channelId || channelId);
    manualLoginNotify(r.note || `${name}: 직접 로그인 화면을 열었습니다.`);
    await loadPartnerAccounts();
  } catch (err) {
    hideManualLoginModal();
    manualLoginNotify(`${name}: 직접 로그인 화면을 열지 못했습니다 — ${err.message}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}
// [로그인 완료 · 닫기] — 창을 정상 종료(쿠키 저장)하고 브리지를 재개한 뒤 그 채널을 1회 동기화한다.
// keep=true 면 화면(모달)만 닫고 창은 열어 둔다 — 브리지는 계속 멈춘 상태로 남는다.
async function finishManualLogin({ keep = false } = {}) {
  const view = manualLoginViewState || {};
  const name = manualLoginName(view.channelId);
  if (keep) {
    hideManualLoginModal();
    manualLoginNotify(`${name}: 창은 열어 둡니다. 브리지는 계속 멈춰 있으니 로그인을 마치면 [로그인 완료 · 닫기]를 눌러 주세요.`);
    return;
  }
  const btn = $('#manualLoginDoneBtn');
  if (btn) btn.disabled = true;
  const msg = $('#manualLoginMsg');
  if (msg) msg.textContent = '창을 닫고 쿠키를 저장하는 중…';
  try {
    const r = await api('/api/channels/manual-login/stop', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sync: true }),
    });
    hideManualLoginModal();
    manualLoginViewState = null;
    const queued = r.sync && r.sync.queued ? ` · 세션 확인 ${r.sync.queued}건 큐에 넣음` : '';
    manualLoginNotify(`${name}: 직접 로그인 창을 닫았습니다${queued}. 브리지를 다시 재개합니다.`);
    await loadPartnerAccounts();
    if (typeof loadChannelLive === 'function') loadChannelLive().catch(() => {});
  } catch (err) {
    manualLoginNotify(`${name}: 직접 로그인 창을 닫지 못했습니다 — ${err.message}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}
if ($('#manualLoginDoneBtn')) $('#manualLoginDoneBtn').onclick = () => finishManualLogin();
if ($('#manualLoginKeepBtn')) $('#manualLoginKeepBtn').onclick = () => finishManualLogin({ keep: true });
if ($('#manualLoginModal')) {
  $('#manualLoginModal').onclick = (e) => { if (e.target.id === 'manualLoginModal') finishManualLogin({ keep: true }); };
}
// ---- 집 PC 원격 크롬(역터널) 상태 배지 -------------------------------------
// 집 PC 에이전트가 붙어 있으면 실행기가 집 PC 크롬(실회선·실제 프로필)을 쓴다.
// 설정 화면 채널 영역과 채널 관리 카드 위에 '집 PC 연결됨 / 집 PC 끊김'을 실시간(SSE)으로 보여 준다.
let homeAgentStatus = null;
function renderHomeAgentStatus(st) {
  if (st !== undefined) homeAgentStatus = st;
  const v = homeAgentStatus || null;
  const connected = Boolean(v && v.connected);
  const enabled = Boolean(v && v.enabled);
  const label = connected ? '🏠 집 PC 연결됨' : (enabled ? '🏠 집 PC 끊김' : '🏠 집 PC 미설정');
  const agent = (v && v.agent) || null;
  const title = connected
    ? `집 PC 크롬을 원격으로 씁니다${agent && agent.hostname ? ` (${agent.hostname}${agent.chromePort ? ' · 포트 ' + agent.chromePort : ''})` : ''}`
    : (enabled ? '집 PC 에서 StayOps 에이전트(start-stayops-agent.bat)를 실행하면 붙습니다.' : '서버에 STAYOPS_HOME_AGENT_TOKEN 이 없어 집 PC 연결을 받지 않습니다.');
  const badge = $('#homeAgentBadge');
  if (badge) {
    badge.hidden = false;
    badge.textContent = label;
    badge.title = title;
    badge.className = 'home-agent-badge ' + (connected ? 'on' : 'off');
  }
  const line = $('#homeAgentStatus');
  if (line) {
    const seen = connected && v && v.lastSeenAt ? String(v.lastSeenAt).replace('T', ' ').slice(5, 16) : null;
    line.textContent = `집 PC 원격 크롬: ${connected ? '연결됨' : (enabled ? '끊김' : '미설정(서버 토큰 없음)')}${seen ? ` · 마지막 신호 ${seen}` : ''}${connected ? '' : ' · 집 PC에서 start-stayops-agent.bat 을 실행하세요'}`;
    line.className = 'home-agent-status ' + (connected ? 'on' : 'off');
    line.title = title;
  }
}
async function loadHomeAgentStatus() {
  try { renderHomeAgentStatus(await api('/api/home-agent/status')); }
  catch (_) { renderHomeAgentStatus(null); }
}
function onHomeAgentFrame(ev) {
  let data = null;
  try { data = JSON.parse((ev && ev.data) || '{}'); } catch (_) { data = null; }
  if (!data || data.type !== 'home-agent') return;
  renderHomeAgentStatus(data);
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
  // 서버가 실제로 쓰는 설정만 보낸다 — 파트너 계정은 /api/channels/:id/credentials 로만 저장한다.
  const payload = {
    externalUrls: { roomsScreen: $('#setRoomsScreen').value, dashboard: $('#setDashboard').value },
    autoCloseChannels: $('#setAutoClose') ? $('#setAutoClose').checked : false,
  };
  const radiusRaw = $('#setRadius') ? String($('#setRadius').value).trim() : '';
  // 비어 있으면 보내지 않고, 값이 있으면 그대로 보내 서버가 0.5~50km 범위를 검사하게 한다.
  if (radiusRaw !== '') payload.competitorRadiusKm = Number(radiusRaw);
  try {
    const s = await api('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    // 저장한 반경은 대시보드 기본값이 된다(직접 [반경 적용]을 누르기 전까지).
    if (!radiusUserSet && Number.isFinite(Number(s.competitorRadiusKm)) && Number(s.competitorRadiusKm) > 0) {
      radiusKm = Number(s.competitorRadiusKm);
      if ($('#radiusInput')) $('#radiusInput').value = radiusKm;
    }
    showSettingsMsg('저장됨');
  } catch (err) {
    showSettingsMsg('저장 실패: ' + err.message, true);
  }
};

let memos = []; // 공용 메모 (예약 목록 위)
let isSampleData = true;
let dateDefaultsApplied = false;
// ---- 0초 즉시 반영(낙관적 UI) ------------------------------------------------
// 서버는 구글 캘린더 flushWritesNow()까지 기다려서 배정·이동·연장 응답이 1~2초 걸린다.
// 손에 딜레이가 느껴지지 않도록 API를 보내기 **직전**에 화면 상태를 먼저 바꿔 0ms로 그린다.
//  - 성공하면 서버 정식 상태(res·loadAll)로 맞춘다.
//  - 실패(409 등)하면 미리 떠 둔 스냅샷으로 깔끔하게 되돌리고 에러 토스트를 띄운다.
function boardSnapshot() {
  return { bookings: JSON.parse(JSON.stringify(bookings)), unassigned: JSON.parse(JSON.stringify(unassigned)) };
}
function restoreBoardSnapshot(snap) {
  if (!snap) return;
  if (Array.isArray(snap.bookings)) bookings = snap.bookings;
  if (Array.isArray(snap.unassigned)) unassigned = snap.unassigned;
  selectedUnassignedId = null;
}
// 변경 직전 호출 — 스냅샷을 떠 두고 내 변경의 echo를 무시하게 표시한다.
function beginOptimistic() {
  markLocalChange();
  return boardSnapshot();
}
function rollbackOptimistic(snap) {
  restoreBoardSnapshot(snap);
  paintBoardInstant();
}
// 호실 카드판·미배정 칸만 즉시 다시 그린다(서버 응답을 기다리지 않는다).
function paintBoardInstant() {
  try {
    renderDateNav(); renderWeekly(); renderBoard(); renderUnassigned();
    renderBookings(); renderKpis(); renderDailyView();
    // 배정·취소 즉시 월간 달력의 빨간 동그라미까지 지운다(0초 낙관적 UI)
    if (monthCalOpen) renderMonthCal();
    const cnt = $('#bookingCount');
    if (cnt) cnt.textContent = '확정 ' + bookings.length + '건';
  } catch (_) { /* 그리기 오류는 곧 오는 loadAll이 회복한다 */ }
}
// 미배정 카드 → 호실 카드(화면용 임시 예약). 서버 응답이 오면 loadAll이 진짜 값으로 바꾼다.
function optimisticBookingFromUnassigned(u, roomId) {
  const room = rooms.find(r => r.id === roomId) || null;
  const typeId = u.typeId || (room && room.typeId) || null;
  const type = types.find(t => t.id === typeId);
  return {
    id: u.id, roomId, typeId, channel: u.channel,
    guestName: u.guestName || u.title || '손님',
    checkIn: u.checkIn, checkOut: u.checkOut,
    kind: u.kind || (u.stayType === '대실' ? 'dayuse' : 'stay'),
    pricePerNight: type ? type.basePrice : 0, totalPrice: 0,
    status: 'confirmed', assignment: 'assigned',
    calendarTitle: u.calendarTitle || u.title || null,
    transport: u.transport || null, timeRange: u.timeRange || null,
    extension: u.extension || null,
    source: u.source || 'optimistic-ui', optimistic: true,
  };
}

// ---- 실시간 동기화(SSE + 가시성·버전 폴백) ----------------------------------
// 다른 폰·인터넷 창에서 바꾼 내용이 새로고침 없이 1초 안에 따라온다.
//  - EventSource('/api/events')의 'state-changed' → 150ms 디바운스 후 loadAll()
//  - 드래그 중·입력 중·모달 열림이면 화면을 덮어쓰지 않고 pendingReload로 미뤄 둔다
//  - WebView에서 SSE가 끊겨도 5초마다 GET /api/version(rev)로 따라잡는다
let stateEventSource = null;
let lastKnownRev = 0;
let pendingReload = false;      // 드래그·입력·모달 때문에 미뤄 둔 새로고침
let pendingSince = 0;
let reloadTimer = null;
let suppressRemoteUntil = 0;    // 내가 보낸 변경의 echo는 무시(어차피 곧 loadAll이 따라온다)
let reloadInFlight = false;
let streamRetryTimer = null;
let streamRetryDelay = 1000;
// 남이 바꾼 내용이 와도 지금은 화면을 덮어쓰면 안 되는 순간인가.
function isBoardBusy() {
  if (dragPayload || touchDrag) return true;             // 카드를 끌고 있는 중
  const el = document.activeElement;
  if (el) {
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;  // 입력 중
    if (el.isContentEditable) return true;
  }
  for (const m of document.querySelectorAll('.modal')) {  // 확인창·예약 추가 창이 떠 있음
    if (m.style.display && m.style.display !== 'none') return true;
    if (!m.style.display && window.getComputedStyle && window.getComputedStyle(m).display !== 'none') return true;
  }
  return false;
}
function markLocalChange() { suppressRemoteUntil = Date.now() + 1200; }
function requestReload(reason, waitMs) {
  if (Date.now() < suppressRemoteUntil) return;   // 방금 내가 보낸 변경의 echo
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(flushRemoteReload, waitMs == null ? 150 : waitMs);
}
function flushRemoteReload() {
  reloadTimer = null;
  // 끌고 있는 카드·입력 중인 글자·열어 둔 창을 덮어쓰면 안 될 것 같으면 끝난 뒤로 미룬다.
  // (20초가 넘도록 손을 안 때면 최신 데이터가 더 중요하므로 그냥 새로 그린다)
  if (isBoardBusy() && Date.now() - pendingSince < 20000) {
    if (!pendingReload) { pendingReload = true; pendingSince = Date.now(); }
    return;
  }
  pendingReload = false; pendingSince = 0;
  reloadBoardFromServer();
}
function reloadBoardFromServer() {
  if (reloadInFlight) {
    if (!pendingReload) { pendingReload = true; pendingSince = Date.now(); }
    return;
  }
  reloadInFlight = true;
  loadAll()
    .catch(() => { /* 잠깐 서버가 없으면 다음 알림·5초 폴백이 다시 시도한다 */ })
    .then(() => {
      reloadInFlight = false;
      if (pendingReload && (!isBoardBusy() || Date.now() - pendingSince > 20000)) {
        pendingReload = false; pendingSince = 0;
        reloadBoardFromServer();
      }
    });
}
// 드래그·입력·모달이 끝났으면 미뤄 둔 새로고침을 바로 적용한다.
function flushPendingReloadIfReady() {
  if (!pendingReload || document.hidden) return;
  if (isBoardBusy() && Date.now() - pendingSince < 20000) return;
  pendingReload = false; pendingSince = 0;
  reloadBoardFromServer();
}
function onStateChangedFrame(ev) {
  let data = null;
  try { data = JSON.parse((ev && ev.data) || '{}'); } catch (_) { data = null; }
  if (!data || data.type !== 'state-changed') return;   // hello·ping은 무시
  const rev = Number(data.rev) || 0;
  if (rev && rev <= lastKnownRev) return;               // 이미 화면에 반영된 변경
  requestReload('sse');
}
function closeStateStream() {
  if (!stateEventSource) return;
  try { stateEventSource.close(); } catch (_) { /* 이미 닫힘 */ }
  stateEventSource = null;
}
function scheduleStreamReconnect() {
  if (streamRetryTimer) return;
  streamRetryTimer = setTimeout(() => { streamRetryTimer = null; startStateStream(); }, streamRetryDelay);
  streamRetryDelay = Math.min(streamRetryDelay * 2, 15000);
}
function startStateStream() {
  if (typeof EventSource !== 'function' || stateEventSource) return;
  try {
    const es = new EventSource('/api/events');
    stateEventSource = es;
    es.addEventListener('state-changed', onStateChangedFrame);
    es.addEventListener('home-agent', onHomeAgentFrame);   // 집 PC 연결됨/끊김 배지
    es.onmessage = onStateChangedFrame;      // data-only 프레임도 같은 길로(onmessage)
    es.onopen = () => { streamRetryDelay = 1000; pollVersion(); };  // 다시 붙으면 놓친 변경을 당긴다
    es.onerror = () => {
      // WebView·백그라운드 전환으로 끊기면 스스로 다시 붙는다(죽은 객체는 새로 만든다).
      if (es.readyState === 2 || es.readyState === 0) {
        closeStateStream();
        scheduleStreamReconnect();
      }
    };
  } catch (_) { scheduleStreamReconnect(); }
}
// SSE가 막혀도 5초마다 rev만 받아 비교한다(백그라운드에서는 쉰다).
async function pollVersion() {
  if (document.hidden) return;
  if (Date.now() < suppressRemoteUntil || isBoardBusy()) return;
  try {
    const v = await api('/api/version');
    const rev = Number(v && v.rev) || 0;
    if (rev > lastKnownRev) requestReload('version', 0);
  } catch (_) { /* 서버가 잠깐 안 뜨면 다음 차례에 */ }
}
function handleVisibilityChange() {
  if (document.hidden) return;
  // 화면이 다시 보이면 SSE를 새로 붙이고, 놓친 변경을 한 번 당겨 온다.
  closeStateStream();
  streamRetryDelay = 1000;
  startStateStream();
  requestReload('visible', 0);
}
function initRealtime() {
  startStateStream();
  document.addEventListener('dragend', flushPendingReloadIfReady);
  document.addEventListener('drop', () => setTimeout(flushPendingReloadIfReady, 60));
  document.addEventListener('pointerup', () => setTimeout(flushPendingReloadIfReady, 60));
  document.addEventListener('touchend', () => setTimeout(flushPendingReloadIfReady, 60));
  document.addEventListener('focusout', () => setTimeout(flushPendingReloadIfReady, 60));
  document.addEventListener('change', () => setTimeout(flushPendingReloadIfReady, 60));
  document.addEventListener('visibilitychange', handleVisibilityChange);
  setInterval(flushPendingReloadIfReady, 1000);   // 미뤄 둔 새로고침이 있는지 1초마다 확인
  setInterval(pollVersion, 5000);                 // SSE가 막힌 폰도 5초 안에 따라잡는다
}

async function loadAll() {
  const st = await api('/api/status');
  lastKnownRev = Number(st.rev) || lastKnownRev;  // 실시간 알림(rev) 기준점
  isSampleData = !!st.sampleData;
  // 영업일(11:00 KST 기준)은 서버가 알려 준다. 서버가 없거나 값을 안 주면 브라우저에서 같은 규칙로 계산.
  todayStr = st.today || (BusinessDay ? BusinessDay.businessToday() : todayLocal());
  // 대실 줄 방 — 서버가 오늘 영업일 기준 목록을 함께 준다.
  dayuseQueue = Array.isArray(st.dayuseQueue) ? st.dayuseQueue : [];
  // 경쟁가 반경 기본값 — 설정에 저장한 값을 사장이 직접 고르기 전까지 쓴다.
  if (!radiusUserSet && Number.isFinite(Number(st.radiusKmDefault)) && Number(st.radiusKmDefault) > 0) {
    radiusKm = Number(st.radiusKmDefault);
    if ($('#radiusInput')) $('#radiusInput').value = radiusKm;
  }
  // 첫 로드에서 '오늘' 기준으로 달력·수기 예약 날짜를 맞춘다 (하드코딩 날짜 방지).
  if (!dateDefaultsApplied) {
    dateDefaultsApplied = true;
    baseDate = todayStr;
    if ($('#fIn')) $('#fIn').value = todayStr;
    if ($('#fOut')) $('#fOut').value = addDays(todayStr, 1);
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
      note.textContent = '예약은 구글 캘린더에서 가져온 실제 예약이고, 경쟁가는 여기어때에서 실시간으로 받아 온 실제 판매가입니다. 가격 규칙은 아직 샘플입니다.';
    }
  }
  const rb = $('#remainBadge');
  const rem = st.remainingToday, tot = st.roomsTotal;
  // 잔여 문구: 0실 이하 '마감', 1~2실 '마감 임박', 3~4실 '거의 만실' (board-meta.js 한 곳)
  const rs = BoardMeta && BoardMeta.remainStatus ? BoardMeta.remainStatus(rem, tot) : null;
  if (rs) {
    rb.className = 'remain-badge' + (rs.tone ? ' ' + rs.tone : '');
    rb.textContent = rs.badgeText;
  } else {
    rb.className = 'remain-badge';
    rb.textContent = '잔여 ' + rem + '/' + tot + '실';
  }
  rb.title = '오늘 기준 · 대실 포함 잔여';
  ({ rooms, roomTypes: types, dayusePrice } = await api('/api/rooms'));
  if (!(Number(dayusePrice) > 0)) dayusePrice = 0; // 서버가 안 내려주면 아래 dayuseBasePrice()가 채운다
  channels = await api('/api/channels');
  const allBookings = await api('/api/bookings');
  // roomId 없는 예약 + 백엔드가 미배정으로 표시한 예약은 미배정으로 분리
  bookings = allBookings.filter(b => b.roomId && b.assignment !== 'unassigned');
  // 지운 예약(휴지통: deleted)은 어느 목록에도 다시 올리지 않는다.
  // 이미 지나간 미배정(과거 체크인·체크아웃)도 뺀다 — 10/26 김하슬린·11/02 이성우처럼
  // 끝난 건이 건수·팝업·달력 빨간 표시에 계속 남아 "3건"으로 보였다(태경님 2026-12-15).
  // 판정은 unassigned-filter.js 한 곳(isPast) — 서버 집계도 같은 규칙을 쓴다.
  const unassignedDay = todayStr || (BusinessDay ? BusinessDay.businessToday() : todayLocal());
  unassigned = allBookings
    .filter(b => (!b.roomId || b.assignment === 'unassigned') && b.status !== 'cancelled' && !b.deleted)
    .map(normalizeUnassigned)
    .filter(u => UnassignedFilter
      ? !UnassignedFilter.isPast(u, unassignedDay)
      : (!u.checkIn || u.checkIn >= unassignedDay || u.checkOut > unassignedDay));
  await loadUnassigned(); // 백엔드 미배정 API 시도, 없으면 mock
  rules = await api('/api/pricing/rules');
  await loadCompetitors();
  // 경쟁가 통계(최저·평균·최고·추천가)·수집 시각·우리 매물 가격은 서버가 한 번에 계산해 준다.
  compSummaryData = await api('/api/competitors/summary?radiusKm=' + radiusKm).catch(() => compSummaryData);
  compSchedule = st.competitorSchedule || compSchedule;
  await loadChannelStatus();
  await loadChannelJobs();
  // 집 PC 원격 크롬이 붙어 있는지 — 채널 영역 배지(집 PC 연결됨/끊김)를 최신으로 둔다.
  loadHomeAgentStatus();
  await loadChannelCalendar();
  await loadChannelBlocks();   // 채널 관리 7일 스트립의 '마감' 배지(15실 자동 마감 기록)
  await loadChannelLive();     // 채널 관리 카드(예약처 실시간 현황 + 저장 계획)
  try { memos = ((await api('/api/memos')).memos) || []; } catch (_) { memos = []; }
  renderMemos();  // 채널 목록: '직접/전화'(manual)는 폐지 — 현장 결제는 현금·카드 둘로 나뉜다(태경님 2026-12-12).
  // 'Google Calendar'(google)는 예약 채널이 아니라 일정 동기화 원본이라 범례·필터·예약 추가에서 뺀다
  // — 실제 예약 채널 + 현금/카드만 보인다.
  const visibleChannels = channels.filter(c => c.id !== 'google');
  const pickChannels = channels.filter(c => c.id !== 'google');
  $('#legend').innerHTML = visibleChannels.map(c => `<span class="lg"><i style="background:${c.color}"></i>${c.name.replace(' (NOL)', '')}</span>`).join('');
  const tf = $('#typeFilter');
  if (tf) tf.innerHTML = '<option value="">전체</option>' + types.map(t => `<option value="${t.id}">${t.name}</option>`).join('');
  const prevCf = $('#channelFilter') ? $('#channelFilter').value : '';
  const cf = $('#channelFilter');
  if (cf) {
    cf.innerHTML = '<option value="">전체</option>' + visibleChannels.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
    if (prevCf && visibleChannels.some(c => c.id === prevCf)) cf.value = prevCf;
  }
  const prevFc = $('#fChannel').value;
  $('#fChannel').innerHTML = pickChannels.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
  // 새 예약은 현장 결제(현금/카드)가 대부분 — 고른 적이 없으면 '현금'으로 놓는다.
  if (prevFc && pickChannels.some(c => c.id === prevFc)) $('#fChannel').value = prevFc;
  else if (pickChannels.some(c => c.id === 'cash')) $('#fChannel').value = 'cash';
  $('#simType').innerHTML = types.map(t => `<option value="${t.id}">${t.name} (${fmt(t.basePrice)})</option>`).join('');
  renderDateNav(); renderWeekly(); renderBoard(); renderUnassigned(); renderKpis(); renderBookings(); renderRules(); renderComps();
  // 일간 일정을 펼쳐 두었으면 새 데이터로 다시 그린다(배정·연장·캘린더 반영 직후에도 최신)
  renderDailyView(); // 접힌 상태여도 아래 바의 건수는 지금 날짜로 갱신
  // 메모 위 '캘린더 일정' 카드도 지금 보고 있는 날짜치로 다시 읽는다(캘린더 동기화·다른 폰 변경 뒤에도 최신)
  await loadCalendarEvents(baseDate || todayStr);
  renderCalendarEvents();
  $('#bookingCount').textContent = '확정 ' + bookings.length + '건';
  renderBoardActions({ undoCount: st.undoCount, calendarWritesDelayed: st.calendarWritesDelayed });
}

// 헤더 요약(숙박·대실·미배정) — 기준일에 맞춰 갱신
function renderKpis() {
  const day = baseDate || todayStr;
  const stay = bookings.filter(b => b.status === 'confirmed' && b.kind !== 'dayuse' && b.checkIn <= day && day < b.checkOut).length;
  const dayuse = bookings.filter(b => b.status === 'confirmed' && b.kind === 'dayuse' && b.checkIn === day).length;
  // 미배정도 선택일 기준 — 다른 날 미배정은 작은 힌트로만 알린다.
  const un = unassignedOn(day).length;
  const other = unassigned.length - un;
  const s = $('#kpiStay'), d = $('#kpiDayuse'), u = $('#kpiUnassigned');
  if (s) s.innerHTML = '숙박 <b>' + stay + '</b>';
  if (d) d.innerHTML = '대실 <b>' + dayuse + '</b>';
  if (u) {
    u.innerHTML = '미배정 <b>' + un + '</b>' + (other > 0 ? ` <span class="kpi-sub">다른 날 ${other}건</span>` : '');
    u.classList.toggle('has', un > 0);
    u.title = `${day} 미배정 ${un}건` + (other > 0 ? ` · 다른 날짜 ${other}건` : '');
  }
}
// 선택일(baseDate)에 걸리는 미배정만 — 12/11·12/12·12/19를 눌렀을 때 목록이 달라진다.
function unassignedOn(day) {
  const d = day || baseDate || todayStr;
  if (!UnassignedFilter) return unassigned.slice();
  return UnassignedFilter.onDate(unassigned, d);
}

function renderDateNav() {
  const m = Number(baseDate.slice(5, 7)), d = Number(baseDate.slice(8));
  $('#dateLabel').innerHTML = m + '/' + d + ' <span class="dw">(' + weekdayOf(baseDate) + ')</span>'
    + (baseDate === todayStr ? ' <span class="today-dot">오늘</span>' : '');
}

// ---- 구글 캘린더 일반 일정 (메모 바로 위 '캘린더 일정' 카드) -----------------
// 예약이 아닌 일정(점검·청소·비품·메모성)만 서버가 골라 준다. 날짜를 고를 때마다
// 그 날짜치를 다시 읽어 카드에 그린다 — 호실 카드판·미배정과 같은 기준일(baseDate)이다.
function renderCalendarEvents() {
  const wrap = $('#calEventsList'), badge = $('#calEventsBadge'), sub = $('#calEventsSub');
  if (!wrap) return;
  const day = baseDate || todayStr;
  const list = generalEventsDate === day ? generalEvents : [];
  if (badge) {
    badge.textContent = CalEventsView ? CalEventsView.headBadge(day, list.length) : (list.length ? list.length + '건' : '—');
    badge.title = generalEventsSyncedAt
      ? '구글 캘린더에서 ' + memoWhen(generalEventsSyncedAt) + ' 에 읽은 일정'
      : '아직 캘린더 동기화로 읽은 일정이 없습니다';
  }
  if (sub) sub.textContent = CalEventsView ? CalEventsView.headSub(day, todayStr) : '구글 캘린더 · 예약이 아닌 일정';
  if (CalEventsView) { wrap.innerHTML = CalEventsView.listHtml(list); return; }
  // 화면 모듈을 못 읽었을 때(예전 캐시)에도 제목만이라도 보이게
  wrap.innerHTML = list.length
    ? list.map(e => `<li class="ce-empty">${escapeHtml(e.title)}</li>`).join('')
    : '<li class="ce-empty">등록된 일반 일정이 없습니다</li>';
}
async function loadCalendarEvents(day) {
  const d = day || baseDate || todayStr;
  if (!d) return;
  const seq = ++generalEventsReq;
  let events = [];
  let syncedAt = null;
  try {
    const r = await api('/api/calendar-events?date=' + encodeURIComponent(d));
    events = Array.isArray(r.events) ? r.events : [];
    syncedAt = r.syncedAt || null;
  } catch (_) {
    events = [];
  }
  if (seq !== generalEventsReq) return;         // 더 새 요청이 있으면 이 응답은 버린다
  generalEvents = events;
  generalEventsDate = d;
  generalEventsSyncedAt = syncedAt;
  if ((baseDate || todayStr) !== d) return;     // 그 사이 날짜를 옮겼으면 그리지 않는다
  renderCalendarEvents();
}

// 날짜를 누르면 아래 호실 카드판(3층·5층)도 그 날짜로 바뀐다.
// 화면에서도 바로 보이게 카드판으로 이동 + 잠깐 테두리를 밝혀 '그 날짜로 넘어갔다'를 보여 준다.
// 2026-12-12 태경 님: "주간 달력에서 중간에 있는 날짜(오늘)를 눌렀을 때 아래 호실 카드판으로
// 화면이 내려가는 기능이 안 된다" — 원인은 setWeekExpanded(true) 직후의 높이 재계산과
// scrollIntoView 가 Android WebView 에서 겹쳐 스크롤이 통째로 누락되는 것.
// 레이아웃이 안정된 뒤(60ms) 좌표로 내려가고, 그래도 제자리면 더 확실한 방법으로 한 번 더 내려간다.
function pageScrollY() {
  return window.scrollY != null ? window.scrollY : (window.pageYOffset || document.documentElement.scrollTop || 0);
}
// 카드판 카드의 상단이 헤더에 가리지 않게 조금(64px) 위에서 멈춘다.
function roomBoardScrollTop(card) {
  return Math.max(0, card.getBoundingClientRect().top + pageScrollY() - 64);
}
function focusRoomBoard() {
  const board = $('#roomBoard');
  const card = board && board.closest ? board.closest('.card') : null;
  if (!card) return;
  card.classList.remove('date-jump');
  void card.offsetWidth; // 애니메이션 다시 시작
  card.classList.add('date-jump');
  setTimeout(() => card.classList.remove('date-jump'), 1000);
  // 달력 펼침·카드판 다시 그리기가 끝난 뒤에 잰다(같은 틱에 재면 옛 높이로 계산된다).
  setTimeout(() => {
    try {
      const startY = pageScrollY();
      const top = roomBoardScrollTop(card);
      if (window.scrollTo) {
        try { window.scrollTo({ top, behavior: 'smooth' }); } catch (_) { window.scrollTo(0, top); }
      }
      // WebView 가 smooth 이동을 무시해 제자리인 경우 — 450ms 뒤 한 번 더, 더 확실하게.
      setTimeout(() => {
        const moved = Math.abs(pageScrollY() - startY) > 4;
        if (moved) return;                       // 이미 내려가는 중이거나 도착함 — 건드리지 않는다
        try { window.scrollTo(0, roomBoardScrollTop(card)); } catch (_) { /* 무시 */ }
        if (Math.abs(pageScrollY() - roomBoardScrollTop(card)) > 6) {
          try { card.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) { try { card.scrollIntoView(); } catch (_) { /* 무시 */ } }
        }
      }, 450);
    } catch (_) {
      try { card.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) { try { card.scrollIntoView(); } catch (_) { /* 무시 */ } }
    }
  }, 60);
}

// 기준일 변경 — 주간 달력에서 날짜 칸을 누르면 그 날의 일간 객실판으로 바뀐다.
function setBaseDate(d) {
  if (!d) return;
  baseDate = d;
  renderDateNav(); renderWeekly(); renderBoard(); renderUnassigned(); renderKpis();
  // 일간 일정을 펼쳐 둔 채 다른 날짜를 누르면 그 날 일정으로 바로 바뀐다(#39203)
  renderDailyView(); // 접힌 상태여도 아래 바의 건수는 지금 날짜로 갱신
  // 메모도 같은 날짜 — 그 날짜에 적은 메모만 보이고 고정(📌) 메모는 그대로 맨 위에 남는다.
  renderMemos();
  // 메모 위 일반 일정 카드도 같은 날짜로 — 배지·머리는 즉시, 목록은 서버에서 그 날치를 다시 읽는다
  renderCalendarEvents();
  loadCalendarEvents(baseDate);
}
// 선택한 날짜 칸이 가로 스크롤 안 가운데(고정 프레임)에 오게 한다.
// 페이지 세로 스크롤은 건드리지 않고, smooth=true면 부드럽게 굴러간다.
function centerSelectedDay(smooth) {
  const cal = $('#calendar');
  const sel = cal && cal.querySelector('.wday.selected');
  if (!cal || !sel) return;
  const cr = cal.getBoundingClientRect(), sr = sel.getBoundingClientRect();
  const target = Math.max(0, cal.scrollLeft + (sr.left - cr.left) - (cal.clientWidth - sr.width) / 2);
  if (smooth && cal.scrollTo) cal.scrollTo({ left: target, behavior: 'smooth' });
  else cal.scrollLeft = target;
}
// 가운데 고정 프레임(.wcal-frame) 안에 들어온 날짜 — 스크롤이 멈추면 이 날이 선택된다
function dayAtStripCenter() {
  const cal = $('#calendar');
  if (!cal) return null;
  const cr = cal.getBoundingClientRect();
  const centerX = cr.left + cr.width / 2;
  let best = null, bestDist = Infinity;
  cal.querySelectorAll('.wday').forEach(el => {
    const r = el.getBoundingClientRect();
    const dist = Math.abs(r.left + r.width / 2 - centerX);
    if (dist < bestDist) { bestDist = dist; best = el; }
  });
  return best ? best.dataset.day : null;
}
// 스크롤로 기준일을 바꿀 때는 달력을 다시 그려도 스크롤을 되돌리지 않는다(깜박임·튀김 방지)
let scrollSelecting = false;
function selectDayAtStripCenter() {
  if (scrollSelecting) return;
  const day = dayAtStripCenter();
  if (!day || day === baseDate) return;
  const cal = $('#calendar');
  const left = cal ? cal.scrollLeft : 0;
  scrollSelecting = true;
  try { setBaseDate(day); } finally {
    scrollSelecting = false;
    if (cal) cal.scrollLeft = left;
  }
}

// ---- 주간 달력 펼침/접힘 ------------------------------------------------------
// 기본은 날짜 줄만 보이는 간소화 상태. 달력(▾ 또는 달력 안)을 누르면 크게 펼쳐지고,
// 펼친 상태에서 날짜를 누르면 기준일이 바뀌며 아래 호실 카드판으로 스크롤된다.
let weekExpanded = false;
function setWeekExpanded(on) {
  weekExpanded = !!on;
  const cal = $('#calendar'), btn = $('#weekToggle');
  if (cal) cal.classList.toggle('collapsed', !weekExpanded);
  if (btn) { btn.setAttribute('aria-expanded', String(weekExpanded)); btn.title = weekExpanded ? '달력 접기' : '달력 펼치기'; btn.setAttribute('aria-label', weekExpanded ? '주간 달력 접기' : '주간 달력 펼치기'); }
  // 펼침/접힘으로 보이는 폭·높이가 바뀌면 월 바·가운데 선택을 다시 맞춘다.
  if (typeof updateMonthBar === 'function') setTimeout(updateMonthBar, 30);
  setTimeout(() => centerSelectedDay(true), 40);
}
$('#weekToggle').onclick = (e) => { e.stopPropagation(); setWeekExpanded(!weekExpanded); };
// 이번주: 오늘 기준으로 바로 돌아가고 달력 스크롤도 오늘 칸 가운데로
$('#weekTodayBtn').onclick = (e) => {
  e.stopPropagation();
  if (!todayStr) return;
  setBaseDate(todayStr);
  setTimeout(() => centerSelectedDay(true), 60);
};

// ---- 일간 일정 (오늘 일정) ---------------------------------------------------
// 태경님 요청(#39203): 주간 달력 칸은 좁아서 제목이 잘린다. [이번주] 옆 [오늘 일정]을
// 누르면 선택한 날짜의 예약·미배정·연장을 **한 글자도 자르지 않고** 아래에 쭉 펼친다.
// 날짜 칸을 다른 날로 누르면 펼친 채로 그 날 일정으로 바뀐다.
function escHtml(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
// 접이식 바 문구: '[오늘 일정 보기 · 14건]' / 다른 날짜를 고르면 '12/13 일정 보기 · 15건'
let dailyLastSummary = null; // 마지막 계산 결과(접힌 상태에서도 건수를 보여 준다)
function dailyButtonLabel(summary) {
  if (summary) dailyLastSummary = summary;
  const label = $('#dailyToggleText'), cnt = $('#dailyCount'), btn = $('#dailyToggle');
  if (!label && !cnt) return;
  const day = baseDate || todayStr;
  const isToday = !day || day === todayStr;
  const dayMd = day ? `${Number(day.slice(5, 7))}/${Number(day.slice(8))}` : '';
  const what = isToday ? '오늘 일정' : `${dayMd} 일정`;
  if (label) label.textContent = dailyOpen ? `${what} 접기` : `${what} 보기`;
  const total = dailyLastSummary && Number.isFinite(dailyLastSummary.total) ? dailyLastSummary.total : 0;
  if (cnt) cnt.textContent = '· ' + total + '건';
  if (btn) btn.setAttribute('aria-expanded', String(dailyOpen));
}
function setDailyOpen(on) {
  dailyOpen = !!on;
  const body = $('#dailyBody'), btn = $('#dailyToggle');
  if (body) body.hidden = !dailyOpen;
  if (btn) btn.setAttribute('aria-expanded', String(dailyOpen));
  if (dailyOpen) renderDailyView();
  else dailyButtonLabel();
}
// ---- [오늘 일정] 미배정 카드 → 바로 호실 배정 (태경님 2026-12-13) -------------
// 미배정 카드를 누르면 그 자리에서 호실 드롭다운이 펼쳐지고, 고른 뒤 [배정 확정]을 누르면
// 호실 카드판의 드래그·탭 배정과 똑같이 POST /api/bookings/:id/assign-room 으로 간다
// (빈 방=그냥 배정 · 사용 중=겹쳐 배정 {stack:true} · 1박 이동=서버가 1박 손님을 옮긴 뒤 배정).
// 이미 호실이 있는 카드는 예전 그대로 아무 동작도 하지 않는다(카드판 클릭·드래그가 맡는다).
function dailyAssignPanelHtml(u, r, opts) {
  const info = AssignOptions
    ? AssignOptions.roomChoices({ booking: u, rooms, bookings })
    : null;
  const groups = info ? info.groups : [];
  const open = opts && opts.open === true;
  const id = escHtml(r.id);
  if (!info || !groups.length) {
    return `<div class="dv-assign none" id="dvAssign-${id}" data-assign-for="${id}"${open ? '' : ' hidden'}>
      <span class="dv-assign-empty">배정할 수 있는 호실이 없습니다.</span>
    </div>`;
  }
  const free = info.counts.free || 0;
  const typeLabel = typeId => (types.find(t => t.id === typeId) || {}).name || '';
  return `<div class="dv-assign" id="dvAssign-${id}" data-assign-for="${id}"${open ? '' : ' hidden'}>
    <select class="dv-assign-select" aria-label="배정할 호실 선택">
      <option value="">${free ? `빈 방 ${free}실 — 호실 선택` : '호실 선택'}</option>
      ${AssignOptions.selectOptionsHtml(info, { typeLabel })}
    </select>
    <button type="button" class="dv-assign-go" data-assign-go="${id}">배정 확정</button>
  </div>`;
}
function dailyRowHtml(r) {
  // 대실은 상품 타입 라벨이 이미 '대실'이라 같은 배지를 두 번 붙이지 않는다
  const kindLabel = r.kind === 'unassigned' ? '미배정' : (r.kind === 'dayuse' && r.typeLabel !== '대실' ? '대실' : '');
  const ext = r.extensionText
    ? `<div class="dv-ext${r.extensionPaid ? ' paid' : ''}">${escHtml(r.extensionText)}</div>` : '';
  // 미배정 카드만 '호실 배정' 버튼과 드롭다운을 가진다 (배정된 카드는 그대로).
  const u = r.kind === 'unassigned' ? unassigned.find(x => x.id === r.id) : null;
  const open = !!(u && dailyAssignOpenId === r.id);
  const assign = u
    ? `<div class="dv-assign-line"><button type="button" class="dv-assign-btn" data-assign-open="${escHtml(r.id)}" aria-expanded="${open ? 'true' : 'false'}" aria-controls="dvAssign-${escHtml(r.id)}" title="이 미배정 예약을 빈 호실에 바로 배정">호실 배정 <span class="chev" aria-hidden="true">▾</span></button></div>
    ${dailyAssignPanelHtml(u, r, { open })}`
    : '';
  return `<article class="dv-row ${r.kind}${r.extensionText ? ' ext' : ''}${r.checkedOut ? ' out' : ''}${u ? ' assignable' : ''}${open ? ' open' : ''}" data-booking="${escHtml(r.id)}">
    <div class="dv-line">
      <span class="dv-room${r.kind === 'unassigned' ? ' un' : ''}">${escHtml(r.roomLabel)}</span>
      ${r.typeLabel ? `<span class="dv-type k-${escHtml(r.typeKind || 'x')}">${escHtml(r.typeLabel)}</span>` : ''}
      ${kindLabel ? `<span class="dv-kind">${kindLabel}</span>` : ''}
      ${r.checkedOut ? '<span class="dv-kind out">퇴실</span>' : ''}
      ${r.carryOver ? '<span class="dv-kind ext-carry" title="퇴실일 연장 — 연장 끝 시각까지만 보입니다">연장</span>' : ''}
      <span class="dv-ch ${chBadgeClass(r.channelId)}" title="${escHtml(r.channelName)}">${escHtml(r.channelName)}</span>
      <span class="dv-when">${escHtml(r.when)}</span>
    </div>
    <p class="dv-title">${escHtml(r.title)}</p>
    ${r.priceText ? `<div class="dv-meta">${escHtml(r.priceText)}</div>` : ''}
    ${ext}
    ${assign}
  </article>`;
}
// 드롭다운 펼침 상태만 바꾼다 — 목록을 다시 그리지 않고 카드·버튼 표시만 맞춘다.
function setDailyAssignOpen(id) {
  dailyAssignOpenId = id || null;
  document.querySelectorAll('#dailyList .dv-row.assignable').forEach(row => {
    const open = !!dailyAssignOpenId && row.dataset.booking === dailyAssignOpenId;
    row.classList.toggle('open', open);
    const btn = row.querySelector('[data-assign-open]');
    if (btn) btn.setAttribute('aria-expanded', String(open));
    const panel = row.querySelector('.dv-assign');
    if (panel) panel.hidden = !open;
    if (open) {
      // 카드가 화면 밖이면 그 자리로 — 오늘 일정은 길어질 수 있다
      setTimeout(() => { if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, 40);
    }
  });
}
// [배정 확정] — 고른 호실 상태(빈 방/사용 중/1박 이동)에 맞춰 기존 배정 API로 보낸다.
function confirmDailyAssign(id) {
  const u = unassigned.find(x => x.id === id);
  if (!u) return showAssignMsg('배정할 미배정 예약을 찾을 수 없어요.', true);
  const panel = document.querySelector(`#dailyList .dv-assign[data-assign-for="${id}"]`);
  const sel = panel ? panel.querySelector('.dv-assign-select') : null;
  const roomId = sel ? sel.value : '';
  if (!roomId) {
    showAssignMsg('배정할 호실을 먼저 선택해 주세요.', true);
    if (sel) sel.focus();
    return;
  }
  const opt = sel.selectedOptions && sel.selectedOptions[0] ? sel.selectedOptions[0] : null;
  const state = opt ? opt.dataset.state : '';
  // 목록은 배정이 끝나면 renderDailyView가 다시 그리면서 이 카드가 사라진다(그때 펼침 상태도 닫힌다).
  // 실패해서 카드가 남으면 고른 호실 그대로 두어 바로 다시 고를 수 있게 한다.
  // 사용 중인 방은 '겹쳐 배정'(2단·3단) — 같은 동작을 카드판에 끌어다 놓을 때도 쓴다.
  return assignRoom(id, roomId, { stack: state === 'busy' });
}
// 목록은 renderDailyView마다 innerHTML로 갈아 끼우므로, 클릭은 #dailyList 한 곳에서 받는다.
function initDailyAssign() {
  const list = $('#dailyList');
  if (!list || list.dataset.assignBound) return;
  list.dataset.assignBound = '1';
  list.addEventListener('click', (e) => {
    const go = e.target.closest('[data-assign-go]');
    if (go) { e.stopPropagation(); e.preventDefault(); confirmDailyAssign(go.dataset.assignGo); return; }
    if (e.target.closest('.dv-assign')) return; // 드롭다운 안 클릭으로 접히지 않게
    const row = e.target.closest('.dv-row.assignable');
    if (!row) return; // 호실이 배정된 카드는 예전 그대로 — 아무 동작도 하지 않는다
    const id = row.dataset.booking;
    if (!id || !unassigned.some(x => x.id === id)) return;
    setDailyAssignOpen(dailyAssignOpenId === id ? null : id);
  });
  // 호실을 고르면 [배정 확정]을 진하게 — 아직 안 고르면 흐리게 둔다.
  list.addEventListener('change', (e) => {
    const sel = e.target.closest('.dv-assign-select');
    if (!sel) return;
    const panel = sel.closest('.dv-assign');
    const btn = panel ? panel.querySelector('[data-assign-go]') : null;
    if (btn) btn.classList.toggle('ready', !!sel.value);
  });
}
function renderDailyView() {
  const body = $('#dailyBody'), list = $('#dailyList'), title = $('#dailyTitle'), sum = $('#dailySummary');
  if (!list) return;
  const day = baseDate || todayStr;
  if (!DailyView) { list.innerHTML = '<div class="dv-empty">일간 일정을 불러오지 못했습니다.</div>'; return; }
  const schedule = DailyView.buildSchedule({
    date: day,
    bookings,
    unassigned: unassignedOn(day),
    // 퇴실일 연장 손님도 오늘 일정에 보인다 — 연장 내역·요금이 체크아웃 당일 집계에 함께 살힌다(태경님 2026-12-13).
    carryOver: carryOverOn(day),
    rooms,
    types,
    channelName: chFull,
    needsMove: bookingHasMove,
  });
  // 접힌 채로도 아래 바에 건수가 보여야 하므로, 계산은 항상 하고 목록만 펼쳤을 때 그린다.
  dailyButtonLabel(schedule.summary);
  if (!dailyOpen) { if (body) body.hidden = true; return; }
  if (body) body.hidden = false;
  if (title) title.textContent = DailyView.headerText(day, schedule.summary) + (day === todayStr ? ' · 오늘' : '');
  if (sum) sum.textContent = DailyView.summaryText(schedule.summary);
  // 펼쳐 둔 드롭다운의 미배정 카드가 사라졌으면(배정·삭제) 상태를 닫는다.
  if (dailyAssignOpenId && !schedule.rows.some(r => r.id === dailyAssignOpenId && r.kind === 'unassigned')) dailyAssignOpenId = null;
  list.innerHTML = schedule.rows.length
    ? schedule.rows.map(dailyRowHtml).join('')
    : `<div class="dv-empty">${escHtml(DailyView.emptyText(day))}</div>`;
  const todayBtn = $('#dailyTodayBtn');
  if (todayBtn) todayBtn.hidden = day === todayStr;
  initDailyAssign();
}

if ($('#dailyToggle')) $('#dailyToggle').onclick = (e) => {
  e.stopPropagation();
  setDailyOpen(!dailyOpen);
  if (dailyOpen) setTimeout(() => $('#dailyBody')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 40);
};
// 미배정 카드 클릭·호실 선택·[배정 확정]은 #dailyList 위임 하나로 (목록을 다시 그려도 살아 있다)
initDailyAssign();
if ($('#dailyTodayBtn')) $('#dailyTodayBtn').onclick = (e) => {
  e.stopPropagation();
  if (!todayStr) return;
  setBaseDate(todayStr);
  setTimeout(centerSelectedDay, 60);
};
// 달력 안 어디를 눌러도(날짜 칸 포함) 접혀 있으면 먼저 펼친다
$('#calendar').addEventListener('click', () => { if (!weekExpanded) setWeekExpanded(true); });

// ---- 미배정 예약 ------------------------------------------------------------
// 캘린더 제목 포맷: [호실][타입/대실]-[이름]([채널])([도/차]) [시간]
// 예: "306디럭스-황선민(때)도" (배정됨) / "미니-윤승주(때)차" (미배정)
// 채널 코드: (때)=여기어때 (야)=놀/야놀자 (아)=아고다 (꿀)=꿀스테이 (네)=네이버
const CH_CODE = { '때': 'yeogi', '야': 'nol', '아': 'agoda', '꿀': 'kkulstay', '네': 'naver', '현': 'cash', '카': 'card' };
const TYPE_CODE = { '디럭스': 'DLX', '미니룸': 'MINI', '미니': 'MINI', '대실': null };
function normalizeUnassigned(b) {
  const title = b.title || b.summary || b.guestName || '미배정 예약';
  const m = title.match(/^(디럭스|미니룸|미니|대실)-(.+?)\((때|야|아|꿀|네|현|카)\)(도|차)?(?:\s+(\d{1,2})-(\d{1,2}))?/);
  let typeId = b.typeId || null, channel = b.channel || 'cash', guestName = b.guestName || '';
  let stayType = '숙박', timeRange = b.timeRange || null, transport = null;
  if (m) {
    typeId = TYPE_CODE[m[1]] !== undefined ? TYPE_CODE[m[1]] : typeId;
    guestName = m[2] || guestName;
    channel = CH_CODE[m[3]] || channel;
    transport = m[4] || null;
    stayType = m[1] === '대실' ? '대실' : '숙박';
    if (m[5] && m[6]) timeRange = m[5].padStart(2, '0') + ':00–' + m[6].padStart(2, '0') + ':00';
  }
  return { id: b.id, title, typeId, stayType, kind: b.kind || (stayType === '대실' ? 'dayuse' : 'stay'), channel, guestName: guestName || title, checkIn: b.checkIn, checkOut: b.checkOut, timeRange, transport, mock: !!b.mock };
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
//   조기 퇴실(checkedOut)한 예약은 방을 차지하지 않는다 — 그 방은 새 숙박을 받는다.
function freeRoomsFor(u) {
  return rooms.filter(r => typeFits(u.typeId, r.typeId) &&
    (!u.checkIn || !u.checkOut || !bookings.some(b => b.roomId === r.id && b.status === 'confirmed' && !b.checkedOut && b.checkIn < u.checkOut && u.checkIn < b.checkOut)));
}
function nightsOf(b) {
  if (!b || b.kind === 'dayuse') return 0;
  if (!b.checkIn || !b.checkOut) return 1;
  return Math.max(1, Math.round((parseYmd(b.checkOut) - parseYmd(b.checkIn)) / 86400000));
}
// 연박을 그 방에 넣을 때 막고 있는 예약이 전부 1박이면,
// 서버가 그 1박 손님을 501~508 빈 방으로 옮겨 주고 연박을 배정한다.
function chainable(booking, roomId) {
  if (nightsOf(booking) < 2) return false;
  const hits = bookings.filter(x => x.status === 'confirmed' && !x.checkedOut && x.roomId === roomId && x.id !== booking.id &&
    x.checkIn < booking.checkOut && booking.checkIn < x.checkOut);
  return hits.length > 0 && hits.every(x => nightsOf(x) === 1);
}
function movedStayText(res) {
  const moves = (res && res.movedStays) || [];
  return moves.length ? ` · 1박 손님 이동 ${moves.map(m => roomNo(m.from) + '→' + roomNo(m.to)).join(', ')}` : '';
}
function renderUnassigned() {
  const day = baseDate || todayStr;
  const list = unassignedOn(day);
  const n = list.length, other = unassigned.length - n;
  syncUnAssignButton(); // 미배정 1건 이상이면 건수 옆 [배정] 버튼을 보인다
  const block = $('#unassignedCard');
  const empty = n === 0;
  // 미배정 0건이면 섹션을 슬림하게(태경님: "한 줄로, 칸을 작게 — 메모까지 너무 내려야 된다")
  if (block) block.classList.toggle('is-empty', empty);
  const bh = $('#boardHint');
  if (bh) bh.hidden = empty;
  $('#unassignedCount').innerHTML = empty
    ? '0건'
    : n + '건' + (other > 0 ? `<span class="un-other">다른 날 ${other}건</span>` : '');
  const wrap = $('#unassignedList');
  if (empty) {
    wrap.classList.add('empty');
    wrap.innerHTML = other > 0
      ? `<div class="empty-note one-line">미배정 없음 · 다른 날 ${other}건</div>`
      : '<div class="empty-note one-line">미배정 없음</div>';
    return;
  }
  wrap.classList.remove('empty');
  wrap.innerHTML = list.map(u => {
    const free = freeRoomsFor(u);
    const typeName = u.typeId ? (types.find(t => t.id === u.typeId)?.name || u.typeId) : '대실';
    const inD = u.checkIn ? u.checkIn.slice(5, 7) + '/' + u.checkIn.slice(8) : '';
    const outD = u.checkOut ? u.checkOut.slice(5, 7) + '/' + u.checkOut.slice(8) : '';
    const dateStr = inD ? inD + (outD && outD !== inD ? '–' + outD : '') : '날짜 미정';
    // 대실 시간은 객체({startHour,startMin,endHour,endMin}) 또는 문자열로 올 수 있다 — [object Object] 대신 '15-20시'·'14:30-19:30'
    const isDay = u.kind === 'dayuse' || u.stayType === '대실';
    const timeText = isDay ? dayuseTimeLabel(u) : '';
    const metaText = isDay ? ('대실' + (timeText ? ' ' + timeText : '')) : typeName;
    // 미배정 카드는 이름·채널 배지·타입/날짜만 — 카드 안 드롭다운·[배정] 버튼은 없앴다
    // (태경님: 1초 롱프레스 드래그 또는 짧은 탭→빈 방 탭으로 배정하므로 불필요).
    // 연박인데 빈 방이 없을 때만 작은 ⚡ 자동 배정 버튼을 남긴다.
    const autoBtn = (!free.length && nightsOf(u) >= 2)
      ? `<button type="button" class="un-auto" data-auto="${u.id}" title="자동 배정 — 302·303·305·306·307·308 우선, 그 방의 1박 손님은 501~508로 옮깁니다">⚡</button>` : '';
    return `<div class="un-card${selectedUnassignedId === u.id ? ' selected' : ''}" draggable="true" data-uid="${u.id}" style="--ch:${chColor(u.channel)}" title="${u.title} · ${chName(u.channel)}">
      <div class="un-top"><span class="un-name">${guestDisplay(u.guestName) || u.title}</span>${autoBtn}<span class="un-ch ${chBadgeClass(u.channel)}" title="${chName(u.channel)}">${chFull(u.channel)}</span></div>
      <div class="un-meta">${metaText} · ${dateStr}</div>
    </div>`;
  }).join('');
  // 연박인데 빈 방이 없을 때: 우선 방으로 자동 배정(1박 손님은 501~508로 연쇄 이동)
  wrap.querySelectorAll('[data-auto]').forEach(btn => btn.onclick = (e) => {
    e.stopPropagation();
    assignRoom(btn.dataset.auto, null, { auto: true });
  });
  wrap.querySelectorAll('.un-card').forEach(card => {
    // 터치 배정: 카드를 누르면 선택되고, 빈 방 카드를 누르면 바로 배정된다
    card.onclick = (e) => {
      if (e.target.closest('select,button')) return;
      if (Date.now() < suppressClickUntil) return; // 방금 끌어다 놓은 경우 클릭 무시
      selectUnassigned(card.dataset.uid);
    };
    card.ondragstart = e => {
      if (ignoreNativeDrag(e)) return; // 터치는 touch-dnd.js가 전담(반투명 방지)
      e.dataTransfer.setData('text/plain', 'u:' + card.dataset.uid);
      e.dataTransfer.effectAllowed = 'move';
      card.classList.add('dragging');
      dragPayload = { kind: 'u', id: card.dataset.uid };
      paintDropHints(); // 드래그 시작 즉시 — 놓을 수 있는 모든 방에 점선
    };
    card.ondragend = () => { card.classList.remove('dragging'); endDragSession(); };
  });
  initTouchDnD();
}
function selectUnassigned(id) {
  selectedUnassignedId = id;
  document.querySelectorAll('.un-card').forEach(c => c.classList.toggle('selected', c.dataset.uid === id));
  $('#roomBoard').classList.toggle('assigning', !!id);
  const u = unassigned.find(x => x.id === id);
  showAssignMsg(`선택됨: ${u ? guestDisplay(u.guestName) || u.title : id} — 호실 카드판의 빈 방을 눌러주세요.`);
  const board = $('#roomBoard');
  if (board) setTimeout(() => board.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
}
function showAssignMsg(text, isErr) {
  const el = $('#assignMsg');
  el.style.display = 'block';
  el.textContent = text;
  el.style.borderColor = isErr ? '#ef9a9a' : '#a5d6a7';
  // [오늘 일정]·미배정 팝업에서 바로 배정할 때는 그 자리에서도 같은 안내가 보이게 한다
  // (호실 카드판의 안내 줄은 화면 아래쪽이라 팝업/일정에서 배정하면 안 보인다).
  const dm = $('#dailyMsg');
  if (dm) {
    dm.style.display = 'block';
    dm.textContent = text;
    dm.classList.toggle('err', !!isErr);
  }
  unAssignShowMsg(text, isErr);
}

// ---- 미배정 예약 배정 팝업 (태경님 2026-12-14) -------------------------------
// "미배정이 있는 경우 아래 미배정 건수 옆에 버튼을 만들고, 버튼을 누르면 팝업창이 떠서
//  거기서 미배정을 일간 캘린더처럼 드롭다운을 넣어 배정해 줄 수 있게 하자"
//  - [배정] 버튼은 미배정이 1건 이상일 때만 보인다(syncUnAssignButton).
//  - 팝업에는 미배정 예약마다 '빈 호실 드롭다운 + [배정]' — 오늘 일정의 배정과 같은
//    assign-options.js 규칙(빈 방 → 1박 손님 이동 → 사용 중)과 같은 API를 쓴다.
//  - 배정하면 카드판·주간달력·월간달력이 바로 갱신되고, 팝업 목록은 남은 미배정만 보여 준다.
function unAssignShowMsg(text, isErr) {
  const el = $('#unAssignMsg');
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || '';
  el.classList.toggle('err', !!isErr);
}
// 미배정 건수 옆 [배정] 버튼 — 1건 이상일 때만 보인다
function syncUnAssignButton() {
  const btn = $('#unAssignOpenBtn');
  if (!btn) return;
  const n = Array.isArray(unassigned) ? unassigned.length : 0;
  btn.hidden = n === 0;
  btn.title = n
    ? `미배정 ${n}건 — 팝업에서 호실을 골라 바로 배정`
    : '미배정 없음';
}
// 팝업 한 율: 이름·채널·상품/날짜 + 빈 호실 드롭다운 + [배정]
function unAssignRowHtml(u) {
  const info = AssignOptions ? AssignOptions.roomChoices({ booking: u, rooms, bookings }) : null;
  const groups = (info && info.groups) || [];
  const free = info ? (info.counts.free || 0) : 0;
  const typeLabel = typeId => (types.find(t => t.id === typeId) || {}).name || '';
  const isDay = u.kind === 'dayuse' || u.stayType === '대실';
  const typeName = isDay ? '대실' : (u.typeId ? ((types.find(t => t.id === u.typeId) || {}).name || u.typeId) : '');
  const timeText = isDay ? dayuseTimeLabel(u) : '';
  const inD = u.checkIn ? `${Number(u.checkIn.slice(5, 7))}/${Number(u.checkIn.slice(8))}` : '';
  const outD = u.checkOut ? `${Number(u.checkOut.slice(5, 7))}/${Number(u.checkOut.slice(8))}` : '';
  const dateStr = inD ? inD + (outD && outD !== inD ? '–' + outD : '') : '날짜 미정';
  const meta = [typeName, timeText, dateStr].filter(Boolean).join(' · ');
  const id = escHtml(u.id);
  const name = escHtml(guestDisplay(u.guestName) || u.title || '미배정');
  const pick = groups.length
    ? `<select class="ua-sel" data-ua-sel="${id}" aria-label="${escHtml((guestDisplay(u.guestName) || u.title || '미배정') + ' 배정할 호실 선택')}">
        <option value="">${free ? `빈 방 ${free}실 — 호실 선택` : '호실 선택'}</option>
        ${AssignOptions.selectOptionsHtml(info, { typeLabel })}
      </select>
      <button type="button" class="ua-go" data-ua-go="${id}" title="고른 호실로 바로 배정">배정</button>`
    : '<span class="ua-none">배정할 수 있는 호실이 없습니다.</span>';
  return `<article class="ua-row" data-uid="${id}">
    <div class="ua-top"><span class="ua-name">${name}</span><span class="ua-ch ${chBadgeClass(u.channel)}" title="${escHtml(chName(u.channel))}">${escHtml(chFull(u.channel))}</span></div>
    <div class="ua-meta">${escHtml(meta)}</div>
    <div class="ua-pick">${pick}</div>
  </article>`;
}
// 팝업 목록 — 전체 미배정(날짜 순). 잔여 0건이면 안내만 남긴다.
function renderUnAssignModal() {
  const list = $('#unAssignList'), total = $('#unAssignTotal');
  if (!list) return;
  const items = (Array.isArray(unassigned) ? unassigned.slice() : [])
    .sort((a, b) => String(a.checkIn || '').localeCompare(String(b.checkIn || ''))
      || String(guestDisplay(a.guestName) || '').localeCompare(String(guestDisplay(b.guestName) || ''), 'ko'));
  if (total) total.textContent = items.length + '건';
  list.innerHTML = items.length
    ? items.map(unAssignRowHtml).join('')
    : '<div class="ua-empty">미배정 예약이 없습니다. 모두 배정됐어요.</div>';
}
function openUnAssignModal() {
  const modal = $('#unAssignModal');
  if (!modal) return;
  unAssignShowMsg('');
  renderUnAssignModal();
  modal.style.display = 'flex';
}
function closeUnAssignModal() {
  const modal = $('#unAssignModal');
  if (modal) modal.style.display = 'none';
}
// [배정] — 고른 호실 상태(빈 방/사용 중/1박 이동)에 맞춰 기존 배정 API로 보낸다
// (호실 카드판·오늘 일정과 같은 길: POST /api/bookings/:id/assign-room).
async function unAssignGo(id) {
  const u = unassigned.find(x => x.id === id);
  const row = document.querySelector(`#unAssignList .ua-row[data-uid="${id}"]`);
  if (!u) { renderUnAssignModal(); return syncUnAssignButton(); }
  const sel = row ? row.querySelector('.ua-sel') : null;
  const roomId = sel ? sel.value : '';
  if (!roomId) {
    unAssignShowMsg('배정할 호실을 먼저 선택해 주세요.', true);
    if (sel) sel.focus();
    return;
  }
  const opt = sel.selectedOptions && sel.selectedOptions[0] ? sel.selectedOptions[0] : null;
  const state = opt ? opt.dataset.state : '';
  const go = row ? row.querySelector('.ua-go') : null;
  if (go) go.disabled = true;
  const before = unassigned.length;
  unAssignShowMsg('');
  await assignRoom(id, roomId, { stack: state === 'busy' });
  // assignRoom이 끝나면 loadAll이 돌아 카드판·주간/월간 달력이 이미 갱신돼 있다.
  const left = unassigned.length;
  syncUnAssignButton();
  renderUnAssignModal();
  if (left < before) {
    unAssignShowMsg(left ? `배정 완료 — 남은 미배정 ${left}건` : '배정 완료 — 미배정이 모두 배정됐습니다. 팝업을 닫아도 됩니다.', false);
  }
}
function initUnAssignModal() {
  const openBtn = $('#unAssignOpenBtn');
  if (openBtn) openBtn.onclick = openUnAssignModal;
  const closeBtn = $('#unAssignClose');
  if (closeBtn) closeBtn.onclick = closeUnAssignModal;
  const modal = $('#unAssignModal');
  if (modal) modal.onclick = (e) => { if (e.target === modal) closeUnAssignModal(); };
  const list = $('#unAssignList');
  if (!list || list.dataset.uaBound) return;
  list.dataset.uaBound = '1';
  // 목록은 다시 그릴 때 innerHTML로 갈아 끼우므로 클릭은 목록 한 곳에서 받는다.
  list.addEventListener('click', (e) => {
    const go = e.target.closest('[data-ua-go]');
    if (!go) return;
    e.preventDefault();
    unAssignGo(go.dataset.uaGo);
  });
  // 호실을 고르면 [배정]을 진하게 — 아직 안 고르면 흐리게 둔다.
  list.addEventListener('change', (e) => {
    const sel = e.target.closest('.ua-sel');
    if (!sel) return;
    const row = sel.closest('.ua-row');
    const go = row ? row.querySelector('.ua-go') : null;
    if (go) go.classList.toggle('ready', !!sel.value);
  });
}

// ---- 호실 연장 (태경님 2026-12-11) ------------------------------------------
// 미배정 위 칩 바: 윗줄 연장 3칸(1시간 30분(12:30) · 3시간(14:00) · 5시간(16:00)),
// 아랫줄 취소 2칸(연장 취소 · 입실 취소) — 균등 3열/2열로 정돈(태경님 2026-12-12).
// **기본은 탭**: 칩을 누른 뒤 호실 카드를 누른다(칩 클릭 → setExtendSelection → 방 클릭).
// 연장 시간 칩은 투숙 중인 호실 카드에 끌어다 놓아도 된다(마우스·터치).
// '입실 취소'는 탭 전용(끌기 없음) — 방 카드를 미배정 칸으로 직접 끌어 빼는 길은 그대로 둔다.
// 연장은 결제필요/결제완료를 묻는 창이 뜨고, '연장 취소' 칩은 바로 해제한다.
// '입실 취소' 칩은 그 예약의 호실을 비워 미배정으로 되돌리고 방을 빈 방으로 초기화한다
// (구글 캘린더 제목에서도 호실 번호를 뗀다 — 실행취소로 되돌릴 수 있다. 태경님 2026-12-12).
let selectedExtend = null;   // null | 90 | 180 | 300 | 'cancel' | 'vacate' | 'checkout'
let pendingExtension = null; // { bookingId, minutes }
function extendSelText(sel) {
  if (!sel || sel === 'cancel' || sel === 'vacate' || sel === 'checkout') return '';
  const m = Number(sel);
  return BoardMeta && BoardMeta.extensionLabel ? BoardMeta.extensionLabel(m) : m + '분';
}
// 칩 모드: 'cancel'(연장 취소) · 'vacate'(입실 취소 — 미배정으로) · 'checkout'(퇴실 — 카드는 흐리게 남고 방은 빈다)
function isActionChip(sel) { return sel === 'cancel' || sel === 'vacate' || sel === 'checkout'; }
function setExtendSelection(sel) {
  selectedExtend = sel || null;
  document.querySelectorAll('#extendBar .ext-chip').forEach(ch => {
    const v = ch.dataset.ext;
    ch.classList.toggle('selected', !!selectedExtend && String(v) === String(selectedExtend));
  });
  const board = $('#roomBoard');
  if (board) {
    board.classList.toggle('extend-mode', !!selectedExtend && !isActionChip(selectedExtend));
    board.classList.toggle('vacate-mode', selectedExtend === 'vacate');
    board.classList.toggle('checkout-mode', selectedExtend === 'checkout');
  }
  const hint = $('#extendHint');
  if (hint) {
    hint.textContent = !selectedExtend ? '' : (selectedExtend === 'cancel'
      ? '연장 취소 — 취소할 호실 카드를 누르세요.'
      : selectedExtend === 'vacate'
        ? '입실 취소 — 비울 호실 카드를 누르세요. (방이 빈 방으로 돌아가고 손님은 미배정으로 갑니다)'
        : selectedExtend === 'checkout'
          ? '퇴실 — 조기 퇴실할 호실 카드를 누르세요. (카드는 흐린 아래칸에 남고, 그 방에 새 숙박을 바로 넣을 수 있어요 · 다시 누르면 퇴실 취소)'
          : `${extendSelText(selectedExtend)} 연장 — 연장할 호실 카드를 누르세요.`);
  }
}
// 드랍·짧은 탭 모두 여기로 들어온다. 결제 선택이 필요한 연장이면 확인 창을 띄운다.
function applyExtension(bookingId, sel) {
  const b = bookings.find(x => x.id === bookingId);
  if (!b) return showAssignMsg('연장할 예약을 찾을 수 없어요.', true);
  if (sel === 'checkout') return toggleCheckout(bookingId);
  if (sel === 'vacate') return unassignBooking(bookingId);
  if (!b.roomId) return showAssignMsg('미배정 예약은 연장할 수 없어요. 먼저 호실을 배정해 주세요.', true);
  if (sel === 'cancel') { postExtension(bookingId, { cancel: true }); return; }
  const minutes = Number(sel);
  if (![90, 180, 300].includes(minutes)) return showAssignMsg('연장 시간이 올바르지 않아요.', true);
  pendingExtension = { bookingId, minutes };
  const until = BoardMeta && BoardMeta.extensionUntil ? BoardMeta.extensionUntil(minutes) : '';
  const txt = $('#extendModalText');
  if (txt) txt.textContent = `${roomNo(b.roomId)} ${guestDisplay(b.guestName)} — ${extendSelText(minutes)} 연장(${until}까지). 결제는 어떻게 되었나요?`;
  const msg = $('#extendMsg'); if (msg) msg.textContent = '';
  $('#extendModal').style.display = 'flex';
}
// 연장이 적힐 날 = **체크아웃 당일(checkOut)** — 연장이 실제로 일어나는 다음 날 영업일.
//   태경님 정정(2026-12-13): "토요일에 숙박한 사람이 연장하면 다음 날(체크아웃 당일, 일요일)에 연장 적어."
//   대실은 입실일=체크아웃일이라 그대로 그 날. 날짜를 읽을 수 없으면 null을 보내 서버가 정하게 둔다.
function extensionBoardDate(b) {
  if (!b) return null;
  const ymdOf = (v) => {
    const s = String(v || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  };
  return ymdOf(b.checkOut) || ymdOf(b.checkIn);
}
async function postExtension(bookingId, payload) {
  const b = bookings.find(x => x.id === bookingId);
  // 연장은 체크아웃 당일(손님이 실제로 더 묵는 날)의 일이다(태경님 2026-12-13 정정) —
  // 화면이 어느 날을 보고 있든 그 예약의 체크아웃 날짜를 함께 보낸다.
  const body = payload && !payload.cancel
    ? { ...payload, date: payload.date || extensionBoardDate(b) }
    : payload;
  const until = BoardMeta && BoardMeta.extensionUntil ? BoardMeta.extensionUntil(payload && payload.minutes) : '';
  const label = b ? roomNo(b.roomId) + ' ' + (guestDisplay(b.guestName) || b.guestName) : bookingId;
  // 0초 즉시 반영: 노란 연장 표시를 바로 그리고 확인 창을 먼저 닫는다. 실패하면 스냅샷으로 되돌린다.
  const snap = beginOptimistic();
  const prevPending = pendingExtension;
  bookings = bookings.map(x => x.id === bookingId
    ? { ...x, extension: payload && payload.cancel ? null : { minutes: payload.minutes, until, payment: payload.payment, at: new Date().toISOString() } }
    : x);
  setExtendSelection(null);
  const extModal = $('#extendModal'); if (extModal) extModal.style.display = 'none';
  pendingExtension = null;
  paintBoardInstant();
  try {
    await api('/api/bookings/' + bookingId + '/extension', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch (err) {
    rollbackOptimistic(snap);
    pendingExtension = prevPending;  // 확인 창을 다시 열어야 버튼이 살아 있다
    if ($('#extendMsg')) {
      $('#extendMsg').textContent = '실패: ' + err.message;
      if (extModal) extModal.style.display = 'flex';
    } else showAssignMsg('연장 실패: ' + err.message, true);
    return;
  }
  if (payload && payload.cancel) showAssignMsg(`연장 취소: ${label}`);
  else showAssignMsg(`연장 저장: ${label} — ${extendSelText(payload.minutes)} (${until}) · ${payload.payment === 'paid' ? '결제완료' : '결제필요'}`);
  await loadAll();
}
// 입실 취소 — 호실을 비워 미배정으로 돌리고 방을 빈 방으로 초기화한다.
//   서버가 roomId=null·assignment='unassigned'로 저장하고, 캘린더 제목에서 호실 번호를 떼고,
//   걸려 있던 연장(노란 일정)도 정리한다. 실행취소(↶)로 되돌릴 수 있다.
async function unassignBooking(bookingId) {
  // 입실 취소 = 호실을 비우고 미배정으로 되돌리기(POST /api/bookings/:id/unassign-room)
  const url = '/api/bookings/' + bookingId + '/unassign-room';
  const b = bookings.find(x => x.id === bookingId);
  if (!b) return showAssignMsg('입실 취소할 예약을 찾을 수 없어요.', true);
  if (!b.roomId) return showAssignMsg('이미 미배정인 예약이에요.', true);
  const label = `${roomNo(b.roomId)} ${guestDisplay(b.guestName) || b.guestName || bookingId}`;
  // 0초 즉시 반영: 방에서 빼고 미배정 칸에 바로 올린다. 실패하면 스냅샷으로 되돌린다.
  const snap = beginOptimistic();
  bookings = bookings.filter(x => x.id !== bookingId);
  unassigned = unassigned.concat([normalizeUnassigned({ ...b, roomId: null, assignment: 'unassigned', extension: null })]);
  justMovedIds = [];
  paintBoardInstant();
  let r = null;
  try {
    r = await api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  } catch (err) {
    rollbackOptimistic(snap);
    showAssignMsg('입실 취소 실패: ' + err.message, true);
    return;
  }
  setExtendSelection(null);
  showAssignMsg(`입실 취소: ${label} → 미배정 · 방 초기화${r && r.extensionRemoved ? ' · 연장 정리' : ''} (↶ 실행취소로 되돌릴 수 있어요)`);
  justMovedIds = [];
  await loadAll();
}
// 조기 퇴실([퇴실]) 토글 — POST /api/bookings/:id/checkout
//   - 누를 때마다 퇴실 ↔ 퇴실 취소(checkedOut:false)로 바뀐다.
//   - 퇴실하면 예약은 status='confirmed' 그대로 남고 카드만 흐린 아래칸으로 내려간다.
//     방은 빈 방이 되어 같은 방에 새 숙박·대실을 바로 넣을 수 있다.
//   - 실행취소(↶)로도 되돌릴 수 있다.
async function toggleCheckout(bookingId) {
  const b = bookings.find(x => x.id === bookingId);
  if (!b) return showAssignMsg('퇴실할 예약을 찾을 수 없어요.', true);
  if (!b.roomId) return showAssignMsg('미배정 예약은 퇴실할 수 없어요. 먼저 호실을 배정해 주세요.', true);
  if (b.status !== 'confirmed') return showAssignMsg('취소된 예약은 퇴실할 수 없어요.', true);
  const next = !b.checkedOut;
  const label = `${roomNo(b.roomId)} ${guestDisplay(b.guestName) || b.guestName || bookingId}`;
  // 0초 즉시 반영 — 카드를 바로 흐리게/되살린다. 실패하면 스냅샷으로 되돌린다.
  const snap = beginOptimistic();
  bookings = bookings.map(x => x.id === bookingId
    ? {
      ...x, checkedOut: next,
      checkedOutAt: next ? new Date().toISOString() : null,
      checkedOutDate: next ? (todayStr || todayLocal()) : null,
    }
    : x);
  paintBoardInstant();
  try {
    await api('/api/bookings/' + bookingId + '/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ checkedOut: next }),
    });
  } catch (err) {
    rollbackOptimistic(snap);
    showAssignMsg((next ? '퇴실 실패: ' : '퇴실 취소 실패: ') + err.message, true);
    return;
  }
  setExtendSelection(null);
  showAssignMsg(next
    ? `퇴실: ${label} — 카드는 흐린 아래칸에 남고, 이 방에 새 숙박을 바로 넣을 수 있어요 (↶ 실행취소로 되돌릴 수 있어요)`
    : `퇴실 취소: ${label} — 다시 묵는 중으로 돌아왔어요`);
  justMovedIds = [];
  await loadAll();
}
function initExtendBar() {
  const bar = $('#extendBar');
  if (!bar || bar.dataset.bound) return;
  bar.dataset.bound = '1';
  bar.querySelectorAll('.ext-chip').forEach(chip => {
    chip.onclick = (e) => {
      e.preventDefault();
      if (Date.now() < suppressClickUntil) return;
      // 'cancel'(연장 취소)·'vacate'(입실 취소)·'checkout'(퇴실)은 글자 그대로, 연장 시간(90/180/300)만 숫자로
      const raw = chip.dataset.ext;
      const v = (raw === 'cancel' || raw === 'vacate' || raw === 'checkout') ? raw : Number(raw);
      setExtendSelection(String(selectedExtend) === String(v) ? null : v);
    };
    // PC 마우스: 칩을 끌어서 투숙 카드에 놓기
    chip.ondragstart = e => {
      if (ignoreNativeDrag(e)) return;
      const v = chip.dataset.ext;
      e.dataTransfer.setData('text/plain', 'ext:' + v);
      e.dataTransfer.effectAllowed = 'move';
      dragPayload = { kind: 'ext', id: v };
      paintDropHints(); // 드래그 시작 즉시 — 연장·입실 취소를 받을 방에 점선
    };
    chip.ondragend = () => endDragSession();
  });
  const modal = $('#extendModal');
  if (modal) modal.onclick = (e) => { if (e.target.id === 'extendModal') modal.style.display = 'none'; };
  if ($('#extendCloseBtn')) $('#extendCloseBtn').onclick = () => { $('#extendModal').style.display = 'none'; pendingExtension = null; };
  if ($('#extendNeedBtn')) $('#extendNeedBtn').onclick = () => { if (pendingExtension) postExtension(pendingExtension.bookingId, { minutes: pendingExtension.minutes, payment: 'needed' }); };
  if ($('#extendPaidBtn')) $('#extendPaidBtn').onclick = () => { if (pendingExtension) postExtension(pendingExtension.bookingId, { minutes: pendingExtension.minutes, payment: 'paid' }); };
}
initExtendBar();
initUnassignedDropTarget();
initTrashZone();
initUnAssignModal();
async function assignRoom(id, roomId, opts = {}) {
  const u = unassigned.find(x => x.id === id);
  if (!u) return;
  const auto = opts.auto === true || !roomId;
  // stack: 이미 손님이 있는 방에 맞바꾸지 않고 겹쳐 넣기(2단·3단)
  const stack = opts.stack === true && !auto;
  const room = roomId ? rooms.find(r => r.id === roomId) : null;
  if (!auto) {
    if (!room) return showAssignMsg('방을 찾을 수 없어요.', true);
    if (!typeFits(u.typeId, room.typeId)) return showAssignMsg('미니 방은 작아서 디럭스 예약을 넣을 수 없어요.', true);
    if (!stack && !freeRoomsFor(u).some(r => r.id === roomId) && !chainable(u, roomId)) {
      return showAssignMsg(`${room.number}호는 ${u.checkIn}~${u.checkOut}에 이미 예약이 있어요.`, true);
    }
  }
  // 0초 즉시 반영(낙관적 UI)
  //  - auto: 서버가 빈 방을 고르므로 응답을 기다린다.
  //  - chain(연쇄 이동): 다른 손님까지 옮겨지므로 서버 결과로만 그린다.
  //  - 나머지(빈 방·겹치기): 지금 바로 카드를 옮겨 그린다.
  const chain = !auto && chainable(u, roomId);
  const instant = !auto && !chain;
  const snap = instant ? beginOptimistic() : null;
  if (instant) {
    bookings = bookings.concat([optimisticBookingFromUnassigned(u, roomId)]);
    unassigned = unassigned.filter(x => x.id !== id);
    selectedUnassignedId = null;
    justMovedIds = [id];
    paintBoardInstant();
  }
  let res = null;
  try {
    const body = auto ? { auto: true } : (stack ? { roomId, stack: true } : { roomId });
    res = await api('/api/bookings/' + id + '/assign-room', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch (err) {
    if (snap) rollbackOptimistic(snap);
    // 백엔드 assign API 아직 없음 → mock 배정 (화면에서만 반영, 데모용)
    if (u.mock) {
      const typeId = u.typeId || (room && room.typeId);
      const type = types.find(t => t.id === typeId);
      bookings.push({ id: u.id, roomId, typeId, channel: u.channel, guestName: u.guestName, checkIn: u.checkIn, checkOut: u.checkOut, pricePerNight: type ? type.basePrice : 0, totalPrice: 0, status: 'confirmed', source: 'mock-unassigned' });
      unassigned = unassigned.filter(x => x.id !== id);
      selectedUnassignedId = null;
      showAssignMsg(`배정됨 (mock — 백엔드 API가 아직 없어서 화면에서만 반영, 새로고침하면 사라짐): ${u.title} → ${room ? room.number + '호' : '자동'} `);
      renderDateNav(); renderWeekly(); renderBoard(); renderUnassigned(); renderBookings();
      renderDailyView();
    } else {
      showAssignMsg(err.message.includes('연박') ? err.message : '배정 실패: ' + err.message, true);
    }
    return;
  }
  unassigned = unassigned.filter(x => x.id !== id);
  selectedUnassignedId = null;
  if (!instant) justMovedIds = [id];
  const moved = movedStayText(res);
  const stacked = res && res.stacked ? ` — ${res.stackCount || 2}단으로 겹쳐 넣었어요(각자 따로 뺄 수 있어요)` : '';
  showAssignMsg(`배정 완료: ${u.title} → ${roomNo(res.booking?.roomId || roomId)}${stacked}` + moved);
  await loadAll();
}

// ---- 겹침·오버부킹 판정 (프론트 기준) ----------------------------------------
// 같은 호실에 2팀이 겹치면 "방 이동"으로만 표시한다. 진짜 "오버부킹"은
// 해당 날짜 숙박(대실 제외) 총합이 16실을 초과할 때만 표시한다.
function occupiesOn(b, d) {
  // 조기 퇴실([퇴실])한 예약은 그 방을 차지하지 않는다 — 투숙·빈 방 계산에서 빠진다.
  return b.status === 'confirmed' && !b.checkedOut && (b.kind === 'dayuse' ? b.checkIn === d : (b.checkIn <= d && d < b.checkOut));
}
function overnightCount(d) {
  return bookings.filter(b => b.status === 'confirmed' && !b.checkedOut && b.kind !== 'dayuse' && b.checkIn <= d && d < b.checkOut).length;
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
  if (!b || !b.roomId) return false;
  // 대실은 당일 시간대 이용 — 숙박과 겹쳐도 '방 이동' 경고를 띄우지 않는다
  // (서버 findConflict도 대실은 충돌로 보지 않는다). 진짜 숙박+숙박 겹침만 경고.
  if (b.kind === 'dayuse') return false;
  if (RoomCard) return RoomCard.moveConflict(bookings.filter(x => x.roomId === b.roomId && x.status === 'confirmed'));
  const days = dateList(b.checkIn, Math.max(1, Math.round((new Date(b.checkOut + 'T00:00:00') - new Date(b.checkIn + 'T00:00:00')) / 86400000)));
  return days.some(d => bookings.some(x => x !== b && x.roomId === b.roomId && x.kind !== 'dayuse' && occupiesOn(x, d)));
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
    if (!s) return `<span class="ch-chip unknown ch-${id}" style="--ch:${color}" title="${name} · 미연결/확인 중"><i class="dot"></i><span class="ch-name">${name}</span><span class="ch-meta">확인 중</span></span>`;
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
    return `<span class="ch-chip ${on ? 'on' : 'off'} ch-${id}" style="--ch:${on ? color : '#e06a6a'}" title="${tip}" aria-label="${tip}"><i class="dot"></i><span class="ch-name">${name}</span>${closed}${pend}<span class="ch-meta">${metaTxt}</span></span>`;
  }).join('');
}

const JOB_STATUS_KO = { needs_approval: '승인 필요', queued: '대기중', pending_bridge: '브리지 대기중', claimed: '진행 준비', running: '실행 중', done: '완료', failed: '실패' };
const JOB_ACTION_KO = { 'close-today': '오늘 만실 마감', 'open-today': '1실 열기', 'sync': '채널 동기화', 'update-price': '가격 변경', 'bulk-apply': '한 달 일괄 적용' };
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
  const d = chvDate || baseDate || todayStr;
  $('#closeConfirmText').textContent = `${d} 5개 예약처(여기어때·야놀자·아고다·네이버·꿀스테이)를 모두 만실 마감할까요? 실제 외부 사이트에 반영됩니다.`;
  $('#closeConfirmMsg').textContent = '';
  $('#closeConfirmModal').style.display = 'flex';
};
$('#closeCancelBtn').onclick = () => { $('#closeConfirmModal').style.display = 'none'; };
$('#closeConfirmModal').onclick = (e) => { if (e.target.id === 'closeConfirmModal') $('#closeConfirmModal').style.display = 'none'; };
$('#closeDryRunBtn').onclick = async () => {
  try {
    const r = await api('/api/channels/close-today', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: chvDate || baseDate || todayStr, dryRun: true }) });
    $('#closeConfirmMsg').textContent = '모의 실행 결과: ' + describeChannelResult(r);
  } catch (err) { $('#closeConfirmMsg').textContent = '모의 실행 실패: ' + err.message + ' (백엔드 준비 중일 수 있어요)'; }
};
$('#closeConfirmBtn').onclick = async () => {
  try {
    const r = await api('/api/channels/close-today', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: chvDate || baseDate || todayStr, confirm: true }) });
    $('#closeConfirmModal').style.display = 'none';
    channelActionMsg('마감 요청됨: ' + describeChannelResult(r));
    await loadChannelStatus(); await loadChannelJobs();
  } catch (err) { $('#closeConfirmMsg').textContent = '마감 실패: ' + err.message; }
};
$('#openOneBtn').onclick = async () => {
  try {
    const r = await api('/api/channels/open-today', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: chvDate || baseDate || todayStr, confirm: true }) });
    channelActionMsg('1실 열기 요청됨: ' + describeChannelResult(r));
    await loadChannelStatus(); await loadChannelJobs();
  } catch (err) { channelActionMsg('1실 열기 실패: ' + err.message + ' (백엔드 준비 중일 수 있어요)', true); }
};
$('#syncBtn').onclick = async () => {
  // 보고 있는 날짜(chvDate)의 현황·예약을 다시 읽는 작업을 큐에 넣는다.
  // 사장이 직접 누른 조작이므로 confirm:true(승인)로 보내고, 날짜는 date 하나로 보낸다.
  const d = chvDate || baseDate || todayStr;
  try {
    const r = await api('/api/channels/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channels: CHANNEL_ORDER, date: d, confirm: true }) });
    channelActionMsg('동기화 요청됨(' + d + '): ' + describeChannelResult(r));
    await loadChannelStatus(); await loadChannelJobs();
  } catch (err) { channelActionMsg('동기화 실패: ' + err.message + ' (백엔드 준비 중일 수 있어요)', true); }
};

// ---- 채널 관리 '한 달 캘린더' + 일괄 적용 (2026-12-12 태경 님 요청) ------------
// GET /api/channels/calendar?month=YYYY-MM 으로 저장된 판매 계획을 받아 한 달 격자에
// 뱃지(닫힘/열림/수정)로 보여 주고, 날짜를 여러 개 골라 5개 예약처 × 디럭스·미니룸·대실을
// POST /api/channels/calendar/apply 로 한 번에 저장한다.
//  - 저장은 StayOps(data/state.json)까지만. 실제 파트너센터 반영은 실행 작업 큐를 가져간
//    브리지가 한다 — 화면은 반영됐다고 꾸미지 않고 '작업 N건을 큐에 넣었다'까지만 말한다.
const CHCAL_TYPES = [
  { id: 'deluxe', name: '디럭스' },
  { id: 'mini', name: '미니룸' },
  { id: 'dayuse', name: '대실' },
];
const chcalSelected = new Set(); // 선택한 날짜 'YYYY-MM-DD'
let chcalMonth = null;           // 지금 보고 있는 달 'YYYY-MM'
let chcalSelectedMonth = null;   // 그 선택이 속한 달 — 달을 넘기면 선택을 비운다
let chcalData = null;            // 마지막 GET /api/channels/calendar 응답

function chcalPad2(n) { return String(n).padStart(2, '0'); }
function chcalMonthOf(dateStr) { return String(dateStr || '').slice(0, 7); }
function chcalMonthDates(month) {
  const [y, m] = String(month).split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return Array.from({ length: last }, (_, i) => month + '-' + chcalPad2(i + 1));
}
function chcalWeekday(dateStr) { return parseYmd(dateStr).getDay(); }

async function loadChannelCalendar() {
  const grid = $('#chcalGrid');
  if (!grid) return;
  if (!chcalMonth) chcalMonth = chcalMonthOf(todayStr || todayLocal());
  if (chcalSelectedMonth !== chcalMonth) {
    // 다른 달 날짜가 선택에 섞이지 않게 — 달이 바뀌면 선택을 비운다.
    chcalSelected.clear();
    chcalSelectedMonth = chcalMonth;
  }
  try {
    chcalData = await api('/api/channels/calendar?month=' + encodeURIComponent(chcalMonth));
  } catch (_) {
    chcalData = null;
  }
  renderChannelCalendar();
}

function renderChannelCalendar() {
  const grid = $('#chcalGrid');
  if (!grid) return;
  const month = chcalMonth || chcalMonthOf(todayStr || todayLocal());
  const [y, m] = month.split('-').map(Number);
  const firstWd = new Date(y, m - 1, 1).getDay();
  const last = new Date(y, m, 0).getDate();
  const today = todayStr || todayLocal();
  const days = (chcalData && chcalData.days) || {};
  const cells = [];
  for (let i = 0; i < firstWd; i++) cells.push('<span class="chcal-cell empty" aria-hidden="true"></span>');
  for (let d = 1; d <= last; d++) {
    const date = month + '-' + chcalPad2(d);
    const wd = new Date(y, m - 1, d).getDay();
    const info = days[date];
    const s = info && info.summary;
    const badges = [];
    if (s) {
      if (s.closed) badges.push('<span class="chcal-bdg closed">닫힘 ' + s.closed + '</span>');
      if (s.opened) badges.push('<span class="chcal-bdg opened">열림 ' + s.opened + '</span>');
      if (s.edited) badges.push('<span class="chcal-bdg edited">수정 ' + s.edited + '</span>');
    }
    const sel = chcalSelected.has(date);
    const cls = ['chcal-cell', 'wd' + wd];
    if (sel) cls.push('sel');
    if (date === today) cls.push('today');
    if (s) cls.push('has-rules');
    const tip = s ? `${date} · 닫힘 ${s.closed} · 열림 ${s.opened} · 수정 ${s.edited}` : `${date} · 설정 없음`;
    cells.push('<button type="button" class="' + cls.join(' ') + '" data-date="' + date + '"'
      + ' aria-pressed="' + (sel ? 'true' : 'false') + '" title="' + tip + '" aria-label="' + tip + '">'
      + '<span class="chcal-dnum">' + d + '</span>'
      + '<span class="chcal-badges">' + badges.join('') + '</span></button>');
  }
  grid.innerHTML = cells.join('');
  grid.querySelectorAll('button.chcal-cell[data-date]').forEach((b) => {
    b.onclick = () => chcalToggleDate(b.dataset.date);
  });
  const label = $('#chcalMonthLabel');
  if (label) label.textContent = y + '년 ' + chcalPad2(m) + '월';
  renderChcalSelection();
}

function renderChcalSelection() {
  const n = chcalSelected.size;
  const cnt = $('#chcalSelectedCount');
  if (cnt) cnt.textContent = '선택 ' + n + '일';
  const btn = $('#chcalApplyBtn');
  if (btn) btn.textContent = '선택 날짜(' + n + '일)에 일괄 적용';
}

function chcalToggleDate(date) {
  if (!date) return;
  const on = !chcalSelected.has(date);
  if (on) chcalSelected.add(date); else chcalSelected.delete(date);
  // 셀 하나만 바로 칠한다(전체 다시 그리지 않음 — 누를 때 깜빡임 없이).
  const cell = document.querySelector('#chcalGrid button.chcal-cell[data-date="' + date + '"]');
  if (cell) { cell.classList.toggle('sel', on); cell.setAttribute('aria-pressed', String(on)); }
  renderChcalSelection();
}

// 빠른 선택: 그 달의 평일(일~목) / 금 / 토 / 전체 날짜를 한 번에 선택·해제(토글).
function chcalGroupDates(kind) {
  // 기간(시작일~종료일)을 정해 두었으면 그 안에서만 고른다 — 비어 있으면 그 달 전체.
  const from = $('#chcalFrom') ? $('#chcalFrom').value : '';
  const to = $('#chcalTo') ? $('#chcalTo').value : '';
  const all = chcalMonthDates(chcalMonth || chcalMonthOf(todayStr || todayLocal()))
    .filter((d) => (!from || d >= from) && (!to || d <= to));
  if (kind === 'all') return all;
  const want = { weekday: [0, 1, 2, 3, 4], fri: [5], sat: [6] }[kind] || [];
  return all.filter((d) => want.includes(chcalWeekday(d)));
}
function chcalToggleGroup(kind) {
  const list = chcalGroupDates(kind);
  if (!list.length) return;
  const allOn = list.every((d) => chcalSelected.has(d));
  for (const d of list) { if (allOn) chcalSelected.delete(d); else chcalSelected.add(d); }
  renderChannelCalendar();
}
function chcalGoMonth(delta) {
  const month = chcalMonth || chcalMonthOf(todayStr || todayLocal());
  const [y, m] = month.split('-').map(Number);
  const dt = new Date(y, m - 1 + delta, 1);
  chcalMonth = dt.getFullYear() + '-' + chcalPad2(dt.getMonth() + 1);
  chcalSelected.clear();
  chcalSelectedMonth = chcalMonth;
  loadChannelCalendar();
}

function chcalChannelBoxes() { return Array.prototype.slice.call(document.querySelectorAll('.chcal-channel')); }
function chcalCheckedChannels() { return chcalChannelBoxes().filter((i) => i.checked).map((i) => i.value); }
function chcalSyncChannelAll() {
  const boxes = chcalChannelBoxes();
  const allOn = boxes.length > 0 && boxes.every((i) => i.checked);
  const btn = $('#chcalChannelAll');
  if (btn) { btn.classList.toggle('on', allOn); btn.setAttribute('aria-pressed', String(allOn)); }
}
function chcalNum(input) {
  if (!input) return null;
  const raw = String(input.value == null ? '' : input.value).trim();
  if (raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : NaN;
}
function chcalRulesFromForm() {
  const rules = {};
  for (const t of CHCAL_TYPES) {
    const openSel = document.querySelector('.chcal-open[data-type="' + t.id + '"]');
    const priceIn = document.querySelector('.chcal-price[data-type="' + t.id + '"]');
    const allotIn = document.querySelector('.chcal-allot[data-type="' + t.id + '"]');
    const open = openSel && openSel.value ? openSel.value : null;
    const price = chcalNum(priceIn);
    const allotment = chcalNum(allotIn);
    if (open == null && price == null && allotment == null) continue;
    rules[t.id] = { open: open, price: price, allotment: allotment };
  }
  return rules;
}
function chcalMsg(text, isErr) {
  const el = $('#chcalMsg');
  if (el) { el.textContent = text || ''; el.style.color = isErr ? '#b71c1c' : ''; }
}

async function chcalApply() {
  const btn = $('#chcalApplyBtn');
  const dates = Array.from(chcalSelected).sort();
  if (!dates.length) { chcalMsg('날짜를 먼저 고르세요. 달력에서 날짜를 누르거나 [평일(일~목)]·[금]·[토]를 쓰면 됩니다.', true); return; }
  const chs = chcalCheckedChannels();
  if (!chs.length) { chcalMsg('예약처를 하나 이상 고르세요.', true); return; }
  const rules = chcalRulesFromForm();
  if (!Object.keys(rules).length) { chcalMsg('디럭스·미니룸·대실 중 하나에 열기/닫기·금액·객실 수를 정해 주세요.', true); return; }
  for (const t of CHCAL_TYPES) {
    const r = rules[t.id];
    if (!r) continue;
    if (r.price != null && (!Number.isInteger(r.price) || r.price < 0)) { chcalMsg(t.name + ' 금액은 0원 이상 정수로 넣어 주세요.', true); return; }
    if (r.allotment != null && (!Number.isInteger(r.allotment) || r.allotment < 0)) { chcalMsg(t.name + ' 열어 둘 객실 수는 0개 이상 정수로 넣어 주세요.', true); return; }
  }
  if (btn) btn.disabled = true;
  chcalMsg('적용 중…');
  try {
    const r = await api('/api/channels/calendar/apply', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      // confirm:true — 사용자가 [일괄 적용]을 눌렀으므로 실행 작업을 브리지 대기로 넣는다.
      //(브리지는 드라이버가 붙은 실행기에서만 실제로 누른다 — 아래 문구로 정직하게 알린다.)
      body: JSON.stringify({ dates: dates, channels: chs, rules: rules, confirm: true, requestedBy: 'ui' }),
    });
    // 응답에 이번 달 날짜 요약이 실려 온다 — 기다리지 않고 바로 칠한다(즉시 갱신).
    if (r && r.days) {
      chcalData = Object.assign({}, chcalData || {}, { days: r.days, totals: r.totals, month: r.month || chcalMonth });
      renderChannelCalendar();
    }
    const cells = (r && r.saved && r.saved.cells) || 0;
    const jobs = (r && Array.isArray(r.jobs)) ? r.jobs.length : 0;
    chcalMsg((r && r.note) ? r.note : ('저장했습니다. ' + cells + '칸 · 실행 작업 ' + jobs + '건'), false);
    await loadChannelJobs();
    await loadChannelCalendar(); // 서버 값으로 최종 확인(다른 화면과 같은 값)
    // 고른 날짜가 지금 카드에 보이는 날짜와 같은 달이면, 채널 관리 카드도 새 계획으로 다시 그린다.
    if (typeof loadChannelLive === 'function' && (chvDate || '').slice(0, 7) === (r && r.month ? r.month : (chvDate || '').slice(0, 7))) {
      await loadChannelLive();
    }
  } catch (err) {
    chcalMsg('일괄 적용 실패: ' + err.message, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

if ($('#chcalPrevBtn')) $('#chcalPrevBtn').onclick = () => chcalGoMonth(-1);
if ($('#chcalNextBtn')) $('#chcalNextBtn').onclick = () => chcalGoMonth(1);
if ($('#chcalQuickWeekday')) $('#chcalQuickWeekday').onclick = () => chcalToggleGroup('weekday');
if ($('#chcalQuickFri')) $('#chcalQuickFri').onclick = () => chcalToggleGroup('fri');
if ($('#chcalQuickSat')) $('#chcalQuickSat').onclick = () => chcalToggleGroup('sat');
if ($('#chcalQuickAll')) $('#chcalQuickAll').onclick = () => chcalToggleGroup('all');
if ($('#chcalQuickClear')) $('#chcalQuickClear').onclick = () => { chcalSelected.clear(); renderChannelCalendar(); };
if ($('#chcalChannelAll')) $('#chcalChannelAll').onclick = () => {
  const boxes = chcalChannelBoxes();
  const allOn = boxes.length > 0 && boxes.every((i) => i.checked);
  for (const b of boxes) b.checked = !allOn;
  chcalSyncChannelAll();
};
for (const box of chcalChannelBoxes()) box.onchange = chcalSyncChannelAll;
if ($('#chcalApplyBtn')) $('#chcalApplyBtn').onclick = chcalApply;

let jobsOpen = false;
function setJobsOpen(open) {
  jobsOpen = open;
  const btn = $('#jobsToggle'), body = $('#jobsBody'), txt = $('#jobsToggleText');
  if (btn) btn.setAttribute('aria-expanded', String(open));
  if (body) body.hidden = !open;
  if (txt) txt.textContent = open ? '채널 실행 작업 접기' : '실행 작업 ' + channelJobs.length + '건 보기';
}

// 예약 목록도 접을 수 있게 (기본 접힘 — 모바일 첫 화면을 깔끔하게)
let bookingsOpen = false;
function setBookingsOpen(open) {
  bookingsOpen = open;
  const btn = $('#bookingsToggle'), body = $('#bookingsBody'), txt = $('#bookingsToggleText');
  if (btn) btn.setAttribute('aria-expanded', String(open));
  if (body) body.hidden = !open;
  if (txt) txt.textContent = open ? '예약 목록 접기' : '예약 목록 보기';
}
$('#bookingsToggle').onclick = () => setBookingsOpen(!bookingsOpen);
setBookingsOpen(false); // '예약 · 작업' 탭에서도 기본 접힘 — 필요할 때만 펼친다(2026-12-12 태경 님 요청)
$('#jobsToggle').onclick = () => {
  setJobsOpen(!jobsOpen);
  if (jobsOpen) loadChannelJobs();
};
// [실행 작업 보기]는 설정 화면 맨 밑에 있고 기본은 접힘(2026-12-12 태경 님 요청).
// 펼칠 때 목록을 새로 받아 오고, 닫힌 동안 제목에는 '실행 작업 N건 보기'로 건수만 보여 준다.
setJobsOpen(false);
$('#jobRefreshBtn').onclick = async () => { await loadChannelJobs(); };

// ---- 주간 달력 (일자로 길게 7일) — 연박은 하나의 긴 바로 이어서 표시 --------
function bookingsOn(d, roomId) {
  const cf = $('#channelFilter') ? $('#channelFilter').value : '';
  return bookings.filter(b => b.status === 'confirmed'
    && (!roomId || b.roomId === roomId)
    && (b.kind === 'dayuse' ? b.checkIn === d : (b.checkIn <= d && d < b.checkOut))
    && (!cf || b.channel === cf));
}
// ---- 퇴실일 연장 줄 (태경님 2026-12-13) ----------------------------------------
//   퇴실일(오늘 11시) 연장 손님을 연장 끝 시각(최대 16:00)까지 호실 카드에 남긴다.
//   화면 표시 전용 — bookings에는 넣지 않고(판매·배정·잔여 호실 비간섭) 카드에만 얹는다.
//   보는 날짜가 영업일 '오늘'일 때만, 1분마다 시각을 다시 본다(checkCheckoutExtensions).
function carryOverOn(d, roomId) {
  if (!CheckoutExt || !d || !todayStr || d !== todayStr) return [];
  const list = CheckoutExt.carryOverBookings(bookings, { date: d, now: new Date() });
  return roomId ? list.filter(b => b.roomId === roomId) : list;
}
// 주간 달력 범위 — 고정 4주가 아니라 **끝없이** 이어지게 그린다.
//  - 처음엔 과거 2주 ~ 최소 6개월(구글 캘린더 마지막 예약이 더 뒤면 그 달 끝까지)
//  - 좌우 끝까지 넘기면 4주(28일)씩 자동으로 더 그려 붙인다(오른쪽은 무한)
//  - 태경님: "그냥 구글 캘린더랑 연동해서 쭉 끝까지 상관없게 해"
const CAL_PAST_DAYS = 14;          // 기본으로 보여 주는 과거(2주)
const CAL_MIN_FUTURE_DAYS = 182;   // 최소 6개월 앞
const CAL_EXTEND_DAYS = 28;        // 끝에 닿으면 4주씩 추가
const CAL_MAX_PAST_DAYS = 365;     // 왼쪽은 1년 전까지만 늘린다
let calStart = null;               // 지금 그려 둔 첫 날짜
let calEnd = null;                 // 지금 그려 둔 마지막 날짜(포함)
function endOfMonth(day) { const d = parseYmd(day); return ymdStr(new Date(d.getFullYear(), d.getMonth() + 1, 0)); }
function lastReservationDay() {
  let last = null;
  for (const b of bookings) {
    if (b.status !== 'confirmed') continue;
    const d = b.checkOut && b.checkIn && b.checkOut > b.checkIn ? b.checkOut : (b.checkIn || b.checkOut);
    if (d && (!last || d > last)) last = d;
  }
  if (unassigned) for (const u of unassigned) {
    const d = u.checkOut && u.checkIn && u.checkOut > u.checkIn ? u.checkOut : (u.checkIn || u.checkOut);
    if (d && (!last || d > last)) last = d;
  }
  return last;
}
function ensureCalRange() {
  const today = todayStr || ymdStr(new Date());
  const minEnd = addDays(today, CAL_MIN_FUTURE_DAYS);
  if (!calStart) calStart = addDays(today, -CAL_PAST_DAYS);
  if (!calEnd) {
    let end = minEnd;
    const last = lastReservationDay();
    if (last) {
      const mEnd = endOfMonth(last); // 마지막 예약이 있는 달 끝까지는 그려 둔다
      if (mEnd > end) end = mEnd;
    }
    calEnd = end;
  }
  // 기준일이 그려 둔 범위를 벗어나면 따라 늘린다 (‹ › 로 몇 달을 건너뛰어도 계속 보인다)
  if (baseDate && baseDate < calStart) calStart = addDays(baseDate, -CAL_PAST_DAYS);
  if (baseDate && baseDate >= calEnd) calEnd = addDays(baseDate, CAL_EXTEND_DAYS);
  if (calEnd < minEnd) calEnd = minEnd;
}
// 주간 달력 칸 폭 = 컨테이너 폭의 1/7 — 정확히 7일(일주일)이 한 화면에 꽉 차게 (태경님 2026-12-12).
//  - 칸 폭 = (달력 폭 - 칸 사이 gap 6개) / 7. gap은 CSS에서 읽는다(기본 3px · ≤640px 2px).
//  - 스크롤 스냅(.wday scroll-snap-align:center)·가운데 고정 프레임(.wcal-frame)·
//    양쪽 패딩이 모두 같은 --wcal-cell 을 쓰므로 7칸과 정확히 맞아떨어진다.
//  - 폭이 바뀌면(회전·창 크기) 변수만 다시 넣으면 칸·프레임이 따라온다(다시 그리지 않는다).
const WCAL_DAYS = 7;
function syncWeekCellWidth() {
  const cal = $('#calendar');
  if (!cal) return 0;
  const box = cal.clientWidth;
  if (!box) return 0; // 아직 안 보이는 상태(display:none)면 이전 값을 그대로 둔다
  const grid = cal.querySelector('.weekgrid');
  let gap = grid ? getComputedStyle(grid).columnGap : '';
  gap = parseFloat(gap);
  if (!Number.isFinite(gap)) gap = 3;
  const cell = (box - gap * (WCAL_DAYS - 1)) / WCAL_DAYS;
  if (!(cell > 0)) return 0;
  const host = cal.closest('.weekstrip') || cal;
  host.style.setProperty('--wcal-cell', cell.toFixed(2) + 'px');
  host.style.setProperty('--wcal-gap', gap + 'px');
  return cell;
}
let wcalResizeTimer = 0;
function scheduleWeekCellWidth() {
  if (wcalResizeTimer) clearTimeout(wcalResizeTimer);
  wcalResizeTimer = setTimeout(() => { wcalResizeTimer = 0; syncWeekCellWidth(); }, 120);
}
window.addEventListener('resize', scheduleWeekCellWidth);
window.addEventListener('orientationchange', () => setTimeout(syncWeekCellWidth, 200));

function renderWeekly(opts) {
  const o = opts || {};
  ensureCalRange();
  const total = Math.max(1, Math.round((parseYmd(calEnd) - parseYmd(calStart)) / 86400000) + 1);
  const dates = dateList(calStart, total);
  // 상단 타입·채널 필터는 없앴다(태경님 2026-12-12). 남아 있으면 그 값을 쓰고, 없으면 전체.
  const tf = $('#typeFilter') ? $('#typeFilter').value : '';
  const cf = $('#channelFilter') ? $('#channelFilter').value : '';
  const roomById = Object.fromEntries(rooms.map(r => [r.id, r]));
  const obDates = overbookedDates(dates);
  const match = b => b.status === 'confirmed'
    && (!cf || b.channel === cf)
    && (!tf || !b.roomId || !roomById[b.roomId] || !roomById[b.roomId].typeId || roomById[b.roomId].typeId === tf);
  // 날짜별 칸: 그 날 묵는 예약을 방 번호 순으로 쌓는다. (연박은 각 날짜에 보인다)
  const cols = dates.map(d => ({
    d,
    list: bookings.filter(b => match(b) && occupiesOn(b, d))
      .sort((a, b) => String(a.roomId || '').localeCompare(String(b.roomId || '')) || String(a.id).localeCompare(String(b.id))),
  }));
  let html = `<div class="weekgrid weekgrid-days" style="grid-template-columns:repeat(${dates.length},var(--wcal-cell,84px))">`;
  for (const { d, list } of cols) {
    const used = new Set(list.map(b => b.roomId).filter(Boolean)).size;
    // 접힌 달력에서도 그날 예약 규모가 보이게 — 숙박·대실을 나눠 센다(없으면 '-')
    const dayCount = BoardMeta ? BoardMeta.countText(BoardMeta.dayCounts(list)) : (list.length ? list.length + '건' : '-');
    // 그 날 미배정이 있으면 날짜 숫자 옆에 빨간 점을 붙인다 — '금 11 ●' (태경님 2026-12-14)
    const wun = unassignedCountOn(d);
    const wunDot = wun > 0 ? `<i class="wd-un" aria-hidden="true" title="미배정 ${wun}건"></i>` : '';
    html += `<div class="wday${d === todayStr ? ' today' : ''}${d === baseDate ? ' selected' : ''}" data-day="${d}" role="button" tabindex="0" aria-label="${d} 일간 객실판 보기, 예약 ${list.length}건">
      <div class="wday-head"><span class="wd">${d.slice(8) === '01' ? (Number(d.slice(5, 7)) + '월') : weekdayOf(d)}</span><span class="dd">${Number(d.slice(8))}${wunDot}</span>${obDates.has(d) ? '<span class="ob-badge" title="오버부킹">!</span>' : ''}<span class="wcount">${used}실</span><span class="wc-count${list.length ? '' : ' empty'}">${dayCount}</span></div>
      <div class="wday-body">`;
    if (!list.length) html += '<span class="wempty2">—</span>';
    // 펼친 달력은 구글 캘린더식 '얇은 1줄 색상 칩'으로 요약한다 (태경님 2026-12-12).
    //  - 한 칸에 최대 6개, 그 이상은 '··· (+N)' 한 줄로 접는다.
    //  - 전체 내역(제목 그대로 · 한 글자도 안 잘림)은 아래 [오늘 일정 보기]에서 본다.
    const shown = list.slice(0, WEEK_CHIP_MAX);
    const hidden = list.length - shown.length;
    for (const b of shown) {
      const isDay = b.kind === 'dayuse';
      const move = bookingHasMove(b);
      const nights = isDay ? 0 : Math.max(1, Math.round((parseYmd(b.checkOut) - parseYmd(b.checkIn)) / 86400000));
      const tip = `${chName(b.channel)} · ${guestShort(b.guestName)} · ${b.roomId ? roomNo(b.roomId) : '미배정'} · ${b.checkIn}~${b.checkOut}${isDay && dayuseTimeLabel(b) ? ` · 대실 ${dayuseTimeLabel(b)}` : ''}${move ? ' · 방 이동 필요' : ''}`;
      html += `<div class="wchip${isDay ? ' day' : ''}${move ? ' move' : ''}" style="--ch:${chColor(b.channel)}" title="${tip}">
        <i class="wc-bar"></i><span class="wc-room">${b.roomId ? roomNo(b.roomId).replace('호', '') : '미정'}</span><span class="wc-name">${guestDisplay(b.guestName)}</span>${nights > 1 && b.checkIn === d ? `<span class="wc-nights">${nights}박</span>` : ''}
      </div>`;
    }
    if (hidden > 0) {
      html += `<button type="button" class="wmore" data-day="${d}" title="${d} 일정 ${list.length}건을 오늘 일정에서 전부 보기">··· (+${hidden})</button>`;
    }
    html += '</div></div>';
  }
  html += '</div>';
  $('#calendar').innerHTML = html;
  syncWeekCellWidth(); // 7일이 한 화면에 꽉 차도록 칸 폭을 지금 폭의 1/7로
  weekDates = dates;
  // 날짜 칸을 누르면 그 날이 선택되고 가운데 고정 프레임으로 부드럽게 굴러간다.
  // 아래 호실 카드판·미배정·일반 일정도 같은 날짜로 갱신되고, 카드판으로 화면이 따라간다.
  const pickDay = (day, opts) => {
    const o = opts || {};
    if (!weekExpanded) setWeekExpanded(true);
    if (day !== baseDate) {
      scrollSelecting = true;
      try { setBaseDate(day); } finally { scrollSelecting = false; }
    } else {
      renderCalendarEvents();
      loadCalendarEvents(day);
    }
    centerSelectedDay(true);
    updateMonthBar();
    // '··· (+N)'처럼 아래 일간 일정으로 바로 내려가는 경우엔 카드판 이동을 생략한다.
    if (o.focusBoard !== false) focusRoomBoard();
  };
  $('#calendar').querySelectorAll('.wday').forEach(w => {
    w.onclick = () => pickDay(w.dataset.day);
    w.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickDay(w.dataset.day); } };
  });
  // '··· (+N)' — 그 날 일정을 아래 [오늘 일정 보기]에 전부 편다(달력 칸 선택과 함께).
  $('#calendar').querySelectorAll('.wmore').forEach(btn => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      pickDay(btn.dataset.day, { focusBoard: false });
      setDailyOpen(true);
      setTimeout(() => $('#dailyBody')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 60);
    };
  });
  if (!o.keepScroll && !scrollSelecting) centerSelectedDay();
  updateMonthBar();
  // 월간 달력이 펼쳐져 있으면 예약·날짜가 바뀔 때 그 격자도 같은 값으로 다시 그린다
  if (monthCalOpen) renderMonthCal();
  // (예약·객실 요약 줄은 없앴다 — 핵심 정보만 남긴다. 태경님 2026-12-12)
  // 타입별 잔여 (기준일): 대실 포함 — 헤더 '잔여'와 같은 기준
  const typeChips = types.map(t => {
    const tRooms = rooms.filter(r => r.typeId === t.id);
    if (!tRooms.length) return '';
    const tRem = tRooms.filter(r => !bookings.some(x => x.roomId === r.id && x.status === 'confirmed' && !x.checkedOut && (x.kind === 'dayuse' ? x.checkIn === baseDate : (x.checkIn <= baseDate && baseDate < x.checkOut)))).length;
    // 잔여 0실 → '마감', 1실 → '마감 임박', 2실 → '주의' (board-meta.js 한 곳)
    const st = BoardMeta && BoardMeta.remainStatus ? BoardMeta.remainStatus(tRem, tRooms.length, { kind: 'chip' }) : null;
    const cls = st && st.label ? 'chip ' + st.tone : 'chip';
    const warn = st && st.label ? ' · ' + st.label : '';
    return `<span class="${cls}" title="${t.name} 잔여 (대실 포함)">${t.name} ${tRem}/${tRooms.length}실${warn}</span>`;
  }).join('');
  $('#typeRemain').innerHTML = typeChips;
}

// ---- 호실 카드판 (3층·5층) --------------------------------------------------
const FLOORS = [['3층', ['301', '302', '303', '305', '306', '307', '308', '309']], ['5층', ['501', '502', '503', '505', '506', '507', '508', '509']]];

// ---- 선택 날짜 채널별 유입 건수 (호실 카드판 머리) ----------------------------
// 날짜 칸을 옮길 때마다 그 날 예약을 채널별로 세어 1건 이상인 채널만 보여 준다.
// 0건 채널은 아예 숨긴다 (태경님 2026-12-12).
function boardChannelCounts(day) {
  const d = day || baseDate || todayStr;
  const counts = {};
  for (const b of bookings) {
    if (!b || b.status !== 'confirmed' || !b.channel) continue;
    const on = b.kind === 'dayuse' ? b.checkIn === d : (b.checkIn <= d && d < b.checkOut);
    if (!on) continue;
    counts[b.channel] = (counts[b.channel] || 0) + 1;
  }
  return counts;
}
function channelOrderIndex(id) {
  const i = CHANNEL_ORDER.indexOf(id);
  return i >= 0 ? i : CHANNEL_ORDER.length + 1;
}
function renderBoardChannelCounts() {
  const wrap = $('#boardChannelCounts');
  if (!wrap) return;
  const counts = boardChannelCounts(baseDate);
  const ids = Object.keys(counts)
    .filter(id => counts[id] > 0)
    .sort((a, b) => (counts[b] - counts[a]) || (channelOrderIndex(a) - channelOrderIndex(b)) || String(a).localeCompare(String(b)));
  wrap.innerHTML = ids.map(id => `<span class="bcc" style="--ch:${chBrand(id)}" title="${escHtml(chName(id))} ${counts[id]}건"><i class="bcc-dot"></i>${escHtml(chFull(id))} <b>${counts[id]}</b></span>`).join('');
  wrap.hidden = !ids.length;
}

// 예약 한 건 = 카드 한 장(칸). 대실 칸과 숙박 칸이 따로 서서 각각 다른 방으로 끌어 옮길 수 있다.
//  - 대실 칸: '대실' 배지 · 대실 채널 · 대실 시간 · 대실 손님 이름만
//  - 숙박 칸: '디럭스-연박(2박)' 같은 상품 배지 · 숙박 채널 · 숙박 손님 이름만 (+연장 바)
//  - 호실 번호는 칸마다 붙인다 — 2단(대실+숙박)에서 위·아래 칸 모두 자기 호실 번호를 보여 준다
//    (태경님 2026-12-12: 처음엔 묶음 첫 칸에만 붙였는데, 아래 칸에도 번호가 보여야 함)
function occupiedCellHtml(p) {
  const b = p.booking, room = p.room;
  const isDay = b.kind === 'dayuse' || b.stayType === '대실';
  const type = BoardMeta ? BoardMeta.typeLabel(b, room) : null;
  const typeTag = type ? `<span class="rc-type t-${type.kind}" title="${escHtml(type.title)}">${escHtml(type.label)}</span>` : '';
  const dayTime = (isDay && BoardMeta && BoardMeta.dayHoursText) ? BoardMeta.dayHoursText(b) : '';
  // 칸 배경 색 — 연장(노랑) 최우선 > 대실(연한 파랑) > 연박 2박 이상(연한 연두) > 1박(기본)
  const tone = RoomCard && RoomCard.cellTone ? RoomCard.cellTone(b) : ((b.extension && b.extension.minutes) ? 'ext' : (isDay ? 'dayuse' : 'single'));
  // 현금·카드 예약은 이름 옆에 결제 금액 — 금액 없음/이름에 이미 금액이면 amountText가 빈 값(room-card.js)
  const label = RoomCard
    ? RoomCard.guestNameWithAmount(b, guestDisplay)
    : { name: guestDisplay(b.guestName) || b.calendarTitle || '', amountText: '' };
  const name = escHtml(label.name);
  // 조기 퇴실([퇴실]) 카드 — 흐리게(opacity .46) + 작은 '퇴실' 배지. 끌어서 옮기지 않는다(이미 나간 손님).
  const out = !!p.checkedOut;
  const outTime = out && b.checkedOutAt ? String(b.checkedOutAt).slice(11, 16) : '';
  // 체크아웃 연장 줄(태경님 2026-12-13) — 어제(퇴실일) 연장 건을 연장 끝 시각까지 맨 위에 남긴다.
  //   화면 표시 전용: 끌어 옮기지 않고(배정·판매에 끼지 않는다) [퇴실]만 바로 누를 수 있다.
  const carry = !!p.carryOver;
  const carryEnd = (carry && p.extEndText) ? p.extEndText : '';
  const cls = ['room-card', 'occupied', 'draggable-card', 'droptarget',
    isDay ? 'dayuse' : '', p.move ? 'move' : '', p.extText ? 'extended' : '',
    tone === 'long' ? 'tone-long' : '', p.moved ? 'just-moved' : '', out ? 'checked-out' : '',
    carry ? 'carry-over' : ''].filter(Boolean).join(' ');
  const tipParts = [`${room.number}호`, chName(b.channel), guestDisplay(b.guestName)];
  if (type) tipParts.push(type.title);
  if (dayTime) tipParts.push('대실 ' + dayTime);
  if (p.extText) tipParts.push(p.extText);
  if (carry) tipParts.push('퇴실일 연장 · ' + (carryEnd ? carryEnd + '까지 ' : '') + '남아 있음(화면 표시 전용)');
  if (out) tipParts.push('퇴실' + (outTime ? ' ' + outTime : ''));
  if (p.move) tipParts.push('방 이동 필요');
  const tip = escHtml(tipParts.filter(Boolean).join(' · '));
  // 체크아웃 연장 줄의 [퇴실] — 누르면 바로 checkedOut(연장 줄이 사라진다).
  const outBtn = carry
    ? `<button type="button" class="rc-out-btn" data-checkout-btn="${escHtml(b.id)}" title="지금 퇴실 처리 — 연장 줄이 바로 사라집니다">퇴실</button>`
    : '';
  // 첫 줄 구성 — 호실 번호는 절대 배지에 가리지 않는다(태경님 2026-12-13 지적).
  //   연장 카드는 좁은 칸(폰 4열 ≈ 83px)에 번호·[연장]·[퇴실]·채널을 한 줄에 다 넣을 수 없어
  //   번호가 배지 밑으로 깔렸다. 연장 카드는 번호 + [연장] + [퇴실]만 두고
  //   채널·상품 타입은 title(툴팁)에 남긴다 — 채널 색은 왼쪽 막대(border-left)로 그대로 보인다.
  const headHtml = `<span class="rc-head">${p.showRoomNo ? `<span class="rc-no">${room.number}</span>` : ''}${carry ? '' : typeTag}</span>`;
  const chHtml = carry ? '' : `<span class="rc-ch ${chBadgeClass(b.channel)}" title="${escHtml(chName(b.channel))}">${escHtml(chFull(b.channel))}</span>`;
  const carryTagHtml = carry ? '<span class="rc-carry-tag" title="퇴실일 연장 — 연장 끝 시각까지만 보입니다">연장</span>' : '';
  return `<div class="${cls}" style="--ch:${chColor(b.channel)}" title="${tip}" draggable="${(out || carry) ? 'false' : 'true'}" data-booking-id="${escHtml(b.id)}" data-room="${room.id}" data-date="${p.date}">
      <div class="rc-top">${headHtml}${carryTagHtml}${outBtn}${chHtml}</div>
      <div class="rc-line"><span class="rc-name">${name}</span>${label.amountText ? `<span class="rc-amt">${escHtml(label.amountText)}</span>` : ''}${dayTime ? `<span class="rc-time">${escHtml(dayTime)}</span>` : ''}${out ? `<span class="rc-tag out" title="조기 퇴실${outTime ? ' · ' + escHtml(outTime) : ''}">퇴실</span>` : ''}${p.move ? '<span class="rc-tag move">이동</span>' : ''}</div>
      ${p.extText ? `<div class="rc-ext${p.extPaid ? ' paid' : ''}">${escHtml(p.extText)}</div>` : ''}
    </div>`;
}

// ---- 대실 줄 방 칸 (태경님 2026-12-16) --------------------------------------
// 대실과 **같은 색**(연한 파랑) 블록으로 그리되 중앙에 '대실 줄 방'을 크게 쓴다.
//  · 숙박이 있는 방이면 숙박 칸과 함께 위·아래 2단으로 쌓인다(칸 하나 = 카드 한 장).
//  · 이 칸은 예약이 아니라 '방 표시'다 — 끌어 옮길 수 없다(draggable=false, data-booking-id 없음).
//  · 대실이 실제로 들어가거나 숙박 채로 영업일이 지나면 서버가 지우고, 다음 화면부터 안 보인다.
function queueCellHtml(p) {
  const room = p.room;
  const label = (RoomPress && RoomPress.LABEL) ? RoomPress.LABEL : '대실 줄 방';
  const tip = `${room.number}호 — ${label} (새 대실·미배정 대실이 이 방으로 먼저 배정됩니다. 대실이 들어가면 표시가 사라집니다.)`;
  return `<div class="room-card queue-room" title="${escHtml(tip)}" draggable="false" data-room="${room.id}" data-date="${p.date || baseDate}" data-queue-room="1">
      <div class="rc-top"><span class="rc-head"><span class="rc-no">${room.number}</span></span><span class="rc-qtag">대실</span></div>
      <div class="rc-queue-title">${escHtml(label)}</div>
    </div>`;
}

function renderBoard() {
  const tf = $('#typeFilter') ? $('#typeFilter').value : '';
  let html = '';
  for (const [floorName, nums] of FLOORS) {
    const floorRooms = nums.map(n => rooms.find(r => r.number === n)).filter(Boolean)
      .filter(r => !tf || !r.typeId || r.typeId === tf);
    if (!floorRooms.length) continue;
    const floorOcc = floorRooms.filter(r => bookings.some(b => b.roomId === r.id && occupiesOn(b, baseDate))).length;
    html += `<div class="floor"><div class="floor-head"><b>${floorName}</b><span>투숙 ${floorOcc} · 빈 방 ${floorRooms.length - floorOcc}</span></div><div class="board">`;
    for (const r of floorRooms) {
      // 오늘 예약(배정·판매 계산에 쓰는 진짜 예약) + 퇴실일 연장 줄(화면 표시 전용).
      //   연장 줄은 여기 카드에만 얹히고 occupiesOn·잔여 호실·배정 계산에는 들어가지 않는다.
      const own = bookingsOn(baseDate, r.id);
      const carry = carryOverOn(baseDate, r.id);
      const hits = carry.length ? own.concat(carry) : own;
      // 대실 줄 방(태경님 2026-12-16) — 영업일 '오늘'을 보고 있을 때만 그린다.
      //   숙박이 있어도 지우지 않는다: 숙박 칸 + '대실 줄 방' 칸으로 2단(추가 조건).
      const queueEntry = RoomPress
        ? RoomPress.queueOn(dayuseQueue, { roomId: r.id, date: baseDate, today: todayStr })
        : dayuseQueue.find(e => e.roomId === r.id) || null;
      const queueOn = (baseDate === todayStr) ? queueEntry : null;
      if (hits.length || queueOn) {
        // 개별 칸 구성·방 이동 판정은 room-card.js 한 곳에서만(브라우저·테스트 공통).
        // 계약: 숙박이 있으면 아래 칸=숙박 손님, 위 칸=대실(들). 숙박+대실은 경고 없음.
        //   퇴실일 연장 줄은 늘 맨 위(노란 카드), 그 아래 오늘 예약이 선다.
        const card = RoomCard
          ? RoomCard.buildCard({ room: r, hits, formatName: guestDisplay, date: baseDate, queue: queueOn ? { title: queueOn.title } : null })
          : null;
        const cells = (card && card.cells && card.cells.length)
          ? card.cells
          : hits.map(b => ({
            booking: b, bookingId: b.id,
            isDayuse: b.kind === 'dayuse' || b.stayType === '대실',
            extension: (b.kind === 'dayuse' ? null : (b.extension || null)),
            carryOver: b.carryOver === true,
          }));
        const move = card ? card.move : (hits.length > 1 || bookingHasMove(hits[0]));
        // 대실 칸과 숙박 칸이 위아래로 서는 묶음 — 칸이 둘 이상이면 2단(반틈씩 균형),
        // 3단 이상이면 multi-tier(칸 수만큼 세로로 쌓인다). 각 칸은 따로 끌리고 따로 빠진다.
        const tierCls = cells.length > 2 ? ' multi-tier two-tier' : (cells.length > 1 ? ' two-tier' : '');
        // 연장 줄만 있는 방 = 아직 오늘 예약이 없는 방 → 미배정 손님을 이 방에 배정할 수 있다
        const carryOnly = cells.length > 0 && cells.every(c => c.carryOver);
        // 대실 줄 방 칸만 있는 방도 '오늘 예약 없는 방'이다 — 미배정 배정 대상.
        const queueOnly = cells.length > 0 && cells.every(c => c.carryOver || c.queueRoom);
        html += `<div class="room-group droptarget${tierCls}${carryOnly ? ' carry-only' : ''}${queueOnly ? ' queue-only' : ''}" data-room="${r.id}" data-date="${baseDate}" data-tiers="${cells.length}">`;
        cells.forEach((cell, i) => {
          if (cell.queueRoom) { html += queueCellHtml({ room: r, title: cell.title || (queueOn && queueOn.title) || '대실 줄 방' }); return; }
          const ext = cell.extension || null;
          html += occupiedCellHtml({
            booking: cell.booking,
            room: r,
            date: baseDate,
            showRoomNo: true, // 위(대실)·아래(숙박) 칸이 각자 자기 호실 번호를 보여 준다 (태경님 2026-12-12)
            move: !!(move && !cell.isDayuse && !cell.checkedOut && !cell.carryOver),
            // 조기 퇴실 카드는 흐리게(아래칸) — 새 숙박이 위칸에 선다(태경님 2026-12-12)
            checkedOut: !!cell.checkedOut,
            // 퇴실일 연장 줄 — 화면 표시 전용(끌기·이동 불가, [퇴실]만)
            carryOver: !!cell.carryOver,
            extEndText: cell.carryOver && CheckoutExt ? CheckoutExt.extensionEndText(cell.booking) : '',
            extText: (ext && BoardMeta) ? BoardMeta.extensionText(ext) : '',
            extPaid: !!(ext && ext.payment === 'paid'),
            moved: justMovedIds.includes(cell.booking.id),
          });
        });
        html += '</div>';
      } else {
        html += `<div class="room-card free droptarget" data-room="${r.id}" data-date="${baseDate}" title="${r.number}호 빈 방 (여기로 끌어다 놓으세요)"><span class="rc-no">${r.number}</span><span class="rc-empty">빈 방</span></div>`;
      }
    }
    html += '</div></div>';
  }
  $('#roomBoard').innerHTML = html;
  justMovedIds = [];
  $('#roomBoard').classList.toggle('assigning', !!selectedUnassignedId);
  $('#roomBoard').classList.toggle('extend-mode', !!selectedExtend && !isActionChip(selectedExtend));
  $('#roomBoard').classList.toggle('vacate-mode', selectedExtend === 'vacate');
  $('#roomBoard').classList.toggle('checkout-mode', selectedExtend === 'checkout');
  const occAll = rooms.filter(r => bookings.some(b => b.roomId === r.id && occupiesOn(b, baseDate))).length;
  const bs = $('#boardSub');
  if (bs) bs.textContent = `${baseDate.slice(5, 7)}/${baseDate.slice(8)} (${weekdayOf(baseDate)})${baseDate === todayStr ? ' · 오늘' : ''} · 빈 방 ${rooms.length - occAll}`;
  renderBoardChannelCounts();
  // 퇴실일 연장 줄 서명 — 다음 분에 이 값이 달라지면(연장 끝 시각 도달·연장 취소·퇴실)
  // 화면을 다시 그린다(checkCheckoutExtensions). 매분 렌더를 피하려고 기준만 잡아 둔다.
  carryOverSig = (CheckoutExt && todayStr)
    ? CheckoutExt.signature(bookings, { date: todayStr, now: new Date() })
    : null;
  // 드롭 대상 = 방 하나(빈 방 카드 · 예약 칸 · 칸 묶음). 대실 칸을 끌면 대실만,
  // 숙박 칸을 끌면 숙박만 움직인다 — 놓을 곳은 늘 '그 방'이고, 같은 종류의 예약이
  // 있는 방이면 두 예약을 맞바꾼다(판정: dropStateFor / handleDropOn).
  document.querySelectorAll('#roomBoard .droptarget').forEach(cell => {
    cell.ondragover = e => {
      e.preventDefault();
      e.stopPropagation();
      setDropHover(cell); // 손가락·마우스가 올라간 방 하나만 더 진하게
      const st = applyDropHints(cell); // ok=금색, swap=파랑, chain=1박 이동 후 배정, no=빨강
      if (e.dataTransfer) e.dataTransfer.dropEffect = (st === 'ok' || st === 'chain' || st === 'swap' || st === 'ext') ? 'move' : 'none';
    };
    // 셀 → 그 안의 자식(호실 번호·손님 이름)로 마우스가 옮겨가면 dragleave가
    // 먼저 뜨면서 하이라이트가 꺼졌다. 자식으로 간 것뿐이면 유지한다.
    cell.ondragleave = e => {
      if (e.relatedTarget && cell.contains(e.relatedTarget)) return;
      setDropHover(null);
      applyDropHints(cell, { preview: true }); // 벗어난 칸은 후보 점선으로 되돌린다
    };
    cell.ondrop = e => {
      e.preventDefault();
      e.stopPropagation();
      clearDropHighlight();
      const payload = e.dataTransfer.getData('text/plain') || '';
      const i = payload.indexOf(':');
      const kind = i > 0 ? payload.slice(0, i) : 'u';
      const id = i > 0 ? payload.slice(i + 1) : payload;
      if (id) handleDropOn(cell, kind, id);
    };
    // 터치: 연장 칩을 누른 뒤 투숙 칸·빈 방을 눌러 적용 / 미배정 손님을 누른 뒤 빈 방을 눌러 배정
    cell.onclick = (e) => {
      if (e && e.stopPropagation) e.stopPropagation(); // 칸 클릭이 방 묶음 클릭으로 번지지 않게
      if (Date.now() < suppressClickUntil) return;
      const free = cell.classList.contains('free');
      // 퇴실일 연장 줄만 서 있는 방은 오늘 예약이 없는 '빈 방' — 미배정 손님을 배정할 수 있다
      // (연장 줄은 화면 표시 전용이라 방을 잡고 있지 않다).
      const freeLike = free || cell.classList.contains('carry-only') || cell.classList.contains('queue-only');
      if (selectedExtend) {
        // 퇴실은 숙박 칸에도 대실 칸에도 놓을 수 있다 — 누를 때마다 퇴실 ↔ 퇴실 취소
        if (selectedExtend === 'checkout') {
          const target = extTargetOn(cell, cell.dataset.room || null);
          if (!target) return showAssignMsg('퇴실은 투숙 중인 예약에만 할 수 있어요.', true);
          return toggleCheckout(target.id);
        }
        // 연장은 숙박 칸에만, 입실 취소는 대실 칸에도 놓을 수 있다
        if (cell.classList.contains('dayuse') && selectedExtend !== 'vacate') return;
        handleDropOn(cell, 'ext', selectedExtend === 'cancel' || selectedExtend === 'vacate' ? selectedExtend : String(selectedExtend));
        return;
      }
      if (!freeLike) return;
      if (!selectedUnassignedId) {
        // 태경님 2026-12-16: 빈 방을 톡 누르면 팝업 — ① 미배정 예약 배정 ② 대실 줄 방 지정/해제.
        openRoomMenu(cell.dataset.room);
        return;
      }
      assignRoom(selectedUnassignedId, cell.dataset.room);
    };
    // 1초 이상 꾹 누르기(롱프레스) — 이미 손님이 있는 방도 '대실 줄 방' 지정/해제 팝업.
    //   터치는 touch-dnd 경로(onTouchEnd)가, 마우스는 여기(pointerdown)가 맡는다.
    bindRoomLongPress(cell);
  });
  // 예약 칸: 각 칸이 자기 data-booking-id로 끌린다(대실·숙박이 같이 움직이지 않는다)
  document.querySelectorAll('#roomBoard .room-card[draggable="true"]').forEach(card => {
    card.ondragstart = e => {
      if (ignoreNativeDrag(e)) return; // 터치는 touch-dnd.js가 전담(반투명 방지)
      const id = card.dataset.bookingId;
      e.dataTransfer.setData('text/plain', 'b:' + id);
      e.dataTransfer.effectAllowed = 'move';
      card.classList.add('dragging');
      dragPayload = { kind: 'b', id };
      setUnassignTargetActive(!!bookedRoomId(id)); // 미배정 칸이 드롭 가능함을 알린다
      paintDropHints(); // 드래그 시작 즉시 — 이동·맞바꾸기·1박 밀어내기 후보 방에 점선
    };
    card.ondragend = () => { card.classList.remove('dragging'); endDragSession(); };
  });
  initTouchDnD();
  // 퇴실일 연장 줄의 [퇴실] — 누르는 즉시 checkedOut 처리(연장 줄이 사라지고, 오늘 예약 줄은 그대로).
  //   카드·방 묶음의 탭(연장·배정 선택)으로 번지지 않게 stopPropagation.
  document.querySelectorAll('#roomBoard [data-checkout-btn]').forEach(btn => {
    btn.onclick = (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      if (e && e.preventDefault) e.preventDefault();
      const id = btn.dataset.checkoutBtn;
      if (id) toggleCheckout(id);
    };
  });
}

// ---- 대실 줄 방 팝업 (태경님 2026-12-16) --------------------------------------
//  · 빈 방 **톡** 누르기 → 팝업: ① 이 방에 미배정 예약 배정 ② 대실 줄 방 지정/해제
//  · 이미 손님이 있는 방 **1초 이상 꾹** 누르기 → 팝업: 대실 줄 방 지정/해제
//    (짧은 탭은 예약 수정·상세 등 기존 동작 그대로 — 1초를 채워야 뜼다)
//  · 터치·마우스 모두. 브라우저 기본 컨텍스트 메뉴·글자 선택은 막는다.
const ROOM_PRESS_MS = (RoomPress && RoomPress.LONG_PRESS_MS) || 1000;
const ROOM_PRESS_SLOP = (RoomPress && RoomPress.MOVE_SLOP_PX) || 10;
let roomMenuRoomId = null;
let roomPressTimer = 0;
let roomPressEl = null;
let roomPressStart = null;
function clearRoomPress() {
  if (roomPressTimer) { clearTimeout(roomPressTimer); roomPressTimer = 0; }
  if (roomPressEl && roomPressEl.classList) roomPressEl.classList.remove('press-arming');
  roomPressEl = null;
  roomPressStart = null;
}
// 마우스(포인터) 롱프레스 — 누른 채 1초가 지나면 팝업. 10px 이상 움직이면 취소.
function bindRoomLongPress(el) {
  if (!el || !el.addEventListener) return;
  el.addEventListener('pointerdown', (e) => {
    if (!e || e.button !== 0) return;
    const pt = e.pointerType || 'mouse';
    if (pt !== 'mouse') return;                 // 터치·펜은 touch-dnd 경로(onTouchEnd)가 맡는다
    if (e.target && e.target.closest && e.target.closest('button,a,select,input,textarea')) return;
    clearRoomPress();
    roomPressEl = el;
    roomPressStart = { x: e.clientX, y: e.clientY, at: Date.now() };
    el.classList.add('press-arming');
    roomPressTimer = setTimeout(() => {
      roomPressTimer = 0;
      if (!roomPressEl || !roomPressStart) return;
      const heldMs = Date.now() - roomPressStart.at;
      const ok = RoomPress ? RoomPress.isLongPress({ heldMs, movedPx: 0 }) : heldMs >= ROOM_PRESS_MS;
      const roomId = roomPressEl.dataset ? roomPressEl.dataset.room : null;
      clearRoomPress();
      if (!ok || !roomId) return;
      suppressClickUntil = Date.now() + 700;
      vibrate(HAPTIC.arm);
      openRoomMenu(roomId);
    }, ROOM_PRESS_MS);
  });
  el.addEventListener('pointermove', (e) => {
    if (!roomPressTimer || !roomPressStart) return;
    if (Math.hypot(e.clientX - roomPressStart.x, e.clientY - roomPressStart.y) >= ROOM_PRESS_SLOP) clearRoomPress();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => el.addEventListener(ev, clearRoomPress));
  // 브라우저 기본 컨텍스트 메뉴·글자 선택 방지(안드로이드 크롬·WebView)
  el.addEventListener('contextmenu', (e) => { if (e && e.preventDefault) e.preventDefault(); });
}

function openRoomMenu(roomId) {
  const modal = $('#roomMenuModal');
  const room = rooms.find(r => r.id === roomId);
  if (!modal || !room) return;
  roomMenuRoomId = roomId;
  renderRoomMenu();
  modal.style.display = 'flex';
}
function closeRoomMenu() {
  const modal = $('#roomMenuModal');
  if (modal) modal.style.display = 'none';
  roomMenuRoomId = null;
}
function renderRoomMenu() {
  const room = rooms.find(r => r.id === roomMenuRoomId);
  const body = $('#roomMenuBody'), title = $('#roomMenuTitle');
  if (!room || !body) { closeRoomMenu(); return; }
  const day = baseDate || todayStr;
  const q = dayuseQueue.find(e => e && e.roomId === room.id) || null;
  const items = bookingsOn(day, room.id);
  const free = items.length === 0;
  const list = free ? unassignedOn(day) : [];
  if (title) title.textContent = `${room.number}호`;
  let html = '';
  html += `<p class="hint">${escapeHtml(String(day))} 기준${free ? ' · 빈 방' : ' · 예약 ' + items.length + '건'}</p>`;
  if (free) {
    html += '<div class="rm-sec"><b>① 미배정 예약을 이 방에 배정</b>';
    html += list.length
      ? `<div class="rm-list">${list.map(u => `<button type="button" class="rm-item" data-assign="${escapeHtml(u.id)}"><span class="rm-item-name">${escapeHtml(u.guestName || u.title || u.id)}</span><span class="rm-item-sub">${escapeHtml((u.kind === 'dayuse' ? '대실 ' : '숙박 ') + (u.checkIn || '') + (dayuseTimeLabel(u) ? ' · ' + dayuseTimeLabel(u) : ''))}</span></button>`).join('')}</div>`
      : '<p class="hint">이 날짜에 미배정 예약이 없습니다.</p>';
    html += '</div>';
  }
  const menu = RoomPress ? RoomPress.menuItems({ free, on: !!q, hasUnassigned: list.length > 0 }) : [{ id: 'queue', label: q ? '대실 줄 방 해제' : '대실 줄 방으로 지정', active: !!q }];
  for (const it of menu) {
    if (it.id !== 'queue') continue;
    html += '<div class="rm-sec"><b>② 대실 줄 방</b>';
    html += `<button type="button" id="roomQueueBtn" class="btn-gold rm-queue-btn${it.active ? ' on' : ''}"${it.disabled ? ' disabled' : ''}>${escapeHtml(it.label)}</button>`;
    if (it.hint) html += `<p class="hint">${escapeHtml(it.hint)}</p>`;
    html += '</div>';
  }
  html += '<p class="hint">대실이 들어가면 표시가 사라집니다. 숙박이 배정된 채로 영업일(오전 11시)이 지나면 정리되고, 비어 있으면 하루가 지나도 유지됩니다.</p>';
  body.innerHTML = html;
  body.querySelectorAll('[data-assign]').forEach(btn => {
    btn.onclick = async (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      const id = btn.dataset.assign;
      closeRoomMenu();
      await assignRoom(id, room.id, free ? {} : { stack: true });
    };
  });
  const qBtn = $('#roomQueueBtn');
  if (qBtn) qBtn.onclick = async (e) => {
    if (e && e.stopPropagation) e.stopPropagation();
    await toggleDayuseQueue(room.id, !q);
  };
}
// 대실 줄 방 지정/해제 — 서버가 규칙대로 대실을 배정하고 캘린더 일정도 맞춘다.
async function toggleDayuseQueue(roomId, on) {
  const room = rooms.find(r => r.id === roomId);
  const label = room ? room.number + '호' : roomId;
  try {
    const r = await api('/api/rooms/' + encodeURIComponent(roomId) + '/dayuse-queue', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: !!on }),
    });
    closeRoomMenu();
    const moves = Array.isArray(r.assignments) ? r.assignments : [];
    const moved = moves.length ? ` · 대실 ${moves.map(m => (m.guestName || m.bookingId) + '→' + (m.roomNumber || m.toRoomId)).join(', ')} 배정` : '';
    showAssignMsg((r.note || `${label} 대실 줄 방 ${on ? '지정' : '해제'}`) + moved, false);
    await loadAll();
  } catch (err) {
    showAssignMsg('대실 줄 방 저장 실패: ' + (err && err.message ? err.message : err), true);
  }
}

// ---- 주간 달력 월 표시 긴 바 ------------------------------------------------
// 날짜 칸 바로 위에 화면에 보이는 주(날짜)의 달을 크게 보여 준다.
// 좌우로 넘기면 12월 → 12월·1월처럼 자연스럽게 바뀐다.
let weekDates = [];
// 접이식 월간 달력 상태 — updateMonthBar가 읽으므로 여기서 먼저 선언한다.
// (var: 스크립트 초기화 중 renderWeekly가 먼저 돌아도 TDZ 없이 '접힘'으로 읽힌다)
var monthCalOpen = false;   // 격자가 펼쳐져 있나(기본은 접힘)
var monthCalMonth = null;   // 격자가 보여 주는 달 'YYYY-MM'
// '2026-12' → '2026년 12월'
function monthTitle(month) {
  const s = String(month || '');
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7));
  return (y && m) ? `${y}년 ${m}월` : '—';
}
function monthOfDay(day) { return String(day || '').slice(0, 7); }
// '2026-12' 에 n달을 더한다(1월 → 12월 넘김 처리)
function monthAdd(month, n) {
  const y = Number(String(month).slice(0, 4)), m = Number(String(month).slice(5, 7));
  if (!y || !m) return monthOfDay(baseDate || todayStr || todayLocal());
  const d = new Date(y, (m - 1) + Number(n || 0), 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
// '12.08' — 월 바 오른쪽 주간 범위 표기
function mdDot(day) {
  const s = String(day || '');
  return s.length >= 10 ? `${Number(s.slice(5, 7))}.${s.slice(8)}` : '';
}
// 월 바: '2026년 12월 (12.08 ~ 12.14)' — 범위는 가운데 놓인 날짜 기준 7일,
// 스크롤하면 하루씩 따라 움직인다.
function updateMonthBar() {
  const bar = $('#calMonthBar'), cal = $('#calendar');
  if (!bar || !cal) return;
  const b = bar.querySelector('b');
  const range = $('#calWeekRange');
  bar.classList.toggle('mc-open', monthCalOpen);
  // 월간 달력이 펼쳐져 있으면 바에는 그 달을 크게 쓴다(격자와 같은 달을 가리키게).
  if (monthCalOpen) {
    const label = monthTitle(monthCalMonth || monthOfDay(baseDate || todayStr));
    if (b) b.textContent = label; else bar.textContent = label;
    bar.classList.remove('multi');
    if (range) range.textContent = '';
    bar.title = '월간 달력 접기';
    return;
  }
  const center = dayAtStripCenter() || baseDate;
  const cr = cal.getBoundingClientRect();
  const visible = [];
  cal.querySelectorAll('.wday').forEach(c => {
    const r = c.getBoundingClientRect();
    if (r.right > cr.left + 2 && r.left < cr.right - 2) visible.push(c.dataset.day);
  });
  const dates = center ? dateList(addDays(center, -3), 7) : (visible.length ? visible : weekDates);
  const text = (BoardMeta && BoardMeta.monthBarText) ? BoardMeta.monthBarText(dates) : '';
  const label = text || '—';
  if (b) b.textContent = label; else bar.textContent = label;
  bar.classList.toggle('multi', label.includes('·'));
  const rangeText = center ? `(${mdDot(addDays(center, -3))} ~ ${mdDot(addDays(center, 3))})` : '';
  if (range) range.textContent = rangeText;
  bar.title = label === '—' ? '달력 월' : `주간 범위: ${rangeText || label}`;
}

// ---- 접이식 월간 달력 (태경님 2026-12-14) -----------------------------------
// "해밀에 예약관리창 주간달력 위에 접은 상태로 월간달력도 넣어두자.
//  월간달력에서 해당일을 누르면 아래 주간달력에서 그 주차의 그날짜로 가게 해줘"
//  - 기본은 접힘: 월 바 한 줄(📅 2026년 12월 ▾)만 보여 주간 달력 높이를 가리지 않는다.
//  - 펽치면 일~토 격자 + ◀ ▶ 달 이동. 오늘(노란 선) · 지금 보고 있는 날짜(노란 칸) ·
//    그 날짜가 가운데 오는 7일(연한 칸)을 서로 다르게 보여 준다.
//  - 날짜를 누르면 아래 주간 달력이 그 날짜를 가운데 두는 주로 즉시 이동하고 격자는 다시 접힌다.
//    (달을 몇 번씩 넘겨도 보이게 주간 달력 범위는 ensureCalRange가 따라 늘린다.)
function monthDayCount(day) {
  return bookings.filter(b => b.status === 'confirmed' && occupiesOn(b, day)).length;
}
// 그 날짜에 걸리는 미배정 건수 — 주간 달력·월간 달력·미배정 목록이 같은 판정(unassigned-filter.js)을 쓴다.
// 1건 이상인 날은 주간 날짜 옆·월간 격자에 빨간 동그라미를 찍는다(태경님 2026-12-14).
function unassignedCountOn(day) {
  if (!day) return 0;
  if (!UnassignedFilter) return unassigned.length;
  return UnassignedFilter.onDate(unassigned, day).length;
}
function renderMonthCal() {
  const grid = $('#monthCalGrid'), title = $('#monthCalTitle');
  if (!grid) return;
  const today = todayStr || todayLocal();
  const sel = baseDate || today;
  if (!/^\d{4}-\d{2}$/.test(String(monthCalMonth || ''))) monthCalMonth = monthOfDay(sel);
  const [yy, mm] = monthCalMonth.split('-').map(Number);
  if (title) title.textContent = monthTitle(monthCalMonth);
  const firstWd = new Date(yy, mm - 1, 1).getDay();
  const lastDay = new Date(yy, mm, 0).getDate();
  const weekFrom = addDays(sel, -3), weekTo = addDays(sel, 3);
  const cells = [];
  for (let i = 0; i < firstWd; i++) cells.push('<span class="mc-day blank" aria-hidden="true"></span>');
  for (let d = 1; d <= lastDay; d++) {
    const day = `${monthCalMonth}-${String(d).padStart(2, '0')}`;
    const wd = new Date(yy, mm - 1, d).getDay();
    const cnt = monthDayCount(day);
    const unc = unassignedCountOn(day);
    const cls = ['mc-day'];
    if (wd === 0) cls.push('wd0');
    if (wd === 6) cls.push('wd6');
    if (day >= weekFrom && day <= weekTo) cls.push('inweek');
    if (day === today) cls.push('today');
    if (day === sel) cls.push('sel');
    // 미배정 있는 날은 빨간 동그라미 — 예약 없는 날과도, 오늘·선택일·이번 주간 색과도 겹치지 않게
    // 날짜 숫자 테두리(빨간 원) + 우상단 빨간 점으로 표시한다.
    if (unc > 0) cls.push('un');
    const unText = unc > 0 ? ` · 미배정 ${unc}건` : '';
    const label = `${mm}월 ${d}일 ${weekdayOf(day)}요일${cnt ? ` · 예약 ${cnt}건` : ' · 예약 없음'}${unText} — 주간 달력에서 이 날짜 보기`;
    cells.push(`<button type="button" class="${cls.join(' ')}" data-day="${day}" aria-label="${escHtml(label)}" title="${escHtml(label)}"${day === sel ? ' aria-current="date"' : ''}><span class="mc-num">${d}</span>${unc > 0 ? `<span class="mc-un" aria-hidden="true">${unc}</span>` : ''}<span class="mc-cnt${cnt ? '' : ' empty'}">${cnt || 0}</span></button>`);
  }
  // 마지막 주를 7칸으로 채워 줄 높이를 일정하게 — 빈 칸은 눌리지 않는다
  while (cells.length % 7) cells.push('<span class="mc-day blank" aria-hidden="true"></span>');
  grid.innerHTML = cells.join('');
  grid.querySelectorAll('button.mc-day').forEach(btn => { btn.onclick = () => pickMonthDay(btn.dataset.day); });
}
function setMonthCalOpen(on) {
  monthCalOpen = !!on;
  const bar = $('#calMonthBar'), panel = $('#monthCalPanel');
  if (panel) panel.hidden = !monthCalOpen;
  if (bar) {
    bar.setAttribute('aria-expanded', String(monthCalOpen));
    bar.title = monthCalOpen ? '월간 달력 접기' : '월간 달력 펼치기 — 눌러서 한 달 보기';
  }
  // 펽칠 때는 지금 보고 있는 날짜(없으면 오늘)의 달부터 — 주간 달력과 눈이 같은 달을 본다
  if (monthCalOpen) {
    monthCalMonth = monthOfDay(baseDate || todayStr || todayLocal());
    renderMonthCal();
  }
  updateMonthBar();
  if (monthCalOpen && panel && panel.scrollIntoView) {
    setTimeout(() => panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 30);
  }
}
// 월간 달력에서 날짜를 누름 — 아래 주간 달력이 그 날짜를 가운데 두는 주로 이동한다.
function pickMonthDay(day) {
  if (!day) return;
  scrollSelecting = true;                       // 스트립 스크롤 감시가 다시 기준일을 바꾸지 않게
  try { setBaseDate(day); } finally { scrollSelecting = false; }
  // 먼 달에서 건너오면 스트립이 좌우로 늘어난다(extendCalendar). 부드러운 이동 중에 늘어나면
  // 목표 좌표가 어긋나 엉뚱한 날이 선택되므로, 월간달력에서는 한 번에 재운다(좌표가 정확).
  centerSelectedDay();
  setMonthCalOpen(false);
  updateMonthBar();
  // 격자가 접혀 화면이 줄어도 주간 달력이 보이게 — 필요한 만큼만 굴린다
  const cal = $('#calendar');
  if (cal && cal.scrollIntoView) setTimeout(() => { try { cal.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) { /* 무시 */ } }, 40);
}
$('#calMonthBar').onclick = () => setMonthCalOpen(!monthCalOpen);
$('#monthCalPrev').onclick = (e) => { e.stopPropagation(); monthCalMonth = monthAdd(monthCalMonth || monthOfDay(baseDate), -1); renderMonthCal(); updateMonthBar(); };
$('#monthCalNext').onclick = (e) => { e.stopPropagation(); monthCalMonth = monthAdd(monthCalMonth || monthOfDay(baseDate), 1); renderMonthCal(); updateMonthBar(); };
$('#monthCalThis').onclick = (e) => {
  e.stopPropagation();
  monthCalMonth = monthOfDay(todayStr || todayLocal());
  renderMonthCal(); updateMonthBar();
};

let monthBarRaf = 0;
let calSnapTimer = 0;
// 좌우 끝에 닿으면 4주씩 더 그려 붙인다 — 끝이 없으니 1월·2월·3월이든 계속 넘겨 볼 수 있다.
let calExtending = false;
function extendCalendar(side) {
  const cal = $('#calendar');
  if (!cal || calExtending) return;
  const today = todayStr || ymdStr(new Date());
  if (side === 'left') {
    if (calStart <= addDays(today, -CAL_MAX_PAST_DAYS)) return; // 왼쪽은 1년 전에서 멈춘다
  }
  calExtending = true;
  const beforeWidth = cal.scrollWidth, beforeLeft = cal.scrollLeft;
  if (side === 'left') calStart = addDays(calStart, -CAL_EXTEND_DAYS);
  else calEnd = addDays(calEnd, CAL_EXTEND_DAYS);
  renderWeekly({ keepScroll: true });
  // 왼쪽에 붙였으면 보던 자리가 밀리지 않게 스크롤을 그만큼 오른쪽으로 옮긴다.
  cal.scrollLeft = side === 'left' ? beforeLeft + (cal.scrollWidth - beforeWidth) : beforeLeft;
  updateMonthBar();
  setTimeout(() => { calExtending = false; }, 120);
}
$('#calendar').addEventListener('scroll', () => {
  if (!monthBarRaf) {
    monthBarRaf = requestAnimationFrame(() => { monthBarRaf = 0; updateMonthBar(); });
  }
  // 스크롤이 멈추면 가운데 고정 프레임 안 날짜를 그 날로 선택한다(호실 카드판·오늘 일정 연동)
  if (calSnapTimer) clearTimeout(calSnapTimer);
  calSnapTimer = setTimeout(() => { calSnapTimer = 0; selectDayAtStripCenter(); }, 140);
  const cal = $('#calendar');
  if (!cal || calExtending) return;
  if (cal.scrollLeft + cal.clientWidth >= cal.scrollWidth - 260) extendCalendar('right');
  else if (cal.scrollLeft <= 90) extendCalendar('left');
}, { passive: true });

// ---- 실행취소 · 캘린더 반영 대기 · 큰글씨 모드 ------------------------------
let undoCount = 0, calendarDelayed = 0;
function renderBoardActions(info) {
  if (info) {
    if (typeof info.undoCount === 'number') undoCount = info.undoCount;
    if (typeof info.calendarWritesDelayed === 'number') calendarDelayed = info.calendarWritesDelayed;
  }
  const btn = $('#undoBtn');
  if (btn) {
    btn.disabled = undoCount <= 0;
    btn.innerHTML = undoCount > 0 ? `↶ 실행취소 <b>${undoCount}</b>` : '↶ 실행취소';
    btn.title = undoCount > 0 ? `직전 배정·이동·맞바꾸기 ${undoCount}건까지 차례로 되돌릴 수 있어요` : '되돌릴 변경이 없습니다';
  }
  const badge = $('#calPendingBadge');
  if (badge) {
    badge.hidden = calendarDelayed <= 0;
    badge.textContent = `⏳ 캘린더 반영 대기 ${calendarDelayed}건`;
    badge.title = `대기 ${calendarDelayed}건은 30분 백업이 마무리합니다(실패한 반영을 재시도).`;
  }
}
async function refreshUndoState() {
  try {
    const r = await api('/api/bookings/undo');
    undoCount = r.count || 0;
    calendarDelayed = r.calendarDelayed || 0;
    renderBoardActions();
  } catch (_) { /* 예전 서버면 무시 */ }
}
async function doUndo() {
  if (undoCount <= 0) return;
  const btn = $('#undoBtn');
  if (btn) btn.disabled = true;
  try {
    const r = await api('/api/bookings/undo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const c = r.calendar || {};
    let extra = '';
    if (c.cancelled && c.cancelled.length) extra = ` · 캘린더 반영 대기 ${c.cancelled.length}건 취소(구글에 안 보냄)`;
    else if (c.reverts && c.reverts.length) extra = ` · 캘린더 원복 ${c.reverts.length}건 즉시 반영`;
    showAssignMsg(`실행취소: ${r.summary || '직전 변경을 되돌렸습니다.'}${extra}`);
    await loadAll();
  } catch (err) {
    showAssignMsg('실행취소 실패: ' + err.message, true);
    await refreshUndoState();
  }
}

// 큰글씨 모드 — 기기별 localStorage에 저장되어 새로고침해도 유지된다(다른 폰엔 영향 없음).
const LARGE_TEXT_KEY = 'stayops.largeText';
function applyLargeText(on) {
  document.body.classList.toggle('large-text-mode', !!on);
  const btn = $('#largeTextBtn');
  if (btn) {
    btn.setAttribute('aria-pressed', String(!!on));
    btn.classList.toggle('on', !!on);
    btn.title = on ? '큰글씨 끄기' : '글씨를 크게 보기';
  }
}
function initLargeText() {
  let on = false;
  try { on = localStorage.getItem(LARGE_TEXT_KEY) === '1'; } catch (_) { /* 저장소 막힘 */ }
  applyLargeText(on);
  const btn = $('#largeTextBtn');
  if (!btn) return;
  btn.onclick = () => {
    const next = !document.body.classList.contains('large-text-mode');
    try { localStorage.setItem(LARGE_TEXT_KEY, next ? '1' : '0'); } catch (_) { /* 저장소 막힘 */ }
    applyLargeText(next);
    vibrate(HAPTIC.tap);
  };
}

// 드롭한 방이 이 카드에 받을 수 있는지: 'ok' | 'swap' | 'no'
// (드래그 중에 미리 빨간 표시를 하려면 놓기 전에 같은 판정이 필요하다)
function bookedRoomId(bookingId) {
  const b = bookings.find(x => x.id === bookingId);
  return b ? b.roomId : null;
}
function isDayBooking(b) {
  return !!b && (b.kind === 'dayuse' || b.stayType === '대실');
}
// 그 방·그 날짜에 걸리는 예약 (취소 제외) — 드롭 판정과 연장 대상 찾기에 같이 쓴다
function roomBookingsOn(roomId) {
  return bookingsOn(baseDate, roomId).filter(x => x.status !== 'cancelled');
}
// 그 방에서 아직 '방을 차지하고 있는' 예약 — 조기 퇴실(checkedOut) 카드는 빼고 센다.
//   퇴실한 방은 빈 방처럼 새 숙박을 받는다(흐린 카드는 아래칸에 남는다, 태경님 2026-12-12).
function activeRoomBookingsOn(roomId) {
  return roomBookingsOn(roomId).filter(x => !x.checkedOut);
}
function roomStayOn(roomId) {
  return activeRoomBookingsOn(roomId).find(x => !isDayBooking(x)) || null;
}
// 맞바꿀 짝 — 같은 종류(숙박↔숙박, 대실↔대실)만. 대실을 숙박과 맞바꾸지 않는다.
//   조기 퇴실한 카드는 맞바꾸기 상대로 고르지 않는다.
function swapPartnerFor(roomId, b) {
  const day = isDayBooking(b);
  return activeRoomBookingsOn(roomId).find(x => x.id !== b.id && isDayBooking(x) === day) || null;
}
// 연장·입실 취소 칩이 놓일 대상 예약 — 칸(카드)에 data-booking-id가 있으면 그 예약,
// 방 묶음에 놓았으면 그 방의 숙박(없으면 대실) 예약.
function extTargetOn(el, roomId) {
  const id = el && el.dataset ? (el.dataset.bookingId || '') : '';
  if (id) {
    const hit = bookings.find(x => x.id === id && x.status !== 'cancelled');
    if (hit) return hit;
  }
  const hits = roomBookingsOn(roomId);
  // 방 묶음에 놓았으면 아직 묵는 중인 숙박(없으면 숙박 → 대실 → 첫 예약)을 고른다.
  //   조기 퇴실 카드는 '아직 묵는 중'이 아니므로 뒤로 밀린다.
  return hits.find(x => !isDayBooking(x) && !x.checkedOut)
    || hits.find(x => !isDayBooking(x))
    || hits[0] || null;
}
function dropStateFor(el) {
  if (!dragPayload) return 'ok';
  // 미배정 칸(#unassignedCard)에 놓기 — 방에 배정된 손님 카드를 끌어다 놓으면
  // 그 방에서 빼서 미배정으로 되돌린다(입실 취소와 같은 동작 · 실행취소 가능).
  if (el && el.id === 'unassignedCard') {
    if (dragPayload.kind !== 'b') return 'no';
    const b = bookings.find(x => x.id === dragPayload.id);
    return (b && b.roomId) ? 'unassign' : 'no';
  }
  // 휴지통(#trashZone) — 미배정 예약 카드만 놓을 수 있다(태경님 2026-12-12).
  if (el && el.id === 'trashZone') {
    if (dragPayload.kind !== 'u') return 'no';
    return unassigned.some(x => x.id === dragPayload.id) ? 'trash' : 'no';
  }
  const roomId = el.dataset.room || null;
  if (!roomId) return 'no';
  const free = el.classList.contains('free');
  // 입실 취소: 그 방·그 칸에 예약이 있으면 어디든 놓을 수 있다(대실 칸 포함)
  if (dragPayload.kind === 'ext' && String(dragPayload.id) === 'vacate') return extTargetOn(el, roomId) ? 'ext' : 'no';
  // 퇴실: 아직 묵는 중인 예약이 있는 방·칸에 놓을 수 있다(이미 퇴실한 칸에 다시 놓으면 퇴실 취소)
  if (dragPayload.kind === 'ext' && String(dragPayload.id) === 'checkout') return extTargetOn(el, roomId) ? 'ext' : 'no';
  // 연장: 숙박이 있는 방에만 놓을 수 있다(대실 칸·빈 방은 'no')
  if (dragPayload.kind === 'ext') return (!free && roomStayOn(roomId)) ? 'ext' : 'no';
  const room = rooms.find(r => r.id === roomId);
  if (dragPayload.kind === 'u') {
    const u = unassigned.find(x => x.id === dragPayload.id);
    if (!u) return 'no';
    // 객실 타입 제약은 그대로 — 미니룸에 디럭스는 겹쳐 넣을 수도 없다.
    if (!room || !typeFits(u.typeId, room.typeId)) return 'no';
    // 그 방에 아직 묵는 중인(퇴실 아님) 예약이 있으면 맞바꾸지 않고 겹쳐 쌓는다(2단·3단, 태경님 2026-12-12).
    //   조기 퇴실로 흐려진 카드만 있는 방은 빈 방처럼 'ok' — 새 숙박이 위칸에 선다.
    if (activeRoomBookingsOn(room.id).length) return 'stack';
    if (freeRoomsFor(u).some(r => r.id === room.id)) return 'ok';
    // 그 기간에 겨치는 예약이 전부 1박이면 서버가 501~508로 옮겨 주고 연박을 넣는다
    if (chainable(u, room.id)) return 'chain';
    return 'no';
  }
  const b = bookings.find(x => x.id === dragPayload.id);
  if (!b) return 'no';
  if (!room) return 'no';
  if (b.roomId === roomId) return 'no'; // 제자리
  if (!typeFits(b.typeId, room.typeId)) return 'no';
  if (swapPartnerFor(roomId, b)) return 'swap'; // 같은 종류의 예약이 있으면 두 방 맞바꾸기
  const clash = bookings.some(x => x.id !== b.id && x.status === 'confirmed' && !x.checkedOut && x.roomId === room.id && x.checkIn < b.checkOut && b.checkIn < x.checkOut);
  if (!clash) return 'ok';
  // 겹치는 예약이 모두 1박이면 서버가 그 1박들을 위층 방으로 밀어 주고 이 예약을 넣는다
  // (미배정 카드와 같은 판정 — moveBooking도 chainable이면 옮긴다).
  return chainable(b, roomId) ? 'chain' : 'no';
}
// 실제로 놓았을 때 — 대실은 대실만, 숙박은 숙박만 그 방으로 간다.
function handleDropOn(el, kind, id) {
  if (!el || !id) return;
  // 휴지통에 놓기 — 미배정 예약을 지운다(확인 창을 거친다).
  if (el.id === 'trashZone') {
    if (kind !== 'u') return showAssignMsg('미배정 예약만 휴지통으로 지울 수 있어요.', true);
    return openTrashConfirm(id);
  }
  // 미배정 칸에 놓기 — 그 예약을 방에서 빼서 미배정으로 되돌린다(입실 취소와 같은 API)
  if (el.id === 'unassignedCard') {
    if (kind !== 'b') return showAssignMsg('방에 배정된 손님 카드를 끌어다 놓으면 미배정으로 뺄 수 있어요.', true);
    const target = bookings.find(x => x.id === id);
    if (!target) return showAssignMsg('미배정으로 뺄 예약을 찾을 수 없어요.', true);
    if (!target.roomId) return showAssignMsg('이미 미배정인 예약이에요.', true);
    return unassignBooking(id);
  }
  const roomId = el.dataset.room || null;
  if (!roomId) return;
  if (kind === 'ext') {
    if (id === 'checkout') {
      const target = extTargetOn(el, roomId);
      if (!target) return showAssignMsg('퇴실은 투숙 중인 예약에만 할 수 있어요.', true);
      return toggleCheckout(target.id);
    }
    if (id === 'vacate') {
      const target = extTargetOn(el, roomId);
      if (!target) return showAssignMsg('입실 취소는 투숙 중인 예약에만 놓을 수 있어요.', true);
      return unassignBooking(target.id);
    }
    const stay = roomStayOn(roomId);
    if (!stay) return showAssignMsg('연장은 투숙 중인 호실 카드에만 놓을 수 있어요.', true);
    return applyExtension(stay.id, id);
  }
  if (kind === 'u') {
    // 아직 묵는 중인 예약이 없는 방(빈 방·퇴실 카드만 있는 방)이면 일반 배정,
    // 이미 손님이 있는 방이면 그 방에 겹쳐 쌓는다(2단·3단)
    if (el.classList.contains('free') || !activeRoomBookingsOn(roomId).length) return assignRoom(id, roomId);
    const room = rooms.find(r => r.id === roomId);
    const u = unassigned.find(x => x.id === id);
    if (!u) return showAssignMsg('배정할 미배정 예약을 찾을 수 없어요.', true);
    if (!room || !typeFits(u.typeId, room.typeId)) return showAssignMsg('미니 방은 작아서 디럭스 예약을 넣을 수 없어요.', true);
    return assignRoom(id, roomId, { stack: true });
  }
  const b = bookings.find(x => x.id === id);
  if (!b || b.roomId === roomId) return;
  const partner = swapPartnerFor(roomId, b);
  if (partner) return swapRooms(id, partner.id);
  return moveBooking(id, roomId);
}
function applyDropHints(el, opts) {
  const st = dropStateFor(el);
  // 미배정 칸은 '미배정으로 빼기' 하나만 본다 — 빨강(불가) 표시는 달지 않는다.
  if (el && el.id === 'unassignedCard') {
    el.classList.toggle('drop-unassign', st === 'unassign');
    return st;
  }
  // 휴지통도 '지우기' 하나만 본다.
  if (el && el.id === 'trashZone') {
    el.classList.toggle('drop-trash', st === 'trash');
    return st;
  }
  // 드래그 시작 직후 전 판을 미리 칠할 때(preview)는 '불가' 빨강을 칠하지 않는다 —
  // 방 16칸이 온통 빨개지면 정작 놓을 수 있는 방이 안 보인다.
  const preview = !!(opts && opts.preview);
  // 입실 취소 칩은 같은 'ext' 판정을 쓰지만 색·라벨을 빨간색으로 달리 보여 준다
  const vacating = st === 'ext' && dragPayload && String(dragPayload.id) === 'vacate';
  // 퇴실 칩도 같은 'ext' 판정을 쓴다 — 회색 라벨로 따로 보여 준다.
  const checkingOut = st === 'ext' && dragPayload && String(dragPayload.id) === 'checkout';
  el.classList.toggle('drop-ok', st === 'ok');
  el.classList.toggle('drop-swap', st === 'swap');
  el.classList.toggle('drop-chain', st === 'chain');
  el.classList.toggle('drop-no', !preview && st === 'no');
  el.classList.toggle('drop-stack', st === 'stack');
  el.classList.toggle('drop-ext', st === 'ext' && !vacating && !checkingOut);
  el.classList.toggle('drop-vacate', vacating);
  el.classList.toggle('drop-checkout', checkingOut);
  return st;
}
// 드래그가 시작되는 **즉시** — 놓을 수 있는 모든 방(빈 방 · 맞바꾸기 · 1박 밀어내기)에
// 점선 테두리를 미리 칠해 둔다. 예전에는 손가락이 올라간 방 하나만 색이 바뀌어서,
// 어디에 놓을 수 있는지 드래그를 시작해도 알 수 없었다(태경님 2026-12-12).
function paintDropHints() {
  if (!dragPayload) return;
  document.querySelectorAll('#roomBoard .droptarget').forEach(cell => applyDropHints(cell, { preview: true }));
  const un = $('#unassignedCard');
  if (un) applyDropHints(un); // 호실 카드를 끌면 미배정 칸도 '여기로 빼기' 후보
  // 미배정 카드를 끌면 휴지통이 "여기로 놓을 수 있어요" 점선으로 깨어난다.
  const trash = $('#trashZone');
  if (trash) trash.classList.toggle('can-drop', dragPayload.kind === 'u');
}
// 손가락(또는 마우스)이 지금 올라간 방 하나만 더 진하게 — 후보 점선은 그대로 둔다.
function setDropHover(el) {
  document.querySelectorAll('#roomBoard .droptarget.drop-hover').forEach(c => { if (c !== el) c.classList.remove('drop-hover'); });
  const un = $('#unassignedCard');
  if (un && un !== el) un.classList.remove('drop-hover');
  if (el && el.classList) el.classList.add('drop-hover');
}
function endDragSession() {
  stopEdgeScroll(); // 마우스 드래그가 끝났으면 오토스크롤도 즉시 정지
  dragPayload = null;
  setUnassignTargetActive(false);
  clearDropHighlight();
}

// 호실 카드를 끌고 있는 동안 미배정 칸을 "여기에 놓을 수 있어요"로 살짝 깨워 둔다.
// (칸 위에 올라가면 applyDropHints가 'drop-unassign'으로 더 진하게 보여 준다)
function setUnassignTargetActive(on) {
  const el = $('#unassignedCard');
  if (el) el.classList.toggle('can-unassign', !!on);
}

// 미배정 칸(#unassignedCard)도 드롭 대상 — 방에 배정된 손님 카드를 여기로 끌어다 놓으면
// 그 방에서 빼서 미배정으로 되돌린다(POST /api/bookings/:id/unassign-room · 입실 취소와 같다).
// 카드는 index.html에 정적으로 있어 한 번만 붙인다. 터치는 endTouchDrag가 같은 handleDropOn으로 보낸다.
function initUnassignedDropTarget() {
  const el = $('#unassignedCard');
  if (!el || el.dataset.dropBound === '1') return;
  el.dataset.dropBound = '1';
  el.ondragover = e => {
    if (dropStateFor(el) !== 'unassign') { el.classList.remove('drop-unassign'); return; }
    e.preventDefault();
    e.stopPropagation();
    applyDropHints(el);
    setDropHover(el);
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  };
  el.ondragleave = e => {
    if (e.relatedTarget && el.contains(e.relatedTarget)) return;
    el.classList.remove('drop-unassign');
    setDropHover(null);
  };
  el.ondrop = e => {
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove('drop-unassign');
    clearDropHighlight();
    const payload = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || '';
    const i = payload.indexOf(':');
    const kind = i > 0 ? payload.slice(0, i) : 'b';
    const id = i > 0 ? payload.slice(i + 1) : payload;
    if (id) handleDropOn(el, kind, id);
  };
}

// 이미 배정된 예약 두 건의 호실을 맞바꾼다(301 ↔ 302).
// ---- 미배정 휴지통 (태경님 2026-12-12) --------------------------------------
// 미배정 칸 바로 아래 휴지통(#trashZone)에 미배정 예약 카드를 끌어다 놓으면 지운다.
//  - 지우기 전에 확인 창을 띄운다(어떤 예약인지 · 구글 캘린더 일정도 함께 지워진다는 안내).
//  - 서버 DELETE /api/bookings/:id — 화정·미배정 예약만 지우고, StayOps 기록은
//    status='cancelled' · deleted=true로 남겨 캘린더 동기화가 되살리지 못하게 한다.
//    연결된 구글 캘린더 일정도 함께 지운다(웨훅 없으면 30분 백업이 마무리).
let pendingTrash = null; // { id, label }
let trashDeleting = false;
function trashLabel(u) {
  return guestDisplay(u && u.guestName) || (u && (u.title || u.id)) || '미배정 예약';
}
function trashWhenText(u) {
  const f = d => (d ? String(d).slice(5, 7) + '/' + String(d).slice(8, 10) : '');
  if (!u || !u.checkIn) return '날짜 미정';
  const out = u.checkOut && u.checkOut !== u.checkIn ? '–' + f(u.checkOut) : '';
  return f(u.checkIn) + out;
}
function openTrashConfirm(id) {
  const u = unassigned.find(x => x.id === id);
  if (!u) return showAssignMsg('삭제할 미배정 예약을 찾을 수 없어요.', true);
  pendingTrash = { id, label: trashLabel(u) };
  const isDay = u.kind === 'dayuse' || u.stayType === '대실';
  const typeName = isDay ? '대실' : (u.typeId ? ((types.find(t => t.id === u.typeId) || {}).name || u.typeId) : '숙박');
  const txt = $('#trashModalText');
  if (txt) txt.textContent = `${pendingTrash.label} · ${chName(u.channel)} · ${typeName} · ${trashWhenText(u)} — 이 미배정 예약을 지울까요? StayOps 기록과 연결된 구글 캘린더 일정이 함께 지워지고, 되돌릴 수 없어요.`;
  const msg = $('#trashMsg'); if (msg) msg.textContent = '';
  const modal = $('#trashModal'); if (modal) modal.style.display = 'flex';
}
function closeTrashConfirm() {
  pendingTrash = null;
  trashDeleting = false;
  const btn = $('#trashConfirmBtn'); if (btn) btn.disabled = false;
  const modal = $('#trashModal'); if (modal) modal.style.display = 'none';
  const msg = $('#trashMsg'); if (msg) msg.textContent = '';
}
async function deleteUnassignedBooking(id) {
  if (trashDeleting) return;
  trashDeleting = true;
  const btn = $('#trashConfirmBtn'); if (btn) btn.disabled = true;
  const u = unassigned.find(x => x.id === id);
  const label = u ? trashLabel(u) : id;
  // 0초 즉시 반영: 확인 창을 닫고 미배정 카드를 바로 치운다. 실패하면 스냅샷으로 되돌린다.
  const snap = beginOptimistic();
  closeTrashConfirm();
  unassigned = unassigned.filter(x => x.id !== id);
  if (selectedUnassignedId === id) selectedUnassignedId = null;
  paintBoardInstant();
  let r = null;
  try {
    r = await api('/api/bookings/' + encodeURIComponent(id), { method: 'DELETE' });
  } catch (err) {
    rollbackOptimistic(snap);
    trashDeleting = false;
    if (btn) btn.disabled = false;
    showAssignMsg('삭제 실패: ' + err.message, true);
    return;
  }
  const cal = (r && r.calendarUpdate) || {};
  const calNote = cal.status === 'sent' ? ' · 구글 캘린더 일정도 지웠어요'
    : cal.status === 'pending' ? ' · 캘린더 일정은 30분 백업이 지웁니다'
      : '';
  showAssignMsg(`삭제: ${label} (미배정 예약)${calNote}`);
  await loadAll();
}
// 휴지통도 드롭 대상 — 미배정 카드를 여기로 끌어다 놓으면 확인 창을 띄운다.
// (터치는 endTouchDrag가 같은 handleDropOn으로 보낸다.)
function initTrashZone() {
  const el = $('#trashZone');
  if (el && el.dataset.dropBound !== '1') {
    el.dataset.dropBound = '1';
    el.ondragover = e => {
      if (dropStateFor(el) !== 'trash') { el.classList.remove('drop-trash'); return; }
      e.preventDefault();
      e.stopPropagation();
      applyDropHints(el);
      setDropHover(el);
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    };
    el.ondragleave = e => {
      if (e.relatedTarget && el.contains(e.relatedTarget)) return;
      el.classList.remove('drop-trash', 'drop-hover');
    };
    el.ondrop = e => {
      e.preventDefault();
      e.stopPropagation();
      el.classList.remove('drop-trash', 'drop-hover');
      clearDropHighlight();
      const payload = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || '';
      const i = payload.indexOf(':');
      const kind = i > 0 ? payload.slice(0, i) : 'u';
      const id = i > 0 ? payload.slice(i + 1) : payload;
      if (id) handleDropOn(el, kind, id);
    };
  }
  const modal = $('#trashModal');
  if (modal) modal.onclick = (e) => { if (e.target.id === 'trashModal') closeTrashConfirm(); };
  if ($('#trashCancelBtn')) $('#trashCancelBtn').onclick = closeTrashConfirm;
  if ($('#trashConfirmBtn')) $('#trashConfirmBtn').onclick = () => { if (pendingTrash) deleteUnassignedBooking(pendingTrash.id); };
}

async function swapRooms(idA, idB) {
  const a = bookings.find(x => x.id === idA);
  const b = bookings.find(x => x.id === idB);
  if (!a || !b) return;
  if (a.roomId === b.roomId) return showAssignMsg('같은 호실끼리는 바꿀 수 없어요.', true);
  const roomA = a.roomId, roomB = b.roomId;
  // 0초 즉시 반영: 두 카드를 지금 자리에서 맞바꿔 그린다(호실이 둘 다 있어야 한다).
  const instant = !!(roomA && roomB);
  const snap = instant ? beginOptimistic() : null;
  if (instant) {
    bookings = bookings.map(x => (x.id === idA ? { ...x, roomId: roomB } : x.id === idB ? { ...x, roomId: roomA } : x));
    justMovedIds = [idA, idB];
    paintBoardInstant();
  }
  let r = null;
  try {
    r = await api('/api/bookings/swap-rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookingIdA: idA, bookingIdB: idB }) });
  } catch (err) {
    if (snap) rollbackOptimistic(snap);
    showAssignMsg('맞바꾸기 실패: ' + err.message, true);
    return;
  }
  const moved = (r && r.swapped ? r.swapped : []).map(s => roomNo(s.roomId)).join(' ↔ ');
  showAssignMsg(`맞바꿈: ${guestDisplay(a.guestName)} ↔ ${guestDisplay(b.guestName)}${moved ? ' (' + moved + ')' : ''}`);
  justMovedIds = [idA, idB];
  await loadAll();
}
// 이미 배정된 예약을 다른 빈 방으로 옮긴다(방 이동).
async function moveBooking(id, roomId) {
  const b = bookings.find(x => x.id === id);
  const room = rooms.find(r => r.id === roomId);
  if (!b || !room) return;
  if (b.roomId === roomId) return showAssignMsg(`${room.number}호에 이미 배정된 예약이에요.`, true);
  if (!typeFits(b.typeId, room.typeId)) return showAssignMsg('미니 방은 작아서 디럭스 예약을 옮길 수 없어요.', true);
  // 조기 퇴실(checkedOut)한 예약은 방을 차지하지 않는다 — 그 방으로는 막지 않고 옮긴다.
  //   (dropStateFor의 판정과 같은 기준. 여기만 checkedOut을 빼먹어서 퇴실 카드가 남은 방으로
  //    카드를 끌면 '이미 예약이 있어요'로 막혔다 — 2026-12-16 태경님 피드백.)
  const clash = bookings.some(x => x.id !== id && x.status === 'confirmed' && !x.checkedOut && x.roomId === roomId && x.checkIn < b.checkOut && b.checkIn < x.checkOut);
  if (clash && !chainable(b, roomId)) return showAssignMsg(`${room.number}호는 ${b.checkIn}~${b.checkOut}에 이미 예약이 있어요.`, true);
  // 0초 즉시 반영: 카드를 새 호실로 바로 옮겨 그린다. 연쇄 이동(clash)은 서버가 정하므로 기다린다.
  const instant = !clash;
  const snap = instant ? beginOptimistic() : null;
  if (instant) {
    bookings = bookings.map(x => (x.id === id ? { ...x, roomId } : x));
    justMovedIds = [id];
    paintBoardInstant();
  }
  let res = null;
  try {
    res = await api('/api/bookings/' + id + '/assign-room', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roomId }) });
  } catch (err) {
    if (snap) rollbackOptimistic(snap);
    showAssignMsg(err.message.includes('연박') ? err.message : '방 이동 실패: ' + err.message, true);
    return;
  }
  showAssignMsg(`방 이동: ${b.roomId ? roomNo(b.roomId) : '미배정'} → ${room.number}호 (${guestDisplay(b.guestName) || b.guestName})` + movedStayText(res));
  justMovedIds = [id];
  await loadAll();
}

function roomNo(id) { const r = rooms.find(x => x.id === id); return (r ? r.number : String(id).replace(/^R/, '')) + '호'; }
// ---- 공용 메모 (예약 목록 위) ------------------------------------------------
// state.json에 저장되므로 태경님·가족 폰 어디서 적어도 같이 보인다.
// 태경님 요청(2026-12-12): 그 날짜(영업일)에 적은 메모만 보이고, 내일로 넘어가면 사라진다.
//   단, 압정(📌)으로 고정한 메모는 날짜가 바뀌어도 맨 위에 계속 남는다.
// 화면은 메모를 **전부** 받아 두고(MemoView가 정한 규칙으로) 지금 보는 날짜치만 그린다 —
// 날짜를 누를 때마다 서버를 다시 부르지 않아도 바로 바뀌고, 고정 메모도 그대로 남는다.
function memoViewDate() {
  return baseDate || todayStr || (BusinessDay ? BusinessDay.businessToday() : todayLocal());
}
function memoWhen(iso) {
  return MemoView ? MemoView.whenText(iso) : '';
}
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function memoMsg(text, isErr) {
  const el = $('#memoMsg');
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || '';
  el.classList.toggle('err', !!isErr);
}
function renderMemos() {
  const wrap = $('#memoList'), cnt = $('#memoCount'), day = $('#memoDayLabel');
  if (!wrap) return;
  const vd = memoViewDate();
  const list = MemoView
    ? MemoView.viewList(memos, vd)
    : [...memos].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  if (day) day.textContent = MemoView ? MemoView.dayLabel(vd) : vd;
  if (cnt) cnt.textContent = list.length ? list.length + '건' : '0';
  if (!list.length) {
    wrap.innerHTML = '<li class="memo-empty">' + (MemoView ? MemoView.dayLabel(vd) : vd)
      + ' 메모가 없습니다. 위에 적고 [메모 추가]를 누르면 가족 모두의 폰에 같이 보여요. (📌로 고정한 메모는 날짜가 바뀌어도 계속 보입니다)</li>';
    return;
  }
  wrap.innerHTML = list.map(m => {
    const pinned = !!(MemoView ? MemoView.isPinned(m) : m.pinned === true);
    const badge = pinned && MemoView ? MemoView.dateBadge(m) : '';
    const pinTitle = pinned ? '고정 해제 — 이 메모의 날짜에만 보이게' : '맨 위에 고정 — 날짜가 바뀌어도 계속 보이게';
    return `<li class="memo-item${pinned ? ' pinned' : ''}" data-memo-id="${m.id}">
      <button type="button" class="memo-pin" data-memo-pin="${m.id}" aria-pressed="${pinned}" title="${pinTitle}" aria-label="${pinned ? '메모 고정 해제' : '메모 고정'}">📌</button>
      <div class="memo-top">${badge ? `<span class="memo-date" title="이 날짜에 적은 메모">${badge}</span>` : ''}<span class="memo-time">${memoWhen(m.at)}</span><button type="button" class="memo-del" data-memo-del="${m.id}" title="메모 삭제" aria-label="메모 삭제">✕</button></div>
      <div class="memo-text">${escapeHtml(m.text)}</div>
    </li>`;
  }).join('');
  wrap.querySelectorAll('[data-memo-del]').forEach(btn => { btn.onclick = () => deleteMemo(btn.dataset.memoDel); });
  wrap.querySelectorAll('[data-memo-pin]').forEach(btn => { btn.onclick = () => toggleMemoPin(btn.dataset.memoPin); });
}
async function reloadMemos() {
  try { memos = ((await api('/api/memos')).memos) || []; } catch (_) { /* 목록 유지 */ }
  renderMemos();
}
async function addMemo() {
  const input = $('#memoInput'), btn = $('#memoAddBtn');
  if (!input) return;
  const text = (input.value || '').trim();
  if (!text) { memoMsg('메모 내용을 적어 주세요.', true); input.focus(); return; }
  if (btn) btn.disabled = true;
  const date = memoViewDate();
  try {
    await api('/api/memos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, date }) });
    input.value = '';
    await reloadMemos();
    memoMsg(`${MemoView ? MemoView.dayLabel(date) : date} 메모로 저장했어요. 가족 폰에도 같이 보입니다.`);
  } catch (err) {
    memoMsg('메모 저장 실패: ' + err.message, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}
// 압정(📌) 고정/해제 — 서버(PATCH)에 저장되고 SSE로 다른 폰도 따라온다.
async function toggleMemoPin(id) {
  const m = memos.find(x => x.id === id);
  if (!m) return;
  const next = !(m.pinned === true);
  try {
    await api('/api/memos/' + encodeURIComponent(id), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned: next }),
    });
    await reloadMemos();
    memoMsg(next ? '📌 맨 위에 고정했어요 — 날짜가 바뀌어도 계속 보입니다.' : '고정을 풀었어요 — 이제 적은 날짜에만 보입니다.');
  } catch (err) {
    memoMsg('고정 변경 실패: ' + err.message, true);
  }
}
async function deleteMemo(id) {
  const m = memos.find(x => x.id === id);
  if (!m) return;
  try {
    await api('/api/memos/' + encodeURIComponent(id), { method: 'DELETE' });
    await reloadMemos();
    memoMsg('메모를 지웠어요.');
  } catch (err) {
    memoMsg('메모 삭제 실패: ' + err.message, true);
  }
}

function renderBookings() {
  const tb = document.querySelector('#bookingTable tbody');
  // 요금 칸: **실제로 확인된 금액만** 그린다 — 캘린더 유입 예약의 기본가(85,000·45,000·30,000)는
  // 금액이 아니므로 '—'로 둔다(태경님 2026-12-16: "이거 왜 다 85000원으로 나와?" · "싹 빼").
  // 수기로 넣은 금액은 '/박'을 붙이고(대실은 안 붙인다), 예약 문자에 적힌 금액은 그대로 쓴다.
  tb.innerHTML = bookings.map(b => {
    const money = (BookingPrice && BookingPrice.amountOf)
      ? BookingPrice.amountOf(b)
      : { amount: Number(b.pricePerNight) || 0, perNight: b.kind !== 'dayuse' };
    const priceTd = money.amount > 0 ? fmt(money.amount) + (money.perNight ? '/박' : '') : '—';
    return `<tr><td>${b.id}${bookingOverbooked(b) ? ' <b style="color:red">오버부킹</b>' : ''}${bookingHasMove(b) ? ' <b style="color:#e65100">방 이동</b>' : ''}</td><td>${b.roomId ? b.roomId.replace('R', '') + '호' : '미배정'}</td><td>${chName(b.channel)}</td><td>${guestDisplay(b.guestName)}${b.kind === 'dayuse' ? ' (대실' + (dayuseTimeLabel(b) ? ' ' + dayuseTimeLabel(b) : '') + ')' : ''}${b.transport === 'walk' ? ' 도보' : b.transport === 'car' ? ' 차량' : ''}</td><td>${b.checkIn} ~ ${b.checkOut}</td><td>${priceTd}</td><td>${b.status}${b.assignment === 'unassigned' ? ' · 미배정' : ''}${b.checkedOut ? ' · 퇴실' : ''}</td><td>${b.status === 'confirmed' ? `<button data-cancel="${b.id}">취소</button>` : ''}</td></tr>`;
  }).join('');
  tb.querySelectorAll('[data-cancel]').forEach(btn => btn.onclick = async () => { await api('/api/bookings/' + btn.dataset.cancel, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'cancelled' }) }); await loadAll(); });
}

// 기간 표시: 특정일은 '12/25 하루', 기간은 '12/24 ~ 12/25', 비우면 '상시'
function rulePeriodText(r) {
  const f = d => String(d).slice(5, 7) + '/' + String(d).slice(8, 10);
  if (!r.startDate && !r.endDate) return '상시';
  if (r.startDate && r.endDate) return r.startDate === r.endDate ? f(r.startDate) + ' 하루' : f(r.startDate) + ' ~ ' + f(r.endDate);
  if (r.startDate) return f(r.startDate) + '부터';
  return '~' + f(r.endDate) + '까지';
}
function setRulesMsg(text, isErr) {
  const el = $('#rulesMsg');
  if (!el) return;
  el.textContent = text || '';
  el.style.color = isErr ? '#b71c1c' : '#0d7a4b';
}
function renderRules() {
  const opts = { channelName: chName, fmtDate: d => String(d).slice(5, 7) + '/' + String(d).slice(8, 10) };
  // 행 HTML은 rules-view.js 한 곳에서만 만든다(테스트도 같은 파일을 쓴다).
  $('#rules').innerHTML = RulesView
    ? RulesView.rulesListHtml(rules, opts)
    : '<div class="summary">규칙을 그리지 못했습니다.</div>';
  document.querySelectorAll('[data-rule]').forEach(cb => cb.onchange = async () => {
    const r = rules.find(x => x.id === cb.dataset.rule);
    if (!r) return;
    try {
      await api('/api/pricing/rules', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...r, enabled: cb.checked }) });
      await loadAll();
      setRulesMsg(cb.checked ? `사용: ${r.name}` : `사용 안 함: ${r.name}`);
    } catch (err) {
      cb.checked = !cb.checked;
      setRulesMsg('변경 실패: ' + err.message, true);
    }
  });
  // 삭제 — 앱 WebView에서 window.confirm()이 그냥 false로 끝나 '눌러도 아무 일도
  // 없는' 문제가 있었다(태경님 #39241: 삭제가 안 되고 행만 남음). 그래서 브라우저
  // 확인창 대신 **버튼을 두 번 눌러 확인**하고, 첫 번째 누름에 행을 흐리게 표시한다.
  document.querySelectorAll('[data-del-rule]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.delRule;
      const r = (RulesView ? RulesView.findRule(rules, id) : rules.find(x => x.id === id));
      if (!r) { renderRules(); return; }
      if (btn.dataset.armed !== '1') {
        // 1단계: 이 행만 '정말 삭제?' 상태로 (다른 행은 풀어 둔다)
        document.querySelectorAll('[data-del-rule]').forEach(b => {
          if (b === btn) return;
          delete b.dataset.armed;
          b.classList.remove('armed');
          b.textContent = '삭제';
        });
        btn.dataset.armed = '1';
        btn.classList.add('armed');
        btn.textContent = '정말 삭제?';
        setRulesMsg(`‘${r.name}’을(를) 지우려면 [정말 삭제?]를 한 번 더 눌러 주세요.`);
        // 4초 동안 다시 누르지 않으면 원래대로
        clearTimeout(btn._armTimer);
        btn._armTimer = setTimeout(() => {
          if (!btn.isConnected) return;
          delete btn.dataset.armed; btn.classList.remove('armed'); btn.textContent = '삭제';
        }, 4000);
        return;
      }
      // 2단계: 목록에서 즉시 빼고(반투명 잔여물 없음) 서버 state.json에서도 지운다
      clearTimeout(btn._armTimer);
      const before = rules;
      rules = RulesView ? RulesView.removeRuleById(rules, id) : rules.filter(x => x.id !== id);
      renderRules();
      setRulesMsg(`삭제 중: ${r.name}…`);
      btn.disabled = true;
      try {
        await api('/api/pricing/rules/' + encodeURIComponent(id), { method: 'DELETE' });
        rules = await api('/api/pricing/rules');
        renderRules();
        setRulesMsg(`삭제됨: ${r.name}`);
      } catch (err) {
        // 서버에서 못 지웠으면 원래 목록으로 되돌리고 이유를 보여 준다
        rules = before;
        renderRules();
        setRulesMsg('삭제 실패: ' + err.message, true);
      }
    };
  });
  // 규칙 종류가 '경쟁사 만실 인상'이면 경쟁 숙소 고르기 칸을 지금 목록으로 채운다.
  syncRuleFormMode();
}

// ---- 경쟁가 대시보드 ---------------------------------------------------------
// 서버(lib/competitors.js)가 여기어때에서 실제로 받아 온 값만 내려 준다.
//  · 확인되지 않은 가격은 null → '—'. 0원이나 지어낸 값으로 채우지 않는다.
//  · 거리는 서버가 계산한 m 단위(해밀스테이 좌표 ↔ 여기어때 숙소 좌표).
//  · 탭(평일/금·토 주말/당일)으로 같은 10곳을 다른 날짜 가격으로 본다.
let compMode = 'weekday';
let compSummaryData = null; // /api/competitors/summary (통계·수집 시각·우리 매물 가격)
let compSchedule = null;   // /api/status competitorSchedule (매일 17:00 자동 수집 스케줄)
// 막대·표·통계 계산은 competitors-view.js 한 곳에서만 (Node 테스트도 같은 파일을 쓴다)
const CompView = (typeof window !== 'undefined' && window.StayOpsCompetitors) || null;
const COMP_MODES = CompView ? CompView.MODES : ['weekday', 'weekend', 'sameDay'];
const COMP_MODE_LABEL = CompView ? CompView.MODE_LABEL : { weekday: '평일', weekend: '금·토 주말', sameDay: '당일' };

function compPrice(c, key) {
  const v = c && c.prices ? c.prices[key] : null;
  return typeof v === 'number' && v > 0 ? v : null;
}
// 우리 가격: 여기어때에 올라간 해밀스테이 매물 가격 → 없으면 디럭스 기본가.
function compOurPrice(mode) {
  const base = types.find(t => t.id === 'DLX')?.basePrice;
  if (CompView) return CompView.ourPrice(compSummaryData && compSummaryData.ourListing, mode, base);
  const live = compSummaryData && compSummaryData.ourListing ? compSummaryData.ourListing.prices[mode] : null;
  return typeof live === 'number' && live > 0 ? live : (typeof base === 'number' ? base : 0);
}
function compStat(mode) {
  const s = compSummaryData && compSummaryData.stats ? compSummaryData.stats[mode] : null;
  return s || { count: 0, min: null, max: null, avg: null, recommended: null };
}
function fmtDist(c) {
  if (CompView) return CompView.distanceText(c);
  return typeof c.distanceKm === 'number' ? c.distanceKm + 'km' : '—';
}
function compShortName(name) {
  return CompView ? CompView.shortName(name) : String(name || '');
}
function fmtCollectedAt(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  const dayKey = (x) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  // 오늘·어제는 말로 — '오늘 17:00' (태경 님 2026-12-12: 마지막 수집 시간이 한눈에)
  if (dayKey(d) === dayKey(new Date())) return `오늘 ${hm}`;
  if (dayKey(d) === dayKey(new Date(Date.now() - 86400000))) return `어제 ${hm}`;
  return `${d.getMonth() + 1}.${p(d.getDate())} ${hm}`;
}
// 서버가 알려 준 자동 수집 스케줄(/api/status competitorSchedule) — '오늘 17:00'처럼 짧게
function fmtNextAutoRun(s) {
  if (!s || !s.nextRunAt) return '';
  return fmtCollectedAt(s.nextRunAt);
}function renderCompMeta() {
  const el = $('#compMeta');
  if (!el) return;
  const m = compSummaryData && compSummaryData.meta;
  if (!m || !m.dates) {
    el.innerHTML = comps.length
      ? `저장된 경쟁 숙소 ${comps.length}곳을 보여 주고 있습니다. [지금 가격 새로고침]을 누르면 여기어때에서 최신 가격을 다시 받아 옵니다.`
      : '아직 수집된 경쟁 숙소가 없습니다. [지금 가격 새로고침]을 누르면 여기어때에서 실제 가격을 받아 옵니다.';
    return;
  }
  const parts = [
    `여기어때 실시간 수집 · <b>마지막 수집: ${fmtCollectedAt(m.collectedAt) || '—'}</b>`,
    `평일 ${m.dates.weekday} · 금 ${m.dates.friday} · 토 ${m.dates.saturday} · 당일 ${m.dates.sameDay}`,
    `반경 ${compSummaryData.radiusKm}km 경쟁 ${compSummaryData.inRadiusCount}곳`,
  ];
  // 하루 4회(11:00·16:00·19:00·22:00 KST) 자동 수집 — 서버 /api/status competitorSchedule.
  // 다음 실행이 오늘이면 '오늘 22:00'처럼 짧게 쓴다.
  const nextAuto = fmtNextAutoRun(compSchedule);
  const timesText = (compSchedule && (compSchedule.timesText || (compSchedule.scheduleTimes || []).join('·'))) || '';
  if (timesText) {
    const perDay = (compSchedule && compSchedule.runsPerDay) || timesText.split('·').filter(Boolean).length;
    const autoBase = `하루 ${perDay}회 자동 수집 ${escHtml(timesText)}`;
    parts.push(nextAuto ? `${autoBase} (다음 ${nextAuto})` : autoBase);
  }
  const ours = compSummaryData.ourListing;
  if (ours && ours.listingName) parts.push(`우리 매물 ‘${escHtml(ours.listingName)}’ (여기어때)`);
  if (m.lastError) parts.push(`<span style="color:#c62828">마지막 새로고침 실패: ${escHtml(m.lastError)}</span>`);
  el.innerHTML = parts.join(' · ');
}
function renderComps() {
  if (!$('#compChart')) return;
  const mode = COMP_MODES.includes(compMode) ? compMode : 'weekday';
  const money = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? fmt(v) : '—');
  const ourListing = compSummaryData && compSummaryData.ourListing;
  const basePrice = types.find(t => t.id === 'DLX')?.basePrice;
  const ours = compOurPrice(mode);
  const stats = compStat(mode);
  const opts = { mode, ourListing, fallbackPrice: basePrice };

  // 탭 상태
  document.querySelectorAll('#compTabs .comp-tab').forEach(b => {
    const on = b.dataset.mode === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });

  // 통계 카드 (최저·평균·최고·추천가)
  const statsEl = $('#compStats');
  if (statsEl) {
    const cards = CompView ? CompView.statCards(stats) : [
      { label: '최저', value: stats.min }, { label: '평균', value: stats.avg },
      { label: '최고', value: stats.max }, { label: '추천가', value: stats.recommended, highlight: true },
    ];
    statsEl.innerHTML = cards.map(c => `<div class="comp-stat${c.highlight ? ' hi' : ''}"><b>${c.label}</b><span>${money(c.value)}</span></div>`).join('');
  }

  // 표 — 수집한 경쟁 숙소 전부. 거리·세 날짜 가격·오늘 현황 배지·우리와 차이(활성 탭)
  const tbody = $('#compTable tbody');
  if (tbody) {
    const rows = CompView ? CompView.tableModel(comps, opts) : [];
    // 당일 칸: 만실이면 '만실'(가격 대신), 아니면 가격 + 'N실 남음' 배지
    const todayCell = (r) => {
      const badge = r.todayBadge;
      if (badge && badge.kind === 'soldout') return `<span class="comp-badge comp-badge-out">${badge.text}</span>`;
      const tag = badge ? ` <span class="comp-badge comp-badge-remain">${escHtml(badge.text)}</span>` : '';
      return money(r.sameDay) + tag;
    };
    tbody.innerHTML = rows.map(r => `<tr class="${r.outOfRadius ? 'comp-out-row' : ''}">`
      + `<td><b>${escHtml(r.name)}</b>${r.outOfRadius ? '<span class="comp-out">반경 밖</span>' : ''}${r.sub ? `<div class="comp-src">${escHtml(r.sub)}</div>` : ''}</td>`
      + `<td>${r.distance}</td>`
      + `<td>${money(r.weekday)}</td>`
      + `<td>${money(r.weekend)}</td>`
      + `<td class="${r.todaySoldOut ? 'comp-today-out' : ''}">${todayCell(r)}</td>`
      + `<td class="${r.diff > 0 ? 'comp-up' : (r.diff < 0 ? 'comp-down' : '')}">${r.diff == null ? '—' : (r.diff > 0 ? '+' : '') + fmt(r.diff)}</td>`
      + '</tr>').join('') || '<tr><td colspan="6">수집된 경쟁 숙소가 없습니다. [지금 가격 새로고침]을 눌러 주세요.</td></tr>';
  }

  // 차트 — 경쟁 숙소 + 우리(해밀스테이) 기준 막대를 한 줄에 나란히
  const chart = $('#compChart');
  if (chart) {
    const model = CompView ? CompView.chartModel(comps, { ...opts, stats }) : { bars: [], avg: null };
    const barHtml = (b) => `<div class="bar ${b.cls || ''}" title="${escHtml(b.name + ' · ' + COMP_MODE_LABEL[mode] + ' ' + (b.soldOut ? '만실(예약 불가)' : money(b.price)) + (b.note && !b.soldOut ? ' · ' + b.note : ''))}">`
      + `<span class="val">${b.soldOut ? '만실' : money(b.price)}</span>`
      + `<div class="barwrap"><i style="height:${b.soldOut ? 0 : (b.pct || 3)}%"></i></div>`
      + `<span class="lbl">${escHtml(b.label)}<br><em>${escHtml(b.sub)}</em>${b.note && !b.soldOut ? `<br><b class="comp-badge comp-badge-remain">${escHtml(b.note)}</b>` : ''}</span>`
      + '</div>';
    chart.innerHTML = '<div class="comp-bars" id="compBars">'
      + model.bars.map(barHtml).join('')
      + (model.avg ? `<div class="avg-line" id="avgLine"><span>평균 ${fmt(model.avg)}</span></div>` : '')
      + '</div>';
    // 평균선: 실제로 그려진 막대 영역 기준으로 높이를 잰다(반응형·가로스크롤 대응)
    const avgEl = document.getElementById('avgLine');
    const barsEl = document.getElementById('compBars');
    if (avgEl && barsEl) {
      const wrap0 = barsEl.querySelector('.barwrap');
      if (wrap0) {
        const br = barsEl.getBoundingClientRect();
        const wr = wrap0.getBoundingClientRect();
        avgEl.style.top = Math.round(wr.top - br.top + wr.height * (1 - model.avg / model.max)) + 'px';
      }
    }
  }

  // 요약 문구 — 가로 스크롤 영역 밖에 둬서 모바일에서 잘리지 않게 한다
  // 오늘 현황(만실/잔여 임박)도 함께 — 경쟁 숙소 표의 배지와 같은 숫자.
  const sumEl = $('#compSummary');
  if (sumEl) {
    const soldOutN = compSummaryData && Number.isFinite(compSummaryData.soldOutTodayCount) ? compSummaryData.soldOutTodayCount : 0;
    const remainN = compSummaryData && Number.isFinite(compSummaryData.lowRemainCount) ? compSummaryData.lowRemainCount : 0;
    const todayNow = [
      soldOutN > 0 ? `<b class="comp-today-out-txt">오늘 만실 ${soldOutN}곳</b>` : null,
      remainN > 0 ? `<b class="comp-remain-txt">잔여 임박 ${remainN}곳</b>` : null,
    ].filter(Boolean).join(' · ');
    sumEl.innerHTML = `<b>${COMP_MODE_LABEL[mode]}</b> 기준 · 경쟁 ${stats.count}곳`
      + ` · 최저 ${money(stats.min)} · 평균 ${money(stats.avg)} · 최고 ${money(stats.max)}`
      + ` · <b>추천가 ${money(stats.recommended)}</b> (경쟁 평균 — 최종 가격은 사장 결정)`
      + ` · 우리 ${COMP_MODE_LABEL[mode]} ${money(ours)}`
      + (todayNow ? ` · ${todayNow}` : '');
  }
  renderCompMeta();
}

// 경쟁 숙소 목록 — 서버 응답은 { ok, competitors, schedule } (예전 배열 응답도 그대로 받아 준다).
// schedule(하루 4회 수집 시각·다음 실행)은 카드 머리말에 그대로 쓴다.
async function loadCompetitors() {
  const res = await api('/api/competitors?radiusKm=' + radiusKm);
  comps = Array.isArray(res) ? res : ((res && res.competitors) || []);
  if (res && res.schedule) compSchedule = res.schedule;
  return comps;
}

// 탭 전환 · 반경 적용 · 지금 가격 새로고침
document.querySelectorAll('#compTabs .comp-tab').forEach(b => {
  b.onclick = () => { compMode = b.dataset.mode; renderComps(); };
});
if ($('#compRefreshBtn')) $('#compRefreshBtn').onclick = async () => {
  const btn = $('#compRefreshBtn');
  const before = btn.textContent;
  btn.disabled = true; btn.textContent = '받아 오는 중…';
  try {
    const r = await api('/api/competitors/refresh?radiusKm=' + radiusKm, { method: 'POST' }).catch(async (err) => {
      // 서버가 502로 이유를 주면 그대로 보여 주고, 이전 데이터는 유지된 상태로 다시 읽는다
      await loadCompetitors();
      compSummaryData = await api('/api/competitors/summary?radiusKm=' + radiusKm).catch(() => compSummaryData);
      renderComps();
      throw err;
    });
    await loadCompetitors();
    compSummaryData = await api('/api/competitors/summary?radiusKm=' + radiusKm).catch(() => compSummaryData);
    renderComps();
    btn.textContent = `갱신됨 (${r.count}곳)`;
    setTimeout(() => { btn.textContent = before; }, 1600);
  } catch (err) {
    btn.textContent = '새로고침 실패';
    setTimeout(() => { btn.textContent = before; }, 2200);
  } finally {
    btn.disabled = false;
  }
};

$('#typeFilter') && ($('#typeFilter').onchange = () => { renderWeekly(); renderBoard(); renderDailyView(); });
$('#channelFilter') && ($('#channelFilter').onchange = () => { renderWeekly(); renderBoard(); renderDailyView(); });
$('#prevBtn').onclick = () => { baseDate = addDays(baseDate, -7); renderDateNav(); renderWeekly(); renderBoard(); renderUnassigned(); renderKpis(); renderDailyView(); renderCalendarEvents(); renderMemos(); loadCalendarEvents(baseDate); };
$('#nextBtn').onclick = () => { baseDate = addDays(baseDate, 7); renderDateNav(); renderWeekly(); renderBoard(); renderUnassigned(); renderKpis(); renderDailyView(); renderCalendarEvents(); renderMemos(); loadCalendarEvents(baseDate); };

// 예약 추가 모달: 호실이 아니라 상품 타입(디럭스/미니룸/대실)으로 받는다. 호실은 미배정으로 들어간다.
// 1박 요금은 체크인 요일로 자동 계산(일~목 50,000 · 금 65,000 · 토 90,000)하고,
// 직접 고칠 때도 콤마(,)를 자동으로 붙인다. 서버에는 콤마를 빼고 숫자로 보낸다.
function wonInt(v) { return Number(String(v == null ? '' : v).replace(/[^0-9]/g, '')) || 0; }
function wonText(n) { return Number(n || 0).toLocaleString('ko-KR'); }
// 입력 칸의 콤마를 다시 세팅하면서 커서 위치를 지킨다(숫자 개수 기준).
function formatCommaInput(el) {
  const raw = String(el.value || '');
  const caret = el.selectionStart == null ? raw.length : el.selectionStart;
  const digitsBefore = raw.slice(0, caret).replace(/[^0-9]/g, '').length;
  const digits = raw.replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '');
  const out = digits ? Number(digits).toLocaleString('ko-KR') : '';
  el.value = out;
  let pos = 0, seen = 0;
  for (let i = 0; i < out.length && seen < digitsBefore; i++) { if (/[0-9]/.test(out[i])) seen++; pos = i + 1; }
  try { el.setSelectionRange(pos, pos); } catch (_) { /* 구형 WebView */ }
}
// ---- 예약 추가 금액 칸 (태경님 2026-12-13) -------------------------------------
//   "예약 추가에서 대실·숙박 기본 금액이 자동으로 채워지고, 금액 칸에서 직접 고쳐 저장할 수 있게"
//  - 숙박: 고른 상품 타입의 기본가(서버 /api/rooms 의 basePrice — 디럭스 85,000 / 미니룸 45,000)를
//    채우고, 여러 박이면 '2박 합계 170,000원'을 힌트로 보여 준다.
//  - 대실: 기본 30,000원(서버 dayusePrice → board-meta.DAYUSE_DEFAULT_PRICE).
//  - 둘 다 **직접 고칠 수 있고**, 손대기 시작한 값(addPriceTouched)은 타입·날짜를 바꿔도 덮어쓰지 않는다.
//    모달을 다시 열면 새로 채운다.
let addPriceTouched = false;
function dayuseBasePrice() {
  const fromServer = Number(dayusePrice);
  if (Number.isFinite(fromServer) && fromServer > 0) return fromServer;
  const fromMeta = BoardMeta && Number(BoardMeta.DAYUSE_DEFAULT_PRICE);
  return Number.isFinite(fromMeta) && fromMeta > 0 ? fromMeta : 30000;
}
// 상품 타입 기본가 (types 는 /api/rooms 의 roomTypes)
function typeBasePrice(typeId) {
  const t = (Array.isArray(types) ? types : []).find(x => x.id === typeId);
  const n = t ? Number(t.basePrice) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}
// 지금 모달에서 채울 기본 금액 — 대실 30,000 / 숙박 타입 기본가(디럭스 85,000 · 미니룸 45,000)
function addDefaultPrice(typeId, isDayuse) {
  return isDayuse ? dayuseBasePrice() : typeBasePrice(typeId);
}
// 체크인~체크아웃 박수 (대실·잘못된 날짜는 0)
function addNights(checkIn, checkOut) {
  const a = Date.parse(String(checkIn || '') + 'T00:00:00Z');
  const b = Date.parse(String(checkOut || '') + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  const n = Math.round((b - a) / 86400000);
  return n > 0 ? n : 0;
}
// 체크인~체크아웃 날짜로 금액 칸·힌트를 맞춘다.
//   force=true 면 사용자가 고친 값도 새 기본가로 다시 채운다(모달을 열 때만).
function syncAddPrice(force) {
  const typeSel = $('#fType'), price = $('#fPrice'), hint = $('#fPriceHint'), label = $('#fPriceLabel');
  if (!typeSel || !price) return;
  const typeId = typeSel.value;
  const isDayuse = typeId === 'DAYUSE';
  if (label) label.textContent = isDayuse ? '대실 요금' : '1박 요금';
  // 대실도 금액 칸을 쓴다 — 기본 30,000원, 직접 고칠 수 있다(예전에는 비활성·미정이었다).
  price.disabled = false;
  const fallback = addDefaultPrice(typeId, isDayuse);
  const before = wonInt(price.value);
  const empty = !before;
  const fill = force || !addPriceTouched || empty;
  if (fill && fallback > 0) price.value = wonText(fallback);
  const filled = wonInt(price.value);
  if (isDayuse) {
    if (hint) {
      const base = dayuseBasePrice();
      hint.textContent = !filled
        ? '대실 요금을 넣어 주세요 (비우면 기본 ' + wonText(base) + '원으로 저장)'
        : (filled === base
          ? '대실 기본 ' + wonText(base) + '원 — 다른 금액을 받았으면 직접 고쳐 주세요'
          : '입력한 대실 요금 ' + wonText(filled) + '원 (기본 ' + wonText(base) + '원)');
    }
    return;
  }
  const nights = addNights($('#fIn') ? $('#fIn').value : '', $('#fOut') ? $('#fOut').value : '');
  if (hint) {
    if (!filled) hint.textContent = '금액을 넣어 주세요 — 기본가는 디럭스 85,000 · 미니룸 45,000원입니다';
    else if (nights > 1) hint.textContent = nights + '박 합계 ' + wonText(filled * nights) + '원 (1박 ' + wonText(filled) + '원 × ' + nights + '박 · 직접 고칠 수 있어요)';
    else hint.textContent = wonText(filled) + '원 — 직접 고칠 수 있어요';
  }
}
// 호실 선택 칸(#fRoom) — 기본은 '미배정'(value="").
//   태경님 요청(2026-12-13, 금콩 전달): "+ 예약 추가를 열면 호실이 첫 방(301호)으로 잡혀 있어
//   고르지 않고 등록하면 그 방에 들어간다 — 기본을 미배정으로 두고, 필요할 때만 방을 고르게."
//   그래서 이 화면에서 방을 고르지 않으면 서버에 noAutoAssign을 실어 보내 빈 방을 임의로
//   잡지 않고 미배정으로 저장한다(타입 단위 자동 배정은 다른 경로·API 기본값으로 그대로 둔다).
function renderAddRoomOptions() {
  const sel = $('#fRoom');
  if (!sel) return;
  const prev = sel.value;
  const label = (r) => {
    const t = types.find(x => x.id === r.typeId);
    return r.number + '호' + (t ? ' · ' + t.name : '');
  };
  const list = (Array.isArray(rooms) ? rooms : []).slice()
    .sort((a, b) => String(a.number).localeCompare(String(b.number), 'ko'));
  // 첫 항목은 늘 '미배정' — 방을 고르지 않은 상태가 기본값이다.
  sel.innerHTML = '<option value="">미배정</option>' + list.map(r => `<option value="${escHtml(r.id)}">${escHtml(label(r))}</option>`).join('');
  sel.value = prev && list.some(r => r.id === prev) ? prev : '';
}
function openAddModal(roomId) {
  // 비어 있으면 오늘/내일로 채워 두고 요금을 바로 계산한다.
  const today = todayStr || todayLocal();
  // 호실 카드에서 특정 방을 지정해 열면 그 방을 골라 두고, 일반 [+ 예약 추가]로 열면 미배정.
  renderAddRoomOptions();
  if ($('#fRoom')) $('#fRoom').value = roomId && rooms.some(r => r.id === roomId) ? roomId : '';
  if ($('#fIn') && !$('#fIn').value) $('#fIn').value = baseDate || today;
  if ($('#fOut') && !$('#fOut').value) $('#fOut').value = addDays($('#fIn').value || today, 1);
  // 대실로 열면 시간도 지금 기준으로 새로 채운다(5시간 대실).
  if ($('#fType') && $('#fType').value === 'DAYUSE') applyDayuseTimeDefaults();
  // 새 예약을 넣을 때는 금액도 기본가로 새로 채운다(직전에 고친 값은 안 가져온다).
  addPriceTouched = false;
  syncAddPrice(true);
  $('#addModal').style.display = 'flex';
}
// ---- 대실 시간 칸 (현장 5시간 대실 · 태경님 2026-12-13) --------------------
//  - 대실을 고르면 시작 = 지금(KST) 30분 올림, 종료 = 시작 + 5시간.
//  - 시작을 바꾸면 종료를 다시 +5시간으로 맞춘다(자정을 넘기면 21:00 ~ 02:00).
//  - 둘 다 직접 고칠 수 있다.
function applyDayuseTimeDefaults() {
  const s = $('#fStartTime'), e = $('#fEndTime');
  if (!s || !e || !DayUseTime) return;
  const r = DayUseTime.defaultRange();
  s.value = DayUseTime.formatHHMM(r.start);
  e.value = DayUseTime.formatHHMM(r.end);
}
function syncDayuseEndFromStart() {
  const s = $('#fStartTime'), e = $('#fEndTime');
  if (!s || !e || !DayUseTime) return;
  const start = DayUseTime.parseHHMM(s.value);
  if (!start) return;
  e.value = DayUseTime.formatHHMM(DayUseTime.addHours(start, DayUseTime.DEFAULT_HOURS));
}
if ($('#fStartTime')) $('#fStartTime').onchange = syncDayuseEndFromStart;
$('#addOpenBtn').onclick = () => openAddModal();
$('#fabAdd').onclick = () => openAddModal();
$('#kpiUnassigned').onclick = () => {
  const el = $('#unassignedCard');
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
};
$('#addCloseBtn').onclick = () => { $('#addModal').style.display = 'none'; };
$('#addModal').onclick = (e) => { if (e.target.id === 'addModal') $('#addModal').style.display = 'none'; };
$('#fType').onchange = () => {
  const isDayuse = $('#fType').value === 'DAYUSE';
  // 상품 타입을 바꿨는데 골라 둔 호실이 다른 타입이면 '미배정'으로 되돌린다(타입·호실이 어긋나지 않게).
  const roomSel = $('#fRoom');
  if (roomSel && roomSel.value && !isDayuse) {
    const picked = rooms.find(r => r.id === roomSel.value);
    if (picked && picked.typeId && picked.typeId !== $('#fType').value) roomSel.value = '';
  }
  $('#fTimeWrap').style.display = isDayuse ? '' : 'none';
  if (isDayuse) {
    if ($('#fIn').value) $('#fOut').value = $('#fIn').value;
    applyDayuseTimeDefaults(); // 대실로 바꿀 때마다 지금 기준 5시간으로 새로 채운다
  }
  syncAddPrice();
};
// 호실을 고르면 상품 타입을 그 방의 타입으로 맞춰 준다(가격도 그 타입 기본가로 다시 채움).
if ($('#fRoom')) $('#fRoom').onchange = () => {
  const picked = rooms.find(r => r.id === $('#fRoom').value);
  const typeSel = $('#fType');
  if (picked && picked.typeId && typeSel && typeSel.value !== 'DAYUSE' && typeSel.value !== picked.typeId) {
    typeSel.value = picked.typeId;
    syncAddPrice();
  }
};
// 날짜를 바꾸면 그 기준으로 금액을 다시 채운다(직접 고친 금액은 그대로 둔다).
['#fIn', '#fOut'].forEach(sel => { const el = $(sel); if (el) el.onchange = () => syncAddPrice(); });
// 금액 칸을 손으로 고치면 그 값을 우선한다 — 타입·날짜를 바꿔도 덮어쓰지 않는다(태경님 2026-12-13).
if ($('#fPrice')) $('#fPrice').oninput = () => { addPriceTouched = true; formatCommaInput($('#fPrice')); };
if ($('#fPrice')) $('#fPrice').onblur = () => formatCommaInput($('#fPrice'));

$('#addForm').onsubmit = async e => {
  e.preventDefault();
  const type = $('#fType').value;
  const isDayuse = type === 'DAYUSE';
  const checkIn = $('#fIn').value, checkOut = isDayuse ? checkIn : $('#fOut').value;
  const typedPrice = wonInt($('#fPrice').value);
  // 대실도 요금을 함께 보낸다 — 비우면 서버가 기본 30,000원으로 채운다(태경님 2026-12-13).
  // 호실을 골랐으면 그 방으로 저장하고, '미배정'이면 방을 임의로 잡지 말라고 서버에 알린다.
  const roomId = $('#fRoom') ? ($('#fRoom').value || '') : '';
  const pickedRoom = roomId ? rooms.find(r => r.id === roomId) : null;
  const body = { typeId: isDayuse ? null : ((pickedRoom && pickedRoom.typeId) || type), kind: isDayuse ? 'dayuse' : 'stay', channel: $('#fChannel').value, guestName: $('#fGuest').value, checkIn, checkOut, pricePerNight: typedPrice > 0 ? typedPrice : null };
  if (roomId) body.roomId = roomId;
  else body.noAutoAssign = true; // 미배정으로 저장 — 빈 방 자동 배정 안 함
  if (!isDayuse && (!checkOut || checkOut <= checkIn)) { $('#addMsg').textContent = '체크아웃이 체크인보다 빠릅니다.'; return; }
  if (!isDayuse && !typedPrice) { $('#addMsg').textContent = '1박 요금을 넣어 주세요.'; return; }
  if (isDayuse) {
    const start = DayUseTime ? DayUseTime.parseHHMM($('#fStartTime') ? $('#fStartTime').value : '') : null;
    const end = DayUseTime ? DayUseTime.parseHHMM($('#fEndTime') ? $('#fEndTime').value : '') : null;
    if (!start || !end) { $('#addMsg').textContent = '대실 시작·종료 시각을 넣어 주세요.'; return; }
    if (start.hour === end.hour && start.min === end.min) { $('#addMsg').textContent = '시작과 종료 시각이 같습니다.'; return; }
    body.timeRange = DayUseTime.toTimeRange(start, end);
  }
  try {
    const r = await api('/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    // 구글 캘린더에도 새 일정을 만들었는지 함께 알려 준다(태경님 2026-12-12).
    const cal = (r && r.calendarCreate) || {};
    const calMsg = cal.status === 'sent'
      ? ' · 구글 캘린더에 일정도 만들었어요'
      : cal.status === 'pending'
        ? ' · 캘린더 일정은 30분 백업이 만듭니다'
        : '';
    // 서버가 빈 방을 자동 배정했을 수도 있다 — 늘 '미배정'이라고 적지 않는다.
    const whereMsg = r && r.roomId
      ? (roomNo(r.roomId) + '에 배정했어요')
      : '미배정으로 들어갔어요 — [오늘 일정]이나 호실 카드에서 배정하세요';
    $('#addMsg').textContent = '예약 추가됨 (' + whereMsg + ')' + calMsg;
    $('#addModal').style.display = 'none';
    $('#fGuest').value = '';
    await loadAll();
  } catch (err) { $('#addMsg').textContent = '실패: ' + err.message; }
};

// 규칙 종류(잔여실/경쟁사 만실)에 따라 보이는 칸을 바꾼다.
function syncRuleFormMode() {
  const form = $('#ruleForm');
  if (!form) return;
  const comp = $('#rType') && $('#rType').value === 'competitorSoldout';
  form.classList.toggle('comp-mode', comp);
  if (comp) renderRuleCompPicker();
}
// 경쟁 숙소 고르기 — 서버가 준 경쟁 숙소 목록(comps)으로 체크박스를 만든다.
// 아무것도 고르지 않으면 반경 내 전체가 대상이다(서버 기본값).
function renderRuleCompPicker() {
  const box = $('#rCompPick');
  if (!box) return;
  const prev = new Set([...box.querySelectorAll('input[data-comp-id]:checked')].map(i => i.dataset.compId));
  const list = Array.isArray(comps) ? comps : [];
  if (!list.length) {
    box.innerHTML = '<span class="r-comp-none hint inline">경쟁 숙소 목록이 아직 없습니다 — [지금 가격 새로고침]으로 받아 오세요. 비워 두면 반경 내 전체가 대상입니다.</span>';
    return;
  }
  box.innerHTML = list.map(c => `<label><input type="checkbox" data-comp-id="${escHtml(c.id)}" ${prev.has(String(c.id)) ? 'checked' : ''}> ${escHtml(c.name)} <span class="hint inline">${escHtml(c.id)}</span></label>`).join('');
}
if ($('#rType')) $('#rType').onchange = syncRuleFormMode;

$('#ruleForm').onsubmit = async e => {
  e.preventDefault();
  let startDate = ($('#rStart')?.value || '').trim();
  let endDate = ($('#rEnd')?.value || '').trim();
  if (startDate && !endDate) endDate = startDate; // 특정일(하루)은 시작일만 넣으면 된다
  if (!startDate && endDate) return setRulesMsg('기간을 쓰려면 시작일도 넣어 주세요.', true);
  if (startDate && endDate < startDate) return setRulesMsg('종료일이 시작일보다 빠릅니다.', true);
  const type = ($('#rType') && $('#rType').value === 'competitorSoldout') ? 'competitorSoldout' : 'residual';
  let body;
  if (type === 'competitorSoldout') {
    // 경쟁사 만실 인상 — 경쟁 숙소 ID(선택 없으면 반경 내 전체)·인상 %·인상액·상한.
    // 실제 채널 가격은 바꾸지 않는다(미리보기 전용).
    const ids = [...document.querySelectorAll('#rCompPick input[data-comp-id]:checked')].map(i => i.dataset.compId);
    body = {
      type, name: $('#rName').value,
      competitorIds: ids, competitorSource: 'yeogi',
      raisePct: Number($('#rRaise')?.value || 0), raiseKrw: Number($('#rRaiseKrw')?.value || 0),
      maxRaiseKrw: Number($('#rMaxRaise')?.value || 0), lowerPct: 0, closeChannels: [],
    };
    if (!body.raisePct && !body.raiseKrw) return setRulesMsg('경쟁사 만실 규칙은 인상 % 또는 인상액(원)이 필요합니다.', true);
  } else {
    body = { type: 'residual', name: $('#rName').value, threshold: Number($('#rThreshold').value), compare: $('#rCompare').value, scope: $('#rScope').value, raisePct: Number($('#rRaise').value), lowerPct: Number($('#rLower').value), closeChannels: [] };
  }
  if (startDate) { body.startDate = startDate; body.endDate = endDate; }
  try {
    const nr = await api('/api/pricing/rules', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    rules = await api('/api/pricing/rules');
    renderRules();
    setRulesMsg(`추가됨: ${nr.name} (${rulePeriodText(nr)})`);
    $('#rName').value = '';
    if ($('#rStart')) $('#rStart').value = '';
    if ($('#rEnd')) $('#rEnd').value = '';
    if (type === 'competitorSoldout') renderRuleCompPicker();
  } catch (err) {
    setRulesMsg('추가 실패: ' + err.message, true);
  }
};

// 경쟁사 만실 규칙의 판정(보류 / 미리보기(실제 반영 대기) / 조건 미충족) — 시뮬레이션 결과에 붙인다.
function simRuleStatusHtml(out) {
  const list = Array.isArray(out && out.ruleStatuses) ? out.ruleStatuses : [];
  if (!list.length) return '';
  return '<br>' + list.map(s => {
    const cls = s.status === '보류' ? 'hold' : (s.status === '조건 미충족' ? 'none' : 'preview');
    const money = (typeof s.raiseKrw === 'number' && s.raiseKrw > 0) ? ` · +${fmt(s.raiseKrw)}${s.capped ? ' (상한 적용)' : ''}` : '';
    return `<span class="rule-status-pill ${cls}">${escHtml(s.status)}</span> ${escHtml(s.name || '')}${money} — ${escHtml(s.statusReason || '')}`;
  }).join('<br>');
}

$('#simBtn').onclick = async () => {
  const r = await api('/api/pricing/simulate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: $('#simDate').value, typeId: $('#simType').value }) });
  const previewNote = r.previewOnly ? '<br><span class="hint">미리보기 전용 — 실제 채널 가격은 바뀌지 않습니다(사람이 채널 화면에서만 반영).</span>' : '';
  $('#simOut').innerHTML = `<div class="summary"><b>시뮬레이션 (dry-run)</b> · ${escHtml(r.date)} ${escHtml(r.typeName)} · 기본가 ${fmt(r.basePrice)} → 적용가 <b>${fmt(r.price)}</b> · 잔여 ${r.remaining}/${r.total}실<br>채널: ${r.channels.map(c => escHtml(c.name) + (c.open ? '(열림)' : '(닫힘)')).join(', ')}${simRuleStatusHtml(r)}${previewNote}<br><pre>${r.log.map(l => escHtml(l)).join('\n')}</pre></div>`;
};

$('#radiusBtn').onclick = async () => {
  radiusKm = Number($('#radiusInput').value) || 3;
  radiusUserSet = true; // 사장이 직접 고른 반경 — 설정값으로 덮어쓰지 않는다.
  await loadCompetitors();
  compSummaryData = await api('/api/competitors/summary?radiusKm=' + radiusKm).catch(() => compSummaryData);
  renderComps();
};
$('#compForm').onsubmit = async e => {
  e.preventDefault();
  await api('/api/competitors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: $('#cName').value, distanceKm: Number($('#cDist').value), prices: { weekday: Number($('#cWeekday').value), weekend: Number($('#cWeekend').value), sameDay: Number($('#cSame').value) } }) });
  await loadCompetitors();
  compSummaryData = await api('/api/competitors/summary?radiusKm=' + radiusKm).catch(() => compSummaryData);
  renderComps();
};
$('#icsBtn').onclick = async () => {
  const r = await api('/api/calendar/ics', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: $('#icsText').value });
  $('#icsOut').innerHTML = `<div class="summary">파싱됨 ${r.parsed}건 (dry-run, 확정 안 함)<br>${r.events.map(e => `${e.summary} · ${e.checkIn} ~ ${e.checkOut}`).join('<br>') || '이벤트 없음'}</div>`;
};

// 상단 요약 줄 [↻] — 누르면 곧바로 최신 데이터·화면을 다시 받는다(2026-12-12 금콩 요청).
// 받는 동안 회전(.loading) + 잠금(disabled), 끝나면 원래대로.
if ($('#topRefreshBtn')) $('#topRefreshBtn').onclick = async () => {
  const b = $('#topRefreshBtn');
  if (b.disabled) return;
  b.disabled = true; b.classList.add('loading');
  try { await loadAll(); } finally { b.classList.remove('loading'); b.disabled = false; }
};

// ============================================================================
// 채널 관리 v2 — 태경 님 확정 카드 UI (2026-12-12, stayops-shots/spacious-clean.png)
//   ① 날짜 카드: 7일 스트립(선택 날짜 다크 필) + 좌우 이동 + [달력] + [기간 일괄 변경]
//   ② 전체 판매 요약 + 맨 위 빠른 버튼 [전체 마감] · [전체 1개 열기]
//   ③ 예약처 5곳 독립 카드: 타입별 `N판 / M남` · [-/+] · 금액(누르면 그 자리에서 수정)
//
// 값의 출처를 섞지 않는다(2026-12-12 태경 님 기준):
//  - 판매중/마감·판/남 = 예약처에서 실제로 읽어 온 값(state.channelLive, 실행기 sync 결과)
//  - 아직 읽지 못한 곳은 StayOps에 저장한 계획(channelCalendar: 열어 둘 객실 수·금액)으로 보여 주고
//    카드에 '계획' 표시를 붙인다. 둘 다 없으면 '—'로 두고 0으로 꾸미지 않는다.
//  - 판(몇 실 나갔는지)의 마지막 근거는 우리 원장(예약의 채널·타입·날짜) — 예약처가 안 알려 줄 때 쓴다.
// ============================================================================
const CHV_ORDER = ['yeogi', 'nol', 'agoda', 'naver', 'kkulstay'];
// 예약처 정식 이름·브랜드 색 (태경 님 확정 2026-12-12: 여기어때 빨강 · 야놀자 파랑 · 아고다 보라 · 네이버 초록 · 꿀스테이 노랑)
const CHV_META = {
  yeogi: { name: '여기어때', color: '#E53935', fg: '#FFFFFF' },
  nol: { name: '야놀자', color: '#1E88E5', fg: '#FFFFFF' },
  agoda: { name: '아고다', color: '#8E24AA', fg: '#FFFFFF' },
  naver: { name: '네이버', color: '#2E7D32', fg: '#FFFFFF' },
  kkulstay: { name: '꿀스테이', color: '#FBC02D', fg: '#1B1B1B' },
};
const CHV_TYPES = [
  { id: 'deluxe', name: '디럭스', typeId: 'DLX' },
  { id: 'mini', name: '미니룸', typeId: 'MINI' },
  { id: 'dayuse', name: '대실', typeId: null },
];
let chvDate = null;        // 카드가 보여 주는 날짜 'YYYY-MM-DD'
let chvWeekStart = null;   // 7일 스트rip 첫 날(일요일)
let chvLive = null;        // GET /api/channels/live-status?date=… 응답
let chvPlan = null;        // GET /api/channels/calendar?month=… 응답(StayOps 저장 계획)
let chvBlocks = [];        // GET /api/channels/blocks — 15실 자동 마감 기록
let chvStatus = null;      // GET /api/channels/status?date= — 실행기가 실제로 적용한 마감 여부(todayClosed)
let chvStatusMeta = null;  // 같은 응답의 머리말 — { bridgePaused, manualLogin } 대기 이유 표시용
let chvBusy = false;       // 저장 중복 클릭 방지
const chvRefreshBusy = {};  // [↻ 다시 로그인/새로고침] 진행 중인 채널(카드 1곳만)
// 조회·새로고침을 기다리는 최대 시간 — 넘기면 무한 '조회 중…' 대신 실패 사유를 보여 준다.
const CHV_WAIT_TIMEOUT_MS = 60000;
let chvPriceTarget = null; // 금액 수정 중인 { ch, type }
let chvPickMonth = null;   // [달력] 모달이 보는 달 'YYYY-MM'
let chvNote = '';          // 카드 위 안내 문구

function chvPad2(n) { return String(n).padStart(2, '0'); }
function chvWeekdayKo(dateStr) { return ['일', '월', '화', '수', '목', '금', '토'][parseYmd(dateStr).getDay()]; }
// 7일 스트립의 첫 칸 — 고른 날짜 앞 2칸부터(오늘보다 앞은 보여 주지 않는다).
function chvWeekStartOf(dateStr) {
  const today = chvToday();
  const back = addDays(dateStr, -2);
  return back < today ? today : back;
}
function chvDateLabel(dateStr) {
  const dt = parseYmd(dateStr);
  return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${chvWeekdayKo(dateStr)})`;
}
function chvToday() { return todayStr || todayLocal(); }
function chvMoney(n) { return n == null || !Number.isFinite(Number(n)) ? '—' : Number(n).toLocaleString('ko-KR') + '원'; }
function chvTypeName(typeId) { return typeId === 'deluxe' ? '디럭스' : typeId === 'mini' ? '미니룸' : '대실'; }
function chvMsg(text, isErr) {
  const el = $('#channelActionMsg');
  chvNote = text || '';
  if (!el) return;
  el.textContent = chvNote;
  el.classList.toggle('err', Boolean(isErr));
}

// 우리 원장 — 배정된 예약 + 미배정 예약. (미배정도 방을 잡아 둔 것이라 '판'으로 센다)
function chvLedger() {
  const u = (typeof unassigned !== 'undefined' && Array.isArray(unassigned)) ? unassigned : [];
  return bookings.concat(u);
}
function chvIsStay(b) { return b && b.kind !== 'dayuse' && !b.deleted && (b.status || 'confirmed') === 'confirmed'; }
// 그 날짜·타입(대실이면 null)·예약처의 판매 건수. channelId가 없으면 전체.
function chvSoldOn(dateStr, typeId, channelId) {
  return chvLedger().filter((b) => {
    if (b.deleted || (b.status || 'confirmed') !== 'confirmed') return false;
    if (channelId && b.channel !== channelId) return false;
    if (typeId === null) return b.kind === 'dayuse' && b.checkIn === dateStr;
    if (b.kind === 'dayuse') return false;
    if (b.typeId !== typeId) return false;
    return b.checkIn <= dateStr && dateStr < b.checkOut;
  }).length;
}
// 그 날짜에 잡힌 숙박 실수(대실 제외) — 16실 중 몇 실이 찼는지
function chvStayCount(dateStr) {
  return chvLedger().filter((b) => chvIsStay(b) && b.checkIn <= dateStr && dateStr < b.checkOut).length;
}
function chvTotalRooms() { return (rooms || []).length || 16; }
function chvTypeTotal(typeId) {
  if (typeId === 'dayuse') return null; // 대실은 시간제라 '총 실수'가 없다
  const code = typeId === 'mini' ? 'MINI' : 'DLX';
  return (rooms || []).filter((r) => r.typeId === code).length;
}
function chvBlockedOn(dateStr) {
  return (chvBlocks || []).some((b) => b && b.date === dateStr && b.active);
}
function chvPlanCell(dateStr, ch, typeId) {
  // GET /api/channels/calendar 응답은 days[date] = { channels: {yeogi: {deluxe: {...}}}, summary }.
  const day = chvPlan && chvPlan.days ? chvPlan.days[dateStr] : null;
  const per = day && day.channels && day.channels[ch] ? day.channels[ch] : null;
  return (per && per[typeId]) || null;
}
function chvLiveChannel(ch) {
  if (!chvLive || !Array.isArray(chvLive.channels)) return null;
  if (chvLive.date && chvDate && chvLive.date !== chvDate) return null; // 다른 날짜 값은 쓰지 않는다
  return chvLive.channels.find((c) => c.id === ch) || null;
}
function chvLiveType(ch, typeId) {
  const c = chvLiveChannel(ch);
  if (!c || !c.types) return null;
  const t = c.types[typeId];
  if (!t) return null;
  if (t.supported === false) return { unsupported: true };
  if (t.supported == null && t.open == null && t.remaining == null && t.price == null) return null;
  return t;
}
function chvBasePrice(typeId) {
  const code = typeId === 'mini' ? 'MINI' : typeId === 'deluxe' ? 'DLX' : null;
  if (!code) return null;
  const t = (types || []).find((x) => x.id === code);
  return t && t.basePrice != null ? t.basePrice : null;
}

// 카드 한 줄(예약처 × 타입)에 필요한 값을 한 곳에서 만든다.
function chvRowModel(ch, type) {
  const live = chvLiveType(ch, type.id);
  if (live && live.unsupported) return { unsupported: true, source: 'live' };
  const plan = chvPlanCell(chvDate, ch, type.id) || {};
  const ledgerSold = type.id === 'dayuse'
    ? chvSoldOn(chvDate, null, ch)
    : chvSoldOn(chvDate, type.typeId, ch);
  const liveSold = live && Number.isFinite(Number(live.sold)) ? Number(live.sold) : null;
  const sold = liveSold != null ? liveSold : ledgerSold;
  const liveRemaining = live && Number.isFinite(Number(live.remaining)) ? Number(live.remaining) : null;
  const allot = Number.isFinite(Number(plan.allotment)) ? Number(plan.allotment) : null;
  const livePrice = live && Number.isFinite(Number(live.price)) ? Number(live.price) : null;
  const planPrice = Number.isFinite(Number(plan.price)) ? Number(plan.price) : null;
  const liveOpen = live && (live.open === true || live.open === false) ? live.open : null;
  const planOpen = plan.open === true || plan.open === false ? plan.open : null;
  // 사장이 [+]·[−]로 저장한 allotment는 '이 채널에 열어 둔(남은) 객실 수'다(lib/channels/calendar.js).
  // 예전에는 여기서 그날 팔린 실수(ledgerSold)를 빼서, 5판 팔린 채널에 1실을 더 열면 max(0, 1-5)=0이
  // 되어 화면이 계속 '0남'에 머물렀다 — 추가한 방이 화면에서 사라지던 버그(2026-12-12 #42470).
  const planRemaining = allot;
  // 마지막으로 예약처를 읽은 때보다 계획을 더 나중에 저장했다면(사장이 방금 눌렀다면) 그 계획이 가장
  // 최신 뜻이다. 화면은 계획을 보여 주고 '계획' 배지로 아직 예약처에 반영되지 않았음을 밝힌다.
  const liveCh = chvLiveChannel(ch);
  const liveAtMs = liveCh && liveCh.at ? Date.parse(liveCh.at) : NaN;
  const planAtMs = plan.updatedAt ? Date.parse(plan.updatedAt) : NaN;
  const planFresh = Number.isFinite(planAtMs) && !(Number.isFinite(liveAtMs) && liveAtMs >= planAtMs);
  const remFromPlan = planFresh && planRemaining != null;
  const remaining = remFromPlan ? planRemaining : (liveRemaining != null ? liveRemaining : planRemaining);
  const priceFromPlan = planFresh && planPrice != null;
  const price = priceFromPlan ? planPrice : (livePrice != null ? livePrice : (planPrice != null ? planPrice : chvBasePrice(type.id)));
  const openFromPlan = planFresh && planOpen != null;
  let open = null;
  if (openFromPlan) open = planOpen;
  else if (liveOpen != null) open = liveOpen;
  else if (planOpen != null) open = planOpen;
  // 예약처 화면을 아직 못 읽었어도, 실행기가 그 날짜에 마감을 실제로 적용했다면(todayClosed)
  // 마감으로 보여 준다 — 화면이 '확인 중'에 머물러 사장이 두 번 닫는 일이 없게.
  else if (chvStatus && chvStatus[ch] && chvStatus[ch].todayClosed === true) open = false;
  const source = (openFromPlan || remFromPlan || priceFromPlan) ? 'plan'
    : ((live && (liveOpen != null || liveRemaining != null || livePrice != null)) ? 'live'
      : ((planOpen != null || allot != null || planPrice != null) ? 'plan'
        : ((open === false) ? 'job' : 'none')));
  return {
    unsupported: false,
    sold, remaining, price, open, source,
    ledgerSold, allotment: allot, liveRemaining, planFresh, planUpdatedAt: plan.updatedAt || null,
    // [-]·[+]가 1실씩 오르내리는 기준값 — 사장이 저장한 열어 둔 실수(계획)가 있으면 그 값,
    // 없으면 예약처에서 읽은 남은 실수.
    baseAllot: allot != null ? allot : (liveRemaining != null ? liveRemaining : 0),
  };
}

function chvChannelOpen(ch) {
  let anyOpen = false, anyClosed = false;
  for (const t of CHV_TYPES) {
    if (ch === 'agoda' && t.id === 'dayuse') continue;
    const m = chvRowModel(ch, t);
    if (m.unsupported) continue;
    if (m.open === true) anyOpen = true;
    else if (m.open === false) anyClosed = true;
  }
  if (anyOpen) return true;
  if (anyClosed) return false;
  return null;
}

// ---- 그리기 ------------------------------------------------------------------
function renderChvDates() {
  const box = $('#chv2Days');
  if (!box) return;
  const date = chvDate || chvToday();
  const start = chvWeekStart || chvWeekStartOf(date);
  const today = chvToday();
  const cells = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    const dt = parseYmd(d);
    const sel = d === date;
    const left = chvTotalRooms() - chvStayCount(d);
    let badge = (left <= 0 ? '만실' : left + '남음'), tone = left <= 0 ? 'full' : 'ok';
    if (chvBlockedOn(d) && left > 0) { badge = '마감'; tone = 'closed'; }
    cells.push(`<button type="button" class="chv2-day${sel ? ' sel' : ''}${d === today ? ' today' : ''}" data-date="${d}" aria-pressed="${sel ? 'true' : 'false'}" title="${chvDateLabel(d)} · ${badge}">`
      + `<b>${dt.getDate()}</b><span class="${tone}">${badge}</span></button>`);
  }
  box.innerHTML = cells.join('');
  const prevBtn = $('#chv2Prev');
  if (prevBtn) {
    const atStart = start <= today;
    prevBtn.disabled = atStart;
    prevBtn.classList.toggle('off', atStart);
  }
  const label = $('#chv2DateLabel');
  if (label) label.textContent = chvDateLabel(date) + (date === today ? ' · 오늘' : '');
  const admin = $('#channelAdmin');
  if (admin) admin.dataset.date = date; // 화면·검사 도구가 지금 보고 있는 날짜를 알 수 있게
}

function renderChvSummary() {
  const el = $('#chv2Summary');
  if (!el) return;
  const date = chvDate || chvToday();
  const soldDlx = chvSoldOn(date, 'DLX', null);
  const soldMini = chvSoldOn(date, 'MINI', null);
  const dayuse = chvSoldOn(date, null, null);
  const totalDlx = chvTypeTotal('deluxe') || 14;
  const totalMini = chvTypeTotal('mini') || 2;
  el.textContent = `디럭스 ${soldDlx}/${totalDlx} · 미니룸 ${soldMini}/${totalMini} · 대실 ${dayuse}건`;
}

function chvSwitchHtml(ch, open) {
  const on = open === true;
  const unknown = open !== true && open !== false;
  const label = unknown
    ? `${CHV_META[ch].name} 판매 상태를 아직 읽지 못했습니다. 눌러서 전체 열기`
    : `${CHV_META[ch].name} ${on ? '전체 마감' : '전체 열기'}`;
  return `<button type="button" class="chv2-switch${on ? ' on' : ''}${unknown ? ' un' : ''}" data-switch="${ch}" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${label}"><i></i></button>`;
}

function chvStateText(open, hasAny) {
  if (open === true) return '<span class="chv2-state on">판매중</span>';
  if (open === false) return '<span class="chv2-state off">마감</span>';
  return `<span class="chv2-state un">${hasAny ? '확인 중' : '미연결'}</span>`;
}

// ---- 카드 상태 문구(2026-12-12 태경 님 #5) -----------------------------------
// 서버가 실행기 코드(session.code)를 한글 원인으로 바꿔 stateLabel / stateAction / retryLabel 로 내려준다.
// 여기서는 그 값을 그대로 그리고, 옛 응답(stateLabel 없음)일 때만 같은 규칙으로 되짚는다.
const CHV_STATE_FALLBACK = {
  bad_credentials: ['비밀번호가 일치하지 않습니다 (설정 탭에서 재입력 필요)', 'relogin'],
  account_locked: ['계정이 잠겼습니다 (파트너센터에서 잠금 해제 후 다시 로그인)', 'relogin'],
  otp_required: ['2차 인증(새 기기 승인/보안문자) 필요', 'relogin'],
  captcha_required: ['2차 인증(새 기기 승인/보안문자) 필요', 'relogin'],
  bot_challenge: ['봇 차단(Cloudflare) — PC에서 로그인 쿠키 반입 필요', 'relogin'],
  login_timeout: ['로그인 세션 만료 (다시 로그인 버튼으로 재시도)', 'relogin'],
  session_expired: ['로그인 세션 만료 (다시 로그인 버튼으로 재시도)', 'relogin'],
  manual_login_required: ['직접 로그인이 필요합니다 (다시 로그인 버튼으로 재시도)', 'relogin'],
  login_failed: ['로그인에 실패했습니다 (다시 로그인 버튼으로 재시도)', 'relogin'],
  public_stale: ['마지막 조회가 오래됨 (새로고침 필요)', 'refresh'],
  stale: ['마지막 조회가 오래됨 (새로고침 필요)', 'refresh'],
  read_failed: ['현황을 읽지 못했습니다 (새로고침 필요)', 'refresh'],
  ui_changed: ['예약처 화면이 바뀌어 읽지 못했습니다 (새로고침 후 확인)', 'refresh'],
  select_failed: ['예약처 달력에서 날짜 칸을 찾지 못했습니다 (새로고침 후 확인)', 'refresh'],
  needs_check: ['예약처 화면 확인이 필요합니다 (새로고침 후 확인)', 'refresh'],
};
function chvStateOf(liveCh) {
  const fallback = { label: '연결 상태 확인 필요 (새로고침 필요)', action: 'refresh', tone: 'warn' };
  if (!liveCh) return fallback;
  // 서버가 stateLabel 을 **실어 보냈으면** 그 값을 그대로 따른다(null 이면 경고 없음 = 정상).
  if (Object.prototype.hasOwnProperty.call(liveCh, 'stateLabel')) {
    if (!liveCh.stateLabel) return { label: null, action: 'refresh', tone: 'ok', code: liveCh.stateCode || null };
    return {
      label: liveCh.stateLabel,
      action: liveCh.stateAction || 'refresh',
      tone: liveCh.stateTone || (liveCh.stateAction === 'relogin' ? 'err' : 'warn'),
      code: liveCh.stateCode || null,
    };
  }
  const code = liveCh.stateCode || (liveCh.session && liveCh.session.code) || null;
  const hit = code ? CHV_STATE_FALLBACK[code] : null;
  if (hit) return { label: hit[0], action: hit[1], tone: hit[1] === 'relogin' ? 'err' : 'warn', code };
  if (liveCh.error) return { label: String(liveCh.error).slice(0, 80), action: 'relogin', tone: 'err', code };
  if (liveCh.status === 'stale') return { label: '마지막 조회가 오래됨 (새로고침 필요)', action: 'refresh', tone: 'warn', code };
  return fallback;
}
// 카드 버튼: 인증·세션 문제면 [↻ 다시 로그인], 값이 낡았으면 [↻ 새로고침].
// 기다리는 동안에는 '조회 중…'만 보여 주지 않는다 — 브리지가 직접 로그인 창 때문에 멈춰 있으면
// 그 이유를 버튼에 그대로 적어, 사장님이 왜 멈춰 있는지 화면에서 바로 알게 한다.
function chvPausedReason(meta) {
  const m = meta || chvStatusMeta || {};
  const ml = m.manualLogin || null;
  if (ml && ml.active) {
    const name = chvChannelName(ml.channelId) || '';
    return `앞선 작업 대기 중 (${name ? name + ' ' : ''}수동 로그인이 열려 있음)`;
  }
  if (m.bridgePaused) return '앞선 작업 대기 중 (브리지 일시 중지)';
  return null;
}
function chvBusyReason(meta) { return chvPausedReason(meta) || '조회 중…'; }
// 조회 대기 시간 초과 — 실행기(브리지)가 응답하지 않을 때 화면에 남길 문구.
function chvTimeoutText(reason) {
  return `조회 시간 초과 — 잠시 후 다시 시도해 주세요${reason ? ` (${reason})` : ''}`;
}
// 대기 이유에 맞는 다음 행동 — 수동 로그인 창이면 [로그인 완료 · 닫기], 브리지 정지면 실행기 확인.
function chvWaitHint(reason) {
  if (!reason) return '';
  return /수동 로그인/.test(reason)
    ? '로그인 창을 닫으면 조회가 이어집니다.'
    : '실행기(브리지)가 다시 움직이면 이어서 읽습니다.';
}
function chvChannelName(id) {
  const m = id ? CHV_META[id] : null;
  if (m && m.name) return m.name;
  return id ? manualLoginName(id) : null;
}
function chvRetryLabel(ch, state) {
  if (chvRefreshBusy[ch]) return chvBusyReason(chvStatusMeta);
  return state && state.action === 'refresh' ? '↻ 새로고침' : '↻ 다시 로그인';
}

function renderChvCards() {
  const wrap = $('#chv2Cards');
  if (!wrap) return;
  const date = chvDate || chvToday();
  if (!chvDate) chvDate = date;
  const html = CHV_ORDER.map((ch) => {
    const meta = CHV_META[ch];
    const liveCh = chvLiveChannel(ch);
    const open = chvChannelOpen(ch);
    const rows = CHV_TYPES.map((t) => {
      const m = chvRowModel(ch, t);
      // 아고다에는 대실 상품이 없다(어댑터·실제 화면 확인). 그 밖의 예약처는 읽어 온 값이
      // '미지원'일 때만 미지원으로 그린다 — 실행기 자동화 능력(capabilities)과 팔 수 있는
      // 상품은 다른 것이라, 능력값으로 대실 줄을 숨기지 않는다.
      if (m.unsupported || (ch === 'agoda' && t.id === 'dayuse')) {
        return `<div class="chv2-row" data-ch="${ch}" data-type="${t.id}"><span class="chv2-tname">${t.name}</span>`
          + `<span class="chv2-pn muted">미지원</span><span class="chv2-step"></span><span class="chv2-pricebox"></span></div>`;
      }
      const soldTxt = m.sold == null ? '<i>–</i>' : m.sold;
      const remTxt = m.remaining == null ? '<i>–</i>' : m.remaining;
      const pn = `${soldTxt}판 / ${remTxt}남`;
      const planTag = m.source === 'plan' ? '<span class="chv2-src" title="StayOps에 저장한 계획으로 보여 줍니다(아직 예약처에서 읽은 값이 아닙니다)">계획</span>' : '';
      // 사장이 방금 [-]·[+]로 바꿈 칸은 +1이 잘 보이도록 다시 칠해 둔다.
      // 남은 실수를 모를 때는 버튼 사이를 비워 두고, [+]로 열면 그 자리에 숫자가 나타난다.
      const stepNum = m.remaining == null ? null : m.remaining;
      return `<div class="chv2-row" data-ch="${ch}" data-type="${t.id}">`
        + `<span class="chv2-tname">${t.name}</span>`
        + `<span class="chv2-pn${m.open === false ? ' off' : ''}">${pn}${planTag}</span>`
        + `<span class="chv2-step">`
        + `<button type="button" class="chv2-minus" data-step="-1" data-ch="${ch}" data-type="${t.id}" aria-label="${meta.name} ${t.name} 1실 줄이기">−</button>`
        + (stepNum == null ? '' : `<b class="chv2-stepnum${m.planFresh ? ' fresh' : ''}" aria-label="${meta.name} ${t.name} 열어 둔 객실 ${stepNum}실">${stepNum}</b>`)
        + `<button type="button" class="chv2-plus" data-step="1" data-ch="${ch}" data-type="${t.id}" aria-label="${meta.name} ${t.name} 1실 늘리기">+</button>`
        + `</span>`
        + `<button type="button" class="chv2-price${m.price == null ? ' empty' : ''}" data-price-ch="${ch}" data-price-type="${t.id}" aria-label="${meta.name} ${t.name} 금액 수정">${chvMoney(m.price)}</button>`
        + `</div>`;
    }).join('');
    const foot = [];
    // 이 예약처에서 실행기가 실제로 할 수 있는 일(capabilities)이 아닌 조작은
    // 저장(계획)까지만 된다 — 누를 수 있는데 아무 일도 안 일어나는 것처럼 보이지 않게 적어 둔다.
    const caps = liveCh && liveCh.capabilities ? liveCh.capabilities : null;
    if (caps && caps.open === false && caps.close === false) {
      foot.push('<span class="chv2-src">마감·열기 자동 반영은 아직 미지원 — 계획만 저장</span>');
    }
    // 상태 문구 — '세션 만료'로 뭉개지 않고 원인(비밀번호·2차 인증·봇 차단·오래됨)을 구분해 적는다.
    const st = chvStateOf(liveCh);
    if (st.label) foot.push(`<span class="chv2-warn${st.tone === 'warn' ? ' warn' : ''}">${st.label}</span>`);
    // 카드 1곳만 다시 로그인·새로고침하는 버튼(5곳 전체 동기화 대신).
    const retryText = chvRetryLabel(ch, st);
    const retryAria = `${meta.name} ${st.action === 'refresh' ? '현황 새로고침' : '다시 로그인'}`;
    const retryBtn = `<button type="button" class="chv2-retry${chvRefreshBusy[ch] ? ' busy' : ''}" data-refresh="${ch}"${chvRefreshBusy[ch] ? ' disabled aria-busy="true"' : ''} aria-label="${retryAria}" title="${retryAria}">${retryText}</button>`;
    // 🔑 카드에서 바로 원격 화면을 열어 직접 로그인 — 자동 로그인이 봇 검사·2차 인증에 막힌 때.
    const manualBtn = `<button type="button" class="chv2-manual" data-manual-login="${ch}" aria-label="${meta.name} 직접 로그인 화면 열기" title="원격 화면에서 직접 로그인(브리지와 같은 크롬 프로필)">🔑 직접 로그인</button>`;
    return `<article class="chv2-ch" data-ch="${ch}">`
      + `<div class="chv2-chhead">`
      + `<span class="chv2-brand" style="background:${meta.color};color:${meta.fg}">${meta.name}</span>`
      + chvStateText(open, Boolean(liveCh))
      + chvSwitchHtml(ch, open)
      + `</div><div class="chv2-rows">${rows}</div>`
      + `<div class="chv2-chfoot">${foot.join('')}${manualBtn}${retryBtn}</div>`
      + `</article>`;
  }).join('');
  wrap.innerHTML = html;
}

function renderChv2() {
  renderChvDates();
  renderChvSummary();
  renderChvCards();
}

// ---- 불러오기 ----------------------------------------------------------------
async function loadChannelLive() {
  if (!$('#chv2Cards')) return;
  if (!chvDate) chvDate = chvToday();
  if (!chvWeekStart) chvWeekStart = chvWeekStartOf(chvDate);
  const want = chvDate;
  let data = null, plan = null, status = null;
  try { data = await api('/api/channels/live-status?date=' + encodeURIComponent(want)); } catch (_) { data = null; }
  try { plan = await api('/api/channels/calendar?month=' + encodeURIComponent(want.slice(0, 7))); } catch (_) { plan = null; }
  try { status = await api('/api/channels/status?date=' + encodeURIComponent(want)); } catch (_) { status = null; }
  // 기다리는 사이 날짜가 바뀌었으면 늦게 온 옛 값을 버린다.
  if (want !== chvDate) return;
  chvLive = data;
  chvPlan = plan;
  chvStatus = {};
  for (const c of ((status && status.channels) || [])) chvStatus[c.id] = c;
  // 대기 이유 — 직접 로그인 창이 열려 있거나 브리지가 멈춰 있으면 카드 버튼에 그 이유를 적는다.
  const ml = (status && status.manualLogin) || (data && data.manualLogin) || null;
  chvStatusMeta = {
    bridgePaused: Boolean((status && status.bridgePaused) || (ml && ml.active)),
    manualLogin: ml,
  };
  try { chvBlocks = ((await api('/api/channels/blocks')) || {}).blocks || []; } catch (_) { chvBlocks = []; }
  renderChv2();
}
async function loadChannelBlocks() {
  try { chvBlocks = ((await api('/api/channels/blocks')) || {}).blocks || []; } catch (_) { chvBlocks = []; }
  renderChvDates();
}
function chvSelectDate(date) {
  if (!date) return;
  chvDate = date;
  chvWeekStart = chvWeekStartOf(date);
  chvNote = '';
  renderChv2();
  loadChannelLive();
}
function chvShiftWeek(delta) {
  const cur = chvDate || chvToday();
  const today = chvToday();
  let next = addDays(cur, delta * 7);
  if (next < today) next = today; // 지난 날짜는 채널을 열고 닫을 일이 없다
  if (next === cur) return;
  chvSelectDate(next);
}

// ---- 예약처 조작 — 저장은 계획(channelCalendar)까지만, 실제 반영은 실행 작업 큐 --------
async function chvApply(channels, rules, note) {
  const r = await api('/api/channels/calendar/apply', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    // confirm:true — 사장이 화면에서 직접 누른 조작이라 실행 작업을 브리지 대기로 넣는다.
    body: JSON.stringify({ dates: [chvDate], channels, rules, confirm: true, requestedBy: 'ui', note: note || null }),
  });
  if (r && r.days) chvPlan = { month: r.month || chvDate.slice(0, 7), days: r.days };
  await loadChannelBlocks();
  await loadChannelJobs();
  return r;
}
function chvJobsNote(r) {
  const n = r && Array.isArray(r.jobs) ? r.jobs.length : 0;
  return n ? `실행 작업 ${n}건을 실행기 대기로 넣었어요.` : '이미 대기 중인 작업이 있어 새로 만들지 않았어요.';
}

async function chvStep(ch, typeId, delta) {
  if (chvBusy) return;
  const type = CHV_TYPES.find((t) => t.id === typeId);
  if (!type) return;
  const m = chvRowModel(ch, type);
  const base = Number.isFinite(m.baseAllot) ? m.baseAllot : 0;
  const next = Math.max(0, base + delta);
  chvBusy = true;
  chvMsg(`${CHV_META[ch].name} ${type.name} ${next}실로 저장 중…`);
  try {
    const r = await chvApply([ch], { [typeId]: { open: next > 0, allotment: next } },
      `${chvDate} ${CHV_META[ch].name} ${type.name} ${next}실`);
    renderChv2();
    chvMsg(`${dateSafe()} ${CHV_META[ch].name} ${type.name} → ${next}실로 저장. ${chvJobsNote(r)}`);
  } catch (err) {
    chvMsg('저장 실패: ' + err.message, true);
  } finally { chvBusy = false; }
}
function dateSafe() { return chvDate || chvToday(); }

async function chvToggleChannel(ch) {
  if (chvBusy) return;
  const open = !(chvChannelOpen(ch) === true);
  const rules = {};
  for (const t of CHV_TYPES) {
    if (ch === 'agoda' && t.id === 'dayuse') continue;
    rules[t.id] = { open };
  }
  chvBusy = true;
  chvMsg(`${CHV_META[ch].name} 전체 ${open ? '열기' : '마감'} 저장 중…`);
  try {
    const r = await chvApply([ch], rules, `${chvDate} ${CHV_META[ch].name} 전체 ${open ? '열기' : '마감'}`);
    renderChv2();
    chvMsg(`${CHV_META[ch].name} 전체 ${open ? '열기' : '마감'}로 저장. ${chvJobsNote(r)}`);
  } catch (err) {
    chvMsg('저장 실패: ' + err.message, true);
  } finally { chvBusy = false; }
}

async function chvSavePrice(ch, typeId, price) {
  const type = CHV_TYPES.find((t) => t.id === typeId);
  if (!type) return;
  const r = await chvApply([ch], { [typeId]: { price } },
    `${chvDate} ${CHV_META[ch].name} ${type.name} 금액 ${price.toLocaleString('ko-KR')}원`);
  renderChv2();
  chvMsg(`${CHV_META[ch].name} ${type.name} 금액을 ${chvMoney(price)}로 저장. ${chvJobsNote(r)}`);
}

// ---- 금액 수정 모달 -----------------------------------------------------------
function chvOpenPrice(ch, typeId) {
  const type = CHV_TYPES.find((t) => t.id === typeId);
  if (!type || !$('#chvPriceModal')) return;
  chvPriceTarget = { ch, typeId };
  const m = chvRowModel(ch, type);
  const title = $('#chvPriceTitle');
  if (title) title.textContent = `${CHV_META[ch].name} · ${type.name} 금액`;
  const sub = $('#chvPriceSub');
  if (sub) {
    const now = chvMoney(m.price);
    const from = m.source === 'live' ? '예약처에서 읽은 값' : (m.source === 'plan' ? 'StayOps에 저장한 계획' : '기본가');
    sub.textContent = `${chvDateLabel(chvDate)} · 지금 ${now} (${from}). 새 금액은 이 날짜의 ${CHV_META[ch].name} ${type.name}에만 저장됩니다.`;
  }
  const inp = $('#chvPriceInput');
  if (inp) inp.value = m.price == null ? '' : String(m.price);
  const msg = $('#chvPriceMsg');
  if (msg) msg.textContent = '';
  $('#chvPriceModal').style.display = 'flex';
  if (inp) setTimeout(() => { try { inp.focus(); inp.select(); } catch (_) {} }, 60);
}
function chvClosePrice() { if ($('#chvPriceModal')) $('#chvPriceModal').style.display = 'none'; }

// ---- [↻ 다시 로그인]/[↻ 새로고침] — 카드 1곳만 ------------------------------
// 5곳 전체를 한 번에 돌리지 않고 그 채널만 sync 작업을 넣는다(서버 계약: { channels: [id] }).
// 저장된 아이디/비밀번호로 실행기가 다시 로그인하고 파트너센터를 읽으면, 브리지 완료 보고가
// SSE(state-changed) → loadAll → loadChannelLive 로 화면 값을 바로 바꾼다.
// SSE가 끊긴 폰(WebView)을 위해 3초 간격 폴링으로도 같은 변화를 기다린다.
function chvLiveSignal(ch) {
  const c = chvLiveChannel(ch);
  if (!c) return '';
  return [c.at || '', c.error || '', c.stateCode || '', c.sessionCode || '', c.status || ''].join('|');
}
// 그 채널 값이 before 와 달라질 때까지 기다린다. 기본 상한은 CHV_WAIT_TIMEOUT_MS(60초) —
//  넘기면 false 로 끝나고, 부르는 쪽이 '조회 시간 초과'를 화면에 적는다(무한 '조회 중…' 금지).
async function chvWaitLive(ch, before, opts = {}) {
  const o = opts || {};
  const timeoutMs = Number.isFinite(o.timeoutMs) ? o.timeoutMs
    : (Number.isFinite(opts) ? Number(opts) : CHV_WAIT_TIMEOUT_MS);
  const pollMs = Number.isFinite(o.pollMs) && o.pollMs > 0 ? o.pollMs : 3000;
  const readSignal = typeof o.readSignal === 'function' ? o.readSignal : () => chvLiveSignal(ch);
  const reload = typeof o.reload === 'function' ? o.reload : () => loadChannelLive();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const left = deadline - Date.now();
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(pollMs, left))));
    try { await reload(); } catch (_) { /* 다음 차례에 다시 */ }
    if (readSignal() !== before) return true;
  }
  return false;
}
async function chvRefreshChannel(ch) {
  if (!CHV_META[ch] || chvBusy || chvRefreshBusy[ch]) return;
  const meta = CHV_META[ch];
  const state = chvStateOf(chvLiveChannel(ch));
  chvRefreshBusy[ch] = true;
  renderChvCards();
  // 브리지가 직접 로그인 창 때문에 멈춰 있으면 '조회 중…' 대신 그 이유를 바로 보여 준다.
  const pausedNow = chvPausedReason(chvStatusMeta);
  chvMsg(pausedNow
    ? `${meta.name}: ${pausedNow} ${chvWaitHint(pausedNow)}`
    : `${meta.name} ${state.action === 'refresh' ? '현황을 새로 읽는' : '다시 로그인하는'} 중…`);
  const before = chvLiveSignal(ch);
  try {
    const r = await api('/api/channels/live-status/refresh', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: chvDate || chvToday(), channels: [ch], requestedBy: 'ui',
        note: `${chvDate || chvToday()} ${meta.name} 카드 ${state.action === 'refresh' ? '새로고침' : '다시 로그인'}`,
      }),
    });
    const n = r && Array.isArray(r.jobs) ? r.jobs.length : 0;
    // 서버가 대기 이유(수동 로그인 창)를 함께 주면 화면에 그대로 적는다.
    const waitReason = (r && r.waitReason) || pausedNow;
    await loadChannelLive();
    if (waitReason) chvMsg(`${meta.name}: ${waitReason} ${chvWaitHint(waitReason)}`);
    else chvMsg(n
      ? `${meta.name} ${state.action === 'refresh' ? '현황 조회' : '다시 로그인'}를 실행기에 넣었어요. 끝나면 이 카드가 바로 바뀝니다.`
      : `${meta.name}: 이미 대기 중인 조회가 있어 그 결과를 기다립니다.`);
    const changed = await chvWaitLive(ch, before);
    const now = chvStateOf(chvLiveChannel(ch));
    if (changed) chvMsg(now.label ? `${meta.name}: ${now.label}` : `${meta.name} 현황을 다시 읽었습니다.`, now.tone === 'err');
    else if (waitReason) chvMsg(`${meta.name}: ${chvTimeoutText(waitReason)}`, true);
    else chvMsg(`${meta.name}: ${chvTimeoutText(null)}`, true);
  } catch (err) {
    chvMsg(`${meta.name} 다시 로그인 실패: ${err.message}`, true);
  } finally {
    chvRefreshBusy[ch] = false;
    renderChvCards();
  }
}

// ---- 7일 스트립·버튼 연결 -----------------------------------------------------
function chvBindOnce() {
  const days = $('#chv2Days');
  if (days && !days.dataset.bound) {
    days.dataset.bound = '1';
    days.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-date]');
      if (b) chvSelectDate(b.dataset.date);
    });
  }
  const cards = $('#chv2Cards');
  if (cards && !cards.dataset.bound) {
    cards.dataset.bound = '1';
    cards.addEventListener('click', (e) => {
      const step = e.target.closest('button[data-step]');
      if (step) { chvStep(step.dataset.ch, step.dataset.type, Number(step.dataset.step)); return; }
      const sw = e.target.closest('button[data-switch]');
      if (sw) { chvToggleChannel(sw.dataset.switch); return; }
      const pr = e.target.closest('button[data-price-ch]');
      if (pr) { chvOpenPrice(pr.dataset.priceCh, pr.dataset.priceType); return; }
      const rf = e.target.closest('button[data-refresh]');
      if (rf) { chvRefreshChannel(rf.dataset.refresh); return; }
      const mlin = e.target.closest('button[data-manual-login]');
      if (mlin) { openManualLogin(mlin.dataset.manualLogin); return; }
    });
  }
}
chvBindOnce(); // 스트립·카드 클릭 위임(한 번만)
// 화면 검사 도구가 지금 상태를 들여다볼 수 있게 (읽기 전용)
if (typeof window !== 'undefined') {
  window.__chv2 = {
    get date() { return chvDate; },
    get plan() { return chvPlan; },
    get live() { return chvLive; },
    get note() { return chvNote; },
    get refreshBusy() { return { ...chvRefreshBusy }; },
    get waitTimeoutMs() { return CHV_WAIT_TIMEOUT_MS; },
    get statusMeta() { return chvStatusMeta; },
    pausedReason: chvPausedReason,
    stateOf: chvStateOf,
  };
}
if ($('#chv2Prev')) $('#chv2Prev').onclick = () => chvShiftWeek(-1);
if ($('#chv2Next')) $('#chv2Next').onclick = () => chvShiftWeek(1);

// ---- [달력] — 날짜 하나 고르기 -------------------------------------------------
function renderChvPick() {
  const grid = $('#chvCalGrid');
  if (!grid) return;
  const month = chvPickMonth || (chvDate || chvToday()).slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const firstWd = new Date(y, m - 1, 1).getDay();
  const last = new Date(y, m, 0).getDate();
  const today = chvToday();
  const cells = [];
  for (let i = 0; i < firstWd; i++) cells.push('<span class="chcal-cell empty" aria-hidden="true"></span>');
  for (let d = 1; d <= last; d++) {
    const date = `${month}-${chvPad2(d)}`;
    const wd = new Date(y, m - 1, d).getDay();
    const cls = ['chcal-cell', 'wd' + wd];
    if (date === chvDate) cls.push('sel');
    if (date === today) cls.push('today');
    const left = chvTotalRooms() - chvStayCount(date);
    const badge = chvBlockedOn(date) && left > 0 ? '마감' : (left <= 0 ? '만실' : left + '남음');
    cells.push(`<button type="button" class="${cls.join(' ')}" data-pick="${date}" aria-label="${chvDateLabel(date)} ${badge}" title="${chvDateLabel(date)} · ${badge}">`
      + `<span class="chcal-dnum">${d}</span><span class="chcal-badges"><span class="chcal-bdg ${left <= 0 ? 'closed' : 'opened'}">${badge}</span></span></button>`);
  }
  grid.innerHTML = cells.join('');
  const label = $('#chvCalMonth');
  if (label) label.textContent = `${y}년 ${chvPad2(m)}월`;
}
function chvOpenCal() {
  chvPickMonth = (chvDate || chvToday()).slice(0, 7);
  renderChvPick();
  const modal = $('#chvCalModal');
  if (modal) modal.style.display = 'flex';
}
if ($('#chv2CalBtn')) $('#chv2CalBtn').onclick = chvOpenCal;
if ($('#chvCalClose')) $('#chvCalClose').onclick = () => { $('#chvCalModal').style.display = 'none'; };
if ($('#chvCalModal')) $('#chvCalModal').onclick = (e) => { if (e.target.id === 'chvCalModal') e.currentTarget.style.display = 'none'; };
if ($('#chvCalPrev')) $('#chvCalPrev').onclick = () => {
  const [y, m] = (chvPickMonth || chvToday().slice(0, 7)).split('-').map(Number);
  const dt = new Date(y, m - 2, 1);
  chvPickMonth = dt.getFullYear() + '-' + chvPad2(dt.getMonth() + 1);
  renderChvPick();
};
if ($('#chvCalNext')) $('#chvCalNext').onclick = () => {
  const [y, m] = (chvPickMonth || chvToday().slice(0, 7)).split('-').map(Number);
  const dt = new Date(y, m, 1);
  chvPickMonth = dt.getFullYear() + '-' + chvPad2(dt.getMonth() + 1);
  renderChvPick();
};
if ($('#chvCalGrid')) $('#chvCalGrid').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-pick]');
  if (!b) return;
  $('#chvCalModal').style.display = 'none';
  chvSelectDate(b.dataset.pick);
});

// ---- [기간 일괄 변경] 시트 -----------------------------------------------------
function chvOpenSheet() {
  const modal = $('#channelCalendarCard');
  if (!modal) return;
  const base = chvDate || chvToday();
  // 시트의 달력·기간을 지금 보고 있는 날짜로 맞춘다.
  chcalMonth = base.slice(0, 7);
  chcalSelectedMonth = chcalMonth;
  chcalSelected.clear();
  chcalSelected.add(base);
  const from = $('#chcalFrom'), to = $('#chcalTo');
  if (from) from.value = base;
  if (to) to.value = base;
  modal.style.display = 'flex';
  loadChannelCalendar();
}
function chvCloseSheet() { const m = $('#channelCalendarCard'); if (m) m.style.display = 'none'; }
if ($('#chv2BulkBtn')) $('#chv2BulkBtn').onclick = chvOpenSheet;
if ($('#chv2SheetClose')) $('#chv2SheetClose').onclick = chvCloseSheet;
if ($('#channelCalendarCard')) $('#channelCalendarCard').onclick = (e) => { if (e.target.id === 'channelCalendarCard') chvCloseSheet(); };
// 기간(시작일~종료일)을 정하면 그 안의 날짜를 전부 선택한다.
function chcalApplyRange() {
  const from = $('#chcalFrom') ? $('#chcalFrom').value : '';
  const to = $('#chcalTo') ? $('#chcalTo').value : '';
  if (!from && !to) return;
  const s = from || to, e = to || from;
  if (s > e) return;
  chcalMonth = s.slice(0, 7);
  chcalSelectedMonth = chcalMonth;
  chcalSelected.clear();
  for (const d of chcalMonthDates(chcalMonth)) { if (d >= s && d <= e) chcalSelected.add(d); }
  loadChannelCalendar();
}
if ($('#chcalFrom')) $('#chcalFrom').onchange = chcalApplyRange;
if ($('#chcalTo')) $('#chcalTo').onchange = chcalApplyRange;

// ---- 금액 모달 연결 -----------------------------------------------------------
if ($('#chvPriceClose')) $('#chvPriceClose').onclick = chvClosePrice;
if ($('#chvPriceCancel')) $('#chvPriceCancel').onclick = chvClosePrice;
if ($('#chvPriceModal')) $('#chvPriceModal').onclick = (e) => { if (e.target.id === 'chvPriceModal') chvClosePrice(); };
if ($('#chvPriceForm')) $('#chvPriceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!chvPriceTarget) return;
  const raw = $('#chvPriceInput') ? String($('#chvPriceInput').value).trim() : '';
  const price = Number(raw);
  const msg = $('#chvPriceMsg');
  if (!raw || !Number.isFinite(price) || price < 0 || !Number.isInteger(price)) {
    if (msg) { msg.textContent = '0원 이상 정수로 넣어 주세요.'; msg.style.color = '#b71c1c'; }
    return;
  }
  const btn = e.target.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    await chvSavePrice(chvPriceTarget.ch, chvPriceTarget.typeId, price);
    chvClosePrice();
  } catch (err) {
    if (msg) { msg.textContent = '저장 실패: ' + err.message; msg.style.color = '#b71c1c'; }
  } finally { if (btn) btn.disabled = false; }
});
if ($('#chvPriceForm')) $('#chvPriceForm').querySelectorAll('[data-price]').forEach((b) => {
  b.onclick = () => { const inp = $('#chvPriceInput'); if (inp) inp.value = b.dataset.price; };
});

loadAll();
// 주소 끝 #settings 로 들어오면 설정 화면을 바로 연다(웹 서브 탭에서는 설정을 뺐다 — 2026-12-12).
openHashTab();
// 다른 폰·인터넷 창의 변경을 새로고침 없이 따라온다(SSE + 5초 버전 체크).
initRealtime();
initLargeText();
$('#undoBtn').onclick = doUndo;
if ($('#memoAddBtn')) $('#memoAddBtn').onclick = addMemo;
if ($('#memoInput')) {
  $('#memoInput').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); addMemo(); }
  });
}
// 다른 폰에서 적은 메모가 1분 안에 보이게 조용히 다시 불러온다.
setInterval(() => { if (!document.hidden) reloadMemos(); }, 60000);
setInterval(refreshUndoState, 20000);

// ---- 영업일 11:00 경계 감시 -------------------------------------------------
// 홈허브 아이패드는 하루 종일 켜 둔다. 11:00이 지나면 달력의 '오늘'과 호실 카드판
// 기준일도 새 영업일로 넘어가야 한다 — 1분마다 확인하되 넘어갈 때만 다시 그린다.
// (대실은 종료 시각이 지나도 카드에서 유지되므로 시간에 따라 판을 다시 그릴 필요는 없다)
function checkBusinessDay() {
  try {
    if (!BusinessDay || !todayStr || document.hidden || dragPayload) return;
    const next = BusinessDay.businessToday();
    if (next === todayStr) return;
    const wasOnToday = baseDate === todayStr;
    todayStr = next;
    if (wasOnToday) baseDate = next; // 다른 날을 보고 있었으면 보던 날짜를 유지한다
    renderDateNav(); renderWeekly(); renderBoard(); renderUnassigned(); renderKpis(); renderDailyView();
    renderMemos(); // 영업일이 넘어가면 어제 메모는 사라지고, 고정(📌) 메모만 남는다
  } catch (_) { /* 화면 갱신 실패는 무시 — 다음 분에 다시 시도 */ }
}
setInterval(checkBusinessDay, 60000);

// ---- 퇴실일 연장 줄 자동 소멸 감시 (태경님 2026-12-13) --------------------------
// 연장 끝 시각(최대 16:00)이 지나면 어제(퇴실일) 연장 줄이 1분 안에 저절로 사라져야 한다.
// 11:00에 줄이 새로 생길 때도(영업일 넘어감) 함께 그린다.
// 매분 다시 그리지 않고, 연장 줄 서명이 달라질 때만 그린다(깜빡임·스크롤 튐 방지).
function checkCheckoutExtensions() {
  try {
    if (!CheckoutExt || !todayStr || document.hidden || dragPayload) return;
    const sig = CheckoutExt.signature(bookings, { date: todayStr, now: new Date() });
    if (sig === carryOverSig) return;
    renderBoard();
  } catch (_) { /* 화면 갱신 실패는 무시 — 다음 분에 다시 시도 */ }
}
setInterval(checkCheckoutExtensions, 60000);

// ---- 손가락 드래그 (모바일) ---------------------------------------------------
// HTML5 Drag & Drop은 모바일에서 동작하지 않으므로 Touch Events로 따로 구현.
// 태경님 요청(2026-12-11): **1초(1000ms) 이상 꾹 눌러야** 드래그가 시작된다.
//  - 누른 채 1000ms가 지나면: 짧은 진동 + 고스트 카드 생성 후 드래그
//  - 그 전에 손가락이 10px 이상 움직이거나 손을 떼면: 일반 스크롤/탭으로 취소
//  (규칙·상수는 touch-dnd.js — Node 테스트가 같은 파일을 본다)
// ---- 진동(haptic) -------------------------------------------------------------
// 태경님 요청(2026-12-12): 드래그가 잡히는 순간의 진동이 너무 약해 손으로 못 느낀다.
//  · 크롬은 `navigator.vibrate(10)` 한 번이면 10~20ms라 거의 안 느껴진다
//    → 세게 두 번(80ms · 쉼 40ms · 120ms) 울려 "잡혔다"를 확실히 알린다.
//  · 「해밀」 안드로이드 WebView는 앱 매니페스트에 VIBRATE 권한이 있어야 진동한다.
//    앱이 넣어 준 브리지(window.HaemilNative.vibrate 등)가 있으면 그것부터 쓰고,
//    없으면 표준 navigator.vibrate로 간다. 둘 다 없으면 조용히 넘어간다(오류 없음).
const HAPTIC = {
  grab: [0, 80, 40, 120], // 드래그가 잡힘 — 세게 두 번
  arm: [0, 25],           // 250ms "인식 중" — 아주 짧게
  ok: [0, 45],            // 놓기 성공
  no: [0, 30, 60, 30],    // 놓을 수 없는 곳
  tap: [0, 12],           // 버튼 탭
};
function vibrate(pattern) {
  const p = Array.isArray(pattern) ? pattern : [0, Number(pattern) || 0];
  // ① 앱 브리지(있으면 가장 확실) — 앱이 JSON 문자열/숫자 어느 쪽을 받아도 되게 문자열로 넘긴다
  try {
    const bridge = (typeof window !== 'undefined') && (window.HaemilNative || window.HaemilAndroid || window.AndroidHaemil);
    if (bridge && typeof bridge.vibrate === 'function') { bridge.vibrate(JSON.stringify(p)); return true; }
  } catch (_) { /* 브리지 없음 */ }
  // ② 표준 API (안드로이드 크롬 · VIBRATE 권한이 있는 WebView)
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') { navigator.vibrate(p); return true; }
  } catch (_) { /* 진동 미지원 */ }
  return false;
}

let suppressClickUntil = 0;
let justMovedIds = [];
let touchDrag = null;
let press = null; // 지금 꾹 누르고 있는 카드 { el, x, y, startedAt, moved, armTimer, dragTimer }

function dragPayloadOf(el) {
  if (el.classList.contains('un-card')) return { kind: 'u', id: el.dataset.uid };
  if (el.dataset.bookingId) return { kind: 'b', id: el.dataset.bookingId };
  // 호실 연장 칩(1시간 30분·3시간·5시간·연장 취소)도 끌 수 있다
  // 단, [입실 취소]는 태경님 요청(2026-12-12)대로 '누르기' 전용 — 끌기 대상에서 뺀다.
  if (el.classList.contains('ext-chip') && el.dataset.ext && el.dataset.ext !== 'vacate') return { kind: 'ext', id: el.dataset.ext };
  return null;
}
function clearDropHighlight() {
  const CLS = ['drop-ok', 'drop-swap', 'drop-no', 'drop-chain', 'drop-ext', 'drop-vacate', 'drop-stack', 'drop-unassign', 'drop-hover', 'drop-trash', 'can-drop'];
  document.querySelectorAll('#roomBoard [class*="drop-"], #unassignedCard.drop-unassign, #trashZone[class*="drop-"]')
    .forEach(c => CLS.forEach(k => c.classList.remove(k)));
  const un = $('#unassignedCard');
  if (un && un.classList) un.classList.remove('drop-hover');
  const trash = $('#trashZone');
  if (trash) { trash.classList.remove('drop-hover', 'can-drop', 'drop-trash'); }
}
function touchDropTargetAt(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el || !el.closest) return null;
  // 미배정 칸도 드롭 대상 — 방에 배정된 손님 카드를 여기로 놓으면 미배정으로 뺀다.
  const un = el.closest('#unassignedCard');
  if (un && dragPayload && dragPayload.kind === 'b') return un;
  // 휴지통도 드롭 대상 — 미배정 예약 카드를 여기로 놓으면 지운다.
  const trash = el.closest('#trashZone');
  if (trash && dragPayload && dragPayload.kind === 'u') return trash;
  // 방 하나가 드롭 대상 — 예약 칸 · 칸 묶음 · 빈 방 카드 모두 data-room을 갖는다
  const cell = el.closest('#roomBoard .droptarget');
  return cell || null;
}
// ---- 드래그 가장자리 오토스크롤 (태경님 요청 2026-12-13) ----
// 호실 카드를 끈 채 손가락(마우스)을 화면 위/아래 끝 72px 안에 머물게 하면, rAF 루프가
// window.scrollBy 로 화면을 부드럽게 따라 올린다/내린다. 가장자리에 가까울수록 빠르고
// 한 프레임 최대 14px. 방향·속도·끝 정리 규칙은 drag-edge-scroll.js(순수 계산)가 갖고,
// 여기서는 '지금 어디를 가리키는가'와 rAF 루프 수명만 관리한다.
const EdgeScroll = (typeof window !== 'undefined' && window.StayOpsDragEdgeScroll) || null;
const EDGE_SCROLL_PX = (EdgeScroll && EdgeScroll.EDGE_PX) || 72;
const EDGE_SCROLL_MAX_PX = (EdgeScroll && EdgeScroll.MAX_STEP_PX) || 14;
let edgeScroll = { raf: 0, x: 0, y: 0, live: false, hover: null };

function edgeScrollStepNow() {
  const h = EdgeScroll
    ? EdgeScroll.viewportHeight(window)
    : ((window.visualViewport && window.visualViewport.height) || window.innerHeight || 0);
  const st = {
    clientY: edgeScroll.y, viewportHeight: h, edgePx: EDGE_SCROLL_PX,
    maxStepPx: EDGE_SCROLL_MAX_PX, dragging: edgeScroll.live,
  };
  if (EdgeScroll && EdgeScroll.stepPx) return EdgeScroll.stepPx(st);
  // 모듈을 못 읽은 경우(옛 캐시)에도 같은 규칙으로 움직인다
  const edge = EDGE_SCROLL_PX, max = EDGE_SCROLL_MAX_PX;
  if (!(h > 0)) return 0;
  const fromTop = edgeScroll.y;
  const fromBottom = h - edgeScroll.y;
  const step = (d) => Math.min(max, Math.max(1, Math.ceil((edge - Math.max(0, d)) / edge * max)));
  if (fromTop < edge) return -step(fromTop);
  if (fromBottom < edge) return step(fromBottom);
  return 0;
}
// 스크롤이 실제로 움직인 뒤 — 손가락(마우스) 밑의 드롭 대상·하이라이트를 최신 위치로 맞춘다.
function refreshDragTargetAfterScroll() {
  if (!dragPayload) return;
  const x = edgeScroll.x, y = edgeScroll.y;
  if (touchDrag) { moveTouchDrag(x, y); return; } // 고스트 위치·드롭 대상 판정을 한 번에 다시 계산
  const cell = touchDropTargetAt(x, y);
  if (cell === edgeScroll.hover) return;
  if (edgeScroll.hover) applyDropHints(edgeScroll.hover, { preview: true }); // 벗어난 칸은 후보 점선으로
  setDropHover(cell);
  if (cell) applyDropHints(cell);
  edgeScroll.hover = cell;
}
function edgeScrollLoop() {
  edgeScroll.raf = 0;
  if (!edgeScroll.live) return; // 드래그가 끝났으면 아무것도 하지 않는다
  if (!dragPayload && !touchDrag) { edgeScroll.live = false; edgeScroll.hover = null; return; } // 카드 드래그가 아님
  const px = edgeScrollStepNow();
  if (!px) { edgeScroll.hover = null; return; } // 가장자리에서 벗어남 — 다음 이동 때 다시 시작
  // 다음 프레임을 **먼저** 예약한다 — 아래 refresh 안에서 updateEdgeScrollPointer가 다시 불려도
  // 두 개의 루프가 생기지 않게(속도가 두 배가 되는 일 방지).
  if (edgeScroll.live) edgeScroll.raf = requestAnimationFrame(edgeScrollLoop);
  const before = window.scrollY || (document.documentElement && document.documentElement.scrollTop) || 0;
  window.scrollBy(0, px);
  const after = window.scrollY || (document.documentElement && document.documentElement.scrollTop) || 0;
  if (after !== before) refreshDragTargetAfterScroll();
}
// 드래그가 시작된 순간 — 이 위치를 기준으로 가장자리 판정을 시작한다.
function beginEdgeScrollTracking(x, y) {
  if (Number.isFinite(Number(x))) edgeScroll.x = Number(x);
  if (Number.isFinite(Number(y))) edgeScroll.y = Number(y);
  edgeScroll.hover = null;
  edgeScroll.live = true;
  if (!edgeScroll.raf && typeof requestAnimationFrame === 'function') {
    edgeScroll.raf = requestAnimationFrame(edgeScrollLoop);
  }
}
// 드래그 중 이동 — 마지막 포인터 위치만 갱신하고, 루프가 멈춰 있으면 다시 켠다.
function updateEdgeScrollPointer(x, y) {
  if (!edgeScroll.live) return; // 드래그 중일 때만 동작한다
  if (Number.isFinite(Number(x))) edgeScroll.x = Number(x);
  if (Number.isFinite(Number(y))) edgeScroll.y = Number(y);
  if (!edgeScroll.raf && typeof requestAnimationFrame === 'function') {
    edgeScroll.raf = requestAnimationFrame(edgeScrollLoop);
  }
}
// 드래그가 끝나는 모든 경로(pointerup·pointercancel·touchend·dragend·drop·blur)에서 즉시 정리
function stopEdgeScroll() {
  edgeScroll.live = false;
  edgeScroll.hover = null;
  if (edgeScroll.raf) {
    try { cancelAnimationFrame(edgeScroll.raf); } catch (_) { /* 구형 WebView */ }
    edgeScroll.raf = 0;
  }
}
// 대실 줄 방 팝업 닫기 — [닫기] 버튼·바깥 틀 누르기 모두.
if ($('#roomMenuClose')) $('#roomMenuClose').onclick = closeRoomMenu;
if ($('#roomMenuModal')) $('#roomMenuModal').onclick = (e) => { if (e.target.id === 'roomMenuModal') closeRoomMenu(); };

function startTouchDrag(el, x, y) {
  const p = dragPayloadOf(el);
  if (!p || !p.id) return null;
  const rect = el.getBoundingClientRect();
  const ghost = el.cloneNode(true);
  ghost.classList.add('drag-ghost');
  ghost.classList.remove('selected');
  ghost.style.width = rect.width + 'px';
  ghost.style.height = rect.height + 'px';
  ghost.style.left = x + 'px';
  ghost.style.top = y + 'px';
  document.body.appendChild(ghost);
  el.classList.add('dragging');
  document.body.classList.add('dragging-active');
  dragPayload = { kind: p.kind, id: p.id };
  if (p.kind === 'b') setUnassignTargetActive(!!bookedRoomId(p.id));
  // 잡히는 순간 — 손으로 확실히 느껴지는 두 번 진동 + 놓을 수 있는 모든 방에 점선
  vibrate(HAPTIC.grab);
  paintDropHints();
  beginEdgeScrollTracking(x, y); // 끌기 시작 위치부터 가장자리 판정(가장자리면 바로 따라 스크롤)
  // 롱프레스(1초) 뒤 손을 때면 '대실 줄 방' 팝업 — 움직였는지를 여기서 잰다(onTouchEnd).
  return { el, kind: p.kind, id: p.id, ghost, target: null, startedAt: Date.now(), startX: x, startY: y, moved: 0 };
}
function moveTouchDrag(x, y) {
  if (!touchDrag) return;
  touchDrag.ghost.style.left = x + 'px';
  touchDrag.ghost.style.top = y + 'px';
  // 시작점에서 얼마나 움직였는지 — 롱프레스(팝업)와 끌기(이동·배정)를 가른다.
  touchDrag.moved = Math.max(touchDrag.moved || 0, Math.hypot(x - (touchDrag.startX || x), y - (touchDrag.startY || y)));
  updateEdgeScrollPointer(x, y); // 위/아래 가장자리에 머물면 화면이 따라 스크롤된다
  const cell = touchDropTargetAt(x, y);
  // 후보 점선은 드래그가 끝날 때까지 그대로 두고, 지금 손가락 밑의 방만 더 진하게.
  if (cell !== touchDrag.target) {
    if (touchDrag.target) applyDropHints(touchDrag.target, { preview: true }); // 벗어난 칸은 후보 색으로
    setDropHover(cell);
    if (cell && cell.id === 'trashZone') applyDropHints(cell); // 휴지통 위 — 진한 빨간 파선
  }
  touchDrag.target = cell;
}
function endTouchDrag() {
  if (!touchDrag) return;
  stopEdgeScroll(); // 오토스크롤 루프를 먼저 끈다(놓은 뒤 화면이 더 흐르지 않게)
  const { el, kind, id, ghost, target } = touchDrag;
  // 놓기 전에 판정(dragPayload가 살아 있을 때) — 성공/실패를 진동으로도 알린다
  const dropState = target ? dropStateFor(target) : null;
  ghost.remove();
  el.classList.remove('dragging');
  document.body.classList.remove('dragging-active');
  clearDropHighlight();
  setUnassignTargetActive(false);
  touchDrag = null;
  dragPayload = null;
  suppressClickUntil = Date.now() + 500;
  if (!target) return;
  vibrate(dropState === 'no' ? HAPTIC.no : HAPTIC.ok);
  // 연장 칩이든 예약 칸이든 놓을 곳은 '그 방' — 판정과 실행은 handleDropOn 한 곳에서
  handleDropOn(target, kind, id);
}
function cancelTouchDrag() {
  if (!touchDrag) return;
  stopEdgeScroll();
  touchDrag.ghost.remove();
  touchDrag.el.classList.remove('dragging');
  document.body.classList.remove('dragging-active');
  clearDropHighlight();
  setUnassignTargetActive(false);
  touchDrag = null;
  dragPayload = null;
  suppressClickUntil = Date.now() + 500;
}
// ---- 반투명(.dragging)이 굳지 않게 하는 안전망 ----
// 태경님 보고(2026-12-11): "1초 안에 누르다가 반투명 된 애들은 왜 원래대로 안 올라와?"
// 원인: 카드에 draggable="true"를 걸어 두어서, 안드로이드 크롬/WebView가 1초 규칙보다
//   먼저(약 400~500ms) 네이티브 dragstart를 쏘고 .dragging(반투명)을 붙인다. 손을 떼면
//   터치 제스처가 취소되어 dragend가 오지 않아 반투명이 그대로 남는다.
// 대응: ① 터치 중에는 카드의 draggable을 꺼 두고 ② 그래도 들어온 dragstart는
//   preventDefault로 막고 ③ 손을 떼는 모든 경로에서 .dragging/.press-arming을 지운다.
let touchHoldActive = false;
let touchHoldEl = null;
let touchHoldTimer = 0;
function markTouchHold(el) {
  touchHoldActive = true;
  if (touchHoldTimer) clearTimeout(touchHoldTimer);
  if (el && el.getAttribute && el.getAttribute('draggable') === 'true') {
    touchHoldEl = el;
    try { el.draggable = false; } catch (_) { /* 구형 WebView */ }
  }
  // touchend를 놓쳐도 마우스 드래그가 영영 막히지 않도록 스스로 풀린다.
  touchHoldTimer = setTimeout(releaseTouchHold, 15000);
}
function releaseTouchHold() {
  touchHoldActive = false;
  if (touchHoldTimer) { clearTimeout(touchHoldTimer); touchHoldTimer = 0; }
  if (touchHoldEl) {
    try { touchHoldEl.draggable = true; } catch (_) { /* 이미 사라진 카드 */ }
    touchHoldEl = null;
  }
}
function isTouchDrivenDrag(e) {
  if (touchHoldActive) return true;
  const pt = (e && (e.pointerType || (e.nativeEvent && e.nativeEvent.pointerType))) || '';
  if (TouchDnd && TouchDnd.isTouchLike) return TouchDnd.isTouchLike(pt) || false;
  return pt === 'touch' || pt === 'pen';
}
// 터치로 시작된 네이티브 드래그인가 → 시작 자체를 막는다(반투명이 생기지 않는다).
function ignoreNativeDrag(e) {
  const firesTouch = !!(e && e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents);
  const useNative = TouchDnd && TouchDnd.shouldUseNativeDrag
    ? TouchDnd.shouldUseNativeDrag({ touchActive: touchHoldActive, pointerType: (e && e.pointerType) || '', firesTouchEvents: firesTouch })
    : !isTouchDrivenDrag(e);
  if (useNative) return false;
  if (e && e.preventDefault) e.preventDefault();
  resetDragArtifacts();
  return true;
}
// 반투명·"인식 중" 테두리·드롭 하이라이트를 한 번에 원래대로 되돌린다.
function resetDragArtifacts() {
  document.querySelectorAll('.dragging').forEach(el => {
    el.classList.remove('dragging');
    if (el.style && el.style.opacity) el.style.opacity = '';
  });
  document.querySelectorAll('.press-arming').forEach(el => el.classList.remove('press-arming'));
  if (document.body) document.body.classList.remove('dragging-active');
  try { clearDropHighlight(); } catch (_) { /* 아직 방판이 없을 때 */ }
  try { setUnassignTargetActive(false); } catch (_) { /* 아직 미배정 칸이 없을 때 */ }
  try { stopEdgeScroll(); } catch (_) { /* 아직 준비 전 */ }
  dragPayload = null;
}
// 길게 누르기·드래그는 **문서(document)** 에 한 번만 붙인다.
//   예전에는 카드마다 붙였는데, 그리다 보면 목록이 다시 그려지면서 카드가 통째로
//   바뀌어 손가락 이벤트를 놓치는 일이 있었다(특히 안드로이드 WebView).
function draggableCardFrom(target) {
  if (!target || !target.closest) return null;
  const el = target.closest('.un-card, #roomBoard .room-card.occupied, #extendBar .ext-chip');
  // [입실 취소]·[퇴실] 칩은 끌지 않는다 — 길게 눌러도 드래그가 시작되지 않고 그냥 탭(선택)으로 끝난다.
  if (el && el.classList.contains('ext-chip') && el.dataset.ext === 'vacate') return null;
  if (el && el.classList.contains('ext-chip') && el.dataset.ext === 'checkout') return null;
  // 조기 퇴실로 흐려진 카드도 끌지 않는다(이미 나간 손님 — 방 이동·맞바꾸기 대상이 아니다).
  if (el && el.classList.contains('checked-out')) return null;
  // 퇴실일 연장 줄(화면 표시 전용)도 끌지 않는다 — 배정·이동에 끼지 않는다(태경님 2026-12-13).
  if (el && el.classList.contains('carry-over')) return null;
  return el;
}
function cancelPress() {
  if (!press) return;
  if (press.armTimer) clearTimeout(press.armTimer);
  if (press.dragTimer) clearTimeout(press.dragTimer);
  if (press.el) press.el.classList.remove('press-arming');
  press = null;
}
function onTouchStart(e) {
  if (touchDrag) return; // 이미 끌고 있으면 무시
  if (e.touches.length !== 1) { cancelPress(); return; }
  const el = draggableCardFrom(e.target);
  if (!el) return;
  if (e.target.closest('select,button,a') && !e.target.closest('.ext-chip')) return; // 카드 안 버튼은 그 버튼 몫(연장 칩은 드래그 허용)
  const t = e.touches[0];
  cancelPress();
  markTouchHold(el); // 이 카드는 손을 뗄 때까지 네이티브 드래그 금지
  press = { el, x: t.clientX, y: t.clientY, startedAt: Date.now(), moved: 0, armTimer: 0, dragTimer: 0 };
  // 250ms부터 "인식 중" 테두리 강조 — 1초를 기다리는 동안 뭔가 되고 있다는 걸 보여 준다.
  press.armTimer = setTimeout(() => {
    if (!press || press.el !== el) return;
    const st = TouchDnd ? TouchDnd.shouldArm({ heldMs: Date.now() - press.startedAt, movedPx: press.moved }) : true;
    if (st) { el.classList.add('press-arming'); vibrate(HAPTIC.arm); }
  }, ARMING_MS);
  // 1000ms를 채웠을 때만 드래그 시작 — 짧은 진동 + 고스트 카드
  press.dragTimer = setTimeout(() => {
    if (!press || press.el !== el) return;
    const heldMs = Date.now() - press.startedAt;
    const state = TouchDnd
      ? TouchDnd.holdState({ heldMs, movedPx: press.moved, released: false })
      : (press.moved >= TOUCH_SLOP_PX ? 'moved' : (heldMs >= LONG_PRESS_MS ? 'ok' : 'too-short'));
    if (state !== 'ok') return;
    const p = press; press = null;
    if (p.armTimer) clearTimeout(p.armTimer);
    el.classList.remove('press-arming');
    touchDrag = startTouchDrag(el, p.x, p.y); // 잡히는 진동은 startTouchDrag가 한 번만 낸다
  }, LONG_PRESS_MS);
}
function onTouchMove(e) {
  if (touchDrag) {
    // 드래그 중에는 페이지 스크롤 대신 고스트 카드를 움직인다.
    if (e.cancelable) e.preventDefault();
    if (e.touches.length === 1) moveTouchDrag(e.touches[0].clientX, e.touches[0].clientY);
    return;
  }
  if (!press || e.touches.length !== 1) return;
  const t = e.touches[0];
  press.moved = Math.hypot(t.clientX - press.x, t.clientY - press.y);
  const state = TouchDnd
    ? TouchDnd.holdState({ heldMs: Date.now() - press.startedAt, movedPx: press.moved, released: false })
    : (press.moved >= TOUCH_SLOP_PX ? 'moved' : 'too-short');
  // 1초가 되기 전에 10px 이상 움직였으면 드래그를 포기하고 페이지 스크롤에 양보한다.
  if (state === 'moved') cancelPress();
}
function onTouchEnd() {
  cancelPress();
  if (touchDrag) {
    // 1초 이상 꾹 누른 뒤 **움직이지 않고** 손을 때면 대실 줄 방 팝업(태경님 2026-12-16).
    // 움직였으면(10px 이상) 그대로 끌어다 놓기·이동이다.
    const heldMs = Date.now() - (touchDrag.startedAt || Date.now());
    const movedPx = touchDrag.moved || 0;
    const el = touchDrag.el;
    const isRoomCard = !!(el && el.classList && el.classList.contains('room-card'));
    const longPress = RoomPress
      ? RoomPress.isLongPress({ heldMs, movedPx })
      : (heldMs >= ROOM_PRESS_MS && movedPx < ROOM_PRESS_SLOP);
    if (longPress && isRoomCard) {
      const roomId = el.dataset ? el.dataset.room : null;
      cancelTouchDrag();
      releaseTouchHold();
      resetDragArtifacts();
      if (roomId) {
        suppressClickUntil = Date.now() + 700;
        vibrate(HAPTIC.arm);
        openRoomMenu(roomId);
      }
      return;
    }
    endTouchDrag();
  }
  releaseTouchHold();
  // 네이티브 dragstart가 먼저 붙여 둔 반투명(.dragging)까지 확실히 되돌린다
  resetDragArtifacts();
}
function onTouchCancel() {
  cancelPress();
  // 보라우저가 제스처를 가져갔을 때(스크롤 등)는 조용히 되돌린다 — 엉뚱한 방에 넣지 않는다.
  if (touchDrag) cancelTouchDrag();
  releaseTouchHold();
  resetDragArtifacts();
}
// 터치 말고도 끝나는 경로는 많다: 포인터 취소, 앱 전환(blur), 화면 꺼짐.
// 여기서 놓치면 카드가 반투명으로 굳는다.
function finishTouchGesture() {
  cancelPress();
  if (touchDrag) cancelTouchDrag();
  releaseTouchHold();
  resetDragArtifacts();
}
function initTouchDnD() {
  if (document.body.dataset.touchDndBound) return;
  document.body.dataset.touchDndBound = '1';
  document.addEventListener('touchstart', onTouchStart, { passive: true });
  document.addEventListener('touchmove', onTouchMove, { passive: false });
  document.addEventListener('touchend', onTouchEnd);
  document.addEventListener('touchcancel', onTouchCancel);
  // 손가락이 떨어졌는데 touchend가 오지 않는 경우(제스처를 보라우저가 가져간 때) 대비
  document.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'mouse') return; // 마우스는 HTML5 DnD 몫
    cancelPress();
    if (!touchDrag) { releaseTouchHold(); resetDragArtifacts(); return; }
    // touchend가 곷 이어서 오면 그때 정상 종료된다. 안 오면 400ms 뒤에 스스로 되돌린다.
    setTimeout(() => {
      if (touchDrag) cancelTouchDrag();
      releaseTouchHold();
      resetDragArtifacts();
    }, 400);
  });
  document.addEventListener('pointercancel', (e) => {
    if (e.pointerType === 'mouse') return; // 마우스 드래그 시작 시에도 오므로 놔둔다
    finishTouchGesture();
  });
  // 네이티브 드래그가 끝나는 모든 경우에 반투명을 지운다(카드가 다시 그려져도 안전)
  document.addEventListener('dragend', () => { releaseTouchHold(); resetDragArtifacts(); endDragSession(); });
  document.addEventListener('drop', () => { releaseTouchHold(); resetDragArtifacts(); });
  window.addEventListener('blur', finishTouchGesture);
  // 마우스(HTML5) 드래그 경로의 가장자리 오토스크롤 배선 — 칸마다 stopPropagation을 하므로 캡처 단계에서 받는다.
  document.addEventListener('dragstart', (e) => beginEdgeScrollTracking(e.clientX, e.clientY), true);
  document.addEventListener('dragover', (e) => updateEdgeScrollPointer(e.clientX, e.clientY), true);
  // 드래그가 끝나는 모든 경로 — 오토스크롤 rAF 루프를 캡처 단계에서 즉시 정지한다.
  ['pointerup', 'touchend', 'touchcancel', 'mouseup'].forEach(ev => {
    document.addEventListener(ev, stopEdgeScroll, true);
  });
  // 마우스 드래그가 막 시작할 때 오는 pointercancel은 '끝'으로 보지 않는다(오토스크롤이 곷 꺼짐).
  document.addEventListener('pointercancel', (e) => {
    if (e && e.pointerType === 'mouse') return;
    stopEdgeScroll();
  }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) finishTouchGesture(); });
  // 안드로이드 WebView·크롬은 1초 꾹 누르면 글자 선택/컨텍스트 메뉴를 띄우면서
  // 터치 제스처를 취소해 버린다(그래서 드래그가 "사라진" 것처럼 보였다).
  // 카드 위에서는 선택·메뉴를 막아 길게 누르기가 드래그로 이어지게 한다.
  document.addEventListener('contextmenu', (e) => {
    if (draggableCardFrom(e.target)) e.preventDefault();
  }, true);
  document.addEventListener('selectstart', (e) => {
    if (draggableCardFrom(e.target)) e.preventDefault();
  }, true);
}
