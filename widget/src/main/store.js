import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(dir, crypto) {
    this.dir = dir;
    this.crypto = crypto;
    fs.mkdirSync(dir, { recursive: true });
  }

  _path(name) {
    return path.join(this.dir, name);
  }

  _write(name, data) {
    const file = this._path(name);
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(file + '.tmp', data);
    fs.renameSync(file + '.tmp', file);
  }

  _readJson(name) {
    try {
      return JSON.parse(fs.readFileSync(this._path(name), 'utf8'));
    } catch {
      return null;
    }
  }

  getSettings() {
    const s = this._readJson('settings.json');
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  }

  setSettings(patch) {
    this._write('settings.json', JSON.stringify({ ...this.getSettings(), ...patch }));
  }

  getCache() {
    const c = this._readJson('cache.json');
    return c && typeof c === 'object' ? c : null;
  }

  setCache(c) {
    this._write('cache.json', JSON.stringify(c));
  }

  getTasks() {
    const t = this._readJson('tasks.json');
    return Array.isArray(t) ? t : null;
  }

  /** @param {object[]|null} items null deletes the copy */
  setTasks(items) {
    if (items) this._write('tasks.json', JSON.stringify(items));
    else fs.rmSync(this._path('tasks.json'), { force: true });
  }

  /** The sticky notes with free text. */
  getNotes() {
    const n = this._readJson('notes.json');
    return Array.isArray(n) ? n : [];
  }

  setNotes(notes) {
    this._write('notes.json', JSON.stringify(notes));
  }

  /** The people, and the sticky notes on their way: see post.js. */
  getPost() {
    return this._readJson('post.json') || {};
  }

  setPost(post) {
    this._write('post.json', JSON.stringify(post));
  }

  getSecret(name) {
    try {
      return JSON.parse(this.crypto.decrypt(fs.readFileSync(this._path(`${name}.bin`))));
    } catch {
      return null;
    }
  }

  setSecret(name, obj) {
    this._write(`${name}.bin`, this.crypto.encrypt(JSON.stringify(obj)));
  }

  clearSecret(name) {
    fs.rmSync(this._path(`${name}.bin`), { force: true });
  }
}
