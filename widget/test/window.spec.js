// The real app: opens the list on each side of the calendar and checks where
// the window goes. Plain Node script, on Linux under xvfb-run. Exit code 1 on failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import S from '../src/shared/strings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'out');
const START = { x: 400, y: 260, width: 260, height: 380 };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'widget-'));
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ bounds: START }));

const app = await _electron.launch({
  cwd: ROOT, args: ['.', `--user-data-dir=${dir}`, ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [])], timeout: 20_000,
});
let failed = 0;
const problem = (text) => { failed++; console.log(`  FAIL ${text}`); };
const near = (a, b, slack = 2) => Math.abs(a - b) <= slack;
const sameBounds = (a, b, slack) => ['x', 'y', 'width', 'height'].every((k) => near(a[k], b[k], slack));
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  await page.waitForSelector('.c');
  const bounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
  // Some appointments, without signing in to anything.
  const showState = (tasks) => app.evaluate(({ BrowserWindow }, todo) => {
    const day = 86400000;
    const events = [...Array(9)].map((_, i) => {
      const start = new Date(Date.now() + (i + 1) * day).toISOString();
      return { id: `e${i}`, calendarId: 'c', title: `Appuntamento ${i + 1}`, start, end: start, allDay: false, color: '#0a5cff', note: '', location: '', canEdit: true, fromGmail: false };
    });
    BrowserWindow.getAllWindows()[0].webContents.send('state', { status: 'ok', lastSync: Date.now(), events, calendars: [], tasks: todo });
  }, tasks);
  await showState(null);
  // The menu opens with the right button; here it is only caught.
  await app.evaluate(({ BrowserWindow, Menu }) => {
    Menu.prototype.popup = function popup() { globalThis.widgetMenu = this; };
    BrowserWindow.getAllWindows()[0].webContents.emit('context-menu', {}, { isEditable: false });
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

  for (const [side, key] of [['right', 'width'], ['left', 'width'], ['top', 'height'], ['bottom', null]]) {
    await pick(S.tray.side, S.tray.sides[side]);
    await settle();
    await page.locator('#upcoming-toggle').click();
    await settle();
    const open = await bounds();
    const rows = await page.locator(key ? '#out .row' : '#upcoming .row').count();
    console.log(`  ${side}: ${JSON.stringify(open)}, ${rows} rows`);
    if (key && !(open[key] > closed[key] + 100)) problem(`${side}: the window did not make room`);
    if (!key && !sameBounds(open, closed, 0)) problem('bottom: the window must stay the same');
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
    const w = BrowserWindow.getAllWindows()[0];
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
    const [w] = BrowserWindow.getAllWindows();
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
  // On a side of its own, with the events on the opposite one or below, inside: the calendar never moves.
  for (const [events, tasks] of [['left', 'right'], ['bottom', 'right'], ['bottom', 'left']]) {
    await pick(S.tray.side, S.tray.sides[events]);
    await pick(S.tray.tasksSide, S.tray.tasksSides[tasks]);
    await settle();
    const before = await calendarOnScreen();
    await page.locator('#upcoming-toggle').click();
    await settle();
    const at = await page.evaluate(() => ({ out: document.documentElement.dataset.out, todo: document.querySelector('#todo').dataset.at, tasks: document.querySelectorAll('#todo .task').length, rows: document.querySelectorAll('.row').length }));
    console.log(`  events ${events}, tasks ${tasks}: ${JSON.stringify(await bounds())}, ${JSON.stringify(at)}`);
    if (at.todo !== tasks || at.tasks !== 3 || !at.rows) problem(`to-do list on its own: ${JSON.stringify(at)}`);
    if (!sameBounds(await calendarOnScreen(), before)) problem(`events ${events}, tasks ${tasks}: the calendar moved to ${JSON.stringify(await calendarOnScreen())}`);
    await page.screenshot({ path: path.join(OUT, `finestra-foglietto-${events}-${tasks}.png`) });
    await page.locator('#upcoming-toggle').click();
    await settle();
    if (!sameBounds(await bounds(), middle)) problem(`events ${events}, tasks ${tasks}, closed: ${JSON.stringify(await bounds())}`);
  }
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
} catch (e) {
  problem(String(e?.stack || e));
} finally {
  await app.close().catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failed ? `${failed} problems` : 'window ok');
process.exit(failed ? 1 : 0);
