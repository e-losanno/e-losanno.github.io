// A list to tick inside a sticky note, written like a text: Enter goes to a new
// line, Backspace at the start joins it to the one above. The last line is
// always empty, ready for one more.
import S, { fmt } from '../shared/strings.js';
import { readItems, writeItems } from '../shared/checklist.js';

const GROWS = globalThis.CSS?.supports('field-sizing', 'content');

/**
 * @param {HTMLElement} box
 * @param {{onChange: () => void, max: number}} o max: characters in all
 */
export function createChecklist(box, { onChange, max }) {
  /** @type {{node: HTMLElement, tick: HTMLButtonElement, field: HTMLTextAreaElement, done: boolean}[]} */
  let rows = [];
  const items = () => rows.map(({ field, done }) => ({ text: field.value, done }));
  const text = () => writeItems(items());
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'clear-done';
  clear.textContent = S.notes.clearDone;
  clear.addEventListener('click', () => {
    for (const r of rows.filter((x) => x.done)) drop(r);
    changed();
  });
  box.append(clear);

  function grow(field) {
    if (GROWS) return;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
  }
  if (!GROWS) new ResizeObserver(() => rows.forEach((r) => grow(r.field))).observe(box);

  function focus(r, at = r.field.value.length) {
    r.field.focus();
    r.field.setSelectionRange(at, at);
  }

  function paint(r) {
    const words = r.field.value.trim();
    r.node.classList.toggle('done', r.done);
    r.node.classList.toggle('blank', !words);
    r.tick.disabled = !words;
    r.tick.setAttribute('aria-checked', String(r.done));
    r.tick.setAttribute('aria-label', fmt(r.done ? S.tasks.undone : S.tasks.done, { t: words }));
  }

  /** The empty line at the end, and only that one. */
  function tidy() {
    const empty = (r) => r && !r.field.value.trim();
    while (rows.length > 1 && empty(rows.at(-1)) && empty(rows.at(-2))) {
      const last = rows.at(-1);
      if (last.field === document.activeElement) focus(rows.at(-2));
      drop(last);
    }
    if (!empty(rows.at(-1))) insert(rows.length, '', false);
    rows.forEach((r, i) => { r.field.placeholder = i === rows.length - 1 ? S.notes.item : ''; });
    clear.hidden = !rows.some((r) => r.done);
  }

  function changed() {
    tidy();
    onChange();
  }

  function drop(r) {
    rows = rows.filter((x) => x !== r);
    r.node.remove();
  }

  /** @returns the new line */
  function insert(i, words, done) {
    const node = document.createElement('div');
    node.className = 'task';
    const tick = document.createElement('button');
    tick.type = 'button';
    tick.className = 'tick';
    tick.setAttribute('role', 'checkbox');
    const field = document.createElement('textarea');
    field.className = 'what';
    field.rows = 1;
    field.value = words;
    field.setAttribute('aria-label', S.notes.item);
    node.append(tick, field);
    const r = { node, tick, field, done };
    box.insertBefore(node, rows[i]?.node ?? clear);
    rows.splice(i, 0, r);
    tick.addEventListener('click', () => { r.done = !r.done; paint(r); changed(); });
    field.addEventListener('input', () => typed(r));
    field.addEventListener('keydown', (e) => key(e, r));
    field.addEventListener('blur', () => {
      if (!rows.includes(r) || r === rows.at(-1) || field.value.trim() || !document.hasFocus()) return;
      drop(r); // left empty
      changed();
    });
    paint(r);
    grow(field);
    return r;
  }

  function typed(r) {
    const { field } = r;
    const over = text().length - max;
    if (over > 0) field.value = field.value.slice(0, -over);
    if (/[\r\n]/.test(field.value)) { // Enter, or several lines pasted
      const after = field.value.length - field.selectionStart;
      const [first, ...rest] = field.value.split(/\r?\n/);
      field.value = first;
      let last = r;
      for (const words of rest) {
        const i = rows.indexOf(last) + 1;
        last = !words && rows[i] && !rows[i].field.value ? rows[i] : insert(i, words, false);
      }
      focus(last, Math.max(0, last.field.value.length - after));
    }
    if (!field.value.trim()) r.done = false;
    paint(r);
    grow(field);
    changed();
    document.activeElement?.scrollIntoView?.({ block: 'nearest' });
  }

  /** The second line goes at the end of the first. */
  function join(a, b) {
    const at = a.field.value.length;
    a.field.value += b.field.value;
    if (!at) a.done = b.done;
    focus(a, at);
    drop(b);
    paint(a);
    grow(a.field);
    changed();
  }

  function key(e, r) {
    if (e.isComposing) return;
    const { value, selectionStart: from, selectionEnd: to } = r.field;
    const i = rows.indexOf(r);
    const [above, below] = [rows[i - 1], rows[i + 1]];
    const low = r.field.clientHeight < 2 * parseFloat(getComputedStyle(r.field).lineHeight);
    if (e.key === 'Backspace' && from === 0 && to === 0 && above) { e.preventDefault(); join(above, r); }
    else if (e.key === 'Delete' && from === value.length && below) { e.preventDefault(); join(r, below); }
    else if (e.key === 'ArrowUp' && !e.shiftKey && above && (low || to === 0)) { e.preventDefault(); focus(above, Math.min(from, above.field.value.length)); }
    else if (e.key === 'ArrowDown' && !e.shiftKey && below && (low || from === value.length)) { e.preventDefault(); focus(below, Math.min(from, below.field.value.length)); }
  }

  // The empty paper below the lines is for writing too.
  box.addEventListener('click', (e) => { if (e.target === box) focus(rows.at(-1)); });

  return {
    get text() { return text(); },
    /** @param {string} next a list as text */
    set(next) {
      if (rows.length && writeItems(readItems(next)) === text()) return;
      const i = rows.findIndex((r) => r.field === document.activeElement);
      const at = rows[i]?.field.selectionStart;
      for (const r of [...rows]) drop(r);
      for (const x of readItems(next)) insert(rows.length, x.text, x.done);
      tidy();
      if (i >= 0) focus(rows[Math.min(i, rows.length - 1)], at);
    },
    /** Ready to write one more. */
    focus() { focus(rows.at(-1)); },
  };
}
