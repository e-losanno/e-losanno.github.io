// A sticky note with free text, in a window of its own. Every change goes at
// once to the main process, which saves it.
import S, { fmt } from '../shared/strings.js';
import { toLook, NOTES } from '../shared/look.js';

const api = window.calendarApi;
const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const COLORS = NOTES.filter((c) => c !== 'none');

/** Text sent to the main process and not yet seen coming back. */
let sent = null;
let folded = false;
/** The people to send to, and the one chosen: an email, or '' for a new one. */
let book = { me: '', people: [] };
let chosen = '';

const call = (fn) => Promise.resolve().then(fn).catch(() => null);

function setFolded(value) {
  folded = value;
  root.dataset.folded = String(folded);
  $('fold').setAttribute('aria-expanded', String(!folded));
  $('fold').title = folded ? S.notes.unfold : S.notes.fold;
  $('fold').setAttribute('aria-label', $('fold').title);
  if (folded) toggleIn('', false);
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
  $('sent').textContent = n.sent ? fmt(n.sent.got ? S.post.got : S.post.sent, { name: n.sent.name }) : '';
  title = n.from ? fmt(S.notes.from, { name: n.from }) : S.notes.list;
  showTitle(false);
  $('saved').textContent = !n.text.trim() ? '' : n.synced ? S.notes.synced : S.notes.local;
}

/** One panel at a time under the first line. */
function toggleIn(id, open) {
  for (const x of ['palette', 'ask', 'post']) $(x).hidden = x !== id || !open;
  root.dataset.panel = open ? id : '';
  $('color').setAttribute('aria-expanded', String(id === 'palette' && open));
  $('send').setAttribute('aria-expanded', String(id === 'post' && open));
}

/** Closed notes look the same: with the mouse on one, its first words. */
let title = S.notes.list;
function showTitle(words) {
  $('title').textContent = (words && folded && $('text').value.trim().split('\n')[0]) || title;
}

// --- a note that someone sent: an envelope, until it is opened ---

function showLetter(n) {
  const name = n.from;
  $('sender').textContent = fmt(S.notes.from, { name });
  $('open-letter').setAttribute('aria-label', fmt(S.notes.openLetter, { name }));
  $('open-letter').title = fmt(S.notes.openLetter, { name });
  root.dataset.letter = 'closed';
  $('letter').hidden = false;
  $('todo').hidden = true;
}

function openLetter() {
  if (root.dataset.letter !== 'closed') return;
  root.dataset.letter = 'opening';
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  setTimeout(() => {
    root.dataset.letter = 'open';
    $('letter').hidden = true;
    $('todo').hidden = false;
    call(() => api.openNote());
  }, still ? 0 : 950);
}

// --- sending ---

function showPeople() {
  $('people').replaceChildren(...book.people.map(({ email, name }) => {
    const label = name || email;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'person';
    b.textContent = label;
    b.title = email;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(chosen === email));
    b.addEventListener('click', () => { chosen = email; showPeople(); });
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'forget';
    x.textContent = '×';
    x.title = fmt(S.post.forget, { name: label });
    x.setAttribute('aria-label', x.title);
    x.addEventListener('click', async () => {
      await call(() => api.forgetPerson(email));
      book.people = book.people.filter((p) => p.email !== email);
      if (chosen === email) chosen = book.people[0]?.email ?? '';
      showPeople();
    });
    const row = document.createElement('span');
    row.append(b, x);
    return row;
  }));
  if (book.people.length) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'person';
    b.textContent = S.post.other;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(!chosen));
    b.addEventListener('click', () => { chosen = ''; showPeople(); $('email').focus(); });
    $('people').append(b);
  }
  $('other').hidden = !!chosen;
}

async function openPost() {
  const r = await call(() => api.getPeople());
  if (Array.isArray(r?.people)) book = r;
  chosen = book.people.some((p) => p.email === chosen) ? chosen : book.people[0]?.email ?? '';
  $('post-err').textContent = '';
  $('me').value = book.me;
  $('l-me').hidden = !!book.me;
  showPeople();
  toggleIn('post', true);
  (chosen ? $('go') : $('email')).focus();
}

async function send(e) {
  e.preventDefault();
  if ($('go').disabled) return;
  $('post-err').textContent = '';
  $('go').disabled = true;
  $('go').textContent = S.post.sending;
  const r = await call(() => api.sendNote({ email: chosen || $('email').value, name: chosen ? '' : $('name').value, me: $('me').value }));
  $('go').disabled = false;
  $('go').textContent = S.post.go;
  if (!r?.ok) { $('post-err').textContent = r?.error || S.post.failed; return; }
  $('email').value = $('name').value = '';
  toggleIn('', false);
  $('plane').hidden = false; // flies away
  setTimeout(() => { $('plane').hidden = true; }, 1000);
}

function init() {
  $('title').textContent = S.notes.list;
  $('post-to').textContent = S.post.to;
  for (const [id, label] of [['email', S.post.email], ['name', S.post.name], ['me', S.post.me]]) {
    $(id).placeholder = label; // no room for labels above in a small note
    $(id).title = label;
    $(id).setAttribute('aria-label', label);
  }
  $('post-no').textContent = S.cancel;
  $('go').textContent = S.post.go;
  $('text').placeholder = S.notes.placeholder;
  $('text').maxLength = 8000;
  $('text').setAttribute('aria-label', S.notes.list);
  for (const [id, label] of [['color', S.notes.color], ['send', S.post.send], ['remove', S.notes.remove], ['add', S.notes.add]]) {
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
  $('send').addEventListener('click', () => ($('post').hidden ? openPost() : toggleIn('post', false)));
  $('post-no').addEventListener('click', () => toggleIn('post', false));
  $('post').addEventListener('submit', send);
  $('open-letter').addEventListener('click', openLetter);
  root.addEventListener('mouseenter', () => showTitle(true));
  root.addEventListener('mouseleave', () => showTitle(false));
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
  api.onFold((v) => { if (root.dataset.letter !== 'closed' && v !== folded) { setFolded(v); tellFold(); } });
  setLook(await call(() => api.getLook()));
  const n = await call(() => api.getPostit());
  setColor(n?.color);
  setNote(n);
  setFolded(n?.folded === true);
  if (n?.fresh) showLetter(n);
  if (folded) tellFold();
  else if (!n?.text && !n?.fresh) $('text').focus();
  console.log('note-ready');
}

start();
