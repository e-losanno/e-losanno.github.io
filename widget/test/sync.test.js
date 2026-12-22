import { describe, it, expect, vi } from 'vitest';
import { SyncEngine } from '../src/main/sync.js';
import { OfflineError, ForbiddenError, NotFoundError } from '../src/main/gcal.js';
import { AuthError } from '../src/main/oauth.js';
import { formToGoogleEvent, eventToForm } from '../src/shared/form.js';
import S from '../src/shared/strings.js';

const TZ = 'Europe/Rome';
const NOW = Date.parse('2026-11-30T10:00:00Z'); // local day 2026-11-30
const TODAY = '2026-11-30';
const TODAY_60 = '2027-01-29';

const calA = { id: 'primary', summary: 'Io', color: '#111', accessRole: 'owner', primary: true };
const calB = { id: 'b@x', summary: 'B', color: '#222', accessRole: 'reader', primary: false };

function mkEv(id, extra = {}) {
  return {
    id, calendarId: 'primary', title: `Ev ${id}`, start: '2026-12-10T15:00:00.000Z', end: '2026-12-10T16:00:00.000Z',
    allDay: false, color: '#111', note: '', location: '', canEdit: true, fromGmail: false, ...extra,
  };
}

const form = { title: 'Dentista', date: '2026-12-10', endDate: '2026-12-10', allDay: false, startTime: '16:00', endTime: '17:00', note: '' };

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setImmediate(r));

function setup({ cache = null, client: clientOver = {} } = {}) {
  const client = {
    listCalendars: vi.fn(async () => [calA]),
    listEvents: vi.fn(async (cal) => [mkEv(`${cal.id}-1`, { calendarId: cal.id })]),
    insertEvent: vi.fn(async () => {}),
    patchEvent: vi.fn(async () => {}),
    deleteEvent: vi.fn(async () => {}),
    ...clientOver,
  };
  const store = {
    cache,
    getCache: vi.fn(() => store.cache),
    setCache: vi.fn((c) => { store.cache = c; }),
  };
  const timers = new Map();
  let nextId = 1;
  const setTimer = vi.fn((fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; });
  const clearTimer = vi.fn((id) => { timers.delete(id); });
  let nowMs = NOW;
  const now = () => nowMs;
  const engine = new SyncEngine({ client, store, timeZone: TZ, now, setTimer, clearTimer });
  const tick = async () => {
    nowMs += 60000;
    for (const t of [...timers.values()]) t.fn();
    await flush();
  };
  return { engine, client, store, timers, setTimer, clearTimer, tick, setNow: (v) => { nowMs = v; } };
}

describe('SyncEngine start / cache', () => {
  it('shows the cached events before the first fetch resolves', async () => {
    const cached = { events: [mkEv('cached')], calendars: [calA], lastSync: NOW - 3600000 };
    const d = deferred();
    const { engine, client } = setup({ cache: cached, client: { listCalendars: vi.fn(() => d.promise) } });
    const seen = [];
    engine.onChange((s) => seen.push(s));
    engine.start();
    expect(client.listCalendars).toHaveBeenCalledTimes(1);
    expect(engine.state.events.map((e) => e.id)).toEqual(['cached']);
    expect(engine.state.calendars).toEqual([calA]);
    expect(engine.state.lastSync).toBe(NOW - 3600000);
    expect(seen.at(-1).events.map((e) => e.id)).toEqual(['cached']);
    d.resolve([calA]);
    await flush();
    expect(engine.state.status).toBe('ok');
    expect(engine.state.events.map((e) => e.id)).toEqual(['primary-1']);
  });

  it('saves the cache and sets lastSync after a successful refresh', async () => {
    const { engine, store } = setup();
    await engine.start();
    expect(engine.state.lastSync).toBe(NOW);
    expect(store.setCache).toHaveBeenCalledWith({ events: engine.state.events, calendars: [calA], lastSync: NOW });
  });

  it('fetches every selected calendar and concatenates the events', async () => {
    const { engine, client } = setup({ client: { listCalendars: vi.fn(async () => [calA, calB]) } });
    await engine.start();
    expect(client.listEvents).toHaveBeenCalledTimes(2);
    expect(engine.state.events.map((e) => e.id)).toEqual(['primary-1', 'b@x-1']);
    expect(engine.state.calendars).toEqual([calA, calB]);
  });

  it('start is idempotent', async () => {
    const { engine, client, setTimer } = setup();
    await engine.start();
    await engine.start();
    expect(setTimer).toHaveBeenCalledTimes(1);
    expect(client.listCalendars).toHaveBeenCalledTimes(1);
  });
});

describe('SyncEngine polling', () => {
  it('refreshes every 60 000 ms', async () => {
    const { engine, client, setTimer, tick } = setup();
    await engine.start();
    expect(setTimer).toHaveBeenCalledWith(expect.any(Function), 60000);
    expect(client.listCalendars).toHaveBeenCalledTimes(1);
    await tick();
    expect(client.listCalendars).toHaveBeenCalledTimes(2);
    await tick();
    expect(client.listCalendars).toHaveBeenCalledTimes(3);
  });

  it('stop clears the timer', async () => {
    const { engine, timers, clearTimer } = setup();
    await engine.start();
    engine.stop();
    expect(clearTimer).toHaveBeenCalled();
    expect(timers.size).toBe(0);
  });

  it('recovers from offline to ok without restart (Review Focus 2)', async () => {
    const listCalendars = vi.fn(async () => [calA]);
    const { engine, tick } = setup({ client: { listCalendars } });
    await engine.start();
    expect(engine.state.events.map((e) => e.id)).toEqual(['primary-1']);
    listCalendars.mockRejectedValueOnce(new OfflineError());
    await tick();
    expect(engine.state.status).toBe('offline');
    expect(engine.state.events.map((e) => e.id)).toEqual(['primary-1']);
    await tick();
    expect(engine.state.status).toBe('ok');
  });

  it('keeps the cached events when the first fetch is offline', async () => {
    const cached = { events: [mkEv('cached')], calendars: [calA], lastSync: 5 };
    const { engine } = setup({ cache: cached, client: { listCalendars: vi.fn(async () => { throw new OfflineError(); }) } });
    await engine.start();
    expect(engine.state.status).toBe('offline');
    expect(engine.state.events.map((e) => e.id)).toEqual(['cached']);
    expect(engine.state.lastSync).toBe(5);
  });

  it('any non-auth error from the calendar list (e.g. TypeError) means offline', async () => {
    const { engine } = setup({ client: { listCalendars: vi.fn(async () => { throw new TypeError('boom'); }) } });
    await engine.start();
    expect(engine.state.status).toBe('offline');
  });

  it('ForbiddenError from the calendar list (API disabled) → status auth, polling stops', async () => {
    const listCalendars = vi.fn(async () => [calA]);
    const { engine, client, tick, timers } = setup({ client: { listCalendars } });
    await engine.start();
    listCalendars.mockRejectedValue(new ForbiddenError('Calendar API disabled'));
    await tick();
    expect(engine.state.status).toBe('auth');
    expect(engine.state.events.map((e) => e.id)).toEqual(['primary-1']);
    expect(timers.size).toBe(0);
    const before = listCalendars.mock.calls.length + client.listEvents.mock.calls.length;
    for (let i = 0; i < 3; i++) await tick();
    expect(listCalendars.mock.calls.length + client.listEvents.mock.calls.length).toBe(before);
  });

  it('AuthError → status auth and no further client calls (Review Focus 3)', async () => {
    const listCalendars = vi.fn(async () => { throw new AuthError(); });
    const { engine, client, tick, timers } = setup({ client: { listCalendars } });
    await engine.start();
    expect(engine.state.status).toBe('auth');
    const calls = () => listCalendars.mock.calls.length + client.listEvents.mock.calls.length;
    const before = calls();
    for (let i = 0; i < 5; i++) await tick();
    await engine.refresh();
    expect(calls()).toBe(before);
    expect(timers.size).toBe(0);
  });

  it('resumeAfterSignIn sets ok, restarts polling and refreshes', async () => {
    const listCalendars = vi.fn(async () => { throw new AuthError(); });
    const { engine, tick } = setup({ client: { listCalendars } });
    await engine.start();
    expect(engine.state.status).toBe('auth');
    listCalendars.mockImplementation(async () => [calA]);
    await engine.resumeAfterSignIn();
    expect(engine.state.status).toBe('ok');
    expect(listCalendars).toHaveBeenCalledTimes(2);
    await tick();
    expect(listCalendars).toHaveBeenCalledTimes(3);
  });

  it('setStatus(setup|signin) stops polling, emits and makes no client calls', async () => {
    const { engine, client, tick, timers } = setup();
    await engine.start();
    const seen = [];
    engine.onChange((s) => seen.push(s.status));
    engine.setStatus('signin');
    expect(seen).toEqual(['signin']);
    expect(timers.size).toBe(0);
    for (let i = 0; i < 3; i++) await tick();
    await engine.refresh();
    expect(client.listCalendars).toHaveBeenCalledTimes(1);
  });

  it('a refresh in flight when setStatus(signin) is called does not flip the status back to ok', async () => {
    const d = deferred();
    const { engine } = setup({ client: { listCalendars: vi.fn(() => d.promise) } });
    const p = engine.start();
    engine.setStatus('signin');
    d.resolve([calA]);
    await p;
    expect(engine.state.status).toBe('signin');
    expect(engine.state.events).toEqual([]);
  });

  it('resumeAfterSignIn while a discarded refresh is in flight fetches again', async () => {
    const d = deferred();
    const { engine, client } = setup();
    client.listCalendars.mockImplementationOnce(() => d.promise);
    const p = engine.start();
    engine.setStatus('signin');
    const r = engine.resumeAfterSignIn();
    d.resolve([calA]);
    await Promise.all([p, r]);
    expect(client.listCalendars).toHaveBeenCalledTimes(2);
    expect(engine.state.status).toBe('ok');
    expect(engine.state.events.map((e) => e.id)).toEqual(['primary-1']);
  });

  it('start in setup state loads the cache but does not poll or fetch', async () => {
    const cached = { events: [mkEv('cached')], calendars: [calA], lastSync: 5 };
    const { engine, client, timers } = setup({ cache: cached });
    engine.setStatus('setup');
    await engine.start();
    expect(engine.state.status).toBe('setup');
    expect(engine.state.events.map((e) => e.id)).toEqual(['cached']);
    expect(client.listCalendars).not.toHaveBeenCalled();
    expect(timers.size).toBe(0);
  });
});

describe('SyncEngine per-calendar failures', () => {
  function twoCalendars() {
    let run = 0;
    const failures = new Map();
    const listEvents = vi.fn(async (cal) => {
      const f = failures.get(cal.id);
      if (f) throw f;
      return [mkEv(`${cal.id}-r${run}`, { calendarId: cal.id })];
    });
    const ctx = setup({ client: { listCalendars: vi.fn(async () => { run++; return [calA, calB]; }), listEvents } });
    return { ...ctx, failures };
  }

  for (const [name, err] of [
    ['ForbiddenError', new ForbiddenError()], ['NotFoundError', new NotFoundError()], ['a plain Error', new Error('400')],
  ]) {
    it(`${name} on one calendar keeps its previous events and applies the others (status ok)`, async () => {
      const { engine, tick, failures } = twoCalendars();
      await engine.start();
      expect(engine.state.events.map((e) => e.id)).toEqual(['primary-r1', 'b@x-r1']);
      failures.set('b@x', err);
      await tick();
      expect(engine.state.status).toBe('ok');
      expect(engine.state.events.map((e) => e.id).sort()).toEqual(['b@x-r1', 'primary-r2']);
      expect(engine.state.lastSync).toBe(NOW + 60000);
    });
  }

  it('OfflineError on one calendar → offline, nothing applied', async () => {
    const { engine, tick, failures } = twoCalendars();
    await engine.start();
    failures.set('b@x', new OfflineError());
    await tick();
    expect(engine.state.status).toBe('offline');
    expect(engine.state.events.map((e) => e.id)).toEqual(['primary-r1', 'b@x-r1']);
  });

  it('AuthError wins over OfflineError', async () => {
    const { engine, tick, failures, timers } = twoCalendars();
    await engine.start();
    failures.set('primary', new OfflineError());
    failures.set('b@x', new AuthError());
    await tick();
    expect(engine.state.status).toBe('auth');
    expect(timers.size).toBe(0);
  });
});

describe('SyncEngine refresh concurrency and range', () => {
  it('concurrent refresh() calls share one in-flight run', async () => {
    const d = deferred();
    const { engine, client } = setup();
    engine.start();
    await flush();
    client.listCalendars.mockImplementationOnce(() => d.promise);
    const p1 = engine.refresh();
    const p2 = engine.refresh();
    d.resolve([calA]);
    await Promise.all([p1, p2]);
    expect(client.listCalendars).toHaveBeenCalledTimes(2); // start + one shared run
  });

  it('fetches the union of the requested range and today..today+60', async () => {
    const { engine, client } = setup();
    await engine.start();
    expect(client.listEvents).toHaveBeenLastCalledWith(calA, TODAY, TODAY_60, TZ);
    engine.setRange('2026-10-26', '2026-12-06');
    expect(engine.state.range).toEqual({ from: '2026-10-26', to: '2026-12-06' });
    await engine.refresh();
    expect(client.listEvents).toHaveBeenLastCalledWith(calA, '2026-10-26', TODAY_60, TZ);
    engine.setRange('2027-02-22', '2027-04-04');
    await engine.refresh();
    expect(client.listEvents).toHaveBeenLastCalledWith(calA, TODAY, '2027-04-04', TZ);
  });

  it('setRange emits the new range', async () => {
    const { engine } = setup();
    const seen = [];
    engine.onChange((s) => seen.push(s.range));
    engine.setRange('2026-10-26', '2026-12-06');
    expect(seen).toEqual([{ from: '2026-10-26', to: '2026-12-06' }]);
  });

  it('setRange during an in-flight refresh triggers a second fetch with the new range', async () => {
    const d = deferred();
    const { engine, client } = setup();
    client.listEvents.mockImplementationOnce(() => d.promise);
    const p = engine.start();
    await flush();
    engine.setRange('2026-10-26', '2026-12-06');
    const p2 = engine.refresh();
    d.resolve([mkEv('old')]);
    await Promise.all([p, p2]);
    expect(client.listEvents).toHaveBeenCalledTimes(2);
    expect(client.listEvents.mock.calls[0]).toEqual([calA, TODAY, TODAY_60, TZ]);
    expect(client.listEvents.mock.calls[1]).toEqual([calA, '2026-10-26', TODAY_60, TZ]);
    expect(engine.state.events.map((e) => e.id)).toEqual(['primary-1']);
  });

  it('onChange supports several listeners and emits fresh copies', async () => {
    const { engine } = setup();
    const a = [];
    const b = [];
    engine.onChange((s) => a.push(s));
    engine.onChange((s) => b.push(s));
    await engine.start();
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBe(a.length);
    expect(a.at(-1)).not.toBe(engine.state);
    expect(a.at(-1)).toEqual(engine.state);
    expect(a.at(-1).status).toBe('ok');
  });
});

describe('SyncEngine writes', () => {
  it('create calls insertEvent with the Google event and refreshes', async () => {
    const { engine, client } = setup();
    await engine.start();
    const res = await engine.create(form, 'abc123');
    expect(res).toEqual({ ok: true });
    expect(client.insertEvent).toHaveBeenCalledWith({ ...formToGoogleEvent(form, TZ), id: 'abc123' }, {});
    expect(client.listCalendars).toHaveBeenCalledTimes(2);
  });

  it('people invited: told of the new event, of every change and of its end; those who stay keep their answer', async () => {
    const { engine, client } = setup();
    await engine.start();
    const guests = ['marco@example.com'];
    await engine.create({ ...form, guests }, 'abc123');
    expect(client.insertEvent).toHaveBeenCalledWith(expect.objectContaining({ attendees: [{ email: 'marco@example.com' }] }), { notify: 'all' });
    const g = { attendees: [{ email: 'me@example.com', self: true }, { email: 'Marco@example.com', responseStatus: 'accepted' }, { email: 'out@example.com' }] };
    client.getEvent = vi.fn(async () => g);
    const ev = { id: 'e1', calendarId: 'primary', title: form.title, note: form.note || '', start: '2026-12-10T16:00:00+01:00', end: '2026-12-10T17:00:00+01:00', guests: [{ email: 'marco@example.com' }, { email: 'out@example.com' }], from: '', myStatus: '' };
    const same = eventToForm(ev, TZ);
    client.patchEvent.mockClear();
    await engine.update(ev, same);
    expect(client.patchEvent).not.toHaveBeenCalled();
    await engine.update(ev, { ...same, guests: ['marco@example.com', 'new@example.com'] });
    expect(client.patchEvent).toHaveBeenCalledExactlyOnceWith('primary', 'e1', { attendees: [g.attendees[0], g.attendees[1], { email: 'new@example.com' }] }, expect.objectContaining({ notify: 'all' }));
    await engine.remove(ev);
    expect(client.deleteEvent).toHaveBeenCalledWith('primary', 'e1', expect.objectContaining({ notify: 'all' }));
    // An invitation of someone else: only our answer changes, for the whole series.
    client.patchEvent.mockClear();
    await engine.respond({ ...ev, id: 'e1_20261210', seriesId: 'e1', from: 'Laura' }, 'declined');
    expect(client.getEvent).toHaveBeenLastCalledWith('primary', 'e1');
    expect(client.patchEvent).toHaveBeenCalledExactlyOnceWith('primary', 'e1', { attendees: [{ ...g.attendees[0], responseStatus: 'declined' }, g.attendees[1], g.attendees[2]] }, { notify: 'all' });
  });

  it('create without an id generates a base32hex event id', async () => {
    const { engine, client } = setup();
    await engine.start();
    await engine.create(form);
    expect(client.insertEvent.mock.calls[0][0].id).toMatch(/^[0-9a-v]{26}$/);
  });

  it('create OfflineError → S.saveUncertain and status offline', async () => {
    const insertEvent = vi.fn(async () => { throw new OfflineError(); });
    const { engine } = setup({ client: { insertEvent } });
    await engine.start();
    expect(await engine.create(form, 'id1')).toEqual({ ok: false, error: S.saveUncertain });
    expect(engine.state.status).toBe('offline');
  });

  it('create refuses an invalid form without calling the client', async () => {
    const { engine, client } = setup();
    await engine.start();
    expect(await engine.create({ ...form, title: ' ' })).toEqual({ ok: false, error: S.errTitle });
    expect(client.insertEvent).not.toHaveBeenCalled();
  });

  it('create while offline returns S.needInternet and does not call the client', async () => {
    const { engine, client } = setup({ client: { listCalendars: vi.fn(async () => { throw new OfflineError(); }) } });
    await engine.start();
    expect(engine.state.status).toBe('offline');
    expect(await engine.create(form)).toEqual({ ok: false, error: S.needInternet });
    expect(client.insertEvent).not.toHaveBeenCalled();
  });

  it('two concurrent creates call insertEvent exactly once (Review Focus 1)', async () => {
    const d = deferred();
    const { engine, client } = setup({ client: { insertEvent: vi.fn(() => d.promise) } });
    await engine.start();
    const p1 = engine.create(form);
    const r2 = await engine.create(form);
    expect(r2).toEqual({ ok: false, error: S.busy });
    d.resolve();
    expect(await p1).toEqual({ ok: true });
    expect(client.insertEvent).toHaveBeenCalledTimes(1);
  });

  it('a second create during the post-write refresh is refused (Review Focus 1)', async () => {
    const { engine, client } = setup();
    await engine.start();
    const d = deferred();
    client.listCalendars.mockImplementationOnce(() => d.promise); // post-write refresh hangs
    const p1 = engine.create(form);
    await flush();
    expect(client.insertEvent).toHaveBeenCalledTimes(1);
    expect(await engine.create(form)).toEqual({ ok: false, error: S.busy });
    d.resolve([calA]);
    expect(await p1).toEqual({ ok: true });
    expect(client.insertEvent).toHaveBeenCalledTimes(1);
    expect(await engine.create(form)).toEqual({ ok: true });
  });

  it('a write is reported only after a refresh that started after it', async () => {
    const { engine, client } = setup();
    await engine.start();
    const d = deferred();
    client.listCalendars.mockImplementationOnce(() => d.promise); // a poll in flight
    const poll = engine.refresh();
    const w = engine.create(form);
    await flush();
    d.resolve([calA]);
    await poll;
    expect(await w).toEqual({ ok: true });
    expect(client.listCalendars).toHaveBeenCalledTimes(3); // start, poll, post-write rerun
  });

  it('update on a fromGmail event with ForbiddenError returns S.fromGmailReadonly', async () => {
    const ev = mkEv('g1', { fromGmail: true });
    const patchEvent = vi.fn(async () => { throw new ForbiddenError('no', { fromGmail: true }); });
    const { engine } = setup({ client: { patchEvent } });
    await engine.start();
    const res = await engine.update(ev, { ...form, title: 'Altro' });
    expect(res).toEqual({ ok: false, error: S.fromGmailReadonly });
    expect(patchEvent).toHaveBeenCalledWith('primary', 'g1', expect.objectContaining({ summary: 'Altro' }), { fromGmail: true });
  });

  it('any other failure on a fromGmail event returns S.fromGmailReadonly', async () => {
    const ev = mkEv('g1', { fromGmail: true });
    for (const err of [new Error('Bad Request'), new TypeError('x')]) {
      const { engine } = setup({ client: { patchEvent: vi.fn(async () => { throw err; }) } });
      await engine.start();
      expect(await engine.update(ev, { ...form, title: 'Altro' })).toEqual({ ok: false, error: S.fromGmailReadonly });
    }
  });

  it('fromGmail: NotFound, Offline and Auth keep their own messages', async () => {
    const ev = mkEv('g1', { fromGmail: true });
    const cases = [[new NotFoundError(), S.gone], [new OfflineError(), S.needInternet], [new AuthError(), S.signInAgain]];
    for (const [err, msg] of cases) {
      const { engine } = setup({ client: { deleteEvent: vi.fn(async () => { throw err; }) } });
      await engine.start();
      expect(await engine.remove(ev)).toEqual({ ok: false, error: msg });
    }
  });

  it('update on a normal event with ForbiddenError returns S.forbidden', async () => {
    const patchEvent = vi.fn(async () => { throw new ForbiddenError(); });
    const { engine } = setup({ client: { patchEvent } });
    await engine.start();
    expect(await engine.update(mkEv('n1'), { ...form, title: 'Altro' })).toEqual({ ok: false, error: S.forbidden });
  });

  it('update sends only the changed fields', async () => {
    const { engine, client } = setup();
    await engine.start();
    const ev = mkEv('e1', { note: 'vecchia' });
    // mkEv: 15:00Z-16:00Z = 16:00-17:00 Europe/Rome on 2026-12-10
    const res = await engine.update(ev, { ...form, title: 'Ev e1', note: 'nuova' });
    expect(res).toEqual({ ok: true });
    expect(client.patchEvent).toHaveBeenCalledWith('primary', 'e1', { description: 'nuova' }, { fromGmail: false });
    expect(client.listCalendars).toHaveBeenCalledTimes(2);
  });

  it('update with an unchanged form makes no API call', async () => {
    const { engine, client } = setup();
    await engine.start();
    const ev = mkEv('e1');
    const res = await engine.update(ev, { ...form, title: 'Ev e1' });
    expect(res).toEqual({ ok: true });
    expect(client.patchEvent).not.toHaveBeenCalled();
    expect(client.listCalendars).toHaveBeenCalledTimes(1);
  });

  it('update with NotFoundError returns S.gone', async () => {
    const patchEvent = vi.fn(async () => { throw new NotFoundError(); });
    const { engine } = setup({ client: { patchEvent } });
    await engine.start();
    expect(await engine.update(mkEv('x'), { ...form, title: 'Nuovo' })).toEqual({ ok: false, error: S.gone });
  });

  describe('an event of a series', () => {
    const third = mkEv('gym_3', { seriesId: 'gym', originalStart: '2026-12-15T18:00:00+01:00', start: '2026-12-15T18:00:00+01:00', end: '2026-12-15T19:00:00+01:00' });
    const series = { id: 'gym', recurrence: ['RRULE:FREQ=WEEKLY'], start: { dateTime: '2026-12-01T18:00:00+01:00' }, end: { dateTime: '2026-12-01T19:00:00+01:00' } };
    const gymForm = { ...form, title: 'Ev gym_3', date: '2026-12-15', endDate: '2026-12-15', startTime: '18:00', endTime: '19:00' };
    const go = async () => { const x = setup({ client: { getEvent: vi.fn(async () => series) } }); await x.engine.start(); return x; };

    it('only this one', async () => {
      const { engine, client } = await go();
      expect(await engine.update(third, { ...gymForm, title: 'X' })).toEqual({ ok: true });
      expect(client.patchEvent.mock.calls[0].slice(0, 3)).toEqual(['primary', 'gym_3', { summary: 'X' }]);
      await engine.remove(third);
      expect(client.deleteEvent.mock.calls[0].slice(0, 2)).toEqual(['primary', 'gym_3']);
      expect(client.getEvent).not.toHaveBeenCalled();
    });

    it('all of them: the hour moves, the first day stays', async () => {
      const { engine, client } = await go();
      expect(await engine.update(third, { ...gymForm, startTime: '17:00' }, 'all')).toEqual({ ok: true });
      const [cal, id, patch] = client.patchEvent.mock.calls[0];
      expect([cal, id, patch.start.dateTime, patch.end.dateTime]).toEqual(['primary', 'gym', '2026-12-01T17:00:00', '2026-12-01T19:00:00']);
      expect(await engine.update(third, gymForm, 'all')).toEqual({ ok: true });
      expect(client.patchEvent).toHaveBeenCalledTimes(1); // nothing changed
      await engine.remove(third, 'all');
      expect(client.deleteEvent.mock.calls[0].slice(0, 2)).toEqual(['primary', 'gym']);
    });

    it('this one and the next: the series ends before it; from the first, it goes', async () => {
      const { engine, client } = await go();
      expect(await engine.remove(third, 'following')).toEqual({ ok: true });
      expect(client.patchEvent).toHaveBeenCalledExactlyOnceWith('primary', 'gym', { recurrence: ['RRULE:FREQ=WEEKLY;UNTIL=20261215T165959Z'] }, {});
      expect(client.deleteEvent).not.toHaveBeenCalled();
      await engine.remove({ ...third, originalStart: '2026-12-01T18:00:00+01:00' }, 'following');
      expect(client.deleteEvent.mock.calls[0].slice(0, 2)).toEqual(['primary', 'gym']);
    });

    it('a series that is gone says so', async () => {
      const { engine } = setup({ client: { getEvent: vi.fn(async () => { throw new NotFoundError(); }) } });
      await engine.start();
      expect(await engine.update(third, gymForm, 'all')).toEqual({ ok: false, error: S.gone });
    });
  });

  it('remove calls deleteEvent with fromGmail and refreshes', async () => {
    const { engine, client } = setup();
    await engine.start();
    const ev = mkEv('d1', { calendarId: 'b@x', fromGmail: true });
    expect(await engine.remove(ev)).toEqual({ ok: true });
    expect(client.deleteEvent).toHaveBeenCalledWith('b@x', 'd1', { fromGmail: true });
    expect(client.listCalendars).toHaveBeenCalledTimes(2);
  });

  it('write OfflineError → S.needInternet and status offline', async () => {
    const deleteEvent = vi.fn(async () => { throw new OfflineError(); });
    const { engine } = setup({ client: { deleteEvent } });
    await engine.start();
    expect(await engine.remove(mkEv('d1'))).toEqual({ ok: false, error: S.needInternet });
    expect(engine.state.status).toBe('offline');
  });

  it('write AuthError → S.signInAgain, status auth, polling stops', async () => {
    const insertEvent = vi.fn(async () => { throw new AuthError(); });
    const { engine, timers } = setup({ client: { insertEvent } });
    await engine.start();
    expect(await engine.create(form)).toEqual({ ok: false, error: S.signInAgain });
    expect(engine.state.status).toBe('auth');
    expect(timers.size).toBe(0);
  });

  for (const outcome of ['offline', 'success']) {
    it(`write AuthError racing an in-flight poll (${outcome}) keeps status auth and polling stopped`, async () => {
      const { engine, client, tick, timers } = setup();
      await engine.start();
      const d = deferred();
      client.listCalendars.mockImplementationOnce(() => d.promise);
      const poll = engine.refresh();
      client.insertEvent.mockImplementationOnce(async () => { throw new AuthError(); });
      expect(await engine.create(form)).toEqual({ ok: false, error: S.signInAgain });
      if (outcome === 'offline') d.reject(new OfflineError()); else d.resolve([calA]);
      await poll;
      expect(engine.state.status).toBe('auth');
      expect(timers.size).toBe(0);
      const calls = client.listCalendars.mock.calls.length;
      for (let i = 0; i < 3; i++) await tick();
      expect(client.listCalendars).toHaveBeenCalledTimes(calls);
    });
  }

  it('write with an unknown error → S.saveFailed, status unchanged', async () => {
    const insertEvent = vi.fn(async () => { throw new Error('400 bad'); });
    const { engine } = setup({ client: { insertEvent } });
    await engine.start();
    expect(await engine.create(form)).toEqual({ ok: false, error: S.saveFailed });
    expect(engine.state.status).toBe('ok');
  });

  it('after a failed write a new write is allowed', async () => {
    const insertEvent = vi.fn(async () => { throw new Error('x'); });
    const { engine } = setup({ client: { insertEvent } });
    await engine.start();
    await engine.create(form);
    insertEvent.mockImplementation(async () => {});
    expect(await engine.create(form)).toEqual({ ok: true });
  });
});

describe('SyncEngine clear', () => {
  it('stops polling, empties the state, clears the cache and emits', async () => {
    const { engine, store, timers, tick, client } = setup();
    await engine.start();
    const seen = [];
    engine.onChange((s) => seen.push(s));
    engine.clear();
    expect(timers.size).toBe(0);
    expect(engine.state.events).toEqual([]);
    expect(engine.state.calendars).toEqual([]);
    expect(engine.state.lastSync).toBeNull();
    expect(store.setCache).toHaveBeenLastCalledWith(null);
    expect(seen.at(-1)).toMatchObject({ events: [], calendars: [], lastSync: null });
    await tick();
    expect(client.listCalendars).toHaveBeenCalledTimes(1);
  });

  it('discards a refresh that was in flight when clear() was called', async () => {
    const d = deferred();
    const { engine, store } = setup({ client: { listCalendars: vi.fn(() => d.promise) } });
    const p = engine.start();
    engine.clear();
    d.resolve([calA]);
    await p;
    expect(engine.state.events).toEqual([]);
    expect(store.setCache).toHaveBeenCalledTimes(1);
    expect(store.setCache).toHaveBeenLastCalledWith(null);
  });
});

describe('strings', () => {
  it('has the sync engine messages', () => {
    expect(S.busy).toBe('Salvataggio in corso, attendi.');
    expect(S.gone).toBe('Questo evento non esiste più: forse è stato eliminato da un altro dispositivo.');
    expect(S.saveFailed).toBe('Non sono riuscito a salvare. Riprova tra poco.');
    expect(S.saveUncertain).toBe("Connessione persa durante il salvataggio. Riprova: l'evento non verrà duplicato.");
  });
});
