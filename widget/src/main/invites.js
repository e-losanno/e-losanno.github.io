// Tells once of every invitation that waits for an answer. No Electron here.
import S, { fmt } from '../shared/strings.js';
import { toReminderMode } from './reminders.js';

/**
 * @param {object} deps
 * @param {{getSettings: () => object, setSettings: (patch: object) => void}} deps.store
 * @param {() => number} deps.now
 * @param {(n: {title: string, body: string}) => void} deps.notify
 */
export function createInvites({ store, now, notify }) {
  return {
    /** @param {{status: string, lastSync: number|null, events: object[]}} state */
    check({ status, lastSync, events }) {
      if (status !== 'ok' || lastSync === null) return;
      const settings = store.getSettings();
      const seen = Array.isArray(settings.invitesSeen) ? settings.invitesSeen : null;
      const waiting = new Map(events.filter((e) => e.myStatus === 'needsAction' && Date.parse(e.end) > now()).map((e) => [e.seriesId || e.id, e]));
      const fresh = [...waiting].filter(([id]) => !seen?.includes(id));
      if (!fresh.length && seen) return;
      try { store.setSettings({ invitesSeen: [...(seen ?? []), ...fresh.map(([id]) => id)].slice(-300) }); } catch { return; }
      const mode = toReminderMode(settings.reminders);
      if (!seen || mode === 'off') return; // the first time, those of before are not news
      if (fresh.length > 3 || mode === 'private') notify({ title: S.invites.title, body: fresh.length > 1 ? fmt(S.invites.many, { n: fresh.length }) : S.invites.one });
      else for (const [, e] of fresh) notify({ title: fmt(S.invites.from, { name: e.from }), body: e.title });
    },
  };
}
