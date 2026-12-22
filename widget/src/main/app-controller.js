// Wiring between the store, Google and the sync engine, kept free of Electron
// so it can be unit-tested. main.js only adds windows, dialogs, tray and IPC.
import { randomBytes } from 'node:crypto';
import { parseClientJson } from './credentials.js';
import {
  makePkce, buildAuthUrl, waitForCode as realWaitForCode, exchangeCode, TokenManager, MissingScopeError,
} from './oauth.js';
import { CalendarClient, ForbiddenError } from './gcal.js';
import { SyncEngine } from './sync.js';
import { TasksClient, TaskSync } from './tasks.js';
import { NoteBook, MAX_TEXT } from './notes.js';
import { Post } from './post.js';
import { gridRange } from '../shared/month.js';
import { localDay } from '../shared/events.js';
import { isColorId } from '../shared/colors.js';
import { REPEATS } from '../shared/recurrence.js';
import { toEmail } from '../shared/people.js';
import S from '../shared/strings.js';

const FETCH_TIMEOUT_MS = 20_000;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const BAD_INPUT = Object.freeze({ ok: false, error: S.saveFailed });

/** Adds a timeout signal to every request that does not carry its own. */
export function withTimeout(fetch, ms = FETCH_TIMEOUT_MS) {
  return (url, init = {}) => fetch(url, init.signal ? init : { ...init, signal: AbortSignal.timeout(ms) });
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const optional = (v, type) => v === undefined || v === null || typeof v === type;
const MAX_REMINDER_MIN = 40320; // Google's limit: four weeks
const isReminder = (r) => ['default', 'none', 'keep'].includes(r) ||
  (typeof r === 'string' && /^\d{1,5}$/.test(r) && Number(r) <= MAX_REMINDER_MIN);
const isForm = (f) => isObject(f) && typeof f.title === 'string' && typeof f.date === 'string' &&
  optional(f.endDate, 'string') && optional(f.allDay, 'boolean') && optional(f.startTime, 'string') &&
  optional(f.endTime, 'string') && optional(f.note, 'string') && (f.colorId === undefined || isColorId(f.colorId)) &&
  (f.reminder === undefined || isReminder(f.reminder)) && (f.repeat === undefined || REPEATS.includes(f.repeat)) &&
  (!f.repeatUntil || (typeof f.repeatUntil === 'string' && DAY.test(f.repeatUntil))) &&
  (f.guests === undefined || (Array.isArray(f.guests) && f.guests.length <= 50 && f.guests.every((e) => toEmail(e) === e && e)));
const isEvent = (ev) => isObject(ev) && typeof ev.id === 'string' && ev.id !== '' &&
  typeof ev.calendarId === 'string' && ev.calendarId !== '' &&
  optional(ev.seriesId, 'string') && optional(ev.originalStart, 'string');
// Google event ids: base32hex characters, 5 to 1024 long.
const isEventId = (id) => typeof id === 'string' && /^[0-9a-v]{5,1024}$/.test(id);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isTask = (t) => isObject(t) && [t.id, t.listId].every((v) => typeof v === 'string' && v !== '');
const isTaskForm = (f) => isObject(f) && typeof f.title === 'string' && optional(f.note, 'string') &&
  (!f.due || (typeof f.due === 'string' && DAY.test(f.due)));
const isMonth = (year, month0) => Number.isInteger(year) && year >= 1970 && year <= 9999 &&
  Number.isInteger(month0) && month0 >= 0 && month0 <= 11;

/**
 * @param {object} deps
 * @param {import('./store.js').Store} deps.store
 * @param {typeof fetch} deps.fetch
 * @param {string} deps.timeZone
 * @param {() => number} [deps.now]
 * @param {(url: string) => Promise<void>} deps.openExternal
 * @param {typeof setInterval} [deps.setTimer]
 * @param {typeof setTimeout} [deps.later]
 * @param {typeof clearInterval} [deps.clearTimer]
 * @param {typeof realWaitForCode} [deps.waitForCode] injectable for tests
 */
export function createController({
  store, fetch, timeZone, now = Date.now, openExternal,
  setTimer = setInterval, clearTimer = clearInterval, later = setTimeout, cancel = clearTimeout, waitForCode = realWaitForCode,
}) {
  const timedFetch = withTimeout(fetch);
  const readClient = () => {
    const c = store.getSecret('client');
    return c && typeof c.clientId === 'string' && typeof c.clientSecret === 'string' ? c : null;
  };
  const tokens = new TokenManager({
    fetch: timedFetch,
    // Read on each refresh, so credentials chosen later are picked up.
    client: {
      get clientId() { return readClient()?.clientId; },
      get clientSecret() { return readClient()?.clientSecret; },
    },
    loadTokens: async () => store.getSecret('tokens'),
    // A refresh that finishes after sign-out must not bring the tokens back.
    saveTokens: async (t) => { if (store.getSecret('tokens')) store.setSecret('tokens', t); },
    now,
  });
  const client = new CalendarClient({ fetch: timedFetch, tokens });
  const engine = new SyncEngine({ client, store, timeZone, now, setTimer, clearTimer });
  const listeners = new Set();
  const getState = () => ({ ...engine.state, tasks: tasks.state });
  const push = () => { for (const cb of [...listeners]) { try { cb(getState()); } catch { /* must not break syncing */ } } };
  const tasksClient = new TasksClient({ fetch: timedFetch, tokens });
  const noteListeners = new Set();
  const tellNotes = () => {
    const list = getNotes();
    for (const cb of [...noteListeners]) { try { cb(list); } catch { /* must not break syncing */ } }
  };
  const getNotes = () => notes.list.map((n) => ({ ...n, sent: post.sentOf(n.key) }));
  const notes = new NoteBook({
    client: tasksClient,
    store,
    online: () => engine.state.status === 'ok' && tasks.on && !tasks.state.error,
    onChange: tellNotes,
    later,
    cancel,
  });
  const tasks = new TaskSync({
    client: tasksClient,
    store,
    online: () => engine.state.status === 'ok',
    onChange: push,
    onRead: () => { notes.sync(); },
    setTimer,
    clearTimer,
  });
  engine.onChange(push);
  const arrivals = new Set();
  const post = new Post({
    client, store, notes, timeZone, now,
    online: () => engine.state.status === 'ok',
    onChange: tellNotes,
    onArrive: (from) => { for (const cb of [...arrivals]) { try { cb(from); } catch { /* must not break syncing */ } } },
  });
  let checked = null;
  engine.onChange(({ status, lastSync }) => { // with every round of the calendar
    if (status !== 'ok' || lastSync === checked || lastSync === null) return;
    checked = lastSync;
    post.check();
  });

  /** The loopback listener of the sign-in in progress, if any. */
  let pendingSignIn = null;

  /** Anything unexpected becomes a plain "could not save" for the user. */
  async function guarded(fn) {
    try {
      return await fn();
    } catch {
      return BAD_INPUT;
    }
  }

  function setMonthRange(year, month0) {
    const { from, to } = gridRange(year, month0);
    engine.setRange(from, to);
  }

  /** @param {{needTasks?: boolean}} [o] needTasks: only with the permission for the to-do list */
  async function signIn({ needTasks = false } = {}) {
    const c = readClient();
    if (!c) return { ok: false, error: S.badCredentials };
    pendingSignIn?.close();
    const state = randomBytes(16).toString('hex');
    const { verifier, challenge } = makePkce();
    const w = waitForCode({ state, timeoutMs: SIGN_IN_TIMEOUT_MS });
    pendingSignIn = w;
    try {
      const redirectUri = await w.ready;
      await openExternal(buildAuthUrl({ clientId: c.clientId, redirectUri, challenge, state, tasks: needTasks || tasks.on }));
      const { code } = await w.result;
      const t = await exchangeCode({
        fetch: timedFetch, clientId: c.clientId, clientSecret: c.clientSecret, code, verifier, redirectUri, needTasks, now,
      });
      if (pendingSignIn !== w) return { ok: false }; // superseded meanwhile
      // One read with the new tokens before keeping them: a disabled Calendar API
      // would otherwise leave an empty calendar that never syncs.
      const probe = new CalendarClient({ fetch: timedFetch, tokens: { getAccessToken: async () => t.access_token } });
      try {
        await probe.listCalendars();
      } catch (e) {
        if (pendingSignIn !== w) return { ok: false };
        return { ok: false, error: e instanceof ForbiddenError ? S.apiDisabled : S.signInFailed };
      }
      if (pendingSignIn !== w) return { ok: false };
      store.setSecret('tokens', t);
      pendingSignIn = null;
      await engine.resumeAfterSignIn();
      await tasks.refresh(true);
      return { ok: true };
    } catch (e) {
      // Closed by a newer sign-in or by sign-out: not an error to show.
      if (pendingSignIn !== w || e?.message === 'closed') return { ok: false };
      return { ok: false, error: e instanceof MissingScopeError ? S.missingScope : S.signInFailed };
    } finally {
      w.close();
      if (pendingSignIn === w) pendingSignIn = null;
    }
  }

  return {
    /** Picks the initial status, shows the current month and starts syncing when signed in. */
    start() {
      const [y, m] = localDay(now(), timeZone).split('-').map(Number);
      setMonthRange(y, m - 1);
      if (!readClient()) engine.setStatus('setup');
      else if (!store.getSecret('tokens')) engine.setStatus('signin');
      return Promise.all([engine.start(), tasks.start()]);
    },

    stop() {
      engine.stop();
      tasks.stop();
      notes.stop();
      pendingSignIn?.close();
      pendingSignIn = null;
    },

    getState() {
      return getState();
    },

    /** @returns {() => void} unsubscribe */
    onState(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    async setMonth(year, month0) {
      if (!isMonth(year, month0)) return BAD_INPUT;
      setMonthRange(year, month0);
      await engine.refresh();
    },

    async loadCredentials(jsonText) {
      let c;
      try {
        if (typeof jsonText !== 'string') throw new Error('not text');
        c = parseClientJson(jsonText);
      } catch {
        return { ok: false, error: S.badCredentials };
      }
      // A sign-in still waiting in the browser belongs to the previous client.
      pendingSignIn?.close();
      pendingSignIn = null;
      try {
        store.setSecret('client', c);
        // Tokens belong to the previous client, if any.
        store.clearSecret('tokens');
      } catch {
        return { ok: false, error: S.saveFailed };
      }
      engine.clear();
      tasks.clear();
      notes.clear();
      post.clear();
      engine.setStatus('signin');
      return { ok: true };
    },

    signIn: () => signIn(),

    signOut() {
      pendingSignIn?.close();
      pendingSignIn = null;
      engine.clear();
      tasks.clear();
      notes.clear();
      post.clear();
      engine.setStatus(readClient() ? 'signin' : 'setup');
      try { store.clearSecret('tokens'); } catch { /* the engine is signed out anyway */ }
      return { ok: true };
    },

    async create(form, eventId) {
      if (!isForm(form) || !isEventId(eventId)) return BAD_INPUT;
      for (const email of form.guests || []) post.remember({ email });
      return guarded(() => engine.create(form, eventId));
    },

    async update(ev, form, scope = 'this') {
      if (!isEvent(ev) || !isForm(form) || !['this', 'all'].includes(scope)) return BAD_INPUT;
      for (const email of form.guests || []) post.remember({ email });
      return guarded(() => engine.update(ev, form, scope));
    },

    async remove(ev, scope = 'this') {
      if (!isEvent(ev) || !['this', 'following', 'all'].includes(scope)) return BAD_INPUT;
      return guarded(() => engine.remove(ev, scope));
    },

    /** The answer to an invitation. */
    async respond(ev, answer) {
      if (!isEvent(ev) || !['accepted', 'tentative', 'declined'].includes(answer)) return BAD_INPUT;
      return guarded(() => engine.respond(ev, answer));
    },

    async refresh() {
      await engine.refresh();
      await tasks.refresh();
    },

    // --- to-do list ---

    /** Turns the list on with the permissions there are. @returns {Promise<boolean>} false: they are not enough */
    async turnOnTasks() {
      await tasks.turnOn();
      if (!tasks.state?.error) return true;
      tasks.turnOff();
      return false;
    },

    turnOffTasks() { tasks.turnOff(); },

    /** Signs in again, asking for the to-do list too. The calendar keeps its access if this fails. */
    async signInForTasks() {
      const r = await signIn({ needTasks: true });
      if (!r.ok) return r;
      await tasks.turnOn();
      return tasks.state?.error ? { ok: false, error: S.tasks.apiDisabled } : r;
    },

    /** Where Google Tasks is enabled for the user's own project. */
    tasksPage() {
      const project = /^(\d+)-/.exec(readClient()?.clientId || '')?.[1];
      return `https://console.cloud.google.com/apis/library/tasks.googleapis.com${project ? `?project=${project}` : ''}`;
    },

    async addTask(form) {
      if (!isTaskForm(form)) return BAD_INPUT;
      if (!form.title.trim()) return { ok: false, error: S.tasks.errTitle };
      return guarded(() => tasks.add(form));
    },

    async updateTask(task, form) {
      if (!isTask(task) || !isTaskForm(form)) return BAD_INPUT;
      if (!form.title.trim()) return { ok: false, error: S.tasks.errTitle };
      return guarded(() => tasks.update(task, form));
    },

    async setTaskDone(task, done) {
      if (!isTask(task) || typeof done !== 'boolean') return BAD_INPUT;
      return guarded(() => tasks.setDone(task, done));
    },

    async removeTask(task) {
      if (!isTask(task)) return BAD_INPUT;
      return guarded(() => tasks.remove(task));
    },

    // --- sticky notes ---

    getNotes,
    onNotes(cb) {
      noteListeners.add(cb);
      return () => noteListeners.delete(cb);
    },
    /** @returns {string} its key */
    newNote() { return notes.create(); },
    writeNote(key, text) {
      if (typeof text === 'string' && text.length <= MAX_TEXT) notes.write(key, text);
    },
    removeNote(key) { notes.remove(key); },
    openNote(key) { notes.open(key); },

    // --- other people ---

    getPeople() { return post.book; },
    forgetPerson(email) { if (typeof email === 'string') post.forget(email); },
    /** @param {{email: string, name?: string, me?: string}} to */
    async sendNote(key, to) {
      if (!isObject(to) || typeof to.email !== 'string' || !optional(to.name, 'string') || !optional(to.me, 'string')) return BAD_INPUT;
      const r = await guarded(() => post.send(key, to));
      if (r.ok) tellNotes();
      return r;
    },
    /** @param {(from: string) => void} cb a sticky note arrived */
    onArrival(cb) {
      arrivals.add(cb);
      return () => arrivals.delete(cb);
    },
  };
}
