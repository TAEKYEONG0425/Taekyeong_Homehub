#!/usr/bin/env node
// StayOps — 채널 실행기 손보기 CLI.
//
//   node scripts/channel-login.js --check                # 5곳 세션 상태만 확인
//   node scripts/channel-login.js --check --channel yeogi
//   node scripts/channel-login.js --login yeogi          # data/channel-secrets.json 의 아이디/비번으로 1회 로그인
//   node scripts/channel-login.js --read yeogi --month 2026-12   # 한 달 현황 읽기(JSON)
//   node scripts/channel-login.js --read naver --month 2026-12   # 네이버는 공개 달력으로 읽기
//   node scripts/channel-login.js --import-state nol --file ./nol-state.json   # 외부 PC에서 로그인해 뺀 쿠키/storageState 넣기
//
// 로그인 정보는 data/channel-secrets.json(권한 600, GitHub 미포함)에서만 읽는다.
// 세션 파일은 data/sessions/<채널>.json (권한 600, GitHub 미포함)에 둔다 — 값은 출력하지 않고 개수만 보여 준다.
'use strict';
const fs = require('fs');
const path = require('path');
const executor = require('../lib/channels/executor');
const sites = require('../lib/channels/executor/sites');
const cdp = require('../lib/channels/executor/cdp');
const pageAgent = require('../lib/channels/executor/page-agent');

function parseArgs(argv) {
  const out = { check: false, channel: null, login: null, read: null, month: null, headless: true, json: false, importState: null, file: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') out.check = true;
    else if (a === '--channel') out.channel = argv[++i];
    else if (a === '--login') out.login = argv[++i];
    else if (a === '--read') out.read = argv[++i];
    else if (a === '--month') out.month = argv[++i];
    else if (a === '--headed') out.headless = false;
    else if (a === '--json') out.json = true;
    else if (a === '--import-state') out.importState = argv[++i];
    else if (a === '--file') out.file = argv[++i];
    else if (a === '--help' || a === '-h') { out.help = true; }
    else { console.error(`알 수 없는 인자: ${a}`); process.exit(2); }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 12).join('\n'));
    return;
  }
  const dataDir = executor.defaultDataDir();
  const secrets = executor.readSecrets(dataDir);
  const today = new Date();
  const month = args.month || `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const ids = args.channel ? [args.channel] : sites.LIST.map((s) => s.id);

  if (args.check) {
    const results = [];
    for (const id of ids) {
      const r = await executor.checkSession(id, { headless: args.headless, dataDir });
      results.push(r);
      console.log(`${r.ok ? '✅' : '❌'} ${r.name || id}: ${r.ok ? '로그인됨' : (r.error || '세션 없음')}`);
    }
    if (args.json) console.log(JSON.stringify(results, null, 2));
    return;
  }

  if (args.login) {
    const site = sites.byId(args.login);
    if (!site) { console.error(`없는 채널: ${args.login}`); process.exit(2); }
    const cred = secrets[args.login] || {};
    if (!cred.loginId || !cred.password) {
      console.error(`${site.name}: data/channel-secrets.json 에 loginId/password 가 없습니다.`);
      process.exit(1);
    }
    const page = await cdp.launch({ userDataDir: executor.profileDir(dataDir, args.login), headless: args.headless });
    try {
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: pageAgent.SOURCE });
      await page.eval(pageAgent.SOURCE);
      const r = await site.login(page, { loginId: cred.loginId, password: cred.password });
      console.log(r && r.ok ? `✅ ${site.name} 로그인 완료` : `❌ ${site.name} 로그인 실패: ${(r && r.reason) || ''}`);
      process.exitCode = r && r.ok ? 0 : 1;
    } finally { await page.close(); }
    return;
  }

  // 외부 PC(사장님 브라우저)에서 로그인해 내보낸 쿠키/storageState JSON 을 실행기 세션으로 넣는다.
  //  - Cloudflare Turnstile 이 실행기 IP/헤드리스에서 막힐 때 쓰는 우회로.
  //  - 값은 화면에 찍지 않고, 쿠키 개수·도메인만 보여 준다.
  if (args.importState) {
    const site = sites.byId(args.importState);
    if (!site) { console.error(`없는 채널: ${args.importState}`); process.exit(2); }
    if (!args.file) { console.error('--file <쿠키/storageState JSON 경로> 가 필요합니다.'); process.exit(2); }
    let json;
    try { json = JSON.parse(fs.readFileSync(args.file, 'utf8')); }
    catch (err) { console.error(`세션 파일을 읽지 못했습니다: ${err.message}`); process.exit(1); }
    const norm = cdp.normalizeStorageState(json);
    if (!norm.cookies.length && !norm.origins.length) {
      console.error('쿠키가 하나도 없습니다 — Playwright storageState({cookies:[…]}) 또는 쿠키 편집기 내보내기(배열) 파일인지 확인해 주세요.');
      process.exit(1);
    }
    const dir = path.join(dataDir, 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${args.importState}.json`);
    fs.writeFileSync(target, JSON.stringify(json, null, 2), { mode: 0o600 });
    try { fs.chmodSync(target, 0o600); } catch (_) { /* 무시 */ }
    const domains = [...new Set(norm.cookies.map((c) => c.domain))].slice(0, 8).join(', ');
    console.log(`✅ ${site.name}: 세션 저장 ${target}`);
    console.log(`   쿠키 ${norm.cookies.length}개 (${domains || '-'}) · localStorage origin ${norm.origins.length}개 · 권한 600`);
    console.log('   다음 실행부터 실행기가 이 세션을 먼저 넣고 시작합니다.');
    return;
  }

  if (args.read) {
    const site = sites.byId(args.read);
    if (!site) { console.error(`없는 채널: ${args.read}`); process.exit(2); }
    const page = await cdp.launch({ userDataDir: executor.profileDir(dataDir, args.read), headless: args.headless });
    try {
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: pageAgent.SOURCE });
      await page.eval(pageAgent.SOURCE);
      const read = await site.readMonth(page, { month });
      console.log(JSON.stringify(read, null, 2));
      process.exitCode = read.ok ? 0 : 1;
    } finally { await page.close(); }
    return;
  }

  console.error('무엇을 할지 정해 주세요: --check | --login <채널> | --read <채널> --month YYYY-MM | --import-state <채널> --file <JSON>');
  process.exit(2);
}

main().catch((err) => { console.error(err && err.stack ? err.stack : String(err)); process.exit(1); });
