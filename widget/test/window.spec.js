// The real app: opens the list on each side of the calendar and checks where
// the window goes. Plain Node script, on Linux under xvfb-run. Exit code 1 on failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import S from '../src/shared/strings.js';
import { systemMouse } from './mouse.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'out');
const OLD = { x: 400, y: 260, width: 260, height: 380 }; // saved by a version that left the end of it empty
const START = { ...OLD, height: 300 };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'widget-'));
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ bounds: OLD }));

const launch = () => _electron.launch({
  cwd: ROOT, args: ['.', `--user-data-dir=${dir}`, ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [])], timeout: 20_000,
});
let app = await launch();
let failed = 0;
const problem = (text) => { failed++; console.log(`  FAIL ${text}`); };
const near = (a, b, slack = 2) => Math.abs(a - b) <= slack;
const sameBounds = (a, b, slack) => ['x', 'y', 'width', 'height'].every((k) => near(a[k], b[k], slack));
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  await page.waitForSelector('.c');
  await app.evaluate(({ BrowserWindow }) => { [globalThis.calendarWindow] = BrowserWindow.getAllWindows(); });
  const bounds = () => app.evaluate(({ BrowserWindow }) => globalThis.calendarWindow.getBounds());
  // Some appointments, without signing in to anything.
  const showState = (tasks) => app.evaluate(({ BrowserWindow }, todo) => {
    const day = 86400000;
    const events = [...Array(9)].map((_, i) => {
      const start = new Date(Date.now() + (i + 1) * day).toISOString();
      return { id: `e${i}`, calendarId: 'c', title: `Appuntamento ${i + 1}`, start, end: start, allDay: false, color: '#0a5cff', note: '', location: '', canEdit: true, fromGmail: false };
    });
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('state', { status: 'ok', lastSync: Date.now(), events, calendars: [], tasks: todo });
  }, tasks);
  await showState(null);
  // The menu opens with the right button; here it is only caught.
  await app.evaluate(({ BrowserWindow, Menu }) => {
    Menu.prototype.popup = function popup() { globalThis.widgetMenu = this; };
    globalThis.calendarWindow.webContents.emit('context-menu', {}, { isEditable: false });
  });
  const pick = (menu, item) => app.evaluate((_e, [m, i]) => {
    globalThis.widgetMenu.items.find((x) => x.label === m).submenu.items.find((x) => x.label === i).click();
  }, [menu, item]);
  const settle = () => page.waitForTimeout(400);
  const calendarOnScreen = async () => {
    const [w, r] = [await bounds(), await page.locator('#widget').boundingBox()];
    return { x: w.x + r.x, y: w.y + r.y, width: r.width, height: r.height };
  };
  await page.waitForSelector('#overlay', { state: 'hidden' });
  const closed = await bounds();
  const calendar = await calendarOnScreen();
  console.log('window', JSON.stringify(closed));
  if (!sameBounds(closed, START)) problem(`starts at ${JSON.stringify(closed)}`);

  for (const [side, key] of [['right', 'width'], ['left', 'width'], ['top', 'height'], ['bottom', 'height']]) {
    await pick(S.tray.side, S.tray.sides[side]);
    await settle();
    await page.locator('#upcoming-toggle').click();
    await settle();
    const open = await bounds();
    const rows = await page.locator('#out .row').count();
    console.log(`  ${side}: ${JSON.stringify(open)}, ${rows} rows`);
    if (!(open[key] > closed[key] + 100)) problem(`${side}: the window did not make room`);
    if (rows < 4) problem(`${side}: ${rows} rows`);
    if (!sameBounds(await calendarOnScreen(), calendar)) problem(`${side}: the calendar moved to ${JSON.stringify(await calendarOnScreen())}`);
    await page.screenshot({ path: path.join(OUT, `finestra-${side}.png`) });
    await page.locator('#upcoming-toggle').click();
    await settle();
    if (!sameBounds(await bounds(), closed, 0)) problem(`${side}: closed at ${JSON.stringify(await bounds())}`);
  }

  // Changing side or size with the list open closes it first.
  await pick(S.tray.side, S.tray.sides.left);
  await settle();
  await page.locator('#upcoming-toggle').click();
  await settle();
  await pick(S.tray.side, S.tray.sides.right);
  await settle();
  if (!sameBounds(await bounds(), closed, 0)) problem(`after changing side: ${JSON.stringify(await bounds())}`);
  await page.locator('#upcoming-toggle').click();
  await settle();
  await pick(S.tray.size, S.tray.sizes.medium);
  await settle();
  const medium = await bounds();
  if (!near(medium.width, 380) || !near(medium.height, 480)) problem(`medium: ${JSON.stringify(medium)}`);
  if (!(await page.locator('#out').isHidden())) problem('the list is still there after changing size');

  // Moved while the list is open: the calendar stays where it was put.
  await page.locator('#upcoming-toggle').click();
  await settle();
  await app.evaluate(({ BrowserWindow }) => {
    const w = globalThis.calendarWindow;
    const b = w.getBounds();
    w.setBounds({ ...b, x: b.x - 40, y: b.y - 30 });
    w.emit('moved');
  });
  await page.waitForTimeout(800);
  await page.locator('#upcoming-toggle').click();
  await settle();
  const moved = { ...medium, x: medium.x - 40, y: medium.y - 30 };
  if (!sameBounds(await bounds(), moved)) problem(`moved: ${JSON.stringify(await bounds())}, expected ${JSON.stringify(moved)}`);
  // To-do list: turned on from the menu, it opens outside the calendar on every side.
  await pick(S.tray.side, S.tray.sides.bottom);
  const arrowEnabled = () => app.evaluate((_e, m) => globalThis.widgetMenu.items.find((x) => x.label === m).enabled, S.tray.arrow);
  if (await arrowEnabled()) problem('what the arrow shows can be chosen with the to-do list off');
  await app.evaluate((_e, m) => { globalThis.widgetMenu.items.find((x) => x.label === m).click(); }, S.tray.tasks);
  await settle();
  if (!(await app.evaluate((_e, m) => globalThis.widgetMenu.items.find((x) => x.label === m).checked, S.tray.tasks))) problem('to-do list not ticked in the menu');
  if (!(await arrowEnabled())) problem('what the arrow shows cannot be chosen with the to-do list on');
  await showState({ items: [1, 2, 3].map((i) => ({ id: `t${i}`, listId: 'L', title: `Cosa ${i}`, due: '', note: '' })), error: '' });
  await page.waitForSelector('#overlay', { state: 'hidden' });
  // Below the calendar, above it at the end of the screen, inside it when there is no room for either.
  const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  const moveTo = (to) => app.evaluate(({ BrowserWindow }, r) => {
    const w = globalThis.calendarWindow;
    w.setBounds(r);
    w.emit('moved');
  }, to);
  const free = area.height - moved.height;
  const places = [['below', 8], ['above', free], ...(free < 380 ? [['inside', Math.floor(free / 2)]] : [])];
  for (const [where, y] of places) {
    const from = { ...moved, y: area.y + y };
    await moveTo(from);
    await settle();
    await page.locator('#upcoming-toggle').click();
    await settle();
    const open = await bounds();
    const shown = { out: await page.locator('.out .task').count(), inside: await page.locator('#upcoming .task').count() };
    console.log(`  tasks ${where}: ${JSON.stringify(open)}, ${JSON.stringify(shown)}`);
    const right = where === 'inside' ? sameBounds(open, from) && shown.inside === 3
      : shown.out === 3 && open.height > from.height + 80 && (where === 'below' ? open.y === from.y : open.y < from.y);
    if (!right) problem(`to-do list not shown ${where}`);
    await page.screenshot({ path: path.join(OUT, `finestra-dafare-${where}.png`) });
    await page.locator('#upcoming-toggle').click();
    await settle();
    if (!sameBounds(await bounds(), from)) problem(`after the to-do list ${where}: ${JSON.stringify(await bounds())}`);
  }
  const middle = { ...moved, x: area.x + Math.round((area.width - moved.width) / 2) };
  await moveTo(middle);
  await settle();
  // On a side of its own, with the events on the opposite one or below, inside: each its
  // arrow, in any order, and the calendar never moves.
  for (const [events, tasks] of [['left', 'right'], ['bottom', 'right'], ['bottom', 'left']]) {
    await pick(S.tray.side, S.tray.sides[events]);
    await pick(S.tray.tasksSide, S.tray.tasksSides[tasks]);
    await settle();
    const before = await calendarOnScreen();
    for (const first of ['todo-toggle', 'upcoming-toggle']) {
      const second = first === 'todo-toggle' ? 'upcoming-toggle' : 'todo-toggle';
      const seen = () => page.evaluate(() => ({ tasks: document.querySelectorAll('#todo .task').length, rows: document.querySelectorAll('.row').length }));
      for (const [step, button, both] of [['first', first, false], ['both', second, true], ['one closed', first, false], ['closed', second, false]]) {
        await page.locator(`#${button}`).click();
        await settle();
        const at = `events ${events}, tasks ${tasks}, ${first}, ${step}`;
        const { tasks: n, rows } = await seen();
        if (both ? n !== 3 || !rows : step === 'closed' ? n || rows : !n === !rows) problem(`${at}: ${n} tasks, ${rows} rows`);
        if (!sameBounds(await calendarOnScreen(), before)) problem(`${at}: the calendar moved to ${JSON.stringify(await calendarOnScreen())}`);
        if (both) await page.screenshot({ path: path.join(OUT, `finestra-foglietto-${events}-${tasks}.png`) });
      }
      if (!sameBounds(await bounds(), middle)) problem(`events ${events}, tasks ${tasks}, closed: ${JSON.stringify(await bounds())}`);
    }
  }

  // The note as large as it is dragged: the calendar stays where it is, and the size is kept.
  const real = process.platform === 'win32' ? await systemMouse() : null;
  const mouseTo = async (x, y) => {
    if (real) {
      const p = await app.evaluate(({ screen }, to) => screen.dipToScreenPoint(to), { x: Math.round(x), y: Math.round(y) });
      await real.move(p.x, p.y);
    } else {
      const now = await bounds(); // the mouse stays on the screen, the window moves
      await page.mouse.move(x - now.x, y - now.y);
    }
  };
  const drag = async (grip, dx, dy) => {
    const rest = await app.evaluate(({ screen }) => screen.getCursorScreenPoint());
    const g = await page.locator(`#todo > .grip.${grip}`).boundingBox();
    const w = await bounds();
    const from = { x: w.x + g.x + g.width / 2, y: w.y + g.y + g.height / 2 };
    await mouseTo(from.x, from.y);
    await page.waitForTimeout(60);
    await (real ?? page.mouse).down();
    for (const k of [0.2, 0.5, 0.8, 1]) { await mouseTo(from.x + dx * k, from.y + dy * k); await page.waitForTimeout(120); }
    const during = await calendarOnScreen();
    await (real ?? page.mouse).up();
    await settle();
    if (real) await mouseTo(rest.x, rest.y);
    return during;
  };
  const noteBox = async () => { const r = await page.locator('#todo').boundingBox(); return { width: r.width, height: r.height }; };
  for (const [tasks, grip, by] of [['left', 'corner', [30, 60]], ['right', 'side', [40, 0]], ['top', 'side', [0, -30]], ['bottom', 'side', [0, 30]]]) {
    await pick(S.tray.side, S.tray.sides[tasks === 'bottom' ? 'right' : 'bottom']);
    await pick(S.tray.tasksSide, S.tray.tasksSides[tasks]);
    const place = { ...middle, y: tasks === 'top' ? area.y + area.height - middle.height : tasks === 'bottom' ? area.y : middle.y };
    await moveTo(place);
    await settle();
    const before = await calendarOnScreen();
    await page.locator('#todo-toggle').click();
    await settle();
    const was = await noteBox();
    // Above and below the note is as high as its rows until a size is chosen.
    const during = await drag(grip, ...by);
    const now = await noteBox();
    const wanted = { width: was.width + (tasks === 'left' ? -by[0] : by[0]), height: was.height + (tasks === 'top' ? -by[1] : by[1]) };
    const at = `note ${tasks}, ${grip}`;
    console.log(`  ${at}: ${JSON.stringify(was)} then ${JSON.stringify(now)}`);
    if (!near(now.width, wanted.width, 3) || !near(now.height, wanted.height, 3)) problem(`${at}: ${JSON.stringify(now)}, expected ${JSON.stringify(wanted)}`);
    if (!sameBounds(during, before) || !sameBounds(await calendarOnScreen(), before)) problem(`${at}: the calendar moved from ${JSON.stringify(before)} to ${JSON.stringify([during, await calendarOnScreen()])}`);
    await page.locator('#todo-toggle').click();
    await settle();
    if (!sameBounds(await bounds(), place)) problem(`${at}, closed: ${JSON.stringify(await bounds())}`);
    await page.locator('#todo-toggle').click();
    await settle();
    const again = await noteBox();
    if (!near(again.width, now.width) || !near(again.height, now.height)) problem(`${at}, opened again: ${JSON.stringify(again)}`);
    if (!sameBounds(await calendarOnScreen(), before)) problem(`${at}, opened again: the calendar moved`);
    await page.locator('#todo-toggle').click();
    await settle();
  }
  real?.close();
  // With a double click on its edge, the usual size.
  await pick(S.tray.side, S.tray.sides.bottom);
  await pick(S.tray.tasksSide, S.tray.tasksSides.left);
  await moveTo(middle);
  await settle();
  await page.locator('#todo-toggle').click();
  await settle();
  const chosen = await noteBox();
  await page.locator('#todo > .grip.side').dblclick();
  await settle();
  const usual = await noteBox();
  if (near(chosen.width, 240, 5) || !near(usual.width, 240, 3) || !near(usual.height, 108, 12)) problem(`double click: ${JSON.stringify([chosen, usual])}`);
  await page.locator('#todo-toggle').click();
  await settle();
  if (!sameBounds(await bounds(), middle)) problem(`after the double click: ${JSON.stringify(await bounds())}`);

  const newNote = async (ask) => {
    const next = app.waitForEvent('window');
    await ask();
    const p = await next;
    p.setDefaultTimeout(5000);
    await p.waitForFunction(() => document.querySelector('#fold')?.title);
    await settle();
    return p;
  };
  /** One more note, thrown away empty: it closes at once, maybe before the click has ended. */
  const tryNote = async (ask) => {
    const p = await newNote(ask);
    const closed = p.waitForEvent('close');
    await Promise.all([closed, p.locator('#remove').click().catch((e) => { if (!p.isClosed()) throw e; })]);
  };
  // Detached from the calendar: a window of its own, on the same spot, that stays where it is put.
  const list = { items: [1, 2, 3].map((i) => ({ id: `t${i}`, listId: 'L', title: `Cosa ${i}`, due: '', note: '' })), error: '' };
  const windowOf = async (p) => {
    const w = await app.browserWindow(p);
    return { get: () => w.evaluate((x) => x.getBounds()), set: (b) => w.evaluate((x, to) => { x.setBounds(to); x.emit('moved'); }, b) };
  };
  await page.locator('#todo-toggle').click();
  await settle();
  await tryNote(() => page.locator('#todo .note-new').click());
  const [at, w0] = [await page.locator('#todo').boundingBox(), await bounds()];
  const opening = app.waitForEvent('window');
  await page.locator('#todo .pin').click();
  const todo = await opening;
  todo.setDefaultTimeout(5000);
  await todo.waitForSelector('#todo .hint');
  if ((await todo.locator('#todo .hint').textContent()) !== S.tasks.signedOut) problem('signed out: the free list does not say so');
  await showState(list);
  await todo.waitForSelector('#todo .task');
  await settle();
  const todoWindow = await windowOf(todo);
  const spot = { x: w0.x + at.x - 6, y: w0.y + at.y - 6, width: at.width + 12, height: Math.max(220, at.height + 12) };
  if (!sameBounds(await todoWindow.get(), spot)) problem(`detached at ${JSON.stringify(await todoWindow.get())}, was at ${JSON.stringify(spot)}`);
  if (!sameBounds(await bounds(), middle)) problem(`detached, calendar: ${JSON.stringify(await bounds())}`);
  if (await page.locator('#todo-toggle').isVisible()) problem('detached: the calendar still has its arrow');
  await todo.evaluate(() => document.querySelector('.fold').click());
  await settle();
  const low = (await todoWindow.get()).height;
  if (!(low > 35 && low < 75)) problem(`folded: ${low}`);
  const away = { ...(await todoWindow.get()), x: area.x + 20, y: area.y + 30 };
  await todoWindow.set(away);
  await page.waitForTimeout(800);
  await todo.locator('.fold').click();
  await settle();
  const open = await todoWindow.get();
  if (!sameBounds(open, { ...away, height: spot.height })) problem(`open again: ${JSON.stringify(open)}`);
  console.log(`  detached: ${JSON.stringify(spot)}, folded ${low}, moved ${JSON.stringify(open)}`);
  await todo.screenshot({ path: path.join(OUT, 'finestra-staccata.png') });
  await tryNote(() => todo.locator('.note-new').click());
  const gone = todo.waitForEvent('close');
  await todo.locator('.pin').click();
  await gone;
  await settle();
  if (!(await page.locator('#todo').isVisible()) || (await page.locator('#todo').getAttribute('data-at')) !== 'left') problem('put back: not shown beside the calendar');
  await page.locator('#todo-toggle').click();
  await settle();
  if (!sameBounds(await bounds(), middle)) problem(`put back, closed: ${JSON.stringify(await bounds())}`);

  // A written note: from the menu, saved by itself, and one more from its "+".
  const note = await newNote(() => pick(S.tray.postits, S.tray.newNote));
  await note.locator('#text').fill('Codice cancello\n4471');
  const noteWindow = await windowOf(note);
  const noteAt = { ...(await noteWindow.get()), x: area.x + 300, y: area.y + 40 };
  await noteWindow.set(noteAt);
  const other = await newNote(() => note.locator('#add').click());
  if (near((await (await windowOf(other)).get()).x, noteAt.x) && near((await (await windowOf(other)).get()).y, noteAt.y)) problem('the second note covers the first');
  await other.locator('#text').fill('Da buttare');
  await other.locator('#remove').click();
  const thrown = other.waitForEvent('close');
  await other.locator('#yes').click();
  await thrown;
  const listed = await newNote(() => pick(S.tray.postits, S.tray.newList));
  await listed.waitForFunction(() => document.activeElement?.matches('#list .what'));
  await listed.keyboard.type('Latte');
  await listed.keyboard.press('Enter');
  await listed.keyboard.type('Pane');
  await listed.locator('.tick').first().click();
  await page.waitForTimeout(800);
  const texts = JSON.parse(fs.readFileSync(path.join(dir, 'notes.json'), 'utf8')).map((n) => n.text);
  if (!texts.includes('☑ Latte\n☐ Pane')) problem(`a list from the menu: ${JSON.stringify(texts)}`);
  await listed.screenshot({ path: path.join(OUT, 'finestra-lista.png') });
  const listGone = listed.waitForEvent('close');
  await listed.locator('#remove').click();
  await listed.locator('#yes').click();
  await listGone;
  await page.waitForTimeout(800);
  const notes = JSON.parse(fs.readFileSync(path.join(dir, 'notes.json'), 'utf8'));
  if (notes.length !== 1 || notes[0].text !== 'Codice cancello\n4471') problem(`notes saved: ${JSON.stringify(notes)}`);
  await note.screenshot({ path: path.join(OUT, 'finestra-nota.png') });

  // The keyboard must not zoom, reload or enlarge the widget; and a page that is
  // zoomed all the same still opens its lists beside the calendar.
  if (await app.evaluate(({ Menu }) => Menu.getApplicationMenu() !== null)) problem('the shortcuts of a browser are active');
  for (const zoom of [0.9, 1.1, 1.25]) {
    await app.evaluate((_e, z) => globalThis.calendarWindow.webContents.setZoomFactor(z), zoom);
    await settle();
    await page.locator('#todo-toggle').click();
    await settle();
    const r = await page.evaluate(() => {
      const [a, b] = ['#todo', '#widget'].map((s) => document.querySelector(s).getBoundingClientRect());
      return { out: document.documentElement.dataset.out, tasks: document.querySelectorAll('#todo .task').length, apart: a.right <= b.left + 1, whole: a.left >= 0 && b.right <= innerWidth + 1 };
    });
    if (r.out !== 'left' || r.tasks !== 3 || !r.apart || !r.whole) problem(`zoom ${zoom}: ${JSON.stringify(r)}`);
    await page.locator('#todo-toggle').click();
    await settle();
    if (!sameBounds(await bounds(), middle)) problem(`zoom ${zoom}, closed: ${JSON.stringify(await bounds())}`);
  }
  await app.evaluate(() => globalThis.calendarWindow.webContents.setZoomFactor(1));
  await settle();
  await moveTo(moved);
  await pick(S.tray.note, S.tray.notes.pink);
  await pick(S.tray.arrow, S.tray.arrows.tasks);
  await page.waitForTimeout(800); // saved a moment later
  await pick(S.tray.side, S.tray.sides.right);
  await settle();

  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  if (!sameBounds(saved.bounds, moved)) problem(`saved ${JSON.stringify(saved.bounds)}`);
  if (saved.arrow !== 'tasks' || saved.tasksSide !== 'left' || saved.note !== 'pink') problem(`saved ${JSON.stringify(saved)}`);
  if (saved.tasks !== true) problem('to-do list not saved as on');
  if (saved.side !== 'right') problem(`side saved as ${saved.side}`);
  const places2 = saved.postits;
  if (!sameBounds(places2[notes[0].key], noteAt) || Object.keys(places2).length !== 2) problem(`places saved: ${JSON.stringify(places2)}`);

  // Closed and opened again: the note is where it was, with its text.
  // One written on the phone shows only its first line here.
  await app.close();
  fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify([...notes, { key: 'g1', id: 'g1', listId: 'L', text: 'Dal telefono', dirty: false }]));
  // Small, and as high as the user wants it: it is not made lower again.
  const high = { ...moved, width: 260, height: 420 };
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ ...saved, bounds: high }));
  app = await launch();
  const mine = 'Codice cancello\n4471';
  const heights = {};
  let again = null;
  for (const until = Date.now() + 15_000; Object.keys(heights).length < 2 && Date.now() < until; await new Promise((r) => { setTimeout(r, 200); })) {
    for (const p of app.windows().filter((x) => x.url().includes('note.html'))) {
      const text = await p.evaluate(() => document.querySelector('#text')?.value);
      if (text) heights[text] = (await (await windowOf(p)).get()).height;
      if (text === mine) again = p;
    }
  }
  if (!(heights['Dal telefono'] < 75)) problem(`the note from the phone is open: ${JSON.stringify(heights)}`);
  const reopened = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /index\.html$/.test(w.webContents.getURL()))?.getBounds());
  if (!reopened || !sameBounds(reopened, high)) problem(`the calendar came back at ${JSON.stringify(reopened)}`);
  if (!again) problem('the note did not come back');
  else {
    const back = await (await windowOf(again)).get();
    if (!sameBounds(back, noteAt)) problem(`the note came back at ${JSON.stringify(back)}`);
    // Many notes: all closed, all open, in order.
    await app.evaluate(({ BrowserWindow, Menu }) => {
      Menu.prototype.popup = function popup() { globalThis.widgetMenu = this; };
      BrowserWindow.getAllWindows()[0].webContents.emit('context-menu', {}, { isEditable: false });
    });
    const all = async () => Promise.all(app.windows().filter((p) => p.url().includes('note.html')).map(async (p) => (await windowOf(p)).get()));
    await pick(S.tray.postits, S.tray.closeAll);
    await again.waitForTimeout(500);
    if (!(await all()).every((b) => b.height < 75)) problem(`close all: ${JSON.stringify(await all())}`);
    await pick(S.tray.postits, S.tray.openAll);
    await again.waitForTimeout(500);
    if (!(await all()).every((b) => b.height >= 130)) problem(`open all: ${JSON.stringify(await all())}`);
    await pick(S.tray.postits, S.tray.lineUp);
    await again.waitForTimeout(500);
    const [a, b] = await all();
    if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) problem(`in order: ${JSON.stringify([a, b])}`);
    console.log(`  note after a restart: ${JSON.stringify(back)}`);
  }
} catch (e) {
  problem(String(e?.stack || e));
} finally {
  await app.close().catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failed ? `${failed} problems` : 'window ok');
process.exit(failed ? 1 : 0);
