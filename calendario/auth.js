// Sign-in to Google from a page without a server of its own. Google sends the
// key back in the part of the address after "#", which never leaves the phone.
// The key lasts an hour; a quiet request gets another one without questions.
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const SCOPES = Object.freeze([
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
]);
/** For the sticky notes and the things to do. Without it there is still the calendar. */
export const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';
export const WAIT_KEY = 'calendario.attesa';
export const TOKEN_KEY = 'calendario.chiave';
const WAIT_MS = 15 * 60_000;

const readJson = (storage, key) => {
  try { return JSON.parse(storage.getItem(key)); } catch { return null; }
};

/**
 * The address where Google asks for the permission.
 * @param {object} o
 * @param {boolean} [o.quiet] no questions: Google answers at once, with a key or with an error
 * @param {boolean} [o.all] shows all the boxes again
 * @param {boolean} [o.tasks] the permission for the sticky notes too
 * @param {string} [o.hint] which account, when there is more than one
 */
export function askGoogle({ clientId, redirectUri, storage, quiet = false, all = false, tasks = true, hint = '', now = Date.now }) {
  const state = [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  storage.setItem(WAIT_KEY, JSON.stringify({ state, quiet, tasks, at: now() }));
  return `${AUTH_URL}?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'token',
    scope: [...SCOPES, ...(tasks ? [TASKS_SCOPE] : [])].join(' '),
    state,
    ...(quiet ? { prompt: 'none' } : all ? { prompt: 'consent' } : {}),
    ...(hint ? { login_hint: hint } : {}),
  })}`;
}

/**
 * Reads what Google sent back, and keeps the key.
 * @param {string} hash the address after "#"
 * @returns {null|{ok: true, quiet: boolean, tasks: boolean}|{ok: false, quiet: boolean, reason: string}}
 *   null: this page was not opened by Google; reason 'elsewhere': the request did not start here,
 *   'refused', 'ask' (Google wants to ask the user), 'scope' (a box left empty), 'error'
 */
export function readAnswer(hash, { storage, now = Date.now }) {
  const p = new URLSearchParams(String(hash).replace(/^#/, ''));
  const state = p.get('state');
  if (!state || !(p.has('access_token') || p.has('error'))) return null;
  const wait = readJson(storage, WAIT_KEY);
  storage.removeItem(WAIT_KEY); // good for one answer only
  if (!wait || wait.state !== state || now() - wait.at > WAIT_MS) return { ok: false, quiet: false, reason: 'elsewhere' };
  const quiet = wait.quiet === true;
  const fail = (reason) => ({ ok: false, quiet, reason });
  const error = p.get('error');
  if (error) return fail(error === 'access_denied' ? 'refused' : /_required$/.test(error) ? 'ask' : 'error');
  const seconds = Number(p.get('expires_in'));
  if (!(seconds > 0)) return fail('error');
  const granted = (p.get('scope') || '').split(/\s+/);
  if (!SCOPES.every((s) => granted.includes(s))) return fail('scope');
  storage.setItem(TOKEN_KEY, JSON.stringify({ token: p.get('access_token'), until: now() + seconds * 1000 }));
  return { ok: true, quiet, tasks: granted.includes(TASKS_SCOPE) };
}

/** @returns {{token: string, until: number}|null} the last key, also when it has expired; null: signed out */
export function readKey({ storage }) {
  const t = readJson(storage, TOKEN_KEY);
  return typeof t?.token === 'string' && typeof t.until === 'number' ? t : null;
}

/** Google does not accept this key any more: signed in, but another one is needed. */
export function spoil({ storage }) {
  const t = readKey({ storage });
  if (t) storage.setItem(TOKEN_KEY, JSON.stringify({ ...t, until: 0 }));
}

export function forget({ storage }) {
  storage.removeItem(TOKEN_KEY);
  storage.removeItem(WAIT_KEY);
}
