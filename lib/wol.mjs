/**
 * Wake-on-LAN — UDP 매직 패킷. WOL_MAC이 없으면 보내지 않고 시뮬레이션만 한다.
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

export function createWol({ config } = {}) {
  const configured = Boolean(normalizeMac(config.wol.mac));
  async function sendWake() {
    if (!configured) return { ok: false, skipped: true, error: 'not_configured' };
    return wake({ mac: config.wol.mac, broadcast: config.wol.broadcast, port: config.wol.port, timeoutMs: config.wol.timeoutMs });
  }
  return { configured, sendWake, mac: configured ? normalizeMac(config.wol.mac) : null };
}
