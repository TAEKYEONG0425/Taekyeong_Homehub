/**
 * 스마트 플러그 어댑터 틀 — 아이패드 충전 컷이 실제로 콘센트를 끄고 켜는 부분.
 *
 * 집마다 플러그가 붙어 있는 곳이 달라서 한 가지로 고정하지 않는다. 지금 어댑터는 셋:
 *
 *   homebrain  다산지앤지 홈브레인 **콘센트**(`lib/homebrain.mjs`) — 서버가 클라우드로 직접 켜고 끈다.
 *              `IPAD_CHARGE_PLUG_ROOM`(living·bedroom1…)과 `IPAD_CHARGE_PLUG_UNIT`(몇 번 콘센트)로 고른다.
 *   relay      링콩(폰) 릴레이 — LG ThinQ 앱에만 있는 플러그를 폰이 눌러 준다(결과는 폰이 알려 줄 때 확정).
 *   none       어댑터 없음 — 규칙만 계산하고 이력에 "플러그를 조작하지 못했다"고 남긴다(거짓 성공 금지).
 *
 * 새 플러그(Tapo·Shelly·HA switch 등)를 붙일 때는 `setPower(on)` 하나만 맞춰 주면 된다.
 * 반환은 언제나 `{ ok, skipped?, code?, pending?, message }` 모양이다.
 */

/** 플러그 어댑터가 아는 종류. 모르는 값은 none으로 본다. */
export const PLUG_TYPES = ['homebrain', 'relay', 'none'];

export function createSmartPlug({ config, homebrain = null, relay = null } = {}) {
  const settings = config?.charge?.plug || {};
  const type = PLUG_TYPES.includes(settings.type) ? settings.type : 'none';
  const room = String(settings.room || 'living');
  const unit = Number.isFinite(Number(settings.unit)) ? Number(settings.unit) : null;
  const name = String(settings.name || '아이패드 충전 플러그');
  const typeConfigured = type === 'homebrain' ? Boolean(homebrain && homebrain.configured) : type === 'relay' ? Boolean(relay) : false;

  function status() {
    return {
      type,
      name,
      room,
      unit,
      /** 어댑터가 실제로 조작할 수 있는 상태인가(홈브레인 계정·릴레이 큐가 있는지). */
      configured: typeConfigured,
      mode: typeConfigured ? 'live' : type === 'relay' ? 'queue' : 'off',
      label: type === 'homebrain' ? '홈브레인 콘센트' : type === 'relay' ? '링콩(LG ThinQ 앱)' : '어댑터 없음',
    };
  }

  async function setPower(on) {
    const action = on ? 'turn_on' : 'turn_off';

    if (type === 'homebrain') {
      if (!homebrain || !homebrain.configured) {
        return {
          ok: false,
          skipped: true,
          code: 'plug_not_configured',
          message: '홈브레인 계정이 없어 충전 플러그를 조작하지 못했어요.',
        };
      }
      const result = await homebrain.control({ kind: 'socket', room, ...(unit === null ? {} : { unit }), action });
      if (!result.ok) {
        return { ok: false, code: result.code || 'plug_failed', message: result.message || '충전 플러그를 조작하지 못했어요.' };
      }
      return { ok: true, code: 'plug_switched', message: result.message || `${name}을 ${on ? '켰어요' : '껐어요'}.`, plug: { on } };
    }

    if (type === 'relay') {
      if (!relay) {
        return { ok: false, skipped: true, code: 'plug_not_configured', message: '릴레이가 없어 충전 플러그를 부탁하지 못했어요.' };
      }
      const text = `폰에 링콩 앱 화면이 떠 있으면 먼저 go_home 도구로 홈 화면으로 나간 뒤, 홈 화면과 앱 목록에서 'LG ThinQ'(또는 'ThinQ') 앱을 찾아 열고, 기기 목록에서 '${name}'을(를) 눌러 전원을 ${on ? '켜' : '꺼'} 줘.`;
      const command = relay.enqueue({
        route: 'agent',
        target: 'charge.plug',
        action,
        params: { name, text: text.slice(0, 400), oneShot: true },
        source: 'charge',
      });
      const published = await relay.publish(command);
      return {
        ok: true,
        pending: true,
        code: 'plug_queued',
        commandId: command.id,
        published: Boolean(published && published.ok),
        message: `링콩에게 ${name} ${on ? '켜기' : '끄기'}를 부탁했어요.`,
      };
    }

    return {
      ok: false,
      skipped: true,
      code: 'plug_not_configured',
      message: '충전 플러그 어댑터가 설정되지 않아 규칙만 기록했어요. (IPAD_CHARGE_PLUG)',
    };
  }

  return {
    type,
    name,
    room,
    unit,
    configured: typeConfigured,
    status,
    setPower,
    powerOn: () => setPower(true),
    powerOff: () => setPower(false),
  };
}
