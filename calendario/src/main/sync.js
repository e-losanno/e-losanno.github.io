import { OfflineError, ForbiddenError, NotFoundError } from './gcal.js';
import { AuthError } from './errors.js';
import { addDays, localDay, newEventId } from '../shared/events.js';
import { formToGoogleEvent, eventToForm, formToPatch, formToSeriesPatch, validateForm } from '../shared/form.js';
import { endBefore } from '../shared/recurrence.js';
import { mergeGuests } from '../shared/people.js';
import S from '../shared/strings.js';

/** @typedef {import('../shared/events.js').SyncState} SyncState */

const UPCOMING_DAYS = 60;
/** States in which the engine never talks to Google and never polls. */
/** The other people of an event are told of every change. */
const toldTo = (...lists) => (lists.some((l) => l?.length) ? { notify: 'all' } : {});
const sameGuests = (a, b) => a.length === b.length && a.every((e) => b.includes(e));
const IDLE = new Set(['setup', 'signin', 'auth']);

export class SyncEngine {
  #listeners = new Set();
  #started = false;
  #timer = null;
  #inflight = null;
  #again = false;
  #epoch = 0;
  #writing = false;

  constructor({ client, store, timeZone, now = Date.now, setTimer = setInterval, clearTimer = clearInterval, intervalMs = 60000 }) {
    this.client = client;
    this.store = store;
    this.timeZone = timeZone;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.intervalMs = intervalMs;
    const today = this.#today();
    /** @type {SyncState} */
    this.state = { status: 'ok', lastSync: null, events: [], calendars: [], range: { from: today, to: addDays(today, UPCOMING_DAYS) } };
  }

  /** @param {(state: SyncState) => void} cb @returns {() => void} unsubscribe */
  onChange(cb) {
    this.#listeners.add(cb);
    return () => this.#listeners.delete(cb);
  }

  /** Loads the cache, then refreshes and polls (unless signed out). Idempotent. */
  start() {
    if (this.#started) return this.#inflight || Promise.resolve();
    this.#started = true;
    let cache = null;
    try { cache = this.store.getCache(); } catch { /* unreadable cache: start empty */ }
    if (cache) {
      this.#set({
        events: Array.isArray(cache.events) ? cache.events : [],
        calendars: Array.isArray(cache.calendars) ? cache.calendars : [],
        lastSync: typeof cache.lastSync === 'number' ? cache.lastSync : null,
      });
    }
    if (IDLE.has(this.state.status)) return Promise.resolve();
    this.#startTimer();
    return this.refresh();
  }

  stop() {
    this.#started = false;
    this.#stopTimer();
  }

  /** Range the UI shows; the fetched range also always covers the next 60 days. */
  setRange(from, to) {
    this.#set({ range: { from, to } });
  }

  /** @param {'setup'|'signin'} status */
  setStatus(status) {
    this.#epoch++;
    this.#stopTimer();
    this.#set({ status });
  }

  resumeAfterSignIn() {
    this.#epoch++;
    this.#set({ status: 'ok' });
    if (!this.#started) return this.start();
    this.#startTimer();
    return this.#refresh(true);
  }

  /** Sign-out: stops polling, forgets events and calendars, empties the cache. */
  clear() {
    this.#epoch++;
    this.#stopTimer();
    try { this.store.setCache(null); } catch { /* disk issue: state is cleared anyway */ }
    this.#set({ events: [], calendars: [], lastSync: null });
  }

  /** Concurrent calls share one run. Never rejects. */
  refresh() {
    return this.#refresh(false);
  }

  /**
   * @param {import('../shared/form.js').EventForm} form
   * @param {string} eventId reuse the same id when retrying the same form, so the insert is idempotent
   */
  create(form, eventId = newEventId()) {
    const v = validateForm(form);
    if (!v.ok) return Promise.resolve(v);
    return this.#write(null, () => this.client.insertEvent({ ...formToGoogleEvent(form, this.timeZone), id: eventId }, toldTo(form.guests)));
  }

  /** @param {'this'|'all'} [scope] for an event of a series: only it, or the whole series */
  update(ev, form, scope = 'this') {
    const v = validateForm(form);
    if (!v.ok) return Promise.resolve(v);
    if (scope === 'all' && ev.seriesId) return this.#write(ev, () => this.#updateSeries(ev, form));
    return this.#write(ev, () => {
      const patch = formToPatch(eventToForm(ev, this.timeZone), form, this.timeZone);
      if (Object.keys(patch).length === 0 && !this.#newGuests(ev, form)) return null; // nothing changed: no API call, no refresh
      return this.#patch(ev, ev.id, patch, form);
    });
  }

  /** @returns {string[]|null} null: the same as before */
  #newGuests(ev, form) {
    return form.guests && !ev.from && !sameGuests(form.guests, (ev.guests || []).map((g) => g.email)) ? form.guests : null;
  }

  async #patch(ev, id, patch, form) {
    const guests = this.#newGuests(ev, form);
    // Read first: those who stay keep the answer they gave.
    const attendees = guests ? { attendees: mergeGuests((await this.client.getEvent(ev.calendarId, id))?.attendees || [], guests) } : {};
    await this.client.patchEvent(ev.calendarId, id, { ...patch, ...attendees }, { fromGmail: ev.fromGmail, ...toldTo(ev.guests, form.guests) });
  }

  /** Our answer to an invitation, for the whole series. @param {'accepted'|'tentative'|'declined'} answer */
  respond(ev, answer) {
    return this.#write(ev, async () => {
      const id = ev.seriesId || ev.id;
      const g = await this.client.getEvent(ev.calendarId, id);
      const attendees = (g?.attendees || []).map((a) => (a.self ? { ...a, responseStatus: answer } : a));
      await this.client.patchEvent(ev.calendarId, id, { attendees }, { notify: 'all' });
    });
  }

  /** @param {'this'|'following'|'all'} [scope] */
  remove(ev, scope = 'this') {
    if (scope === 'all' && ev.seriesId) return this.#write(ev, () => this.client.deleteEvent(ev.calendarId, ev.seriesId, toldTo(ev.guests, ev.from)));
    if (scope === 'following' && ev.seriesId) return this.#write(ev, () => this.#endSeries(ev));
    return this.#write(ev, () => this.client.deleteEvent(ev.calendarId, ev.id, { fromGmail: ev.fromGmail, ...toldTo(ev.guests, ev.from) }));
  }

  // --- internals ---

  async #updateSeries(ev, form) {
    const series = await this.client.getEvent(ev.calendarId, ev.seriesId);
    const day = series.start.date || localDay(Date.parse(series.start.dateTime), this.timeZone);
    const patch = formToSeriesPatch(eventToForm(ev, this.timeZone), form, day, this.timeZone);
    if (Object.keys(patch).length || this.#newGuests(ev, form)) await this.#patch(ev, ev.seriesId, patch, form);
  }

  /** Deletes an event of a series and all the later ones. */
  async #endSeries(ev) {
    const series = await this.client.getEvent(ev.calendarId, ev.seriesId);
    const at = ev.originalStart || ev.start;
    const first = series.start.date || series.start.dateTime;
    if (Date.parse(at) <= Date.parse(first)) await this.client.deleteEvent(ev.calendarId, ev.seriesId, toldTo(ev.guests, ev.from));
    else await this.client.patchEvent(ev.calendarId, ev.seriesId, { recurrence: endBefore(series.recurrence || [], at) }, toldTo(ev.guests));
  }

  #today() {
    return localDay(this.now(), this.timeZone);
  }

  #fetchRange() {
    const today = this.#today();
    const upTo = addDays(today, UPCOMING_DAYS);
    const { from, to } = this.state.range;
    return { from: from < today ? from : today, to: to > upTo ? to : upTo };
  }

  #set(patch) {
    this.state = { ...this.state, ...patch };
    for (const cb of [...this.#listeners]) {
      try { cb({ ...this.state }); } catch { /* a broken listener must not break syncing */ }
    }
  }

  #startTimer() {
    if (this.#timer !== null || !this.#started || IDLE.has(this.state.status)) return;
    this.#timer = this.setTimer(() => { this.refresh(); }, this.intervalMs);
  }

  #stopTimer() {
    if (this.#timer === null) return;
    this.clearTimer(this.#timer);
    this.#timer = null;
  }

  #goAuth() {
    this.#epoch++; // a fetch still in flight must not overwrite 'auth' or restart anything
    this.#stopTimer();
    if (this.state.status !== 'auth') this.#set({ status: 'auth' });
  }

  /** force: a run already in flight may predate the caller's change, so run again after it. */
  #refresh(force) {
    if (IDLE.has(this.state.status)) return Promise.resolve();
    if (this.#inflight) {
      if (force) this.#again = true;
      return this.#inflight;
    }
    this.#inflight = this.#loop().finally(() => { this.#inflight = null; });
    return this.#inflight;
  }

  async #loop() {
    for (;;) {
      this.#again = false;
      const range = this.#fetchRange();
      const applied = await this.#fetchOnce(range);
      if (IDLE.has(this.state.status)) return;
      if (this.#again) continue;
      if (!applied) return; // discarded by setStatus/clear/auth; resumeAfterSignIn forces a rerun
      const r = this.#fetchRange();
      if (r.from === range.from && r.to === range.to) return;
    }
  }

  /** @returns {Promise<boolean>} false when the result was discarded (status changed meanwhile) */
  async #fetchOnce({ from, to }) {
    const epoch = this.#epoch;
    try {
      const calendars = await this.client.listCalendars();
      const results = await Promise.allSettled(calendars.map((cal) => this.client.listEvents(cal, from, to, this.timeZone)));
      const errors = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
      const fatal = errors.find((e) => e instanceof AuthError) || errors.find((e) => e instanceof OfflineError);
      if (fatal) throw fatal;
      if (epoch !== this.#epoch) return false;
      // A calendar Google refuses to list this time (403, 404, bad data) keeps the events it had.
      const events = results.flatMap((r, i) => (r.status === 'fulfilled'
        ? r.value
        : this.state.events.filter((ev) => ev.calendarId === calendars[i].id)));
      const lastSync = this.now();
      this.#set({ status: 'ok', events, calendars, lastSync });
      try { this.store.setCache({ events, calendars, lastSync }); } catch { /* disk issue: keep running */ }
    } catch (e) {
      if (epoch !== this.#epoch) return false;
      // Forbidden on the calendar list: the Calendar API is off or access was withdrawn.
      // Retrying cannot help; "Riaccedi" explains what to do.
      if (e instanceof AuthError || e instanceof ForbiddenError) this.#goAuth();
      else if (this.state.status !== 'offline') this.#set({ status: 'offline' });
    }
    return true;
  }

  /**
   * @param {object|null} ev the event being changed (null for create)
   * @param {() => Promise<void>|null} call returns null when there is nothing to send
   */
  async #write(ev, call) {
    if (this.state.status !== 'ok') return { ok: false, error: S.needInternet };
    if (this.#writing) return { ok: false, error: S.busy };
    this.#writing = true; // held until the post-write refresh is done
    try {
      const pending = call();
      if (pending === null) return { ok: true };
      try {
        await pending;
      } catch (e) {
        return { ok: false, error: this.#writeError(e, ev) };
      }
      await this.#refresh(true);
      return { ok: true };
    } finally {
      this.#writing = false;
    }
  }

  #writeError(e, ev) {
    if (e instanceof NotFoundError) return S.gone;
    // Events created by Gmail refuse most changes, with a 403 or a 400.
    if (ev?.fromGmail && !(e instanceof OfflineError) && !(e instanceof AuthError)) return S.fromGmailReadonly;
    if (e instanceof ForbiddenError) return S.forbidden;
    if (e instanceof OfflineError) {
      if (this.state.status === 'ok') this.#set({ status: 'offline' });
      // create: the insert may have reached Google; a retry with the same id cannot duplicate it
      return ev ? S.needInternet : S.saveUncertain;
    }
    if (e instanceof AuthError) {
      this.#goAuth();
      return S.signInAgain;
    }
    return S.saveFailed;
  }
}
