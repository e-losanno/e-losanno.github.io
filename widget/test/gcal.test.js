import { describe, it, expect } from 'vitest';
import { CalendarClient, OfflineError, ForbiddenError, NotFoundError } from '../src/main/gcal.js';
import { AuthError } from '../src/main/oauth.js';

const BASE = 'https://www.googleapis.com/calendar/v3';

function json(status, body) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function setup(handler) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  const tokens = { getAccessToken: async () => 'tok123' };
  return { client: new CalendarClient({ fetch, tokens }), calls };
}

const cal = { id: 'a@b.com', summary: 'A', color: '#111', accessRole: 'owner', primary: true };

describe('listCalendars', () => {
  it('keeps only selected calendars and maps fields', async () => {
    const { client, calls } = setup(() => json(200, { items: [
      { id: 'x', summary: 'X', backgroundColor: '#f00', selected: true, accessRole: 'reader' },
      { id: 'y', summary: 'Y', backgroundColor: '#0f0', selected: false, accessRole: 'owner' },
      { id: 'z', summary: 'Z', backgroundColor: '#00f', selected: true, accessRole: 'owner', primary: true, defaultReminders: [{ method: 'popup', minutes: 30 }, { method: 'email', minutes: 10 }] },
    ] }));
    const out = await client.listCalendars();
    expect(out).toEqual([
      { id: 'x', summary: 'X', color: '#f00', accessRole: 'reader', primary: false, popups: [] },
      { id: 'z', summary: 'Z', color: '#00f', accessRole: 'owner', primary: true, popups: [30] },
    ]);
    expect(calls[0].url).toBe(`${BASE}/users/me/calendarList?minAccessRole=freeBusyReader`);
  });
});

describe('listCalendars primary', () => {
  it('always keeps the primary calendar, even when not marked selected', async () => {
    const { client } = setup(() => json(200, { items: [
      { id: 'me@x', summary: 'Me', backgroundColor: '#f00', accessRole: 'owner', primary: true },
      { id: 'y', summary: 'Y', backgroundColor: '#0f0', selected: false, accessRole: 'owner' },
    ] }));
    expect((await client.listCalendars()).map((c) => c.id)).toEqual(['me@x']);
  });
});

describe('getColors', () => {
  it('is memoised on success', async () => {
    const { client, calls } = setup(() => json(200, { event: { 1: { background: '#abc' } } }));
    await client.getColors();
    const c = await client.getColors();
    expect(c.event['1'].background).toBe('#abc');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/colors`);
  });
});

describe('listEvents', () => {
  it('follows pages, sends bearer, computes time bounds', async () => {
    const { client, calls } = setup((url) => {
      if (url.includes('/colors')) return json(200, { event: { 12: { background: '#555' } } });
      if (!url.includes('pageToken')) {
        return json(200, { items: [{ id: 'e1', summary: 'one', colorId: '12', start: { date: '2026-12-01' }, end: { date: '2026-12-02' } }], nextPageToken: 'P2' });
      }
      return json(200, { items: [{ id: 'e2', start: { dateTime: '2026-12-02T10:00:00Z' }, end: { dateTime: '2026-12-02T11:00:00Z' } }] });
    });
    const out = await client.listEvents(cal, '2026-12-01', '2026-12-31', 'UTC');
    expect(out.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(out[0].color).toBe('#555');
    const evCalls = calls.filter((c) => c.url.includes('/events'));
    expect(evCalls).toHaveLength(2);
    const u = new URL(evCalls[0].url);
    expect(u.pathname).toBe('/calendar/v3/calendars/a%40b.com/events');
    expect(u.searchParams.get('singleEvents')).toBe('true');
    expect(u.searchParams.get('orderBy')).toBe('startTime');
    expect(u.searchParams.get('maxResults')).toBe('2500');
    expect(u.searchParams.get('timeMin')).toBe('2026-12-01T00:00:00.000Z');
    expect(u.searchParams.get('timeMax')).toBe('2027-01-01T00:00:00.000Z');
    expect(new URL(evCalls[1].url).searchParams.get('pageToken')).toBe('P2');
    for (const c of calls) expect(c.init.headers.Authorization).toBe('Bearer tok123');
  });

  it('skips malformed items instead of failing the whole calendar', async () => {
    const { client } = setup((url) => {
      if (url.includes('/colors')) return json(200, { event: {} });
      return json(200, { items: [
        { id: 'noend', start: { dateTime: '2026-12-02T10:00:00Z' } },
        { id: 'nostart', end: { date: '2026-12-02' } },
        { id: 'emptyend', start: { dateTime: '2026-12-02T10:00:00Z' }, end: {} },
        null,
        { id: 'good', start: { date: '2026-12-01' }, end: { date: '2026-12-02' } },
      ] });
    });
    expect((await client.listEvents(cal, '2026-12-01', '2026-12-31', 'UTC')).map((e) => e.id)).toEqual(['good']);
  });

  it('survives a colors failure and retries it next time', async () => {
    let colorsCalls = 0;
    const { client } = setup((url) => {
      if (url.includes('/colors')) { colorsCalls++; return json(500, {}); }
      return json(200, { items: [{ id: 'e', start: { date: '2026-12-01' }, end: { date: '2026-12-02' } }] });
    });
    expect(await client.listEvents(cal, '2026-12-01', '2026-12-01', 'UTC')).toHaveLength(1);
    await client.listEvents(cal, '2026-12-01', '2026-12-01', 'UTC');
    expect(colorsCalls).toBe(2);
  });
});

describe('write ops', () => {
  it('insertEvent posts JSON to primary', async () => {
    const { client, calls } = setup(() => json(200, { id: 'n' }));
    await client.insertEvent({ summary: 'hi' });
    expect(calls[0].url).toBe(`${BASE}/calendars/primary/events`);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(calls[0].init.body)).toEqual({ summary: 'hi' });
  });

  it('insertEvent treats 409 (duplicate id) as success and sends the id', async () => {
    const { client, calls } = setup(() => json(409, { error: { message: 'The requested identifier already exists.' } }));
    await expect(client.insertEvent({ id: 'abc', summary: 'hi' })).resolves.toBeUndefined();
    expect(JSON.parse(calls[0].init.body).id).toBe('abc');
  });

  it('patch and delete encode @ and #', async () => {
    const { client, calls } = setup(() => json(200, {}));
    await client.patchEvent('c@group#x', 'e@1#2', { summary: 's' });
    await client.deleteEvent('c@group#x', 'e@1#2');
    expect(calls[0].url).toBe(`${BASE}/calendars/c%40group%23x/events/e%401%232`);
    expect(calls[0].init.method).toBe('PATCH');
    expect(calls[1].init.method).toBe('DELETE');
    expect(calls[1].url).toBe(calls[0].url);
  });

  it('delete resolves on 204, 404 and 410', async () => {
    for (const s of [204, 404, 410]) {
      const { client } = setup(() => new Response(null, { status: s }));
      await expect(client.deleteEvent('c', 'e')).resolves.toBeUndefined();
    }
  });
});

describe('error mapping', () => {
  const run = (status, body) => setup(() => json(status, body)).client.patchEvent('c', 'e', {});

  it('401 -> AuthError', async () => { await expect(run(401, {})).rejects.toBeInstanceOf(AuthError); });
  it('403 -> ForbiddenError', async () => {
    const e = await run(403, {}).catch((x) => x);
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(e.fromGmail).toBe(false);
  });
  it('403 carries fromGmail', async () => {
    const { client } = setup(() => json(403, {}));
    const e = await client.patchEvent('c', 'e', {}, { fromGmail: true }).catch((x) => x);
    expect(e.fromGmail).toBe(true);
    const d = await client.deleteEvent('c', 'e', { fromGmail: true }).catch((x) => x);
    expect(d.fromGmail).toBe(true);
  });
  it('403 rate limit -> OfflineError (temporary), not ForbiddenError', async () => {
    for (const reason of ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded']) {
      const e = await run(403, { error: { code: 403, message: 'Rate Limit Exceeded', errors: [{ domain: 'usageLimits', reason }] } }).catch((x) => x);
      expect(e).toBeInstanceOf(OfflineError);
    }
  });
  it('404 -> NotFoundError', async () => { await expect(run(404, {})).rejects.toBeInstanceOf(NotFoundError); });
  it('429 and 5xx -> OfflineError', async () => {
    for (const s of [429, 500, 503]) await expect(run(s, {})).rejects.toBeInstanceOf(OfflineError);
  });
  it('400 -> plain Error with Google message', async () => {
    const e = await run(400, { error: { message: 'Bad range' } }).catch((x) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(OfflineError);
    expect(e.message).toBe('Bad range');
  });
  it('fetch rejection -> OfflineError', async () => {
    const client = new CalendarClient({ fetch: async () => { throw new TypeError('fail'); }, tokens: { getAccessToken: async () => 't' } });
    await expect(client.listCalendars()).rejects.toBeInstanceOf(OfflineError);
  });
  it('401 invalidates the token and retries once; success on the retry', async () => {
    const invalidated = [];
    let n = 0;
    const fetch = async (url, init) => {
      n++;
      if (n === 1) { expect(init.headers.Authorization).toBe('Bearer t1'); return json(401, {}); }
      expect(init.headers.Authorization).toBe('Bearer t2');
      return json(200, { items: [] });
    };
    let tok = 't1';
    const tokens = { getAccessToken: async () => tok, invalidate: (t) => { invalidated.push(t); tok = 't2'; } };
    const client = new CalendarClient({ fetch, tokens });
    await expect(client.listCalendars()).resolves.toEqual([]);
    expect(invalidated).toEqual(['t1']);
    expect(n).toBe(2);
  });
  it('401 twice -> AuthError after exactly one retry', async () => {
    let n = 0;
    const tokens = { getAccessToken: async () => 't', invalidate: () => {} };
    const client = new CalendarClient({ fetch: async () => { n++; return json(401, {}); }, tokens });
    await expect(client.listCalendars()).rejects.toBeInstanceOf(AuthError);
    expect(n).toBe(2);
  });
  it('a non-auth token refresh failure (network) -> OfflineError', async () => {
    const tokens = { getAccessToken: async () => { throw new TypeError('fetch failed'); } };
    const client = new CalendarClient({ fetch: async () => json(200, {}), tokens });
    await expect(client.listCalendars()).rejects.toBeInstanceOf(OfflineError);
  });
  it('AuthError from getAccessToken passes through', async () => {
    const client = new CalendarClient({ fetch: async () => json(200, {}), tokens: { getAccessToken: async () => { throw new AuthError(); } } });
    await expect(client.listCalendars()).rejects.toBeInstanceOf(AuthError);
  });
});
