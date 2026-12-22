// Window sizes offered in the tray menu, and where a resized window goes.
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
