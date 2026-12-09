/**
 * 오피스(태경비서방) 연동 — NORR 방을 읽어 최근 대화를 돌려주고, 한 줄을 보낸다.
 * NORR 설정이 없으면 홈허브가 한 일을 로컬 기록으로 보여 준다.
 *
 * NORR 방 API (링콩 v4.1.0과 같은 규격):
 *   GET  {NORR_URL}/api/rooms/{room}/messages?limit=12   X-Mailbox-Key
 *   POST {NORR_URL}/api/rooms/{room}/messages  { "text": "…" }
 */
import path from 'node:path';
import fs from 'node:fs';
import { iso, timeLabel } from './util.mjs';

export function createOffice({ config, state, now = Date.now, fetchImpl = globalThis.fetch } = {}) {
  const norrEnabled = Boolean(config.norr.url && config.norr.room && config.norr.key);
  const cacheFile = path.join(config.dataDir, 'office.json');
  let cache = null;

  function add(text) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean) return;
    state.office.messages.push({
      text: clean.slice(0, 500),
      time: timeLabel(now(), config.timezone),
      at: iso(now()),
    });
    if (state.office.messages.length > 60) state.office.messages.splice(0, state.office.messages.length - 60);
  }

  function localMessages(limit) {
    let list = state.office.messages.slice(-limit);
    if (!list.length) {
      // 첫 실행이면 캐시 파일(있다면)을 보여 준다.
      try {
        const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        if (Array.isArray(saved.messages)) list = saved.messages.slice(-limit);
      } catch {
        /* 캐시 없음 */
      }
    }
    return list.map((m) => ({ text: m.text, time: m.time }));
  }

  function cacheLocal(list) {
    try {
      fs.mkdirSync(config.dataDir, { recursive: true });
      fs.writeFileSync(cacheFile, `${JSON.stringify({ savedAt: iso(now()), messages: list }, null, 2)}\n`);
    } catch {
      /* 캐시는 없어도 된다 */
    }
  }

  async function list({ limit = config.officeLimit } = {}) {
    if (!norrEnabled) {
      const messages = localMessages(limit);
      cacheLocal(messages);
      return { messages, source: 'local' };
    }
    if (cache && now() - cache.at < 15_000) {
      return { messages: cache.messages.slice(-limit), source: cache.source };
    }
    const url = `${config.norr.url}/api/rooms/${encodeURIComponent(config.norr.room)}/messages?limit=${Math.max(1, Math.min(limit, 50))}`;
    try {
      const res = await fetchImpl(url, {
        headers: { 'X-Mailbox-Key': config.norr.key },
        signal: AbortSignal.timeout(config.norr.timeoutMs),
      });
      if (!res.ok) throw new Error(`norr ${res.status}`);
      const payload = await res.json();
      const raw = Array.isArray(payload) ? payload : Array.isArray(payload?.messages) ? payload.messages : [];
      const messages = raw
        .filter((m) => m && typeof m.text === 'string' && m.text.trim())
        .slice(-limit)
        .map((m) => {
          const at = Date.parse(m.at || m.created_at || m.ts || '');
          return {
            text: m.text.trim().slice(0, 500),
            time: Number.isNaN(at) ? '' : timeLabel(at, config.timezone),
            ...(typeof m.who === 'string' && m.who ? { who: m.who } : {}),
          };
        });
      cache = { at: now(), messages, source: 'norr' };
      return { messages, source: 'norr' };
    } catch {
      const messages = localMessages(limit);
      return { messages, source: 'local-fallback' };
    }
  }

  async function post(text) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean) return { ok: false, skipped: true, reason: 'empty' };
    if (!norrEnabled) return { ok: false, skipped: true, reason: 'not_configured' };
    const url = `${config.norr.url}/api/rooms/${encodeURIComponent(config.norr.room)}/messages`;
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mailbox-Key': config.norr.key },
        body: JSON.stringify({ text: clean.slice(0, 4000) }),
        signal: AbortSignal.timeout(config.norr.timeoutMs),
      });
      if (!res.ok) return { ok: false, error: `norr ${res.status}` };
      cache = null;
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error?.message || 'norr request failed' };
    }
  }

  return { add, list, post, norrEnabled };
}
