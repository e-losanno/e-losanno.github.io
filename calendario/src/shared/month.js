import { eventDays, addDays, startMsOf } from './events.js';

export { nextEvents } from './events.js';

/** @typedef {{date: string, day: number, inMonth: boolean, isToday: boolean, events: import('./events.js').WidgetEvent[], shown: import('./events.js').WidgetEvent[], more: number}} Cell */

const MAX_SHOWN = 3;
const pad = (n) => String(n).padStart(2, '0');

/** First and last visible day of the Monday-first month grid. */
export function gridRange(year, month0) {
  const first = `${year}-${pad(month0 + 1)}-01`;
  const lastOfMonth = addDays(`${month0 === 11 ? year + 1 : year}-${pad(((month0 + 1) % 12) + 1)}-01`, -1);
  const dow = (d) => (new Date(Date.parse(d + 'T00:00:00Z')).getUTCDay() + 6) % 7; // Monday = 0
  return { from: addDays(first, -dow(first)), to: addDays(lastOfMonth, 6 - dow(lastOfMonth)) };
}

/**
 * @param {number} year
 * @param {number} month0 0-11
 * @param {import('./events.js').WidgetEvent[]} events
 * @param {string} todayISO YYYY-MM-DD
 * @param {string} timeZone
 * @returns {Cell[]}
 */
export function buildMonthGrid(year, month0, events, todayISO, timeZone) {
  const { from, to } = gridRange(year, month0);
  const byDay = new Map();
  for (const ev of events) {
    for (const d of eventDays(ev, timeZone)) {
      if (d < from || d > to) continue;
      if (!byDay.has(d)) byDay.set(d, []);
      byDay.get(d).push(ev);
    }
  }
  const monthPrefix = `${year}-${pad(month0 + 1)}-`;
  const cells = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const list = (byDay.get(d) || []).slice().sort(
      (a, b) => (b.allDay ? 1 : 0) - (a.allDay ? 1 : 0) || startMsOf(a, timeZone) - startMsOf(b, timeZone),
    );
    cells.push({
      date: d,
      day: Number(d.slice(8)),
      inMonth: d.startsWith(monthPrefix),
      isToday: d === todayISO,
      events: list,
      shown: list.slice(0, MAX_SHOWN),
      more: Math.max(0, list.length - MAX_SHOWN),
    });
  }
  return cells;
}
