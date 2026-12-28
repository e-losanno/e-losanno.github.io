// Renderer UI test: plain Node script driving Chromium with Playwright.
// Serves the repo over http (ES modules do not load from file://), injects a
// fake window.calendarApi and checks the widget. Exit code 1 on failure.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import S, { fmt } from '../src/shared/strings.js';
import { THEMES } from '../src/shared/look.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'out');
const TYPES = { ".svg": "image/svg+xml", '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };

function startServer() {
  const server = http.createServer(async (req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, path.normalize(rel));
    if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403).end(); return; }
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// --- fake API, runs inside the page before any page script ---
function installFake(strings) {
  const ev = (id, title, start, end, color, extra = {}) => ({
    id, calendarId: 'primary', title, start, end, allDay: start.length === 10, color,
    note: '', location: '', canEdit: true, fromGmail: false, ...extra,
  });
  const t = (day, hm) => `2026-12-${String(day).padStart(2, '0')}T${hm}:00+01:00`;
  const BLUE = '#0a5cff', RED = '#e6261f', AMBER = '#e09a00', GREEN = '#00a05a';
  const events = [
    ev('e01', 'Dentista', t(1, '09:30'), t(1, '10:30'), GREEN, { note: 'Portare la tessera sanitaria' }),
    ev('e02', 'Riunione cliente', t(2, '11:00'), t(2, '12:00'), RED),
    ev('e03', 'Volo Roma', t(3, '07:45'), t(3, '09:00'), BLUE, { location: 'Fiumicino, terminal 1' }),
    ev('e04', 'Ferie in montagna', '2026-12-04', '2026-12-07', AMBER),
    ev('e05', 'Cena da Laura', t(9, '20:00'), t(9, '22:00'), GREEN),
    ev('e06', 'Call fornitore', t(11, '15:00'), t(11, '16:00'), RED),
    ev('e07', 'Colazione', t(15, '08:00'), t(15, '09:00'), GREEN),
    ev('e08', 'Palestra', t(15, '10:00'), t(15, '11:00'), BLUE, { seriesId: 'gym', originalStart: t(15, '10:00'), reminder: '10' }),
    ev('e09', 'Pranzo con Anna', t(15, '13:00'), t(15, '14:00'), RED),
    ev('e10', 'Call fornitore bis', t(15, '16:00'), t(15, '17:00'), AMBER),
    ev('e11', 'Cinema', t(15, '21:00'), t(15, '23:00'), GREEN),
    ev('e12', 'Consegna progetto', '2026-12-18', '2026-12-19', RED),
    ev('e13', 'Treno Milano', t(21, '08:10'), t(21, '11:00'), BLUE, { note: 'Carrozza 5\nPosto 12A' }),
    ev('e14', '<img src=x onerror=alert(1)>', t(22, '10:00'), t(22, '11:00'), BLUE),
    ev('e15', 'Vigilia', '2026-12-24', '2026-12-25', '#7986cb', { canEdit: false, calendarId: 'festivita' }),
    ev('e16', 'Rinnovo PEC', '2026-12-28', '2026-12-29', AMBER),
  ];
  let state = {
    status: 'ok',
    lastSync: Date.parse('2026-12-01T09:58:00+01:00'),
    events,
    calendars: [{ id: 'primary', primary: true, popups: [30] }],
    range: { from: '2026-11-30', to: '2027-01-03' },
  };
  let listener = null;
  let lookListener = null;
  let look = { background: 'solid', theme: 'none' };
  let noticeListener = null;
  const calls = [];
  const results = {}; // name -> queue of results to return
  const DELAY = 300;
  const call = (name, args, fallback) => {
    calls.push({ name, args: JSON.parse(JSON.stringify(args)) });
    const q = results[name] || [];
    const queued = q.length ? q.shift() : fallback;
    // A queued {__delay, value} answers after its own delay.
    const slow = queued && typeof queued === 'object' && '__delay' in queued;
    const r = slow ? queued.value : queued;
    return new Promise((resolve) => setTimeout(() => resolve(r), slow ? queued.__delay : DELAY));
  };
  window.__fake = {
    room: null, // where the lists open outside the calendar, together
    plan: null, // or each on its own: {events, tasks}
    opened: [],
    calls,
    results,
    strings,
    push(patch) { state = { ...state, ...patch }; if (listener) listener(structuredClone(state)); },
    look(patch) { look = { ...look, ...patch }; if (lookListener) lookListener(look); },
    notice(t) { if (noticeListener) noticeListener(t); },
    async changeRoom(to) {
      const before = window.__fake.plan.tasks;
      window.__fake.usual ||= before;
      const room = { ...(to === window.__fake.usual ? {} : before), ...to };
      window.__fake.plan = { ...window.__fake.plan, tasks: room };
      await window.__resize({ side: room.side, size: room.size - before.size }, 1);
      if (window.__fake.lateBy) await new Promise((r) => setTimeout(r, window.__fake.lateBy));
      return room;
    },
    callsOf(name) { return calls.filter((c) => c.name === name); },
  };
  const planned = (side) => [window.__fake.room, window.__fake.plan?.events, window.__fake.plan?.tasks].find((r) => r?.side === side);
  window.calendarApi = {
    getState: async () => structuredClone(state),
    onState: (cb) => { listener = cb; },
    getLook: async () => look,
    onLook: (cb) => { lookListener = cb; },
    onNotice: (cb) => { noticeListener = cb; },
    planList: async () => window.__fake.plan || { events: window.__fake.room, tasks: window.__fake.room },
    openList: async (side) => { window.__fake.opened.push(side); if (window.__fake.stuck === side) return new Promise(() => {}); return window.__resize?.(planned(side), 1); },
    closeList: async (side) => {
      const { opened, stuck } = window.__fake;
      const open = (s) => s !== stuck && opened.lastIndexOf(s) > opened.lastIndexOf(`-${s}`);
      for (const s of (side ? [side] : ['left', 'right', 'top', 'bottom']).filter(open)) { opened.push(`-${s}`); await window.__resize?.(planned(s), -1); }
    },
    stretchNote: async () => window.__fake.changeRoom({ size: window.__fake.longest }),
    sizeNote: async (wanted) => {
      calls.push({ name: 'sizeNote', args: [wanted] });
      const { side } = window.__fake.plan.tasks;
      window.__fake.chosen = wanted?.size ?? (wanted ? window.__fake.chosen : undefined);
      return window.__fake.changeRoom(!wanted ? window.__fake.usual : { size: window.__fake.chosen ?? window.__fake.usual.size, ...wanted, ...(side === 'top' || side === 'bottom' ? { full: true } : {}) });
    },
    onCloseList: (cb) => { window.__fake.closeList = cb; },
    setEditing: async (v) => { calls.push({ name: 'setEditing', args: [v] }); },
    setMonth: (year, month0) => call('setMonth', [year, month0], undefined),
    chooseCredentials: () => call('chooseCredentials', [], { ok: true }),
    signIn: () => call('signIn', [], { ok: true }),
    create: (form, eventId) => call('create', [form, eventId], { ok: true }),
    update: (e, form, scope) => call('update', [e, form, scope], { ok: true }),
    remove: (e, scope) => call('remove', [e, scope], { ok: true }),
    refresh: () => call('refresh', [], undefined),
    addTask: (f) => call('addTask', [f], { ok: true }),
    updateTask: (t, f) => call('updateTask', [t, f], { ok: true }),
    setTaskDone: (t, d) => call('setTaskDone', [t, d], { ok: true }),
    removeTask: (t) => call('removeTask', [t], { ok: true }),
    openTasksPage: () => call('openTasksPage', [], undefined),
    signInForTasks: () => call('signInForTasks', [], { ok: true }),
    onAskTasks: (cb) => { window.__fake.askTasks = cb; },
    onShowTasks: (cb) => { window.__fake.showTasks = cb; },
    detachTasks: (rect) => call('detachTasks', [rect], undefined),
    attachTasks: () => call('attachTasks', [], undefined),
    getPostit: async () => window.__fake.postit || {},
    foldPostit: async (folded, height) => { calls.push({ name: 'foldPostit', args: [folded, height] }); },
    onNote: (cb) => { window.__fake.note = cb; },
    writeNote: async (text) => { calls.push({ name: 'writeNote', args: [text] }); },
    colorNote: async (color) => { calls.push({ name: 'colorNote', args: [color] }); },
    removeNote: async () => { calls.push({ name: 'removeNote', args: [] }); },
    newNote: async () => { calls.push({ name: 'newNote', args: [] }); },
    openNote: async () => { calls.push({ name: 'openNote', args: [] }); },
    onFold: (cb) => { window.__fake.fold = cb; },
    getPeople: async () => window.__fake.people || { me: '', people: [] },
    forgetPerson: async (email) => { calls.push({ name: 'forgetPerson', args: [email] }); },
    sendNote: (to) => call('sendNote', [to], { ok: true }),
    respond: (ev, answer) => call('respond', [ev, answer], { ok: true }),
    timeZone: 'Europe/Rome',
  };
}

// --- tiny test runner ---
const failures = [];
let passed = 0;
/** node test/renderer.spec.js [text]: only the checks with that text in their name. */
const only = process.argv[2] || '';
async function check(name, fn) {
  if (!name.includes(only)) return;
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${String(e && e.message || e).split('\n').join('\n       ')}`);
  }
}
/** Checks with a page of their own: they run together, a few at a time. */
const separates = [];
const separate = (name, fn) => separates.push([name, fn]);
const runSeparates = () => Promise.all([0, 1, 2].map(async () => {
  while (separates.length) await check(...separates.shift());
}));
function eq(actual, expected, what = 'value') {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`);
}
function ok(cond, what) { if (!cond) throw new Error(what); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = await startServer();
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 460, height: 600 }, deviceScaleFactor: 2, timezoneId: 'Europe/Rome', locale: 'it-IT',
});
const page = await context.newPage();
page.setDefaultTimeout(3000); // a failure should not take half a minute
const consoleErrors = [];
const consoleLogs = [];
const dialogs = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); else consoleLogs.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));
page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss(); });
await page.clock.setFixedTime(new Date('2026-12-01T10:00:00+01:00'));
await page.addInitScript(installFake, S);

const fake = (fn, arg) => page.evaluate(fn, arg);
const push = (patch) => fake((p) => window.__fake.push(p), patch);
const callsOf = (name) => fake((n) => window.__fake.callsOf(n), name);
const queue = (name, result) => fake(([n, r]) => { (window.__fake.results[n] ||= []).push(r); }, [name, result]);
const overlayOpen = () => page.locator('.overlay:not([hidden])').count().then((n) => n > 0);
const cell = (date) => page.locator(`.c[data-date="${date}"]`);
const labelsOn = (date) => cell(date).locator('.e:visible').allTextContents();
async function closeOverlays() {
  for (let i = 0; i < 5 && (await overlayOpen()); i++) await page.keyboard.press('Escape');
}

let exitCode = 1;
try {
  await page.goto(`${base}/src/renderer/index.html`);
  await page.waitForSelector('.c', { timeout: 5000 });
  // A desktop-like wallpaper behind the transparent window, for the screenshot only.
  await page.evaluate(() => { document.documentElement.style.background = 'linear-gradient(160deg,#16355f 0%,#2d5f8f 45%,#7fa7c4 100%)'; });

  console.log('renderer');

  await check('logs calendar-ready once', async () => {
    await page.waitForTimeout(100);
    eq(consoleLogs.filter((l) => l === 'calendar-ready').length, 1, 'calendar-ready logs');
  });

  await check('header reads "Dicembre 2026"', async () => {
    eq(await page.locator('#month-title').textContent(), 'Dicembre 2026');
  });

  await check('35 day cells, Monday first, today outlined, outside days dimmed', async () => {
    eq(await page.locator('.grid .c').count(), 35, 'cells');
    eq(await page.locator('.grid .c').first().getAttribute('data-date'), '2026-11-30', 'first cell');
    eq(await page.locator('.dn').allTextContents(), S.weekdays, 'weekday names');
    eq(await page.locator('.c.t').getAttribute('data-date'), '2026-12-01', 'today');
    const outline = await cell('2026-12-01').evaluate((el) => getComputedStyle(el).outlineColor);
    eq(outline, 'rgb(10, 92, 255)', 'today outline');
    const op = await cell('2026-11-30').evaluate((el) => getComputedStyle(el).opacity);
    eq(op, '0.4', 'outside-month opacity');
  });

  await check('event labels use the event colour', async () => {
    const bg = await cell('2026-12-02').locator('.e').first().evaluate((el) => getComputedStyle(el).backgroundColor);
    eq(bg, 'rgb(230, 38, 31)', 'label colour');
    const fg = await cell('2026-12-02').locator('.e').first().evaluate((el) => getComputedStyle(el).color);
    eq(fg, 'rgb(255, 255, 255)', 'label text');
  });

  await check('fits the 460x600 window without page scroll', async () => {
    const s = await page.evaluate(() => ({ h: document.scrollingElement.scrollHeight, w: document.scrollingElement.scrollWidth }));
    ok(s.h <= 600 && s.w <= 460, `page is ${s.w}x${s.h}`);
  });

  await check('upcoming events are hidden until asked for', async () => {
    eq(await page.locator('.list').innerText(), '', 'only the arrow');
    eq(await page.locator('#upcoming-toggle').getAttribute('aria-label'), S.showUpcoming, 'arrow name');
    eq(await page.locator('#upcoming-toggle').getAttribute('aria-expanded'), 'false', 'aria');
    await push({ lastSync: Date.parse('2026-12-01T09:58:00+01:00') });
    eq(await page.locator('.list .row').count(), 0, 'still hidden after a refresh');
  });

  await check('upcoming list shows 3 rows when opened, and the arrow closes it', async () => {
    await page.locator('#upcoming-toggle').click();
    eq(await page.locator('#upcoming-toggle').getAttribute('aria-expanded'), 'true', 'aria');
    const rows = await page.locator('.list .row').allTextContents();
    eq(rows.length, 3, 'rows');
    ok(rows[0].includes('Dentista') && rows[0].includes('09:30'), `first row: ${rows[0]}`);
    ok(rows[1].includes('Riunione cliente'), `second row: ${rows[1]}`);
    const clipped = await page.locator('.grid .c').evaluateAll((cs) => cs.filter((c) => c.scrollHeight > c.clientHeight + 0.5).length);
    eq(clipped, 0, 'days with clipped labels');
    await page.locator('#upcoming-toggle').click();
    eq(await page.locator('.list .row').count(), 0, 'closed again');
  });

  await check('status line reads "Aggiornato alle 09:58"', async () => {
    eq((await page.locator('#status').textContent()).trim(), fmt(S.updatedAt, { t: '09:58' }));
  });

  await check('screenshot out/widget.png', async () => {
    await fs.mkdir(OUT, { recursive: true });
    await page.screenshot({ path: path.join(OUT, 'widget.png') });
  });

  await check('transparent background: no panel, light text, readable cards and labels', async () => {
    const css = (sel, prop) => page.locator(sel).first().evaluate((n, p) => getComputedStyle(n)[p], prop);
    const alpha = (c) => { const m = c.match(/^rgba\(.*, ([\d.]+)\)$/); return m ? Number(m[1]) : 1; };
    ok(alpha(await css('.wid', 'backgroundColor')) >= 0.9, 'solid panel at start');
    await fake(() => window.__fake.look({ background: 'clear' }));
    const panel = alpha(await css('.wid', 'backgroundColor'));
    // Not exactly 0: Windows may let clicks fall through fully transparent pixels.
    ok(panel > 0 && panel <= 0.02, `panel alpha ${panel}`);
    eq(await css('.wid', 'boxShadow'), 'none', 'panel shadow');
    eq(await css('#month-title', 'color'), 'rgb(255, 255, 255)', 'title colour');
    await page.screenshot({ path: path.join(OUT, 'widget-clear.png') });
    await page.locator('#add').click();
    eq(await css('.pop', 'backgroundColor'), 'rgb(255, 255, 255)', 'card background');
    eq(await css('.pop h2', 'color'), 'rgb(17, 20, 24)', 'card text');
    eq(await css('.pop', 'textShadow'), 'none', 'card text shadow');
    await page.locator('.pop').evaluate((n) => Promise.all(n.getAnimations().map((x) => x.finished)));
    await page.screenshot({ path: path.join(OUT, 'widget-clear-form.png') });
    await page.locator('.pop').getByRole('button', { name: S.cancel }).click();
    eq(await overlayOpen(), false, 'card closed');
    await fake(() => window.__fake.look({ background: 'light' }));
    const light = alpha(await css('.wid', 'backgroundColor'));
    ok(light > 0.3 && light < 0.8, `light panel alpha ${light}`);
    await page.screenshot({ path: path.join(OUT, 'widget-light.png') });
    await fake(() => window.__fake.look({ background: 'solid' }));
  });

  await check('5-event day shows 3 labels and "+2 altri"; clicking lists 5', async () => {
    eq((await labelsOn('2026-12-15')).length, 3, 'labels');
    eq(await cell('2026-12-15').locator('.more').textContent(), '+2 altri');
    await cell('2026-12-15').locator('.more').click();
    eq(await page.locator('.day-list .item').count(), 5, 'day list items');
    ok(await overlayOpen(), 'overlay open');
    await closeOverlays();
    ok(!(await overlayOpen()), 'overlay closed by Escape');
  });

  await check('all-day event on 4, 5, 6 and not on 7', async () => {
    for (const d of ['2026-12-04', '2026-12-05', '2026-12-06']) {
      ok((await labelsOn(d)).includes('Ferie in montagna'), `missing on ${d}`);
    }
    ok(!(await labelsOn('2026-12-07')).includes('Ferie in montagna'), 'present on 7');
  });

  await check('event text is literal (no HTML injection)', async () => {
    eq(await labelsOn('2026-12-22'), ['<img src=x onerror=alert(1)>'], 'label text');
    eq(await page.locator('.grid img').count(), 0, 'img elements');
    eq(dialogs, [], 'dialogs');
  });

  await check('click on day 10 opens the form with date 2026-12-10', async () => {
    await cell('2026-12-10').click({ position: { x: 30, y: 40 } });
    ok(await page.locator('form.event-form').isVisible(), 'form visible');
    eq(await page.locator('#f-date').inputValue(), '2026-12-10', 'date');
    eq(await page.locator('#f-end-date').inputValue(), '2026-12-10', 'end date');
    eq(await page.locator('.pop h2').textContent(), S.newEvent, 'heading');
  });

  await check('form fits inside the window; screenshot out/widget-form.png', async () => {
    const box = await page.locator('.pop').boundingBox();
    ok(box.y >= 0 && box.y + box.height <= 600 && box.x >= 0 && box.x + box.width <= 460, `pop box ${JSON.stringify(box)}`);
    await page.locator('#f-title').fill('Riunione con il commercialista');
    await page.locator('#f-start').fill('16:00');
    await page.locator('#f-end').fill('17:00');
    await page.locator('#f-note').fill('Portare le ricevute');
    await page.waitForTimeout(200); // let the pop-in animation finish
    await page.screenshot({ path: path.join(OUT, 'widget-form.png') });
    await page.locator('#f-title').fill('');
  });

  await check('"Tutto il giorno" hides the times', async () => {
    ok(await page.locator('#f-start').isVisible(), 'start visible');
    await page.locator('#f-all-day').check();
    ok(!(await page.locator('#f-start').isVisible()), 'start hidden');
    ok(!(await page.locator('#f-end').isVisible()), 'end hidden');
    await page.locator('#f-all-day').uncheck();
    ok(await page.locator('#f-start').isVisible(), 'start visible again');
  });

  await check('empty title shows "Scrivi un titolo" and does not call create', async () => {
    await page.locator('#f-save').click();
    eq(await page.locator('.pop .err').textContent(), 'Scrivi un titolo');
    eq((await callsOf('create')).length, 0, 'create calls');
  });

  await check('end time before start shows the time error', async () => {
    await page.locator('#f-title').fill('Prova');
    await page.locator('#f-start').fill('11:00');
    await page.locator('#f-end').fill('10:00');
    await page.locator('#f-save').click();
    eq(await page.locator('.pop .err').textContent(), S.errTime);
    await page.locator('#f-end').fill('12:00');
  });

  await check('double-click "Salva" calls create exactly once, shows "Salvataggio…", closes', async () => {
    await page.locator('#f-title').fill('Riunione con il commercialista');
    await page.locator('#f-save').dblclick();
    eq(await page.locator('#f-save').textContent(), S.saving, 'saving label');
    ok(await page.locator('#f-save').isDisabled(), 'save disabled while saving');
    await sleep(700);
    const calls = await callsOf('create');
    eq(calls.length, 1, 'create calls');
    const [form, eventId] = calls[0].args;
    eq([form.title, form.date, form.endDate, form.allDay, form.startTime, form.endTime],
      ['Riunione con il commercialista', '2026-12-10', '2026-12-10', false, '11:00', '12:00'], 'form');
    ok(/^[0-9a-v]{26}$/.test(eventId), `event id ${eventId}`);
    ok(!(await overlayOpen()), 'overlay closed');
  });

  await check('retry after an error reuses the same event id', async () => {
    await queue('create', { ok: false, error: S.saveUncertain });
    await page.locator('#add').click();
    eq(await page.locator('#f-date').inputValue(), '2026-12-01', 'default date = today');
    await page.locator('#f-title').fill('Spesa');
    await page.locator('#f-all-day').check();
    await page.locator('#f-end-date').fill('2026-12-02');
    await page.locator('#f-save').click();
    await page.waitForFunction(() => document.querySelector('.pop .err')?.textContent !== '');
    eq(await page.locator('.pop .err').textContent(), S.saveUncertain, 'error shown');
    ok(await page.locator('#f-save').isEnabled(), 'save enabled again');
    eq(await page.locator('#f-save').textContent(), S.save, 'save label back');
    await page.locator('#f-save').click();
    await sleep(500);
    const calls = (await callsOf('create')).slice(1);
    eq(calls.length, 2, 'create calls');
    eq(calls[0].args[1], calls[1].args[1], 'same event id');
    eq([calls[1].args[0].allDay, calls[1].args[0].endDate], [true, '2026-12-02'], 'all-day form');
    ok(!(await overlayOpen()), 'overlay closed');
  });

  await check('a new form gets a new event id', async () => {
    await page.locator('#add').click();
    await page.locator('#f-title').fill('Altro');
    await page.locator('#f-save').click();
    await sleep(500);
    const ids = (await callsOf('create')).map((c) => c.args[1]);
    ok(ids[3] && ids[3] !== ids[2] && ids[2] !== ids[0], `ids ${ids}`);
  });

  await check('click on a label opens the detail; note keeps newlines', async () => {
    await cell('2026-12-21').locator('.e').first().click();
    eq(await page.locator('.detail h2').textContent(), 'Treno Milano', 'title');
    eq(await page.locator('.detail .note').textContent(), 'Carrozza 5\nPosto 12A', 'note');
    eq(await page.locator('.detail .note').evaluate((el) => getComputedStyle(el).whiteSpace), 'pre-wrap', 'white-space');
    ok((await page.locator('.detail .when').textContent()).includes('08:10'), 'time shown');
    await closeOverlays();
  });

  await check('edit an event calls update with the original event', async () => {
    await cell('2026-12-03').locator('.e').first().click();
    eq(await page.locator('.detail .where').textContent(), 'Fiumicino, terminal 1', 'location');
    await page.locator('#d-edit').click();
    eq(await page.locator('.pop h2').textContent(), S.editEvent, 'heading');
    eq(await page.locator('#f-title').inputValue(), 'Volo Roma', 'title');
    eq(await page.locator('#f-start').inputValue(), '07:45', 'start');
    await page.locator('#f-title').fill('Volo per Roma');
    eq(await page.locator('.dots input').count(), 12, 'colours');
    eq(await page.locator('.color-name').textContent(), S.colors[''], 'no colour of its own');
    await page.locator('.dots input[value="11"]').click();
    eq(await page.locator('.color-name').textContent(), S.colors[11], 'name of the chosen colour');
    await page.locator('#f-save').click();
    await sleep(500);
    const calls = await callsOf('update');
    eq(calls.length, 1, 'update calls');
    eq([calls[0].args[0].id, calls[0].args[1].title, calls[0].args[1].date, calls[0].args[1].colorId], ['e03', 'Volo per Roma', '2026-12-03', '11'], 'args');
    ok(!(await overlayOpen()), 'overlay closed');
  });

  await check('a form ignores Escape and backdrop clicks; "Annulla" closes it', async () => {
    await cell('2026-12-10').click({ position: { x: 30, y: 40 } });
    await page.locator('#f-title').fill('Bozza importante');
    await page.keyboard.press('Escape');
    ok(await page.locator('form.event-form').isVisible(), 'form still open after Escape');
    await page.locator('#overlay').click({ position: { x: 2, y: 2 } });
    ok(await page.locator('form.event-form').isVisible(), 'form still open after a backdrop click');
    eq(await page.locator('#f-title').inputValue(), 'Bozza importante', 'typed text kept');
    await page.locator('#f-cancel').click();
    ok(!(await overlayOpen()), 'closed by Annulla');
  });

  await check('an edit form opened from a detail also ignores Escape; Annulla goes back', async () => {
    await cell('2026-12-21').locator('.e').first().click();
    await page.locator('#d-edit').click();
    await page.keyboard.press('Escape');
    eq(await page.locator('.pop h2').textContent(), S.editEvent, 'still editing');
    await page.locator('#f-cancel').click();
    eq(await page.locator('.detail h2').textContent(), 'Treno Milano', 'back to detail');
    await page.locator('#overlay').click({ position: { x: 2, y: 2 } });
    ok(!(await overlayOpen()), 'a detail still closes on a backdrop click');
  });

  await check('"+ Evento" does nothing while an overlay is open', async () => {
    await cell('2026-12-21').locator('.e').first().click();
    await page.locator('#add').click();
    eq(await page.locator('.pop h2').textContent(), 'Treno Milano', 'detail still shown');
    eq(await page.locator('form.event-form').count(), 0, 'no form');
    await closeOverlays();
    await cell('2026-12-10').click({ position: { x: 30, y: 40 } });
    await page.locator('#f-title').fill('Non perdere');
    await page.locator('#add').click();
    eq(await page.locator('#f-title').inputValue(), 'Non perdere', 'form not replaced');
    eq(await page.locator('#f-date').inputValue(), '2026-12-10', 'same date');
    await page.locator('#f-cancel').click();
    ok(!(await overlayOpen()), 'closed');
  });

  await check('read-only event hides "Modifica" and "Elimina"', async () => {
    await cell('2026-12-24').locator('.e').first().click();
    eq(await page.locator('.detail h2').textContent(), 'Vigilia');
    ok(!(await page.locator('#d-edit').isVisible()), 'edit hidden');
    ok(!(await page.locator('#d-delete').isVisible()), 'delete hidden');
    await closeOverlays();
  });

  await check('delete asks inside the overlay, then calls remove once', async () => {
    await cell('2026-12-01').locator('.e').first().click();
    await page.locator('#d-delete').click();
    eq(await page.locator('.confirm p').textContent(), S.confirmDelete, 'question');
    await page.locator('#c-no').click();
    eq(await page.locator('.detail h2').textContent(), 'Dentista', 'back to detail');
    await page.locator('#d-delete').click();
    await page.locator('#c-yes').dblclick();
    await sleep(500);
    const calls = await callsOf('remove');
    eq(calls.length, 1, 'remove calls');
    eq(calls[0].args[0].id, 'e01', 'removed event');
    ok(!(await overlayOpen()), 'overlay closed');
    eq(dialogs, [], 'no native dialogs');
  });

  await check('reminder and repeat: choices follow "Tutto il giorno", the end shows only when needed', async () => {
    await page.locator('#add').click();
    const reminder = page.locator('#f-reminder');
    eq((await reminder.locator('option').allTextContents())[0], '30 minuti prima (predefinito)', 'default spelled out');
    await reminder.selectOption('15');
    await page.locator('#f-all-day').check();
    eq(await reminder.inputValue(), 'default', 'timed choice dropped');
    eq((await reminder.locator('option').allTextContents())[0], S.reminderDefault, 'default of all-day events');
    await reminder.selectOption('360');
    ok(!(await page.locator('#f-until').isVisible()), 'end hidden');
    await page.locator('#f-repeat').selectOption('yearly');
    ok(await page.locator('#f-until').isVisible(), 'end shown');
    await page.locator('#f-title').fill('Compleanno di Anna');
    await page.locator('#f-until').fill('2020-01-01');
    await page.locator('#f-save').click();
    eq(await page.locator('.pop .err').textContent(), S.errUntil, 'end before the start');
    await page.locator('#f-until').fill('2030-12-01');
    const box = await page.locator('.pop').boundingBox();
    const save = await page.locator('#f-save').boundingBox();
    ok(box.y >= 0 && save.y + save.height <= 600, `form ${JSON.stringify(box)} save ${JSON.stringify(save)}`);
    await page.screenshot({ path: path.join(OUT, 'form-ripeti.png') });
    await page.locator('#f-save').click();
    await sleep(500);
    const f = (await callsOf('create')).at(-1).args[0];
    eq([f.reminder, f.repeat, f.repeatUntil, f.allDay], ['360', 'yearly', '2030-12-01', true], 'form');
  });

  await check('a series asks: only this one or all; unusual reminder kept', async () => {
    const open = async () => { await cell('2026-12-15').locator('.e', { hasText: 'Palestra' }).click(); };
    await open();
    eq(await page.locator('.detail .series').textContent(), S.repeating, 'told in the detail');
    await page.locator('#d-edit').click();
    eq(await page.locator('.confirm p').textContent(), S.askEdit, 'question');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, 'serie-modifica.png') });
    await page.locator('#s-this').click();
    ok(await page.locator('#f-date').isVisible(), 'the day of one event can change');
    ok(!(await page.locator('#f-repeat').isVisible()), 'no repeat on one of a series');
    eq(await page.locator('#f-reminder').inputValue(), '10', 'reminder set elsewhere');
    eq(await page.locator('#f-reminder option:checked').textContent(), '10 minuti prima', 'its name');
    await page.locator('#f-cancel').click();
    await page.locator('#s-all').click();
    ok(!(await page.locator('#f-date').isVisible()) && !(await page.locator('#f-all-day').isVisible()), 'days hidden for all');
    eq(await page.locator('.event-form .hint').textContent(), S.editingAll, 'hint');
    await page.locator('#f-start').fill('09:30');
    await page.locator('#f-save').click();
    await sleep(500);
    const [e, f, scope] = (await callsOf('update')).at(-1).args;
    eq([e.id, f.startTime, f.repeat, scope], ['e08', '09:30', '', 'all'], 'update');
    ok(!(await overlayOpen()), 'overlay closed');

    await open();
    await page.locator('#d-delete').click();
    eq(await page.locator('.choices button').allTextContents(), [S.onlyThis, S.thisAndNext, S.allOfThem], 'choices');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, 'serie-elimina.png') });
    const before = (await callsOf('remove')).length;
    await page.locator('#s-no').click();
    eq((await callsOf('remove')).length, before, 'cancel removes nothing');
    await page.locator('#d-delete').click();
    await page.locator('#s-following').dblclick();
    await sleep(500);
    const removed = (await callsOf('remove')).slice(before);
    eq(removed.map((c) => [c.args[0].id, c.args[1]]), [['e08', 'following']], 'remove');
    ok(!(await overlayOpen()), 'overlay closed after delete');
  });

  await check('arrows call setMonth and re-render; "Oggi" jumps back', async () => {
    ok(!(await page.locator('#today').isVisible()), 'Oggi hidden on current month');
    await page.locator('#next').click();
    eq(await page.locator('#month-title').textContent(), 'Gennaio 2027');
    eq((await callsOf('setMonth')).at(-1).args, [2027, 0], 'setMonth next');
    eq(await page.locator('.grid .c').first().getAttribute('data-date'), '2026-12-28', 'first cell');
    ok(await page.locator('#today').isVisible(), 'Oggi visible');
    await page.locator('#prev').click();
    await page.locator('#prev').click();
    eq(await page.locator('#month-title').textContent(), 'Novembre 2026');
    eq((await callsOf('setMonth')).at(-1).args, [2026, 10], 'setMonth prev');
    await page.locator('#today').click();
    eq(await page.locator('#month-title').textContent(), 'Dicembre 2026');
    eq((await callsOf('setMonth')).at(-1).args, [2026, 11], 'setMonth today');
    ok(!(await page.locator('#today').isVisible()), 'Oggi hidden again');
  });

  await check('re-renders on a pushed state', async () => {
    await push({ events: [] });
    eq(await page.locator('.grid .e').count(), 0, 'labels after empty push');
    await page.locator('#upcoming-toggle').click();
    eq(await page.locator('.list .empty').textContent(), S.noUpcoming, 'empty upcoming');
    await page.locator('#upcoming-toggle').click();
    const events = await fake(() => window.calendarApi.getState().then((s) => s.events));
    eq(events.length, 0, 'fake state');
  });

  await check('offline: "+ Evento" disabled, status "Non aggiornato da 09:30"', async () => {
    await page.reload();
    await page.waitForSelector('.c');
    await push({ status: 'offline', lastSync: Date.parse('2026-12-01T09:30:00+01:00') });
    ok(await page.locator('#add').isDisabled(), 'add disabled');
    eq(await page.locator('#add').getAttribute('title'), S.needInternet, 'add title');
    eq((await page.locator('#status').textContent()).trim(), 'Non aggiornato da 09:30');
    await cell('2026-12-10').click({ position: { x: 30, y: 40 } });
    ok(!(await overlayOpen()), 'no form while offline');
    await cell('2026-12-03').locator('.e').first().click();
    ok(await page.locator('#d-edit').isDisabled(), 'edit disabled');
    ok(await page.locator('#d-delete').isDisabled(), 'delete disabled');
    eq(await page.locator('#d-edit').getAttribute('title'), S.needInternet, 'edit title');
    await push({ status: 'ok' });
    ok(await page.locator('#d-edit').isEnabled(), 'edit enabled when back online');
    await closeOverlays();
    await push({ status: 'offline', lastSync: null });
    eq((await page.locator('#status').textContent()).trim(), S.needInternet, 'never synced');
  });

  await check('auth: prominent "Riaccedi a Google" calls signIn; "Riapri il browser" while waiting', async () => {
    await push({ status: 'auth' });
    ok(await page.locator('#reauth').isVisible(), 'button visible');
    eq(await page.locator('#reauth').textContent(), 'Riaccedi a Google');
    ok(await page.locator('#add').isDisabled(), 'add disabled');
    await queue('signIn', { ok: false });
    await queue('signIn', { __delay: 600, value: { ok: false, error: S.apiDisabled } });
    await page.locator('#reauth').click();
    eq(await page.locator('#reauth').textContent(), S.reopenBrowser, 'waiting label');
    ok(await page.locator('#reauth').isEnabled(), 'still clickable while waiting');
    await page.locator('#reauth').click();
    await sleep(400); // the first (superseded) answer is back, the second is not
    eq(await page.locator('#reauth').textContent(), S.reopenBrowser, 'older result ignored');
    await sleep(500);
    eq(await page.locator('#reauth').textContent(), S.signInAgain, 'label back');
    eq(await page.locator('#status .err').textContent(), S.apiDisabled, 'error shown');
    eq((await callsOf('signIn')).length, 2, 'signIn calls');
  });

  await check('setup: welcome + choose credentials; cancel shows nothing; errors inline', async () => {
    await push({ status: 'setup', events: [], lastSync: null });
    eq(await page.locator('.gate p').textContent(), S.welcome, 'welcome');
    await queue('chooseCredentials', { ok: false, canceled: true });
    await page.locator('#choose').click();
    await sleep(400);
    eq(await page.locator('.gate .err').textContent(), '', 'no error on cancel');
    ok(await page.locator('#choose').isEnabled(), 'button enabled again');
    await queue('chooseCredentials', { ok: false, error: S.badCredentials });
    await page.locator('#choose').click();
    await sleep(400);
    eq(await page.locator('.gate .err').textContent(), S.badCredentials, 'error inline');
    await page.keyboard.press('Escape');
    ok(await page.locator('#choose').isVisible(), 'setup cannot be dismissed');
  });

  await check('signin: "Usa un altro file delle credenziali" calls chooseCredentials', async () => {
    await push({ status: 'signin' });
    ok(!(await page.locator('#choose').isVisible()), 'setup gone');
    eq(await page.locator('#other-credentials').textContent(), S.otherCredentials, 'link text');
    const before = (await callsOf('chooseCredentials')).length;
    await queue('chooseCredentials', { ok: false, error: S.badCredentials });
    await page.locator('#other-credentials').click();
    await sleep(400);
    eq((await callsOf('chooseCredentials')).length, before + 1, 'chooseCredentials calls');
    eq(await page.locator('.gate .err').textContent(), S.badCredentials, 'error inline');
    ok(await page.locator('#signin').isVisible(), 'still on the sign-in gate');
  });

  await check('signin: "Accedi a Google" stays clickable as "Riapri il browser"; only the latest answer counts', async () => {
    eq(await page.locator('#signin').textContent(), S.signIn);
    const before = (await callsOf('signIn')).length;
    await queue('signIn', { ok: false }); // superseded by the second click
    await queue('signIn', { __delay: 600, value: { ok: false, error: S.missingScope } });
    await page.locator('#signin').click();
    eq(await page.locator('#signin').textContent(), S.reopenBrowser, 'waiting label');
    ok(await page.locator('#signin').isEnabled(), 'still clickable');
    eq(await page.locator('.gate .hint').textContent(), S.signingIn, 'hint');
    ok(await page.locator('.gate .hint').isVisible(), 'hint visible');
    await page.locator('#signin').click();
    await sleep(400);
    eq(await page.locator('#signin').textContent(), S.reopenBrowser, 'older result ignored');
    await sleep(500);
    eq(await page.locator('#signin').textContent(), S.signIn, 'label back');
    ok(!(await page.locator('.gate .hint').isVisible()), 'hint hidden');
    eq(await page.locator('.gate .err').textContent(), S.missingScope, 'error shown');
    eq((await callsOf('signIn')).length, before + 2, 'signIn calls');
    await page.locator('#signin').click();
    await sleep(400);
    await push({ status: 'ok', lastSync: Date.parse('2026-12-01T09:58:00+01:00') });
    ok(!(await page.locator('#signin').isVisible()), 'gate gone when ok');
  });

  await check('strings for the sign-in gate', async () => {
    eq([S.otherCredentials, S.reopenBrowser], ['Usa un altro file delle credenziali', 'Riapri il browser']);
  });

  await check('min width 380: still fits without page scroll', async () => {
    await page.setViewportSize({ width: 380, height: 600 });
    await page.waitForTimeout(100);
    const s = await page.evaluate(() => ({ h: document.scrollingElement.scrollHeight, w: document.scrollingElement.scrollWidth }));
    ok(s.h <= 600 && s.w <= 380, `page is ${s.w}x${s.h}`);
    const head = await page.locator('.whead').boundingBox();
    ok(head.height < 40, `header wraps (${head.height}px)`);
    for (let i = 0; i < 9; i++) await page.locator('#next').click(); // Settembre 2027: longest title, "Oggi" shown
    eq(await page.locator('#month-title').textContent(), 'Settembre 2027');
    const cut = await page.locator('#month-title').evaluate((el) => el.scrollWidth > el.clientWidth);
    ok(!cut, 'month title truncated at 380px');
  });

  separate('small window: short title, event bars, day list on click, reachable buttons', async () => {
    for (const [width, height] of [[380, 480]]) {
      const ctx3 = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, timezoneId: 'Europe/Rome', locale: 'it-IT' });
      const p3 = await ctx3.newPage();
      await p3.clock.setFixedTime(new Date('2026-12-01T10:00:00+01:00'));
      await p3.addInitScript(installFake, S);
      await p3.goto(`${base}/src/renderer/index.html`);
      await p3.locator('#add').click();
      await p3.locator('.pop').evaluate((n) => Promise.all(n.getAnimations().map((x) => x.finished)));
      const b = await p3.locator('#f-save').boundingBox();
      const scrolled = await p3.evaluate(() => [...document.querySelectorAll('*')].map((n) => n.scrollTop).reduce((x, y) => x + y, 0));
      await p3.screenshot({ path: path.join(OUT, 'form-380x480.png') });
      ok(scrolled === 0 && b.y >= 0 && b.y + b.height <= height, `save button out of sight in the medium window: ${JSON.stringify(b)}`);
      await ctx3.close();
    }
    for (const [width, height] of [[260, 380], [240, 260]]) {
      const ctx2 = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, timezoneId: 'Europe/Rome', locale: 'it-IT' });
      const p2 = await ctx2.newPage();
      p2.on('pageerror', (e) => consoleErrors.push(String(e)));
      await p2.clock.setFixedTime(new Date('2026-12-01T10:00:00+01:00'));
      await p2.addInitScript(installFake, S);
      await p2.goto(`${base}/src/renderer/index.html`);
      await p2.waitForSelector('.c');
      const at = `${width}x${height}`;
      const inside = async (loc, what) => {
        const b = await loc.boundingBox();
        ok(b && b.x >= 0 && b.y >= 0 && b.x + b.width <= width && b.y + b.height <= height, `${what} outside at ${at}: ${JSON.stringify(b)}`);
      };
      eq(await p2.locator('#month-title').textContent(), 'Dic 2026', 'title');
      eq(await p2.locator('#add').textContent(), '+', 'add button');
      eq(await p2.locator('#add').getAttribute('aria-label'), S.newEvent, 'add button name');
      if (height >= 290) {
        eq(await p2.locator('.list .row').count(), 0, 'rows before opening');
        await p2.locator('#upcoming-toggle').click();
        const rows = await p2.locator('.list .row').allTextContents();
        ok(rows.length >= 4, `only ${rows.length} upcoming rows`);
        ok(rows[0].startsWith(S.today) && rows[0].includes('Dentista'), `first row: ${rows[0]}`);
        await inside(p2.locator('.list .row').last(), 'last upcoming row');
      }
      if (height >= 290) await inside(p2.locator('#status'), 'status line');
      await inside(p2.locator('.grid .c').last(), 'last day');
      const bars = p2.locator('.c[data-date="2026-12-15"] .e:visible');
      ok((await bars.count()) >= 1, `no event bars at ${at}`);
      ok((await bars.first().boundingBox()).height <= 6, 'bars are thin');
      await p2.evaluate(() => { document.documentElement.style.background = 'linear-gradient(160deg,#16355f 0%,#2d5f8f 45%,#7fa7c4 100%)'; window.__fake.look({ background: 'clear' }); });
      await p2.screenshot({ path: path.join(OUT, `widget-${at}.png`) });
      if (height >= 290) {
        await p2.locator('#upcoming-toggle').click();
        await p2.screenshot({ path: path.join(OUT, `closed-${at}.png`) });
        await p2.locator('#upcoming-toggle').click();
      }
      await p2.locator('#next').click();
      if (height >= 290) await p2.locator('#upcoming-toggle').click(); // closed again
      const cut = await p2.locator('#month-title').evaluate((n) => n.scrollWidth > n.clientWidth);
      ok(!cut, `title cut at ${at} with "Oggi" shown`);
      await inside(p2.locator('#add'), 'add button');
      await p2.locator('#today').click();
      await p2.locator('.c[data-date="2026-12-15"]').click();
      eq(await p2.locator('.day-list .item').count(), 5, 'day list rows');
      await inside(p2.locator('#l-add'), 'day list add');
      await p2.locator('.pop').getByRole('button', { name: S.close }).click();
      await p2.locator('.c[data-date="2026-12-16"]').click();
      await p2.locator('.pop').evaluate((n) => Promise.all(n.getAnimations().map((x) => x.finished)));
      await inside(p2.locator('.event-form').getByRole('button', { name: S.save }), 'save button');
      const wide = await p2.locator('.pop').evaluate((n) => n.scrollWidth > n.clientWidth);
      ok(!wide, `form scrolls sideways at ${at}`);
      await p2.screenshot({ path: path.join(OUT, `form-${at}.png`) });
      await ctx2.close();
    }
  });

  separate('small calendar: the days take all the height, whatever it is', async () => {
    for (const [width, height, look] of [[240, 260, {}], [240, 300, { theme: 'christmas' }], [240, 368, { theme: 'christmas', side: 'left' }], [260, 300, { theme: 'rings', side: 'top' }], [370, 700, {}]]) {
      const { ctx2, p2 } = await widget(width, height, null, { ...look, background: 'solid' });
      const at = `${width}x${height} ${JSON.stringify(look)}`;
      for (const month of ['five weeks', 'six weeks']) {
        const r = await p2.evaluate(() => {
          const box = (s) => document.querySelector(s).getBoundingClientRect();
          const cells = [...document.querySelectorAll('.grid .c')].map((n) => n.getBoundingClientRect().height);
          return { end: box('.wid').bottom, last: Math.max(...['.grid', '#below', '#status'].map((s) => box(s).bottom)), day: box('.grid .c:last-child').bottom, below: Math.min(...['#below', '#status'].map((s) => box(s)).filter((b) => b.height).map((b) => b.top)), min: Math.min(...cells), max: Math.max(...cells) };
        });
        ok(r.end - r.last >= 4 && r.end - r.last <= 14, `${r.end - r.last}px empty at the end, ${at}, ${month}`);
        ok(r.below - r.day >= -0.5 && r.below - r.day <= 10, `${r.below - r.day}px under the days, ${at}, ${month}`);
        ok(r.min >= 24.5 && r.max - r.min < 1.5, `days not alike: ${r.min}-${r.max}, ${at}, ${month}`);
        await p2.screenshot({ path: path.join(OUT, `piccolo-${width}x${height}-${month.slice(0, 3)}.png`) });
        if (month === 'five weeks') for (let i = 0; i < 5; i++) await p2.locator('#next').click();
      }
      await ctx2.close();
    }
  });

  separate('lowest windows: only the arrow below the days; the open list takes their place', async () => {
    for (const [width, height, theme] of [[240, 260, 'none'], [240, 260, 'christmas'], [460, 380, 'none']]) {
      const ctx2 = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, timezoneId: 'Europe/Rome', locale: 'it-IT' });
      const p2 = await ctx2.newPage();
      p2.setDefaultTimeout(3000);
      p2.on('pageerror', (e) => consoleErrors.push(String(e)));
      await p2.clock.setFixedTime(new Date('2026-12-01T10:00:00+01:00'));
      await p2.addInitScript(installFake, S);
      await p2.goto(`${base}/src/renderer/index.html`);
      await p2.waitForSelector('.c');
      await p2.evaluate((t) => { document.documentElement.style.background = 'linear-gradient(160deg,#16355f 0%,#2d5f8f 45%,#7fa7c4 100%)'; window.__fake.look({ background: 'clear', theme: t }); }, theme);
      const at = `${width}x${height} ${theme}`;
      const toggle = p2.locator('#upcoming-toggle');
      const box = async (loc, what) => {
        const b = await loc.boundingBox();
        ok(b && b.x >= 6 && b.y >= 6 && b.x + b.width <= width - 6 && b.y + b.height <= height - 6, `${what} outside at ${at}: ${JSON.stringify(b)}`);
        return b;
      };
      const arrowBelowDays = async (what) => {
        const day = await box(p2.locator('.grid .c').last(), `last day, ${what}`);
        const arrow = await box(toggle, `arrow, ${what}`);
        ok(arrow.y >= day.y + day.height - 0.5, `arrow over the days at ${at}, ${what}`);
      };
      const pic = (name) => p2.screenshot({ path: path.join(OUT, `minimo-${name}-${width}-${theme}.png`) });

      ok(!(await p2.locator('#status').isVisible()), `update time still shown at ${at}`);
      await arrowBelowDays('December');
      await pic('chiuso');
      await toggle.click();
      ok(!(await p2.locator('.grid').isVisible()) && !(await p2.locator('.dnames').isVisible()), `days still shown at ${at}`);
      ok((await p2.locator('.list .row').count()) >= 5, `too few rows at ${at}`);
      await box(toggle, 'arrow of the open list');
      await box(p2.locator('.list .row').last(), 'last row');
      await pic('aperto');
      await toggle.click();
      await arrowBelowDays('closed again');
      ok(await p2.locator('.c[data-date="2026-12-15"] .e').first().isVisible(), `events gone after closing at ${at}`);

      await toggle.click();
      for (let i = 0; i < 5; i++) await p2.locator('#next').click();
      ok(await p2.locator('.grid').isVisible(), `changing month must show the days at ${at}`);
      eq(await p2.locator('.grid .c').count(), 42, 'May 2027 has six weeks');
      await arrowBelowDays('six weeks');

      await p2.evaluate(() => window.__fake.push({ status: 'offline' }));
      const text = await box(p2.locator('#status'), 'offline message');
      const arrow = await box(toggle, 'arrow beside the message');
      ok(arrow.y < text.y + text.height && arrow.y + arrow.height > text.y, `arrow not on the line of the message at ${at}`);
      await arrowBelowDays('offline');
      await pic('offline');
      await p2.evaluate(() => window.__fake.push({ status: 'auth' }));
      await box(p2.locator('#reauth'), 'sign in again');
      await ctx2.close();
    }
  });

  separate('the list opens on the chosen side; the calendar keeps its size and its layout', async () => {
    const SIDE = { left: 246, right: 246, top: 190, bottom: 190 };
    const cases = [[260, 380, 'none'], [460, 600, 'none'], [240, 260, 'christmas'], [260, 288, 'none'], [460, 400, 'none']]
      .flatMap(([w, h, theme]) => Object.keys(SIDE).filter((s) => (s !== 'bottom' || h < 290 || h === 400) && (s === 'bottom' || ![288, 400].includes(h))).map((s) => [w, h, theme, s]));
    await Promise.all([0, 1, 2].map(async (lane) => {
      for (const [width, height, theme, side] of cases.filter((_, i) => i % 3 === lane)) {
        const at = `${side} ${width}x${height}`;
        const ctx2 = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, timezoneId: 'Europe/Rome', locale: 'it-IT' });
        const p2 = await ctx2.newPage();
        p2.setDefaultTimeout(4000);
        p2.on('pageerror', (e) => consoleErrors.push(String(e)));
        await p2.exposeFunction('__resize', async (room, sign) => {
          const v = p2.viewportSize();
          const key = room.side === 'left' || room.side === 'right' ? 'width' : 'height';
          await p2.setViewportSize({ ...v, [key]: v[key] + sign * room.size });
        });
        await p2.clock.setFixedTime(new Date('2026-12-01T10:00:00+01:00'));
        await p2.addInitScript(installFake, S);
        await p2.goto(`${base}/src/renderer/index.html`);
        await p2.waitForSelector('.c');
        await p2.evaluate(([room, t]) => {
          document.documentElement.style.background = 'linear-gradient(160deg,#16355f 0%,#2d5f8f 45%,#7fa7c4 100%)';
          window.__fake.room = room;
          window.__fake.look({ background: 'clear', theme: t, side: room.side });
        }, [{ side, size: SIDE[side] }, theme]);
        const look = () => p2.evaluate(() => {
          const r = document.querySelector('.wid').getBoundingClientRect();
          return { w: r.width, h: r.height, cls: document.documentElement.className, title: document.querySelector('#month-title').textContent, last: document.querySelector('.grid .c:last-child').getBoundingClientRect().bottom - r.top };
        });
        const before = await look();
        await p2.locator('#upcoming-toggle').click();
        await p2.waitForSelector('#out .row');
        const after = await look();
        eq(after, before, `calendar with the list open, ${at}`);
        const text = await p2.evaluate(() => [...document.querySelectorAll('#out .row .tx')].map((n) => Math.round(n.getBoundingClientRect().x)));
        eq(new Set(text).size, 1, `rows not aligned, ${at}: ${text}`);
        ok(await p2.locator('.grid').isVisible(), `days hidden, ${at}`);
        const v = p2.viewportSize();
        const w = await p2.locator('.wid').boundingBox();
        const o = await p2.locator('#out').boundingBox();
        ok(o.x >= 6 && o.y >= 6 && o.x + o.width <= v.width - 5.5 && o.y + o.height <= v.height - 5.5, `list outside the window, ${at}: ${JSON.stringify(o)}`);
        ok({ left: o.x + o.width <= w.x, right: o.x >= w.x + w.width, top: o.y + o.height <= w.y, bottom: o.y >= w.y + w.height }[side], `list over the calendar, ${at}: ${JSON.stringify([o, w])}`);
        ok((await p2.locator('#out .row').count()) >= 6, `few rows, ${at}`);
        if (side === 'bottom') {
          const arrow = await p2.locator('#upcoming-toggle').boundingBox();
          const gap = o.y - arrow.y - arrow.height;
          ok(gap >= 0 && gap <= 14, `${gap}px between the arrow and the list, ${at}`);
        }
        const lastRow = await p2.locator('#out .row').last().boundingBox();
        ok(lastRow.y + lastRow.height <= o.y + o.height, `last row cut, ${at}`);
        await p2.screenshot({ path: path.join(OUT, `lato-${side}-${width}x${height}.png`) });
        await p2.locator('#out .row').first().click();
        const pop = await p2.locator('.pop').boundingBox();
        await p2.locator('.pop').evaluate((n) => Promise.all(n.getAnimations().map((x) => x.finished)));
        const onTop = await p2.evaluate(() => { const r = document.querySelector('.pop').getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.bottom - 4)?.closest('.pop'); });
        ok(onTop, `list over the card, ${at}`);
        if (side === 'bottom') ok(pop.y >= 6 && pop.y + pop.height <= v.height - 6, `card outside the window, ${at}`);
        else ok(pop.x >= w.x - 0.5 && pop.x + pop.width <= w.x + w.width + 0.5 && pop.y >= w.y - 0.5 && pop.y + pop.height <= w.y + w.height + 0.5, `card outside the calendar, ${at}: ${JSON.stringify(pop)}`);
        await p2.keyboard.press('Escape');
        if (side === 'bottom') {
          for (let i = 0; i < 5; i++) await p2.locator('#next').click(); // May 2027: six weeks
          await p2.waitForTimeout(60);
          const g = await p2.evaluate(() => {
            const at2 = (sel) => document.querySelector(sel).getBoundingClientRect();
            const rows = document.querySelectorAll('#out .row');
            return { gap: at2('#out').top - at2('.toggle').bottom, arrow: at2('.toggle').top - at2('.grid .c:last-child').bottom, cut: rows[rows.length - 1].getBoundingClientRect().bottom - at2('#out').bottom, end: innerHeight - at2('#out').bottom };
          });
          ok(g.gap >= 0 && g.gap <= 14 && g.arrow >= -0.5 && g.cut <= 0 && g.end >= 5.5, `six weeks, ${at}: ${JSON.stringify(g)}`);
          await p2.locator('#today').click();
        }
        await p2.locator('#upcoming-toggle').click();
        await p2.waitForFunction(() => !('out' in document.documentElement.dataset));
        ok(await p2.locator('#out').isHidden(), `list still there, ${at}`);
        eq([p2.viewportSize(), await look()], [{ width, height }, before], `closed, ${at}`);
        await ctx2.close();
      }
    }));
  });

  separate('to-do list: shown with the events, added, edited, ticked, put back, deleted', async () => {
    const items = [
      { id: 'a', listId: 'L', title: 'Pagare la bolletta', due: '2026-11-28', note: 'codice 5' },
      { id: 'b', listId: 'L', title: 'Chiamare il commercialista', due: '2026-12-01', note: '' },
      { id: 'c', listId: 'L', title: 'Comprare i regali di Natale per tutta la famiglia', due: '2026-12-20', note: '' },
      ...[...Array(9)].map((_, i) => ({ id: `m${i}`, listId: 'L', title: `Altra cosa ${i + 1}`, due: '', note: '' })),
    ];
    const cases = [[260, 380, { side: 'bottom', size: 290 }], [240, 260, { side: 'right', size: 246 }], [460, 600, { side: 'bottom', size: 290 }], [380, 480, null], [260, 380, null]];
    await Promise.all(cases.map(async ([width, height, room], n) => {
      const at = `${width}x${height} ${room?.side || 'inside'}`;
      const ctx2 = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, timezoneId: 'Europe/Rome', locale: 'it-IT' });
      const p2 = await ctx2.newPage();
      p2.setDefaultTimeout(5000);
      p2.on('pageerror', (e) => consoleErrors.push(String(e)));
      await p2.exposeFunction('__resize', async (r, sign) => {
        const v = p2.viewportSize();
        const key = r.side === 'left' || r.side === 'right' ? 'width' : 'height';
        await p2.setViewportSize({ ...v, [key]: v[key] + sign * r.size });
      });
      await p2.clock.setFixedTime(new Date('2026-12-01T10:00:00+01:00'));
      await p2.addInitScript(installFake, S);
      await p2.goto(`${base}/src/renderer/index.html`);
      await p2.waitForSelector('.c');
      eq(await p2.locator('.task, .tasks-head').count(), 0, 'nothing about tasks when off');
      await p2.evaluate(([r, t]) => {
        document.documentElement.style.background = 'linear-gradient(160deg,#16355f 0%,#2d5f8f 45%,#7fa7c4 100%)';
        window.__fake.room = r;
        window.__fake.look({ background: 'clear', theme: 'none', side: r?.side || 'bottom' });
        window.__fake.push({ tasks: { items: t, error: '' } });
      }, [room, items]);
      const boxSel = room ? '#out' : '#upcoming';
      const task = (text) => p2.locator(`${boxSel} .task`, { hasText: text });
      const calls = (name) => p2.evaluate((x) => window.__fake.callsOf(x), name);
      const pushItems = (t) => p2.evaluate((x) => window.__fake.push({ tasks: { items: x, error: '' } }), t);
      await p2.locator('#upcoming-toggle').click();
      await p2.waitForSelector(`${boxSel} .task`);
      const seen = await p2.evaluate((sel) => {
        const b = document.querySelector(sel);
        const r = b.getBoundingClientRect();
        const last = [...b.querySelectorAll('.task')].pop().getBoundingClientRect();
        return { rows: b.querySelectorAll('.row').length, tasks: b.querySelectorAll('.task').length, cut: last.bottom - r.bottom, end: innerHeight - r.bottom, right: innerWidth - r.right, text: b.querySelector('.tasks-title').textContent };
      }, boxSel);
      ok(seen.cut <= 0 && seen.end >= 0 && seen.right >= 0, `cut, ${at}: ${JSON.stringify(seen)}`);
      ok(seen.rows >= 1 && seen.tasks >= (room ? 4 : 1), `too few, ${at}: ${JSON.stringify(seen)}`);
      eq(seen.text, 'Da fare (12)', 'count');
      ok((await task('bolletta').locator('.due').getAttribute('class')).includes('late'), 'late in red');
      await p2.screenshot({ path: path.join(OUT, `dafare-${width}-${room?.side || 'dentro'}.png`) });
      if (n > 2) { await ctx2.close(); return; }
      eq(await task('commercialista').locator('.due').textContent(), S.today, 'due today');

      await task('bolletta').getByRole('checkbox').click();
      eq(await task('bolletta').getByRole('checkbox').getAttribute('aria-checked'), 'true', 'ticked at once');
      await pushItems(items.slice(1));
      ok((await p2.locator(`${boxSel} .task`).first().getAttribute('class')).includes('done'), 'stays in place, crossed out');
      await p2.screenshot({ path: path.join(OUT, `dafare-fatta-${width}.png`) });
      await task('bolletta').getByRole('checkbox').click();
      eq(await task('bolletta').getByRole('checkbox').getAttribute('aria-checked'), 'false', 'put back');
      await pushItems(items);
      eq(await task('bolletta').count(), 1, 'only once');
      eq((await calls('setTaskDone')).map((c) => [c.args[0].id, c.args[1]]), [['a', true], ['a', false]], 'calls');

      await p2.evaluate((e) => { (window.__fake.results.setTaskDone ||= []).push({ ok: false, error: e }); }, S.needInternet);
      await task('commercialista').getByRole('checkbox').click();
      await p2.waitForFunction((e) => document.querySelector('#status').textContent === e, S.needInternet);
      eq(await task('commercialista').getByRole('checkbox').getAttribute('aria-checked'), 'false', 'put back after an error');

      // Written in the list itself, one after the other.
      await p2.locator('#task-add').click();
      const line = p2.locator(`${boxSel} #task-line`);
      ok(await line.evaluate((e) => e === document.activeElement) && !(await p2.locator('.pop').count()), 'ready to write, no window');
      await p2.keyboard.type('Comprare');
      await pushItems(items); // a round of Google meanwhile
      await p2.keyboard.type(' il pane');
      await p2.screenshot({ path: path.join(OUT, `dafare-scritta-${width}.png`) });
      await p2.keyboard.press('Enter');
      eq([await line.inputValue(), (await calls('addTask')).map((c) => c.args[0])], ['', [{ title: 'Comprare il pane', due: '', note: '' }]], 'added');
      await p2.evaluate((e) => { (window.__fake.results.addTask ||= []).push({ ok: false, error: e }); }, S.needInternet);
      await p2.keyboard.type('Uova');
      await p2.keyboard.press('Enter');
      await p2.waitForFunction(() => document.querySelector('#task-line').value === 'Uova'); // not lost
      await p2.locator('#month-title').click(); // elsewhere: added too
      await p2.waitForFunction(() => !document.querySelector('#task-line'));
      eq((await calls('addTask')).length, 3, 'added when leaving the line');
      await p2.locator('#task-add').click();
      await p2.keyboard.type('Niente');
      await p2.keyboard.press('Escape');
      await p2.waitForFunction(() => !document.querySelector('#task-line'));
      eq((await calls('addTask')).length, 3, 'Esc: not added');

      // With a date and a note: from the card with all of them.
      await p2.locator('.tasks-title').click();
      await p2.locator('#t-add').click();
      await p2.locator('#t-save').click();
      eq(await p2.locator('.pop .err').textContent(), S.tasks.errTitle, 'empty');
      await p2.locator('#t-title').fill('Prenotare il treno');
      await p2.locator('#t-due').fill('2026-12-05');
      await p2.waitForTimeout(150);
      await p2.screenshot({ path: path.join(OUT, `dafare-nuova-${width}.png`) });
      await p2.locator('#t-title').press('Enter');
      await p2.waitForSelector('#t-title', { state: 'detached' });
      await p2.keyboard.press('Escape');
      await p2.waitForSelector('#overlay', { state: 'hidden' });
      eq((await calls('addTask'))[3].args[0], { title: 'Prenotare il treno', due: '2026-12-05', note: '' }, 'added');

      await task('bolletta').locator('.what').click();
      eq([await p2.locator('#t-due').inputValue(), await p2.locator('#t-note').inputValue()], ['2026-11-28', 'codice 5'], 'edit form');
      await p2.locator('#t-due').fill('');
      await p2.locator('#t-save').click();
      await p2.waitForSelector('#overlay', { state: 'hidden' });
      eq((await calls('updateTask'))[0].args.map((x) => x.due), ['2026-11-28', ''], 'edited');
      await task('bolletta').locator('.what').click();
      await p2.locator('#t-delete').click();
      eq(await p2.locator('.confirm p').textContent(), S.tasks.confirmDelete, 'asks');
      await p2.locator('#c-yes').click();
      await p2.waitForSelector('#overlay', { state: 'hidden' });
      eq((await calls('removeTask')).length, 1, 'deleted');

      await p2.locator('.tasks-title').click();
      eq(await p2.locator('.pop .task').count(), 12, 'all of them in the card');
      const last = p2.locator('.pop .task').last();
      await last.scrollIntoViewIfNeeded();
      await last.getByRole('checkbox').click();
      eq(await last.getByRole('checkbox').getAttribute('aria-checked'), 'true', 'ticked in the card');
      await p2.keyboard.press('Escape');
      await ctx2.close();
    }));
  });

  separate('to-do list: the two steps to turn it on, and what is missing', async () => {
    for (const [width, height] of [[240, 260], [460, 600]]) {
      const ctx2 = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, timezoneId: 'Europe/Rome', locale: 'it-IT' });
      const p2 = await ctx2.newPage();
      p2.setDefaultTimeout(3000);
      p2.on('pageerror', (e) => consoleErrors.push(String(e)));
      await p2.clock.setFixedTime(new Date('2026-12-01T10:00:00+01:00'));
      await p2.addInitScript(installFake, S);
      await p2.goto(`${base}/src/renderer/index.html`);
      await p2.waitForSelector('.c');
      const calls = (name) => p2.evaluate((x) => window.__fake.callsOf(x).length, name);
      await p2.evaluate(() => window.__fake.askTasks());
      eq(await p2.locator('.steps h2').textContent(), S.tasks.turnOn, 'title');
      await p2.waitForTimeout(150);
      await p2.screenshot({ path: path.join(OUT, `dafare-attiva-${width}.png`) });
      const b = await p2.locator('.pop').boundingBox();
      ok(b.x >= 6 && b.y >= 6 && b.x + b.width <= width - 6 && b.y + b.height <= height - 6, `card ${JSON.stringify(b)}`);
      const [step2, close] = [await p2.locator('#t-signin').boundingBox(), await p2.locator('#t-close').boundingBox()];
      ok(step2.y + step2.height <= close.y, `second step out of sight at ${width}: ${JSON.stringify([step2, close])}`);
      await p2.locator('#t-page').click();
      eq(await calls('openTasksPage'), 1, 'page opened');
      await p2.evaluate((e) => { window.__fake.results.signInForTasks = [{ ok: false, error: e }]; }, S.tasks.apiDisabled);
      await p2.locator('#t-signin').click();
      await p2.waitForFunction((e) => document.querySelector('.steps .err')?.textContent === e, S.tasks.apiDisabled);
      await p2.evaluate(() => window.__fake.push({ tasks: { items: [], error: 'forbidden' } }));
      ok(await p2.locator('.steps').isVisible(), 'stays while Google Tasks is off');
      await p2.evaluate(() => window.__fake.push({ tasks: { items: [], error: '' } }));
      ok(!(await p2.locator('.steps').isVisible()), 'closes when it works');
      await p2.locator('#upcoming-toggle').click();
      eq(await p2.locator('.list .empty').textContent(), S.tasks.none, 'nothing to do');
      await p2.evaluate(() => window.__fake.push({ tasks: { items: [], error: 'forbidden' } }));
      await p2.locator('.list .link').click();
      eq(await p2.locator('.steps .err').textContent(), S.tasks.apiDisabled, 'told again');
      await ctx2.close();
    }
  });

  const TODO = [...Array(12)].map((_, i) => ({ id: `m${i}`, listId: 'L', title: `Cosa ${i + 1}`, due: i ? '' : '2026-12-01', note: '' }));
  /** A widget of that size on a blue desktop, whose window grows as asked. */
  const widget = async (width, height, plan, look, page = 'index.html', ready = '.c', postit = null) => {
    const ctx2 = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, timezoneId: 'Europe/Rome', locale: 'it-IT' });
    const p2 = await ctx2.newPage();
    p2.setDefaultTimeout(4000);
    p2.on('pageerror', (e) => consoleErrors.push(String(e)));
    await p2.exposeFunction('__resize', async (r, sign) => {
      const v = p2.viewportSize();
      const key = r.side === 'left' || r.side === 'right' ? 'width' : 'height';
      await p2.setViewportSize({ ...v, [key]: v[key] + sign * r.size });
    });
    await p2.clock.setFixedTime(new Date('2026-12-01T10:00:00+01:00'));
    await p2.addInitScript(installFake, S);
    await p2.addInitScript((x) => { window.__fake.postit = x; window.__fake.people = x?.people; }, postit);
    await p2.goto(`${base}/src/renderer/${page}`);
    await p2.waitForSelector(ready, { state: 'attached' });
    const setLook = (l) => p2.evaluate((x) => window.__fake.look({ background: 'clear', theme: 'none', side: 'bottom', ...x }), l);
    const push = (t) => p2.evaluate((x) => window.__fake.push({ tasks: x }), t);
    await p2.evaluate((x) => { document.documentElement.style.background = 'linear-gradient(160deg,#16355f 0%,#2d5f8f 45%,#7fa7c4 100%)'; window.__fake.plan = x; }, plan);
    await setLook(look);
    return { ctx2, p2, setLook, push };
  };

  separate('the arrow opens only the to-do list, if chosen', async () => {
    for (const [width, height, room] of [[260, 380, { side: 'bottom', size: 290 }], [240, 260, { side: 'right', size: 246 }], [460, 600, null], [260, 380, null]]) {
      const at = `${width}x${height} ${room?.side || 'inside'}`;
      const { ctx2, p2, setLook, push } = await widget(width, height, { events: null, tasks: room }, { arrow: 'tasks', tasksSide: room?.side || 'same' });
      eq(await p2.locator('#upcoming-toggle').getAttribute('aria-label'), S.showUpcoming, `${at}: to-do list off, appointments as always`);
      await push({ items: TODO, error: '' });
      eq(await p2.locator('#upcoming-toggle').getAttribute('aria-label'), S.tasks.show, `${at}: arrow name`);
      eq([await p2.locator('#upcoming-toggle').getAttribute('data-side'), await p2.locator('#todo-toggle').isVisible()], [room?.side || 'bottom', false], `${at}: one arrow, to that side`);
      const box = p2.locator(room ? '#todo' : '#upcoming');
      await p2.locator('#upcoming-toggle').click();
      await box.locator('.task').first().waitFor();
      eq([await p2.locator('.row').count(), await p2.getByText(S.noUpcoming).count()], [0, 0], `${at}: no appointments`);
      const n = await box.locator('.task').count();
      ok(n >= (room ? 6 : 4), `${at}: only ${n} tasks`);
      const [b, last] = [await box.boundingBox(), await box.locator('.task').last().boundingBox()];
      ok(last.y + last.height <= b.y + b.height + 0.5, `${at}: cut ${JSON.stringify([b, last])}`);
      await p2.screenshot({ path: path.join(OUT, `solo-dafare-${width}-${room?.side || 'dentro'}.png`) });
      await push({ items: [], error: 'forbidden' });
      ok(await box.locator('.link').isVisible(), `${at}: what is missing`);
      await setLook({ arrow: 'all' });
      await p2.waitForFunction(() => document.querySelector('#upcoming-toggle').getAttribute('aria-expanded') === 'false');
      eq(await p2.evaluate(() => [innerWidth, innerHeight]), [width, height], `${at}: closed after a new choice`);
      await ctx2.close();
    }
  });

  separate('every list has its arrow on its own edge, all alike', async () => {
    const room = (side) => ({ side, size: side === 'left' || side === 'right' ? 246 : 190 });
    const cases = [[260, 380, 'bottom', 'left', 'none'], [460, 600, 'bottom', 'left', 'none'], [240, 260, 'bottom', 'left', 'christmas'], [460, 380, 'bottom', 'right', 'none'], [240, 260, 'left', 'right', 'none'], [260, 380, 'left', 'bottom', 'none'], [380, 480, 'left', 'same', 'christmas'],
      [260, 380, 'top', 'left', 'none'], [460, 600, 'left', 'top', 'none'], [240, 260, 'top', 'bottom', 'christmas'], [460, 380, 'bottom', 'top', 'christmas'], [240, 260, 'top', 'right', 'none'], [380, 480, 'top', 'same', 'none']];
    await Promise.all(cases.map(async ([width, height, events, tasks, theme]) => {
      const at = `${width}x${height} ${events}+${tasks} ${theme}`;
      const own = tasks === 'same' ? events : tasks;
      const { ctx2, p2, push } = await widget(width, height, { events: room(events), tasks: room(own) }, { side: events, tasksSide: tasks, theme });
      await push({ items: TODO, error: '' });
      const see = () => p2.evaluate(() => {
        const box = (n) => { const { left, top, right, bottom } = n.getBoundingClientRect(); return { left, top, right, bottom }; };
        const [nav, title] = [document.querySelector('.nav'), document.querySelector('#month-title')].map(box);
        const arrows = [...document.querySelectorAll('.toggle')].filter((n) => !n.hidden).map((n) => {
          const s = getComputedStyle(n);
          const c = box(n);
          return { side: n.dataset.side, ...c, look: [s.color, s.backgroundColor, getComputedStyle(n, '::before').width], onTop: document.elementFromPoint((c.left + c.right) / 2, (c.top + c.bottom) / 2) === n };
        });
        return { wid: box(document.querySelector('.wid')), days: box(document.querySelector('.grid')), last: box(document.querySelector('.grid .c:last-child')), title, arrows, header: nav.left - title.right, status: box(document.querySelector('#status')) };
      });
      const check2 = (r, what) => {
        const info = `${what}, ${at}: ${JSON.stringify(r)}`;
        for (const a of r.arrows) {
          ok(a.onTop && a.left >= r.wid.left && a.right <= r.wid.right && a.bottom <= r.wid.bottom, `cannot be clicked, ${info}`);
          if (a.side === 'left') ok(a.right <= r.days.left && a.left - r.wid.left <= 4, `not on the left edge, ${info}`);
          else if (a.side === 'right') ok(a.left >= r.days.right && r.wid.right - a.right <= 4, `not on the right edge, ${info}`);
          else if (a.side === 'top') ok(a.bottom <= r.title.top + 1 && a.top - r.wid.top <= (theme === 'christmas' ? 18 : 4) && a.right - a.left > 100, `not on the top edge, ${info}`);
          else ok(a.top >= r.days.bottom - 0.5 && a.right - a.left >= (what === 'with a message' ? 28 : 100), `not under the days, ${info}`);
          if (a.side === 'left' || a.side === 'right') ok(Math.abs(a.top - r.days.top) <= 1 && Math.abs(a.bottom - r.days.bottom) <= 1, `not as tall as the days, ${info}`);
          eq(a.look, r.arrows[0].look, `another look, ${info}`);
        }
        ok(r.header >= 0, `header, ${info}`);
        ok(r.last.bottom <= r.wid.bottom - 4 && r.last.bottom <= r.days.bottom + 0.5, `days cut, ${info}`);
      };
      await p2.mouse.move(1, 1);
      const closed = await see();
      eq(closed.arrows.map((a) => a.side).sort(), tasks === 'same' ? [events] : [events, tasks].sort(), `one for each list, ${at}`);
      check2(closed, 'closed');
      await p2.screenshot({ path: path.join(OUT, `bordo-${width}-${events}-${tasks}.png`) });
      const toggles = p2.locator('.toggle:not([hidden])');
      for (let i = 0; i < closed.arrows.length; i++) await toggles.nth(i).click();
      await p2.waitForSelector('.row');
      await p2.waitForSelector('.task');
      await p2.mouse.move(1, 1);
      check2(await see(), 'open');
      await p2.screenshot({ path: path.join(OUT, `bordo-${width}-${events}-${tasks}-aperto.png`) });
      for (let i = 0; i < closed.arrows.length; i++) await toggles.nth(i).click();
      await p2.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h && !document.documentElement.dataset.out, [width, height]);
      await p2.mouse.move(1, 1);
      await p2.evaluate(() => window.__fake.push({ status: 'offline' }));
      const message = await see();
      check2(message, 'with a message');
      ok(message.status.bottom <= message.wid.bottom && message.status.top >= message.days.bottom - 0.5, `message, ${at}: ${JSON.stringify(message)}`);
      // The to-do list off: its arrow goes, and the days take the place back.
      await p2.evaluate(() => window.__fake.push({ status: 'ok', tasks: null }));
      eq((await see()).arrows.map((a) => a.side), [events], `to-do list off, ${at}`);
      check2(await see(), 'to-do list off');
      await ctx2.close();
    }));
  });

  separate('no room above: the list opens below and the calendar stays whole', async () => {
    for (const [width, height] of [[240, 260], [460, 380], [460, 600]]) {
      const { ctx2, p2 } = await widget(width, height, { events: { side: 'bottom', size: 190 }, tasks: null }, { side: 'top' });
      const calendar = () => p2.evaluate(() => ['.wid', '.grid'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().height)));
      const before = await calendar();
      await p2.locator('#upcoming-toggle').click();
      await p2.waitForSelector('#out .row');
      const [wid, days] = await calendar();
      const r = await p2.evaluate(() => [document.querySelector('#out').getBoundingClientRect().top, document.querySelector('.grid').getBoundingClientRect().bottom]);
      ok(days === before[1] && wid <= before[0] && r[0] >= r[1], `${width}x${height}: ${JSON.stringify([before, wid, days, r])}`);
      await ctx2.close();
    }
  });

  separate('the note beside the calendar: as large as it is dragged, and back', async () => {
    const sides = [['left', 260, 380, 246, 330], ['right', 460, 600, 246, 500], ['top', 380, 480, 290, 420], ['bottom', 260, 380, 290, 420]];
    await Promise.all(sides.flatMap((c) => ['none', 'christmas'].map((theme) => [...c, theme])).map(async ([side, width, height, size, longest, theme]) => {
      const beside = side === 'left' || side === 'right';
      const at = `${side} ${width}x${height} ${theme}`;
      const { ctx2, p2, push } = await widget(width, height, { events: null, tasks: { side, size } }, { side: side === 'bottom' ? 'right' : 'bottom', tasksSide: side, theme });
      await p2.evaluate((x) => { window.__fake.longest = x; }, longest);
      await push({ items: [...TODO, ...TODO.map((t) => ({ ...t, id: `n${t.id}` })), ...TODO.map((t) => ({ ...t, id: `o${t.id}` }))], error: '' });
      const see = () => p2.evaluate(() => {
        const box = (n) => { const { left, top, right, bottom } = n.getBoundingClientRect(); return { left, top, right, bottom, width: right - left, height: bottom - top }; };
        const last = [...document.querySelectorAll('#todo .task')].at(-1);
        return { note: box(document.querySelector('#todo')), last: last && box(last), wid: box(document.querySelector('#widget')), n: document.querySelectorAll('#todo .task').length, view: { width: innerWidth, height: innerHeight } };
      });
      const closed = await see();
      await p2.locator('#todo-toggle').click();
      await p2.waitForSelector('#todo .task');
      const before = await see();
      const picture = (name) => p2.screenshot({ path: path.join(OUT, `misura-${side}-${theme}-${name}.png`) });
      const whole = (r, when) => {
        ok(r.last.bottom <= r.note.bottom - 4 && r.note.top >= 5.5 && r.note.left >= 5.5 && r.note.right <= r.view.width - 5.5 && r.note.bottom <= r.view.height - 5.5, `cut ${when}, ${at}: ${JSON.stringify(r)}`);
        ok(Math.abs(r.wid.width - before.wid.width) < 1 && Math.abs(r.wid.height - before.wid.height) < 1, `the calendar changed ${when}, ${at}: ${JSON.stringify([before.wid, r.wid])}`);
        const gap = { left: r.wid.left - r.note.right, right: r.note.left - r.wid.right, top: r.wid.top - r.note.bottom, bottom: r.note.top - r.wid.bottom }[side];
        ok(gap >= 0 && gap <= 13, `far from the calendar ${when}, ${at}: ${gap}`);
      };
      whole(before, 'as always');
      await p2.locator('#todo').hover();
      await picture('solita');
      const drag = async (grip, dx, dy, when) => {
        const g = await p2.locator(`#todo > .grip.${grip}`).boundingBox();
        const from = { x: g.x + g.width / 2, y: g.y + g.height / 2 };
        await p2.mouse.move(from.x, from.y);
        await p2.mouse.down();
        for (const k of [0.3, 0.6, 1]) { await p2.mouse.move(from.x + dx * k, from.y + dy * k); await p2.waitForTimeout(60); }
        await p2.waitForTimeout(150);
        const during = await see();
        if (when) whole(during, `while ${when}`);
        await p2.mouse.up();
        await p2.waitForFunction(() => !document.querySelector('.sizing'));
        await p2.waitForTimeout(80);
        const r = await see();
        whole(r, when);
        ok(Math.abs(r.note.width - during.note.width) < 1.5 && Math.abs(r.note.height - during.note.height) < 1.5, `jumps at the end of ${when}, ${at}: ${JSON.stringify([during.note, r.note])}`);
        return r;
      };
      const out = { left: [-60, 0], right: [60, 0], top: [0, -60], bottom: [0, 60] }[side];
      const along = beside ? 'width' : 'height';
      const larger = await drag('side', ...out, 'larger');
      ok(Math.abs(larger.note[along] - before.note[along] - 60) < 2, `not larger, ${at}: ${before.note[along]} then ${larger.note[along]}`);
      if (!beside) ok(larger.n > before.n, `the same rows, ${at}: ${before.n} then ${larger.n}`);
      await picture('grande');
      const smaller = beside ? await drag('corner', -out[0] * 1.5, 150 - larger.note.height, 'smaller') : await drag('side', 0, -out[1] * 2, 'smaller');
      ok(smaller.note[along] < before.note[along] - 20 && smaller.n < larger.n && smaller.n > 0, `not smaller, ${at}: ${JSON.stringify([larger, smaller])}`);
      if (beside) ok(Math.abs(smaller.note.height - 150) < 2, `height, ${at}: ${smaller.note.height}`);
      await picture('piccolo');
      if (beside) {
        const longer = await drag('end', 0, 40, 'longer');
        ok(longer.note.height > smaller.note.height + 38, `not longer, ${at}`);
        eq((await p2.evaluate(() => window.__fake.callsOf('sizeNote'))).at(-1).args, [{ tall: Math.round(longer.note.height) }], `only the height, ${at}`);
      }
      const far = await drag('side', out[0] * 20, out[1] * 20, null);
      ok(Math.abs(far.view[along] - closed.view[along] - longest) <= 1, `past the end of the screen, ${at}: ${JSON.stringify(far)}`);

      await p2.locator('#todo > .grip.side').dblclick();
      await p2.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [before.view.width, before.view.height]).catch(() => {}); // said below
      await p2.waitForTimeout(80);
      const usual = await see();
      ok(['width', 'height'].every((k) => Math.abs(usual.note[k] - before.note[k]) < 1) && usual.n === before.n, `not the usual size, ${at}: ${JSON.stringify([before, usual])}`);
      eq((await p2.evaluate(() => window.__fake.callsOf('sizeNote'))).at(-1).args, [null], `back, ${at}`);
      await p2.locator('#todo-toggle').click();
      await p2.waitForSelector('#todo', { state: 'hidden' });
      await p2.waitForTimeout(100);
      eq((await see()).view, closed.view, `closed, ${at}`);
      await ctx2.close();
    }));
  });

  separate('the window changes and its answer comes late, or never: the calendar keeps its size', async () => {
    await Promise.all([1_500, 60_000].map(async (lateBy) => {
      const { ctx2, p2, push } = await widget(460, 600, { events: null, tasks: { side: 'right', size: 246 } }, { tasksSide: 'right' });
      p2.setDefaultTimeout(8000);
      await p2.evaluate((x) => { window.__fake.longest = 400; window.__fake.lateBy = x; }, lateBy);
      await push({ items: TODO, error: '' });
      const calendar = () => p2.evaluate(() => document.querySelector('#widget').getBoundingClientRect().width);
      const before = await calendar();
      await p2.locator('#todo-toggle').click();
      await p2.waitForSelector('#todo .task');
      const g = await p2.locator('#todo > .grip.side').boundingBox();
      await p2.mouse.move(g.x + 4, g.y + 200);
      await p2.mouse.down();
      await p2.mouse.move(g.x + 44, g.y + 200);
      await p2.waitForSelector('.sizing');
      eq(await calendar(), before, `while it changes, ${lateBy}`);
      await p2.mouse.up();
      await p2.waitForSelector('.sizing', { state: 'detached' });
      eq(await calendar(), before, `changed, ${lateBy}`);
      await p2.locator('#todo-toggle').click();
      await p2.waitForSelector('#todo', { state: 'hidden' });
      await p2.waitForTimeout(100);
      eq([await calendar(), p2.viewportSize().width], [before, 460], `closed, ${lateBy}`);
      await ctx2.close();
    }));
  });

  separate('to-do list as a sticky note on a side of its own; the calendar stays still', async () => {
    const room = (side) => ({ side, size: side === 'left' || side === 'right' ? 246 : 190 });
    const cases = [[260, 380, 'left', 'right'], [380, 480, 'top', 'bottom'], [460, 600, null, 'right'], [260, 380, 'right', 'top'], [240, 260, 'bottom', 'left']];
    await Promise.all(cases.map(async ([width, height, events, tasks], n) => {
      const at = `${width}x${height} ${events}+${tasks}`;
      const note = ['yellow', 'pink', 'blue', 'green', 'orange'][n];
      const { ctx2, p2, setLook, push } = await widget(width, height, { events: events && room(events), tasks: room(tasks) }, { side: events || 'bottom', tasksSide: tasks, note });
      await push({ items: TODO, error: '' });
      eq([await p2.locator('#todo-toggle').getAttribute('data-side'), await p2.locator('#todo-toggle').getAttribute('aria-label')], [tasks, S.tasks.show], `${at}: its own arrow`);
      const calendar = async () => { const b = await p2.locator('.wid').boundingBox(); return [b.width, (await p2.locator('.grid').boundingBox()).height]; };
      await p2.locator('#todo-toggle').click();
      await p2.waitForSelector('#todo .task');
      eq(await p2.locator('.row').count(), 0, `${at}: only the note`);
      await p2.screenshot({ path: path.join(OUT, `foglietto-solo-${width}-${tasks}.png`) });
      const alone = await calendar();
      await p2.locator('#upcoming-toggle').click();
      await p2.waitForSelector('.row');
      if (events) eq(await calendar(), alone, `${at}: same calendar with both`);
      const r = await p2.evaluate(() => {
        const box = (s) => { const { left, top, right, bottom } = document.querySelector(s).getBoundingClientRect(); return { left, top, right, bottom }; };
        const last = (s) => [...document.querySelectorAll(s)].pop().getBoundingClientRect().bottom;
        const shown = document.querySelector('#out').hidden ? '#upcoming' : '#out';
        return { wid: box('.wid'), events: box(shown), todo: box('#todo'), lastRow: last(`${shown} .row`), lastTask: last('#todo .task'), window: [innerWidth, innerHeight], shown, tasks: document.querySelectorAll('.task').length, rows: document.querySelectorAll('.row').length, paper: getComputedStyle(document.documentElement).getPropertyValue('--paper') };
      });
      await p2.screenshot({ path: path.join(OUT, `foglietto-${width}-${events}-${tasks}.png`) });
      const info = `${at}: ${JSON.stringify(r)}`;
      const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
      ok(apart(r.wid, r.todo), `over the calendar, ${info}`);
      ok(!events || (apart(r.events, r.todo) && apart(r.events, r.wid)), `one over the other, ${info}`);
      ok(r.shown === (events ? '#out' : '#upcoming') && r.rows >= 3 && r.tasks >= 5, `too few, ${info}`);
      ok(r.lastRow <= r.events.bottom + 0.5 && r.lastTask <= r.todo.bottom + 0.5, `cut, ${info}`);
      for (const b of [r.events, r.todo]) ok(b.left >= 0 && b.top >= 0 && b.right <= r.window[0] && b.bottom <= r.window[1], `out of the window, ${info}`);
      const has = (s) => events === s || tasks === s;
      eq([r.wid.left, r.wid.top, Math.round(r.wid.right - r.wid.left)], [6 + (has('left') ? 246 : 0), 6 + (has('top') ? 190 : 0), width - 12], `calendar moved, ${info}`);
      ok(/^#/.test(r.paper), `no colour, ${info}`);

      await p2.locator('#todo .task .what').first().click();
      const pop = await p2.locator('.pop').boundingBox();
      ok(pop.x >= 0 && pop.y >= 0 && pop.x + pop.width <= r.window[0] && pop.y + pop.height <= r.window[1], `form out of the window, ${at}: ${JSON.stringify(pop)}`);
      ok(await p2.locator('#t-save').isVisible(), `save, ${at}`);
      await p2.locator('#t-cancel').click();
      await setLook({ side: events || 'bottom', tasksSide: tasks, note: 'none' });
      ok(await p2.locator('#todo .task').first().isVisible(), `${at}: a new colour does not close it`);
      await p2.screenshot({ path: path.join(OUT, `foglietto-${width}-${events}-${tasks}-senza.png`) });
      await p2.locator('#todo-toggle').click();
      await p2.waitForFunction((side) => document.querySelector('#todo').hidden && !(document.documentElement.dataset.out || '').includes(side), tasks);
      ok(await p2.locator('.row').first().isVisible(), `${at}: the events stay`);
      await p2.locator('#upcoming-toggle').click();
      await p2.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h && !document.documentElement.dataset.out, [width, height]);
      eq(await p2.evaluate(() => window.__fake.opened), [tasks, events, `-${tasks}`, events && `-${events}`].filter(Boolean), `${at}: only what is needed`);
      // Closed together, and opened again by the menu.
      await p2.locator('#upcoming-toggle').click();
      await p2.evaluate(() => window.__fake.showTasks());
      await p2.waitForSelector('#todo .task');
      ok(await p2.locator('.row').first().isVisible(), `${at}: both again`);
      const box = await p2.locator('#todo').boundingBox();
      await p2.locator('#todo .note-new').click();
      eq((await p2.evaluate(() => window.__fake.callsOf('newNote'))).length, 1, `${at}: a new sticky note from the to-do list`);
      await p2.locator('#todo .pin').click();
      const [rect] = (await p2.evaluate(() => window.__fake.callsOf('detachTasks')))[0].args;
      eq([rect.x, rect.y, rect.width, rect.height].map(Math.round), [box.x, box.y, box.width, box.height].map(Math.round), `${at}: detached from where it is`);
      await setLook({ side: events || 'bottom', tasksSide: 'free' });
      await p2.waitForFunction(() => document.querySelector('#todo').hidden && document.querySelector('#out').hidden);
      eq([await p2.locator('#todo-toggle').isVisible(), await p2.locator('#upcoming-toggle').getAttribute('aria-label')], [false, S.showUpcoming], `${at}: free, one arrow for the events`);
      await ctx2.close();
    }));
  });

  separate('to-do list in a window of its own: all of it, folded, put back', async () => {
    for (const [width, height, look] of [[250, 300, { note: 'yellow' }], [220, 220, { note: 'none' }], [250, 300, { note: 'pink', theme: 'christmas' }]]) {
      const at = `${width}x${height} ${JSON.stringify(look)}`;
      const { ctx2, p2, push } = await widget(width, height, null, { tasksSide: 'free', ...look }, 'index.html?view=todo', '#todo');
      await push({ items: TODO, error: '' });
      eq([await p2.locator('.task').count(), await p2.locator('.whead, .grid, .list').filter({ visible: true }).count()], [12, 0], `${at}: all of them, no calendar`);
      const [box, rows] = [await p2.locator('#todo').boundingBox(), await p2.locator('.rows').evaluate((n) => [n.scrollHeight > n.clientHeight, n.getBoundingClientRect().bottom])];
      eq([box.x, box.y, box.width, box.height], [6, 6, width - 12, height - 12], `${at}: fills the window`);
      ok(rows[0] && rows[1] <= box.y + box.height, `${at}: scrolls inside ${rows}`);
      await p2.screenshot({ path: path.join(OUT, `libero-${width}-${look.note}.png`) });
      const scrolled = await p2.locator('.rows').evaluate((n) => { n.scrollTop = 60; return n.scrollTop; });
      ok(scrolled > 0, `${at}: scrolled ${scrolled}`);
      await p2.locator('.task').nth(5).getByRole('checkbox').click();
      eq([await p2.locator('.task.done').count(), await p2.locator('.rows').evaluate((n) => n.scrollTop)], [1, scrolled], `${at}: ticked, not scrolled back`);
      await p2.evaluate((e) => { (window.__fake.results.setTaskDone ||= []).push({ ok: false, error: e }); }, S.needInternet);
      await p2.locator('.task').nth(6).getByRole('checkbox').click();
      await p2.waitForSelector('.paper .notice');
      await p2.locator('.task:not(.done) .what').first().click();
      const pop = await p2.locator('.pop').boundingBox();
      ok(pop.x >= 0 && pop.y >= 0 && pop.x + pop.width <= width && pop.y + pop.height <= height && await p2.locator('#t-save').isVisible(), `${at}: form ${JSON.stringify(pop)}`);
      await p2.locator('#t-cancel').click();
      await p2.waitForSelector('#overlay', { state: 'hidden' });
      await p2.locator('#task-add').click();
      await p2.keyboard.type('Dal foglietto');
      await p2.keyboard.press('Enter');
      eq((await p2.evaluate(() => window.__fake.callsOf('addTask'))).at(-1).args[0].title, 'Dal foglietto', `${at}: written in it`);
      await p2.keyboard.press('Escape');
      await p2.waitForFunction(() => !document.querySelector('#task-line'));
      await p2.locator('.fold').click();
      const fold = (await p2.evaluate(() => window.__fake.callsOf('foldPostit'))).at(-1).args;
      ok(fold[0] === true && fold[1] >= 36 && fold[1] <= 70, `${at}: folded ${fold}`);
      eq(await p2.locator('.task, .notice').filter({ visible: true }).count(), 0, `${at}: nothing to read`);
      await p2.setViewportSize({ width, height: fold[1] });
      await p2.screenshot({ path: path.join(OUT, `libero-chiuso-${width}-${look.note}.png`) });
      await p2.locator('.fold').click();
      eq((await p2.evaluate(() => window.__fake.callsOf('foldPostit'))).at(-1).args[0], false, `${at}: open again`);
      await p2.setViewportSize({ width, height });
      ok(await p2.locator('.task').first().isVisible(), `${at}: open`);
      await p2.locator('.note-new').click();
      eq((await p2.evaluate(() => window.__fake.callsOf('newNote'))).length, 1, 'free list: a new sticky note');
      await p2.locator('.pin').click();
      eq((await p2.evaluate(() => window.__fake.callsOf('attachTasks'))).length, 1, `${at}: put back`);
      await ctx2.close();
    }
  });

  separate('one list that gets stuck never stops the other', async () => {
    for (const [bad, good, badArrow, goodArrow, seen] of [['left', 'right', '#todo-toggle', '#upcoming-toggle', '.row'], ['right', 'left', '#upcoming-toggle', '#todo-toggle', '#todo .task']]) {
      const { ctx2, p2, push } = await widget(260, 380, { events: { side: 'right', size: 246 }, tasks: { side: 'left', size: 246 } }, { side: 'right', tasksSide: 'left' });
      await push({ items: TODO, error: '' });
      await p2.evaluate((s) => { window.__fake.stuck = s; }, bad);
      await p2.locator(badArrow).click();
      eq(await p2.locator(badArrow).getAttribute('aria-expanded'), 'true', `${bad}: the arrow answers at once`);
      await p2.locator(goodArrow).click();
      await p2.waitForSelector(seen, { timeout: 4000 }).catch(async () => { throw new Error(`first: ${JSON.stringify(await p2.evaluate(() => [innerWidth, document.documentElement.dataset.out, window.__fake.opened, document.querySelector('.arrows').innerHTML]))}`); });
      ok((await p2.evaluate(() => document.documentElement.dataset.out)) === good, `${bad} stuck: ${good} opens`);
      await p2.locator(goodArrow).click();
      await p2.locator(badArrow).click();
      await p2.waitForFunction(() => innerWidth === 260 && !document.documentElement.dataset.out && !document.querySelector('.row, .task'));
      await p2.evaluate(() => { window.__fake.stuck = null; });
      await p2.locator(badArrow).click();
      await p2.waitForFunction((s) => document.documentElement.dataset.out === s, bad);
      // Something unexpected while drawing: the next click works again.
      await p2.locator(badArrow).click();
      await p2.waitForFunction(() => innerWidth === 260 && !document.documentElement.dataset.out);
      await p2.evaluate(() => { const real = Element.prototype.getBoundingClientRect; let n = 1; Element.prototype.getBoundingClientRect = function f() { if (n-- > 0) throw new Error('unexpected'); return real.call(this); }; });
      await p2.locator(goodArrow).click();
      await p2.waitForTimeout(600);
      if (await p2.locator(goodArrow).getAttribute('aria-expanded') === 'false') await p2.locator(goodArrow).click();
      await p2.waitForSelector(seen, { timeout: 4000 }).catch(async () => { throw new Error(`after the error: ${JSON.stringify(await p2.evaluate(() => [innerWidth, document.documentElement.dataset.out, window.__fake.opened, document.querySelector('.arrows').innerHTML]))}`); });
      await ctx2.close();
    }
  });

  separate('a note that someone sent: a closed envelope, that opens with a click', async () => {
    for (const [theme, reduced] of [['none', false], ['christmas', false], ['wizards', false], ['none', true]]) {
      const { ctx2, p2 } = await widget(230, 230, null, { theme }, 'note.html', '#text', { key: 'k', text: 'Ci vediamo alle 8?\n\n— Marco', synced: false, folded: false, color: 'pink', from: 'Marco', fresh: true });
      if (reduced) await p2.emulateMedia({ reducedMotion: 'reduce' });
      await p2.waitForSelector('#letter');
      ok(!(await p2.locator('#todo').isVisible()) && !(await p2.locator('body').innerText()).includes('vediamo'), 'closed: nothing to read');
      eq([await p2.locator('#sender').textContent(), await p2.locator('#open-letter').getAttribute('aria-label')], ['Da Marco', 'Apri il post-it di Marco'], 'from');
      await p2.waitForTimeout(1200);
      const box = await p2.locator('#open-letter').boundingBox();
      ok(box.x >= 6 && box.x + box.width <= 224 && box.y >= 6, `whole ${JSON.stringify(box)}`);
      if (!reduced) await p2.screenshot({ path: path.join(OUT, `busta-${theme}.png`) });
      await p2.evaluate(() => window.__fake.fold(true)); // "close all" leaves letters as they are
      ok(await p2.locator('#letter').isVisible(), 'still a letter');
      await p2.locator('#open-letter').click({ force: true });
      await p2.waitForTimeout(500);
      if (!reduced) await p2.screenshot({ path: path.join(OUT, `busta-${theme}-apre.png`) });
      await p2.waitForSelector('#todo');
      eq([(await p2.evaluate(() => window.__fake.callsOf('openNote'))).length, await p2.locator('#title').textContent(), await p2.locator('#letter').isVisible()], [1, 'Da Marco', false], 'open');
      ok((await p2.locator('#text').inputValue()).startsWith('Ci vediamo'), 'text');
      await p2.waitForTimeout(500);
      if (!reduced) await p2.screenshot({ path: path.join(OUT, `busta-${theme}-aperta.png`) });
      await ctx2.close();
    }
  });

  separate('sending a note: a new person, a known one, errors, forgotten', async () => {
    const people = { me: '', people: [] };
    const { ctx2, p2 } = await widget(230, 230, null, {}, 'note.html', '#text', { key: 'k', text: 'Ciao', synced: true, folded: false, color: 'yellow', people });
    const sentTo = () => p2.evaluate(() => window.__fake.callsOf('sendNote').map((c) => c.args[0]));
    await p2.locator('#send').click();
    await p2.waitForSelector('#post');
    ok(!(await p2.locator('#text').isVisible()), 'the form takes the place of the text');
    await p2.screenshot({ path: path.join(OUT, 'manda-nuovo.png') });
    await p2.evaluate((e) => { (window.__fake.results.sendNote ||= []).push({ ok: false, error: e }); }, S.errEmail);
    await p2.locator('#email').fill('marco');
    await p2.locator('#go').click();
    await p2.waitForFunction((e) => document.querySelector('#post-err').textContent === e, S.errEmail);
    await p2.locator('#email').fill('marco@example.com');
    await p2.locator('#name').fill('Marco');
    await p2.locator('#me').fill('Anna');
    await p2.locator('#me').press('Enter');
    await p2.waitForSelector('#post', { state: 'hidden' });
    eq((await sentTo()).at(-1), { email: 'marco@example.com', name: 'Marco', me: 'Anna' }, 'sent');
    ok(await p2.locator('#plane').isVisible(), 'flies away');
    await p2.evaluate(() => window.__fake.note({ text: 'Ciao', synced: true, sent: { name: 'Marco', got: false } }));
    eq(await p2.locator('#sent').textContent(), 'Mandato a Marco', 'on its way');
    await p2.evaluate(() => window.__fake.note({ text: 'Ciao', synced: true, sent: { name: 'Marco', got: true } }));
    eq(await p2.locator('#sent').textContent(), 'Marco l’ha ricevuto ✓', 'received');
    await p2.screenshot({ path: path.join(OUT, 'manda-ricevuto.png') });
    await p2.evaluate(() => { window.__fake.people = { me: 'Anna', people: [{ email: 'marco@example.com', name: 'Marco' }, { email: 'laura.bianchi.lunghissima@example.com', name: '' }, { email: 'x@example.com', name: 'Zia Pina' }] }; });
    await p2.locator('#send').click();
    await p2.waitForSelector('.person');
    ok(!(await p2.locator('#email').isVisible()) && !(await p2.locator('#me').isVisible()), 'known: nothing to write');
    await p2.screenshot({ path: path.join(OUT, 'manda-persone.png') });
    await p2.getByRole('radio', { name: 'Zia Pina' }).click();
    await p2.locator('#go').click();
    await p2.waitForSelector('#post', { state: 'hidden' });
    eq((await sentTo()).at(-1).email, 'x@example.com', 'to the chosen one');
    await p2.locator('#send').click();
    await p2.waitForSelector('.person');
    await p2.getByRole('button', { name: S.post.forget.replace('{name}', 'Marco') }).click();
    eq([await p2.evaluate(() => window.__fake.callsOf('forgetPerson').map((c) => c.args[0])), await p2.getByRole('radio', { name: 'Marco' }).count()], [['marco@example.com'], 0], 'forgotten');
    await p2.keyboard.press('Escape');
    // Closed: the first words only with the mouse on it.
    await p2.evaluate(() => window.__fake.fold(true));
    await p2.evaluate(() => document.documentElement.dispatchEvent(new MouseEvent('mouseleave')));
    eq(await p2.locator('#title').textContent(), S.notes.list, 'closed: private');
    await p2.evaluate(() => document.documentElement.dispatchEvent(new MouseEvent('mouseenter')));
    eq(await p2.locator('#title').textContent(), 'Ciao', 'with the mouse on it');
    await p2.setViewportSize({ width: 190, height: 150 });
    await p2.evaluate(() => window.__fake.fold(false));
    await p2.locator('#send').click();
    const boxes = await p2.locator('.tasks-head > *').evaluateAll((l) => l.map((n) => { const b = n.getBoundingClientRect(); return [b.left, b.right]; }));
    ok(boxes.every(([, r], i) => r <= 184 && (!i || boxes[i][0] >= boxes[i - 1][1] - 0.5)), `smallest: ${JSON.stringify(boxes)}`);
    await ctx2.close();
  });

  separate('invitations: people to invite, answers, how they look', async () => {
    for (const [width, height] of [[460, 600], [260, 380]]) {
      const at = `${width}x${height}`;
      const { ctx2, p2 } = await widget(width, height, null, {}, 'index.html', '.c', { people: { me: 'Anna', people: [{ email: 'marco@example.com', name: 'Marco' }, { email: 'laura@example.com', name: 'Laura' }] } });
      const day = (d, h) => `2026-12-${d}T${h}:00:00+01:00`;
      const base = { calendarId: 'primary', allDay: false, color: '#0a5cff', note: '', location: '', canEdit: true, fromGmail: false, guests: [], from: '', myStatus: '' };
      const events = [
        { ...base, id: 'mine', title: 'Pranzo', start: day('02', 12), end: day('02', 13), guests: [{ email: 'marco@example.com', name: '', status: 'accepted' }, { email: 'nuovo@example.com', name: '', status: 'needsAction' }] },
        { ...base, id: 'ask', title: 'Festa', start: day('03', 20), end: day('03', 22), from: 'laura@example.com', myStatus: 'needsAction' },
        { ...base, id: 'no', title: 'Riunione', start: day('04', '09'), end: day('04', 10), from: 'x@example.com', myStatus: 'declined' },
      ];
      await p2.evaluate((ev) => window.__fake.push({ events: ev }), events);
      eq(await p2.locator('.e.to-answer, .e.refused').allTextContents(), ['Festa', 'Riunione'], `${at}: marked`);
      await p2.locator('#upcoming-toggle').click();
      eq(await p2.locator('.row').count(), 2, `${at}: a refused one does not come next`);
      await p2.screenshot({ path: path.join(OUT, `inviti-${width}.png`) });
      await p2.locator('.row', { hasText: 'Festa' }).click();
      ok((await p2.locator('.answer p').textContent()).startsWith('Laura ti ha invitato'), `${at}: who`);
      await p2.screenshot({ path: path.join(OUT, `invito-${width}.png`) });
      await p2.getByRole('button', { name: S.invites.answers.accepted, exact: true }).click();
      await p2.waitForSelector('#overlay', { state: 'hidden' });
      eq(await p2.evaluate(() => window.__fake.callsOf('respond').map(({ args }) => [args[0].id, args[1]])), [['ask', 'accepted']], `${at}: yes`);
      await p2.evaluate(() => { document.querySelector('.row') || document.querySelector('#upcoming-toggle').click(); });
      await p2.locator('.row', { hasText: 'Pranzo' }).click();
      eq(await p2.locator('.guests-said').textContent(), 'Invitati: Marco (viene), nuovo@example.com (non ha ancora risposto)', `${at}: guests`);
      await p2.locator('#d-edit').click();
      const boxes = p2.locator('.guest input');
      eq(await boxes.evaluateAll((l) => l.map((b) => [b.value, b.checked])), [['marco@example.com', true], ['laura@example.com', false], ['nuovo@example.com', true]], `${at}: who is in`);
      await boxes.nth(1).check();
      await boxes.nth(2).uncheck();
      await p2.locator('#f-guests').fill('zia@example.com, sbagliato');
      await p2.locator('#f-guests').scrollIntoViewIfNeeded();
      await p2.screenshot({ path: path.join(OUT, `invita-${width}.png`) });
      await p2.locator('#f-save').click();
      eq(await p2.locator('.event-form .err').textContent(), S.errEmail, `${at}: wrong address`);
      await p2.locator('#f-guests').fill('zia@example.com');
      await p2.locator('#f-save').click();
      await p2.waitForSelector('#overlay', { state: 'hidden' });
      eq((await p2.evaluate(() => window.__fake.callsOf('update').at(-1).args[1].guests)).sort(), ['laura@example.com', 'marco@example.com', 'zia@example.com'], `${at}: saved`);
      await ctx2.close();
    }
  });

  separate('written sticky note: saved while typing, colour, folded, thrown away only after asking', async () => {
    const calls = (p2, name) => p2.evaluate((n) => window.__fake.callsOf(n).map((c) => c.args), name);
    const { ctx2, p2, setLook } = await widget(230, 230, null, {}, 'note.html', '#text', { key: 'k', text: '', synced: false, folded: false, color: 'green' });
    const text = p2.locator('#text');
    ok(await text.evaluate((n) => n === document.activeElement), 'ready to write');
    await p2.keyboard.type('Codice');
    eq((await calls(p2, 'writeNote')).at(-1), ['Codice'], 'saved');
    eq((await calls(p2, 'writeNote')).length, 6, 'at every key');
    await p2.evaluate(() => window.__fake.note({ text: 'Cod', synced: false })); // an echo that comes late
    eq(await text.inputValue(), 'Codice', 'what is typed is never put back');
    await p2.evaluate(() => window.__fake.note({ text: 'Codice', synced: false }));
    eq(await p2.locator('#saved').textContent(), S.notes.local, 'on this PC');
    await p2.evaluate(() => window.__fake.note({ text: 'Codice cancello:\n4471\n\nChiamare Laura per le chiavi', synced: true })); // from the phone
    eq([await text.inputValue(), await p2.locator('#saved').textContent()], ['Codice cancello:\n4471\n\nChiamare Laura per le chiavi', S.notes.synced], 'news from the phone');
    await p2.screenshot({ path: path.join(OUT, 'nota.png') });
    await p2.locator('#color').click();
    eq(await p2.locator('#palette button').count(), 6, 'colours');
    await p2.screenshot({ path: path.join(OUT, 'nota-colori.png') });
    await p2.getByRole('radio', { name: S.tray.notes.pink }).click();
    eq([await calls(p2, 'colorNote'), await p2.evaluate(() => document.documentElement.dataset.note), await p2.locator('#palette').isVisible()], [[['pink']], 'pink', false], 'pink');
    await p2.locator('#remove').click();
    ok(await p2.locator('#ask').isVisible() && !(await calls(p2, 'removeNote')).length, 'asks');
    await p2.screenshot({ path: path.join(OUT, 'nota-butta.png') });
    await p2.locator('#no').click();
    await p2.locator('#add').click();
    eq((await calls(p2, 'newNote')).length, 1, 'another one');
    await p2.locator('#fold').click();
    const [folded, h] = (await calls(p2, 'foldPostit')).at(-1);
    ok(folded === true && h >= 36 && h <= 60 && !(await text.isVisible()), `folded ${h}`);
    await p2.locator('#fold').click();
    ok(await text.isVisible(), 'open');
    await setLook({ theme: 'christmas' });
    await p2.screenshot({ path: path.join(OUT, 'nota-natale.png') });
    await p2.locator('#remove').click();
    await p2.locator('#yes').click();
    eq((await calls(p2, 'removeNote')).length, 1, 'thrown away');
    eq((await calls(p2, 'setEditing')).slice(0, 2).map(([x]) => x), [true, false], 'an update waits while writing');
    await p2.keyboard.press('Escape');
    await p2.setViewportSize({ width: 190, height: 150 });
    const box = await text.boundingBox();
    ok(box.height >= 30 && box.y + box.height <= 150, `smallest ${JSON.stringify(box)}`);
    await ctx2.close();
  });

  separate('a sticky note as a list: written line by line in place, ticked, and back to a note', async () => {
    const calls = (p2, name) => p2.evaluate((n) => window.__fake.callsOf(n).map((c) => c.args), name);
    const { ctx2, p2, setLook } = await widget(230, 230, null, {}, 'note.html', '#text', { key: 'k', text: '', synced: false, folded: false, color: 'yellow' });
    const saved = async () => (await calls(p2, 'writeNote')).at(-1)[0];
    const lines = () => p2.locator('#list .what').evaluateAll((ns) => ns.map((n) => n.value));
    await p2.getByRole('radio', { name: S.notes.kinds.list }).click();
    eq([await saved(), await lines(), await p2.locator('#text').isVisible()], ['☐ ', [''], false], 'an empty list');
    await p2.keyboard.type('Latte');
    await p2.keyboard.press('Enter');
    await p2.keyboard.type('Pane e uova');
    await p2.keyboard.press('Enter');
    await p2.keyboard.press('Enter'); // on an empty line: nothing
    eq([await saved(), await lines()], ['☐ Latte\n☐ Pane e uova', ['Latte', 'Pane e uova', '']], 'one line each, no window');
    eq(await p2.evaluate(() => [...document.querySelectorAll('.what')].indexOf(document.activeElement)), 2, 'ready for the next');
    await p2.locator('.tick').first().click();
    eq([await saved(), await p2.locator('.task.done .what').evaluate((n) => getComputedStyle(n).textDecorationLine)], ['☑ Latte\n☐ Pane e uova', 'line-through'], 'crossed out');
    ok(await p2.locator('.tick').last().isDisabled(), 'nothing to tick on the empty line');

    const second = p2.locator('.what').nth(1);
    await second.evaluate((n) => { n.focus(); n.setSelectionRange(4, 4); });
    await p2.keyboard.press('Enter');
    eq(await lines(), ['Latte', 'Pane', ' e uova', ''], 'split');
    await p2.keyboard.press('Backspace');
    eq(await lines(), ['Latte', 'Pane e uova', ''], 'joined');
    await p2.keyboard.press('ArrowDown');
    await p2.evaluate(() => { const f = document.activeElement; f.setRangeText('Burro\nCaffè\n\nTonno', 0, 0, 'end'); f.dispatchEvent(new InputEvent('input')); }); // pasted
    eq((await lines()).filter(Boolean), ['Latte', 'Pane e uova', 'Burro', 'Caffè', 'Tonno'], 'pasted');
    await p2.locator('.what').nth(2).fill('');
    await second.focus();
    eq((await lines()).slice(0, 3), ['Latte', 'Pane e uova', 'Caffè'], 'left empty: gone');

    await p2.evaluate(() => window.__fake.note({ text: '☑ Latte\n☐ Pane e uova\n☐ Caffè\n☐ Tonno', synced: false }));
    await p2.evaluate(() => window.__fake.note({ text: '☑ Latte\n☑ Pane e uova\n☐ Comprare le lampadine per la cucina', synced: true })); // from the phone
    eq([await lines(), await p2.locator('.task.done').count()], [['Latte', 'Pane e uova', 'Comprare le lampadine per la cucina', ''], 2], 'news from the phone');
    ok(await p2.locator('.what').nth(2).evaluate((n) => n.clientHeight >= 40), 'a long line goes on below');
    await p2.screenshot({ path: path.join(OUT, 'nota-lista.png') });
    await setLook({ theme: 'christmas' });
    await p2.screenshot({ path: path.join(OUT, 'nota-lista-natale.png') });
    await p2.getByRole('radio', { name: S.notes.kinds.note }).click();
    eq([await saved(), await p2.locator('#text').inputValue()], ['Latte\nPane e uova\nComprare le lampadine per la cucina', 'Latte\nPane e uova\nComprare le lampadine per la cucina'], 'a note');
    await p2.getByRole('radio', { name: S.notes.kinds.list }).click();
    eq(await saved(), '☑ Latte\n☑ Pane e uova\n☐ Comprare le lampadine per la cucina', 'back, with its ticks');
    await p2.locator('.clear-done').click();
    eq([await saved(), await p2.locator('.clear-done').isVisible()], ['☐ Comprare le lampadine per la cucina', false], 'the done ones go');

    await p2.setViewportSize({ width: 190, height: 150 });
    const [box, foot] = [await p2.locator('#list').boundingBox(), await p2.locator('#kind').boundingBox()];
    ok(box.height >= 30 && foot.y >= box.y + box.height - 1 && foot.y + foot.height <= 144, `smallest: ${JSON.stringify([box, foot])}`);
    await p2.screenshot({ path: path.join(OUT, 'nota-lista-minima.png') });
    await p2.locator('.what').first().fill('');
    await p2.locator('#remove').click();
    eq((await calls(p2, 'removeNote')).length, 1, 'an empty list goes without asking');
    await ctx2.close();
  });

  separate('every theme: readable, whole, and gone without a trace', async () => {
    const plain = ['black', 'professional']; // no decorations
    const wrong = [];
    const fine = (cond, what) => { if (!cond) wrong.push(what); }; // all of them at once
    const cases = [[460, 600, 'solid', 'yellow'], [380, 480, 'light', 'none'], [260, 380, 'clear', 'yellow'], [240, 260, 'solid', 'pink'], [460, 600, 'clear', 'none']];
    await Promise.all(cases.map(async ([width, height, background, note], n) => {
      const look = { background, note, side: 'bottom', tasksSide: 'left' };
      const { ctx2, p2, setLook, push } = await widget(width, height, { events: { side: 'bottom', size: 190 }, tasks: { side: 'left', size: 246 } }, look);
      const missing = [];
      p2.on('response', (r) => { if (r.status() >= 400) missing.push(r.url()); });
      await push({ items: TODO, error: '' });
      const see = () => p2.evaluate(() => {
        const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const rgb = (...layers) => { probe.clearRect(0, 0, 1, 1); for (const c of layers) { probe.fillStyle = c; probe.fillRect(0, 0, 1, 1); } return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const light = (c) => { const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return Math.round(((x + 0.05) / (y + 0.05)) * 10) / 10; };
        const css = (n, k, of) => getComputedStyle(typeof n === 'string' ? document.querySelector(n) : n, of)[k];
        const own = (k, n = '#widget') => getComputedStyle(document.querySelector(n)).getPropertyValue(k).trim();
        const box = (n) => document.querySelector(n).getBoundingClientRect();
        // The worst case: white behind a light panel, black behind a dark one.
        const panel = css('#widget', 'backgroundColor');
        const behind = ['#000', '#fff'].map((d) => rgb(d, panel));
        const onPanel = (c) => Math.min(...behind.map((b) => contrast(rgb(c), b)));
        const h1 = document.querySelector('.whead h1');
        const paper = document.querySelector('.paper');
        return {
          text: Object.fromEntries(['--ink', '--mute', '--weekend', '--today', '--more', '--err'].map((k) => [k, onPanel(own(k))])), title: onPanel(css(h1, 'color')),
          button: contrast(rgb(css('.nav .add', 'color')), rgb(css('.nav .add', 'backgroundColor'))),
          ticks: paper ? Math.min(...[...paper.querySelectorAll('.tick')].map((t) => contrast(rgb(css(t, 'borderTopColor')), rgb(own('--paper', 'html') || '#000')))) : null,
          cutTitle: h1.scrollWidth > h1.clientWidth + 1, cutDays: [...document.querySelectorAll('.grid .c')].filter((c) => c.scrollHeight > c.clientHeight + 0.5).length,
          end: Math.max(box('.grid').bottom, box('#below').bottom) - box('#widget').bottom, head: h1.getBoundingClientRect().top - box('#widget').top,
          note: paper && { cut: [...paper.querySelectorAll('.task')].at(-1).getBoundingClientRect().bottom - paper.parentElement.getBoundingClientRect().bottom, head: paper.querySelector('.tasks-title').getBoundingClientRect().top - paper.getBoundingClientRect().top },
          strip: css('#widget', 'backgroundImage', '::after'), look: ['backgroundColor', 'paddingTop', 'borderRadius'].map((k) => css('#widget', k)).join(), moving: document.getAnimations().length,
        };
      });
      const none = await see();
      for (const theme of THEMES.slice(1)) {
        await setLook({ ...look, theme });
        const at = `${theme} ${width}x${height} ${background}`;
        const closed = await see();
        const info = `${at}: ${JSON.stringify(closed)}`;
        if (background === 'solid') fine([...Object.values(closed.text), closed.title].every((v) => v >= 4.5), `hard to read, ${info}`);
        fine(closed.button >= 4.5, `button, ${info}`);
        fine(!closed.cutTitle && !closed.cutDays && closed.end <= 0 && closed.moving === 0, `cut or moving, ${info}`);
        eq(closed.strip.includes('.svg'), !plain.includes(theme), `decoration, ${at}`);
        if (!plain.includes(theme)) fine(closed.head >= 13, `title under the decoration, ${info}`);
        await p2.locator('#todo-toggle').click();
        await p2.waitForSelector('#todo .task');
        await p2.mouse.move(1, 1);
        const open = (await see());
        fine(open.note.cut <= 0.5 && (plain.includes(theme) || note === 'none' || open.note.head >= 14), `note, ${at}: ${JSON.stringify(open.note)}`);
        if (note !== 'none') fine(open.ticks >= 3, `circles, ${at}: ${open.ticks}`);
        await p2.screenshot({ path: path.join(OUT, `tema-${theme}-${n}.png`) });
        await p2.locator('#todo-toggle').click();
        await p2.waitForSelector('#todo', { state: 'hidden' });
        await p2.waitForTimeout(40);
      }
      await setLook({ ...look, theme: 'none' });
      eq(await see(), none, `${width} ${background}: as before`);
      eq(missing, [], 'pictures');
      await ctx2.close();
    }));
    ok(!wrong.length, wrong.join('\n'));
  });

  separate('Christmas theme on the to-do list: decorated, nothing cut, plain again after', async () => {
    const room = (side, size) => ({ side, size });
    const cases = [
      [260, 380, { events: room('left', 246), tasks: room('right', 246) }, { side: 'left', tasksSide: 'right', note: 'yellow' }],
      [260, 380, null, { note: 'green' }], // all inside
      [380, 480, { events: room('bottom', 290), tasks: room('bottom', 290) }, { note: 'pink' }],
      [240, 260, { events: null, tasks: room('top', 190) }, { tasksSide: 'top', arrow: 'tasks', note: 'blue' }],
      [260, 380, { events: room('left', 246), tasks: room('right', 246) }, { side: 'left', tasksSide: 'right', note: 'none' }],
      [460, 600, { events: null, tasks: room('right', 246) }, { tasksSide: 'right', note: 'purple', background: 'solid' }],
    ];
    await Promise.all(cases.map(async ([width, height, plan, look], n) => {
      const { ctx2, p2, setLook, push } = await widget(width, height, plan || { events: null, tasks: null }, look);
      await push({ items: TODO, error: '' });
      await p2.locator('#upcoming-toggle').click();
      if (await p2.locator('#todo-toggle').isVisible()) await p2.locator('#todo-toggle').click();
      await p2.waitForSelector('.paper .task');
      const read = () => p2.evaluate(() => {
        const paper = document.querySelector('.paper');
        const box = paper.parentElement;
        const own = getComputedStyle(paper);
        const last = [...paper.querySelectorAll('.task')].pop().getBoundingClientRect().bottom;
        const ticks = [...paper.querySelectorAll('.tick')].map((t) => getComputedStyle(t).borderTopColor);
        return { tasks: ticks.length, colours: new Set(ticks).size, cut: Math.max(last, paper.getBoundingClientRect().bottom) - box.getBoundingClientRect().bottom, lights: own.backgroundImage.includes('garland'), snow: getComputedStyle(paper, '::before').content !== 'none', gift: getComputedStyle(paper.querySelector('.tasks-title'), '::after').content.includes('🎁'), headTop: paper.querySelector('.tasks-title').getBoundingClientRect().top - paper.getBoundingClientRect().top, moving: document.getAnimations().length };
      });
      const plain = await read();
      eq([plain.lights, plain.snow, plain.gift, plain.colours], [false, false, false, 1], `case ${n}: plain`);
      await setLook({ ...look, theme: 'christmas' }); // with the list open
      const r = await read();
      const info = `case ${n}: ${JSON.stringify(r)}`;
      const paper = look.note !== 'none';
      eq([r.lights, r.snow, r.gift, r.moving], [paper, paper, true, 0], info);
      ok(r.tasks >= 1 && r.colours === Math.min(3, r.tasks), `baubles, ${info}`);
      ok(r.cut <= 0.5, `cut, ${info}`);
      ok(!paper || r.headTop >= 14, `title under the lights, ${info}`);
      await p2.locator('.paper .tick').first().click();
      await p2.mouse.move(1, 1);
      await p2.screenshot({ path: path.join(OUT, `natale-dafare-${n}.png`) });
      await setLook({ ...look, theme: 'none' });
      eq((await read()).lights, false, `case ${n}: plain again`);
      await ctx2.close();
    }));
  });

  separate('Christmas theme: decorations, nothing cut off or moving, and off again', async () => {
    for (const [width, height, background] of [[460, 600, 'clear'], [460, 600, 'solid'], [260, 380, 'clear']]) {
      const ctx2 = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, timezoneId: 'Europe/Rome', locale: 'it-IT' });
      const p2 = await ctx2.newPage();
      p2.on('pageerror', (e) => consoleErrors.push(String(e)));
      p2.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
      await p2.clock.setFixedTime(new Date('2026-12-01T10:00:00+01:00'));
      await p2.addInitScript(installFake, S);
      const files = [];
      p2.on('response', (r) => { if (r.url().endsWith('.svg')) files.push(r.status()); });
      await p2.goto(`${base}/src/renderer/index.html`);
      await p2.waitForSelector('.c');
      await p2.evaluate((b) => {
        document.documentElement.style.background = 'linear-gradient(160deg,#16355f 0%,#2d5f8f 45%,#7fa7c4 100%)';
        window.__fake.look({ background: b, theme: 'christmas' });
      }, background);
      await p2.waitForTimeout(150);
      eq(files, [200, 200], 'pictures loaded');
      eq(await p2.evaluate(() => document.getAnimations().length), 0, 'animations');
      const last = await p2.locator('.grid .c').last().boundingBox();
      ok(last.y + last.height <= height, 'last week outside the window');
      eq(await p2.locator('.grid .c').evaluateAll((cs) => cs.filter((c) => c.scrollHeight > c.clientHeight + 0.5).length), 0, 'clipped days');
      const snowEnd = () => p2.evaluate(() => document.querySelector('.wid').getBoundingClientRect().top + parseFloat(getComputedStyle(document.querySelector('.wid'), '::before').height));
      const bottom = async (sel) => { const b = await p2.locator(sel).boundingBox(); return b.y + b.height; };
      ok(Math.abs((await snowEnd()) - (await bottom('.grid'))) <= 1.5, `closed: snow must end with the calendar (${width} ${background}: ${await snowEnd()} vs ${await bottom('.grid')})`);
      await p2.screenshot({ path: path.join(OUT, `natale-${width}-${background}.png`) });
      await p2.locator('#upcoming-toggle').click();
      await p2.waitForTimeout(100);
      ok(Math.abs((await snowEnd()) - (await bottom('.list'))) <= 1.5, `open: snow must reach the end of the list (${width} ${background}: ${await snowEnd()} vs ${await bottom('.list')})`);
      await p2.screenshot({ path: path.join(OUT, `natale-aperto-${width}-${background}.png`) });
      await p2.locator('#upcoming-toggle').click();
      await p2.locator('#add').click();
      await p2.locator('.pop').evaluate((n) => Promise.all(n.getAnimations().map((x) => x.finished)));
      ok(await p2.locator('#f-save').isVisible(), 'form usable');
      const box = await p2.locator('.pop').boundingBox();
      ok(box.y >= 0 && box.y + box.height <= height, 'form outside the window');
      await p2.screenshot({ path: path.join(OUT, `natale-form-${width}-${background}.png`) });
      await p2.locator('#f-cancel').click();
      await p2.evaluate(() => window.__fake.look({ theme: 'none' }));
      eq(await p2.locator('.wid').evaluate((n) => getComputedStyle(n, '::after').content), 'none', 'garland gone');
      await ctx2.close();
    }
  });

  separate('the open list closes by itself after the mouse has left', async () => {
    const ctx2 = await browser.newContext({ viewport: { width: 460, height: 600 }, timezoneId: 'Europe/Rome', locale: 'it-IT' });
    const p2 = await ctx2.newPage();
    p2.on('pageerror', (e) => consoleErrors.push(String(e)));
    await p2.clock.install({ time: new Date('2026-12-01T10:00:00+01:00') });
    await p2.addInitScript(installFake, S);
    await p2.goto(`${base}/src/renderer/index.html`);
    await p2.waitForSelector('.c');
    const mouse = (type) => p2.evaluate((t) => document.documentElement.dispatchEvent(new MouseEvent(t)), type);
    const rows = () => p2.locator('.list .row').count();
    await p2.locator('#upcoming-toggle').click();
    await p2.clock.runFor(30_000);
    eq(await rows(), 3, 'stays open under the mouse');
    await mouse('mouseleave');
    await p2.clock.runFor(4_000);
    await mouse('mouseenter');
    await p2.clock.runFor(30_000);
    eq(await rows(), 3, 'coming back keeps it open');
    await mouse('mouseleave');
    await p2.clock.runFor(8_500);
    eq(await rows(), 0, 'closed');
    await ctx2.close();
  });

  separate('update news replaces the status line for a while; an open form is reported', async () => {
    const ctx2 = await browser.newContext({ viewport: { width: 460, height: 600 }, timezoneId: 'Europe/Rome', locale: 'it-IT' });
    const p2 = await ctx2.newPage();
    p2.on('pageerror', (e) => consoleErrors.push(String(e)));
    await p2.clock.install({ time: new Date('2026-12-01T10:00:00+01:00') });
    await p2.addInitScript(installFake, S);
    await p2.goto(`${base}/src/renderer/index.html`);
    await p2.waitForSelector('.c');
    await p2.evaluate(() => window.__fake.notice('Scarico la versione 9.9.9: 5%'));
    eq(await p2.locator('#status').textContent(), 'Scarico la versione 9.9.9: 5%', 'notice');
    await p2.evaluate(() => window.__fake.push({}));
    eq(await p2.locator('#status').textContent(), 'Scarico la versione 9.9.9: 5%', 'notice after a refresh');
    await p2.clock.runFor(13_000);
    eq(await p2.locator('#status').textContent(), fmt(S.updatedAt, { t: '09:58' }), 'status again');
    const told = () => p2.evaluate(() => window.__fake.callsOf('setEditing').map((c) => c.args[0]));
    eq(await told(), [], 'nothing reported yet');
    await p2.locator('#add').click();
    eq(await told(), [true], 'form open');
    await p2.locator('.pop').getByRole('button', { name: S.cancel }).click();
    eq(await told(), [true, false], 'form closed');
    await ctx2.close();
  });

  separate('at midnight on the last day the shown current month moves on; another month stays', async () => {
    const ctx2 = await browser.newContext({ viewport: { width: 460, height: 600 }, timezoneId: 'Europe/Rome', locale: 'it-IT' });
    const p2 = await ctx2.newPage();
    p2.on('pageerror', (e) => consoleErrors.push(String(e)));
    await p2.clock.install({ time: new Date('2026-12-31T23:59:30+01:00') });
    await p2.addInitScript(installFake, S);
    await p2.goto(`${base}/src/renderer/index.html`);
    await p2.waitForSelector('.c');
    eq(await p2.locator('#month-title').textContent(), 'Dicembre 2026', 'before');
    await p2.clock.runFor(61_000);
    eq(await p2.locator('#month-title').textContent(), 'Gennaio 2027', 'after midnight');
    const sm = await p2.evaluate(() => window.__fake.callsOf('setMonth'));
    eq(sm.at(-1).args, [2027, 0], 'setMonth');
    ok(!(await p2.locator('#today').isVisible()), 'Oggi hidden');
    await p2.locator('#prev').click();
    await p2.clock.setSystemTime(new Date('2027-01-31T23:59:30+01:00'));
    await p2.clock.runFor(61_000);
    eq(await p2.locator('#month-title').textContent(), 'Dicembre 2026', 'a month the user chose stays');
    await ctx2.close();
  });

  await runSeparates();
  await check('no console errors (CSP included)', async () => {
    eq(consoleErrors, [], 'console errors');
  });

  exitCode = failures.length ? 1 : 0;
} catch (e) {
  console.error(e);
} finally {
  await browser.close();
  server.close();
}
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(exitCode);
