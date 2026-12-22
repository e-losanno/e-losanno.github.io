// How the widget looks on the desktop; chosen from the menu.
export const BACKGROUNDS = Object.freeze(['clear', 'light', 'solid']);
/** 'christmas' shows only while the list of coming events is open. */
export const THEMES = Object.freeze(['none', 'christmas', 'christmas-always']);

/** Known values only: a transparent background and no theme otherwise. */
export function toLook(settings) {
  const { background, theme } = settings && typeof settings === 'object' ? settings : {};
  return {
    background: BACKGROUNDS.includes(background) ? background : 'clear',
    theme: THEMES.includes(theme) ? theme : 'none',
  };
}
