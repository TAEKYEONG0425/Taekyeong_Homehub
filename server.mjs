#!/usr/bin/env node
/**
 * taekyeong-homehub — 거실 홈허브(폰·태블릿) 백엔드.
 * 외부 패키지 없이 Node 18+ 표준 모듈만 쓴다.
 *
 *   node server.mjs
 *   PORT=8787 HA_URL=http://homeassistant.local:8123 HA_TOKEN=... node server.mjs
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
  console.log(`[homehub] 상태 파일: ${config.stateFile}`);
  if (app.store.loadError) console.warn(`[homehub] 상태 파일을 읽지 못해 새로 시작합니다: ${app.store.loadError}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    app.store.save();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
