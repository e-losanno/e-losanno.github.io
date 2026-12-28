// Sends sticky notes to other people and receives theirs. There is no server:
// a note travels as an invitation of Google Calendar, with its text in the
// properties that all the copies of an event share. The widget hides those
// events; who does not have the widget reads the text in Google Calendar.
import { addDays, localDay, newEventId, stripHtml } from '../shared/events.js';
import { NOTES } from '../shared/look.js';
import { toEmail, POSTIT_MARK } from '../shared/people.js';
import { MAX_TEXT } from './notes.js';
import { AuthError } from './errors.js';
import { ForbiddenError, OfflineError } from './google.js';
import { isBlank } from '../shared/checklist.js';
import S from '../shared/strings.js';

const DAY_MS = 86400000;
const LOOK_BACK_DAYS = 60;
const PIECE = 900; // Google allows 1024 characters for each property
const MAX_CLOSED = 20; // letters not opened yet: a flood stops here
const KEEP_IDS = 300;
/** What the widget of the other person writes in its answer: "it is on my desktop". */
const TAKEN = 'post-it ricevuto';
const NAME_MAX = 60;

const cleanName = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : '');
const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');

export class Post {
  #running = null;
  #epoch = 0;
  /** An attempt without an answer is repeated with the same id, so that it cannot arrive twice. */
  #attempts = new Map();

  /**
   * @param {object} deps
   * @param {import('./gcal.js').CalendarClient} deps.client
   * @param {import('./notes.js').NoteBook} deps.notes
   * @param {() => boolean} deps.online
   * @param {() => void} deps.onChange
   * @param {(from: string) => void} deps.onArrive
   */
  constructor({ client, store, notes, online, timeZone, now = Date.now, onChange, onArrive }) {
    Object.assign(this, { client, store, notes, online, timeZone, now, onChange, onArrive });
    const s = store.getPost();
    const list = (v) => (Array.isArray(v) ? v : []);
    this.data = {
      pc: typeof s.pc === 'string' ? s.pc : globalThis.crypto.randomUUID(),
      me: cleanName(s.me),
      /** @type {{email: string, name: string, known?: boolean}[]} known: letters go through without an email */
      people: list(s.people).filter((p) => toEmail(p?.email)),
      taken: list(s.taken),
      /** @type {{id: string, key: string, email: string, got: boolean}[]} */
      sent: list(s.sent),
    };
  }

  get book() {
    return { me: this.data.me, people: this.data.people.map(({ email, name }) => ({ email, name })) };
  }

  /** The last person a note was sent to. @returns {{name: string, got: boolean}|null} */
  sentOf(key) {
    const s = this.data.sent.findLast((x) => x.key === key);
    return s ? { name: this.#nameOf(s.email), got: s.got } : null;
  }

  /** @param {{email: string, name?: string, known?: boolean}} who */
  remember({ email, name = '', known = false }) {
    const mail = toEmail(email);
    if (!mail) return;
    const p = this.data.people.find((x) => x.email === mail);
    if (!p) this.data.people.push({ email: mail, name: cleanName(name), known });
    else {
      if (cleanName(name) && !p.name) p.name = cleanName(name);
      if (known) p.known = true;
    }
    this.#save();
  }

  forget(email) {
    this.data.people = this.data.people.filter((p) => p.email !== email);
    this.#save();
  }

  /** @returns {Promise<{ok: boolean, error?: string}>} */
  async send(key, { email, name, me }) {
    const text = this.notes.list.find((n) => n.key === key)?.text ?? '';
    const to = toEmail(email);
    if (isBlank(text)) return { ok: false, error: S.post.errEmpty };
    if (!to) return { ok: false, error: S.errEmail };
    if (cleanName(me)) this.data.me = cleanName(me);
    if (!this.data.me) return { ok: false, error: S.post.errMe };
    if (!this.online()) return { ok: false, error: S.needInternet };
    this.remember({ email: to, name });
    const what = JSON.stringify([key, to, text]);
    const id = this.#attempts.get(what) ?? newEventId();
    this.#attempts.set(what, id);
    const known = this.data.people.find((p) => p.email === to)?.known;
    try {
      await this.client.insertEvent({ ...this.#letter(text, to, this.store.getSettings().postits?.[key]?.color), id }, { notify: known ? 'none' : 'all' });
    } catch (e) {
      if (e instanceof OfflineError) return { ok: false, error: S.post.uncertain };
      return { ok: false, error: e instanceof AuthError ? S.signInAgain : e instanceof ForbiddenError ? S.post.refused : S.post.failed };
    }
    this.#attempts.delete(what);
    this.data.sent = [...this.data.sent, { id, key, email: to, got: false }].slice(-KEEP_IDS);
    this.#save();
    return { ok: true };
  }

  #letter(text, email, color) {
    const day = localDay(this.now(), this.timeZone);
    const shared = { [POSTIT_MARK]: '1', widgetFrom: this.data.me, ...(NOTES.includes(color) ? { widgetColor: color } : {}) };
    const chars = [...text]; // never cuts an emoji in two
    for (let i = 0, n = 0; i < chars.length; n++) {
      let piece = '';
      while (i < chars.length && piece.length + chars[i].length <= PIECE) piece += chars[i++];
      shared[`widgetText${n}`] = piece;
    }
    return {
      summary: `📌 Post-it: ${this.data.me}`,
      description: escapeHtml(text),
      start: { date: day },
      end: { date: addDays(day, 1) },
      transparency: 'transparent',
      guestsCanInviteOthers: false,
      reminders: { useDefault: false, overrides: [] },
      attendees: [{ email }],
      extendedProperties: { shared },
    };
  }

  /** Takes the letters that arrived, and sees which of ours were received. Never rejects. */
  check() {
    this.#running ??= this.#check().catch(() => { /* offline or refused: at the next round */ }).finally(() => { this.#running = null; });
    return this.#running;
  }

  async #check() {
    if (!this.online()) return;
    const epoch = this.#epoch;
    const items = await this.client.listLetters(new Date(this.now() - LOOK_BACK_DAYS * DAY_MS).toISOString());
    for (const g of items) {
      if (epoch !== this.#epoch) return;
      if (g.organizer?.self) await this.#ours(g);
      else await this.#theirs(g, epoch);
    }
  }

  /** Received there: its event has done its job and leaves both calendars. */
  async #ours(g) {
    const answers = (g.attendees || []).filter((a) => !a.self && !a.organizer);
    const got = answers.length > 0 && answers.every((a) => a.comment === TAKEN);
    if (!got && !answers.some((a) => a.responseStatus === 'declined')) return;
    const record = this.data.sent.find((s) => s.id === g.id);
    // Sent from another PC: that one should see the answer first.
    if (!record && this.now() - Date.parse(g.updated) < DAY_MS) return;
    if (record && got && !record.got) {
      record.got = true;
      this.remember({ email: record.email, known: true });
      this.onChange();
    }
    await this.client.deleteEvent('primary', g.id, { notify: 'none' });
  }

  async #theirs(g, epoch) {
    const self = (g.attendees || []).find((a) => a.self);
    if (!self || self.responseStatus === 'declined' || this.data.taken.includes(g.id)) return;
    const taker = g.extendedProperties?.private?.widgetTaken;
    if (taker && taker !== this.data.pc) return; // another PC of ours has it
    if (this.notes.list.filter((n) => n.fresh).length >= MAX_CLOSED) return;
    if (!taker) {
      // One PC only: the second to answer finds that the event has changed.
      const mine = await this.client.patchEvent('primary', g.id, {
        attendees: g.attendees.map((a) => (a.self ? { ...a, responseStatus: 'accepted', comment: TAKEN } : a)),
        extendedProperties: { private: { widgetTaken: this.data.pc } },
      }, { notify: 'none', etag: g.etag });
      if (!mine || epoch !== this.#epoch) return;
    }
    const shared = g.extendedProperties?.shared || {};
    const pieces = [];
    while (typeof shared[`widgetText${pieces.length}`] === 'string') pieces.push(shared[`widgetText${pieces.length}`]);
    const text = (pieces.join('') || stripHtml(g.description)).slice(0, MAX_TEXT);
    const email = toEmail(g.organizer?.email);
    this.remember({ email, name: shared.widgetFrom || g.organizer?.displayName, known: true });
    const from = this.#nameOf(email) || S.post.someone;
    this.notes.receive({ text: `${text}\n\n— ${from}`, from, color: NOTES.includes(shared.widgetColor) ? shared.widgetColor : '' });
    this.data.taken = [...this.data.taken, g.id].slice(-KEEP_IDS);
    this.#save();
    this.onArrive(from);
  }

  #nameOf(email) { return this.data.people.find((p) => p.email === email)?.name || email || ''; }

  /** Sign-out: the people belong to the account. */
  clear() {
    this.#epoch++;
    this.#attempts.clear();
    this.data = { pc: globalThis.crypto.randomUUID(), me: '', people: [], taken: [], sent: [] };
    this.#save();
  }

  #save() {
    try { this.store.setPost(this.data); } catch { /* disk issue: tried again at the next change */ }
  }
}
