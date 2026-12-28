// The to-do list, kept in Google Tasks. Off until the user turns it on, and
// never in the way of the calendar: its errors stay in its own state.
import { GoogleApi, OfflineError, ForbiddenError, NotFoundError } from './google.js';
import { AuthError } from './errors.js';
import S from '../shared/strings.js';

const BASE = 'https://tasks.googleapis.com/tasks/v1';
const enc = encodeURIComponent;
const PAGES = 10; // of 100 tasks each, for every list

/** @typedef {{id: string, listId: string, title: string, due: string, note: string}} Task due is YYYY-MM-DD or '' */
/** @typedef {{title: string, due?: string, note?: string}} TaskForm */

const toBody = ({ title, due, note }) => ({
  title: title.trim(),
  notes: note || '',
  due: due ? `${due}T00:00:00.000Z` : null, // null clears it
});

/** A sticky note is a task: the first line is its title, the rest its notes. */
const TITLE_MAX = 1000;
function noteToBody(text) {
  const line = text.split('\n', 1)[0];
  if (line.length <= TITLE_MAX) return { title: line, notes: text.slice(line.length + 1) };
  const cut = line.lastIndexOf(' ', TITLE_MAX) > 0 ? line.lastIndexOf(' ', TITLE_MAX) : TITLE_MAX;
  return { title: text.slice(0, cut), notes: text.slice(cut).trimStart() };
}
const bodyToNote = ({ title, notes }) => (notes ? `${title || ''}\n${notes}` : title || '');

export class TasksClient extends GoogleApi {
  constructor({ fetch, tokens }) {
    super({ fetch, tokens, base: BASE });
    /** @type {string[]|null} the lists with the sticky notes, as last read; null: not known */
    this.noteLists = null;
  }

  async #pages(path, query, max) {
    const items = [];
    let pageToken;
    for (let i = 0; i < max; i++) {
      const data = await this.request('GET', path, { query: { ...query, ...(pageToken ? { pageToken } : {}) } });
      items.push(...(data?.items || []));
      pageToken = data?.nextPageToken;
      if (!pageToken) break;
    }
    return items;
  }

  /** What is still to do, in every list but that of the sticky notes. @returns {Promise<Task[]>} by date first, then as ordered in Google Tasks */
  async listTasks() {
    const all = await this.#pages('/users/@me/lists', { maxResults: '100' }, PAGES);
    this.noteLists = all.filter((l) => l.title === S.notes.list).map((l) => l.id);
    const lists = all.filter((l) => l.title !== S.notes.list);
    const perList = await Promise.all(lists.map(async ({ id: listId }) => {
      const items = await this.#pages(`/lists/${enc(listId)}/tasks`, { maxResults: '100', showCompleted: 'false' }, PAGES);
      const position = new Map(items.map((t) => [t.id, t.position || '']));
      // Subtasks count their positions from their parent.
      const order = (t) => (t.parent ? `${position.get(t.parent) || ''}/${t.position}` : t.position || '');
      return items
        .filter((t) => t?.id && t.status !== 'completed' && !t.deleted)
        .sort((a, b) => (order(a) < order(b) ? -1 : 1))
        .map((t) => ({ id: t.id, listId, title: t.title?.trim() || S.untitled, due: (t.due || '').slice(0, 10), note: t.notes || '' }));
    }));
    const key = (t) => t.due || '9999';
    return perList.flat().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  }

  async insertTask(form) {
    await this.request('POST', '/lists/@default/tasks', { body: toBody(form) });
  }

  async patchTask({ listId, id }, body) {
    await this.request('PATCH', `/lists/${enc(listId)}/tasks/${enc(id)}`, { body });
  }

  async deleteTask({ listId, id }) {
    await this.request('DELETE', `/lists/${enc(listId)}/tasks/${enc(id)}`, { okStatuses: [404, 410] });
  }

  // --- sticky notes ---

  /** @returns {Promise<{id: string, listId: string, text: string}[]>} */
  async listNotes() {
    const perList = await Promise.all(this.noteLists.map(async (listId) => {
      const items = await this.#pages(`/lists/${enc(listId)}/tasks`, { maxResults: '100', showCompleted: 'false' }, PAGES);
      return items.filter((t) => t?.id && t.status !== 'completed' && !t.deleted).map((t) => ({ id: t.id, listId, text: bodyToNote(t) }));
    }));
    return perList.flat();
  }

  /** @returns {Promise<{id: string, listId: string}>} */
  async insertNote(text) {
    if (!this.noteLists.length) this.noteLists = [(await this.request('POST', '/users/@me/lists', { body: { title: S.notes.list } })).id];
    const [listId] = this.noteLists;
    const { id } = await this.request('POST', `/lists/${enc(listId)}/tasks`, { body: noteToBody(text) });
    return { id, listId };
  }

  async writeNote(note, text) {
    await this.patchTask(note, noteToBody(text));
  }
}

export class TaskSync {
  #timer = null;
  #inflight = null;
  /** Goes up with every change: what was read before it is out of date. */
  #epoch = 0;
  #queue = Promise.resolve();

  /**
   * @param {object} deps
   * @param {() => boolean} deps.online whether the calendar is signed in and reaching Google
   * @param {() => void} deps.onChange
   * @param {() => void} [deps.onRead] after every round
   */
  constructor({ client, store, online, onChange, onRead, setTimer = setInterval, clearTimer = clearInterval, intervalMs = 60_000 }) {
    Object.assign(this, { client, store, online, onChange, onRead, setTimer, clearTimer, intervalMs });
    /** @type {{items: Task[], error: ''|'forbidden'}|null} null when the list is off */
    this.state = null;
  }

  get on() { return this.state !== null; }

  start() {
    if (this.store.getSettings().tasks !== true) return Promise.resolve();
    return this.turnOn();
  }

  stop() {
    if (this.#timer !== null) this.clearTimer(this.#timer);
    this.#timer = null;
  }

  turnOn() {
    if (!this.on) this.#set({ items: this.store.getTasks() || [], error: '' });
    try { this.store.setSettings({ tasks: true }); } catch { /* still on until the next start */ }
    if (this.#timer === null) this.#timer = this.setTimer(() => { this.refresh(); }, this.intervalMs);
    return this.refresh(true);
  }

  turnOff() {
    this.stop();
    this.#epoch++;
    this.#set(null);
    try { this.store.setSettings({ tasks: false }); this.store.setTasks(null); } catch { /* disk issue */ }
  }

  /** Sign-out: forgets the tasks, not that the list is wanted. */
  clear() {
    this.#epoch++;
    if (this.on) this.#set({ items: [], error: '' });
    try { this.store.setTasks(null); } catch { /* disk issue: gone from the screen anyway */ }
  }

  /** Never rejects. @param {boolean} [force] what is being read now may already be old */
  async refresh(force = false) {
    if (force && this.#inflight) { this.#epoch++; await this.#inflight; }
    if (!this.on || !this.online()) return;
    this.#inflight ??= this.#read().finally(() => { this.#inflight = null; });
    await this.#inflight;
  }

  async #read() {
    const epoch = this.#epoch;
    try {
      const items = await this.client.listTasks();
      if (epoch !== this.#epoch || !this.on) return;
      this.#set({ items, error: '' });
      this.onRead?.();
      try { this.store.setTasks(items); } catch { /* disk issue: keep running */ }
    } catch (e) {
      // Google Tasks off in the project, or not allowed at sign-in. Anything
      // else is temporary, or the calendar tells it (sign in again, offline).
      if (e instanceof ForbiddenError && epoch === this.#epoch && this.on) this.#set({ ...this.state, error: 'forbidden' });
    }
  }

  /** @param {TaskForm} form */
  add(form) { return this.#write(() => this.client.insertTask(form), S.tasks.uncertain); }

  /** @param {Task} task @param {TaskForm} form */
  update(task, form) { return this.#write(() => this.client.patchTask(task, toBody(form))); }

  /** @param {Task} task @param {boolean} done */
  setDone(task, done) {
    // Google keeps the time of completion until it is cleared.
    return this.#write(() => this.client.patchTask(task, done ? { status: 'completed' } : { status: 'needsAction', completed: null }));
  }

  remove(task) { return this.#write(() => this.client.deleteTask(task)); }

  /** One change at a time, in order. @returns {Promise<{ok: boolean, error?: string}>} */
  #write(send, offline = S.needInternet) {
    const job = this.#queue.then(async () => {
      if (!this.on || !this.online()) return { ok: false, error: S.needInternet };
      this.#epoch++;
      try {
        await send();
      } catch (e) {
        if (e instanceof NotFoundError) { this.refresh(true); return { ok: false, error: S.tasks.gone }; }
        if (e instanceof OfflineError) return { ok: false, error: offline };
        if (e instanceof AuthError) return { ok: false, error: S.signInAgain };
        return { ok: false, error: S.saveFailed };
      }
      await this.refresh(true);
      return { ok: true };
    });
    this.#queue = job.catch(() => {});
    return job;
  }

  #set(state) {
    this.state = state;
    this.onChange();
  }
}
