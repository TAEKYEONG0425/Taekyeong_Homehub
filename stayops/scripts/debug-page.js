// 디버그: 한 채널의 파트너센터로 접속해 URL/제목/본문 앞부분만 출력한다.
//   node scripts/debug-page.js yeogi
'use strict';
const cdp = require('../lib/channels/executor/cdp');
const pageAgent = require('../lib/channels/executor/page-agent');
const sites = require('../lib/channels/executor/sites');

(async () => {
  const id = process.argv[2] || 'yeogi';
  const site = sites.byId(id);
  const page = await cdp.launch({ userDataDir: `/tmp/debug-profile-${id}`, log: console.log });
  try {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: pageAgent.SOURCE });
    await page.eval(pageAgent.SOURCE);
    const url = await page.goto(site.partnerUrl, { settleMs: 3000 });
    const info = await page.eval(`({url: location.href, title: document.title, text: document.body.innerText.slice(0, 600), html: document.body.innerHTML.slice(0, 300)})`);
    console.log(JSON.stringify({ finalUrl: url, ...info }, null, 2));
    const shot = await page.screenshot(`/tmp/debug-${id}.png`);
    console.log('screenshot:', shot);
  } finally {
    await page.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
