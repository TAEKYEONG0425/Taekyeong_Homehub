// StayOps — 로컬 실행기 드라이버(worker.js --driver 용).
//
//   node bridge/worker.js --allow-live --driver bridge/driver-local.js --interval 20
//
// worker.js 가 큐에서 가져온 작업을 이 드라이버로 넘기면, 이 파일이
// lib/channels/executor 를 불러 headless Chrome 으로 파트너센터를 실제로 다룬다.
//
// 환경변수 (2026-12-12 추가 — 놀 Cloudflare Turnstile · 여기어때 로그인 실패 대응)
//   STAYOPS_HEADLESS=0                 헤드리스 대신 헤드풀(화면 있는) 크롬. X 서버가 없으면 xvfb-run 으로 실행:
//                                        xvfb-run -a node bridge/worker.js --allow-live --driver bridge/driver-local.js
//   STAYOPS_STORAGE_STATE=<경로>       외부 PC에서 로그인해 추출한 쿠키/storageState JSON(파일 또는 디렉터리).
//                                        디렉터리면 <채널>.json 을 찾는다. 기본: data/sessions/<채널>.json
//   STAYOPS_CHROME=<경로>              크롬 실행 파일(기본 /usr/bin/google-chrome)
//   STAYOPS_CHROME_EXTRA_ARGS="..."    추가 크롬 인자(공백 구분)
//   STAYOPS_USER_AGENT / STAYOPS_LOCALE 현실적인 UA·언어(기본 Windows Chrome UA, ko-KR)
//   STAYOPS_HOME_AGENT_ENABLED=1|auto   집 PC 에이전트가 붙어 있으면 그 크롬(집 회선·실제 프로필)을 쓴다.
//                                        =require 면 집 PC 만(끊기면 작업을 시작하지 않는다). 미설정=로컬 크롬.
//   STAYOPS_SERVER_URL                  집 PC 터널이 있는 StayOps 서버 주소(기본 http://127.0.0.1:$PORT).
//
// 자동으로 켜지는 것: --disable-blink-features=AutomationControlled, navigator.webdriver 숨김.
'use strict';
const executor = require('../lib/channels/executor');

function envBool(name) {
  const v = process.env[name];
  if (v == null) return null;
  return !/^(0|false|no|off)$/i.test(String(v).trim());
}

function optionsFromEnv(extra = {}) {
  const extraArgs = String(process.env.STAYOPS_CHROME_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);
  const homeAgentRaw = process.env.STAYOPS_HOME_AGENT_ENABLED;
  return {
    allowWrite: true,
    headless: envBool('STAYOPS_HEADLESS') === false ? false : true,
    chromePath: process.env.STAYOPS_CHROME || undefined,
    storageStatePath: process.env.STAYOPS_STORAGE_STATE || undefined,
    userAgent: process.env.STAYOPS_USER_AGENT || undefined,
    locale: process.env.STAYOPS_LOCALE || undefined,
    extraArgs,
    // 집 PC 원격 크롬(선택) — 미설정이면 예전처럼 서버 로컬 크롬만 쓴다.
    homeAgent: homeAgentRaw == null
      ? undefined
      : { enabled: homeAgentRaw, baseUrl: process.env.STAYOPS_SERVER_URL || undefined },
    log: (m) => { if (process.env.STAYOPS_BRIDGE_VERBOSE === '1') console.log(m); },
    ...extra,
  };
}

module.exports = {
  name: 'stayops-executor',
  optionsFromEnv,
  async execute(job, { sessions } = {}) {
    // 작업에 실린 값(세션 보유 여부 등)보다 드라이버 환경이 우선이다.
    const opts = optionsFromEnv();
    const result = await executor.runJob(job, opts);
    return {
      ok: Boolean(result && result.ok),
      applied: Boolean(result && result.applied),
      evidence: (result && result.evidence) || null,
      error: (result && result.error) || null,
    };
  },
};
