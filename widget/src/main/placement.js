// Window sizes offered in the tray menu, where a resized window goes, and the
// room it takes beside the calendar while the list of the coming events is open.
import { isLow, isSmall } from '../shared/look.js';

export const MIN_SIZE = Object.freeze({ width: 240, height: 260 });

export const SIZES = Object.freeze({
  small: Object.freeze({ width: 260, height: 380 }),
  medium: Object.freeze({ width: 380, height: 480 }),
  large: Object.freeze({ width: 460, height: 600 }),
});

/** New start on one axis: keeps the edge nearest to the screen's, inside the work area. */
function place(start, length, newLength, areaStart, areaLength) {
  const nearEnd = start + length / 2 > areaStart + areaLength / 2;
  const wanted = nearEnd ? start + length - newLength : start;
  return Math.max(areaStart, Math.min(wanted, areaStart + areaLength - newLength));
}

/** @returns {{x:number,y:number,width:number,height:number}} */
export function resizeAnchored(bounds, size, area) {
  return {
    x: place(bounds.x, bounds.width, size.width, area.x, area.width),
    y: place(bounds.y, bounds.height, size.height, area.y, area.height),
    width: size.width,
    height: size.height,
  };
}

const WIDE = 246; // beside the calendar
const HIGH = 190; // above or below it
const HIGH_WITH_TASKS = 290;
const DAYS_END = 262; // in the small layout nothing is drawn below this
const OPPOSITE = Object.freeze({ left: 'right', right: 'left', top: 'bottom', bottom: 'top' });

/**
 * Where the list opens, outside the calendar: on the chosen side, or on the
 * opposite one when the screen ends there.
 * @param {boolean} [tasks] the to-do list comes after the events
 * @returns {{side: string, size: number}|null} null: inside the window
 */
export function roomFor(bounds, side, area, tasks = false) {
  if (side === 'bottom' && !tasks && !isLow(bounds)) return null; // the window has room for it
  const free = {
    left: bounds.x - area.x,
    right: area.x + area.width - bounds.x - bounds.width,
    top: bounds.y - area.y,
    bottom: area.y + area.height - bounds.y - bounds.height,
  };
  const wanted = (s) => {
    if (s === 'left' || s === 'right') return WIDE;
    if (!tasks) return HIGH;
    // Below the small layout, the empty end of the window counts too.
    const empty = s === 'bottom' && isSmall(bounds) ? Math.max(0, bounds.height - DAYS_END) : 0;
    return Math.max(HIGH / 2, HIGH_WITH_TASKS - empty);
  };
  const enough = (s) => Math.min(wanted(s), s === 'left' || s === 'right' ? WIDE : HIGH);
  const found = [side, OPPOSITE[side]].find((s) => free[s] >= enough(s));
  return found ? { side: found, size: Math.min(wanted(found), free[found]) } : null;
}

/**
 * Where the events and the to-do list open: together, or each on its own side.
 * @param {{side: string, tasksSide: string, arrow: string}} look
 * @param {boolean} tasks whether the to-do list is on
 * @returns {{events: {side: string, size: number}|null, tasks: {side: string, size: number}|null}}
 *   the same side for both: one list; null: inside the window
 */
export function planRooms(bounds, { side, tasksSide, arrow }, area, tasks) {
  if (!tasks || tasksSide === 'free') return { events: roomFor(bounds, side, area), tasks: null };
  const own = tasksSide === 'same' ? side : tasksSide;
  if (arrow === 'tasks') return { events: null, tasks: roomFor(bounds, own, area, true) };
  const todo = own === side ? null : roomFor(bounds, own, area, true);
  if (todo) {
    const events = roomFor(bounds, side, area);
    const taken = events ? events.side : side === 'bottom' && 'bottom';
    if (taken !== todo.side) return { events, tasks: todo };
  }
  const both = roomFor(bounds, side, area, true);
  return { events: both, tasks: both };
}

/** The window with that room, or without it (sign -1); the calendar stays where it is. */
export function withRoom(bounds, { side, size }, sign = 1) {
  const d = size * sign;
  if (side === 'left') return { ...bounds, x: bounds.x - d, width: bounds.width + d };
  if (side === 'right') return { ...bounds, width: bounds.width + d };
  if (side === 'top') return { ...bounds, y: bounds.y - d, height: bounds.height + d };
  return { ...bounds, height: bounds.height + d };
}

const GAP = 6;

/**
 * Sticky notes one below the other, in columns beside the calendar, on the side with more room.
 * @param {{width: number, height: number}[]} sizes
 * @returns {{x: number, y: number}[]}
 */
export function lineUp(calendar, sizes, area) {
  const [left, right] = [calendar.x - area.x, area.x + area.width - calendar.x - calendar.width];
  const toRight = right >= left;
  const end = area.y + area.height;
  let edge = toRight ? calendar.x + calendar.width : calendar.x;
  let y = calendar.y;
  let widest = 0;
  return sizes.map(({ width, height }) => {
    if (y + height > end && widest) { // next column, from the top
      edge += (widest + GAP) * (toRight ? 1 : -1);
      y = area.y;
      widest = 0;
    }
    const x = toRight ? edge : edge - width;
    const at = { x: Math.max(area.x, Math.min(x, area.x + area.width - width)), y: Math.max(area.y, Math.min(y, end - height)) };
    y = at.y + height + GAP;
    widest = Math.max(widest, width);
    return at;
  });
}

const GRIP = 40; // enough of a window to take it back

/** Whether it can be seen and moved: not left on a screen that is no longer there. */
export function withinReach(b, areas) {
  return areas.some((a) =>
    b.x + b.width >= a.x + GRIP && b.x <= a.x + a.width - GRIP && b.y >= a.y - GRIP / 2 && b.y <= a.y + a.height - GRIP);
}

/** A place for a new sticky note: beside the calendar, each a little lower than those already there. */
export function placeBeside(calendar, { width, height }, area, taken = []) {
  const right = calendar.x + calendar.width;
  const x = right + width <= area.x + area.width ? right : Math.max(area.x, calendar.x - width);
  const lowest = Math.max(area.y, area.y + area.height - height);
  const free = (at) => !taken.some((t) => Math.abs(t.x - at.x) < 20 && Math.abs(t.y - at.y) < 20);
  for (let i = 0; i < 12; i++) {
    const at = { x: Math.max(area.x, Math.min(x + 12 * (i % 6), area.x + area.width - width)), y: Math.min(calendar.y + 34 * i, lowest) };
    if (free(at)) return { ...at, width, height };
  }
  return { x, y: Math.min(calendar.y, lowest), width, height };
}
