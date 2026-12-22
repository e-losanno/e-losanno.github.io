// Where a window was put. Scaled screens (125%, 175%…) round its size: read
// back and used for the next change, it would grow a little every time.

const KEYS = ['x', 'y', 'width', 'height'];
const ROUNDING = 3;
const near = (a, b, slack) => KEYS.every((k) => Math.abs(a[k] - b[k]) <= slack);

export class Placed {
  /** @param {Electron.BrowserWindow} win @param {object} [wanted] as it was created */
  constructor(win, wanted) {
    this.win = win;
    if (wanted && KEYS.every((k) => Number.isFinite(wanted[k]))) this.#note(wanted);
  }

  #wanted = null;
  #got = null;

  /** Where it was put; what someone changed meanwhile, as it is now. */
  get() {
    const now = this.win.getBounds();
    const kept = (...keys) => (this.#got && keys.every((k) => now[k] === this.#got[k]) ? keys.map((k) => [k, this.#wanted[k]]) : []);
    return { ...now, ...Object.fromEntries([...kept('x', 'y'), ...kept('width', 'height')]) };
  }

  set(bounds) {
    this.win.setBounds(bounds);
    this.#note(bounds);
  }

  #note({ x, y, width, height }) {
    const wanted = { x, y, width, height };
    const got = this.win.getBounds();
    [this.#wanted, this.#got] = near(wanted, got, ROUNDING) ? [wanted, got] : [null, null];
  }
}
