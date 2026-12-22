// How the widget looks on the desktop; chosen from the menu.
export const BACKGROUNDS = Object.freeze(['clear', 'light', 'solid']);
export const THEMES = Object.freeze(['none', 'christmas']);
/** Side of the calendar where the coming events open. */
export const SIDES = Object.freeze(['bottom', 'top', 'right', 'left']);
/** The to-do list opens with the events or, like a sticky note, on a side of its own. */
export const TASKS_SIDES = Object.freeze(['same', ...SIDES]);
/** Colour of the sticky note with the to-do list; 'none': no note. The colours are in styles.css. */
export const NOTES = Object.freeze(['yellow', 'orange', 'pink', 'purple', 'blue', 'green', 'none']);
/** What the arrow opens, once the to-do list is on. */
export const ARROWS = Object.freeze(['all', 'tasks']);

/** Layouts by size of the calendar (the window, without the room for an open list). */
export const isSmall = ({ width }) => width < 380;
/** Too low for the days and the list together. */
export const isLow = ({ width, height }) => height < (width < 380 ? 290 : 420);

/** Known values only: a transparent background, no theme, the list below with everything in it otherwise. */
export function toLook(settings) {
  const { background, theme, side, tasksSide, note, arrow } = settings && typeof settings === 'object' ? settings : {};
  return {
    background: BACKGROUNDS.includes(background) ? background : 'clear',
    // 0.5.1 had a second Christmas choice.
    theme: theme === 'christmas-always' ? 'christmas' : THEMES.includes(theme) ? theme : 'none',
    side: SIDES.includes(side) ? side : 'bottom',
    tasksSide: TASKS_SIDES.includes(tasksSide) ? tasksSide : 'same',
    note: NOTES.includes(note) ? note : 'yellow',
    arrow: ARROWS.includes(arrow) ? arrow : 'all',
  };
}
