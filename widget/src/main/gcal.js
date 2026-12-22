import { AuthError } from './oauth.js';
import { GoogleApi, OfflineError, ForbiddenError, NotFoundError } from './google.js';
import { toWidgetEvent, addDays, localMidnightMs, popupMinutes } from '../shared/events.js';

const BASE = 'https://www.googleapis.com/calendar/v3';

export { OfflineError, ForbiddenError, NotFoundError };

const enc = encodeURIComponent;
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

  async insertEvent(gEvent) {
    // 409: an event with this id already exists, i.e. a retry of an insert that went through.
    await this.request('POST', '/calendars/primary/events', { body: gEvent, okStatuses: [409] });
  }

  async patchEvent(calendarId, eventId, gEvent, { fromGmail = false } = {}) {
    await this.request('PATCH', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { body: gEvent, fromGmail });
  }

  async deleteEvent(calendarId, eventId, { fromGmail = false } = {}) {
    await this.request('DELETE', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { fromGmail, okStatuses: [404, 410] });
  }
}
