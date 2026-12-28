import { describe, expect, test } from 'vitest';
import { EMPTY_LIST, isBlank, isList, readItems, toList, toNote, writeItems } from '../src/shared/checklist.js';

describe('a list in a sticky note', () => {
  test('is text with a box on every line, there and back', () => {
    const items = [{ text: 'Latte', done: false }, { text: 'Uova', done: true }];
    expect(writeItems(items)).toBe('☐ Latte\n☑ Uova');
    expect(readItems('☐ Latte\n☑ Uova')).toEqual(items);
  });

  test('empty lines go, an empty list is still a list', () => {
    expect(readItems('☐ Latte\n☐ \n\n☑')).toEqual([{ text: 'Latte', done: false }]);
    expect(writeItems([{ text: ' ', done: false }])).toBe(EMPTY_LIST);
    expect([isList(EMPTY_LIST), isBlank(EMPTY_LIST), isBlank('☐ a'), isBlank(' \n')]).toEqual([true, true, false, true]);
  });

  test('changed in Google Tasks: spaces trimmed, a line without its box', () => {
    expect(readItems('☐Latte\nPane\r\n ☑  Uova ')).toEqual([{ text: 'Latte', done: false }, { text: 'Pane', done: false }, { text: 'Uova', done: true }]);
  });

  test('a note becomes a list and the other way round', () => {
    expect(toList('Latte\n\nPane')).toBe('☐ Latte\n☐ Pane');
    expect(toNote('☐ Latte\n☑ Pane')).toBe('Latte\nPane');
    expect([toList(''), toNote(EMPTY_LIST), isList('Latte ☐')]).toEqual([EMPTY_LIST, '', false]);
  });
});
