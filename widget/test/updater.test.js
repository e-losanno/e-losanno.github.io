import { test, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { createUpdater } from '../src/main/updater.js';
import S, { fmt } from '../src/shared/strings.js';

let u, settings, notices, editing, writingNote, checks;
const make = (version = '0.3.0') => createUpdater({
  updater: u,
  store: { getSettings: () => settings, setSettings: (p) => { settings = { ...settings, ...p }; } },
  currentVersion: version,
  notify: (text) => notices.push(text),
  canInstall: (asked) => !editing && (asked || !writingNote),
});
const flush = () => vi.advanceTimersByTimeAsync(5000);

beforeEach(() => {
  vi.useFakeTimers();
  settings = {}; notices = []; editing = writingNote = false; checks = 0;
  u = new EventEmitter();
  u.quitAndInstall = vi.fn();
  u.checkForUpdates = async () => { checks++; };
});
afterEach(() => vi.useRealTimers());

const found = (v) => { u.emit('update-available', { version: v }); u.emit('update-downloaded', { version: v }); };

test('downloads by itself, never installs while quitting (a Windows shutdown would cut it short)', () => {
  make();
  expect(u.autoDownload).toBe(true);
  expect(u.autoInstallOnAppQuit).toBe(false);
});

test('checks at start and once a day, silently; a new version waits for the next start', async () => {
  const up = make();
  up.start();
  expect(checks).toBe(1);
  found('0.4.0');
  await flush();
  expect(u.quitAndInstall).not.toHaveBeenCalled();
  expect(notices).toEqual([]);
  expect(settings.pendingUpdate).toBe('0.4.0');
  await vi.advanceTimersByTimeAsync(24 * 3600_000 + 300_000);
  expect(checks).toBe(2);
  up.stop();
  await vi.advanceTimersByTimeAsync(48 * 3600_000);
  expect(checks).toBe(2);
});

test('the next start installs the waiting version, once', async () => {
  settings = { pendingUpdate: '0.4.0' };
  make().start();
  found('0.4.0');
  await flush();
  expect(u.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true);
  expect(settings.triedUpdate).toBe('0.4.0');

  // It did not work: still the old version. No restart loop.
  u.removeAllListeners();
  make().start();
  found('0.4.0');
  await flush();
  expect(u.quitAndInstall).toHaveBeenCalledTimes(1);
});

test('switched on without internet: tries again soon, but does not restart the widget hours later', async () => {
  let offline = true;
  u.checkForUpdates = async () => { checks++; if (offline) { u.emit('error', new Error('x')); throw new Error('x'); } };
  settings = { pendingUpdate: '0.4.0' };
  make().start();
  await vi.advanceTimersByTimeAsync(301_000);
  expect(checks).toBe(2);
  await vi.advanceTimersByTimeAsync(3600_000);
  offline = false;
  await vi.advanceTimersByTimeAsync(300_000);
  found('0.4.0');
  await flush();
  expect(u.quitAndInstall).not.toHaveBeenCalled();
  expect(notices).toEqual([]);
});

test('after the update the marks are cleared', () => {
  settings = { pendingUpdate: '0.4.0', triedUpdate: '0.4.0', bounds: { x: 1 } };
  make('0.4.0').start();
  expect(settings).toEqual({ pendingUpdate: null, triedUpdate: null, bounds: { x: 1 } });
});

test('the menu downloads, tells the progress and installs', async () => {
  const up = make();
  up.checkNow();
  expect(checks).toBe(1);
  expect(notices.at(-1)).toBe(S.update.checking);
  u.emit('update-available', { version: '0.4.0' });
  u.emit('download-progress', { percent: 41.7 });
  expect(notices.at(-1)).toBe(fmt(S.update.downloading, { v: '0.4.0', p: 41 }));
  u.emit('update-downloaded', { version: '0.4.0' });
  expect(notices.at(-1)).toBe(fmt(S.update.installing, { v: '0.4.0' }));
  expect(u.quitAndInstall).not.toHaveBeenCalled(); // time to read it
  await flush();
  expect(u.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true);
});

test('the menu during a silent download only shows it; when already downloaded it installs', async () => {
  const up = make();
  up.start();
  u.emit('update-available', { version: '0.4.0' });
  up.checkNow();
  await flush();
  expect(checks).toBe(1);
  expect(notices.at(-1)).toBe(fmt(S.update.downloading, { v: '0.4.0', p: 0 }));
  u.emit('update-downloaded', { version: '0.4.0' });
  await flush();
  expect(u.quitAndInstall).toHaveBeenCalledTimes(1);

  u.removeAllListeners(); u.quitAndInstall.mockClear();
  const b = make();
  b.start(); found('0.5.0'); await flush();
  expect(u.quitAndInstall).not.toHaveBeenCalled();
  b.checkNow(); found('0.5.0'); await flush();
  expect(u.quitAndInstall).toHaveBeenCalledTimes(1);
});

test('one is waiting, but a newer one came out: the menu installs the newer', async () => {
  const up = make();
  up.start(); found('0.4.0'); await flush();
  up.checkNow();
  expect(checks).toBe(2);
  found('0.5.0');
  expect(notices.at(-1)).toBe(fmt(S.update.installing, { v: '0.5.0' }));
  await flush();
  expect(u.quitAndInstall).toHaveBeenCalledTimes(1);
});

test('one is waiting and there is no internet: the menu installs it, once; a failure is told, not repeated', async () => {
  const up = make();
  up.start(); found('0.4.0'); await flush();
  const e = new Error('offline');
  u.checkForUpdates = async () => { u.emit('error', e); throw e; };
  up.checkNow();
  await flush();
  expect(u.quitAndInstall).toHaveBeenCalledTimes(1);
  u.emit('error', new Error('the installer did not start'));
  await flush();
  expect(u.quitAndInstall).toHaveBeenCalledTimes(1);
  expect(notices.at(-1)).toBe(S.update.failed);
});

test('the cursor in a sticky note, that saves itself, does not hold back who asks from the menu', async () => {
  writingNote = true;
  const up = make();
  up.checkNow(); found('0.4.0'); await flush();
  expect(u.quitAndInstall).toHaveBeenCalledTimes(1);

  // By itself, at start, it does not close the note under the fingers.
  u.quitAndInstall.mockClear(); u.removeAllListeners();
  settings = { pendingUpdate: '0.4.0' };
  const b = make();
  b.start(); found('0.4.0'); await flush();
  expect(u.quitAndInstall).not.toHaveBeenCalled();
  writingNote = false;
  b.editingDone(); await flush();
  expect(u.quitAndInstall).toHaveBeenCalledTimes(1);
});

test('the menu says when there is nothing new, or when it fails', async () => {
  const up = make();
  up.checkNow();
  u.emit('update-not-available', { version: '0.3.0' });
  expect(notices.at(-1)).toBe(fmt(S.update.none, { v: '0.3.0' }));
  await flush();
  u.checkForUpdates = async () => { const e = new Error('offline'); u.emit('error', e); throw e; };
  up.checkNow();
  await flush();
  expect(notices.filter((n) => n === S.update.failed)).toHaveLength(1);
});

test('silent failures stay silent', async () => {
  u.checkForUpdates = async () => { const e = new Error('offline'); u.emit('error', e); throw e; };
  make().start();
  await flush();
  expect(notices).toEqual([]);
});

test('never closes the widget while an event is being written', async () => {
  const up = make();
  editing = true;
  up.checkNow();
  found('0.4.0');
  await flush();
  expect(u.quitAndInstall).not.toHaveBeenCalled();
  expect(notices.at(-1)).toBe(S.update.afterForm);
  editing = false;
  up.editingDone();
  await flush();
  expect(u.quitAndInstall).toHaveBeenCalledTimes(1);

  // A form opened in the last moment counts too.
  u.quitAndInstall.mockClear(); u.removeAllListeners();
  const b = make();
  b.checkNow(); found('0.4.0');
  editing = true;
  await flush();
  expect(u.quitAndInstall).not.toHaveBeenCalled();
});
