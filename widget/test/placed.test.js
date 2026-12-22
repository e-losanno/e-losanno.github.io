import { test, expect } from 'vitest';
import { Placed } from '../src/main/placed.js';

/** A window on a screen at 175%: what comes back is a little larger. */
function scaled(extra) {
  let b = null;
  return { setBounds: (x) => { b = { ...x, width: x.width + extra, height: x.height + extra }; }, getBounds: () => ({ ...b }), drag: (x, y) => { b = { ...b, x, y }; } };
}
const at = { x: 100, y: 50, width: 260, height: 380 };

test('a window opened and closed many times does not grow', () => {
  const win = scaled(1);
  win.setBounds(at);
  const p = new Placed(win, at);
  for (let i = 0; i < 50; i++) {
    const b = p.get();
    p.set({ ...b, x: b.x - 246, width: b.width + 246 });
    const open = p.get();
    p.set({ ...open, x: open.x + 246, width: open.width - 246 });
  }
  expect(p.get()).toEqual(at);
  win.drag(300, 70);
  expect(p.get()).toEqual({ ...at, x: 300, y: 70 }); // moved by hand: same size
});

test('what is really another size counts', () => {
  const win = scaled(0);
  win.setBounds(at);
  const p = new Placed(win, at);
  win.setBounds({ ...at, width: 400 });
  expect(p.get()).toEqual({ ...at, width: 400 });
  const refusing = scaled(120);
  refusing.setBounds(at);
  expect(new Placed(refusing, at).get().width).toBe(380);
});
