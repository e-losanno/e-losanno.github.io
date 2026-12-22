// Keeps the installed app up to date from the public releases. Kept free of
// Electron so it can be unit-tested: main.js passes electron-updater in.
//
// A new version is downloaded in silence and installed at the next start, or
// right away when the user asks from the tray menu.
import S, { fmt } from '../shared/strings.js';

const DAY_MS = 24 * 3600_000;
const RETRY_MS = 5 * 60_000;
const START_MS = 15 * 60_000; // still "at start": a PC just switched on may be offline at first
const READ_NOTICE_MS = 2500;

/**
 * @param {object} deps
 * @param {import('electron-updater').AppUpdater} deps.updater
 * @param {{getSettings: () => object, setSettings: (patch: object) => void}} deps.store
 * @param {string} deps.currentVersion
 * @param {(text: string) => void} deps.notify shows a line in the widget
 * @param {(asked: boolean) => boolean} deps.canInstall false while something is being written;
 *   when the user asked for the update, only what would be lost counts
 */
export function createUpdater({ updater, store, currentVersion, notify, canInstall }) {
  updater.autoDownload = true;
  // Quitting may be Windows shutting down, which would cut the installer short.
  updater.autoInstallOnAppQuit = false;

  let asked = false; // the user is waiting for an answer
  let checking = false;
  let downloading = null; // version
  let ready = null; // version
  let installAtStart = null;
  let wantInstall = false;
  let installing = false;
  let fallback = null; // version already here, for when a newer one cannot be looked for
  let lastCheck = 0; // last one that got an answer
  let timer = null;

  const save = (patch) => { try { store.setSettings(patch); } catch { /* disk issue: only delays the update */ } };
  const tell = (text) => { if (asked) notify(text); };

  function failed() {
    downloading = null;
    if (fallback) {
      ready = fallback;
      fallback = null;
      install();
      return;
    }
    if (installing) return; // the same failure, told twice
    tell(S.update.failed);
    asked = false;
  }

  async function check() {
    if (checking || downloading) return;
    checking = true;
    try {
      await updater.checkForUpdates();
      lastCheck = Date.now();
    } catch {
      failed();
    } finally {
      checking = false;
    }
  }

  function install() {
    if (installing) return;
    wantInstall = true;
    if (!canInstall(asked)) {
      tell(S.update.afterForm);
      return;
    }
    notify(fmt(S.update.installing, { v: ready }));
    installing = true;
    setTimeout(() => {
      installing = false;
      if (!canInstall(asked)) {
        tell(S.update.afterForm);
        return;
      }
      save({ triedUpdate: ready });
      wantInstall = false;
      updater.quitAndInstall(true, true); // silent, and open the widget again
    }, READ_NOTICE_MS);
  }

  updater.on('update-available', ({ version }) => {
    downloading = version;
    ready = fallback = null; // back at once when this version is already on disk
    tell(fmt(S.update.downloading, { v: version, p: 0 }));
  });
  updater.on('download-progress', ({ percent }) => {
    tell(fmt(S.update.downloading, { v: downloading, p: Math.floor(percent) }));
  });
  updater.on('update-not-available', () => {
    fallback = null;
    tell(fmt(S.update.none, { v: currentVersion }));
    asked = false;
  });
  updater.on('update-downloaded', ({ version }) => {
    downloading = null;
    ready = version;
    save({ pendingUpdate: version });
    if (asked || installAtStart === version) install();
  });
  updater.on('error', failed);

  return {
    start() {
      const { pendingUpdate, triedUpdate } = store.getSettings();
      if (pendingUpdate === currentVersion) save({ pendingUpdate: null, triedUpdate: null });
      // A version that already failed to install is not tried again at every start.
      else if (pendingUpdate && pendingUpdate !== triedUpdate) installAtStart = pendingUpdate;
      const started = Date.now();
      timer = setInterval(() => {
        if (Date.now() - started > START_MS) installAtStart = null;
        if (Date.now() - lastCheck >= DAY_MS) check();
      }, RETRY_MS);
      check();
    },

    stop() {
      clearInterval(timer);
    },

    /** From the tray menu: tells what happens and installs as soon as possible. */
    checkNow() {
      asked = true;
      if (installing) return;
      if (downloading) tell(fmt(S.update.downloading, { v: downloading, p: 0 }));
      else {
        fallback = ready; // a newer one may have come out meanwhile
        notify(S.update.checking);
        check();
      }
    },

    /** The user closed the event form. */
    editingDone() {
      if (wantInstall && ready) install();
    },
  };
}
