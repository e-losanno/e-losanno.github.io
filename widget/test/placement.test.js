import { describe, test, expect } from 'vitest';
import { withoutEmptyEnd, SIZES, MIN_SIZE, resizeAnchored, roomFor, planRooms, noteSizeAfter, longestRoom, withRoom, withinReach, placeBeside, lineUp } from '../src/main/placement.js';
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

test('a small calendar loses the empty end it had, and nothing else changes', () => {
  const at = { x: 40, y: 900, width: 240 };
  expect(withoutEmptyEnd({ ...at, height: 368 })).toEqual({ ...at, height: 300 });
  for (const b of [{ ...at, height: 260 }, { ...at, width: 460, height: 600 }]) expect(withoutEmptyEnd(b)).toEqual(b);
});

describe('room for the list', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const small = { x: 800, y: 300, width: 260, height: 380 };
  test('below stays in the window only where the days can give way', () => {
    expect(roomFor({ ...small, width: 460, height: 600 }, 'bottom', area)).toBeNull();
    expect(roomFor(small, 'bottom', area)).toEqual({ side: 'bottom', size: 190 });
    expect(roomFor({ ...small, height: 260 }, 'bottom', area)).toMatchObject({ side: 'bottom' });
  });
  test('the chosen side, or the opposite at the edge of the screen, or none', () => {
    for (const side of ['left', 'right', 'top']) expect(roomFor(small, side, area).side).toBe(side);
    expect(roomFor({ ...small, x: 1650 }, 'right', area).side).toBe('left');
    expect(roomFor({ ...small, x: 10 }, 'left', area).side).toBe('right');
    expect(roomFor({ ...small, y: 20 }, 'top', area).side).toBe('bottom');
    expect(roomFor({ ...small, y: 780, height: 260 }, 'bottom', area).side).toBe('top');
    expect(roomFor({ x: 100, y: 0, width: 460, height: 600 }, 'right', { x: 0, y: 0, width: 700, height: 700 })).toBeNull();
    expect(roomFor({ ...small, x: -300 }, 'right', { x: -1920, y: 0, width: 1920, height: 1040 }).side).toBe('left'); // second screen
  });
  test('with the to-do list: always outside, higher, and with less when the screen is short', () => {
    const large = { x: 800, y: 100, width: 460, height: 600 };
    expect(roomFor(large, 'bottom', area, true)).toEqual({ side: 'bottom', size: 290 });
    expect(roomFor({ ...large, y: 200 }, 'bottom', area, true)).toEqual({ side: 'bottom', size: 240 });
    expect(roomFor({ ...large, y: 400 }, 'bottom', area, true)).toEqual({ side: 'top', size: 290 });
    expect(roomFor(small, 'bottom', area, true)).toEqual({ side: 'bottom', size: 290 });
    expect(roomFor(small, 'right', area, true)).toEqual(roomFor(small, 'right', area));
  });
  test('events and to-do list: together, or each on its own side', () => {
    const plan = (bounds, side, tasksSide, arrow = 'all', tasks = true) => planRooms(bounds, { side, tasksSide, arrow }, area, tasks);
    const right = { side: 'right', size: 246 };
    const left = { side: 'left', size: 246 };
    expect(plan(small, 'right', 'left', 'all', false)).toEqual({ events: right, tasks: null });
    expect(plan(small, 'right', 'same')).toEqual({ events: right, tasks: right });
    expect(plan(small, 'right', 'right')).toEqual({ events: right, tasks: right });
    expect(plan(small, 'right', 'left')).toEqual({ events: right, tasks: left });
    expect(plan(small, 'bottom', 'left')).toEqual({ events: { side: 'bottom', size: 190 }, tasks: left });
    expect(plan({ ...small, width: 460, height: 600 }, 'bottom', 'left')).toEqual({ events: null, tasks: left }); // the events inside
    expect(plan(small, 'right', 'top')).toEqual({ events: right, tasks: { side: 'top', size: 290 } });
    expect(plan(small, 'right', 'left', 'tasks')).toEqual({ events: null, tasks: left });
    expect(plan(small, 'right', 'same', 'tasks')).toEqual({ events: null, tasks: right });
    // At the edge the to-do list would end up where the events are: together.
    expect(plan({ ...small, x: 1650 }, 'left', 'right')).toEqual({ events: left, tasks: left });
    expect(plan({ ...small, y: 0 }, 'bottom', 'top')).toMatchObject({ events: { side: 'bottom' }, tasks: { side: 'bottom' } });
    // No room for it at all: with the events.
    const narrow = { x: 0, y: 0, width: 700, height: 1040 };
    const large = { x: 120, y: 0, width: 460, height: 600 };
    expect(planRooms(large, { side: 'bottom', tasksSide: 'left', arrow: 'all' }, narrow, true)).toMatchObject({ events: { side: 'bottom' }, tasks: { side: 'bottom' } });
  });
  test('the note as large as chosen, on each side', () => {
    const plan = (bounds, tasksSide, noteSize, side = tasksSide === 'bottom' ? 'right' : 'bottom') => planRooms(bounds, { side, tasksSide, arrow: 'all', noteSize }, area, true).tasks;
    const beside = noteSizeAfter(undefined, 'left', { size: 320 });
    expect(plan(small, 'left', beside)).toEqual({ side: 'left', size: 320 });
    expect(plan(small, 'right', beside)).toEqual({ side: 'right', size: 320 });
    expect(plan(small, 'top', beside)).toEqual({ side: 'top', size: 290 }); // above, as always
    const both = noteSizeAfter(noteSizeAfter(beside, 'left', { size: 200, tall: 150 }), 'top', { size: 400 });
    expect(plan({ ...small, y: 450 }, 'top', both)).toEqual({ side: 'top', size: 400, full: true });
    expect(plan(small, 'left', both)).toEqual({ side: 'left', size: 200, tall: 150 });
    expect(noteSizeAfter(both, 'left', { size: 210 })).toEqual({ ...both, wide: 210 }); // only the width
    expect(noteSizeAfter(both, 'left', { tall: 300 })).toEqual({ ...both, tall: 300 }); // only the height
    expect(noteSizeAfter(both, 'left', { size: 'x' })).toEqual(both);
    // The same size comes back.
    for (const size of [44, 100, 300]) expect(plan(small, 'bottom', noteSizeAfter(null, 'bottom', { size }))).toEqual({ side: 'bottom', size, full: true });
    // Less where the screen ends, and on the opposite side when there is no room at all.
    expect(plan({ ...small, x: 260 }, 'left', { wide: 400 })).toEqual({ side: 'left', size: 260 });
    expect(plan({ ...small, x: 100 }, 'left', { wide: 400 })).toEqual({ side: 'right', size: 400 });
    expect(longestRoom({ ...small, x: 260 }, 'left', area)).toBe(260);
    // With the events, and with a damaged file: the usual size.
    expect(planRooms(small, { side: 'right', tasksSide: 'same', arrow: 'all', noteSize: { wide: 400 } }, area, true).tasks).toEqual({ side: 'right', size: 246 });
    for (const bad of [null, 'x', { wide: 'a', high: NaN, tall: null }]) expect(plan(small, 'left', bad)).toEqual({ side: 'left', size: 246 });
    expect(plan(small, 'left', { wide: 1 }).size).toBeGreaterThan(150);
  });
  test('the calendar stays where it is, and the window comes back', () => {
    for (const side of ['left', 'right', 'top', 'bottom']) {
      const open = withRoom(small, { side, size: 200 });
      expect(withRoom(open, { side, size: 200 }, -1)).toEqual(small);
      expect([open.x, open.y]).toEqual([side === 'left' ? 600 : 800, side === 'top' ? 100 : 300]);
      expect(open.width * open.height).toBeGreaterThan(small.width * small.height);
    }
  });
});

test('sticky notes: found again only where they can be reached, new ones beside the calendar', () => {
  const screens = [area, { x: 1920, y: 0, width: 1280, height: 700 }];
  const size = { width: 230, height: 230 };
  expect(withinReach({ x: 2000, y: 100, ...size }, screens)).toBe(true);
  for (const at of [{ x: 4000, y: 100 }, { x: 100, y: 1035 }, { x: 100, y: -400 }, { x: -215, y: 100 }]) expect(withinReach({ ...at, ...size }, screens)).toBe(false);
  const calendar = { x: 800, y: 300, width: 260, height: 380 };
  const taken = [];
  for (let i = 0; i < 15; i++) taken.push(placeBeside(calendar, size, area, taken));
  expect(taken[0]).toEqual({ x: 1060, y: 300, ...size });
  expect(new Set(taken.slice(0, 12).map((t) => `${t.x},${t.y}`)).size).toBe(12);
  for (const t of taken) expect(t.x >= 0 && t.x + t.width <= 1920 && t.y >= 0 && t.y + t.height <= 1040).toBe(true);
  expect(placeBeside({ ...calendar, x: 1650 }, size, area).x).toBe(1420); // on its left at the edge of the screen
});

test('notes put in order: in columns, none over another, all on the screen', () => {
  const sizes = [...Array(9)].map((_, i) => ({ width: 230 + (i % 2) * 40, height: i % 3 ? 230 : 50 }));
  for (const calendar of [{ x: 100, y: 300, width: 260, height: 380 }, { x: 1600, y: 0, width: 260, height: 380 }]) {
    const boxes = lineUp(calendar, sizes, area).map((p, i) => ({ ...p, ...sizes[i] }));
    for (const [i, a] of boxes.entries()) {
      expect(a.x >= 0 && a.x + a.width <= 1920 && a.y >= 0 && a.y + a.height <= 1040).toBe(true);
      for (const b of [...boxes.slice(i + 1), calendar]) expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
    }
  }
  expect(lineUp({ x: 100, y: 300, width: 260, height: 380 }, [], area)).toEqual([]);
});
