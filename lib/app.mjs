/**
 * 홈허브 HTTP 앱 — 라우팅, JSON 응답, 정적 파일, 릴레이 인증.
 * server.mjs가 http 서버를 만들어 이 handler를 붙인다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createStore } from './store.mjs';
import { createMascot, loadResponses } from './mascot.mjs';
import { createWeather } from './weather.mjs';
import { createOffice } from './office.mjs';
import { createHa } from './ha.mjs';
import { createWol } from './wol.mjs';
import { createRelay } from './relay.mjs';
import { createExecutor } from './commands.mjs';
import { parseVoice } from './voice-parser.mjs';
import { buildAlerts, snapshotTimers, TIMER_DEFS, TIMER_IDS } from './timers.mjs';
import { snapshotAgents, snapshotDevices } from './devices.mjs';
import { iso } from './util.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const TIMER_ACTIONS = new Set(['start', 'pause', 'reset', 'log']);

/** 프론트엔드(PR #1)가 쓰는 정적 파일만 서버 루트에서 내보낸다. 서버 코드·상태 파일·docs는 제외. */
const STATIC_NAMES = new Set(['/', '/index.html', '/style.css', '/app.js', '/favicon.ico']);

function httpError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function createApp({ config, now = () => Date.now() }) {
  const store = createStore({ file: config.stateFile, now, timerIntervals: config.timerIntervals });
  const state = store.state;
  const mascot = createMascot({ responses: loadResponses(config.mascotFile), now });
  const weather = createWeather({ config, now });
  const office = createOffice({ config, state, now });
  const ha = createHa({ config });
  const wol = createWol({ config });
  const relay = createRelay({ state, config, now, mascot, office, save: store.save });
  const executor = createExecutor({ state, config, now, ha, wol, relay, weather, mascot, office, save: store.save });
  const startedAt = now();

  function corsHeaders() {
    return {
      'Access-Control-Allow-Origin': config.corsOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Homehub-Key, X-Mailbox-Key',
      'Access-Control-Max-Age': '86400',
    };
  }

  function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
      ...corsHeaders(),
    });
    res.end(body);
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > config.bodyLimit) {
          reject(httpError('too_large', '요청이 너무 커요.'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return reject(httpError('invalid_json', 'JSON 객체를 보내 주세요.'));
          }
          resolve(parsed);
        } catch {
          reject(httpError('invalid_json', 'JSON을 읽지 못했어요.'));
        }
      });
      req.on('error', (error) => reject(error));
    });
  }

  function headerValue(req, name) {
    const value = req.headers[name];
    return typeof value === 'string' ? value.trim() : '';
  }

  function bearerKey(req) {
    const auth = headerValue(req, 'authorization');
    return auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  }

  function relayAuthorized(req) {
    if (!config.relayKey) return true;
    const given = headerValue(req, 'x-homehub-key') || bearerKey(req);
    return given === config.relayKey;
  }

  /** NORR 방 글은 방 열쇠(NORR_KEY)로도 들어올 수 있다. */
  function inboundAuthorized(req) {
    if (!config.relayKey && !config.norr.key) return true;
    const given = headerValue(req, 'x-homehub-key') || headerValue(req, 'x-mailbox-key') || bearerKey(req);
    return Boolean(given) && (given === config.relayKey || given === config.norr.key);
  }

  function timerPayload() {
    const t = now();
    const snap = snapshotTimers(state, t);
    const alerts = buildAlerts(state, { now: t, soonMinutes: config.soonMinutes });
    return { timers: snap.list, timersById: snap.byId, alerts: alerts.alerts };
  }

  function mascotPayload() {
    const t = now();
    const alerts = buildAlerts(state, { now: t, soonMinutes: config.soonMinutes }).alerts;
    return {
      mascot: mascot.view(state, alerts[0] || null),
      alerts,
      pendingRelayCount: relay.pendingCount(),
    };
  }

  function integrations() {
    return {
      ha: { configured: ha.configured, mode: ha.mode },
      thinq: { configured: Boolean(config.thinq.url), mode: config.thinq.url ? 'live' : 'simulation' },
      wol: { configured: wol.configured, mode: wol.configured ? 'live' : 'simulation' },
      norr: { configured: relay.norrEnabled },
      relayKeyRequired: Boolean(config.relayKey),
    };
  }

  async function statusPayload() {
    const t = now();
    const timers = timerPayload();
    const officeList = await office.list({ limit: config.officeLimit });
    return {
      ok: true,
      time: iso(t),
      devices: snapshotDevices(state, t),
      agents: snapshotAgents(state),
      weather: weather.get(),
      office: { messages: officeList.messages },
      timers: timers.timers,
      timersById: timers.timersById,
      timerAlerts: timers.alerts,
      mascot: mascot.view(state, timers.alerts[0] || null),
      relay: { pending: relay.pendingCount() },
      integrations: integrations(),
    };
  }

  function staticFile(pathname) {
    if (STATIC_NAMES.has(pathname)) {
      const name = pathname === '/' ? 'index.html' : pathname.slice(1);
      return path.join(config.staticRoot, name);
    }
    if (pathname.startsWith('/assets/')) {
      const file = path.resolve(config.staticRoot, `.${pathname}`);
      const relative = path.relative(path.join(config.staticRoot, 'assets'), file);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
      return file;
    }
    return null;
  }

  function serveStatic(res, pathname) {
    const file = staticFile(pathname);
    if (!file) return sendJson(res, 404, { ok: false, message: '찾지 못했어요.' });
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return sendJson(res, 404, { ok: false, message: '찾지 못했어요.' });
    }
    if (!stat.isFile()) return sendJson(res, 404, { ok: false, message: '찾지 못했어요.' });
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300',
      ...corsHeaders(),
    });
    fs.createReadStream(file).pipe(res);
  }

  async function handle(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders());
      res.end();
      return;
    }

    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      return sendJson(res, 400, { ok: false, message: '주소를 읽지 못했어요.' });
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, { ok: false, message: '주소를 읽지 못했어요.' });
    }

    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    if (!isApi) {
      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(res, pathname);
      return sendJson(res, 405, { ok: false, message: '지원하지 않는 메서드예요.' });
    }

    try {
      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          version: config.version,
          uptimeMs: now() - startedAt,
          time: iso(now()),
        });
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        return sendJson(res, 200, await statusPayload());
      }

      if (req.method === 'GET' && pathname === '/api/config') {
        return sendJson(res, 200, {
          ok: true,
          version: config.version,
          timezone: config.timezone,
          integrations: integrations(),
          timerSoonMinutes: config.soonMinutes,
          timers: TIMER_DEFS.map((t) => ({ id: t.id, label: t.label, icon: t.icon, intervalMinutes: config.timerIntervals[t.id] || t.intervalMinutes })),
          voice: { language: 'ko-KR', endpoint: '/api/voice', examples: ['거실 불 꺼', '분유 타이머 시작해', '방금 아기 낮잠 잤어', '에어컨 24도로 해 줘'] },
        });
      }

      if (req.method === 'POST' && pathname === '/api/command') {
        const body = await readJson(req);
        const result = await executor.execute(body);
        const { status, ...payload } = result;
        const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 200;
        return sendJson(res, httpStatus, payload);
      }

      if (req.method === 'POST' && pathname === '/api/voice') {
        const body = await readJson(req);
        const raw = typeof body.text === 'string' ? body.text : typeof body.query === 'string' ? body.query : typeof body.transcript === 'string' ? body.transcript : '';
        if (!raw.trim()) {
          return sendJson(res, 400, { ok: false, handled: false, message: 'text가 필요해요.', speech: '무슨 말인지 못 들었어요.' });
        }

        mascot.set(state, 'listening');
        const parsed = parseVoice(raw);
        if (!parsed.ok) {
          mascot.set(state, 'unparsed');
          store.save();
          const t = now();
          const timers = timerPayload();
          return sendJson(res, 200, {
            ok: false,
            handled: false,
            reason: parsed.reason,
            text: parsed.text,
            speech: '무슨 말인지 못 알아들었어요. 기기나 타이머 이름을 넣어 다시 말해 주세요.',
            devices: snapshotDevices(state, t),
            timers: timers.timers,
            timerAlerts: timers.alerts,
            mascot: mascot.get(state),
          });
        }

        const results = [];
        for (const command of parsed.commands) results.push(await executor.execute(command));
        const failed = results.find((r) => !r.ok);
        const speech = results.map((r) => r.speech || r.message).filter(Boolean).join(' ');
        const timers = timerPayload();
        return sendJson(res, 200, {
          ok: !failed,
          handled: true,
          text: parsed.text,
          intents: parsed.intents,
          commands: parsed.commands,
          results: results.map((r) => ({
            ok: r.ok,
            message: r.message,
            speech: r.speech,
            code: r.code || null,
            pending: Boolean(r.pending),
            commandId: r.commandId || null,
          })),
          speech,
          devices: snapshotDevices(state, now()),
          timers: timers.timers,
          timerAlerts: timers.alerts,
          mascot: results[results.length - 1]?.mascot || mascot.get(state),
          ...(failed ? { message: failed.message } : {}),
        });
      }

      if (req.method === 'GET' && pathname === '/api/weather') {
        return sendJson(res, 200, { ok: true, ...weather.get({ refresh: url.searchParams.get('refresh') === '1' }) });
      }

      if (req.method === 'GET' && pathname === '/api/office') {
        const list = await office.list({ limit: config.officeLimit });
        return sendJson(res, 200, { ok: true, messages: list.messages, source: list.source });
      }

      if (req.method === 'GET' && pathname === '/api/mascot') {
        return sendJson(res, 200, { ok: true, ...mascotPayload() });
      }

      if (req.method === 'GET' && pathname === '/api/timers') {
        const t = now();
        const snap = snapshotTimers(state, t);
        const alerts = buildAlerts(state, { now: t, soonMinutes: config.soonMinutes });
        return sendJson(res, 200, { ok: true, timers: snap.list, timersById: snap.byId, alerts: alerts.alerts });
      }

      if (req.method === 'GET' && pathname === '/api/timers/alerts') {
        const t = now();
        const alerts = buildAlerts(state, { now: t, soonMinutes: config.soonMinutes });
        return sendJson(res, 200, {
          ok: true,
          count: alerts.count,
          alerts: alerts.alerts,
          mascot: mascot.view(state, alerts.alerts[0] || null),
          generatedAt: alerts.generatedAt,
        });
      }

      const timerMatch = pathname.match(/^\/api\/timers\/([^/]+)\/(start|pause|reset|log)$/);
      if (timerMatch && req.method === 'POST') {
        const id = timerMatch[1];
        const action = timerMatch[2];
        if (!TIMER_IDS.includes(id) || !TIMER_ACTIONS.has(action)) {
          return sendJson(res, 404, { ok: false, message: '그 타이머 동작은 없어요.' });
        }
        const body = await readJson(req);
        const result = await executor.execute({ route: 'timer', target: id, action, params: body });
        const { status, ...payload } = result;
        const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 200;
        return sendJson(res, httpStatus, payload);
      }

      if (req.method === 'GET' && pathname === '/api/relay/pending') {
        if (!relayAuthorized(req)) return sendJson(res, 401, { ok: false, message: '릴레이 키가 필요해요.' });
        const peek = url.searchParams.get('peek') === '1';
        const commands = relay.pending({ peek });
        if (!peek) store.save();
        return sendJson(res, 200, { ok: true, commands });
      }

      if (req.method === 'POST' && pathname === '/api/relay/result') {
        if (!relayAuthorized(req)) return sendJson(res, 401, { ok: false, message: '릴레이 키가 필요해요.' });
        const body = await readJson(req);
        const id = typeof body.id === 'string' ? body.id : '';
        if (!id) return sendJson(res, 400, { ok: false, message: 'id가 필요해요.' });
        const result = relay.complete({ id, ok: body.ok, message: body.message, state: body.state });
        if (!result.ok) return sendJson(res, 404, { ok: false, message: '그 명령을 찾지 못했어요.', id });
        const t = now();
        const alerts = buildAlerts(state, { now: t, soonMinutes: config.soonMinutes }).alerts;
        return sendJson(res, 200, {
          ok: true,
          id,
          devices: snapshotDevices(state, t),
          agents: snapshotAgents(state),
          mascot: mascot.view(state, alerts[0] || null),
        });
      }

      if (req.method === 'POST' && pathname === '/api/norr/incoming') {
        if (!inboundAuthorized(req)) return sendJson(res, 401, { ok: false, message: '방 열쇠가 필요해요.' });
        const body = await readJson(req);
        const texts = [];
        if (typeof body.text === 'string') texts.push(body.text);
        if (body.message && typeof body.message.text === 'string') texts.push(body.message.text);
        if (Array.isArray(body.messages)) {
          for (const message of body.messages) if (message && typeof message.text === 'string') texts.push(message.text);
        }
        if (!texts.length) return sendJson(res, 400, { ok: false, message: 'text가 필요해요.' });
        let applied = 0;
        let ignored = 0;
        const results = [];
        for (const text of texts) {
          const result = relay.handleIncoming(text);
          if (result.ok) applied += 1;
          else if (result.ignored) ignored += 1;
          results.push({ ok: Boolean(result.ok), id: result.id || result.command?.id || null, ignored: Boolean(result.ignored), code: result.code || null });
        }
        return sendJson(res, 200, { ok: true, applied, ignored, results });
      }

      if (req.method === 'GET' && pathname === '/api/devices') {
        return sendJson(res, 200, {
          ok: true,
          devices: snapshotDevices(state, now()),
          agents: snapshotAgents(state),
          haConnected: ha.configured,
        });
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { ok: false, message: '그 API는 없어요.' });
      }
      return sendJson(res, 404, { ok: false, message: '찾지 못했어요.' });
    } catch (error) {
      if (error?.code === 'invalid_json') return sendJson(res, 400, { ok: false, message: error.message });
      if (error?.code === 'too_large') return sendJson(res, 413, { ok: false, message: error.message });
      return sendJson(res, 500, { ok: false, message: `서버에서 문제가 생겼어요. (${error?.message || 'unknown'})` });
    }
  }

  return {
    handler: (req, res) => {
      handle(req, res).catch((error) => {
        try {
          sendJson(res, 500, { ok: false, message: `서버에서 문제가 생겼어요. (${error?.message || 'unknown'})` });
        } catch {
          res.destroy();
        }
      });
    },
    store,
    state,
    mascot,
    weather,
    office,
    ha,
    wol,
    relay,
    executor,
  };
}
