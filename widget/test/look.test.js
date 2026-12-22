import { test, expect } from 'vitest';
import { BACKGROUNDS, THEMES, SIDES, TASKS_SIDES, NOTES, ARROWS, toLook, feastOn, arrowsFor, isLow, listCoversDays, isSmall } from '../src/shared/look.js';
import { COLOR_CHOICES, EVENT_COLORS, isColorId } from '../src/shared/colors.js';
import S from '../src/shared/strings.js';

test('keeps known looks, falls back to transparent without a theme', () => {
  for (const background of BACKGROUNDS) for (const theme of THEMES) for (const side of SIDES) for (const arrow of ARROWS) expect(toLook({ background, theme, side, arrow, bounds: 1 })).toEqual({ background, theme, side, arrow, tasksSide: 'same', note: 'yellow' });
  for (const tasksSide of TASKS_SIDES) for (const note of NOTES) expect(toLook({ tasksSide, note })).toMatchObject({ tasksSide, note });
  for (const v of [undefined, null, 'x', {}, { background: ['solid'], theme: 3, side: 'up', arrow: 'events', tasksSide: 'up', note: 'red' }]) expect(toLook(v)).toEqual({ background: 'clear', theme: 'none', side: 'bottom', arrow: 'all', tasksSide: 'same', note: 'yellow' });
});

test('the second Christmas of version 0.5.1 is Christmas', () => {
  expect(toLook({ theme: 'christmas-always' }).theme).toBe('christmas');
});

test('every theme with a feast marks one day of the year, Easter on its Sunday', () => {
  const daysOf = (year) => [...Array(366)].map((_, i) => new Date(Date.UTC(year, 0, 1 + i)).toISOString().slice(0, 10)).filter((d) => d.startsWith(String(year)));
  for (const t of THEMES) expect(daysOf(2027).filter((d) => feastOn(t, d)).length).toBe(['none', 'black', 'professional'].includes(t) ? 0 : 1);
  for (const d of ['2026-04-05', '2027-03-28', '2028-04-16', '2029-04-01', '2030-04-21', '2038-04-25', '2285-03-22']) expect(feastOn('easter', d)).toBe('🐣');
  expect(feastOn('christmas', '2026-12-25')).toBe('🎄');
});

test('everything in the menus and in the form has a name', () => {
  for (const b of BACKGROUNDS) expect(S.tray.backgrounds[b]).toBeTruthy();
  for (const t of THEMES) expect(S.tray.themes[t]).toBeTruthy();
  for (const s of SIDES) expect(S.tray.sides[s]).toBeTruthy();
  for (const c of COLOR_CHOICES) { expect(S.colors[c]).toBeTruthy(); expect(isColorId(c)).toBe(true); }
});

test('colour ids are Google\'s 1 to 11, or none', () => {
  expect(Object.keys(EVENT_COLORS)).toHaveLength(11);
  for (const bad of ['0', '12', 'toString', 11, null, undefined, '#fff']) expect(isColorId(bad)).toBe(false);
});

test('layouts by size', () => {
  expect([240, 379, 380].map((width) => isSmall({ width }))).toEqual([true, true, false]);
  expect([[240, 260], [260, 289], [260, 290], [380, 419], [460, 420]].map(([width, height]) => isLow({ width, height }))).toEqual([true, true, false, true, false]);
  expect([[240, 369], [260, 370], [380, 419], [460, 420]].map(([width, height]) => listCoversDays({ width, height }))).toEqual([true, false, true, false]);
});

test('one arrow for lists that open together, one each otherwise', () => {
  const arrows = (o, tasks = true) => arrowsFor(toLook(o), tasks).map((a) => `${a.opens.join('+')}:${a.side}`);
  expect(arrows({ side: 'left', tasksSide: 'right' }, false)).toEqual(['events:left']);
  expect(arrows({ side: 'left' })).toEqual(['events+tasks:left']);
  expect(arrows({ side: 'left', tasksSide: 'left' })).toEqual(['events+tasks:left']);
  expect(arrows({ side: 'left', tasksSide: 'right' })).toEqual(['events:left', 'tasks:right']);
  expect(arrows({ side: 'left', tasksSide: 'right', arrow: 'tasks' })).toEqual(['tasks:right']);
  expect(arrows({ side: 'left', arrow: 'tasks' })).toEqual(['tasks:left']);
  expect(arrows({ side: 'left', tasksSide: 'free', arrow: 'tasks' })).toEqual(['events:left']);
});
