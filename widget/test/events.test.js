import { describe, it, expect } from 'vitest';
import { toWidgetEvent, eventDays, nextEvents, newEventId } from '../src/shared/events.js';

const cal = { id: 'primary', summary: 'Io', color: '#112233', accessRole: 'owner', primary: true };
const colors = { event: { 5: { background: '#ffaa00' } } };
const base = { id: 'e1', summary: 'Pranzo', start: { date: '2026-12-04' }, end: { date: '2026-12-05' } };

describe('toWidgetEvent', () => {
  it('uses event color when colorId set, calendar color otherwise', () => {
    expect(toWidgetEvent({ ...base, colorId: '5' }, cal, colors)).toMatchObject({ color: '#f6bf26', colorId: '5' });
    expect(toWidgetEvent(base, cal, colors).colorId).toBe('');
    // An id Google may add one day: shown with the API's colour, never sent back.
    expect(toWidgetEvent({ ...base, colorId: '12' }, cal, { event: { 12: { background: '#ffaa00' } } })).toMatchObject({ color: '#ffaa00', colorId: '' });
    expect(toWidgetEvent(base, cal, colors).color).toBe('#112233');
  });
  it('defaults the title', () => {
    expect(toWidgetEvent({ ...base, summary: undefined }, cal, colors).title).toBe('(senza titolo)');
  });
  it('strips HTML from description', () => {
    const ev = toWidgetEvent({ ...base, description: 'a<br>b<br/>c <b>bold</b>' }, cal, colors);
    expect(ev.note).toBe('a\nb\nc bold');
  });
  it('canEdit false for reader', () => {
    expect(toWidgetEvent(base, { ...cal, accessRole: 'reader' }, colors).canEdit).toBe(false);
    expect(toWidgetEvent(base, cal, colors).canEdit).toBe(true);
  });
  it('fromGmail', () => {
    expect(toWidgetEvent({ ...base, eventType: 'fromGmail' }, cal, colors).fromGmail).toBe(true);
    expect(toWidgetEvent(base, cal, colors).fromGmail).toBe(false);
  });
  it('maps dates, allDay and location', () => {
    const ev = toWidgetEvent({ ...base, location: 'Roma' }, cal, colors);
    expect(ev).toMatchObject({ id: 'e1', calendarId: 'primary', start: '2026-12-04', end: '2026-12-05', allDay: true, location: 'Roma', note: '' });
    const t = toWidgetEvent({ ...base, start: { dateTime: '2026-12-04T10:00:00+01:00' }, end: { dateTime: '2026-12-04T11:00:00+01:00' } }, cal, colors);
    expect(t.allDay).toBe(false);
    expect(t.start).toBe('2026-12-04T10:00:00+01:00');
  });
});

const mk = (o) => ({ id: 'x', calendarId: 'c', title: 't', color: '#000', note: '', location: '', canEdit: true, fromGmail: false, allDay: false, ...o });
const TZ = 'Europe/Rome';

describe('eventDays', () => {
  it('all-day multi-day, end exclusive', () => {
    expect(eventDays(mk({ allDay: true, start: '2026-12-04', end: '2026-12-07' }), TZ)).toEqual(['2026-12-04', '2026-12-05', '2026-12-06']);
  });
  it('timed crossing midnight', () => {
    expect(eventDays(mk({ start: '2026-12-09T23:00:00+01:00', end: '2026-12-10T01:00:00+01:00' }), TZ)).toEqual(['2026-12-09', '2026-12-10']);
  });
  it('timed ending exactly at local midnight', () => {
    expect(eventDays(mk({ start: '2026-12-09T22:00:00+01:00', end: '2026-12-10T00:00:00+01:00' }), TZ)).toEqual(['2026-12-09']);
  });
  it('uses the given time zone', () => {
    expect(eventDays(mk({ start: '2026-12-09T23:30:00Z', end: '2026-12-09T23:45:00Z' }), TZ)).toEqual(['2026-12-10']);
  });
});

describe('nextEvents', () => {
  const now = Date.parse('2026-12-10T12:00:00+01:00');
  const evs = [
    mk({ id: 'past', start: '2026-12-10T09:00:00+01:00', end: '2026-12-10T10:00:00+01:00' }),
    mk({ id: 'now', start: '2026-12-10T11:30:00+01:00', end: '2026-12-10T12:30:00+01:00' }),
    mk({ id: 'c', start: '2026-12-12T09:00:00+01:00', end: '2026-12-12T10:00:00+01:00' }),
    mk({ id: 'b', start: '2026-12-11T09:00:00+01:00', end: '2026-12-11T10:00:00+01:00' }),
    mk({ id: 'adPast', allDay: true, start: '2026-12-09', end: '2026-12-10' }),
    mk({ id: 'adToday', allDay: true, start: '2026-12-10', end: '2026-12-11' }),
  ];
  it('skips ended, includes in-progress, sorted by start, limited', () => {
    expect(nextEvents(evs, now, 10, TZ).map((e) => e.id)).toEqual(['adToday', 'now', 'b', 'c']);
    expect(nextEvents(evs, now, 2, TZ).map((e) => e.id)).toEqual(['adToday', 'now']);
  });
});

describe('newEventId', () => {
  it('is 26 base32hex chars and unique', () => {
    const ids = new Set();
    for (let i = 0; i < 1000; i++) {
      const id = newEventId();
      expect(id).toMatch(/^[0-9a-v]{26}$/);
      ids.add(id);
    }
    expect(ids.size).toBe(1000);
  });
});
