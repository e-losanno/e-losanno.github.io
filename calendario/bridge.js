// What preload.cjs and main.js are on the PC: gives the page its calendarApi.
// Everything runs in the page; there is no server of ours.
import { createCore } from './src/main/core.js';
import { toLook } from './src/shared/look.js';
import { CLIENT_ID } from './config.js';
import { createAccess } from './access.js';
import { PhoneStore } from './store.js';
import { gateCard, menuCard } from './cards.js';
import { watchNotes, unsaved } from './notes.js';
import { watchTouch } from './touch.js';
import { T } from './texts.js';

const LEFT_KEY = 'calendario.schermata';
const LEFT_MS = 10 * 60_000;
const PROBE_MS = 4_000;

const storage = window.localStorage;
const store = new PhoneStore(storage);
const redirectUri = new URL('./', location.href).href;
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const iPhone = /iPhone|iPad|iPod/.test(navigator.userAgent);

/** The page as it was before going to Google, once. */
const left = (() => {
  try {
    const v = JSON.parse(storage.getItem(LEFT_KEY));
    storage.removeItem(LEFT_KEY);
    return v && Date.now() - v.at < LEFT_MS && Number.isInteger(v.view?.year) && Number.isInteger(v.view?.month0) ? v : null;
  } catch { return null; }
})();
let readPage = () => null;
/** @type {''|'form'|'note'} */
let writing = '';

async function reachable() {
  if (navigator.onLine === false) return false;
  try {
    await fetch('https://www.googleapis.com/generate_204', { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(PROBE_MS) });
    return true;
  } catch { return false; }
}

const access = createAccess({
  storage, redirectUri, reachable, clientId: CLIENT_ID, hash: location.hash, texts: T,
  hidden: () => document.hidden,
  writing: () => writing,
  tasks: () => store.getSettings().tasks === true,
  leave(url, { quiet }) {
    core.keepNotes();
    try { storage.setItem(LEFT_KEY, JSON.stringify({ ...readPage(), at: Date.now() })); } catch { /* it opens on today, then */ }
    if (quiet) location.replace(url); // not a step to go back to
    else location.assign(url);
  },
});
if (location.hash) history.replaceState(null, '', redirectUri); // the key does not stay in the address

if (access.answer?.ok && (access.answer.tasks || !access.answer.quiet)) store.setSettings({ tasks: access.answer.tasks });

const core = createCore({
  store, access,
  fetch: (...a) => fetch(...a),
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  letters: false, // the notes sent by others are for the PC: taken here, they would not arrive there
  setTimer: (...a) => setInterval(...a),
  clearTimer: (id) => clearInterval(id),
  later: (...a) => setTimeout(...a),
  cancel: (id) => clearTimeout(id),
});
core.onState(({ calendars }) => access.remember(calendars.find((c) => c.primary)?.id));

let tellLook = () => {};
const look = () => toLook({ theme: store.getSettings().theme, background: 'solid' });
const problem = () => (access.answer && !access.answer.ok ? T.problems[access.answer.reason] : '');

/** Some browsers can add the icon with one tap. */
let install = null;
let canInstall = () => {};
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  install = () => { e.prompt(); };
  canInstall(install);
});

const nothing = async () => {};
window.calendarApi = {
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  getState: async () => core.getState(),
  onState: core.onState,
  getLook: async () => look(),
  onLook: (cb) => { tellLook = cb; },
  onNotice: (cb) => { if (problem()) cb(problem()); },
  setMonth: core.setMonth,
  signIn: core.signIn,
  create: core.create,
  update: core.update,
  remove: core.remove,
  respond: core.respond,
  refresh: core.refresh,
  getPeople: async () => core.getPeople(),
  // The lists open in the page, there are no windows here.
  planList: async () => ({ events: null, tasks: null }),
  openList: nothing, closeList: nothing,
  addTask: core.addTask,
  updateTask: core.updateTask,
  setTaskDone: core.setTaskDone,
  removeTask: core.removeTask,
  setEditing: async (v) => { writing = v ? 'form' : ''; },
  onCloseList() {}, onShowTasks() {}, onAskTasks() {},
  phone: {
    texts: T,
    left: () => left,
    onLeave: (cb) => { readPage = cb; },
    gate: (ui) => gateCard(ui, {
      installed, iPhone, problem, signIn: core.signIn,
      onInstall(can) { canInstall = can; if (install) can(install); },
    }),
    menu: (ui) => menuCard(ui, {
      theme: () => look().theme,
      setTheme(theme) {
        store.setSettings({ theme });
        tellLook(look());
        window.paintBar();
      },
      signedIn: () => access.missing() === null,
      unsaved: () => unsaved(core),
      notesShown: () => store.getSettings().showNotes !== false,
      showNotes(showNotes) { store.setSettings({ showNotes }); notes.showStrip(); },
      refresh: core.refresh,
      signOut() { core.signOut({ all: true }); store.clear(); },
    }),
  },
};

const notes = watchNotes({
  core, store, problem: () => (access.answer?.ok && !access.answer.quiet && !access.answer.tasks ? T.notes.refused : ''),
  onWriting(what) { writing = what; },
});
core.start();
watchTouch();

// Opened again after a while: what changed meanwhile, and a new key when the old one has ended.
const awake = () => { if (document.hidden) core.keepNotes(); else core.refresh(); };
document.addEventListener('visibilitychange', awake);
window.addEventListener('pageshow', (e) => { if (e.persisted) awake(); });
window.addEventListener('pagehide', core.keepNotes);
window.addEventListener('online', awake);

navigator.serviceWorker?.register('sw.js').catch(() => { /* only without internet it would be missed */ });
