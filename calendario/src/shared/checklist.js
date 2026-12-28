// A sticky note is a note or a list to tick. A list is still plain text, one
// line each with its box in front, so that it goes through Google Tasks, and
// to other people, like any other note.
const TODO = '☐';
const DONE = '☑';
const LINE = /^\s*([☐☑])\s*(.*)$/;

/** A list with nothing in it yet. */
export const EMPTY_LIST = `${TODO} `;

export const isList = (text) => /^\s*[☐☑]/.test(text);
/** Nothing written, whether it is a note or a list. */
export const isBlank = (text) => !text.replace(/[☐☑\s]/g, '');

/** @typedef {{text: string, done: boolean}} Item */

/** @returns {Item[]} without the empty lines; one without a box is still to do */
export function readItems(text) {
  return text.split(/\r?\n/).map((line) => {
    const [, box, rest] = LINE.exec(line) ?? [null, TODO, line];
    return { text: rest.trim(), done: box === DONE };
  }).filter((x) => x.text);
}

/** @param {Item[]} items */
export function writeItems(items) {
  const lines = items.filter((x) => x.text.trim()).map((x) => `${x.done ? DONE : TODO} ${x.text.trim()}`);
  return lines.length ? lines.join('\n') : EMPTY_LIST;
}

export const toList = (text) => writeItems(readItems(text));
/** The same words without the boxes. */
export const toNote = (text) => text.split(/\r?\n/).map((line) => LINE.exec(line)?.[2] ?? line).join('\n');
