// How the widget looks on the desktop; chosen from the menu.
export const BACKGROUNDS = Object.freeze(['clear', 'light', 'solid']);
export const THEMES = Object.freeze(['none', 'christmas']);

/** Known values only: a transparent background and no theme otherwise. */
export function toLook(settings) {
  const { background, theme } = settings && typeof settings === 'object' ? settings : {};
  return {
    background: BACKGROUNDS.includes(background) ? background : 'clear',
    // 0.5.1 had a second Christmas choice.
    theme: theme === 'christmas-always' ? 'christmas' : THEMES.includes(theme) ? theme : 'none',
  };
}
