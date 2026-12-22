/** @typedef {{ id: string, calendarId: string, title: string, start: string, end: string, allDay: boolean, color: string, colorId: string, note: string, location: string, canEdit: boolean, fromGmail: boolean, popups: number[], reminder: string, seriesId: string, originalStart: string, guests: {email: string, name: string, status: string}[], from: string, myStatus: string }} WidgetEvent */
/** @typedef {{ id: string, summary: string, color: string, accessRole: string, primary: boolean, popups: number[] }} WidgetCalendar */
/** @typedef {{ status: 'setup'|'signin'|'ok'|'offline'|'auth', lastSync: number|null, events: WidgetEvent[], calendars: WidgetCalendar[], range: {from: string, to: string} }} SyncState */

import S from './strings.js';
import { EVENT_COLORS, isColorId } from './colors.js';
import { toEmail } from './people.js';

const DAY_MS = 86400000;

const BASE32HEX = '0123456789abcdefghijklmnopqrstuv';

/**
 * Random client-side id for a new Google Calendar event (base32hex, 26 chars
 * = 130 bits). Reusing it on retry makes the insert idempotent.
 */
export function newEventId() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(26));
  let id = '';
  for (const b of bytes) id += BASE32HEX[b & 31];
  return id;
}

/** Plain text from the HTML-ish description Google returns. */
export function stripHtml(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

/** Minutes before the start of the reminders shown on screen (not the emails). */
export function popupMinutes(list) {
  return (Array.isArray(list) ? list : []).filter((r) => r?.method === 'popup' && Number.isInteger(r.minutes) && r.minutes >= 0).map((r) => r.minutes);
}

/** @returns {{popups: number[], reminder: string}} when to remind, and the value for the form */
function remindersOf(g, cal, allDay) {
  const r = g.reminders;
  // Google does not tell the default of all-day events.
  if (!r || r.useDefault) return { popups: r && !allDay ? cal.popups || [] : [], reminder: 'default' };
  const overrides = r.overrides || [];
  const popups = popupMinutes(overrides);
  if (!overrides.length) return { popups, reminder: 'none' };
  return { popups, reminder: overrides.length === 1 && popups.length === 1 ? String(popups[0]) : 'keep' };
}

/** Who is invited; or, when the invitation comes from someone else, who that is and our answer. */
function peopleOf(g) {
  const all = Array.isArray(g.attendees) ? g.attendees : [];
  const me = all.find((a) => a.self);
  const invited = !!me && !!g.organizer && !g.organizer.self;
  return {
    guests: all.filter((a) => !a.self && !a.organizer && !a.resource && toEmail(a.email)).map((a) => ({ email: toEmail(a.email), name: a.displayName || '', status: a.responseStatus || '' })),
    from: invited ? g.organizer.displayName || g.organizer.email || '' : '',
    myStatus: invited ? me.responseStatus || '' : '',
  };
}

/**
 * @param {object} g Google Calendar API event resource
 * @param {WidgetCalendar} cal
 * @param {{event: Record<string,{background:string}>}} colors
 * @returns {WidgetEvent}
 */
export function toWidgetEvent(g, cal, colors) {
  const allDay = !!(g.start && g.start.date && !g.start.dateTime);
  const colorId = g.colorId ? String(g.colorId) : '';
  const custom = colorId && (EVENT_COLORS[colorId] || colors?.event?.[colorId]?.background);
  const start = allDay ? g.start.date : g.start?.dateTime;
  const end = allDay ? g.end?.date : g.end?.dateTime;
  if (typeof g.id !== 'string' || typeof start !== 'string' || typeof end !== 'string' ||
    Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) {
    throw new Error('Evento senza id, inizio o fine');
  }
  return {
    id: g.id,
    calendarId: cal.id,
    title: g.summary || S.untitled,
    start,
    end,
    allDay,
    color: custom || cal.color,
    colorId: isColorId(colorId) ? colorId : '',
    note: stripHtml(g.description),
    location: g.location || '',
    canEdit: cal.accessRole === 'owner' || cal.accessRole === 'writer',
    fromGmail: g.eventType === 'fromGmail',
    ...remindersOf(g, cal, allDay),
    seriesId: g.recurringEventId || '',
    originalStart: g.originalStartTime?.dateTime || g.originalStartTime?.date || '',
    ...peopleOf(g),
  };
}

const fmtCache = new Map();
function dayFormatter(timeZone) {
  let f = fmtCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    fmtCache.set(timeZone, f);
  }
  return f;
}

/** Local YYYY-MM-DD of an instant (ms) in a time zone. */
export function localDay(ms, timeZone) {
  const p = Object.fromEntries(dayFormatter(timeZone).formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** Adds n days to a YYYY-MM-DD string (UTC arithmetic, no local Date). */
export function addDays(dateStr, n) {
  return new Date(Date.parse(dateStr + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);
}

/** Instant (ms) of local midnight at the start of dateStr in timeZone. */
export function localMidnightMs(dateStr, timeZone) {
  const guess = Date.parse(dateStr + 'T00:00:00Z');
  const offsetAt = (ms) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).formatToParts(ms).map((x) => [x.type, x.value]),
    );
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
  };
  let t = guess - offsetAt(guess);
  t = guess - offsetAt(t);
  return t;
}

/**
 * Local days (YYYY-MM-DD) covered by an event.
 * @param {WidgetEvent} ev
 * @param {string} timeZone
 * @returns {string[]}
 */
export function eventDays(ev, timeZone) {
  let first, last;
  if (ev.allDay) {
    first = ev.start;
    last = addDays(ev.end, -1);
  } else {
    const s = Date.parse(ev.start);
    const e = Date.parse(ev.end);
    first = localDay(s, timeZone);
    // End exactly at local midnight does not include that day.
    last = localDay(e > s ? e - 1 : s, timeZone);
  }
  if (last < first) last = first;
  const out = [];
  for (let d = first; d <= last; d = addDays(d, 1)) out.push(d);
  return out;
}

export function startMsOf(ev, tz) {
  return ev.allDay ? localMidnightMs(ev.start, tz) : Date.parse(ev.start);
}
function endMs(ev, tz) {
  return ev.allDay ? localMidnightMs(ev.end, tz) : Date.parse(ev.end);
}

/**
 * Upcoming and in-progress events, sorted by start, at most n.
 * An all-day event ends at local midnight of its exclusive end date.
 * @param {WidgetEvent[]} events
 * @param {number} nowMs
 * @param {number} n
 * @param {string} [timeZone] defaults to the system time zone
 * @returns {WidgetEvent[]}
 */
export function nextEvents(events, nowMs, n, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  return events
    .filter((ev) => endMs(ev, timeZone) > nowMs)
    .sort((a, b) => startMsOf(a, timeZone) - startMsOf(b, timeZone))
    .slice(0, n);
}
