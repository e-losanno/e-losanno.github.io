import { AuthError } from './errors.js';
import { GoogleApi, OfflineError, ForbiddenError, NotFoundError } from './google.js';
import { POSTIT_MARK } from '../shared/people.js';
import { toWidgetEvent, addDays, localMidnightMs, popupMinutes } from '../shared/events.js';

const BASE = 'https://www.googleapis.com/calendar/v3';

export { OfflineError, ForbiddenError, NotFoundError };

const enc = encodeURIComponent;
const told = (notify) => (notify ? { query: { sendUpdates: notify } } : {});

export class CalendarClient extends GoogleApi {
  constructor({ fetch, tokens }) {
    super({ fetch, tokens, base: BASE });
    this.colors = null;
  }

  async listCalendars() {
    const data = await this.request('GET', '/users/me/calendarList', { query: { minAccessRole: 'freeBusyReader' } });
    return (data?.items || [])
      .filter((i) => i.selected === true || i.primary === true)
      .map((i) => ({
        id: i.id,
        summary: i.summaryOverride || i.summary || i.id,
        color: i.backgroundColor,
        accessRole: i.accessRole,
        primary: !!i.primary,
        popups: popupMinutes(i.defaultReminders),
      }));
  }

  async getColors() {
    if (this.colors) return this.colors;
    const data = await this.request('GET', '/colors');
    this.colors = data || { event: {} };
    return this.colors;
  }

  async listEvents(cal, from, to, timeZone) {
    let colors;
    try {
      colors = await this.getColors();
    } catch (e) {
      if (e instanceof AuthError) throw e;
      colors = { event: {} };
    }
    const timeMin = new Date(localMidnightMs(from, timeZone)).toISOString();
    const timeMax = new Date(localMidnightMs(addDays(to, 1), timeZone)).toISOString();
    const out = [];
    let pageToken;
    do {
      const query = { singleEvents: 'true', orderBy: 'startTime', maxResults: '2500', timeMin, timeMax };
      if (pageToken) query.pageToken = pageToken;
      const data = await this.request('GET', `/calendars/${enc(cal.id)}/events`, { query });
      for (const g of data?.items || []) {
        if (g?.extendedProperties?.shared?.[POSTIT_MARK]) continue; // a sticky note on its way: see post.js
        try {
          out.push(toWidgetEvent(g, cal, colors));
        } catch { /* malformed item (e.g. no end): skip it, keep the rest */ }
      }
      pageToken = data?.nextPageToken;
    } while (pageToken);
    return out;
  }

  getEvent(calendarId, eventId) {
    return this.request('GET', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
  }

  /** Events that carry a sticky note, also those Google keeps aside because it does not know the sender. */
  async listLetters(timeMin) {
    const query = { sharedExtendedProperty: `${POSTIT_MARK}=1`, showHiddenInvitations: 'true', maxResults: '250', timeMin };
    const data = await this.request('GET', '/calendars/primary/events', { query });
    return (data?.items || []).filter((g) => typeof g?.id === 'string' && g.status !== 'cancelled');
  }

  // notify is for the other people of the event: 'all' tells them by email too.

  async insertEvent(gEvent, { notify } = {}) {
    // 409: an event with this id already exists, i.e. a retry of an insert that went through.
    await this.request('POST', '/calendars/primary/events', { body: gEvent, okStatuses: [409], ...told(notify) });
  }

  /** @returns {Promise<object|null>} null: it is no longer the one with that etag */
  patchEvent(calendarId, eventId, gEvent, { fromGmail = false, notify, etag } = {}) {
    return this.request('PATCH', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { body: gEvent, fromGmail, ...told(notify), ...(etag ? { etag, okStatuses: [412] } : {}) });
  }

  async deleteEvent(calendarId, eventId, { fromGmail = false, notify } = {}) {
    await this.request('DELETE', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { fromGmail, okStatuses: [404, 410], ...told(notify) });
  }
}
