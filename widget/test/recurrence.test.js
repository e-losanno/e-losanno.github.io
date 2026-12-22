import { test, expect } from 'vitest';
import { REPEATS, toRecurrence, endBefore } from '../src/shared/recurrence.js';
import { validateForm, formToGoogleEvent, formToPatch, formToSeriesPatch } from '../src/shared/form.js';
import S from '../src/shared/strings.js';

const TZ = 'Europe/Rome';
const gym = { title: 'Palestra', date: '2026-12-22', endDate: '2026-12-22', allDay: false, startTime: '18:00', endTime: '19:00', note: '', colorId: '', reminder: 'default', repeat: '', repeatUntil: '' };

test('every choice has a name', () => { for (const r of REPEATS) expect(S.repeats[r]).toBeTruthy(); });

test('rules, with the end in the same kind as the start', () => {
  expect(toRecurrence('weekly', '', false, TZ)).toEqual(['RRULE:FREQ=WEEKLY']);
  expect(toRecurrence('biweekly', '2027-03-31', true, TZ)).toEqual(['RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20270331']);
  // End of 31 January in Rome (UTC+1), and of 1 July (UTC+2).
  expect(toRecurrence('daily', '2027-01-31', false, TZ)).toEqual(['RRULE:FREQ=DAILY;UNTIL=20270131T225959Z']);
  expect(toRecurrence('monthly', '2027-07-01', false, TZ)).toEqual(['RRULE:FREQ=MONTHLY;UNTIL=20270701T215959Z']);
});

test('a series is cut just before one of its events', () => {
  expect(endBefore(['RRULE:FREQ=WEEKLY;BYDAY=TU', 'EXDATE;TZID=Europe/Rome:20261229T180000'], '2027-01-05T18:00:00+01:00'))
    .toEqual(['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270105T165959Z', 'EXDATE;TZID=Europe/Rome:20261229T180000']);
  expect(endBefore(['RRULE:UNTIL=20280101;FREQ=YEARLY'], '2027-12-22')).toEqual(['RRULE:FREQ=YEARLY;UNTIL=20271221']);
  expect(endBefore(['RRULE:FREQ=DAILY;COUNT=30'], '2027-01-01')).toEqual(['RRULE:FREQ=DAILY;UNTIL=20261231']);
});

test('the form makes a series, on a new event or on a single one', () => {
  expect(formToGoogleEvent({ ...gym, repeat: 'weekly' }, TZ)).toMatchObject({ recurrence: ['RRULE:FREQ=WEEKLY'], start: { timeZone: TZ } });
  expect(formToGoogleEvent(gym, TZ)).not.toHaveProperty('recurrence');
  expect(formToPatch(gym, { ...gym, repeat: 'monthly' }, TZ)).toEqual({
    recurrence: ['RRULE:FREQ=MONTHLY'],
    start: { dateTime: '2026-12-22T18:00:00', timeZone: TZ, date: null }, end: { dateTime: '2026-12-22T19:00:00', timeZone: TZ, date: null },
  });
  expect(validateForm({ ...gym, repeat: 'weekly', repeatUntil: '2026-12-21' })).toEqual({ ok: false, error: S.errUntil });
  expect(validateForm({ ...gym, repeat: '', repeatUntil: '2026-12-21' })).toEqual({ ok: true });
});

test('editing the whole series keeps its first day', () => {
  expect(formToSeriesPatch(gym, { ...gym, title: 'Pilates', date: '2027-02-01', endDate: '2027-02-03' }, '2026-09-01', TZ)).toEqual({ summary: 'Pilates' });
  expect(formToSeriesPatch(gym, { ...gym, startTime: '17:00' }, '2026-09-01', TZ)).toMatchObject({ start: { dateTime: '2026-09-01T17:00:00' }, end: { dateTime: '2026-09-01T19:00:00' } });
  const night = { ...gym, endDate: '2026-12-23', startTime: '22:00', endTime: '02:00' };
  expect(formToSeriesPatch(night, { ...night, endTime: '03:00' }, '2026-09-01', TZ)).toMatchObject({ end: { dateTime: '2026-09-02T03:00:00' } });
});
