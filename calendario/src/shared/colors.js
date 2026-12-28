// Google Calendar's event colours, by colorId, as its apps show them. (The
// API's own /colors list still has the older, paler ones.)
export const EVENT_COLORS = Object.freeze({
  1: '#7986cb', 2: '#33b679', 3: '#8e24aa', 4: '#e67c73', 5: '#f6bf26', 6: '#f4511e',
  7: '#039be5', 8: '#616161', 9: '#3f51b5', 10: '#0b8043', 11: '#d50000',
});

/** Order in the event form; '' is the calendar's own colour. */
export const COLOR_CHOICES = Object.freeze(['', '11', '4', '6', '5', '2', '10', '7', '9', '1', '3', '8']);

export const isColorId = (v) => v === '' || (typeof v === 'string' && Object.hasOwn(EVENT_COLORS, v));
