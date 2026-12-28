import { describe, test, expect, vi } from 'vitest';
import { NoteBook } from '../src/main/notes.js';
import { TasksClient } from '../src/main/tasks.js';
import { OfflineError } from '../src/main/google.js';

/** Google's side: the notes there, and what can go wrong. */
function there(notes = []) {
  const g = { notes, next: 1, down: false, lost: false, gate: null };
  g.client = () => ({
    noteLists: ['L'],
    async listNotes() { if (g.down) throw new OfflineError('x'); return structuredClone(g.notes); },
    async insertNote(text) {
      if (g.down) throw new OfflineError('x');
      if (g.gate) await g.gate;
      const id = `g${g.next++}`;
      g.notes.push({ id, listId: 'L', text: text.trim() });
      if (g.lost) throw new OfflineError('no answer');
      return { id, listId: 'L' };
    },
    async writeNote(n, text) { if (g.down) throw new OfflineError('x'); g.notes.find((r) => r.id === n.id).text = text.trim(); },
    async deleteTask(n) { if (g.down) throw new OfflineError('x'); g.notes = g.notes.filter((r) => r.id !== n.id); },
  });
  return g;
}

function pc(g, { disk = [], online = () => true } = {}) {
  const data = { disk };
  const store = { getNotes: () => structuredClone(data.disk), setNotes: (n) => { data.disk = structuredClone(n); } };
  let k = 0;
  const timers = new Map();
  const make = () => new NoteBook({
    client: g.client(), store, online, onChange: vi.fn(), newKey: () => `k${++k}`,
    later: (fn, ms) => { const id = Symbol(ms); timers.set(id, fn); return id; }, cancel: (id) => timers.delete(id),
  });
  return { book: make(), restart: make, data, timers };
}
const texts = (book) => book.list.map((n) => n.text);

describe('sticky notes', () => {
  test('written here, there after a sync, and on another PC', async () => {
    const g = there();
    const a = pc(g), b = pc(g);
    const key = a.book.create();
    await a.book.sync();
    expect(g.notes).toEqual([]); // empty ones stay here
    a.book.write(key, '☐ ');
    await a.book.sync();
    expect(g.notes).toEqual([]); // an empty list too
    a.book.write(key, 'Latte\nPane');
    expect(a.book.list).toEqual([{ key, text: 'Latte\nPane', synced: false }]);
    await a.book.sync();
    expect(a.book.list).toEqual([{ key, text: 'Latte\nPane', synced: true }]);
    await b.book.sync();
    expect(texts(b.book)).toEqual(['Latte\nPane']);
    b.book.write(b.book.list[0].key, 'Latte\nPane\nUova');
    await b.book.sync();
    await a.book.sync();
    expect(a.book.list).toEqual([{ key, text: 'Latte\nPane\nUova', synced: true }]);
    a.book.remove(key);
    expect(a.book.list).toEqual([]);
    await a.book.sync();
    await b.book.sync();
    expect([g.notes, b.book.list]).toEqual([[], []]);
  });

  test('offline: kept on disk through a restart, sent later', async () => {
    const g = there([{ id: 'x', listId: 'L', text: 'vecchio' }]);
    const a = pc(g);
    await a.book.sync();
    g.down = true;
    a.book.write('x', 'nuovo');
    const key = a.book.create();
    a.book.write(key, 'altro');
    await a.book.sync();
    a.book.stop();
    const again = a.restart();
    expect(again.list.map((n) => [n.text, n.synced])).toEqual([['nuovo', false], ['altro', false]]);
    g.down = false;
    await again.sync();
    expect(g.notes.map((n) => n.text)).toEqual(['nuovo', 'altro']);
    expect(again.list.every((n) => n.synced)).toBe(true);
  });

  test('saved without an answer: not twice', async () => {
    const g = there();
    const a = pc(g);
    const key = a.book.create();
    a.book.write(key, 'una volta ');
    g.lost = true;
    await a.book.sync();
    g.lost = false;
    const again = a.restart();
    await again.sync();
    await again.sync();
    expect(g.notes.map((n) => n.text)).toEqual(['una volta']);
    expect(again.list).toEqual([{ key, text: 'una volta ', synced: true }]); // the space being typed stays
    again.remove(key);
    await again.sync();
    expect(g.notes).toEqual([]);
  });

  test('written or thrown away while it is being saved', async () => {
    const g = there();
    const a = pc(g);
    const [one, two] = [a.book.create(), a.book.create()];
    a.book.write(one, 'uno');
    a.book.write(two, 'due');
    let open;
    g.gate = new Promise((r) => { open = r; });
    const saving = a.book.sync();
    await new Promise((r) => setImmediate(r));
    a.book.write(one, 'uno e mezzo');
    a.book.remove(two);
    open();
    await saving;
    expect(a.book.list).toEqual([{ key: one, text: 'uno e mezzo', synced: false }]);
    await a.book.sync();
    expect(g.notes.map((n) => n.text)).toEqual(['uno e mezzo']);
    expect(a.book.list).toHaveLength(1);
  });

  test('thrown away on the phone: goes from here too, unless it was being written', async () => {
    const g = there([{ id: 'x', listId: 'L', text: 'a' }, { id: 'y', listId: 'L', text: 'b' }]);
    const a = pc(g);
    await a.book.sync();
    a.book.write('y', 'b modificato');
    g.notes = [];
    await a.book.sync();
    expect(texts(a.book)).toEqual(['b modificato']);
    expect(g.notes.map((n) => n.text)).toEqual(['b modificato']);
  });

  test('without the to-do list they stay on this PC; signing out keeps only what Google does not have', async () => {
    const g = there([{ id: 'x', listId: 'L', text: 'di Google' }]);
    let online = false;
    const a = pc(g, { online: () => online });
    a.book.write(a.book.create(), 'solo qui');
    await a.book.sync();
    expect(g.notes).toHaveLength(1);
    online = true;
    await a.book.sync();
    expect(texts(a.book).sort()).toEqual(['di Google', 'solo qui']);
    a.book.write(a.book.create(), 'non ancora');
    a.book.clear();
    expect(texts(a.book)).toEqual(['non ancora']);
    expect(a.data.disk).toHaveLength(1);
    a.book.clear(true); // on the phone nothing stays
    expect([a.book.list, a.data.disk]).toEqual([[], []]);
  });
});

test('in Google Tasks: a list of its own, first line as the title, and never among the things to do', async () => {
  const sent = [];
  let lists = [{ id: 'A', title: 'Le mie attività' }];
  const items = { A: [{ id: 't', title: 'Bolletta' }], P: [] };
  const client = new TasksClient({
    tokens: { getAccessToken: async () => 'at' },
    fetch: async (url, init) => {
      const path = decodeURIComponent(new URL(url).pathname).replace('/tasks/v1', '');
      const body = init.body && JSON.parse(init.body);
      if (body) sent.push([init.method, path, body]);
      const list = /\/lists\/([^/]+)\/tasks/.exec(path)?.[1];
      if (init.method === 'POST' && !list) { lists = [...lists, { id: 'P', ...body }]; return Response.json({ id: 'P' }); }
      if (init.method === 'POST') { items[list].push({ id: `n${items[list].length}`, ...body }); return Response.json({ id: items[list].at(-1).id }); }
      return Response.json({ items: list ? items[list] : lists });
    },
  });
  await client.listTasks();
  expect(client.noteLists).toEqual([]);
  expect(await client.insertNote('Spesa\nlatte\n\npane')).toEqual({ id: 'n0', listId: 'P' });
  await client.insertNote(`${'parola '.repeat(200)}fine`);
  expect(sent.slice(0, 2)).toEqual([
    ['POST', '/users/@me/lists', { title: 'Post-it' }],
    ['POST', '/lists/P/tasks', { title: 'Spesa', notes: 'latte\n\npane' }],
  ]);
  expect(sent[2][2].title.length).toBeLessThanOrEqual(1000);
  const [short, long] = await client.listNotes();
  expect(short).toEqual({ id: 'n0', listId: 'P', text: 'Spesa\nlatte\n\npane' });
  expect(long.text.replace(/\s+/g, ' ')).toBe(`${'parola '.repeat(200)}fine`);
  expect((await client.listTasks()).map((t) => t.title)).toEqual(['Bolletta']);
  expect(client.noteLists).toEqual(['P']);
});
