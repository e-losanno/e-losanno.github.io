// The sticky notes with free text. They are saved on this PC at every change,
// and copied to a list of their own in Google Tasks when the to-do list is on,
// so that the other PCs and the phone have them too. What is written here is
// never lost: a note stays "dirty" until Google has it.
import { NotFoundError } from './google.js';
import { isBlank } from '../shared/checklist.js';

const SYNC_AFTER_MS = 1500;
const SAVE_AFTER_MS = 300;
export const MAX_TEXT = 8000;

/**
 * @typedef {object} Note
 * @property {string} key its name on this PC, never changes
 * @property {string|null} id in Google Tasks
 * @property {string|null} listId
 * @property {string} text
 * @property {boolean} dirty Google does not have this text yet
 * @property {string} [from] who sent it
 * @property {string} [color] as the sender had it
 * @property {boolean} [fresh] arrived and not opened yet
 * @property {boolean} [gone] thrown away here, not yet there
 * @property {string} [sent] text of a first save that never got an answer: it may have arrived
 */

/** Google trims, and a long first line is split: such changes are not news. */
const same = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

export class NoteBook {
  /** @type {Map<string, Note>} */
  #notes = new Map();
  #running = null;
  #syncTimer = null;
  #saveTimer = null;

  /**
   * @param {object} deps
   * @param {import('./tasks.js').TasksClient} deps.client
   * @param {() => boolean} deps.online
   * @param {() => void} deps.onChange
   */
  constructor({ client, store, online, onChange, newKey = () => globalThis.crypto.randomUUID(), later = setTimeout, cancel = clearTimeout }) {
    Object.assign(this, { client, store, online, onChange, newKey, later, cancel });
    for (const n of store.getNotes()) {
      if (typeof n?.key === 'string' && typeof n.text === 'string') this.#notes.set(n.key, { id: null, listId: null, dirty: true, ...n });
    }
  }

  /** @returns {{key: string, text: string, synced: boolean, from?: string, color?: string, fresh?: boolean}[]} */
  get list() {
    return [...this.#notes.values()].filter((n) => !n.gone).map(({ key, text, dirty, from, color, fresh }) => ({
      key, text, synced: !dirty, ...(from ? { from, color, fresh: fresh === true } : {}),
    }));
  }

  /** One that someone sent. */
  receive({ text, from, color }) {
    const key = this.newKey();
    this.#notes.set(key, { key, id: null, listId: null, text, dirty: true, from, color, fresh: true });
    this.flush(); // its sender is about to know that it arrived
    this.#changed();
    return key;
  }

  /** The letter was opened. */
  open(key) {
    const n = this.#notes.get(key);
    if (!n?.fresh) return;
    n.fresh = false;
    this.#changed();
  }

  create(text = '') {
    const key = this.newKey();
    this.#notes.set(key, { key, id: null, listId: null, text, dirty: true });
    this.#changed();
    return key;
  }

  write(key, text) {
    const n = this.#notes.get(key);
    if (!n || n.gone || n.text === text) return;
    n.text = text.slice(0, MAX_TEXT);
    n.dirty = true;
    this.#changed();
  }

  remove(key) {
    const n = this.#notes.get(key);
    if (!n) return;
    if (n.id || n.sent !== undefined) n.gone = true;
    else this.#notes.delete(key);
    this.#changed();
  }

  /** Sign-out: only what Google does not have yet stays here. @param {boolean} [all] not even that */
  clear(all = false) {
    for (const n of [...this.#notes.values()]) if (all || !n.dirty || n.gone) this.#notes.delete(n.key);
    this.flush();
    this.onChange();
  }

  /** Writes to disk now. */
  flush() {
    this.cancel(this.#saveTimer);
    this.#saveTimer = null;
    try { this.store.setNotes([...this.#notes.values()]); } catch { /* disk issue: tried again at the next change */ }
  }

  stop() {
    this.cancel(this.#syncTimer);
    this.flush();
  }

  #changed() {
    this.#saveTimer ??= this.later(() => this.flush(), SAVE_AFTER_MS);
    this.#syncSoon();
    this.onChange();
  }

  #syncSoon() {
    this.cancel(this.#syncTimer);
    this.#syncTimer = this.later(() => { this.sync(); }, SYNC_AFTER_MS);
  }

  /** Sends what changed here, then takes what changed there. Never rejects. */
  sync() {
    this.#running ??= this.#run().catch((e) => {
      // Offline, or not allowed: again at the next round. A list deleted elsewhere is looked for again.
      if (e instanceof NotFoundError) this.client.noteLists = null;
    }).finally(() => {
      this.#running = null;
      this.flush();
      this.onChange();
    });
    return this.#running;
  }

  async #run() {
    if (!this.online() || !this.client.noteLists) return;
    /** @type {Map<string, {id: string, listId: string, text: string}>} */
    const there = new Map((await this.client.listNotes()).map((r) => [r.id, r]));
    for (const n of [...this.#notes.values()]) {
      if (!this.#notes.has(n.key)) continue; // thrown away while the others were being saved
      // An earlier first save may have arrived without an answer.
      if (!n.id && n.sent !== undefined) {
        const known = new Set([...this.#notes.values()].map((x) => x.id));
        const twin = [...there.values()].find((r) => !known.has(r.id) && same(r.text, n.sent));
        if (twin) Object.assign(n, { id: twin.id, listId: twin.listId });
        delete n.sent;
      }
      if (n.gone) {
        if (n.id && there.has(n.id)) await this.client.deleteTask(n);
        there.delete(n.id);
        this.#notes.delete(n.key);
      } else if (n.dirty) {
        if (n.id && !there.has(n.id)) n.id = null; // thrown away elsewhere while it was being written here
        if (n.id || !isBlank(n.text)) await this.#send(n, there);
      }
    }
    const byId = new Map([...this.#notes.values()].filter((n) => n.id).map((n) => [n.id, n]));
    for (const r of there.values()) {
      const n = byId.get(r.id);
      if (!n) this.#notes.set(r.id, { key: r.id, ...r, dirty: false });
      else if (!n.dirty && !n.gone && !same(n.text, r.text)) n.text = r.text;
    }
    for (const n of byId.values()) if (!n.dirty && !n.gone && !there.has(n.id)) this.#notes.delete(n.key);
    if ([...this.#notes.values()].some((n) => n.gone || (n.dirty && !isBlank(n.text)))) this.#syncSoon();
  }

  async #send(n, there) {
    const { text } = n;
    if (n.id) {
      await this.client.writeNote(n, text);
    } else {
      n.sent = text;
      this.flush();
      Object.assign(n, await this.client.insertNote(text));
      delete n.sent;
    }
    there.set(n.id, { id: n.id, listId: n.listId, text });
    n.dirty = n.text !== text; // written again meanwhile
  }
}
