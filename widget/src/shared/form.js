import S from './strings.js';
import { addDays, localDay } from './events.js';

/**
 * date and endDate are YYYY-MM-DD; endDate is the INCLUSIVE last local day
 * (missing/empty means same as date). Times are HH:MM. colorId is Google's
 * event colour, '' for the calendar's own.
 * @typedef {{ title: string, date: string, endDate: string, allDay: boolean, startTime: string, endTime: string, note: string, colorId?: string }} EventForm
 */

const TIME_RE = /^\d{2}:\d{2}$/;
const lastDay = (f) => f.endDate || f.date;

/** @param {EventForm} f @returns {{ok: true} | {ok: false, error: string}} */
export function validateForm(f) {
  if (!f.title || !f.title.trim()) return { ok: false, error: S.errTitle };
  const end = lastDay(f);
  if (end < f.date) return { ok: false, error: S.errEndDate };
  if (!f.allDay) {
    if (!TIME_RE.test(f.startTime || '') || !TIME_RE.test(f.endTime || '')) return { ok: false, error: S.errTime };
    if (!(`${end}T${f.endTime}` > `${f.date}T${f.startTime}`)) return { ok: false, error: S.errTime };
  }
  return { ok: true };
}

function startEnd(f, timeZone) {
  const end = lastDay(f);
  if (f.allDay) return { start: { date: f.date }, end: { date: addDays(end, 1) } };
  return {
    start: { dateTime: `${f.date}T${f.startTime}:00`, timeZone },
    end: { dateTime: `${end}T${f.endTime}:00`, timeZone },
  };
}

/**
 * Google Calendar event resource. All-day: end.date = endDate + 1 day
 * (Google's end date is exclusive).
 * @param {EventForm} f
 * @param {string} timeZone IANA zone
 */
export function formToGoogleEvent(f, timeZone) {
  return {
    summary: f.title.trim(), description: f.note || '', ...(f.colorId ? { colorId: f.colorId } : {}), ...startEnd(f, timeZone),
  };
}

/**
 * Partial Google event with only what changed between two forms. Start and end
 * are sent together if any of date/endDate/allDay/startTime/endTime changed.
 * Avoids overwriting e.g. an HTML description when the note is untouched.
 * @param {EventForm} original
 * @param {EventForm} edited
 * @param {string} timeZone
 */
export function formToPatch(original, edited, timeZone) {
  const patch = {};
  if (original.title !== edited.title) patch.summary = edited.title.trim();
  if (original.note !== edited.note) patch.description = edited.note || '';
  if ((original.colorId || '') !== (edited.colorId || '')) patch.colorId = edited.colorId || null;
  const when = ['date', 'allDay', 'startTime', 'endTime'].some((k) => original[k] !== edited[k])
    || lastDay(original) !== lastDay(edited);
  if (when) {
    // PATCH merges: the field of the other kind must be cleared explicitly,
    // or switching all-day <-> timed leaves both and Google answers 400.
    const { start, end } = startEnd(edited, timeZone);
    const clear = edited.allDay ? { dateTime: null, timeZone: null } : { date: null };
    patch.start = { ...start, ...clear };
    patch.end = { ...end, ...clear };
  }
  return patch;
}

function localTime(iso, timeZone) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
      .formatToParts(Date.parse(iso)).map((x) => [x.type, x.value]),
  );
  return `${p.hour}:${p.minute}`;
}

/**
 * Form values for editing an event. All-day events get the default times
 * 09:00-10:00 (used if the user unticks "all day"); endDate is the exclusive
 * end minus one day. Timed events: dates/times are local to timeZone; an end
 * exactly at local midnight stays on its own date (endDate = that day).
 * @param {import('./events.js').WidgetEvent} ev
 * @param {string} timeZone
 * @returns {EventForm}
 */
export function eventToForm(ev, timeZone) {
  const base = { title: ev.title, note: ev.note || '', colorId: ev.colorId || '' };
  if (ev.allDay) {
    const endDate = addDays(ev.end, -1);
    return { ...base, date: ev.start, endDate: endDate < ev.start ? ev.start : endDate, allDay: true, startTime: '09:00', endTime: '10:00' };
  }
  const s = Date.parse(ev.start);
  const e = Date.parse(ev.end);
  return {
    ...base, date: localDay(s, timeZone), endDate: localDay(e, timeZone), allDay: false,
    startTime: localTime(ev.start, timeZone), endTime: localTime(ev.end, timeZone),
  };
}
