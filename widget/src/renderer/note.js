// A sticky note in a window of its own.
import { toLook } from '../shared/look.js';
import { isBlank } from '../shared/checklist.js';
import { createNote } from './note-view.js';

const api = window.calendarApi;
const root = document.documentElement;
const call = (fn) => Promise.resolve().then(fn).catch(() => null);

async function start() {
  if (!api) return;
  const note = createNote(root, api);
  const setLook = (l) => {
    const { background, theme } = toLook(l);
    const other = root.dataset.theme !== undefined && root.dataset.theme !== theme;
    root.dataset.bg = background;
    root.dataset.theme = theme;
    if (other && note.folded) note.tellFold(); // the decorations take a little room
  };
  api.onLook(setLook);
  api.onNote(note.setNote);
  api.onFold((v) => { if (root.dataset.letter !== 'closed' && v !== note.folded) { note.setFolded(v); note.tellFold(); } });
  setLook(await call(() => api.getLook()));
  const n = await call(() => api.getPostit());
  note.setColor(n?.color);
  note.setNote(n);
  note.setFolded(n?.folded === true);
  if (n?.fresh) note.showLetter(n);
  if (note.folded) note.tellFold();
  else if (isBlank(n?.text ?? '') && !n?.fresh) note.focus();
  console.log('note-ready');
}

start();
