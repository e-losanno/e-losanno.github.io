// How the phone signs in, for core.js. Google's key lasts an hour. When it is
// about to end the page goes to Google and back by itself, without questions:
// Google answers at once with a new key, and the page opens where it was.
import { AuthError } from './src/main/errors.js';
import { askGoogle, readAnswer, readKey, spoil, forget } from './auth.js';

export const ACCOUNT_KEY = 'calendario.account';
const TRIED_KEY = 'calendario.rinnovo';
const RENEW_BEFORE_MS = 5 * 60_000;
const LAST_USE_MS = 30_000;
const AGAIN_AFTER_MS = 60_000;
const ANSWER_MS = 15_000;

/**
 * @param {object} deps
 * @param {Storage} deps.storage
 * @param {string} deps.clientId
 * @param {string} deps.redirectUri the address of this page
 * @param {string} deps.hash what was after "#" when it opened
 * @param {(url: string, o: {quiet: boolean}) => void} deps.leave goes to that address
 * @param {() => Promise<boolean>} deps.reachable whether Google can be reached now
 * @param {() => boolean} deps.hidden nobody is looking at the page
 * @param {() => ''|'form'|'note'} deps.writing what is being written: a form is put back as it was, a note is not interrupted
 * @param {() => boolean} deps.tasks whether the sticky notes are on
 * @param {{offline: string, slow: string}} deps.texts
 */
export function createAccess({ storage, clientId, redirectUri, hash, leave, reachable, hidden, writing, tasks, texts, now = Date.now, wait = (ms) => new Promise((r) => { setTimeout(r, ms); }) }) {
  let answer = readAnswer(hash, { storage, now });
  /** Google wants to ask something: only the user can go on. */
  let refused = !!answer && !answer.ok;
  let renewing = null;
  const left = () => (readKey({ storage })?.until ?? 0) - now();
  const go = (o) => leave(askGoogle({ clientId, redirectUri, storage, now, ...o }), { quiet: !!o.quiet });

  async function renew() {
    const tried = Number(storage.getItem(TRIED_KEY)) || 0;
    if (refused || Math.abs(now() - tried) < AGAIN_AFTER_MS) throw new AuthError(); // never round and round
    const busy = () => hidden() || writing() === 'note' || (writing() && left() > LAST_USE_MS);
    if (busy() || !(await reachable()) || busy()) throw new Error('not now');
    storage.setItem(TRIED_KEY, String(now()));
    go({ quiet: true, tasks: tasks(), hint: storage.getItem(ACCOUNT_KEY) || '' });
    await wait(ANSWER_MS); // the page is about to go
    throw new Error('no answer');
  }

  return {
    /** What Google said, if this page was opened by it. */
    get answer() { return answer; },

    tokens: {
      async getAccessToken() {
        const key = readKey({ storage });
        if (!key) throw new AuthError();
        if (left() > RENEW_BEFORE_MS) return key.token;
        try {
          renewing ??= renew().finally(() => { renewing = null; });
          return await renewing;
        } catch (e) {
          if (left() > LAST_USE_MS) return key.token; // still good for a while
          throw e;
        }
      },
      invalidate(token) { if (readKey({ storage })?.token === token) spoil({ storage }); },
    },

    missing: () => (readKey({ storage }) ? null : 'signin'),

    /** The page goes to Google: the answer comes when it opens again. */
    async signIn() {
      if (!(await reachable())) return { ok: false, error: texts.offline };
      go({ all: answer?.reason === 'scope', hint: storage.getItem(ACCOUNT_KEY) || '' });
      await wait(ANSWER_MS);
      return { ok: false, error: texts.slow };
    },

    cancel() {},

    forget() {
      forget({ storage });
      storage.removeItem(ACCOUNT_KEY);
      storage.removeItem(TRIED_KEY);
      refused = false;
      answer = null;
    },

    /** Which account to ask for next time; it never leaves this phone, except to Google. */
    remember(account) { if (account) storage.setItem(ACCOUNT_KEY, account); },
  };
}
