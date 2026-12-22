// How the widget panel is painted on the desktop; chosen from the tray menu.
export const BACKGROUNDS = Object.freeze(['clear', 'light', 'solid']);

/** @returns {'clear'|'light'|'solid'} the value itself when known, else transparent */
export function toBackground(v) {
  return BACKGROUNDS.includes(v) ? v : 'clear';
}
