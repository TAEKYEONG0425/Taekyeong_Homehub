// StayOps — 구글 캘린더 제목 실시간 반영 (Google Apps Script 웹앱 웹훅).
//
// haemil 서버에는 구글 OAuth가 없다. 그래서 예약 캘린더의 제목은 원래
// 30분 주기 백업(gog, scripts/stayops/flush-calendar-writes.py)이 큐를 읽어 고쳤다.
// 이 모듈은 그 대신 사장님 계정으로 배포한 Apps Script 웹앱에 바로 POST해서
// 호실 변경을 몇 초 안에 캘린더에 반영한다.
//
// 계약(Apps Script doPost):
//   요청  { secret, eventId, newSummary }
//   응답  { ok: true, eventId, title }        → 성공
//         { ok: false, error: 'event_not_found' | 'unauthorized' | ... }
//
//   * Apps Script는 POST에 302를 돌려주고 결과는 리다이렉트된 주소에 있다.
//     fetch의 redirect:'follow'로 따라가야 JSON을 받는다.
//
// 설정 우선순위 (위가 우선):
//   1) 환경변수 STAYOPS_CAL_WEBHOOK_URL / STAYOPS_CAL_WEBHOOK_SECRET
//   2) STAYOPS_CAL_WEBHOOK_CONFIG 가 가리키는 JSON 파일
//   3) state.json 옆 data/.cal-webhook.json  (gitignore된 data/ 안, chmod 600)
//   4) ~/.config/stayops-cal.json
//   파일 형식: { "url": "...", "secret": "..." }
// STAYOPS_CAL_WEBHOOK_DISABLED=1 이면 모든 설정을 무시하고 끈다(테스트·점검용).
//
// secret은 로그·API 응답에 절대 그대로 나가지 않는다(describe()는 마스킹만 준다).
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_TIMEOUT_MS = 4000;

function readJsonFile(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch (_) { return null; }
}

function normalizeConfig(obj, source) {
  if (!obj) return null;
  const url = String(obj.url || obj.webhookUrl || '').trim();
  const secret = String(obj.secret || obj.webhookSecret || '').trim();
  if (!url) return null;
  return { enabled: Boolean(url && secret), url, secret, source, requiresSecret: !secret };
}

// 설정을 찾는다. 없으면 { enabled:false, ... } — 웹훅 없이 기존 30분 큐로만 돈다.
function loadConfig({ stateFile, env = process.env, configFile = null } = {}) {
  if (String(env.STAYOPS_CAL_WEBHOOK_DISABLED || '') === '1') {
    return { enabled: false, url: null, secret: '', source: 'disabled' };
  }
  const envUrl = String(env.STAYOPS_CAL_WEBHOOK_URL || '').trim();
  const envSecret = String(env.STAYOPS_CAL_WEBHOOK_SECRET || '').trim();
  if (envUrl || envSecret) {
    const cfg = normalizeConfig({ url: envUrl, secret: envSecret }, 'env');
    return cfg || { enabled: false, url: envUrl || null, secret: '', source: 'env (incomplete)' };
  }
  const candidates = [];
  if (configFile) candidates.push(configFile);
  if (env.STAYOPS_CAL_WEBHOOK_CONFIG) candidates.push(env.STAYOPS_CAL_WEBHOOK_CONFIG);
  if (stateFile) candidates.push(path.join(path.dirname(stateFile), '.cal-webhook.json'));
  else candidates.push(path.join(__dirname, '..', 'data', '.cal-webhook.json'));
  try { candidates.push(path.join(os.homedir(), '.config', 'stayops-cal.json')); } catch (_) { /* no home */ }
  for (const file of candidates) {
    if (!file || !fs.existsSync(file)) continue;
    const cfg = normalizeConfig(readJsonFile(file), file);
    if (cfg) return cfg;
  }
  return { enabled: false, url: null, secret: '', source: 'none' };
}

// 인바운드(구글 캘린더 → StayOps) 요청을 검증할 secret.
// 아웃바운드 웹훅과 같은 값을 기본으로 쓰고, STAYOPS_CAL_WEBHOOK_SECRET 이 있으면 그것을 쓴다.
function inboundSecret(cfg, env = process.env) {
  const envSecret = String(env.STAYOPS_CAL_WEBHOOK_SECRET || '').trim();
  if (envSecret) return envSecret;
  return String((cfg && cfg.secret) || '').trim();
}

// 응답·로그용 요약 (secret 없음)
function describe(cfg) {
  if (!cfg) return { enabled: false, source: 'none' };
  let host = null;
  try { host = new URL(cfg.url).host; } catch (_) { host = null; }
  return {
    enabled: Boolean(cfg.enabled),
    source: cfg.source || 'none',
    host,
    urlTail: cfg.url ? String(cfg.url).slice(-12) : null,
  };
}

// calendarWrites 항목 하나를 Apps Script로 보낸다.
// 반환: { ok:true, status, data } 또는 { ok:false, status?, error, data? }
// 실패해도 throw하지 않는다 — 호출 측은 pending으로 남겨 30분 백업에 맡긴다.
//
// 두 종류의 쓰기를 보낸다.
//  1) 예약 제목(kind 없음/ 'title')  { secret, eventId, newSummary }
//  2) 호실 연장 노란 일정(kind:'extension')
//     { secret, action:'upsertExtension', eventId?, key:<bookingId>, date:'YYYY-MM-DD', summary, colorId:'5' }
//     { secret, action:'deleteExtension', eventId?, key:<bookingId>, date }
//     연장은 처음 만들 때는 eventId가 없다. Apps Script가 만들어서 돌려주는 eventId를
//     StayOps가 예약의 extension.calendarEventId에 저장하고, 다음 수정·삭제부터 그 id를 쓴다.
//  3) 새 예약 일정(kind:'create') — '+ 예약 추가'로 넣은 수기 예약을 해밀스테이 캘린더에
//     종일 일정으로 만든다 (태경님 2026-12-12).
//     { secret, action:'create', summary, date:'YYYY-MM-DD', endDate:'YYYY-MM-DD', allDay:true, description? }
//     → { ok:true, eventId, title, created:true }. 돌려받은 eventId를 예약의 calendarEventId에
//       바로 저장해 이후 방 이동·연장·입실취소도 같은 일정을 고친다.
//  4) 예약 일정 지우기(kind:'delete') — 미배정 예약을 휴지통으로 지울 때 그 캘린더 일정도 지운다
//     (태경님 2026-12-12). { secret, action:'deleteExtension', eventId, key:<예약ID>, date }
//     *이미 배포된 Apps Script도 eventId만 주면 그 일정을 지우는 deleteExtension을 갖고 있어
//       새로 배포하지 않아도 바로 동작한다(action 'delete'는 Code.gs의 같은 동작 별칭이다).
async function pushWrite(cfg, write, { fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!cfg || !cfg.enabled) return { ok: false, error: 'webhook_disabled' };
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'fetch_unavailable' };
  const kind = String((write && write.kind) || 'title');
  const eventId = String((write && write.eventId) || '').trim();
  const payload = { secret: cfg.secret };
  if (kind === 'delete') {
    // 예약 일정 삭제 — eventId로 바로 지운다(없으면 bookingId 표식으로 그 날에서 찾는다).
    const key = String((write && write.bookingId) || '').trim();
    if (!eventId && !key) return { ok: false, error: 'no_event_id' };
    payload.action = 'deleteExtension';
    if (eventId) payload.eventId = eventId;
    if (key) payload.key = key;
    if (write && write.date) payload.date = String(write.date).slice(0, 10);
  } else if (kind === 'extension') {
    const action = (write && write.action === 'delete') ? 'deleteExtension' : 'upsertExtension';
    const key = String((write && write.bookingId) || '').trim();
    if (!eventId && !key) return { ok: false, error: 'no_event_id' };
    payload.action = action;
    if (eventId) payload.eventId = eventId;
    if (key) payload.key = key;
    if (write && write.date) payload.date = String(write.date).slice(0, 10);
    if (action === 'upsertExtension') {
      const summary = String((write && (write.summary || write.newSummary)) || '');
      if (!summary) return { ok: false, error: 'no_new_summary' };
      payload.summary = summary;
      payload.colorId = String((write && write.colorId) || '5');
    }
  } else if (kind === 'create') {
    // 새 예약 일정 — eventId 없이 만들고, 만든 eventId를 돌려받는다.
    const summary = String((write && (write.summary || write.newSummary)) || '');
    if (!summary) return { ok: false, error: 'no_new_summary' };
    payload.action = 'create';
    payload.summary = summary;
    if (write && write.date) payload.date = String(write.date).slice(0, 10);
    if (write && write.endDate) payload.endDate = String(write.endDate).slice(0, 10);
    payload.allDay = true;
    if (write && write.description) payload.description = String(write.description);
  } else {
    if (!eventId) return { ok: false, error: 'no_event_id' };
    const newSummary = String((write && write.newSummary) || '');
    if (!newSummary) return { ok: false, error: 'no_new_summary' };
    payload.eventId = eventId;
    payload.newSummary = newSummary;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
  try {
    const res = await fetchImpl(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow', // Apps Script는 302로 응답을 돌려준다
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    let data = null;
    try { data = JSON.parse(text); } catch (_) { data = null; }
    if (data && data.ok === true) return { ok: true, status: res.status, data };
    const error = (data && data.error)
      ? String(data.error)
      : (res.ok ? 'unexpected_response' : `http_${res.status}`);
    return { ok: false, status: res.status, error, data };
  } catch (err) {
    const name = err && err.name;
    const error = name === 'AbortError' || name === 'TimeoutError' ? 'timeout' : String((err && err.message) || err);
    return { ok: false, error };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { loadConfig, describe, pushWrite, normalizeConfig, inboundSecret, DEFAULT_TIMEOUT_MS };
