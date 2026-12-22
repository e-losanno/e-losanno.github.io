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
import { SIZES, MIN_SIZE, resizeAnchored, planRooms, withRoom } from './placement.js';
import { BACKGROUNDS, THEMES, SIDES, TASKS_SIDES, NOTES, ARROWS, toLook } from '../shared/look.js';
import S, { fmt } from '../shared/strings.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(here, '..', 'preload', 'preload.cjs');
const INDEX = path.join(here, '..', 'renderer', 'index.html');
const ICON = path.join(here, '..', '..', 'build', 'icon.png');

const SAVE_BOUNDS_DELAY_MS = 500;
const LIST_CLOSES_IN_MS = 1000;
const REMINDERS_EVERY_MS = 20_000;
const KEPT_NOTIFICATIONS = 20;
const MAX_CREDENTIALS_BYTES = 64 * 1024;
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
  let editing = false;
  /** Where the events and the to-do list go, as last asked by the page. */
  let planned = null;
  /** While they are open outside the calendar: their rooms, and the window without and with them. */
  let popped = null;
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

  function createWindow() {
    win = new BrowserWindow({
      ...savedBounds(),
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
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

    // A desktop widget: it never stays minimised (Win+D, minimise shortcuts).
    win.on('minimize', () => win.restore());

    // Windows log-off or shutdown: let the window close so the session can end.
    win.on('session-end', () => { quitting = true; });

    // Closing (Alt+F4) only hides it; "Esci" in the tray quits.
    win.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      win.hide();
    });

    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    win.loadFile(INDEX);
  }

  function calendarBounds() {
    const b = win.getBounds();
    return popped ? popped.rooms.reduce((r, room) => withRoom(r, room, -1), b) : b;
  }

  function planList() {
    const b = calendarBounds();
    planned = planRooms(b, look, screen.getDisplayMatching(b).workArea, !!controller.getState().tasks);
    return planned;
  }

  /** Makes the window larger on one of the planned sides. */
  function openList(side) {
    const room = [planned?.events, planned?.tasks].find((r) => r && r.side === side);
    if (!room || popped?.rooms.some((r) => r.side === side)) return;
    popRooms(popped?.closed ?? win.getBounds(), [...(popped?.rooms ?? []), room]);
  }

  /** @param {string} [side] all of them without it */
  function closeList(side) {
    if (popped) {
      const now = win.getBounds();
      const still = ['x', 'y', 'width', 'height'].every((k) => now[k] === popped.open[k]);
      // Exactly as it was, unless moved meanwhile: roundings must not add up.
      popRooms(still ? popped.closed : calendarBounds(), side ? popped.rooms.filter((r) => r.side !== side) : []);
    }
    if (!popped) onListClosed?.();
  }

  function popRooms(closed, rooms) {
    win.setBounds(rooms.reduce((b, room) => withRoom(b, room), closed));
    popped = rooms.length ? { rooms, closed, open: win.getBounds() } : null;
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
    const handle = (channel, fn) => {
      ipcMain.handle(channel, async (event, ...args) => {
        if (!win || win.isDestroyed() || event.sender !== win.webContents) return BAD_REQUEST;
        try {
          return await fn(...args);
        } catch {
          return BAD_REQUEST;
        }
      });
    };
    handle('getState', () => controller.getState());
    handle('getLook', () => look);
    handle('planList', planList);
    handle('openList', openList);
    handle('closeList', closeList);
    handle('setEditing', (value) => {
      editing = value === true;
      if (!editing) updater?.editingDone();
    });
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
    const from = win.getBounds();
    const bounds = resizeAnchored(from, size, screen.getDisplayMatching(from).workArea);
    win.setBounds(bounds);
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
  }

  /** @param {{background?: string, theme?: string, side?: string, tasksSide?: string, note?: string, arrow?: string}} patch */
  async function setLook(patch) {
    if (patch.side || patch.tasksSide || patch.arrow) await withListClosed();
    look = { ...look, ...patch };
    try { store.setSettings(patch); } catch { /* still applied until the next start */ }
    if (win && !win.isDestroyed()) win.webContents.send('look', look);
  }

  function createTray() {
    const choices = (key, values, labels) => values.map((v) => ({
      label: labels[v], type: 'radio', checked: v === look[key], click: () => setLook({ [key]: v }),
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

    // The same menu with the right button on the widget. On the title, which
    // moves the window, Windows would open its own menu instead.
    const popup = () => menu.popup({ window: win });
    win.webContents.on('context-menu', (_e, { isEditable }) => { if (!isEditable) popup(); });
    win.on('system-context-menu', (e) => { e.preventDefault(); popup(); });
  }

  app.whenReady().then(() => {
    store = new Store(app.getPath('userData'), crypto);
    look = toLook(store.getSettings());

    // Start with Windows by default, once. Only for the installed app: in
    // development it would register the bare Electron binary.
    if (app.isPackaged && !store.getSettings().firstRunDone) {
      app.setLoginItemSettings({ openAtLogin: true });
      try { store.setSettings({ firstRunDone: true }); } catch { /* retried next start */ }
    }

    controller = createController({
      store,
      fetch: (url, init) => net.fetch(url, init), // system proxy settings apply
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      openExternal: (url) => shell.openExternal(url),
    });
    const reminders = createReminders({
      store, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, now: Date.now, notify,
    });
    controller.onState((state) => {
      if (win && !win.isDestroyed()) win.webContents.send('state', state);
      reminders.check(state);
      showTasksInMenu();
    });
    setInterval(() => reminders.check(controller.getState()), REMINDERS_EVERY_MS);

    registerIpc();
    controller.start();
    createWindow();
    createTray();
    if (app.commandLine.hasSwitch('test-reminder')) testReminder(); // used by the Windows check

    if (app.isPackaged) {
      updater = createUpdater({
        updater: electronUpdater.autoUpdater,
        store,
        currentVersion: app.getVersion(),
        notify: tell,
        canInstall: () => !editing,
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
