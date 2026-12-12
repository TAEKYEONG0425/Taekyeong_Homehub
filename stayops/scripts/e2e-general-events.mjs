#!/usr/bin/env node
/**
 * StayOps — '캘린더 일정'(구글 캘린더 일반 일정) 카드 + 주간 달력 날짜 클릭 연동 E2E.
 *
 * 확인하는 것 (태경님 2026-12-12, 금콩 경유):
 *   ① 메모 카드 바로 위에 '캘린더 일정' 카드가 있고, 선택한 날짜의 일반 일정만 보인다
 *   ② 주간 달력에서 다른 날짜를 누르면 **호실 카드판·미배정·일반 일정이 모두 그 날짜로 즉시 바뀐다**
 *   ③ 예약 일정·연장 표시 일정은 이 카드에 나오지 않는다
 *   ④ 폴드7 접힘(390px)·펼침(673px) 폭에서 레이아웃이 깨지지 않는다
 *
 * 쓰는 법 (플레이라이트가 있는 곳에서):
 *   node scripts/e2e-general-events.mjs --out /workspace/downloads/stayops-general-events/preview
 *   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/e2e-general-events.mjs
 * 플레이라이트가 없으면 SKIP 하고 0으로 끝난다(일반 npm test 는 이 파일을 돌리지 않는다).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, '..');
const PORT = Number(process.env.PORT || 3610);
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = 'e2e-general-events-secret';
const argOut = process.argv.indexOf('--out');
const OUT = argOut > 0 && process.argv[argOut + 1]
  ? path.resolve(process.argv[argOut + 1])
  : path.resolve(ROOT, '..', 'downloads', 'stayops-general-events', 'preview');

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const tries = [process.env.PLAYWRIGHT_MODULE, 'playwright', '/workspace/tools/pw/node_modules/playwright']
    .filter(Boolean);
  for (const t of tries) {
    try { for (const p of ['chromium', 'chromiumExecutablePath']) { /* probe */ } return require(t); } catch (_) { /* 다음 후보 */ }
  }
  return null;
}

const addDays = (s, n) => {
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
};
const md = s => `${Number(String(s).slice(5, 7))}/${Number(String(s).slice(8))}`;

const problems = [];
function check(ok, label, detail) {
  if (ok) { console.log(`  ✓ ${label}`); return; }
  problems.push(`${label}${detail ? ' — ' + detail : ''}`);
  console.log(`  ✗ ${label}${detail ? ' — ' + detail : ''}`);
}

async function waitUp() {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) { /* 아직 */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('stayops server did not start');
}

async function main() {
  const pw = loadPlaywright();
  if (!pw) {
    console.log('SKIP — playwright 모듈을 찾지 못했습니다 (PLAYWRIGHT_MODULE 로 지정하세요).');
    return;
  }
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-e2e-gen-'));
  const stateFile = path.join(tmp, 'state.json');
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), STATE_FILE: stateFile, STAYOPS_CAL_WEBHOOK_SECRET: SECRET, STAYOPS_BRIDGE_TOKEN: 'e2e' },
    stdio: 'ignore',
  });
  let browser = null;
  try {
    await waitUp();
    const today = (await (await fetch(BASE + '/api/status')).json()).today;
    const tomorrow = addDays(today, 1);
    const twoDays = addDays(today, 2);

    // 캘린더 동기화(실제 Apps Script 가 보내는 모양) — 예약·연장·일반 일정을 한 번에
    const events = [
      { id: 'BK1', summary: '306디럭스-황선민(때)도', start: today, end: tomorrow },
      { id: 'BK2', summary: '미니-윤승주(때)차', start: tomorrow, end: twoDays },
      { id: 'GE1', summary: '보일러 점검', start: today, end: tomorrow, location: '3층 기계실', description: '오전 10시 업체 방문' },
      { id: 'GE2', summary: '업체 미팅', start: `${today}T14:00:00+09:00`, end: `${today}T15:00:00+09:00` },
      { id: 'GE3', summary: '전체 청소', start: tomorrow, end: addDays(today, 4) },
      { id: 'XE1', summary: '301호 연장 1시간 30분 결제필요', start: tomorrow, end: twoDays },
    ];
    const syncRes = await fetch(BASE + '/api/calendar/webhook-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stayops-Cal-Secret': SECRET },
      body: JSON.stringify({ window: { from: addDays(today, -7), to: addDays(today, 30) }, events }),
    });
    const syncBody = await syncRes.json();
    console.log(`동기화: 예약 ${syncBody.counts.created}건 생성 · 일반 일정 ${syncBody.generalEvents.saved}건 저장 (오늘 ${today})`);
    check(syncBody.generalEvents.saved === 3, '일반 일정 3건 저장(연장·예약 제외)', JSON.stringify(syncBody.generalEvents));

    browser = await pw.chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    page.on('pageerror', e => problems.push('브라우저 오류: ' + e.message));
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('#calEventsList .ce-item').length > 0, null, { timeout: 15000 });
    await page.waitForTimeout(400);

    // ① 카드 자리 — 메모 바로 위
    const order = await page.evaluate(() => {
      const card = document.querySelector('#calEventsCard');
      const memo = document.querySelector('#memoCard');
      if (!card || !memo) return null;
      const rel = card.compareDocumentPosition(memo);
      return { before: !!(rel & Node.DOCUMENT_POSITION_FOLLOWING), nextSiblingTag: card.nextElementSibling ? card.nextElementSibling.id : null, bottom: card.getBoundingClientRect().bottom, memoTop: memo.getBoundingClientRect().top };
    });
    check(!!order && order.before && order.bottom <= order.memoTop + 1, '캘린더 일정 카드가 메모 카드 바로 위에 있다', JSON.stringify(order));

    // ② 오늘 일반 일정 — 종일 먼저, 시각 일정 배지 14:00~15:00, 예약·연장은 없음
    const todayList = await page.evaluate(() => ({
      badge: (document.querySelector('#calEventsBadge') || {}).textContent,
      sub: (document.querySelector('#calEventsSub') || {}).textContent,
      rows: [...document.querySelectorAll('#calEventsList .ce-item')].map(li => ({
        when: li.querySelector('.ce-when').textContent.trim(),
        title: li.querySelector('.ce-title').textContent.trim(),
        meta: (li.querySelector('.ce-meta') || {}).textContent || '',
      })),
    }));
    check(todayList.badge === `${md(today)} · 2건`, '머리 배지에 날짜·건수', todayList.badge);
    check(todayList.rows.map(r => r.title).join('|') === '보일러 점검|업체 미팅', '오늘 일정 2건(종일 먼저)', JSON.stringify(todayList.rows));
    check(todayList.rows[0].when === '종일' && todayList.rows[1].when === '14:00~15:00', '종일·시간 배지', JSON.stringify(todayList.rows.map(r => r.when)));
    check(/3층 기계실/.test(todayList.rows[0].meta), '장소 표시', todayList.rows[0].meta);
    check(!todayList.rows.some(r => /연장|디럭스-/.test(r.title)), '예약·연장 일정은 카드에 없다');
    await page.screenshot({ path: path.join(OUT, `general-events-390-today-${today}.png`), fullPage: false });
    await page.locator('#calEventsCard').screenshot({ path: path.join(OUT, `card-390-${today}.png`) });

    // ③ 다른 날짜 클릭 — 호실 카드판·미배정·일반 일정이 모두 그 날짜로
    const boardBefore = await page.evaluate(() => ({
      sub: (document.querySelector('#boardSub') || {}).textContent,
      text: (document.querySelector('#roomBoard') || {}).innerText,
      un: (document.querySelector('#unassignedCount') || {}).textContent,
      scrollY: window.scrollY,
    }));
    await page.click(`.wday[data-day="${tomorrow}"]`);
    await page.waitForFunction(d => (document.querySelector('#calEventsBadge') || {}).textContent.startsWith(d), md(tomorrow), { timeout: 10000 });
    await page.waitForTimeout(900); // 부드러운 스크롤이 끝날 때까지
    const after = await page.evaluate(() => ({
      badge: (document.querySelector('#calEventsBadge') || {}).textContent,
      titles: [...document.querySelectorAll('#calEventsList .ce-item .ce-title')].map(e => e.textContent.trim()),
      boardSub: (document.querySelector('#boardSub') || {}).textContent,
      boardText: (document.querySelector('#roomBoard') || {}).innerText,
      boardJumped: !!document.querySelector('.board-card.date-jump'),
      scrollY: window.scrollY,
      selected: (document.querySelector('.wday.selected') || {}).dataset ? document.querySelector('.wday.selected').dataset.day : null,
    }));
    check(after.selected === tomorrow, '달력 선택일이 클릭한 날짜로 바뀐다', String(after.selected));
    check(after.boardSub && after.boardSub.startsWith(md(tomorrow)), '호실 카드판이 그 날짜로 갱신', `${boardBefore.sub} → ${after.boardSub}`);
    check(after.boardText !== boardBefore.text, '호실 카드 내용이 그 날짜 것으로 바뀐다');
    check(after.boardJumped || after.scrollY > boardBefore.scrollY, '카드판으로 화면이 따라간다', `scrollY ${boardBefore.scrollY} → ${after.scrollY}`);
    check(after.badge === `${md(tomorrow)} · 1건`, '일반 일정 카드도 그 날짜로', after.badge);
    check(after.titles.join('|') === '전체 청소', '클릭한 날의 일반 일정만', after.titles.join('|'));
    await page.screenshot({ path: path.join(OUT, `general-events-390-${tomorrow}.png`), fullPage: false });

    // ④ 폴드7 펼침(673px)
    await page.setViewportSize({ width: 673, height: 900 });
    await page.waitForTimeout(400);
    const overflow = await page.evaluate(() => ({
      docW: document.documentElement.scrollWidth,
      winW: window.innerWidth,
      cardW: document.querySelector('#calEventsCard').getBoundingClientRect().width,
      listW: document.querySelector('#calEventsList').getBoundingClientRect().width,
    }));
    check(overflow.docW <= overflow.winW + 1, '673px 에서 가로 넘침 없음', JSON.stringify(overflow));
    await page.screenshot({ path: path.join(OUT, `general-events-673-${tomorrow}.png`), fullPage: false });
    await page.locator('#calEventsCard').screenshot({ path: path.join(OUT, `card-673-${tomorrow}.png`) });

    // ⑤ 빈 날 — 한 줄짜리 빈 안내(카드가 사라지지 않는다)
    const emptyDay = addDays(today, -2);
    const emptyApi = await page.evaluate(async d => (await fetch('/api/calendar-events?date=' + d).then(x => x.json())).count, emptyDay);
    check(emptyApi === 0, '일정 없는 날은 API 0건', String(emptyApi));
    await page.click(`.wday[data-day="${emptyDay}"]`);
    await page.waitForFunction(d => (document.querySelector('#calEventsBadge') || {}).textContent.startsWith(d), md(emptyDay), { timeout: 10000 });
    await page.waitForTimeout(400);
    const emptyUi = await page.evaluate(() => ({
      note: (document.querySelector('#calEventsList .ce-empty') || {}).textContent || '',
      items: document.querySelectorAll('#calEventsList .ce-item').length,
      badge: (document.querySelector('#calEventsBadge') || {}).textContent,
    }));
    check(!emptyUi.items && emptyUi.note.trim() === '등록된 일반 일정이 없습니다', '빈 날은 한 줄짜리 빈 안내', JSON.stringify(emptyUi));
    check(emptyUi.badge === `${md(emptyDay)} · 0건`, '빈 날 배지 0건', emptyUi.badge);
    await page.locator('#calEventsCard').screenshot({ path: path.join(OUT, `card-empty-673-${emptyDay}.png`) });

    console.log(problems.length ? `\n실패 ${problems.length}건:\n- ` + problems.join('\n- ') : '\nE2E 통과');
    console.log('미리보기:', OUT);
    if (problems.length) process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.kill();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
