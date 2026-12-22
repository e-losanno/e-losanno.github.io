import { describe, test, expect, beforeEach } from 'vitest';
import { createReminders, toReminderMode, REMINDER_MODES } from '../src/main/reminders.js';
import { toWidgetEvent } from '../src/shared/events.js';
import { formToGoogleEvent, formToPatch, eventToForm } from '../src/shared/form.js';
import S from '../src/shared/strings.js';

const TZ = 'Europe/Rome';
const at = (s) => Date.parse(`${s}+01:00`);
let settings, told, clock;
const make = () => createReminders({
  store: { getSettings: () => settings, setSettings: (p) => { settings = JSON.parse(JSON.stringify({ ...settings, ...p })); } },
  timeZone: TZ, now: () => clock, notify: (n) => told.push(n),
});
const ev = (id, start, popups, extra = {}) => ({ id, calendarId: 'p', title: `Visita ${id}`, start, end: start, allDay: start.length === 10, popups, ...extra });
const state = (events, lastSync = clock, status = 'ok') => ({ status, lastSync, events });
beforeEach(() => { settings = {}; told = []; });

describe('when', () => {
  const dentist = ev('d', '2026-12-22T15:00:00+01:00', [15]);

  test('tells once, at the right moment, without the name', () => {
    const r = make();
    clock = at('2026-12-22T14:44:30'); r.check(state([dentist]));
    expect(told).toEqual([]);
    clock = at('2026-12-22T14:45:00'); r.check(state([dentist]));
    expect(told).toEqual([{ title: S.reminderTitle, body: 'Hai un appuntamento oggi alle 15:00' }]);
    clock += 20_000; r.check(state([dentist]));
    make().check(state([dentist])); // restarted
    expect(told).toHaveLength(1);
  });

  test('with the name, or never', () => {
    clock = at('2026-12-22T14:46:00');
    settings = { reminders: 'named' };
    make().check(state([dentist]));
    expect(told).toEqual([{ title: 'Visita d', body: 'Oggi alle 15:00' }]);
    settings = { reminders: 'off' };
    make().check(state([dentist]));
    expect(told).toHaveLength(1);
  });

  test('PC switched on late: still tells before the start, not long after it', () => {
    clock = at('2026-12-22T14:58:00'); make().check(state([dentist], clock - 3600_000, 'offline'));
    expect(told).toHaveLength(1);
    settings = {}; clock = at('2026-12-22T15:06:00'); make().check(state([dentist]));
    expect(told).toHaveLength(1);
  });

  test('back from sleep: what became due meanwhile is told, before and after the refresh', () => {
    const r = make();
    const other = ev('n', '2026-12-22T16:00:00+01:00', [60]);
    clock = at('2026-12-22T12:00:00'); r.check(state([dentist]));
    const old = clock;
    clock = at('2026-12-22T15:01:00'); r.check(state([dentist], old));
    r.check(state([dentist, other]));
    expect(told.map((n) => n.body)).toEqual(['Hai un appuntamento oggi alle 15:00', 'Hai un appuntamento oggi alle 16:00']);
  });

  test('an event written after its own reminder time stays quiet', () => {
    const r = make();
    clock = at('2026-12-22T14:50:00'); r.check(state([]));
    clock += 20_000; r.check(state([dentist]));
    expect(told).toEqual([]);
  });

  test('moved to another time: tells again', () => {
    const r = make();
    clock = at('2026-12-22T14:45:00'); r.check(state([dentist]));
    const moved = { ...dentist, start: '2026-12-22T17:00:00+01:00' };
    clock = at('2026-12-22T16:45:00'); r.check(state([moved]));
    expect(told).toHaveLength(2);
  });

  test('the day before, all day, further away', () => {
    clock = at('2026-12-23T18:00:00');
    make().check(state([
      ev('a', '2026-12-24', [360]), ev('b', '2026-12-24T09:00:00+01:00', [1440]), ev('c', '2026-12-30', [9540]),
    ]));
    expect(told.map((n) => n.body)).toEqual(['Hai un appuntamento domani', 'Hai un appuntamento domani alle 09:00', 'Hai un appuntamento mercoledì 30 dicembre']);
    settings = {}; told = []; clock = at('2026-12-24T08:00:00');
    make().check(state([ev('a', '2026-12-24', [360])]));
    expect(told.map((n) => n.body)).toEqual(['Hai un appuntamento oggi']);
  });

  test('many at once make one notice; two reminders of one event too', () => {
    clock = at('2026-12-22T14:50:00');
    make().check(state([1, 2, 3, 4].map((i) => ev(i, '2026-12-22T15:00:00+01:00', [15]))));
    expect(told).toEqual([{ title: S.reminderTitle, body: 'Hai 4 appuntamenti in arrivo' }]);
    told = []; make().check(state([ev('x', '2026-12-22T15:00:00+01:00', [30, 15])]));
    expect(told).toHaveLength(1);
  });

  test('signed out: nothing; events cached by older versions: nothing', () => {
    clock = at('2026-12-22T14:50:00');
    make().check(state([dentist], clock, 'signin'));
    make().check(state([{ ...dentist, popups: undefined }]));
    expect(told).toEqual([]);
  });

  test('old marks are forgotten', () => {
    settings = { remindersSeen: { x: at('2026-12-01T00:00:00'), y: 'junk' } };
    clock = at('2026-12-22T14:50:00'); make().check(state([]));
    expect(settings.remindersSeen).toEqual({});
  });
});

test('modes', () => {
  for (const m of REMINDER_MODES) { expect(toReminderMode(m)).toBe(m); expect(S.tray.reminderModes[m]).toBeTruthy(); }
  expect(toReminderMode('x')).toBe('private');
});

describe('to and from Google', () => {
  const cal = { id: 'p', color: '#111', accessRole: 'owner', popups: [30] };
  const g = { id: 'e', summary: 'V', start: { dateTime: '2026-12-22T15:00:00+01:00' }, end: { dateTime: '2026-12-22T16:00:00+01:00' } };
  const pop = (minutes) => ({ method: 'popup', minutes });
  const read = (reminders, extra = {}) => { const { popups, reminder } = toWidgetEvent({ ...g, ...extra, reminders }, cal, null); return [popups, reminder]; };

  test('reads', () => {
    expect(read({ useDefault: true })).toEqual([[30], 'default']);
    expect(read({ useDefault: true }, { start: { date: '2026-12-22' }, end: { date: '2026-12-23' } })).toEqual([[], 'default']);
    expect(read(undefined)).toEqual([[], 'default']);
    expect(read({ useDefault: false })).toEqual([[], 'none']);
    expect(read({ useDefault: false, overrides: [pop(10)] })).toEqual([[10], '10']);
    expect(read({ useDefault: false, overrides: [pop(10), pop(60)] })).toEqual([[10, 60], 'keep']);
    expect(read({ useDefault: false, overrides: [{ method: 'email', minutes: 10 }] })).toEqual([[], 'keep']);
  });

  test('writes only what changed', () => {
    const f = eventToForm(toWidgetEvent({ ...g, reminders: { useDefault: true } }, cal, null), TZ);
    expect(formToPatch(f, { ...f }, TZ)).toEqual({});
    expect(formToPatch(f, { ...f, reminder: '15' }, TZ)).toEqual({ reminders: { useDefault: false, overrides: [pop(15)] } });
    expect(formToPatch(f, { ...f, reminder: 'none' }, TZ)).toEqual({ reminders: { useDefault: false, overrides: [] } });
    expect(formToPatch({ ...f, reminder: '15' }, f, TZ)).toEqual({ reminders: { useDefault: true, overrides: null } });
    expect(formToPatch({ ...f, reminder: 'keep' }, { ...f, reminder: 'keep' }, TZ)).toEqual({});
    expect(formToGoogleEvent({ ...f, reminder: '0' }, TZ).reminders).toEqual({ useDefault: false, overrides: [pop(0)] });
  });
});
