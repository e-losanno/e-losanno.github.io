import { describe, test, expect, vi } from 'vitest';
import { createController } from '../src/main/app-controller.js';
import { buildAuthUrl, exchangeCode, MissingScopeError } from '../src/main/oauth.js';
import S from '../src/shared/strings.js';

const CAL = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events';
const TASKS = 'https://www.googleapis.com/auth/tasks';
const NOW = Date.parse('2026-12-22T10:00:00Z');
const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
const flush = () => new Promise((r) => setImmediate(r));

/** A small Google: calendars, and Google Tasks in memory. */
function google({ granted = `${CAL} ${TASKS}`, scope = granted } = {}) {
  const g = { granted, scope, enabled: true, offline: false, calls: [], hold: null, lists: { L1: [], L2: [] }, next: 1 };
  g.fetch = vi.fn(async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body && init.headers['Content-Type'] === 'application/json' ? JSON.parse(init.body) : null;
    if (u.hostname === 'oauth2.googleapis.com') { g.scope = g.granted; return json(200, { access_token: 'new', refresh_token: 'r2', expires_in: 3600, scope: g.granted }); }
    if (u.pathname.endsWith('/calendarList')) return json(200, { items: [{ id: 'me', summary: 'Io', primary: true, accessRole: 'owner' }] });
    if (u.hostname !== 'tasks.googleapis.com') return json(200, { items: [], event: {} });
    g.calls.push({ method: init.method, path: u.pathname.replace('/tasks/v1', ''), query: Object.fromEntries(u.searchParams), body });
    if (g.offline) throw new TypeError('fetch failed');
    if (!g.enabled || !g.scope.includes(TASKS)) return json(403, { error: { message: 'no', errors: [{ reason: g.enabled ? 'insufficientPermissions' : 'accessNotConfigured' }] } });
    if (u.pathname.endsWith('/users/@me/lists')) return json(200, { items: Object.keys(g.lists).map((id) => ({ id, title: id })) });
    const [, list, id] = /\/lists\/([^/]+)\/tasks(?:\/(.+))?$/.exec(decodeURIComponent(u.pathname));
    const items = g.lists[list === '@default' ? 'L1' : list];
    if (init.method === 'GET') {
      const at = Number(u.searchParams.get('pageToken') || 0);
      const r = { items: structuredClone(items.filter((t) => t.status !== 'completed').slice(at, at + 2)), ...(items.length > at + 2 ? { nextPageToken: String(at + 2) } : {}) };
      if (g.hold) await g.hold;
      return json(200, r);
    }
    if (init.method === 'POST') { items.push({ id: `n${g.next++}`, position: '9', ...body }); return json(200, {}); }
    const i = items.findIndex((t) => t.id === id);
    if (i < 0) return json(404, { error: { message: 'gone' } });
    if (init.method === 'DELETE') { items.splice(i, 1); return new Response(null, { status: 204 }); }
    for (const [k, v] of Object.entries(body)) { if (v === null) delete items[i][k]; else items[i][k] = v; }
    return json(200, {});
  });
  return g;
}

const browser = vi.fn(async (authUrl) => {
  const p = new URL(authUrl).searchParams;
  await fetch(`${p.get('redirect_uri')}/?code=c&state=${p.get('state')}`);
});

function make(g, { settings = {}, cached = null, tokens = { access_token: 'at', refresh_token: 'rt', expires_at: NOW + 3600_000 } } = {}) {
  const data = { settings, tasks: cached, secrets: { client: { clientId: '123456-abc.apps.googleusercontent.com', clientSecret: 's' }, ...(tokens ? { tokens } : {}) } };
  const timers = new Map();
  const c = createController({
    store: {
      getSecret: (n) => data.secrets[n] || null, setSecret: (n, v) => { data.secrets[n] = v; }, clearSecret: (n) => { delete data.secrets[n]; },
      getSettings: () => ({ ...data.settings }), setSettings: (p) => { Object.assign(data.settings, p); },
      getCache: () => null, setCache: () => {}, getNotes: () => [], getPost: () => ({}), setPost: () => {}, setNotes: () => {}, getTasks: () => data.tasks, setTasks: (t) => { data.tasks = t; },
    },
    fetch: g.fetch, timeZone: 'Europe/Rome', now: () => NOW, openExternal: browser,
    setTimer: (fn) => { const id = Symbol('t'); timers.set(id, fn); return id; }, clearTimer: (id) => timers.delete(id),
  });
  return { c, data, timers };
}
const titles = (c) => c.getState().tasks?.items.map((t) => t.title);

describe('reading', () => {
  test('off until turned on: no request, no state', async () => {
    const g = google();
    const { c, timers } = make(g);
    await c.start();
    expect(c.getState().tasks).toBeNull();
    expect(g.calls).toEqual([]);
    expect(timers.size).toBe(1);
  });

  test('every list and page, by date, then in the order of Google Tasks', async () => {
    const g = google();
    g.lists.L1 = [
      { id: 'b', title: 'Pane', position: '02' }, { id: 'a', title: 'Latte', position: '01' },
      { id: 'c', title: 'Bolletta', position: '03', due: '2026-12-24T00:00:00.000Z', notes: 'codice 5' },
      { id: 'd', title: 'Fresco', parent: 'a', position: '01' }, { id: 'e', title: ' ', position: '04' },
    ];
    g.lists.L2 = [{ id: 'z', title: 'Ieri', position: '01', due: '2026-12-21T00:00:00.000Z' }];
    const { c, data } = make(g, { settings: { tasks: true } });
    await c.start();
    expect(titles(c)).toEqual(['Ieri', 'Bolletta', 'Latte', 'Fresco', 'Pane', S.untitled]);
    expect(c.getState().tasks.items[1]).toEqual({ id: 'c', listId: 'L1', title: 'Bolletta', due: '2026-12-24', note: 'codice 5' });
    expect(data.tasks).toHaveLength(6);
  });

  test('offline: the saved ones stay; no permission: told, and the calendar goes on', async () => {
    const g = google();
    const cached = [{ id: 'a', listId: 'L1', title: 'Latte', due: '', note: '' }];
    g.offline = true;
    const { c, timers } = make(g, { settings: { tasks: true }, cached });
    await c.start();
    expect(c.getState().tasks).toEqual({ items: cached, error: '' });
    g.offline = false; g.enabled = false;
    for (const tick of timers.values()) tick();
    await vi.waitFor(() => expect(c.getState().tasks.error).toBe('forbidden'));
    expect(c.getState().status).toBe('ok');
  });
});

describe('turning on', () => {
  test('with the permission already there: at once', async () => {
    const { c, data } = make(google());
    await c.start();
    expect(await c.turnOnTasks()).toBe(true);
    expect(data.settings.tasks).toBe(true);
    c.turnOffTasks();
    expect([c.getState().tasks, data.settings.tasks, data.tasks]).toEqual([null, false, null]);
  });

  test('without it: stays off; signing in for it turns it on', async () => {
    const g = google({ scope: CAL });
    const { c, data } = make(g);
    await c.start();
    expect(await c.turnOnTasks()).toBe(false);
    expect(c.getState().tasks).toBeNull();
    expect(data.settings.tasks).toBe(false);
    expect(await c.signInForTasks()).toEqual({ ok: true });
    expect(new URL(browser.mock.lastCall[0]).searchParams.get('scope')).toBe(`${CAL} ${TASKS}`);
    expect(c.getState().tasks).toEqual({ items: [], error: '' });
  });

  test('box not ticked: says so, and the calendar keeps its access', async () => {
    const g = google({ granted: CAL });
    const { c, data } = make(g);
    await c.start();
    expect(await c.signInForTasks()).toEqual({ ok: false, error: S.missingScope });
    expect(data.secrets.tokens.access_token).toBe('at');
    expect([c.getState().status, c.getState().tasks]).toEqual(['ok', null]);
  });

  test('Google Tasks not enabled yet: says so, then works by itself', async () => {
    const g = google();
    g.enabled = false;
    const { c, timers } = make(g);
    await c.start();
    expect(await c.signInForTasks()).toEqual({ ok: false, error: S.tasks.apiDisabled });
    expect(c.getState().tasks.error).toBe('forbidden');
    g.enabled = true;
    for (const tick of timers.values()) tick();
    await vi.waitFor(() => expect(c.getState().tasks.error).toBe(''));
  });

  test('the page to enable it is the one of the user\'s project', () => {
    expect(make(google()).c.tasksPage()).toBe('https://console.cloud.google.com/apis/library/tasks.googleapis.com?project=123456');
  });

  test('a normal sign-in asks for the tasks only when the list is on, and does not insist', async () => {
    const url = (o) => new URL(buildAuthUrl({ clientId: 'c', redirectUri: 'http://127.0.0.1:1', challenge: 'x', state: 's', ...o })).searchParams.get('scope');
    expect(url({})).toBe(CAL);
    const g = google({ granted: CAL });
    const { c } = make(g, { settings: { tasks: true } });
    await c.start();
    expect(await c.signIn()).toEqual({ ok: true });
    expect(new URL(browser.mock.lastCall[0]).searchParams.get('scope')).toContain(TASKS);
    const args = { fetch: g.fetch, clientId: 'c', clientSecret: 's', code: 'x', verifier: 'v', redirectUri: 'r' };
    await expect(exchangeCode({ ...args, needTasks: true })).rejects.toBeInstanceOf(MissingScopeError);
  });
});

describe('changing', () => {
  const setup = async () => {
    const g = google();
    g.lists.L2 = [{ id: 'a', title: 'Latte', position: '1', due: '2026-12-24T00:00:00.000Z' }];
    const x = make(g, { settings: { tasks: true } });
    await x.c.start();
    return { ...x, g, task: x.c.getState().tasks.items[0] };
  };

  test('add, edit, tick, put back, delete', async () => {
    const { c, g, task } = await setup();
    expect(await c.addTask({ title: ' Pane ', due: '2026-12-23', note: 'integrale' })).toEqual({ ok: true });
    expect(g.lists.L1[0]).toMatchObject({ title: 'Pane', due: '2026-12-23T00:00:00.000Z', notes: 'integrale' });
    expect(titles(c)).toEqual(['Pane', 'Latte']);
    expect(await c.updateTask(task, { title: 'Latte fresco', due: '', note: '' })).toEqual({ ok: true });
    expect(g.lists.L2[0]).not.toHaveProperty('due');
    expect(await c.setTaskDone(task, true)).toEqual({ ok: true });
    expect(g.lists.L2[0].status).toBe('completed');
    expect(titles(c)).toEqual(['Pane']);
    await c.setTaskDone(task, false);
    expect(titles(c)).toEqual(['Pane', 'Latte fresco']);
    expect(await c.removeTask(task)).toEqual({ ok: true });
    expect(g.lists.L2).toEqual([]);
  });

  test('a reading that started before a change does not bring back the old list', async () => {
    const { c, g, task } = await setup();
    let release;
    g.hold = new Promise((r) => { release = r; });
    const reading = c.refresh();
    await flush();
    const done = c.setTaskDone(task, true);
    await flush();
    g.hold = null;
    release();
    await Promise.all([reading, done]);
    expect(titles(c)).toEqual([]);
  });

  test('problems are told in words', async () => {
    const { c, g, task } = await setup();
    expect(await c.addTask({ title: '  ' })).toEqual({ ok: false, error: S.tasks.errTitle });
    for (const bad of [{ title: 5 }, { title: 'x', due: 'domani' }, null]) expect(await c.addTask(bad)).toEqual({ ok: false, error: S.saveFailed });
    expect(await c.setTaskDone({ id: 'a' }, true)).toEqual({ ok: false, error: S.saveFailed });
    expect(await c.updateTask({ id: 'zz', listId: 'L2' }, { title: 'x' })).toEqual({ ok: false, error: S.tasks.gone });
    g.offline = true;
    expect(await c.addTask({ title: 'x' })).toEqual({ ok: false, error: S.tasks.uncertain });
    expect(await c.setTaskDone(task, true)).toEqual({ ok: false, error: S.needInternet });
  });

  test('sign-out forgets the tasks, not that they are wanted', async () => {
    const { c, data } = await setup();
    c.signOut();
    expect([c.getState().tasks.items, data.tasks, data.settings.tasks]).toEqual([[], null, true]);
  });
});
