// The controller of the PC: core.js, with the sign-in through the browser and
// the user's own credentials file. Kept free of Electron so it can be
// unit-tested; main.js only adds windows, dialogs, tray and IPC.
import { randomBytes } from 'node:crypto';
import { parseClientJson } from './credentials.js';
import {
  makePkce, buildAuthUrl, waitForCode as realWaitForCode, exchangeCode, TokenManager, MissingScopeError,
} from './oauth.js';
import { CalendarClient, ForbiddenError } from './gcal.js';
import { createCore, withTimeout } from './core.js';
import S from '../shared/strings.js';

export { withTimeout };

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

/**
 * @param {object} deps those of createCore, without `access`, and:
 * @param {(url: string) => Promise<void>} deps.openExternal
 * @param {typeof realWaitForCode} [deps.waitForCode] injectable for tests
 */
export function createController({ store, fetch, now = Date.now, openExternal, waitForCode = realWaitForCode, ...rest }) {
  const timedFetch = withTimeout(fetch);
  const readClient = () => {
    const c = store.getSecret('client');
    return c && typeof c.clientId === 'string' && typeof c.clientSecret === 'string' ? c : null;
  };
  const tokens = new TokenManager({
    fetch: timedFetch,
    // Read on each refresh, so credentials chosen later are picked up.
    client: {
      get clientId() { return readClient()?.clientId; },
      get clientSecret() { return readClient()?.clientSecret; },
    },
    loadTokens: async () => store.getSecret('tokens'),
    // A refresh that finishes after sign-out must not bring the tokens back.
    saveTokens: async (t) => { if (store.getSecret('tokens')) store.setSecret('tokens', t); },
    now,
  });

  /** The loopback listener of the sign-in in progress, if any. */
  let pendingSignIn = null;

  async function signIn({ needTasks, tasks }) {
    const c = readClient();
    if (!c) return { ok: false, error: S.badCredentials };
    pendingSignIn?.close();
    const state = randomBytes(16).toString('hex');
    const { verifier, challenge } = makePkce();
    const w = waitForCode({ state, timeoutMs: SIGN_IN_TIMEOUT_MS });
    pendingSignIn = w;
    try {
      const redirectUri = await w.ready;
      await openExternal(buildAuthUrl({ clientId: c.clientId, redirectUri, challenge, state, tasks }));
      const { code } = await w.result;
      const t = await exchangeCode({
        fetch: timedFetch, clientId: c.clientId, clientSecret: c.clientSecret, code, verifier, redirectUri, needTasks, now,
      });
      if (pendingSignIn !== w) return { ok: false }; // superseded meanwhile
      // One read with the new tokens before keeping them: a disabled Calendar API
      // would otherwise leave an empty calendar that never syncs.
      const probe = new CalendarClient({ fetch: timedFetch, tokens: { getAccessToken: async () => t.access_token } });
      try {
        await probe.listCalendars();
      } catch (e) {
        if (pendingSignIn !== w) return { ok: false };
        return { ok: false, error: e instanceof ForbiddenError ? S.apiDisabled : S.signInFailed };
      }
      if (pendingSignIn !== w) return { ok: false };
      store.setSecret('tokens', t);
      return { ok: true };
    } catch (e) {
      // Closed by a newer sign-in or by sign-out: not an error to show.
      if (pendingSignIn !== w || e?.message === 'closed') return { ok: false };
      return { ok: false, error: e instanceof MissingScopeError ? S.missingScope : S.signInFailed };
    } finally {
      w.close();
      if (pendingSignIn === w) pendingSignIn = null;
    }
  }

  const access = {
    tokens,
    missing: () => (!readClient() ? 'setup' : !store.getSecret('tokens') ? 'signin' : null),
    signIn,
    cancel() {
      pendingSignIn?.close();
      pendingSignIn = null;
    },
    forget: () => store.clearSecret('tokens'),
  };
  const core = createCore({ store, fetch, now, access, ...rest });

  return {
    ...core,

    async loadCredentials(jsonText) {
      let c;
      try {
        if (typeof jsonText !== 'string') throw new Error('not text');
        c = parseClientJson(jsonText);
      } catch {
        return { ok: false, error: S.badCredentials };
      }
      access.cancel(); // a sign-in still waiting in the browser belongs to the previous client
      try {
        store.setSecret('client', c);
        // Tokens belong to the previous client, if any.
        store.clearSecret('tokens');
      } catch {
        return { ok: false, error: S.saveFailed };
      }
      core.startOver();
      return { ok: true };
    },

    /** Where Google Tasks is enabled for the user's own project. */
    tasksPage() {
      const project = /^(\d+)-/.exec(readClient()?.clientId || '')?.[1];
      return `https://console.cloud.google.com/apis/library/tasks.googleapis.com${project ? `?project=${project}` : ''}`;
    },
  };
}
