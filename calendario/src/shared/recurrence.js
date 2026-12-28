// Repeating events: the few rules the form offers, and ending a series.
import { addDays, localMidnightMs } from './events.js';

/** Form value → RRULE without its end. '' is "does not repeat". */
const RULES = Object.freeze({
  daily: 'FREQ=DAILY', weekly: 'FREQ=WEEKLY', biweekly: 'FREQ=WEEKLY;INTERVAL=2', monthly: 'FREQ=MONTHLY', yearly: 'FREQ=YEARLY',
});
export const REPEATS = Object.freeze(['', ...Object.keys(RULES)]);

const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
const dateStamp = (d) => d.replace(/-/g, '');

/**
 * @param {string} repeat one of REPEATS, not ''
 * @param {string} until last local day (YYYY-MM-DD), or '' for no end
 */
export function toRecurrence(repeat, until, allDay, timeZone) {
  let rule = `RRULE:${RULES[repeat]}`;
  // UNTIL is of the same kind as the start: a date, or an instant in UTC.
  if (until) rule += `;UNTIL=${allDay ? dateStamp(until) : utcStamp(localMidnightMs(addDays(until, 1), timeZone) - 1000)}`;
  return [rule];
}

/**
 * The recurrence lines of a series cut just before one of its events.
 * @param {string[]} lines @param {string} originalStart start of that event in the series (date or RFC3339)
 */
export function endBefore(lines, originalStart) {
  const until = originalStart.length === 10 ? dateStamp(addDays(originalStart, -1)) : utcStamp(Date.parse(originalStart) - 1000);
  return lines.map((line) => {
    if (!/^RRULE:/i.test(line)) return line; // EXDATE, RDATE
    const parts = line.slice(6).split(';').filter((p) => p && !/^(UNTIL|COUNT)=/i.test(p));
    return `RRULE:${[...parts, `UNTIL=${until}`].join(';')}`;
  });
}
