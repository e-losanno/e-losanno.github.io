import { randomBytes, createHash } from 'node:crypto';
import http from 'node:http';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];
/** Asked only of who turns on the to-do list. */
const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';

export class AuthError extends Error {
  constructor(message = 'Autenticazione necessaria') {
    super(message);
    this.name = 'AuthError';
  }
}

/** Google returned tokens without every scope we asked for (a box left unticked on the consent page). */
export class MissingScopeError extends Error {
  constructor(message = 'Permessi incompleti') {
    super(message);
    this.name = 'MissingScopeError';
  }
}

export function makePkce() {
  const verifier = randomBytes(48).toString('base64url'); // 64 chars
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function buildAuthUrl({ clientId, redirectUri, challenge, state, tasks = false }) {
  const p = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: [...SCOPES, ...(tasks ? [TASKS_SCOPE] : [])].join(' '),
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  return `${AUTH_URL}?${p}`;
}

const page = (msg) =>
  `<!doctype html><html lang="it"><head><meta charset="utf-8"><title>Calendario</title></head>` +
  `<body style="font-family:sans-serif;text-align:center;margin-top:20vh"><p>${msg}</p></body></html>`;

export function waitForCode({ state, timeoutMs }) {
  let settle;
  let fail;
  const result = new Promise((res, rej) => { settle = res; fail = rej; });
  result.catch(() => {}); // avoid unhandled rejection if caller ignores it
  let redirectUri = null;
  let timer = null;
  let closed = false;
  let done = false;
  /** Responses still being written: connections are dropped only once these are sent. */
  let responding = 0;

  function dropConnections() {
    if (done && responding === 0) server.closeAllConnections?.();
  }
  function shutdown() {
    clearTimeout(timer);
    done = true;
    if (server.listening) server.close();
    dropConnections();
  }
  // Settles result (first settlement wins), then stops the server.
  const finish = (fn, value) => { fn(value); shutdown(); };

  const server = http.createServer((req, res) => {
    responding++;
    let counted = true;
    const ended = () => {
      if (!counted) return;
      counted = false;
      responding--;
      dropConnections();
    };
    res.on('finish', ended);
    res.on('close', ended);
    const send = (status, msg) => {
      const body = page(msg);
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        Connection: 'close',
      });
      res.end(body);
    };
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname !== '/') return send(404, 'Non trovato.');
      if (url.searchParams.get('state') !== state) return send(400, 'Richiesta non valida.');
      const err = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      if (err) {
        send(200, 'Accesso annullato. Puoi chiudere questa pagina.');
        finish(fail, err === 'access_denied' ? new Error('denied') : new Error(err));
      } else if (code) {
        send(200, 'Fatto! Puoi chiudere questa pagina e tornare al calendario.');
        finish(settle, { code, redirectUri });
      } else {
        send(400, 'Richiesta non valida.');
      }
    } catch {
      if (!res.headersSent) send(400, 'Richiesta non valida.');
      else res.end();
    }
  });
  server.on('clientError', (_e, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });

  function close() {
    closed = true;
    fail(new Error('closed')); // no-op if already settled
    shutdown();
  }

  const ready = new Promise((resolve, reject) => {
    server.once('error', (e) => { reject(e); fail(e); });
    server.listen(0, '127.0.0.1', () => {
      if (closed) {
        server.close(() => reject(new Error('closed')));
        server.closeAllConnections?.();
        return;
      }
      redirectUri = `http://127.0.0.1:${server.address().port}`;
      timer = setTimeout(() => finish(fail, new Error('timeout')), timeoutMs);
      resolve(redirectUri);
    });
  });
  ready.catch(() => {});

  return { ready, result, close };
}

async function postToken(fetch, params) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON body */ }
  return { res, data };
}

/** @param {{needTasks?: boolean}} o needTasks: without that permission too, the sign-in fails */
export async function exchangeCode({ fetch, clientId, clientSecret, code, verifier, redirectUri, needTasks = false, now = Date.now }) {
  const { res, data } = await postToken(fetch, {
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    client_secret: clientSecret,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  });
  if (!res.ok) throw new Error(`Scambio del codice fallito (${res.status}${data?.error ? `: ${data.error}` : ''})`);
  if (!data?.refresh_token) throw new Error('Google non ha restituito il refresh token');
  const granted = new Set(typeof data.scope === 'string' ? data.scope.split(/\s+/) : []);
  if (![...SCOPES, ...(needTasks ? [TASKS_SCOPE] : [])].every((s) => granted.has(s))) throw new MissingScopeError();
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: now() + data.expires_in * 1000,
  };
}

export class TokenManager {
  constructor({ fetch, client, loadTokens, saveTokens, now = Date.now }) {
    this.fetch = fetch;
    this.client = client;
    this.loadTokens = loadTokens;
    this.saveTokens = saveTokens;
    this.now = now;
    this.inflight = null;
    /** Access token Google rejected (401) before it expired; refreshed on the next call. */
    this.rejected = null;
  }

  /** Google answered 401 to this access token: get a new one next time, whatever its expiry says. */
  invalidate(accessToken) {
    this.rejected = accessToken;
  }

  async getAccessToken() {
    if (this.inflight) return this.inflight;
    const tokens = await this.loadTokens();
    if (!tokens) throw new AuthError();
    const rejected = this.rejected !== null && this.rejected === tokens.access_token;
    if (!rejected && tokens.expires_at - this.now() >= 60_000) return tokens.access_token;
    // re-check: another call may have started a refresh while we awaited loadTokens
    if (this.inflight) return this.inflight;
    this.inflight = this.#refresh(tokens).finally(() => { this.inflight = null; });
    return this.inflight;
  }

  async #refresh(tokens) {
    const { res, data } = await postToken(this.fetch, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: this.client.clientId,
      client_secret: this.client.clientSecret,
    });
    if (!res.ok) {
      // invalid_grant, invalid_client, unauthorized_client, deleted_client...: only a new sign-in helps.
      if (res.status === 400 || res.status === 401) throw new AuthError();
      throw new Error(`Rinnovo del token fallito (${res.status}${data?.error ? `: ${data.error}` : ''})`);
    }
    const next = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || tokens.refresh_token,
      expires_at: this.now() + data.expires_in * 1000,
    };
    await this.saveTokens(next);
    if (this.rejected === tokens.access_token) this.rejected = null;
    return next.access_token;
  }
}
