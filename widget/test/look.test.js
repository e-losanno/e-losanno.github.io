import { test, expect } from 'vitest';
import { BACKGROUNDS, THEMES, SIDES, toLook, isLow, isSmall } from '../src/shared/look.js';
import { COLOR_CHOICES, EVENT_COLORS, isColorId } from '../src/shared/colors.js';
import S from '../src/shared/strings.js';

test('keeps known looks, falls back to transparent without a theme', () => {
  for (const background of BACKGROUNDS) for (const theme of THEMES) for (const side of SIDES) expect(toLook({ background, theme, side, bounds: 1 })).toEqual({ background, theme, side });
  for (const v of [undefined, null, 'x', {}, { background: ['solid'], theme: 3, side: 'up' }]) expect(toLook(v)).toEqual({ background: 'clear', theme: 'none', side: 'bottom' });
});

test('the second Christmas of version 0.5.1 is Christmas', () => {
  expect(toLook({ theme: 'christmas-always' }).theme).toBe('christmas');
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
});
