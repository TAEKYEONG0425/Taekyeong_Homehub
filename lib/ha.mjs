/**
 * Home Assistant REST API 어댑터.
 * HA_URL + HA_TOKEN이 있으면 실제로 서비스를 부르고, 없으면 호출하지 않는다
 * (호출부가 시뮬레이션 상태를 대신 갱신한다).
 */
export function createHa({ config, fetchImpl = globalThis.fetch } = {}) {
  const configured = Boolean(config.ha.url && config.ha.token);

  async function callService({ domain, service, data = {} }) {
    if (!configured) return { ok: false, skipped: true, error: 'not_configured' };
    const url = `${config.ha.url}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`;
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.ha.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(config.ha.timeoutMs),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        return { ok: false, status: res.status, error: body.slice(0, 200) || `HA ${res.status}` };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error?.message || 'HA request failed' };
    }
  }

  async function getState(entityId) {
    if (!configured) return { ok: false, skipped: true };
    const url = `${config.ha.url}/api/states/${encodeURIComponent(entityId)}`;
    try {
      const res = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${config.ha.token}` },
        signal: AbortSignal.timeout(config.ha.timeoutMs),
      });
      if (!res.ok) return { ok: false, status: res.status };
      return { ok: true, state: await res.json() };
    } catch (error) {
      return { ok: false, error: error?.message || 'HA request failed' };
    }
  }

  return { configured, mode: configured ? 'live' : 'simulation', callService, getState };
}
