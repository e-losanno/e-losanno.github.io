// What a sticky note does, in its own window on the PC (note.js) and below the
// month on the phone. It is a note or a list to tick, always written in place;
// every change goes at once to `api`, which saves it.
import S, { fmt } from '../shared/strings.js';
import { NOTES } from '../shared/look.js';
import { EMPTY_LIST, isBlank, isList, toList, toNote } from '../shared/checklist.js';
import { createChecklist } from './checklist.js';

const COLORS = NOTES.filter((c) => c !== 'none');
const MAX_TEXT = 8000;
const call = (fn) => Promise.resolve().then(fn).catch(() => null);

/**
 * @param {HTMLElement} root holds the parts of the note (see note.html), found by id or data-id
 * @param {object} api the calls of one note
 * @param {{local?: string}} [texts] local: said when the note is saved only here
 */
export function createNote(root, api, { local = S.notes.local } = {}) {
  const parts = Object.fromEntries([...root.querySelectorAll('[id], [data-id]')].map((n) => [n.id || n.dataset.id, n]));
  const $ = (id) => parts[id];

  /** Text sent to the main process and not yet seen coming back. */
  let sent = null;
  let folded = false;
  /** The people to send to, and the one chosen: an email, or '' for a new one. */
  let book = { me: '', people: [] };
  let chosen = '';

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

  // --- a note, or a list ---

  const list = createChecklist($('list'), { max: MAX_TEXT, onChange: () => write() });
  const words = () => (root.dataset.kind === 'list' ? list.text : $('text').value);

  function show(text) {
    const kind = isList(text) ? 'list' : 'note';
    root.dataset.kind = kind;
    for (const b of $('kind').children) b.setAttribute('aria-checked', String(b.dataset.kind === kind));
    $('text').hidden = kind === 'list';
    $('list').hidden = kind !== 'list';
    if (kind === 'list') { list.set(text); return; }
    if ($('text').value === text) return;
    const { selectionStart } = $('text');
    $('text').value = text;
    $('text').setSelectionRange(selectionStart, selectionStart);
  }

  function write() {
    sent = words();
    call(() => api.writeNote(sent));
  }

  function focus() {
    if (root.dataset.kind === 'list') list.focus();
    else $('text').focus();
  }

  /** Changed by mistake and back: the ticks are still there. */
  let ticks = '';
  function setKind(kind) {
    if (kind !== root.dataset.kind) {
      const text = words();
      if (kind === 'note') ticks = text;
      show(kind === 'note' ? toNote(text) : isBlank(text) ? EMPTY_LIST : toNote(ticks) === text ? ticks : toList(text));
      write();
    }
    focus();
  }

  function setNote(n) {
    if (!n || typeof n.text !== 'string') return;
    if (sent !== null && n.text === sent) sent = null;
    // What is being typed is always newer than what comes from there.
    if (sent === null && n.text !== words()) show(n.text);
    $('sent').textContent = n.sent ? fmt(n.sent.got ? S.post.got : S.post.sent, { name: n.sent.name }) : '';
    title = n.from ? fmt(S.notes.from, { name: n.from }) : S.notes.list;
    showTitle(false);
    $('saved').textContent = isBlank(n.text) ? '' : n.synced ? S.notes.synced : local;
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
  function showTitle(first) {
    $('title').textContent = (first && folded && toNote(words()).trim().split('\n')[0]) || title;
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
    $('text').maxLength = MAX_TEXT;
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

    $('kind').setAttribute('aria-label', S.notes.kind);
    $('kind').replaceChildren(...['note', 'list'].map((kind) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.kind = kind;
      b.textContent = S.notes.kinds[kind];
      b.setAttribute('role', 'radio');
      b.addEventListener('click', () => setKind(kind));
      return b;
    }));
    show('');

    $('text').addEventListener('input', write);
    for (const n of [$('text'), $('list')]) {
      n.addEventListener('focusin', () => call(() => api.setEditing(true))); // an app update waits
      n.addEventListener('focusout', (e) => { if (!n.contains(e.relatedTarget)) call(() => api.setEditing(false)); });
    }
    $('fold').addEventListener('click', () => { setFolded(!folded); tellFold(); });
    $('color').addEventListener('click', () => toggleIn('palette', $('palette').hidden));
    $('add').addEventListener('click', () => call(() => api.newNote()));
    $('remove').addEventListener('click', () => {
      if (isBlank(words())) call(() => api.removeNote());
      else toggleIn('ask', $('ask').hidden);
      if (!$('ask').hidden) $('no').focus();
    });
    $('no').addEventListener('click', () => toggleIn('ask', false));
    $('send').addEventListener('click', () => ($('post').hidden ? openPost() : toggleIn('post', false)));
    $('post-no').addEventListener('click', () => toggleIn('post', false));
    $('post').addEventListener('submit', send);
    $('open-letter')?.addEventListener('click', openLetter); // not on the phone: the letters open on the PC
    root.addEventListener('mouseenter', () => showTitle(true));
    root.addEventListener('mouseleave', () => showTitle(false));
    $('yes').addEventListener('click', () => call(() => api.removeNote()));
    root.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleIn('', false); });
  }

  init();
  return { setNote, setColor, setFolded, showLetter, tellFold, focus, get folded() { return folded; } };
}
