import { describe, test, expect, vi } from 'vitest';
import { CalendarClient } from '../src/main/gcal.js';
import { NoteBook } from '../src/main/notes.js';
import { Post } from '../src/main/post.js';
import { createInvites } from '../src/main/invites.js';
import { toEmail, toEmails, mergeGuests } from '../src/shared/people.js';
import S from '../src/shared/strings.js';

const ANNA = 'anna@example.com', MARCO = 'marco@example.com';

/** Google Calendar for a few accounts: every person of an event has a copy of it. */
function google() {
  const g = { events: new Map(), down: false, loseAnswer: false, mails: [], tag: 0, calls: [] };
  const copy = (e, who) => ({
    ...e.common, id: e.id, etag: e.etag, updated: e.updated, organizer: { email: e.organizer, ...(e.organizer === who ? { self: true } : {}) },
    attendees: e.attendees.map((a) => ({ ...a, ...(a.email === who ? { self: true } : {}) })),
    extendedProperties: { shared: e.shared, private: e.private[who] || {} },
  });
  const touch = (e) => { e.etag = `"${++g.tag}"`; };
  g.fetch = (who) => async (url, { method, headers, body }) => {
    if (g.down) throw new Error('down');
    const u = new URL(url), q = u.searchParams, id = /\/events\/(.+)$/.exec(u.pathname)?.[1];
    g.calls.push([who, method, Object.fromEntries(q)]);
    const data = body && JSON.parse(body);
    const e = id && g.events.get(id);
    const seen = (x) => (x.organizer === who || x.attendees.some((a) => a.email === who)) && !x.gone?.includes(who);
    if (method === 'GET') {
      const [k, v] = q.get('sharedExtendedProperty').split('=');
      return Response.json({ items: [...g.events.values()].filter((x) => seen(x) && x.shared[k] === v).map((x) => copy(x, who)) });
    }
    if (method === 'POST') {
      if (g.events.has(data.id)) return new Response('{}', { status: 409 });
      const { id: newId, attendees, extendedProperties, ...common } = data;
      const made = { id: newId, organizer: who, attendees: attendees.map((a) => ({ responseStatus: 'needsAction', ...a })), shared: extendedProperties.shared, private: {}, common, updated: new Date().toISOString() };
      touch(made);
      g.events.set(newId, made);
      if (q.get('sendUpdates') === 'all') g.mails.push(...attendees.map((a) => a.email));
      if (g.loseAnswer) throw new Error('lost');
      return Response.json(copy(made, who));
    }
    if (!e || !seen(e)) return new Response('{}', { status: 404 });
    if (headers['If-Match'] && headers['If-Match'] !== e.etag) return new Response('{}', { status: 412 });
    if (method === 'DELETE') { if (e.organizer === who) g.events.delete(id); else (e.gone ||= []).push(who); return new Response(null, { status: 204 }); }
    e.attendees = e.attendees.map((a) => { const n = data.attendees.find((x) => x.email === a.email); return a.email === who ? { email: a.email, responseStatus: n.responseStatus, comment: n.comment } : a; });
    e.private[who] = { ...e.private[who], ...data.extendedProperties?.private };
    touch(e);
    return Response.json(copy(e, who));
  };
  return g;
}

let clock = Date.parse('2026-12-22T10:00:00Z');
function pc(g, who, disk = { notes: [], post: {} }) {
  let n = 0;
  const store = {
    getNotes: () => structuredClone(disk.notes), setNotes: (x) => { disk.notes = structuredClone(x); },
    getPost: () => structuredClone(disk.post), setPost: (x) => { disk.post = structuredClone(x); },
    getSettings: () => ({ postits: { [`${who}-1`]: { color: 'pink' } } }),
  };
  const notes = new NoteBook({ client: { noteLists: null }, store, online: () => false, onChange: () => {}, newKey: () => `${who}-${++n}`, later: () => 0, cancel: () => {} });
  const client = new CalendarClient({ fetch: g.fetch(who), tokens: { getAccessToken: async () => who } });
  const p = { disk, notes, arrived: vi.fn(), online: true };
  p.post = new Post({ client, store, notes, online: () => p.online, timeZone: 'Europe/Rome', now: () => clock, onChange: () => {}, onArrive: p.arrived });
  p.write = (text) => { const key = notes.create(); notes.write(key, text); return key; };
  return p;
}

describe('sticky notes between people', () => {
  test('sent, received closed and signed, confirmed, and gone from both calendars', async () => {
    const g = google(), anna = pc(g, ANNA), marco = pc(g, MARCO);
    const text = `Spesa <b>&\n${'perché 🎄'.repeat(500)}`;
    const key = anna.write(text);
    expect(await anna.post.send(key, { email: ' Marco@Example.com ', name: 'Marco', me: 'Anna' })).toEqual({ ok: true });
    expect(g.mails).toEqual([MARCO]); // the first time by email too
    const [sent] = g.events.values();
    expect(Object.values(sent.shared).every((v) => v.length <= 1024)).toBe(true);
    expect(sent.common.description.startsWith('Spesa &lt;b&gt;&amp;<br>perché')).toBe(true);
    expect([sent.common.start, sent.common.end, sent.common.transparency]).toEqual([{ date: '2026-12-22' }, { date: '2026-12-23' }, 'transparent']);
    expect(anna.post.sentOf(key)).toEqual({ name: 'Marco', got: false });

    await marco.post.check();
    expect(marco.arrived.mock.calls).toEqual([['Anna']]);
    expect(marco.notes.list).toEqual([{ key: `${MARCO}-1`, text: `${text}\n\n— Anna`, synced: false, from: 'Anna', color: 'pink', fresh: true }]);
    await marco.post.check();
    expect(marco.notes.list).toHaveLength(1);
    marco.notes.open(`${MARCO}-1`);
    expect(marco.notes.list[0].fresh).toBe(false);

    await anna.post.check();
    expect(anna.post.sentOf(key)).toEqual({ name: 'Marco', got: true });
    expect(g.events.size).toBe(0);
    expect(anna.notes.list).toHaveLength(1); // hers stays

    // The way back: he already has her among his people, and no emails any more.
    const reply = marco.write('Fatto');
    expect(marco.post.book.people).toEqual([{ email: ANNA, name: 'Anna' }]);
    expect(await marco.post.send(reply, { email: ANNA, me: 'Marco' })).toEqual({ ok: true });
    await anna.post.check();
    expect(anna.arrived).toHaveBeenCalledWith('Marco');
    expect(g.mails).toEqual([MARCO]);
    expect(g.calls.filter(([, m]) => m === 'GET').every(([, , q]) => q.showHiddenInvitations === 'true')).toBe(true);
  });

  test('two PCs of the same person: only one takes it', async () => {
    const g = google(), anna = pc(g, ANNA), one = pc(g, MARCO), two = pc(g, MARCO);
    await anna.post.send(anna.write('ciao'), { email: MARCO, me: 'Anna' });
    await Promise.all([one.post.check(), two.post.check()]);
    await Promise.all([one.post.check(), two.post.check()]);
    expect(one.notes.list.length + two.notes.list.length).toBe(1);
  });

  test('turned off between the answer and the saving: found at the next round, once', async () => {
    const g = google(), anna = pc(g, ANNA), marco = pc(g, MARCO);
    await anna.post.send(anna.write('ciao'), { email: MARCO, me: 'Anna' });
    marco.post.remember({ email: 'x@example.com' }); // its name is on disk
    const before = structuredClone(marco.disk);
    await marco.post.check();
    const again = pc(g, MARCO, before);
    await again.post.check();
    await again.post.check();
    expect(again.notes.list).toHaveLength(1);
  });

  test('no answer from Google: tried again, it arrives once', async () => {
    const g = google(), anna = pc(g, ANNA), marco = pc(g, MARCO);
    const key = anna.write('ciao');
    g.loseAnswer = true;
    expect(await anna.post.send(key, { email: MARCO, me: 'Anna' })).toEqual({ ok: false, error: S.post.uncertain });
    g.loseAnswer = false;
    expect(await anna.post.send(key, { email: MARCO, me: 'Anna' })).toEqual({ ok: true });
    expect(g.events.size).toBe(1);
    expect(await anna.post.send(key, { email: MARCO, me: 'Anna' })).toEqual({ ok: true }); // on purpose, again
    expect(g.events.size).toBe(2);
    await marco.post.check();
    expect(marco.notes.list).toHaveLength(2);
  });

  test('accepted or refused by hand on the phone', async () => {
    const g = google(), anna = pc(g, ANNA), marco = pc(g, MARCO);
    await anna.post.send(anna.write('uno'), { email: MARCO, me: 'Anna' });
    const [first] = g.events.values();
    first.attendees[0].responseStatus = 'accepted';
    await anna.post.check();
    expect(g.events.size).toBe(1); // his widget has not got it yet
    await marco.post.check();
    expect(marco.notes.list).toHaveLength(1);
    await anna.post.check();
    expect(g.events.size).toBe(0);
    const key = anna.write('due');
    await anna.post.send(key, { email: MARCO, me: 'Anna' });
    [...g.events.values()][0].attendees[0].responseStatus = 'declined';
    await marco.post.check();
    await anna.post.check();
    expect([marco.notes.list.length, g.events.size, anna.post.sentOf(key).got]).toEqual([1, 0, false]);
  });

  test('a flood stops, and goes on as they are opened', async () => {
    const g = google(), anna = pc(g, ANNA), marco = pc(g, MARCO);
    for (let i = 0; i < 25; i++) await anna.post.send(anna.write(`n${i}`), { email: MARCO, me: 'Anna' });
    await marco.post.check();
    expect(marco.notes.list).toHaveLength(20);
    for (const n of marco.notes.list) marco.notes.open(n.key);
    await marco.post.check();
    expect(marco.notes.list).toHaveLength(25);
  });

  test('not sent: nothing written, no name, a wrong address, no internet', async () => {
    const g = google(), anna = pc(g, ANNA);
    const [empty, key] = [anna.write('  '), anna.write('ciao')];
    const err = async (k, to) => (await anna.post.send(k, to)).error;
    expect(await err(empty, { email: MARCO, me: 'A' })).toBe(S.post.errEmpty);
    expect(await err(key, { email: 'marco', me: 'A' })).toBe(S.errEmail);
    expect(await err(key, { email: MARCO })).toBe(S.post.errMe);
    anna.online = false;
    expect(await err(key, { email: MARCO, me: 'A' })).toBe(S.needInternet);
    anna.online = true;
    g.down = true;
    expect(await err(key, { email: MARCO })).toBe(S.post.uncertain);
    await anna.post.check(); // never rejects
    anna.post.forget(MARCO);
    expect(anna.post.book).toEqual({ me: 'A', people: [] });
    anna.post.clear();
    expect(anna.disk.post).toMatchObject({ me: '', people: [], sent: [], taken: [] });
  });

  test('what comes from outside is only text: no names, colours or pieces out of place', async () => {
    const g = google(), marco = pc(g, MARCO);
    g.events.set('bad', {
      id: 'bad', etag: '"x"', organizer: 'x@example.com', attendees: [{ email: MARCO, responseStatus: 'needsAction' }], private: {}, updated: '2026-12-22T09:00:00Z',
      shared: { widgetPostit: '1', widgetColor: 'url(x)', widgetFrom: 'X'.repeat(500) }, common: { description: '<img src=x onerror=1>solo<br>testo' },
    });
    await marco.post.check();
    const [n] = marco.notes.list;
    expect([n.color, n.from.length, n.text.startsWith('solo\ntesto')]).toEqual(['', 60, true]);
  });
});

test('addresses and guests', () => {
  expect(toEmail(' A.B+c@Example.IT ')).toBe('a.b+c@example.it');
  for (const bad of ['', 'a', 'a@b', 'a b@c.it', '<a@b.it>', null, `${'a'.repeat(300)}@b.it`]) expect(toEmail(bad)).toBe('');
  expect(toEmails(' a@b.it, c@d.it;A@b.it\n')).toEqual(['a@b.it', 'c@d.it']);
  expect([toEmails(''), toEmails('a@b.it x')]).toEqual([[], null]);
  const now = [{ email: 'me@b.it', self: true }, { email: 'Yes@b.it', responseStatus: 'accepted' }, { email: 'out@b.it' }];
  expect(mergeGuests(now, ['yes@b.it', 'new@b.it'])).toEqual([now[0], now[1], { email: 'new@b.it' }]);
});

test('a new invitation is told once, and not those of before', () => {
  let settings = { reminders: 'named' };
  const notify = vi.fn();
  const inv = createInvites({ store: { getSettings: () => settings, setSettings: (p) => { settings = { ...settings, ...p }; } }, now: () => clock, notify });
  const ev = (id, extra = {}) => ({ id, title: `Evento ${id}`, from: 'Anna', myStatus: 'needsAction', end: '2026-12-30T10:00:00Z', ...extra });
  const check = (events, status = 'ok') => { notify.mockClear(); inv.check({ status, lastSync: 1, events }); return notify.mock.calls.map(([n]) => `${n.title}: ${n.body}`); };
  expect(check([ev('a')])).toEqual([]);
  expect(check([ev('a'), ev('b'), ev('old', { end: '2026-12-01T10:00:00Z' }), ev('yes', { myStatus: 'accepted' })])).toEqual(['Invito da Anna: Evento b']);
  expect(check([ev('a'), ev('b')])).toEqual([]);
  settings.reminders = 'private';
  expect(check([ev('s1', { seriesId: 's' }), ev('s2', { seriesId: 's' })])).toEqual([`${S.invites.title}: ${S.invites.one}`]);
  settings.reminders = 'off';
  expect(check([ev('z')])).toEqual([]);
});
