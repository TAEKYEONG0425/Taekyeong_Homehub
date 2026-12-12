#!/usr/bin/env node
// StayOps — 캘린더 이벤트를 서버로 밀어 넣는 도우미(주기 동기화용).
//
// gog 가 읽은 구글 캘린더 이벤트(JSON)를 POST /api/calendar/sync 로 보낸다.
// 서버가 추가/갱신/취소를 알아서 맞추므로, 같은 파일을 몇 번 보내도 안전하다.
//
// 사용 예 (haemil 서버 안에서):
//   gog --readonly calendar events <CALENDAR_ID> --from 2026-12-01T00:00:00+09:00 \
//     --to 2027-02-01T00:00:00+09:00 --all-pages --max 500 --results-only \
//     --select id,summary,start,end > /tmp/haemil-events.json
//   node /home/ubuntu/stayops/scripts/push-calendar.js \
//     --file /tmp/haemil-events.json --window 2026-12-01,2027-02-01 \
//     --url http://127.0.0.1:3000 --token-file /home/ubuntu/.stayops-bridge-token
//
// 옵션:
//   --file <경로>        이벤트 JSON (배열, 또는 gog 결과 봉투 {data:{result:{items|[...]}}})
//   --window <from,to>   취소 판정 구간(YYYY-MM-DD). 이 구간 밖 예약은 취소하지 않는다.
//   --url <주소>         기본 http://127.0.0.1:3000
//   --token <토큰> 또는 --token-file <경로>   브리지 토큰
//   --remove-mock        샘플 예약(source='mock')을 지운다(실데이터 전환 1회).
//   --dry-run            서버에 계산만 시키고 저장하지 않는다.
//   --quiet
'use strict';
const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const out = { file: null, window: null, url: process.env.STAYOPS_URL || 'http://127.0.0.1:3000',
    token: null, tokenFile: null, removeMock: false, dryRun: false, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const next = () => argv[++i];
    if (a === '--file') out.file = next();
    else if (a === '--window') out.window = next();
    else if (a === '--url') out.url = next();
    else if (a === '--token') out.token = next();
    else if (a === '--token-file') out.tokenFile = next();
    else if (a === '--remove-mock') out.removeMock = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--help' || a === '-h') { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]); process.exit(0); }
    else { console.error(`알 수 없는 인자: ${a}`); process.exit(2); }
  }
  return out;
}

// gog 결과는 여러 모양으로 온다: 배열 / {data:{result:[...]}} / {data:{result:{items:[...]}}} /
// {items:[...]}. 모두 events 배열로 푼다.
function extractEvents(raw) {
  const looksLikeArray = (v) => Array.isArray(v);
  const pick = (v) => (v && Array.isArray(v.items) ? v.items : (looksLikeArray(v) ? v : null));
  if (looksLikeArray(raw)) return raw;
  const candidates = [raw && raw.events, raw && raw.data && raw.data.result, raw && raw.result, raw && raw.items, raw];
  for (const c of candidates) { const got = pick(c); if (got) return got; }
  throw new Error('이벤트 배열을 찾지 못했습니다. gog 결과 형식을 확인하세요.');
}

function normalize(ev, i) {
  const id = ev.id || ev.iCalUID || `evt-${i}`;
  const summary = ev.summary != null ? ev.summary : (ev.title || '');
  const start = ev.start != null ? ev.start : ev.startDate;
  const end = ev.end != null ? ev.end : ev.endDate;
  // 일반 일정(예약이 아닌 점검·청소·비품 일정)은 설명·장소도 화면에 보여 준다.
  // 연장·예약 일정은 제목으로 걸러지므로 설명은 그대로 따라가기만 한다.
  const location = ev.location != null ? ev.location : undefined;
  const description = ev.description != null ? ev.description : undefined;
  return { id, summary, start, end, ...(location === undefined ? {} : { location }), ...(description === undefined ? {} : { description }) };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.file) { console.error('--file 이 필요합니다.'); process.exit(2); }
  const token = opts.token || process.env.STAYOPS_BRIDGE_TOKEN
    || fs.readFileSync(opts.tokenFile || '/workspace/.secrets/stayops-bridge-token', 'utf8').trim();
  if (!token) { console.error('브리지 토큰이 없습니다.'); process.exit(2); }
  const raw = JSON.parse(fs.readFileSync(path.resolve(opts.file), 'utf8'));
  const events = extractEvents(raw).map(normalize);
  const body = { events, dryRun: Boolean(opts.dryRun) };
  if (opts.removeMock) body.removeMock = true;
  if (opts.window) {
    const [from, to] = String(opts.window).split(',').map(s => s.trim());
    if (!from || !to) { console.error('--window 는 from,to 형식입니다.'); process.exit(2); }
    body.window = { from, to };
  }
  const res = await fetch(opts.url.replace(/\/$/, '') + '/api/calendar/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-stayops-bridge': token },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!opts.quiet) console.log(JSON.stringify({ status: res.status, ...data }, null, 2));
  if (!res.ok) process.exit(1);
}

if (require.main === module) main().catch(err => { console.error(err.message); process.exit(1); });
module.exports = { extractEvents, normalize };
