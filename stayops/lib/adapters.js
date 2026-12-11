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
// 키 이름은 자리 표시자이며, 실제 발급받은 키 이름에 맞게 바꾸면 된다.
const OTA_DEFS = [
  { id: 'naver', name: '네이버', env: ['NAVER_PARTNER_ID', 'NAVER_API_KEY'] },
  { id: 'yeogi', name: '여기어때', env: ['YEOGI_PARTNER_ID', 'YEOGI_API_KEY'] },
  { id: 'nol', name: '놀 (NOL)', env: ['NOL_PARTNER_ID', 'NOL_API_KEY'] },
  { id: 'kkulstay', name: '꿀스테이', env: ['KKULSTAY_PARTNER_ID', 'KKULSTAY_API_KEY'] },
  { id: 'agoda', name: '아고다', env: ['AGODA_PARTNER_ID', 'AGODA_API_KEY'] },
];

class OtaAdapter extends ChannelAdapter {
  constructor(def) { super(def.id, def.name, def.env); }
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
}

function createAdapters() {
  const adapters = {};
  for (const def of OTA_DEFS) adapters[def.id] = new OtaAdapter(def);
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

module.exports = { ChannelAdapter, OtaAdapter, GoogleCalendarAdapter, NotConfiguredError, OTA_DEFS, createAdapters, syncAll };
