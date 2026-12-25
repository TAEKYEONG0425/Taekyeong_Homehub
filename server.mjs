#!/usr/bin/env node
/**
 * taekyeong-homehub — 거실 홈허브(폰·태블릿) 백엔드.
 * 외부 패키지 없이 Node 18+ 표준 모듈만 쓴다.
 *
 *   node server.mjs
 *   PORT=8787 HA_BASE_URL=http://homeassistant.local:8123 HA_TOKEN=... node server.mjs
 */
import http from 'node:http';
import { loadConfig } from './lib/config.mjs';
import { createApp } from './lib/app.mjs';

const config = loadConfig(process.env);
const app = createApp({ config });
const server = http.createServer(app.handler);

server.listen(config.port, config.host, () => {
  const where = `http://${config.host}:${config.port}`;
  console.log(`[homehub] ${where}`);
  console.log(`[homehub] Home Assistant: ${app.ha.configured ? '연결' : '시뮬레이션'} · ThinQ: ${config.thinq.url ? '연결' : '시뮬레이션'} · WOL: ${app.wol.configured ? '연결' : '시뮬레이션'} · NORR: ${app.relay.norrEnabled ? '연결' : '로컬'}`);
  // LG TV — 켜기(WOL)와 webOS 직접 제어는 각각 따로 설정된다. 키 값은 찍지 않는다.
  const tvStatus = app.webos.status();
  console.log(`[homehub] TV: WOL ${app.wol.tv && app.wol.tv.configured ? '설정' : '없음(TV_MAC)'} · webOS ${tvStatus.configured ? (tvStatus.paired ? `직결 ${tvStatus.port}` : 'IP만 있음 — TV_WEBOS_KEY 필요') : '없음(TV_IP)'}`);
  // 아이패드 충전 컷 — 기준선과 플러그 어댑터만 알린다(계정·토큰 없음).
  const charge = app.charge.summary();
  console.log(`[homehub] 아이패드 충전컷: ${charge.enabled ? `켜짐 (${charge.offAt}% 이상 끄기 · ${charge.onAt}% 이하 켜기)` : '꺼짐'} · 플러그 ${charge.adapter.label}`);
  if (charge.enabled && !charge.adapter.configured) {
    const hint = charge.adapter.type === 'none'
      ? '충전 플러그 어댑터가 설정되지 않아 이력만 남깁니다 (IPAD_CHARGE_PLUG=homebrain|relay).'
      : `${charge.adapter.label} 설정이 아직 없어 이력만 남깁니다 (계정·릴레이 환경변수를 확인해 주세요).`;
    console.warn(`[homehub] 경고: ${hint}`);
  }
  console.log(`[homehub] 상태 파일: ${config.stateFile}`);
  // 인증 상태 — 키 값은 절대 찍지 않고 설정 여부만 알린다.
  if (config.apiKey) console.log('[homehub] API 인증: 켜짐 (HOMEHUB_API_KEY)');
  else console.warn('[homehub] 경고: HOMEHUB_API_KEY가 없어 API 인증이 꺼져 있어요 — 같은 네트워크면 누구나 기기를 조작할 수 있어요.');
  if (!config.relayKey) console.warn('[homehub] 경고: HOMEHUB_RELAY_KEY가 없어 릴레이 API는 401로 닫혀 있어요.');
  // 하이브리드 AI 대화 — 키가 없으면 이 줄만 '꺼짐'으로 남고, 정해진 명령은 그대로 돈다.
  const ai = app.aiChat.publicInfo();
  console.log(`[homehub] AI 대화: ${ai.configured ? `${ai.provider}/${ai.model}` : '꺼짐 (키 없음 — 정해진 명령만)'}`);
  if (app.store.loadError) console.warn(`[homehub] 상태 파일을 읽지 못해 새로 시작합니다: ${app.store.loadError}`);

  // 타임트리 일정 자동 동기화 — 설정이 켜져 있을 때만(기본 15분 주기, setInterval().unref()).
  const timetree = app.timetree.status();
  console.log(`[homehub] 타임트리: ${timetree.label}${timetree.enabled ? ` · ${timetree.intervalMinutes}분마다` : ''}${timetree.needsReconnect ? ' · 재연결 필요' : ''}`);
  app.timetree.start({ syncOnStart: config.timetree.syncOnStart });

  // 시간 예약(루틴) — 화면이 액자로 돌아가도, 서버가 30초마다 도래한 예약을 실행한다.
  const routines = app.routines.start();
  console.log(`[homehub] 시간 예약: ${app.routines.list().length}개 · ${Math.round(routines.intervalMs / 1000)}초마다 확인`);

  // 날씨를 미리 받아 둔다 — 첫 화면이 기본값으로 비어 보이지 않게(실패해도 조용히 넘어감).
  app.weather.refresh();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    app.routines.stop();
    app.timetree.stop();
    app.store.save();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
