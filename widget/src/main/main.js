// Electron entry point: window, tray, IPC and OS hooks. The app logic lives
// in app-controller.js.
import {
  app, BrowserWindow, Tray, Menu, ipcMain, dialog, shell, screen, powerMonitor, safeStorage, nativeImage, net, Notification,
} from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import electronUpdater from 'electron-updater';
import { createController } from './app-controller.js';
import { createUpdater } from './updater.js';
import { createReminders, REMINDER_MODES, toReminderMode } from './reminders.js';
import { createInvites } from './invites.js';
import { SIZES, MIN_SIZE, withoutEmptyEnd, resizeAnchored, planRooms, withRoom, placeBeside, lineUp, longestRoom, noteSizeAfter } from './placement.js';
import { PostitWindows } from './postits.js';
import { Placed } from './placed.js';
import { BACKGROUNDS, THEMES, SIDES, TASKS_SIDES, NOTES, ARROWS, toLook } from '../shared/look.js';
import S, { fmt } from '../shared/strings.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(here, '..', 'preload', 'preload.cjs');
const INDEX = path.join(here, '..', 'renderer', 'index.html');
const NOTE = path.join(here, '..', 'renderer', 'note.html');
const ICON = path.join(here, '..', '..', 'build', 'icon.png');

const SAVE_BOUNDS_DELAY_MS = 500;
const LIST_CLOSES_IN_MS = 1000;
const REMINDERS_EVERY_MS = 20_000;
const KEPT_NOTIFICATIONS = 20;
const MAX_CREDENTIALS_BYTES = 64 * 1024;
/** The to-do list, among the keys of the sticky notes. */
const TODO = 'todo';
const TODO_MIN = Object.freeze({ width: 220, height: 220 });
const NOTE_MIN = Object.freeze({ width: 190, height: 150 });
const NOTE_SIZE = Object.freeze({ width: 230, height: 230 });
const BAD_REQUEST = Object.freeze({ ok: false, error: S.saveFailed });

// Honour --user-data-dir (used by smoke runs) before anything reads userData.
if (app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', path.resolve(app.commandLine.getSwitchValue('user-data-dir')));
}
app.setAppUserModelId('it.losanno.widgetcalendario');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  run();
}

function run() {
  /** @type {BrowserWindow|null} */
  let win = null;
  /** @type {Tray|null} */
  let tray = null;
  let store = null;
  let controller = null;
  let look = toLook();
  /** Only in the installed app. */
  let updater = null;
  /** Kept so that a click still works while they sit in the Windows notification centre. */
  const notifications = [];
  /** Pages with something being written, and whether it saves itself: an app update waits for them. @type {Map<number, boolean>} */
  const editing = new Map();
  /** @type {PostitWindows|null} the to-do list when it is free on the desktop, and the notes */
  let postits = null;
  /** Where the events and the to-do list go, as last asked by the page. */
  let planned = null;
  /** While they are open outside the calendar: their rooms. */
  let popped = null;
  /** @type {Placed|null} where the calendar's window was put */
  let placed = null;
  let onListClosed = null;
  let menu = null;
  let quitting = false;

  /** Secrets on disk only ever go through Windows' user-bound encryption. */
  const crypto = {
    encrypt(text) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('safeStorage unavailable');
      return safeStorage.encryptString(text);
    },
    decrypt(buf) {
      return safeStorage.decryptString(buf);
    },
  };

  function showWindow() {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    postits?.showAll();
    win.show();
    win.focus();
  }

  app.on('second-instance', showWindow);
  app.on('before-quit', () => {
    quitting = true;
    controller?.stop();
    updater?.stop();
  });

  function intersectsADisplay(b) {
    return screen.getAllDisplays().some(({ workArea: a }) =>
      b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y);
  }

  function savedBounds() {
    const b = store.getSettings().bounds;
    const ok = b && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(b[k])) &&
      b.width >= MIN_SIZE.width && b.height >= MIN_SIZE.height;
    return ok && intersectsADisplay(b) ? { x: b.x, y: b.y, width: b.width, height: b.height } : { ...SIZES.large };
  }

  /** A window that is part of the desktop: no frame, not in the taskbar, never minimised. */
  function widgetWindow(options) {
    const w = new BrowserWindow({
      ...options,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      skipTaskbar: true,
      resizable: true,
      show: false,
      title: 'Calendario',
      icon: ICON,
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    // Win+D, minimise shortcuts.
    w.on('minimize', () => w.restore());
    // Windows log-off or shutdown: let the window close so the session can end.
    w.on('session-end', () => { quitting = true; });
    // Closing (Alt+F4) only hides it; "Esci" in the tray quits.
    w.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      w.hide();
    });
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    // Electron remembers a zoom chosen with the shortcuts of an earlier version.
    w.webContents.on('did-finish-load', () => { w.webContents.setZoomFactor(1); w.webContents.setVisualZoomLevelLimits(1, 1); });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // The menu of the tray, with the right button. On the part that moves the
    // window, Windows would open its own menu instead.
    const popup = () => menu?.popup({ window: w });
    w.webContents.on('context-menu', (_e, { isEditable }) => { if (!isEditable) popup(); });
    w.on('system-context-menu', (e) => { e.preventDefault(); popup(); });
    return w;
  }

  function createWindow() {
    let bounds = savedBounds();
    if (!store.getSettings().noEmptyEnd) { // once: later the height is the one the user wants
      bounds = withoutEmptyEnd(bounds);
      try { store.setSettings({ noEmptyEnd: true, bounds }); } catch { /* retried next start */ }
    }
    win = widgetWindow({ ...bounds, minWidth: MIN_SIZE.width, minHeight: MIN_SIZE.height });
    placed = new Placed(win, bounds);

    win.once('ready-to-show', () => win.show());

    let saveTimer = null;
    const saveBounds = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (!win || win.isDestroyed()) return;
        try { store.setSettings({ bounds: calendarBounds() }); } catch { /* disk issue: not worth bothering the user */ }
      }, SAVE_BOUNDS_DELAY_MS);
    };
    win.on('moved', saveBounds);
    win.on('resized', saveBounds);

    win.loadFile(INDEX);
  }

  const areas = () => screen.getAllDisplays().map((d) => d.workArea);

  function besideCalendar(size) {
    const b = calendarBounds();
    return placeBeside(b, size, screen.getDisplayMatching(b).workArea, postits.bounds());
  }

  /** Opens and closes the sticky notes that are free on the desktop, as things are now. */
  function syncPostits() {
    if (!postits || quitting) return;
    if (look.tasksSide === 'free' && controller.getState().tasks) {
      postits.open(TODO, { file: INDEX, query: { view: 'todo' }, min: TODO_MIN, place: () => besideCalendar({ width: 250, height: 300 }) });
    } else closePostit(TODO);

    const notes = new Map(controller.getNotes().map((n) => [n.key, n]));
    for (const key of postits.keys()) {
      if (key === TODO || notes.has(key)) continue;
      closePostit(key);
      postits.save(key, null);
    }
    for (const [key, note] of notes) {
      // Written on another PC or on the phone: here it starts closed, whoever is looking.
      // One that someone sent is a closed letter: see note.js.
      const color = note.color || (look.note === 'none' ? '' : look.note);
      if (!postits.known(key)) postits.save(key, { folded: note.synced && !note.fresh, ...(color ? { color } : {}) });
      postits.open(key, { file: NOTE, min: NOTE_MIN, place: () => besideCalendar(NOTE_SIZE) });
      postits.send(key, 'note', { ...note, ...postits.view(key) });
    }
  }

  function closePostit(key) {
    const w = postits.window(key);
    if (w && !w.isDestroyed()) setEditing(w.webContents, false);
    postits.close(key);
  }

  function setEditing(webContents, value) {
    const key = postits?.keyOf(webContents);
    if (value) editing.set(webContents.id, !!key && key !== TODO); // a written note is saved at every letter
    else if (editing.delete(webContents.id) && !editing.size) updater?.editingDone();
  }

  /** @param {'note'|'list'} [kind] */
  function newNote(kind) {
    const key = controller.newNote(kind); // its window opens at once: see onNotes
    postits.window(key)?.once('ready-to-show', () => postits.window(key)?.focus());
  }

  /** @param {boolean} folded all closed, or all open and in sight */
  function foldAll(folded) {
    if (!folded) postits.showAll();
    postits.sendAll('fold', folded);
  }

  function lineUpPostits() {
    const b = calendarBounds();
    postits.move(lineUp(b, postits.bounds(), screen.getDisplayMatching(b).workArea));
    postits.showAll();
  }

  /** From its place beside the calendar to a window of its own, on the same spot. */
  async function detachTasks(rect) {
    const b = placed.get();
    if (['x', 'y', 'width', 'height'].every((k) => Number.isFinite(rect?.[k]))) {
      postits.save(TODO, {
        x: Math.round(b.x + rect.x) - 6,
        y: Math.round(b.y + rect.y) - 6,
        width: Math.max(TODO_MIN.width, Math.round(rect.width) + 12),
        height: Math.max(TODO_MIN.height, Math.round(rect.height) + 12),
        folded: false,
      });
    }
    await setLook({ tasksSide: 'free' });
  }

  async function attachTasks() {
    const { tasksSideBefore } = store.getSettings();
    await setLook({ tasksSide: TASKS_SIDES.includes(tasksSideBefore) && tasksSideBefore !== 'free' ? tasksSideBefore : 'same' });
    win.webContents.send('showTasks');
  }

  function calendarBounds() {
    const b = placed.get();
    return popped ? popped.rooms.reduce((r, room) => withRoom(r, room, -1), b) : b;
  }

  function planList() {
    const b = calendarBounds();
    planned = planRooms(b, { ...look, noteSize: store.getSettings().noteSize }, screen.getDisplayMatching(b).workArea, !!controller.getState().tasks);
    return planned;
  }

  /** Makes the window larger on one of the planned sides. */
  function openList(side) {
    const room = [planned?.events, planned?.tasks].find((r) => r && r.side === side);
    if (!room || popped?.rooms.some((r) => r.side === side)) return;
    popRooms([...(popped?.rooms ?? []), room]);
  }

  const noteRoom = () => planned?.tasks && popped?.rooms.find((r) => r.side === planned.tasks.side);
  const changeRoom = (room) => popRooms(popped.rooms.map((r) => (r.side === room.side ? room : r)));

  /** While the note changes size the window has all the room it may need, so that only the page moves. */
  function stretchNote() {
    const room = noteRoom();
    if (!room) return null;
    const b = calendarBounds();
    const longest = { ...room, size: Math.max(room.size, longestRoom(b, room.side, screen.getDisplayMatching(b).workArea)) };
    changeRoom(longest);
    return longest;
  }

  /** @param {{size?: number, tall?: number}|null} wanted what changes; null: the usual size */
  function sizeNote(wanted) {
    const room = noteRoom();
    if (!room) return null;
    store.setSettings({ noteSize: wanted ? noteSizeAfter(store.getSettings().noteSize, room.side, wanted) : null });
    const { tasks } = planList();
    if (tasks?.side !== room.side) return room;
    changeRoom(tasks);
    return tasks;
  }

  /** @param {string} [side] all of them without it */
  function closeList(side) {
    if (popped) popRooms(side ? popped.rooms.filter((r) => r.side !== side) : []);
    if (!popped) onListClosed?.();
  }

  function popRooms(rooms) {
    placed.set(rooms.reduce((b, room) => withRoom(b, room), calendarBounds()));
    popped = rooms.length ? { rooms } : null;
  }

  /** Before the window changes for another reason. */
  async function withListClosed() {
    if (!popped) return;
    await new Promise((resolve) => {
      onListClosed = resolve;
      win.webContents.send('closeList');
      setTimeout(resolve, LIST_CLOSES_IN_MS);
    });
    onListClosed = null;
    closeList();
  }

  async function chooseCredentials() {
    const r = await dialog.showOpenDialog(win, {
      title: S.chooseCredentials,
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    let text;
    try {
      const file = r.filePaths[0];
      if ((await fs.stat(file)).size > MAX_CREDENTIALS_BYTES) return { ok: false, error: S.badCredentials };
      text = await fs.readFile(file, 'utf8');
    } catch {
      return { ok: false, error: S.badCredentials };
    }
    return controller.loadCredentials(text);
  }

  function registerIpc() {
    const CALENDAR = 'calendar';
    /** Which of our pages asks: the calendar, the free to-do list, or the key of a note. */
    const pageOf = (sender) => (win && !win.isDestroyed() && sender === win.webContents ? CALENDAR : postits.keyOf(sender));
    const answer = (allowed, run) => async (event, ...args) => {
      const page = pageOf(event.sender);
      if (page === null || !allowed(page)) return BAD_REQUEST;
      try {
        return await run(page, event.sender, args);
      } catch {
        return BAD_REQUEST;
      }
    };
    /** For the calendar and the free to-do list. */
    const handle = (channel, fn) => ipcMain.handle(channel, answer((p) => p === CALENDAR || p === TODO, (_p, _s, args) => fn(...args)));
    /** For the windows of the sticky notes: fn gets the key first. */
    const handlePostit = (channel, fn) => ipcMain.handle(channel, answer((p) => p !== CALENDAR, (key, _s, args) => fn(key, ...args)));
    const handleNote = (channel, fn) => ipcMain.handle(channel, answer((p) => p !== CALENDAR && p !== TODO, (key, _s, args) => fn(key, ...args)));
    handle('getState', () => controller.getState());
    ipcMain.handle('getLook', answer(() => true, () => look));
    handle('planList', planList);
    handle('openList', openList);
    handle('closeList', closeList);
    handle('stretchNote', stretchNote);
    handle('sizeNote', sizeNote);
    ipcMain.handle('setEditing', answer(() => true, (_p, sender, [value]) => setEditing(sender, value === true)));
    handle('setMonth', (year, month0) => controller.setMonth(year, month0));
    handle('chooseCredentials', chooseCredentials);
    handle('signIn', () => controller.signIn());
    handle('create', (form, eventId) => controller.create(form, eventId));
    handle('update', (ev, form, scope) => controller.update(ev, form, scope));
    handle('remove', (ev, scope) => controller.remove(ev, scope));
    handle('addTask', (form) => controller.addTask(form));
    handle('updateTask', (task, form) => controller.updateTask(task, form));
    handle('setTaskDone', (task, done) => controller.setTaskDone(task, done));
    handle('removeTask', (task) => controller.removeTask(task));
    handle('openTasksPage', async () => { await shell.openExternal(controller.tasksPage()); });
    handle('signInForTasks', () => controller.signInForTasks());
    handle('refresh', () => controller.refresh());
    handle('detachTasks', detachTasks);
    handle('attachTasks', attachTasks);
    handlePostit('getPostit', (key) => ({ ...controller.getNotes().find((n) => n.key === key), ...postits.view(key) }));
    handlePostit('foldPostit', (key, folded, height) => postits.fold(key, folded === true, height));
    handleNote('writeNote', (key, text) => controller.writeNote(key, text));
    handleNote('colorNote', (key, color) => { if (NOTES.includes(color) && color !== 'none') postits.save(key, { color }); });
    handleNote('removeNote', (key) => controller.removeNote(key));
    ipcMain.handle('newNote', answer(() => true, () => { newNote(); })); // from a note, or from the to-do list
    handleNote('openNote', (key) => controller.openNote(key));
    handleNote('sendNote', (key, to) => controller.sendNote(key, to));
    ipcMain.handle('getPeople', answer(() => true, () => controller.getPeople()));
    ipcMain.handle('forgetPerson', answer(() => true, (_p, _s, [email]) => controller.forgetPerson(email)));
    handle('respond', (ev, reply) => controller.respond(ev, reply));
  }

  function tell(text) {
    if (win && !win.isDestroyed()) win.webContents.send('notice', text);
  }

  function notify({ title, body }) {
    if (!Notification.isSupported()) { tell(body); return; }
    const n = new Notification({ title, body, icon: ICON });
    n.on('click', showWindow);
    n.on('failed', () => tell(body)); // Windows refused it: say it in the widget
    notifications.push(n);
    if (notifications.length > KEPT_NOTIFICATIONS) notifications.shift();
    n.show();
  }

  const testReminder = () => notify({ title: S.reminderTitle, body: S.reminderTest });

  async function setSize(size) {
    if (!win || win.isDestroyed()) return;
    await withListClosed();
    const from = calendarBounds();
    const bounds = resizeAnchored(from, size, screen.getDisplayMatching(from).workArea);
    placed.set(bounds);
    showWindow();
    try { store.setSettings({ bounds }); } catch { /* still applied until the next start */ }
  }

  async function toggleTasks() {
    if (controller.getState().tasks) {
      await withListClosed();
      controller.turnOffTasks();
    } else if (!(await controller.turnOnTasks()) && win && !win.isDestroyed()) {
      showWindow();
      win.webContents.send('askTasks');
    }
    showTasksInMenu();
  }

  /** The tick follows the list, not the click; the choices about it can be made only with the list on. */
  function showTasksInMenu() {
    if (!menu) return;
    const on = !!controller.getState().tasks;
    menu.getMenuItemById('tasks').checked = on;
    for (const id of ['tasksSide', 'note', 'arrow']) menu.getMenuItemById(id).enabled = on;
    if (look.tasksSide === 'free') menu.getMenuItemById('arrow').enabled = false; // it opens the events only
  }

  /** @param {{background?: string, theme?: string, side?: string, tasksSide?: string, note?: string, arrow?: string}} patch */
  async function setLook(patch) {
    if (patch.side || patch.tasksSide || patch.arrow) await withListClosed();
    const before = look.tasksSide;
    look = { ...look, ...patch };
    const kept = patch.tasksSide === 'free' && before !== 'free' ? { tasksSideBefore: before } : {};
    try { store.setSettings({ ...patch, ...kept }); } catch { /* still applied until the next start */ }
    if (win && !win.isDestroyed()) win.webContents.send('look', look);
    postits.sendAll('look', look);
    for (const [key, value] of Object.entries(patch)) { // chosen with a button, too
      const item = menu.getMenuItemById(`${key}:${value}`);
      if (item) item.checked = true;
    }
    showTasksInMenu();
    syncPostits();
  }

  function createTray() {
    const choices = (key, values, labels) => values.map((v) => ({
      id: `${key}:${v}`, label: labels[v], type: 'radio', checked: v === look[key], click: () => setLook({ [key]: v }),
    }));
    const image = nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 });
    tray = new Tray(image);
    tray.setToolTip('Calendario');
    menu = Menu.buildFromTemplate([
      { label: S.tray.refresh, click: () => { controller.refresh(); updater?.checkNow(); } },
      {
        label: S.tray.size,
        submenu: Object.entries(SIZES).map(([k, size]) => ({ label: S.tray.sizes[k], click: () => setSize(size) })),
      },
      { label: S.tray.background, submenu: choices('background', BACKGROUNDS, S.tray.backgrounds) },
      { label: S.tray.theme, submenu: choices('theme', THEMES, S.tray.themes) },
      { label: S.tray.side, submenu: choices('side', SIDES, S.tray.sides) },
      { id: 'tasks', label: S.tray.tasks, type: 'checkbox', checked: !!controller.getState().tasks, click: toggleTasks },
      { id: 'tasksSide', label: S.tray.tasksSide, submenu: choices('tasksSide', TASKS_SIDES, S.tray.tasksSides) },
      { id: 'note', label: S.tray.note, submenu: choices('note', NOTES, S.tray.notes) },
      { id: 'arrow', label: S.tray.arrow, submenu: choices('arrow', ARROWS, S.tray.arrows) },
      {
        label: S.tray.postits,
        submenu: [
          { label: S.tray.newNote, click: () => newNote() },
          { label: S.tray.newList, click: () => newNote('list') },
          { type: 'separator' },
          { label: S.tray.openAll, click: () => foldAll(false) },
          { label: S.tray.closeAll, click: () => foldAll(true) },
          { label: S.tray.lineUp, click: lineUpPostits },
        ],
      },
      {
        label: S.tray.reminders,
        submenu: [
          ...REMINDER_MODES.map((v) => ({
            label: S.tray.reminderModes[v],
            type: 'radio',
            checked: v === toReminderMode(store.getSettings().reminders),
            click: () => { try { store.setSettings({ reminders: v }); } catch { /* disk issue: stays as it was */ } },
          })),
          { type: 'separator' },
          { label: S.tray.testReminder, click: testReminder },
        ],
      },
      {
        label: S.tray.autostart,
        type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
      },
      { label: S.tray.signOut, click: () => controller.signOut() },
      { type: 'separator' },
      { label: fmt(S.tray.version, { v: app.getVersion() }), enabled: false },
      { label: S.tray.quit, click: () => app.quit() },
    ]);
    showTasksInMenu();
    tray.setContextMenu(menu);
    tray.on('click', showWindow);
  }

  app.whenReady().then(() => {
    // Electron's own menu, never shown, would give the widget the shortcuts of a
    // browser: zoom, reload, full screen. They break its layout.
    Menu.setApplicationMenu(null);
    store = new Store(app.getPath('userData'), crypto);
    look = toLook(store.getSettings());

    // Start with Windows by default, once. Only for the installed app: in
    // development it would register the bare Electron binary.
    if (app.isPackaged && !store.getSettings().firstRunDone) {
      app.setLoginItemSettings({ openAtLogin: true });
      try { store.setSettings({ firstRunDone: true }); } catch { /* retried next start */ }
    }

    postits = new PostitWindows({ create: widgetWindow, store, areas });
    controller = createController({
      store,
      fetch: (url, init) => net.fetch(url, init), // system proxy settings apply
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      openExternal: (url) => shell.openExternal(url),
    });
    const reminders = createReminders({
      store, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, now: Date.now, notify,
    });
    const invites = createInvites({ store, now: Date.now, notify });
    controller.onState((state) => {
      if (win && !win.isDestroyed()) win.webContents.send('state', state);
      postits.send(TODO, 'state', state);
      syncPostits();
      reminders.check(state);
      invites.check(state);
      showTasksInMenu();
    });
    setInterval(() => reminders.check(controller.getState()), REMINDERS_EVERY_MS);

    controller.onNotes(syncPostits);
    controller.onArrival((name) => {
      const mode = toReminderMode(store.getSettings().reminders);
      if (mode !== 'off') notify({ title: mode === 'named' ? fmt(S.post.arrivedFrom, { name }) : S.post.arrived, body: S.post.openIt });
    });
    registerIpc();
    createWindow();
    createTray();
    controller.start();
    syncPostits();
    if (app.commandLine.hasSwitch('test-reminder')) testReminder(); // used by the Windows check

    if (app.isPackaged) {
      updater = createUpdater({
        updater: electronUpdater.autoUpdater,
        store,
        currentVersion: app.getVersion(),
        notify: tell,
        canInstall: (asked) => (asked ? ![...editing.values()].includes(false) : !editing.size),
      });
      // Once the widget is drawn, so that it can say what is going on.
      win.webContents.once('did-finish-load', () => updater.start());
    }

    powerMonitor.on('resume', () => controller.refresh());
    powerMonitor.on('shutdown', () => {
      quitting = true;
      app.quit();
    });
  });
}
