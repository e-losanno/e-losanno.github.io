import { describe, it, expect } from 'vitest';
import S, { fmt } from '../src/shared/strings.js';
import { validateForm, formToGoogleEvent, eventToForm, formToPatch } from '../src/shared/form.js';
import { toWidgetEvent } from '../src/shared/events.js';

const TZ = 'Europe/Rome';
const cal = { id: 'primary', color: '#123456', accessRole: 'owner', summary: 'x', primary: true };
const timed = { title: 'Dentista', date: '2026-12-10', endDate: '2026-12-10', allDay: false, startTime: '16:00', endTime: '17:00', note: 'porta tessera', colorId: '11', reminder: '15', repeat: '', repeatUntil: '' };
const allDay = { title: 'Ferie', date: '2026-12-10', endDate: '2026-12-10', allDay: true, startTime: '09:00', endTime: '10:00', note: '', colorId: '', reminder: 'default', repeat: '', repeatUntil: '' };

describe('validateForm', () => {
  it('rejects empty or whitespace title', () => {
    expect(validateForm({ ...timed, title: '' })).toEqual({ ok: false, error: S.errTitle });
    expect(validateForm({ ...timed, title: '   ' })).toEqual({ ok: false, error: S.errTitle });
  });
  it('rejects timed end <= start', () => {
    expect(validateForm({ ...timed, endTime: '16:00' })).toEqual({ ok: false, error: S.errTime });
    expect(validateForm({ ...timed, endTime: '15:00' })).toEqual({ ok: false, error: S.errTime });
  });
  it('accepts valid forms; all-day ignores times', () => {
    expect(validateForm(timed)).toEqual({ ok: true });
    expect(validateForm({ ...allDay, startTime: '', endTime: '' })).toEqual({ ok: true });
  });
});

describe('formToGoogleEvent', () => {
  it('all-day', () => {
    expect(formToGoogleEvent(allDay, TZ)).toEqual({
      summary: 'Ferie', description: '', reminders: { useDefault: true }, start: { date: '2026-12-10' }, end: { date: '2026-12-11' },
    });
  });
  it('all-day across month end', () => {
    expect(formToGoogleEvent({ ...allDay, date: '2026-12-31', endDate: '2026-12-31' }, TZ).end).toEqual({ date: '2027-01-01' });
  });
  it('timed', () => {
    expect(formToGoogleEvent(timed, TZ)).toEqual({
      summary: 'Dentista', description: 'porta tessera', colorId: '11', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] },
      start: { dateTime: '2026-12-10T16:00:00', timeZone: TZ },
      end: { dateTime: '2026-12-10T17:00:00', timeZone: TZ },
    });
  });
  it('trims title', () => {
    expect(formToGoogleEvent({ ...timed, title: '  A  ' }, TZ).summary).toBe('A');
  });
});

describe('round trip', () => {
  for (const [name, form] of [['timed', timed], ['all-day', allDay]]) {
    it(name, () => {
      const g = { id: 'e1', ...formToGoogleEvent(form, TZ) };
      if (!form.allDay) {
        // Google returns RFC3339 with offset
        g.start = { dateTime: '2026-12-10T16:00:00+01:00' };
        g.end = { dateTime: '2026-12-10T17:00:00+01:00' };
      }
      expect(eventToForm(toWidgetEvent(g, cal, { event: {} }), TZ)).toEqual({ ...form, guests: [] });
    });
  }
  it('converts UTC instants to local time', () => {
    const ev = { allDay: false, title: 'T', note: '', start: '2026-07-01T14:00:00Z', end: '2026-07-01T15:30:00Z' };
    expect(eventToForm(ev, TZ)).toMatchObject({ date: '2026-07-01', startTime: '16:00', endTime: '17:30' });
  });
  it('multi-day all-day round trip keeps end', () => {
    const g = { id: 'e', summary: 'V', start: { date: '2026-12-04' }, end: { date: '2026-12-07' } };
    const form = eventToForm(toWidgetEvent(g, cal, { event: {} }), TZ);
    expect(form).toMatchObject({ date: '2026-12-04', endDate: '2026-12-06', allDay: true });
    expect(formToGoogleEvent(form, TZ).end).toEqual({ date: '2026-12-07' });
  });
  it('timed crossing midnight round trip', () => {
    const g = { id: 'e', summary: 'N', start: { dateTime: '2026-12-10T22:00:00+01:00' }, end: { dateTime: '2026-12-11T02:00:00+01:00' } };
    const form = eventToForm(toWidgetEvent(g, cal, { event: {} }), TZ);
    expect(form).toMatchObject({ date: '2026-12-10', endDate: '2026-12-11', startTime: '22:00', endTime: '02:00' });
    expect(validateForm(form)).toEqual({ ok: true });
    expect(formToGoogleEvent(form, TZ).end).toEqual({ dateTime: '2026-12-11T02:00:00', timeZone: TZ });
  });
});

describe('validation extras', () => {
  it('rejects endDate before date', () => {
    expect(validateForm({ ...timed, endDate: '2026-12-09' })).toEqual({ ok: false, error: S.errEndDate });
    expect(validateForm({ ...allDay, endDate: '2026-12-09' })).toEqual({ ok: false, error: S.errEndDate });
  });
  it('rejects malformed times', () => {
    expect(validateForm({ ...timed, startTime: '' })).toEqual({ ok: false, error: S.errTime });
    expect(validateForm({ ...timed, endTime: '5pm' })).toEqual({ ok: false, error: S.errTime });
  });
  it('missing endDate falls back to date', () => {
    const { endDate, ...f } = timed;
    expect(validateForm(f)).toEqual({ ok: true });
    expect(formToGoogleEvent(f, TZ).end.dateTime).toBe('2026-12-10T17:00:00');
  });
});

describe('formToPatch', () => {
  it('unchanged -> {}', () => expect(formToPatch(timed, { ...timed }, TZ)).toEqual({}));
  it('note only', () => expect(formToPatch(timed, { ...timed, note: 'x' }, TZ)).toEqual({ description: 'x' }));
  it('colour only; back to the calendar colour is an explicit null', () => {
    expect(formToPatch(timed, { ...timed, colorId: '5' }, TZ)).toEqual({ colorId: '5' });
    expect(formToPatch(timed, { ...timed, colorId: '' }, TZ)).toEqual({ colorId: null });
    expect(formToPatch({ ...timed, colorId: undefined }, { ...timed, colorId: '' }, TZ)).toEqual({}); // events cached by older versions
  });
  it('title only', () => expect(formToPatch(timed, { ...timed, title: ' Y ' }, TZ)).toEqual({ summary: 'Y' }));
  it('time changed -> start+end only', () => {
    const p = formToPatch(timed, { ...timed, endTime: '18:00' }, TZ);
    expect(Object.keys(p).sort()).toEqual(['end', 'start']);
    expect(p.end.dateTime).toBe('2026-12-10T18:00:00');
  });
  it('timed patch clears the all-day date fields', () => {
    const p = formToPatch(timed, { ...timed, endTime: '18:00' }, TZ);
    expect(p.start).toEqual({ dateTime: '2026-12-10T16:00:00', timeZone: TZ, date: null });
    expect(p.end).toEqual({ dateTime: '2026-12-10T18:00:00', timeZone: TZ, date: null });
  });
  it('timed -> all-day: date set, dateTime and timeZone cleared', () => {
    const p = formToPatch(timed, { ...timed, allDay: true }, TZ);
    expect(p).toEqual({
      start: { date: '2026-12-10', dateTime: null, timeZone: null },
      end: { date: '2026-12-11', dateTime: null, timeZone: null },
    });
  });
  it('all-day -> timed: dateTime and timeZone set, date cleared', () => {
    const p = formToPatch(allDay, { ...allDay, allDay: false, startTime: '09:00', endTime: '10:00' }, TZ);
    expect(p).toEqual({
      start: { dateTime: '2026-12-10T09:00:00', timeZone: TZ, date: null },
      end: { dateTime: '2026-12-10T10:00:00', timeZone: TZ, date: null },
    });
  });
  it('all-day endDate change -> exclusive end date, other fields cleared', () => {
    const p = formToPatch(allDay, { ...allDay, endDate: '2026-12-12' }, TZ);
    expect(p).toEqual({
      start: { date: '2026-12-10', dateTime: null, timeZone: null },
      end: { date: '2026-12-13', dateTime: null, timeZone: null },
    });
  });
  it('timed endDate change (multi-day) -> start+end with dateTime', () => {
    const p = formToPatch(timed, { ...timed, endDate: '2026-12-11' }, TZ);
    expect(p.end).toEqual({ dateTime: '2026-12-11T17:00:00', timeZone: TZ, date: null });
  });
  it('formToGoogleEvent (insert) carries no null fields', () => {
    expect(formToGoogleEvent(allDay, TZ).start).toEqual({ date: '2026-12-10' });
    expect(formToGoogleEvent(timed, TZ).start).toEqual({ dateTime: '2026-12-10T16:00:00', timeZone: TZ });
  });
});

describe('strings', () => {
  it('has exact key texts', () => {
    expect(S.endDate).toBe('Fino al');
    expect(S.errEndDate).toBe("La data di fine deve essere uguale o dopo l'inizio");
    expect(S.months).toHaveLength(12);
    expect(S.months[0]).toBe('Gennaio');
    expect(S.weekdays).toEqual(['L', 'M', 'M', 'G', 'V', 'S', 'D']);
    expect(S.tray.quit).toBe('Esci');
    expect(S.badCredentials).toBe('Questo file non è quello giusto: serve il file JSON di un client "App desktop".');
  });
  it('fmt replaces placeholders', () => {
    expect(fmt(S.more, { n: 2 })).toBe('+2 altri');
    expect(fmt(S.updatedAt, { t: '10:30' })).toBe('Aggiornato alle 10:30');
    expect(fmt('{a}{missing}', { a: 1 })).toBe('1{missing}');
  });
});
