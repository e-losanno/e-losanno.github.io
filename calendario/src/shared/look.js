// How the widget looks on the desktop; chosen from the menu.
export const BACKGROUNDS = Object.freeze(['clear', 'light', 'solid']);
export const THEMES = Object.freeze(['none', 'black', 'professional', 'luxury', 'easter', 'summer', 'autumn', 'halloween', 'christmas', 'forest', 'wizards', 'rings', 'galaxy']);
/** Side of the calendar where the coming events open. */
export const SIDES = Object.freeze(['bottom', 'top', 'right', 'left']);
/** The to-do list opens with the events, on a side of its own, or it is a sticky note free on the desktop. */
export const TASKS_SIDES = Object.freeze(['same', ...SIDES, 'free']);
/** Colour of the sticky note with the to-do list; 'none': no note. The colours are in styles.css. */
export const NOTES = Object.freeze(['yellow', 'orange', 'pink', 'purple', 'blue', 'green', 'none']);
/** What the arrow opens, once the to-do list is on. */
export const ARROWS = Object.freeze(['all', 'tasks']);

/** Layouts by size of the calendar (the window, without the room for an open list). */
export const isSmall = ({ width }) => width < 380;
/** Too low for the days and the list together. */
export const isLow = ({ width, height }) => height < (width < 380 ? 290 : 420);
/** The same for the list alone: opened inside the window, it takes the place of the days. */
export const listCoversDays = ({ width, height }) => height < (width < 380 ? 370 : 420);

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

/** The day of each theme, with its picture. */
const FEASTS = Object.freeze({
  luxury: ['12-31', '🥂'], easter: ['easter', '🐣'], summer: ['08-15', '🍉'], autumn: ['11-11', '🌰'], halloween: ['10-31', '🎃'],
  christmas: ['12-25', '🎄'], forest: ['06-21', '🍄'], wizards: ['09-01', '🦉'], rings: ['09-22', '💍'], galaxy: ['05-04', '🚀'],
});

/** Easter Sunday of a year of the Gregorian calendar, as MM-DD. */
function easterOf(year) {
  const century = Math.floor(year / 100);
  const golden = year % 19;
  const moon = (19 * golden + century - Math.floor(century / 4) - Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3) + 15) % 30;
  const toSunday = (32 + 2 * (century % 4) + 2 * Math.floor((year % 100) / 4) - moon - (year % 4)) % 7;
  const late = Math.floor((golden + 11 * moon + 22 * toSunday) / 451);
  const n = moon + toSunday - 7 * late + 114;
  return `${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
}

/** @param {string} date YYYY-MM-DD @returns {string} the picture of that day, if the theme has one there */
export function feastOn(theme, date) {
  const [day, picture] = FEASTS[theme] ?? [];
  if (!day) return '';
  return date.slice(5) === (day === 'easter' ? easterOf(Number(date.slice(0, 4))) : day) ? picture : '';
}

/**
 * The arrows on the edges of the calendar: one for both lists when they open together, or one each.
 * @param {boolean} tasks whether the to-do list is on
 * @returns {{opens: ('events'|'tasks')[], side: string}[]}
 */
export function arrowsFor({ side, tasksSide, arrow }, tasks) {
  if (!tasks || tasksSide === 'free') return [{ opens: ['events'], side }];
  const own = tasksSide === 'same' ? side : tasksSide;
  if (arrow === 'tasks') return [{ opens: ['tasks'], side: own }];
  if (own === side) return [{ opens: ['events', 'tasks'], side }];
  return [{ opens: ['events'], side }, { opens: ['tasks'], side: own }];
}
