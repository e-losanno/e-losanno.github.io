// What stays on the phone: the same as store.js of the PC, in the browser's own storage.
const KEYS = Object.freeze({ settings: 'calendario.impostazioni', cache: 'calendario.copia', tasks: 'calendario.cose', notes: 'calendario.foglietti', post: 'calendario.persone' });

export class PhoneStore {
  /** @param {Storage} storage */
  constructor(storage) { this.storage = storage; }

  #read(name) {
    try { return JSON.parse(this.storage.getItem(KEYS[name])); } catch { return null; }
  }

  #write(name, value) {
    if (value === null) this.storage.removeItem(KEYS[name]);
    else this.storage.setItem(KEYS[name], JSON.stringify(value));
  }

  getSettings() {
    const s = this.#read('settings');
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  }

  setSettings(patch) { this.#write('settings', { ...this.getSettings(), ...patch }); }

  getCache() {
    const c = this.#read('cache');
    return c && typeof c === 'object' ? c : null;
  }

  setCache(c) { this.#write('cache', c); }

  getTasks() {
    const t = this.#read('tasks');
    return Array.isArray(t) ? t : null;
  }

  setTasks(items) { this.#write('tasks', items); }

  getNotes() {
    const n = this.#read('notes');
    return Array.isArray(n) ? n : [];
  }

  setNotes(notes) { this.#write('notes', notes); }

  getPost() { return this.#read('post') || {}; }

  setPost(post) { this.#write('post', post); }

  /** Signed out: only how the calendar looks is left. */
  clear() {
    for (const name of ['cache', 'tasks', 'notes', 'post']) this.#write(name, null);
    const { theme, showNotes } = this.getSettings();
    this.#write('settings', { theme, showNotes });
  }
}
