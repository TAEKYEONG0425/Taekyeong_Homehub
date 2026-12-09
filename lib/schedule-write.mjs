/**
 * 홈허브에서 만든 일정을 타임트리에도 올린다 — `+ 추가`(POST /api/schedule)와
 * 음성(`/api/voice` → schedule 라우트)이 같이 쓰는 한 길.
 *
 * 순서
 *   1) 홈허브 일정으로 먼저 저장한다(타임트리가 죽어 있어도 화면에는 남는다).
 *   2) 타임트리 로그인 연동이 켜져 있으면 그 일정을 **종일** 일정으로 타임트리에 올린다.
 *   3) 올라가면 홈허브의 손일정은 타임트리 일정으로 바꿔 둔다 — 다음 동기화가 같은 일정을
 *      또 받아 와도 겹치지 않고, 화면에는 곧바로 TimeTree 배지가 붙는다.
 *   4) 올리지 못하면 손일정 그대로 두고 사유만 알린다(사용자가 쓴 일정을 잃지 않는다).
 */
import { addEvent, removeEvent, upsertTimetreeEvent } from './schedule.mjs';

/**
 * @param {object} options
 * @param {object} options.state 홈허브 상태
 * @param {object} options.config loadConfig() 결과
 * @param {object} [options.timetree] createTimeTree() 결과(없거나 꺼져 있으면 홈허브에만 저장)
 * @param {object} options.body { title, date, time, note, icon }
 * @param {() => number} [options.now]
 * @returns {Promise<{ ok: boolean, status?: number, code?: string, message: string, item?: object, warning?: string|null, timetree?: object }>}
 */
export async function addEventEverywhere({ state, config, timetree, body = {}, now = Date.now } = {}) {
  const added = addEvent(state, body, { now: now(), timeZone: config?.timezone || 'Asia/Seoul' });
  if (!added.ok) return added;

  const item = added.item;
  const ready = typeof timetree?.canWrite === 'function' ? timetree.canWrite() : { ready: false, reason: 'off' };
  if (!ready.ready) {
    return {
      ok: true,
      item,
      message: `'${item.title}' 일정을 담았어요.`,
      warning: null,
      timetree: { pushed: false, reason: ready.reason || 'off' },
    };
  }

  const pushed = await timetree.createAllDayEvent({ title: item.title, date: item.date, note: item.note });
  if (!pushed.ok) {
    return {
      ok: true,
      item,
      // 사용자가 쓴 일정은 홈허브에 그대로 남는다. 타임트리에 못 올린 것만 알린다.
      message: `'${item.title}' 일정을 담았어요. 타임트리에는 올리지 못했어요.`,
      warning: pushed.message || '타임트리에 일정을 올리지 못했어요.',
      timetree: { pushed: false, code: pushed.code || null },
    };
  }

  removeEvent(state, item.id);
  const merged = upsertTimetreeEvent(
    state,
    {
      externalId: pushed.externalId,
      title: pushed.title || item.title,
      date: pushed.date || item.date,
      time: null,
      allDay: true,
      note: item.note,
    },
    { scope: pushed.calendarId, now: now() },
  );

  return {
    ok: true,
    item: merged.item || item,
    message: `'${item.title}' 일정을 타임트리에 종일 일정으로 올렸어요.`,
    warning: null,
    timetree: {
      pushed: true,
      calendarId: pushed.calendarId,
      calendarName: pushed.calendarName,
      auto: Boolean(pushed.auto),
      externalId: pushed.externalId,
    },
  };
}
