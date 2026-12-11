// StayOps — .ics parsing (Google Calendar export / .ics URL).
// No credentials here. Parsing only; confirming bookings is a separate step
// (POST /api/calendar/ics/confirm) so imports never auto-overwrite.
function parseIcs(text) {
  const events = [];
  const blocks = String(text || '').split('BEGIN:VEVENT').slice(1);
  for (const b of blocks) {
    const get = (k) => { const m = b.match(new RegExp('^' + k + '[^:]*:(.+)$', 'm')); return m ? m[1].trim() : null; };
    const s = get('DTSTART'), e = get('DTEND'), sum = get('SUMMARY'), uid = get('UID');
    if (!s || !e) continue;
    const f = (v) => v.slice(0, 4) + '-' + v.slice(4, 6) + '-' + v.slice(6, 8);
    events.push({ uid: uid || null, summary: sum || '(제목 없음)', checkIn: f(s), checkOut: f(e), source: 'ics' });
  }
  return events;
}

const SAMPLE_ICS = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//StayOps//Sample//KO',
  'BEGIN:VEVENT', 'UID:sample-1@stayops', 'DTSTART:20261220T150000', 'DTEND:20261221T110000', 'SUMMARY:Google Calendar 예약 (샘플) — 디럭스', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:sample-2@stayops', 'DTSTART:20261221T150000', 'DTEND:20261223T110000', 'SUMMARY:Google Calendar 예약 (샘플) — 디럭스', 'END:VEVENT',
  'END:VCALENDAR', '',
].join('\r\n');

module.exports = { parseIcs, SAMPLE_ICS };
