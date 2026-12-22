// A sticky note with free text, in a window of its own. Every change goes at
// once to the main process, which saves it.
import S from '../shared/strings.js';
import { toLook, NOTES } from '../shared/look.js';

const api = window.calendarApi;
const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const COLORS = NOTES.filter((c) => c !== 'none');

/** Text sent to the main process and not yet seen coming back. */
let sent = null;
let folded = false;

const call = (fn) => Promise.resolve().then(fn).catch(() => null);

function setFolded(value) {
  folded = value;
  root.dataset.folded = String(folded);
  $('fold').setAttribute('aria-expanded', String(!folded));
  $('fold').title = folded ? S.notes.unfold : S.notes.fold;
  $('fold').setAttribute('aria-label', $('fold').title);
  if (folded) $('palette').hidden = $('ask').hidden = true;
}

/** Tells the window how high the note is with only its first line. */
function tellFold() {
  return call(() => api.foldPostit(folded, $('todo').offsetHeight + 12));
}

function setColor(color) {
  root.dataset.note = COLORS.includes(color) ? color : COLORS[0];
  for (const b of $('palette').children) b.setAttribute('aria-checked', String(b.dataset.note === root.dataset.note));
}

function setNote(n) {
  if (!n || typeof n.text !== 'string') return;
  if (sent !== null && n.text === sent) sent = null;
  // What is being typed is always newer than what comes from there.
  if (sent === null && n.text !== $('text').value) {
    const { selectionStart } = $('text');
    $('text').value = n.text;
    $('text').setSelectionRange(selectionStart, selectionStart);
  }
  $('saved').textContent = !n.text.trim() ? '' : n.synced ? S.notes.synced : S.notes.local;
}

function toggleIn(id, open) {
  for (const x of ['palette', 'ask']) $(x).hidden = x !== id || !open;
  $('color').setAttribute('aria-expanded', String(id === 'palette' && open));
}

function init() {
  $('title').textContent = S.notes.list;
  $('text').placeholder = S.notes.placeholder;
  $('text').maxLength = 8000;
  $('text').setAttribute('aria-label', S.notes.list);
  for (const [id, label] of [['color', S.notes.color], ['remove', S.notes.remove], ['add', S.notes.add]]) {
    $(id).title = label;
    $(id).setAttribute('aria-label', label);
  }
  $('question').textContent = S.notes.confirmRemove;
  $('no').textContent = S.cancel;
  $('yes').textContent = S.notes.removeYes;
  $('palette').setAttribute('aria-label', S.notes.color);
  $('palette').replaceChildren(...COLORS.map((c) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.note = c;
    b.title = S.tray.notes[c];
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', S.tray.notes[c]);
    b.addEventListener('click', () => {
      setColor(c);
      toggleIn('palette', false);
      call(() => api.colorNote(c));
    });
    return b;
  }));

  $('text').addEventListener('input', () => {
    sent = $('text').value;
    call(() => api.writeNote(sent));
  });
  $('text').addEventListener('focus', () => call(() => api.setEditing(true))); // an app update waits
  $('text').addEventListener('blur', () => call(() => api.setEditing(false)));
  $('fold').addEventListener('click', () => { setFolded(!folded); tellFold(); });
  $('color').addEventListener('click', () => toggleIn('palette', $('palette').hidden));
  $('add').addEventListener('click', () => call(() => api.newNote()));
  $('remove').addEventListener('click', () => {
    if (!$('text').value.trim()) call(() => api.removeNote());
    else toggleIn('ask', $('ask').hidden);
    if (!$('ask').hidden) $('no').focus();
  });
  $('no').addEventListener('click', () => toggleIn('ask', false));
  $('yes').addEventListener('click', () => call(() => api.removeNote()));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleIn('', false); });
}

async function start() {
  if (!api) return;
  init();
  const setLook = (l) => {
    const { background, theme } = toLook(l);
    const other = root.dataset.theme !== undefined && root.dataset.theme !== theme;
    root.dataset.bg = background;
    root.dataset.theme = theme;
    if (other && folded) tellFold(); // the decorations take a little room
  };
  api.onLook(setLook);
  api.onNote(setNote);
  setLook(await call(() => api.getLook()));
  const n = await call(() => api.getPostit());
  setColor(n?.color);
  setNote(n);
  setFolded(n?.folded === true);
  if (folded) tellFold();
  else if (!n?.text) $('text').focus();
  console.log('note-ready');
}

start();
