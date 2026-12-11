// StayOps — channel adapters (Google Calendar + OTA 5사).
// Interface only + dry-run stubs. NO real credentials are created here.
// Real keys are injected via environment variables by the owner (see README
// "실연동 연결 방법"). An adapter with no env config reports configured:false
// and every sync/apply call refuses instead of guessing or failing silently.
//
//   ChannelAdapter interface:
//     listBookings(from, to) -> { configured, dryRun, bookings }
//     updatePrice(roomType, price) -> { configured, dryRun, applied:false }
//     closeChannel(roomType) / openChannel(roomType) -> same shape
//     status() -> { channel, configured, mode, detail }
const { parseIcs } = require('./ics');

class NotConfiguredError extends Error {
  constructor(channel, missing) {
    super(`${channel} 어댑터가 설정되지 않았습니다. 필요한 것: ${missing}`);
    this.name = 'NotConfiguredError';
    this.channel = channel;
    this.missing = missing;
  }
}

class ChannelAdapter {
  constructor(channelId, name, envVarNames) {
    this.channelId = channelId;
    this.name = name;
    this.envVarNames = envVarNames || [];
  }
  get configured() {
    return this.envVarNames.length > 0 && this.envVarNames.every((k) => Boolean(process.env[k]));
  }
  missingEnv() { return this.envVarNames.filter((k) => !process.env[k]); }
  status() {
    return {
      channel: this.channelId, name: this.name,
      configured: this.configured,
      mode: this.configured ? 'live-ready' : 'not-configured',
      detail: this.configured ? '환경변수 설정됨 (키 값은 표시하지 않음)' : `미설정 — 필요한 환경변수: ${this.missingEnv().join(', ') || '없음'}`,
    };
  }
  requireConfigured() {
    if (!this.configured) throw new NotConfiguredError(this.channelId, this.missingEnv().join(', '));
  }
  // Dry-run only until a real implementation replaces the stub.
  async listBookings() { this.requireConfigured(); return { configured: true, dryRun: true, bookings: [] }; }
  async updatePrice() { this.requireConfigured(); return { configured: true, dryRun: true, applied: false }; }
  async closeChannel() { this.requireConfigured(); return { configured: true, dryRun: true, applied: false }; }
  async openChannel() { this.requireConfigured(); return { configured: true, dryRun: true, applied: false }; }
}

// OTA 5사 — 각 채널 파트너센터 계정/키가 있어야 실연동 가능.
// 두 가지 동기화 경로가 있다: (1) 파트너센터 공식 API (키), (2) 파트너센터
// 웹 세션/쿠키로 예약 목록 페이지를 읽는 스크래핑 훅 (공식 API가 없을 때).
// 키 이름은 자리 표시자이며, 실제 발급받은 키 이름에 맞게 바꾸면 된다.
// 자격증명 값은 절대 코드에 넣지 않고 환경변수로만 주입한다.
//
// 예약 열기/닫기(판매 개폐)는 별도 경로다: 파트너센터를 자동 브라우저
// (Playwright)로 조작하는 BrowserExecutor 진입점이다. 오라클 1GB 서버에서
// Chromium을 돌리면 메모리가 모자라서 무겁기 때문에, 실행기 위치는
// 설정(browserExecutor.location)으로 바꾼다: 'oracle'(비권장) /
// 'motel-pc'(모텔 PC) / 'haemil-server'(haemil 전용 서버) / 'custom'(직접 입력 호스트).
// 실행기가 연결되기 전에는 모든 열기/닫기 호출이 dry-run으로 applied:false를
// 반환하고, 실제 파트너센터에는 아무것도 적용하지 않는다.
const EXECUTOR_LOCATIONS = {
  oracle: { label: '오라클 1GB 서버', note: 'Chromium 실행 시 메모리 부족 — 비권장' },
  'motel-pc': { label: '모텔 PC', note: '사장 PC에서 Playwright 실행 — 권장 (사장 PC가 켜져 있어야 함)' },
  'haemil-server': { label: 'haemil 전용 서버', note: '채널 자동화 전용으로 띄우는 서버 — 권장' },
  custom: { label: '직접 입력 호스트', note: 'browserExecutor.host에 실행기 주소를 직접 입력' },
};

// 채널별 열기/닫기(판매 개폐)에 정확히 무엇이 필요한지.
// 값은 여기에 두지 않고, 필요한 "이름"만 문서화한다.
const CHANNEL_OPEN_CLOSE_SPECS = [
  { channel: 'naver', name: '네이버', method: '파트너센터 브라우저 자동화 (Playwright)', needs: ['네이버 예약 파트너센터 계정 ID/비밀번호 (설정 탭 입력)', '브라우저 실행기 위치 (모텔 PC 또는 haemil 서버 권장)'], executor: EXECUTOR_LOCATIONS },
  { channel: 'yeogi', name: '여기어때', method: '파트너센터 브라우저 자동화 (Playwright)', needs: ['여기어때 파트너센터 계정 ID/비밀번호 (설정 탭 입력)', '브라우저 실행기 위치 (모텔 PC 또는 haemil 서버 권장)'], executor: EXECUTOR_LOCATIONS },
  { channel: 'nol', name: '놀 (NOL/야놀자)', method: '파트너센터 브라우저 자동화 (Playwright)', needs: ['놀 파트너센터 계정 ID/비밀번호 (설정 탭 입력)', '브라우저 실행기 위치 (모텔 PC 또는 haemil 서버 권장)'], executor: EXECUTOR_LOCATIONS },
  { channel: 'kkulstay', name: '꿀스테이', method: '파트너센터 브라우저 자동화 (Playwright)', needs: ['꿀스테이 파트너센터 계정 ID/비밀번호 (설정 탭 입력)', '브라우저 실행기 위치 (모텔 PC 또는 haemil 서버 권장)'], executor: EXECUTOR_LOCATIONS },
  { channel: 'agoda', name: '아고다', method: '파트너센터 브라우저 자동화 (Playwright) — 공식 API가 있으면 API 우선', needs: ['아고다 파트너(익스트라넷) 계정 ID/비밀번호 (설정 탭 입력)', '브라우저 실행기 위치 (모텔 PC 또는 haemil 서버 권장)'], executor: EXECUTOR_LOCATIONS },
];

// Playwright 자동 브라우저 실행기 진입점 (스텁).
// 실제 구현: 실행기 위치의 Playwright 서버에 연결해 파트너센터에 로그인하고
// 판매 개폐(객실 열기/닫기) 버튼을 조작한다. 실행기가 연결되기 전에는
// dry-run으로 applied:false만 반환한다. 자격증명 값은 절대 로그에 남기지 않는다.
class BrowserExecutor {
  constructor(location, host) {
    this.location = location || 'oracle';
    this.host = host || '';
  }
  get configured() {
    // 실행기 위치만으로는 부족하고, 실제 연결(Playwright 서버 가동)이 필요하다.
    // 지금은 어느 위치든 "연결 안 됨" 상태로 dry-run만 한다.
    return false;
  }
  status() {
    return {
      executor: this.location,
      label: (EXECUTOR_LOCATIONS[this.location] || {}).label || this.location,
      host: this.host || null,
      configured: false,
      mode: 'not-connected',
      detail: (EXECUTOR_LOCATIONS[this.location] || {}).note || '실행기 위치를 설정 탭에서 선택해 주세요.',
    };
  }
  // 채널 열기/닫기 조작 진입점 (스텁 — dry-run).
  async setChannelOpen(channelId, open) {
    return {
      configured: false, dryRun: true, applied: false,
      channel: channelId, action: open ? 'open' : 'close',
      executor: this.location, host: this.host || null,
      note: 'Playwright 실행기 미연결 — 실제 파트너센터 조작은 하지 않았습니다. 실행기를 연결하면 같은 진입점에서 실제 조작을 수행합니다.',
    };
  }
}
const OTA_DEFS = [
  { id: 'naver', name: '네이버', env: ['NAVER_PARTNER_ID', 'NAVER_API_KEY', 'NAVER_PARTNER_SESSION_COOKIE'] },
  { id: 'yeogi', name: '여기어때', env: ['YEOGI_PARTNER_ID', 'YEOGI_API_KEY', 'YEOGI_PARTNER_SESSION_COOKIE'] },
  { id: 'nol', name: '놀 (NOL)', env: ['NOL_PARTNER_ID', 'NOL_API_KEY', 'NOL_PARTNER_SESSION_COOKIE'] },
  { id: 'kkulstay', name: '꿀스테이', env: ['KKULSTAY_PARTNER_ID', 'KKULSTAY_API_KEY', 'KKULSTAY_PARTNER_SESSION_COOKIE'] },
  { id: 'agoda', name: '아고다', env: ['AGODA_PARTNER_ID', 'AGODA_API_KEY', 'AGODA_GMAIL_OAUTH_CLIENT_ID', 'AGODA_GMAIL_OAUTH_CLIENT_SECRET', 'AGODA_GMAIL_REFRESH_TOKEN', 'AGODA_PORTAL_SESSION_COOKIE'] },
];

// 채널별 실연동에 정확히 무엇이 필요한지 (DESIGN.md §5.3 / README 표와 동일).
// 값은 여기에 두지 않고, 필요한 "이름"만 문서화한다.
const CHANNEL_SPECS = [
  {
    channel: 'google', name: 'Google Calendar',
    paths: [
      { method: '.ics URL (읽기 전용)', needs: ['캘린더 비공개 .ics 주소'], env: ['GOOGLE_CALENDAR_ICS_URL'], note: '설정 → 캘린더 내보내기 주소. 가져오기만 가능하고 제목 업데이트는 API 경로가 필요' },
      { method: 'Calendar API (양방향)', needs: ['Google Cloud OAuth 클라이언트 ID/시크릿', '캘린더 ID', '리프레시 토큰 (calendar.events 스코프)'], env: ['GOOGLE_CALENDAR_ID', 'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_OAUTH_REFRESH_TOKEN'], note: 'events.list/insert/update/delete. 제목 앞에 호실 붙이기는 events.update로 처리' },
    ],
    openClose: { method: '파트너센터 브라우저 자동화 (Playwright)', needs: ['파트너센터 계정 ID/비밀번호 (설정 탭 입력)', '브라우저 실행기 위치 (모텔 PC 또는 haemil 서버 권장)'] },
  },
  {
    channel: 'agoda', name: '아고다',
    paths: [
      { method: 'Gmail 예약 메일 + ICS', needs: ['아고다 예약 확인 메일 수신 Gmail 계정', 'Gmail API OAuth (gmail.readonly) 리프레시 토큰'], env: ['AGODA_GMAIL_OAUTH_CLIENT_ID', 'AGODA_GMAIL_OAUTH_CLIENT_SECRET', 'AGODA_GMAIL_REFRESH_TOKEN'], note: '예약 확인 메일 본문/첨부 .ics 파싱 → lib/calendar.js 제목 파서로 변환. 메일 발신·제목 규칙은 실메일 확인 후 고정' },
      { method: '아고다 파트너 포털 스크래핑 훅', needs: ['아고다 파트너(익스트라넷) 로그인 세션 쿠키'], env: ['AGODA_PORTAL_SESSION_COOKIE'], note: '로그인 세션으로 예약 목록 페이지 조회. 쿠키 만료 시 재로그인 필요, 공식 API가 있으면 API 우선' },
      { method: '파트너 API (있을 경우)', needs: ['아고다 파트너 ID/API 키'], env: ['AGODA_PARTNER_ID', 'AGODA_API_KEY'], note: '아고다 공식 파트너 API 발급 여부는 미확인 — 발급되면 이 경로 우선' },
    ],
    openClose: { method: '파트너센터 브라우저 자동화 (Playwright)', needs: ['파트너센터 계정 ID/비밀번호 (설정 탭 입력)', '브라우저 실행기 위치 (모텔 PC 또는 haemil 서버 권장)'] },
  },
  {
    channel: 'naver', name: '네이버',
    paths: [
      { method: '파트너센터 세션/쿠키 동기화', needs: ['네이버 예약 파트너센터 로그인 세션 쿠키', '파트너 ID'], env: ['NAVER_PARTNER_ID', 'NAVER_PARTNER_SESSION_COOKIE'], note: '예약 목록 페이지 스크래핑 훅. 공식 API가 있으면 NAVER_API_KEY 경로로 교체' },
    ],
    openClose: { method: '파트너센터 브라우저 자동화 (Playwright)', needs: ['파트너센터 계정 ID/비밀번호 (설정 탭 입력)', '브라우저 실행기 위치 (모텔 PC 또는 haemil 서버 권장)'] },
  },
  {
    channel: 'yeogi', name: '여기어때',
    paths: [
      { method: '파트너센터 세션/쿠키 동기화', needs: ['여기어때 파트너센터 로그인 세션 쿠키', '파트너 ID'], env: ['YEOGI_PARTNER_ID', 'YEOGI_PARTNER_SESSION_COOKIE'], note: '예약 목록 페이지 스크래핑 훅. 공식 API가 있으면 YEOGI_API_KEY 경로로 교체' },
    ],
    openClose: { method: '파트너센터 브라우저 자동화 (Playwright)', needs: ['파트너센터 계정 ID/비밀번호 (설정 탭 입력)', '브라우저 실행기 위치 (모텔 PC 또는 haemil 서버 권장)'] },
  },
  {
    channel: 'nol', name: '놀 (NOL/야놀자)',
    paths: [
      { method: '파트너센터 세션/쿠키 동기화', needs: ['놀 파트너센터 로그인 세션 쿠키', '파트너 ID'], env: ['NOL_PARTNER_ID', 'NOL_PARTNER_SESSION_COOKIE'], note: '예약 목록 페이지 스크래핑 훅. 공식 API가 있으면 NOL_API_KEY 경로로 교체' },
    ],
    openClose: { method: '파트너센터 브라우저 자동화 (Playwright)', needs: ['파트너센터 계정 ID/비밀번호 (설정 탭 입력)', '브라우저 실행기 위치 (모텔 PC 또는 haemil 서버 권장)'] },
  },
  {
    channel: 'kkulstay', name: '꿀스테이',
    paths: [
      { method: '파트너센터 세션/쿠키 동기화', needs: ['꿀스테이 파트너센터 로그인 세션 쿠키', '파트너 ID'], env: ['KKULSTAY_PARTNER_ID', 'KKULSTAY_PARTNER_SESSION_COOKIE'], note: '예약 목록 페이지 스크래핑 훅. 공식 API가 있으면 KKULSTAY_API_KEY 경로로 교체' },
    ],
  },
];

class OtaAdapter extends ChannelAdapter {
  constructor(def) { super(def.id, def.name, def.env); }
  // 파트너센터 세션/쿠키 기반 스크래핑 훅 진입점 (스텁).
  // 실제 구현: 세션 쿠키로 예약 목록 페이지를 가져와 파싱한다.
  async listBookingsViaSession() {
    const cookieVar = this.envVarNames.find((k) => k.endsWith('_SESSION_COOKIE'));
    if (!cookieVar || !process.env[cookieVar]) {
      throw new NotConfiguredError(this.channelId, cookieVar || 'PARTNER_SESSION_COOKIE');
    }
    return { configured: true, dryRun: true, source: 'portal-session', note: '파트너센터 스크래핑 스텁 — 페이지 파싱 구현 필요', bookings: [] };
  }
}

// 아고다: Gmail 예약 메일 + ICS 경로가 있다.
class AgodaAdapter extends OtaAdapter {
  get gmailConfigured() {
    return Boolean(process.env.AGODA_GMAIL_OAUTH_CLIENT_ID && process.env.AGODA_GMAIL_REFRESH_TOKEN);
  }
  // Gmail 예약 확인 메일을 가져와 예약 후보로 파싱하는 진입점 (스텁).
  // 실제 구현: Gmail API messages.list(아고다 예약 메일) → 본문/.ics 첨부 파싱.
  async listBookingsViaGmail() {
    if (!this.gmailConfigured) {
      throw new NotConfiguredError('agoda', 'AGODA_GMAIL_OAUTH_CLIENT_ID, AGODA_GMAIL_REFRESH_TOKEN');
    }
    return { configured: true, dryRun: true, source: 'gmail', note: 'Gmail 예약 메일 파싱 스텁 — 메일 조회/파싱 구현 필요', bookings: [] };
  }
}

// Google Calendar — two real paths, both need owner-supplied config:
//  1) .ics URL (공개/비공개 캘린더의 .ics 주소): GOOGLE_CALENDAR_ICS_URL
//     -> fetch -> parseIcs -> candidate events (never auto-confirmed).
//  2) Calendar API (OAuth): GOOGLE_CALENDAR_ID + GOOGLE_OAUTH_CLIENT_ID/SECRET
//     -> events.list/insert/update/delete (stub: configured check only).
class GoogleCalendarAdapter extends ChannelAdapter {
  constructor() {
    super('google', 'Google Calendar', []);
    this.icsUrl = process.env.GOOGLE_CALENDAR_ICS_URL || '';
    this.calendarId = process.env.GOOGLE_CALENDAR_ID || '';
  }
  get configured() { return Boolean(this.icsUrl || (this.calendarId && process.env.GOOGLE_OAUTH_CLIENT_ID)); }
  status() {
    return {
      channel: 'google', name: 'Google Calendar',
      configured: this.configured,
      mode: !this.configured ? 'not-configured' : this.icsUrl ? 'ics-url' : 'api-oauth',
      detail: !this.configured
        ? '미설정 — GOOGLE_CALENDAR_ICS_URL 또는 GOOGLE_CALENDAR_ID + GOOGLE_OAUTH_CLIENT_ID 필요'
        : this.icsUrl ? '.ics URL로 가져오기 가능 (읽기 전용 후보)' : 'Calendar API OAuth 설정됨 (구현은 스텁)',
    };
  }
  async fetchIcsEvents() {
    if (!this.icsUrl) throw new NotConfiguredError('google', 'GOOGLE_CALENDAR_ICS_URL');
    const res = await fetch(this.icsUrl);
    if (!res.ok) throw new Error(`Google Calendar .ics 가져오기 실패: HTTP ${res.status}`);
    return parseIcs(await res.text());
  }
  async listBookings() {
    if (!this.configured) throw new NotConfiguredError('google', 'GOOGLE_CALENDAR_ICS_URL 또는 GOOGLE_CALENDAR_ID');
    if (this.icsUrl) return { configured: true, dryRun: true, source: 'ics-url', events: await this.fetchIcsEvents() };
    return { configured: true, dryRun: true, source: 'api-oauth', note: 'Calendar API events.list 스텁 — OAuth 토큰 교환 구현 필요', events: [] };
  }
  // 캘린더 이벤트 제목 업데이트 진입점 (assign-room에서 호출).
  // 실제 구현: Calendar API events.update(eventId, {summary: newTitle}).
  // .ics URL 경로만 설정된 경우 제목 업데이트는 불가하다 (읽기 전용).
  async updateEventTitle(eventId, newTitle) {
    if (!this.calendarId || !process.env.GOOGLE_OAUTH_CLIENT_ID) {
      throw new NotConfiguredError('google', 'GOOGLE_CALENDAR_ID + GOOGLE_OAUTH_CLIENT_ID (제목 업데이트는 API 경로 필요)');
    }
    return { configured: true, dryRun: true, applied: false, eventId, newTitle, note: 'Calendar API events.update 스텁 — OAuth 토큰 교환 구현 필요' };
  }
}

function createAdapters() {
  const adapters = {};
  for (const def of OTA_DEFS) adapters[def.id] = def.id === 'agoda' ? new AgodaAdapter(def) : new OtaAdapter(def);
  adapters.google = new GoogleCalendarAdapter();
  adapters.manual = new ChannelAdapter('manual', '직접/전화', []); // 수기 입력, 외부 연동 없음
  return adapters;
}

// Dry-run sync summary for all channels. Never applies prices or closes
// channels; each adapter reports configured/not-configured.
async function syncAll(adapters) {
  const results = {};
  for (const [id, ad] of Object.entries(adapters)) {
    try {
      const r = await ad.listBookings('2026-12-11', '2026-12-25');
      results[id] = { ...ad.status(), sync: 'ok', dryRun: true, count: (r.bookings || r.events || []).length };
    } catch (err) {
      results[id] = { ...ad.status(), sync: 'skipped', dryRun: true, reason: err.message };
    }
  }
  return { dryRun: true, applied: false, results };
}

module.exports = { ChannelAdapter, OtaAdapter, AgodaAdapter, GoogleCalendarAdapter, BrowserExecutor, NotConfiguredError, OTA_DEFS, CHANNEL_SPECS, CHANNEL_OPEN_CLOSE_SPECS, EXECUTOR_LOCATIONS, createAdapters, syncAll };
