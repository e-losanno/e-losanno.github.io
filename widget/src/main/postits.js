// The windows of the sticky notes that are free on the desktop: where they
// are, how large, and whether only their first line shows. Kept in the
// settings under "postits", by key.
import { withinReach } from './placement.js';
import { Placed } from './placed.js';

const SAVE_DELAY_MS = 500;
const FOLDED_HEIGHT = 54; // until the page says how high its first line is

export class PostitWindows {
  /** @type {Map<string, {win: Electron.BrowserWindow, placed: Placed, min: {width: number, height: number}}>} */
  #open = new Map();

  /**
   * @param {object} deps
   * @param {(options: object) => Electron.BrowserWindow} deps.create
   * @param {() => object[]} deps.areas work areas of the screens
   */
  constructor({ create, store, areas }) {
    Object.assign(this, { create, store, areas });
  }

  #saved(key) { return this.store.getSettings().postits?.[key] ?? {}; }

  /** @param {object|null} patch null forgets it */
  save(key, patch) {
    const { [key]: was, ...others } = this.store.getSettings().postits ?? {};
    try { this.store.setSettings({ postits: patch ? { ...others, [key]: { ...was, ...patch } } : others }); } catch { /* disk issue: still as it is until the next start */ }
  }

  /** What the page needs to draw itself. */
  view(key) {
    const { folded, color } = this.#saved(key);
    return { folded: folded === true, color };
  }

  /** Seen before on this PC. */
  known(key) { return !!this.store.getSettings().postits?.[key]; }
  keys() { return [...this.#open.keys()]; }
  window(key) { return this.#open.get(key)?.win ?? null; }
  bounds() { return [...this.#open.values()].map(({ placed }) => placed.get()); }
  /** @returns {string|null} */
  keyOf(webContents) {
    for (const [key, { win }] of this.#open) if (!win.isDestroyed() && win.webContents === webContents) return key;
    return null;
  }

  /** @param {() => object} place where it goes when it has no place yet */
  open(key, { file, query, min, place }) {
    if (this.#open.has(key)) return;
    const s = this.#saved(key);
    const known = ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(s[k])) && withinReach(s, this.areas());
    const at = known ? { x: s.x, y: s.y, width: Math.max(s.width, min.width), height: Math.max(s.height, min.height) } : place();
    if (!known) this.save(key, at);
    const bounds = { ...at, ...(s.folded ? { height: s.foldedHeight ?? FOLDED_HEIGHT } : {}) };
    const win = this.create({
      ...bounds,
      minWidth: min.width,
      minHeight: s.folded ? FOLDED_HEIGHT : min.height,
    });
    const placed = new Placed(win, bounds);
    this.#open.set(key, { win, placed, min });
    let timer = null;
    const moved = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (!win.isDestroyed()) this.#remember(key, placed.get()); }, SAVE_DELAY_MS);
    };
    win.on('moved', moved);
    win.on('resized', moved);
    win.once('ready-to-show', () => win.showInactive());
    win.loadFile(file, { query });
  }

  #remember(key, { x, y, width, height }) {
    if (this.#open.has(key)) this.save(key, this.#saved(key).folded ? { x, y, width } : { x, y, width, height });
  }

  /** Only its first line, `height` high, or all of it. */
  fold(key, folded, height) {
    const { win, placed, min } = this.#open.get(key);
    const now = placed.get();
    const s = this.#saved(key);
    if (folded) {
      const h = Math.min(200, Math.max(30, Math.round(height) || FOLDED_HEIGHT));
      this.save(key, { folded: true, foldedHeight: h, ...(s.folded ? {} : { height: now.height }) });
      win.setMinimumSize(min.width, h);
      placed.set({ ...now, height: h });
    } else if (s.folded) {
      this.save(key, { folded: false });
      placed.set({ ...now, height: Math.max(s.height, min.height) });
      win.setMinimumSize(min.width, min.height);
    }
  }

  close(key) {
    const entry = this.#open.get(key);
    if (!entry) return;
    if (!this.#saved(key).folded && !entry.win.isDestroyed()) this.#remember(key, entry.placed.get());
    this.#open.delete(key);
    if (!entry.win.isDestroyed()) entry.win.destroy();
  }

  send(key, channel, ...args) {
    const win = this.window(key);
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
  }

  /** Puts them at those places, in the order of keys(). @param {{x: number, y: number}[]} places */
  move(places) {
    [...this.#open].forEach(([key, { placed }], i) => {
      placed.set({ ...placed.get(), ...places[i] });
      this.#remember(key, placed.get());
    });
  }

  sendAll(channel, ...args) { for (const key of this.#open.keys()) this.send(key, channel, ...args); }

  showAll() { for (const { win } of this.#open.values()) if (!win.isDestroyed()) win.showInactive(); }
}
