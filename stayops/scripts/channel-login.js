#!/usr/bin/env node
// StayOps — 채널 실행기 손보기 CLI.
//
//   node scripts/channel-login.js --check                # 5곳 세션 상태만 확인
//   node scripts/channel-login.js --check --channel yeogi
//   node scripts/channel-login.js --login yeogi          # data/channel-secrets.json 의 아이디/비번으로 1회 로그인
//   node scripts/channel-login.js --read yeogi --month 2026-12   # 한 달 현황 읽기(JSON)
//   node scripts/channel-login.js --read naver --month 2026-12   # 네이버는 공개 달력으로 읽기
//
// 로그인 정보는 data/channel-secrets.json(권한 600, GitHub 미포함)에서만 읽는다.
'use strict';
const fs = require('fs');
const path = require('path');
const executor = require('../lib/channels/executor');
const sites = require('../lib/channels/executor/sites');
const cdp = require('../lib/channels/executor/cdp');
const pageAgent = require('../lib/channels/executor/page-agent');

function parseArgs(argv) {
  const out = { check: false, channel: null, login: null, read: null, month: null, headless: true, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') out.check = true;
    else if (a === '--channel') out.channel = argv[++i];
    else if (a === '--login') out.login = argv[++i];
    else if (a === '--read') out.read = argv[++i];
    else if (a === '--month') out.month = argv[++i];
    else if (a === '--headed') out.headless = false;
    else if (a === '--json') out.json = true;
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

  console.error('무엇을 할지 정해 주세요: --check | --login <채널> | --read <채널> --month YYYY-MM');
  process.exit(2);
}

main().catch((err) => { console.error(err && err.stack ? err.stack : String(err)); process.exit(1); });
