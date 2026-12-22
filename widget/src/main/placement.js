// Window sizes offered in the tray menu, where a resized window goes, and the
// room it takes beside the calendar while the list of the coming events is open.
import { isLow } from '../shared/look.js';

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

const ROOM = Object.freeze({ left: 246, right: 246, top: 190, bottom: 190 });
const OPPOSITE = Object.freeze({ left: 'right', right: 'left', top: 'bottom', bottom: 'top' });

/**
 * Where the list opens, outside the calendar: on the chosen side, or on the
 * opposite one when the screen ends there.
 * @returns {{side: string, size: number}|null} null: inside the window
 */
export function roomFor(bounds, side, area) {
  if (side === 'bottom' && !isLow(bounds)) return null; // the window has room for it
  const free = {
    left: bounds.x - area.x,
    right: area.x + area.width - bounds.x - bounds.width,
    top: bounds.y - area.y,
    bottom: area.y + area.height - bounds.y - bounds.height,
  };
  const found = [side, OPPOSITE[side]].find((s) => free[s] >= ROOM[s]);
  return found ? { side: found, size: ROOM[found] } : null;
}

/** The window with that room, or without it (sign -1); the calendar stays where it is. */
export function withRoom(bounds, { side, size }, sign = 1) {
  const d = size * sign;
  if (side === 'left') return { ...bounds, x: bounds.x - d, width: bounds.width + d };
  if (side === 'right') return { ...bounds, width: bounds.width + d };
  if (side === 'top') return { ...bounds, y: bounds.y - d, height: bounds.height + d };
  return { ...bounds, height: bounds.height + d };
}
