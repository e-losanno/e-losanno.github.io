import { test, expect } from 'vitest';
import { BACKGROUNDS, THEMES, toLook } from '../src/shared/look.js';
import { COLOR_CHOICES, EVENT_COLORS, isColorId } from '../src/shared/colors.js';
import S from '../src/shared/strings.js';

test('keeps known looks, falls back to transparent without a theme', () => {
  for (const background of BACKGROUNDS) for (const theme of THEMES) expect(toLook({ background, theme, bounds: 1 })).toEqual({ background, theme });
  for (const v of [undefined, null, 'x', {}, { background: ['solid'], theme: 3 }]) expect(toLook(v)).toEqual({ background: 'clear', theme: 'none' });
});

test('the second Christmas of version 0.5.1 is Christmas', () => {
  expect(toLook({ theme: 'christmas-always' }).theme).toBe('christmas');
});

test('everything in the menus and in the form has a name', () => {
  for (const b of BACKGROUNDS) expect(S.tray.backgrounds[b]).toBeTruthy();
  for (const t of THEMES) expect(S.tray.themes[t]).toBeTruthy();
  for (const c of COLOR_CHOICES) { expect(S.colors[c]).toBeTruthy(); expect(isColorId(c)).toBe(true); }
});

test('colour ids are Google\'s 1 to 11, or none', () => {
  expect(Object.keys(EVENT_COLORS)).toHaveLength(11);
  for (const bad of ['0', '12', 'toString', 11, null, undefined, '#fff']) expect(isColorId(bad)).toBe(false);
});
