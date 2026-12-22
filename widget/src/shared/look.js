// How the widget looks on the desktop; chosen from the menu.
export const BACKGROUNDS = Object.freeze(['clear', 'light', 'solid']);
export const THEMES = Object.freeze(['none', 'christmas']);
/** Side of the calendar where the coming events open. */
export const SIDES = Object.freeze(['bottom', 'top', 'right', 'left']);

/** Layouts by size of the calendar (the window, without the room for an open list). */
export const isSmall = ({ width }) => width < 380;
/** Too low for the days and the list together. */
export const isLow = ({ width, height }) => height < (width < 380 ? 290 : 420);

/** Known values only: a transparent background, no theme and the list below otherwise. */
export function toLook(settings) {
  const { background, theme, side } = settings && typeof settings === 'object' ? settings : {};
  return {
    background: BACKGROUNDS.includes(background) ? background : 'clear',
    // 0.5.1 had a second Christmas choice.
    theme: theme === 'christmas-always' ? 'christmas' : THEMES.includes(theme) ? theme : 'none',
    side: SIDES.includes(side) ? side : 'bottom',
  };
}
