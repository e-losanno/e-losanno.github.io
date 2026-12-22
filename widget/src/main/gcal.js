import { AuthError } from './oauth.js';
import { toWidgetEvent, addDays, localMidnightMs, popupMinutes } from '../shared/events.js';

const BASE = 'https://www.googleapis.com/calendar/v3';

export class OfflineError extends Error {
  constructor(message = 'Offline') {
    super(message);
    this.name = 'OfflineError';
  }
}

export class ForbiddenError extends Error {
  constructor(message = 'Forbidden', { fromGmail = false } = {}) {
    super(message);
    this.name = 'ForbiddenError';
    this.fromGmail = fromGmail;
  }
}

export class NotFoundError extends Error {
  constructor(message = 'Not found') {
    super(message);
    this.name = 'NotFoundError';
  }
}

const enc = encodeURIComponent;
/** 403 reasons that only mean "slow down": temporary, like a 429. */
const RATE_LIMITS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded']);

export class CalendarClient {
  constructor({ fetch, tokens }) {
    this.fetch = fetch;
    this.tokens = tokens;
    this.colors = null;
  }

  async #token() {
    try {
      return await this.tokens.getAccessToken();
    } catch (e) {
      if (e instanceof AuthError) throw e;
      throw new OfflineError(); // token endpoint unreachable, 429 or 5xx
    }
  }

  async #request(method, path, opts = {}) {
    const token = await this.#token();
    const res = await this.#send(method, path, token, opts);
    if (res.status !== 401) return this.#handle(res, opts);
    // The access token may have been revoked before its expiry: get a new one and try once more.
    this.tokens.invalidate?.(token);
    const retry = await this.#send(method, path, await this.#token(), opts);
    return this.#handle(retry, opts);
  }

  async #send(method, path, token, { query, body }) {
    let url = BASE + path;
    if (query) url += '?' + new URLSearchParams(query).toString();
    const headers = { Authorization: `Bearer ${token}` };
    const init = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    try {
      return await this.fetch(url, init);
    } catch {
      throw new OfflineError();
    }
  }

  async #handle(res, { fromGmail = false, okStatuses = [] }) {
    if (res.ok || okStatuses.includes(res.status)) {
      if (res.status === 204 || okStatuses.includes(res.status)) return null;
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }
    let message = `Google Calendar ${res.status}`;
    let reasons = [];
    try {
      const data = JSON.parse(await res.text());
      if (data?.error?.message) message = data.error.message;
      if (Array.isArray(data?.error?.errors)) reasons = data.error.errors.map((x) => x?.reason);
    } catch { /* non-JSON error body */ }
    if (res.status === 401) throw new AuthError();
    if (res.status === 403 && reasons.some((r) => RATE_LIMITS.has(r))) throw new OfflineError(message);
    if (res.status === 403) throw new ForbiddenError(message, { fromGmail });
    if (res.status === 404) throw new NotFoundError(message);
    if (res.status === 429 || res.status >= 500) throw new OfflineError(message);
    throw new Error(message);
  }

  async listCalendars() {
    const data = await this.#request('GET', '/users/me/calendarList', { query: { minAccessRole: 'freeBusyReader' } });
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
    const data = await this.#request('GET', '/colors');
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
      const data = await this.#request('GET', `/calendars/${enc(cal.id)}/events`, { query });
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
    return this.#request('GET', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
  }

  async insertEvent(gEvent) {
    // 409: an event with this id already exists, i.e. a retry of an insert that went through.
    await this.#request('POST', '/calendars/primary/events', { body: gEvent, okStatuses: [409] });
  }

  async patchEvent(calendarId, eventId, gEvent, { fromGmail = false } = {}) {
    await this.#request('PATCH', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { body: gEvent, fromGmail });
  }

  async deleteEvent(calendarId, eventId, { fromGmail = false } = {}) {
    await this.#request('DELETE', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { fromGmail, okStatuses: [404, 410] });
  }
}
