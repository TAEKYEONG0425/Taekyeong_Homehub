/**
 * Wake-on-LAN — UDP 매직 패킷. MAC이 없으면 보내지 않고 시뮬레이션만 한다.
 *
 * 대상은 두 가지다(같은 MAC·브로드캐스트 설정을 각자 가진다).
 *   pc  데스크톱 PC   (WOL_MAC)
 *   tv  거실 LG TV    (TV_MAC) — 켜기는 webOS가 하지 못해서 WOL이 유일한 길이다.
 *
 * 예전 이름(`configured`·`mac`·`sendWake()`)은 PC 그대로라 기존 호출부가 바뀌지 않는다.
 */
import dgram from 'node:dgram';

/** 'AA:BB:CC:DD:EE:FF' / 'aa-bb-...' → 정규화된 MAC 또는 null. */
export function normalizeMac(mac) {
  const hex = String(mac || '').replace(/[^0-9a-fA-F]/g, '');
  if (hex.length !== 12) return null;
  return hex.toUpperCase().match(/.{2}/g).join(':');
}

/** 6바이트 0xFF + MAC 16번 = 102바이트. */
export function magicPacket(mac) {
  const normalized = normalizeMac(mac);
  if (!normalized) return null;
  const bytes = Buffer.from(normalized.replace(/:/g, ''), 'hex');
  const packet = Buffer.alloc(6 + 16 * 6, 0xff);
  for (let i = 0; i < 16; i += 1) bytes.copy(packet, 6 + i * 6);
  return packet;
}

export async function wake({ mac, broadcast = '255.255.255.255', port = 9, timeoutMs = 2000 } = {}) {
  const packet = magicPacket(mac);
  if (!packet) return { ok: false, error: 'invalid_mac' };
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), timeoutMs);
    socket.once('error', (error) => {
      clearTimeout(timer);
      finish({ ok: false, error: error.message });
    });
    socket.bind(() => {
      try {
        socket.setBroadcast(true);
      } catch {
        /* 일부 환경은 브로드캐스트 설정을 막는다 */
      }
      socket.send(packet, 0, packet.length, port, broadcast, (error) => {
        clearTimeout(timer);
        finish(error ? { ok: false, error: error.message } : { ok: true });
      });
    });
  });
}

/** 대상 하나(pc·tv)의 WOL 설정 — MAC이 정상일 때만 configured. */
function targetOf({ mac, broadcast, port, timeoutMs }) {
  const normalized = normalizeMac(mac);
  const configured = Boolean(normalized);
  return {
    configured,
    mac: configured ? normalized : null,
    broadcast: broadcast || '255.255.255.255',
    port: Number(port) || 9,
    timeoutMs: Number(timeoutMs) || 2000,
  };
}

export function createWol({ config } = {}) {
  const pc = targetOf(config.wol || {});
  // TV는 따로 설정하지 않으면 PC의 브로드캐스트·포트·제한 시간을 그대로 쓴다(같은 공유기).
  const tvConfig = config.tv || {};
  const tv = targetOf({
    mac: tvConfig.mac,
    broadcast: tvConfig.broadcast || pc.broadcast,
    port: tvConfig.port || pc.port,
    timeoutMs: tvConfig.timeoutMs || pc.timeoutMs,
  });

  /** 이름(pc·tv) 또는 'desk_pc' 같은 별칭 → 대상. */
  function resolve(target) {
    const value = String(target || 'pc').trim().toLowerCase();
    if (['tv', 'living_tv', 'switch.living_tv', 'media_player.living_tv', 'tv.webos'].includes(value)) return tv;
    if (['pc', 'desk_pc', 'switch.desk_pc', 'desktop'].includes(value)) return pc;
    return null;
  }

  async function sendWakeFor(target = 'pc') {
    const entry = resolve(target);
    if (!entry) return { ok: false, skipped: true, error: 'unknown_target' };
    if (!entry.configured) return { ok: false, skipped: true, error: 'not_configured' };
    return wake({ mac: entry.mac, broadcast: entry.broadcast, port: entry.port, timeoutMs: entry.timeoutMs });
  }

  // 예전 이름 — PC 깨우기.
  const sendWake = () => sendWakeFor('pc');

  return {
    configured: pc.configured,
    mac: pc.mac,
    sendWake,
    sendWakeFor,
    targets: { pc, tv },
    pc,
    tv,
    resolve,
    targetOf,
  };
}
