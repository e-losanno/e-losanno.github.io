import { test, expect } from 'vitest';
import { SIZES, MIN_SIZE, resizeAnchored } from '../src/main/placement.js';
import S from '../src/shared/strings.js';

const area = { x: 0, y: 0, width: 1920, height: 1040 };
const small = SIZES.small;

test('every size has a tray label and respects the minimum', () => {
  for (const [k, s] of Object.entries(SIZES)) {
    expect(S.tray.sizes[k]).toBeTruthy();
    expect(s.width).toBeGreaterThanOrEqual(MIN_SIZE.width);
    expect(s.height).toBeGreaterThanOrEqual(MIN_SIZE.height);
  }
});

test('a window near the top left keeps that corner', () => {
  expect(resizeAnchored({ x: 20, y: 30, width: 460, height: 600 }, small, area))
    .toEqual({ x: 20, y: 30, ...small });
});

test('a window near the bottom right keeps that corner', () => {
  const b = { x: 1440, y: 430, width: 460, height: 600 };
  const r = resizeAnchored(b, small, area);
  expect(r.x + r.width).toBe(1900);
  expect(r.y + r.height).toBe(1030);
});

test('growing never leaves the work area, on a second display too', () => {
  const second = { x: -1280, y: 100, width: 1280, height: 700 };
  const r = resizeAnchored({ x: -1275, y: 420, width: 260, height: 300 }, SIZES.large, second);
  expect(r).toEqual({ x: -1275, y: 120, ...SIZES.large });
  const tiny = resizeAnchored({ x: 0, y: 0, width: 260, height: 300 }, SIZES.large, { x: 0, y: 0, width: 400, height: 500 });
  expect(tiny).toMatchObject({ x: 0, y: 0 });
});
