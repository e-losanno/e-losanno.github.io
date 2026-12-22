import { test, expect } from 'vitest';
import { BACKGROUNDS, toBackground } from '../src/shared/background.js';
import S from '../src/shared/strings.js';

test('keeps the known backgrounds', () => {
  for (const b of BACKGROUNDS) expect(toBackground(b)).toBe(b);
});

test('anything else falls back to transparent', () => {
  for (const v of [undefined, null, '', 'pink', 3, {}, ['solid']]) expect(toBackground(v)).toBe('clear');
});

test('every background has a tray label', () => {
  for (const b of BACKGROUNDS) expect(S.tray.backgrounds[b]).toBeTruthy();
});
