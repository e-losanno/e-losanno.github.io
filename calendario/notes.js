// The sticky notes below the month: the same as on the PC, side by side, and
// written in place.
import { createNote } from './src/renderer/note-view.js';
import { isBlank } from './src/shared/checklist.js';
import { T } from './texts.js';

/**
 * @param {object} deps
 * @param {ReturnType<import('../src/main/core.js').createCore>} deps.core
 * @param {import('./store.js').PhoneStore} deps.store
 * @param {(what: ''|'note') => void} deps.onWriting
 * @param {() => string} deps.problem why Google did not give the permission
 * @returns {{showStrip: () => void}}
 */
export function watchNotes({ core, store, onWriting, problem }) {
  const $ = (id) => document.getElementById(id);
  const strip = $('strip');
  /** @type {Map<string, {node: HTMLElement, view: ReturnType<typeof createNote>}>} */
  const cards = new Map();
  /** Until a finger moves them, the first is in sight, also when others arrive before it. */
  let moved = false;
  strip.addEventListener('pointerdown', () => { moved = true; });
  const toStart = () => { if (!moved) requestAnimationFrame(() => { strip.scrollLeft = 0; }); };
  const colors = () => store.getSettings().noteColors ?? {};

  function button(text, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  /** Opened with the keyboard at once: it must happen while the finger is still on the button. */
  function add(kind) {
    moved = true;
    const key = core.newNote(kind);
    const card = cards.get(key);
    card?.node.scrollIntoView({ block: 'nearest', inline: 'center' });
    card?.view.focus();
  }

  function newCard(key) {
    const node = document.createElement('div');
    node.className = 'sticky';
    node.dataset.view = 'note';
    node.append($('note').content.cloneNode(true));
    const part = (id) => node.querySelector(`[data-id=${id}]`);
    part('color').before(part('kind')); // more room to write, in a low note
    part('saved').parentElement.before(part('title'));
    const view = createNote(node, {
      writeNote: (text) => core.writeNote(key, text),
      colorNote: (color) => store.setSettings({ noteColors: { ...colors(), [key]: color } }),
      removeNote: () => core.removeNote(key),
      newNote: () => add('note'),
      getPeople: () => core.getPeople(),
      forgetPerson: core.forgetPerson,
      sendNote: (to) => core.sendNote(key, to),
      setEditing(on) {
        onWriting(on ? 'note' : '');
        if (!on) window.scrollTo(0, 0); // the iPhone moves the page up for the keyboard, and may leave it there
      },
    }, T.notes);
    view.setColor(colors()[key]);
    strip.insertBefore(node, $('things'));
    return { node, view };
  }

  function draw(list) {
    const keys = new Set(list.map((n) => n.key));
    for (const [key, { node }] of cards) {
      if (keys.has(key)) continue;
      node.remove();
      cards.delete(key);
      const { [key]: _, ...rest } = colors();
      store.setSettings({ noteColors: rest });
    }
    for (const n of list) {
      if (!cards.has(n.key)) cards.set(n.key, newCard(n.key));
      cards.get(n.key).view.setNote(n);
      cards.get(n.key).node.toggleAttribute('data-from', !!n.from);
    }
    toStart();
  }

  function drawAsk({ status, tasks }) {
    toStart();
    const card = $('ask-notes');
    card.hidden = status === 'signin' || (!!tasks && !tasks.error);
    if (!card.hidden) card.querySelector('p').textContent = problem() || T.notes.ask;
  }

  const allow = button(T.notes.allow, async () => {
    allow.disabled = true;
    const r = await core.signInForTasks();
    allow.disabled = false;
    if (!r.ok && r.error) $('ask-notes').querySelector('p').textContent = r.error;
  });
  allow.classList.add('ok');
  allow.id = 'allow-notes';
  $('ask-notes').append(document.createElement('p'), allow);
  $('new-notes').append(button(T.notes.newNote, () => add('note')), button(T.notes.newList, () => add('list')));

  const showStrip = () => { document.documentElement.dataset.strip = String(store.getSettings().showNotes !== false); };
  showStrip();
  draw(core.getNotes());
  core.onNotes(draw);
  drawAsk(core.getState());
  core.onState(drawAsk);
  return { showStrip };
}

/** Whether something written is only on this phone. */
export const unsaved = (core) => core.getNotes().some((n) => !n.synced && !isBlank(n.text));
