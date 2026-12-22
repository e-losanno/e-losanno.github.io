import { describe, it, expect, vi, afterEach } from 'vitest';
import { createController, withTimeout } from '../src/main/app-controller.js';
import { gridRange } from '../src/shared/month.js';
import S from '../src/shared/strings.js';

const TZ = 'Europe/Rome';
const NOW = Date.parse('2026-11-30T10:00:00Z');
const CLIENT = { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'sec' };
const TOKENS = { access_token: 'at', refresh_token: 'rt', expires_at: NOW + 3600_000 };
const GOOD_JSON = JSON.stringify({ installed: { client_id: CLIENT.clientId, client_secret: CLIENT.clientSecret } });

const flush = () => new Promise((r) => setImmediate(r));
const json = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

function memStore(secrets = {}) {
  const data = { secrets: { ...secrets }, settings: {}, cache: null };
  return {
    data,
    getSecret: vi.fn((n) => (n in data.secrets ? structuredClone(data.secrets[n]) : null)),
    setSecret: vi.fn((n, v) => { data.secrets[n] = structuredClone(v); }),
    clearSecret: vi.fn((n) => { delete data.secrets[n]; }),
    getSettings: vi.fn(() => ({ ...data.settings })),
    setSettings: vi.fn((p) => { data.settings = { ...data.settings, ...p }; }),
    getNotes: () => [],
    getPost: () => ({}),
    setPost: () => {},
    setNotes: () => {},
    getCache: vi.fn(() => data.cache),
    setCache: vi.fn((c) => { data.cache = c; }),
  };
}

const SCOPES = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events';

/** Fake Google: token endpoint + one calendar with one event. */
function fakeGoogle({ scope = SCOPES, calendarList = null } = {}) {
  const calls = [];
  const fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const u = new URL(url);
    if (u.href === 'https://oauth2.googleapis.com/token') {
      return json(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 3600, scope });
    }
    if (u.pathname.endsWith('/users/me/calendarList')) {
      if (calendarList) return calendarList();
      return json(200, { items: [{ id: 'primary', summary: 'Io', backgroundColor: '#123456', accessRole: 'owner', primary: true, selected: true }] });
    }
    if (u.pathname.endsWith('/colors')) return json(200, { event: {} });
    if (init.method === 'PATCH') return json(200, {});
    if (init.method === 'DELETE') return { ok: true, status: 204, json: async () => null, text: async () => '' };
    if (u.pathname.endsWith('/events')) {
      return json(200, { items: [{ id: 'e1', summary: 'Dentista', start: { dateTime: '2026-12-10T16:00:00+01:00' }, end: { dateTime: '2026-12-10T17:00:00+01:00' } }] });
    }
    return json(404, {});
  });
  return { fetch, calls };
}

const controllers = [];
function make({ secrets = {}, fetch = fakeGoogle().fetch, ...rest } = {}) {
  const store = memStore(secrets);
  const timers = new Set();
  const c = createController({
    store,
    fetch,
    timeZone: TZ,
    now: () => NOW,
    openExternal: vi.fn(async () => {}),
    setTimer: vi.fn(() => { const id = Symbol('t'); timers.add(id); return id; }),
    clearTimer: vi.fn((id) => timers.delete(id)),
    ...rest,
  });
  controllers.push(c);
  return { c, store, timers };
}

afterEach(() => {
  for (const c of controllers.splice(0)) c.stop();
});

describe('withTimeout', () => {
  it('adds an AbortSignal when none is given, keeps a given one', async () => {
    const inner = vi.fn(async () => 'r');
    const f = withTimeout(inner, 20000);
    expect(await f('https://x/', { method: 'GET' })).toBe('r');
    expect(inner.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(inner.mock.calls[0][1].method).toBe('GET');
    await f('https://x/');
    expect(inner.mock.calls[1][1].signal).toBeInstanceOf(AbortSignal);
    const own = new AbortController().signal;
    await f('https://x/', { signal: own });
    expect(inner.mock.calls[2][1].signal).toBe(own);
  });
});

describe('startup', () => {
  it("status 'setup' with no client secret, range = current month grid, no network", async () => {
    const g = fakeGoogle();
    const { c } = make({ fetch: g.fetch });
    await c.start();
    const s = c.getState();
    expect(s.status).toBe('setup');
    expect(s.range).toEqual(gridRange(2026, 10));
    expect(g.fetch).not.toHaveBeenCalled();
  });

  it("status 'signin' with client but no tokens", async () => {
    const g = fakeGoogle();
    const { c } = make({ secrets: { client: CLIENT }, fetch: g.fetch });
    await c.start();
    expect(c.getState().status).toBe('signin');
    expect(g.fetch).not.toHaveBeenCalled();
  });

  it("with client and tokens it starts syncing → 'ok', every request has a timeout signal", async () => {
    const g = fakeGoogle();
    const { c, timers } = make({ secrets: { client: CLIENT, tokens: TOKENS }, fetch: g.fetch });
    await c.start();
    const s = c.getState();
    expect(s.status).toBe('ok');
    expect(s.events.map((e) => e.id)).toEqual(['e1']);
    expect(timers.size).toBe(1);
    expect(g.calls.length).toBeGreaterThan(0);
    for (const call of g.calls) expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(g.calls[0].init.headers.Authorization).toBe('Bearer at');
  });

  it('onState receives pushes; unsubscribe stops them', async () => {
    const { c } = make({ secrets: { client: CLIENT, tokens: TOKENS } });
    const seen = [];
    const off = c.onState((s) => seen.push(s.status));
    await c.start();
    expect(seen).toContain('ok');
    off();
    const n = seen.length;
    c.signOut();
    expect(seen.length).toBe(n);
  });
});

describe('loadCredentials', () => {
  it('bad JSON → {ok:false, error: S.badCredentials}, nothing saved', async () => {
    const { c, store } = make();
    await c.start();
    expect(await c.loadCredentials('not json')).toEqual({ ok: false, error: S.badCredentials });
    expect(await c.loadCredentials(JSON.stringify({ web: {} }))).toEqual({ ok: false, error: S.badCredentials });
    expect(await c.loadCredentials(42)).toEqual({ ok: false, error: S.badCredentials });
    expect(store.setSecret).not.toHaveBeenCalled();
    expect(c.getState().status).toBe('setup');
  });

  it("good JSON → saves client secret, status 'signin'", async () => {
    const { c, store } = make();
    await c.start();
    expect(await c.loadCredentials(GOOD_JSON)).toEqual({ ok: true });
    expect(store.data.secrets.client).toEqual(CLIENT);
    expect(c.getState().status).toBe('signin');
  });

  it('a store failure (encryption unavailable) is reported, not thrown', async () => {
    const { c, store } = make();
    store.setSecret.mockImplementation(() => { throw new Error('no safeStorage'); });
    await c.start();
    expect(await c.loadCredentials(GOOD_JSON)).toEqual({ ok: false, error: S.saveFailed });
    expect(c.getState().status).toBe('setup');
  });
});

/** Plays the browser: follows the auth URL's redirect_uri with a code and the same state. */
function browserThatApproves(sink) {
  return vi.fn(async (authUrl) => {
    const p = new URL(authUrl).searchParams;
    sink.push(p);
    const back = new URL(p.get('redirect_uri'));
    back.searchParams.set('code', 'the-code');
    back.searchParams.set('state', p.get('state'));
    const res = await globalThis.fetch(back);
    await res.text();
  });
}

describe('signIn', () => {
  it('happy path through the real loopback: exchanges the code, saves tokens, resumes syncing', async () => {
    const g = fakeGoogle();
    const seen = [];
    const { c, store } = make({ secrets: { client: CLIENT }, fetch: g.fetch, openExternal: browserThatApproves(seen) });
    await c.start();
    const r = await c.signIn();
    expect(r).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    const p = seen[0];
    expect(p.get('client_id')).toBe(CLIENT.clientId);
    expect(p.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(p.get('state')).toMatch(/^[0-9a-f]{32}$/);
    const tokenCall = g.calls.find((x) => x.url === 'https://oauth2.googleapis.com/token');
    const body = new URLSearchParams(tokenCall.init.body);
    expect(body.get('code')).toBe('the-code');
    expect(body.get('redirect_uri')).toBe(p.get('redirect_uri'));
    expect(body.get('code_verifier')).toHaveLength(64);
    expect(tokenCall.init.signal).toBeInstanceOf(AbortSignal);
    expect(store.data.secrets.tokens).toEqual({ access_token: 'at2', refresh_token: 'rt2', expires_at: NOW + 3600_000 });
    expect(c.getState().status).toBe('ok');
    expect(c.getState().events.map((e) => e.id)).toEqual(['e1']);
  });

  it('uses a fresh random state each time', async () => {
    const states = [];
    const waitForCode = vi.fn(({ state }) => {
      states.push(state);
      return { ready: Promise.resolve('http://127.0.0.1:1'), result: Promise.reject(new Error('denied')), close: vi.fn() };
    });
    const { c } = make({ secrets: { client: CLIENT }, waitForCode });
    await c.start();
    await c.signIn();
    await c.signIn();
    expect(states).toHaveLength(2);
    for (const s of states) expect(s).toMatch(/^[0-9a-f]{32}$/);
    expect(states[0]).not.toBe(states[1]);
    expect(waitForCode.mock.calls[0][0].timeoutMs).toBe(5 * 60_000);
  });

  it('a failed sign-in returns {ok:false, error} and saves nothing', async () => {
    const waitForCode = () => ({ ready: Promise.resolve('http://127.0.0.1:1'), result: Promise.reject(new Error('timeout')), close() {} });
    const { c, store } = make({ secrets: { client: CLIENT }, waitForCode });
    await c.start();
    expect(await c.signIn()).toEqual({ ok: false, error: S.signInFailed });
    expect(store.data.secrets.tokens).toBeUndefined();
    expect(c.getState().status).toBe('signin');
  });

  it('without client credentials it fails with S.badCredentials', async () => {
    const waitForCode = vi.fn();
    const { c } = make({ waitForCode });
    await c.start();
    expect(await c.signIn()).toEqual({ ok: false, error: S.badCredentials });
    expect(waitForCode).not.toHaveBeenCalled();
  });

  it('a second signIn closes the pending one first; the superseded call reports no error', async () => {
    const pending = [];
    const waitForCode = vi.fn(() => {
      let fail;
      const result = new Promise((_, rej) => { fail = rej; });
      const w = { ready: Promise.resolve('http://127.0.0.1:1'), result, close: vi.fn(() => fail(new Error('closed'))) };
      pending.push(w);
      return w;
    });
    const { c } = make({ secrets: { client: CLIENT }, waitForCode });
    await c.start();
    const first = c.signIn();
    await flush();
    const second = c.signIn();
    expect(pending[0].close).toHaveBeenCalled();
    expect(await first).toEqual({ ok: false });
    pending[1].close();
    expect(await second).toEqual({ ok: false });
  });
});

describe('signIn checks what Google granted before saving the tokens', () => {
  it('partial consent (a box not ticked) → S.missingScope, no tokens saved', async () => {
    const g = fakeGoogle({ scope: 'https://www.googleapis.com/auth/calendar.events' });
    const { c, store } = make({ secrets: { client: CLIENT }, fetch: g.fetch, openExternal: browserThatApproves([]) });
    await c.start();
    expect(await c.signIn()).toEqual({ ok: false, error: S.missingScope });
    expect(store.data.secrets.tokens).toBeUndefined();
    expect(c.getState().status).toBe('signin');
  });

  it('Calendar API disabled (403 on the probe) → S.apiDisabled, no tokens saved', async () => {
    const g = fakeGoogle({ calendarList: () => json(403, { error: { code: 403, message: 'Google Calendar API has not been used in project 1 before or it is disabled.', errors: [{ reason: 'accessNotConfigured' }] } }) });
    const { c, store } = make({ secrets: { client: CLIENT }, fetch: g.fetch, openExternal: browserThatApproves([]) });
    await c.start();
    expect(await c.signIn()).toEqual({ ok: false, error: S.apiDisabled });
    expect(store.data.secrets.tokens).toBeUndefined();
    expect(c.getState().status).toBe('signin');
    const probe = g.calls.find((x) => x.url.includes('/users/me/calendarList'));
    expect(probe.init.headers.Authorization).toBe('Bearer at2');
  });

  it('offline during the probe → S.signInFailed, no tokens saved', async () => {
    const g = fakeGoogle({ calendarList: () => { throw new TypeError('fetch failed'); } });
    const { c, store } = make({ secrets: { client: CLIENT }, fetch: g.fetch, openExternal: browserThatApproves([]) });
    await c.start();
    expect(await c.signIn()).toEqual({ ok: false, error: S.signInFailed });
    expect(store.data.secrets.tokens).toBeUndefined();
  });

  it('the strings are the agreed Italian texts', () => {
    expect(S.missingScope).toBe('Nella pagina di Google spunta tutte le caselle (o «Seleziona tutto») e riprova.');
    expect(S.apiDisabled).toBe('Attiva «Google Calendar API» nel tuo progetto Google Cloud (Guida 1, parte B) e riprova.');
  });
});

describe('loadCredentials during a sign-in', () => {
  it('closes the pending sign-in, which then reports no error and saves nothing', async () => {
    const pending = [];
    const waitForCode = vi.fn(() => {
      let fail;
      const result = new Promise((_, rej) => { fail = rej; });
      const w = { ready: Promise.resolve('http://127.0.0.1:1'), result, close: vi.fn(() => fail(new Error('closed'))) };
      pending.push(w);
      return w;
    });
    const { c, store } = make({ secrets: { client: CLIENT }, waitForCode });
    await c.start();
    const first = c.signIn();
    await flush();
    expect(await c.loadCredentials(GOOD_JSON)).toEqual({ ok: true });
    expect(pending[0].close).toHaveBeenCalled();
    expect(await first).toEqual({ ok: false });
    expect(store.data.secrets.tokens).toBeUndefined();
    expect(c.getState().status).toBe('signin');
  });
});

describe('signOut', () => {
  it('clears state and goes to signin synchronously, then deletes the tokens', async () => {
    const { c, store, timers } = make({ secrets: { client: CLIENT, tokens: TOKENS } });
    await c.start();
    expect(c.getState().events).toHaveLength(1);
    const order = [];
    c.onState((s) => order.push(`state:${s.status}:${s.events.length}`));
    store.clearSecret.mockImplementation((n) => { order.push(`clear:${n}`); delete store.data.secrets[n]; });
    c.signOut();
    expect(c.getState()).toMatchObject({ status: 'signin', events: [], calendars: [], lastSync: null });
    expect(order).toEqual(['state:ok:0', 'state:signin:0', 'clear:tokens']);
    expect(store.data.secrets.tokens).toBeUndefined();
    expect(store.data.secrets.client).toEqual(CLIENT);
    expect(store.data.cache).toBeNull();
    expect(timers.size).toBe(0);
  });
});

describe('signOut without credentials', () => {
  it("stays in 'setup' when no client credentials were ever chosen", async () => {
    const { c, store } = make();
    await c.start();
    expect(c.getState().status).toBe('setup');
    c.signOut();
    expect(c.getState().status).toBe('setup');
    expect(store.clearSecret).toHaveBeenCalledWith('tokens');
  });
});

describe('signOut during a token refresh', () => {
  it('the refreshed token is not written back after sign-out', async () => {
    const g = fakeGoogle();
    let release;
    const gate = new Promise((r) => { release = r; });
    const fetch = vi.fn(async (url, init) => {
      if (String(url) === 'https://oauth2.googleapis.com/token') await gate;
      return g.fetch(url, init);
    });
    const expired = { ...TOKENS, expires_at: NOW - 1 };
    const { c, store } = make({ secrets: { client: CLIENT, tokens: expired }, fetch });
    const started = c.start();
    await flush();
    c.signOut();
    release();
    await started;
    await flush();
    expect(store.data.secrets.tokens).toBeUndefined();
    expect(c.getState().status).toBe('signin');
  });
});

describe('setMonth', () => {
  it('sets the grid range of that month and refreshes', async () => {
    const g = fakeGoogle();
    const { c } = make({ secrets: { client: CLIENT, tokens: TOKENS }, fetch: g.fetch });
    await c.start();
    const n = g.calls.length;
    await c.setMonth(2027, 1);
    expect(c.getState().range).toEqual(gridRange(2027, 1));
    expect(g.calls.length).toBeGreaterThan(n);
  });

  it('rejects bad arguments without throwing', async () => {
    const { c } = make({ secrets: { client: CLIENT, tokens: TOKENS } });
    await c.start();
    const before = c.getState().range;
    for (const args of [['2027', 1], [2027, 12], [2027, -1], [2027.5, 1], [NaN, 0], []]) {
      expect(await c.setMonth(...args)).toEqual({ ok: false, error: S.saveFailed });
    }
    expect(c.getState().range).toEqual(before);
  });
});

describe('writes', () => {
  const form = { title: 'Dentista', date: '2026-12-10', endDate: '2026-12-10', allDay: false, startTime: '16:00', endTime: '17:00', note: '' };
  const ev = { id: 'e1', calendarId: 'primary', title: 'Dentista', start: '2026-12-10T15:00:00.000Z', end: '2026-12-10T16:00:00.000Z', allDay: false, color: '#123456', note: '', location: '', canEdit: true, fromGmail: false };

  it('create passes the given eventId to Google', async () => {
    const g = fakeGoogle();
    const { c } = make({ secrets: { client: CLIENT, tokens: TOKENS }, fetch: g.fetch });
    await c.start();
    expect(await c.create(form, 'abcdefghij0123456789abcdef')).toEqual({ ok: true });
    const post = g.calls.find((x) => x.init.method === 'POST' && x.url.includes('/calendars/primary/events'));
    expect(JSON.parse(post.init.body).id).toBe('abcdefghij0123456789abcdef');
  });

  it('update and remove go through to Google', async () => {
    const g = fakeGoogle();
    const { c } = make({ secrets: { client: CLIENT, tokens: TOKENS }, fetch: g.fetch });
    await c.start();
    expect(await c.update(ev, { ...form, title: 'Medico' })).toEqual({ ok: true });
    expect(g.calls.some((x) => x.init.method === 'PATCH')).toBe(true);
    expect(await c.remove(ev)).toEqual({ ok: true });
    expect(g.calls.some((x) => x.init.method === 'DELETE')).toBe(true);
  });

  it('bad arguments → {ok:false, error:S.saveFailed}, no request', async () => {
    const g = fakeGoogle();
    const { c } = make({ secrets: { client: CLIENT, tokens: TOKENS }, fetch: g.fetch });
    await c.start();
    const n = g.calls.length;
    const bad = { ok: false, error: S.saveFailed };
    expect(await c.create(null, 'abcdefghij')).toEqual(bad);
    expect(await c.create(form)).toEqual(bad);
    expect(await c.create(form, 'NOT-VALID!')).toEqual(bad);
    expect(await c.create([], 'abcdefghij')).toEqual(bad);
    expect(await c.create({ ...form, colorId: '99' }, 'abcdefghij')).toEqual(bad);
    for (const wrong of [{ reminder: '-1' }, { reminder: '99999' }, { reminder: 5 }, { repeat: 'hourly' }, { repeat: 'weekly', repeatUntil: 'x;COUNT=1' }]) {
      expect(await c.create({ ...form, ...wrong }, 'abcdefghij')).toEqual(bad);
    }
    expect(await c.update(ev, form, 'following')).toEqual(bad);
    expect(await c.remove(ev, 'everything')).toEqual(bad);
    expect(await c.remove({ ...ev, seriesId: 5 }, 'all')).toEqual(bad);
    expect(await c.update(null, form)).toEqual(bad);
    expect(await c.update(ev, 'x')).toEqual(bad);
    expect(await c.update(ev, { ...form, title: 5 })).toEqual(bad);
    expect(await c.create({ title: ['x'], date: 7 }, 'abcdefghij')).toEqual(bad);
    expect(await c.update({ id: 1, calendarId: 'primary' }, form)).toEqual(bad);
    expect(await c.remove(undefined)).toEqual(bad);
    expect(await c.remove({ id: 'e1' })).toEqual(bad);
    expect(g.calls.length).toBe(n);
  });

  it('refresh() triggers a sync', async () => {
    const g = fakeGoogle();
    const { c } = make({ secrets: { client: CLIENT, tokens: TOKENS }, fetch: g.fetch });
    await c.start();
    const n = g.calls.length;
    await c.refresh();
    expect(g.calls.length).toBeGreaterThan(n);
  });
});
