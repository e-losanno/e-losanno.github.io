// Decides when to remind the user of an event. No Electron here: main.js shows
// the notifications and calls check() often.
import { addDays, localDay, localMidnightMs, startMsOf } from '../shared/events.js';
import S, { fmt } from '../shared/strings.js';

export const REMINDER_MODES = Object.freeze(['private', 'named', 'off']);
export const toReminderMode = (v) => (REMINDER_MODES.includes(v) ? v : 'private');

const MIN_MS = 60_000;
const LATE_MS = 5 * MIN_MS; // still worth telling this long after the start
const KEEP_MS = 2 * 24 * 60 * MIN_MS;
const MANY = 3;

/**
 * @param {object} deps
 * @param {{getSettings: () => object, setSettings: (patch: object) => void}} deps.store
 * @param {string} deps.timeZone
 * @param {() => number} deps.now
 * @param {(n: {title: string, body: string}) => void} deps.notify
 */
export function createReminders({ store, timeZone, now, notify }) {
  // Sync time of the data used by the previous check. A reminder due before it
  // belongs to an event written later than its own reminder: too late to tell.
  let known = -Infinity;
  let seen = null;

  function timeText(ev) {
    const start = startMsOf(ev, timeZone);
    const day = localDay(start, timeZone);
    const today = localDay(now(), timeZone);
    const time = ev.allDay ? '' : new Intl.DateTimeFormat('it-IT', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(start);
    const name = day === today ? 'today' : day === addDays(today, 1) ? 'tomorrow' : 'later';
    const date = new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(Date.parse(`${day}T12:00:00Z`));
    return fmt(S.when[name + (ev.allDay ? 'AllDay' : '')], { t: time, d: date });
  }

  function message(ev, mode) {
    const when = timeText(ev);
    if (mode === 'named') return { title: ev.title, body: when.charAt(0).toUpperCase() + when.slice(1) };
    return { title: S.reminderTitle, body: fmt(S.reminderPrivate, { when }) };
  }

  return {
    /** @param {{status: string, lastSync: number|null, events: object[]}} state */
    check({ status, lastSync, events }) {
      if (status === 'setup' || status === 'signin') return; // offline or to sign in again: the last known events still count
      const t = now();
      const settings = store.getSettings();
      const mode = toReminderMode(settings.reminders);
      if (!seen) seen = new Map(Object.entries(settings.remindersSeen && typeof settings.remindersSeen === 'object' ? settings.remindersSeen : {}));
      const due = [];
      let changed = false;
      for (const ev of events) {
        if (ev.myStatus === 'declined') continue;
        for (const minutes of Array.isArray(ev.popups) ? ev.popups : []) {
          const start = startMsOf(ev, timeZone);
          const at = start - minutes * MIN_MS;
          const last = ev.allDay ? localMidnightMs(addDays(ev.start, 1), timeZone) : start + LATE_MS;
          if (at > t || t >= last || at <= known) continue;
          const key = `${ev.id} ${ev.start} ${minutes}`; // the same meeting in two calendars counts once
          if (seen.has(key)) continue;
          seen.set(key, start);
          changed = true;
          if (!due.includes(ev)) due.push(ev);
        }
      }
      known = lastSync ?? known;
      for (const [key, start] of seen) if (!(start > t - KEEP_MS)) { seen.delete(key); changed = true; }
      if (changed) try { store.setSettings({ remindersSeen: Object.fromEntries(seen) }); } catch { /* may be told again after a restart */ }
      if (mode === 'off') return;
      if (due.length > MANY) notify({ title: S.reminderTitle, body: fmt(S.reminderMany, { n: due.length }) });
      else for (const ev of due) notify(message(ev, mode));
    },
  };
}
