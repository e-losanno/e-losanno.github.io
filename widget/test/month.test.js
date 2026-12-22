import { describe, it, expect } from 'vitest';
import { buildMonthGrid, gridRange } from '../src/shared/month.js';

const TZ = 'Europe/Rome';
const mk = (o) => ({ id: 'x', calendarId: 'c', title: 't', color: '#000', note: '', location: '', canEdit: true, fromGmail: false, allDay: false, ...o });

describe('gridRange', () => {
  it('December 2026', () => expect(gridRange(2026, 11)).toEqual({ from: '2026-11-30', to: '2027-01-03' }));
  it('February 2026 starts Sunday', () => expect(gridRange(2026, 1).from).toBe('2026-01-26'));
});

describe('buildMonthGrid', () => {
  it('shape of December 2026', () => {
    const g = buildMonthGrid(2026, 11, [], '2026-12-01', TZ);
    expect(g).toHaveLength(35);
    expect(g[0]).toMatchObject({ date: '2026-11-30', day: 30, inMonth: false });
    expect(g[34].date).toBe('2027-01-03');
    expect(g[1]).toMatchObject({ date: '2026-12-01', isToday: true, inMonth: true });
    expect(g.filter((c) => c.isToday)).toHaveLength(1);
  });
  it('caps shown at 3 with more count', () => {
    const evs = [1, 2, 3, 4, 5].map((i) => mk({ id: 'e' + i, start: `2026-12-10T0${i}:00:00+01:00`, end: `2026-12-10T0${i}:30:00+01:00` }));
    const c = buildMonthGrid(2026, 11, evs, '2026-12-01', TZ).find((x) => x.date === '2026-12-10');
    expect(c.events).toHaveLength(5);
    expect(c.shown).toHaveLength(3);
    expect(c.more).toBe(2);
  });
  it('orders all-day first, then by start', () => {
    const evs = [
      mk({ id: 'late', start: '2026-12-10T15:00:00+01:00', end: '2026-12-10T16:00:00+01:00' }),
      mk({ id: 'ad', allDay: true, start: '2026-12-10', end: '2026-12-11' }),
      mk({ id: 'early', start: '2026-12-10T08:00:00+01:00', end: '2026-12-10T09:00:00+01:00' }),
    ];
    const c = buildMonthGrid(2026, 11, evs, '2026-12-01', TZ).find((x) => x.date === '2026-12-10');
    expect(c.events.map((e) => e.id)).toEqual(['ad', 'early', 'late']);
  });
  it('multi-day all-day event spans year end', () => {
    const ev = mk({ id: 'm', allDay: true, start: '2026-12-30', end: '2027-01-02' });
    const g = buildMonthGrid(2026, 11, [ev], '2026-12-01', TZ);
    const days = g.filter((c) => c.events.length).map((c) => c.date);
    expect(days).toEqual(['2026-12-30', '2026-12-31', '2027-01-01']);
  });
});
