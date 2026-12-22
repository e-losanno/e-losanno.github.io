import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import net from 'node:net';
import {
  AuthError, MissingScopeError, makePkce, buildAuthUrl, waitForCode, exchangeCode, TokenManager,
} from '../src/main/oauth.js';

const ALL_SCOPES = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events';

const client = { clientId: 'cid', clientSecret: 'sec' };
const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('makePkce', () => {
  it('challenge is base64url sha256 of verifier', () => {
    const { verifier, challenge } = makePkce();
    expect(verifier).toHaveLength(64);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
  });
});

describe('buildAuthUrl', () => {
  it('contains scopes and params', () => {
    const u = new URL(buildAuthUrl({ clientId: 'cid', redirectUri: 'http://127.0.0.1:5', challenge: 'ch', state: 'st' }));
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    const p = u.searchParams;
    expect(p.get('scope')).toBe('https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events');
    expect(p.get('response_type')).toBe('code');
    expect(p.get('access_type')).toBe('offline');
    expect(p.get('prompt')).toBe('consent');
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('code_challenge')).toBe('ch');
    expect(p.get('state')).toBe('st');
    expect(p.get('client_id')).toBe('cid');
    expect(p.get('redirect_uri')).toBe('http://127.0.0.1:5');
  });
});

describe('waitForCode', () => {
  it('resolves with code on matching state; wrong state 400; other path 404', async () => {
    const w = waitForCode({ state: 'abc', timeoutMs: 5000 });
    const base = await w.ready;
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect((await fetch(`${base}/?code=x&state=bad`)).status).toBe(400);
    expect((await fetch(`${base}/favicon.ico`)).status).toBe(404);
    const res = await fetch(`${base}/?code=thecode&state=abc`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/charset=utf-8/i);
    expect(await res.text()).toContain('Fatto! Puoi chiudere questa pagina e tornare al calendario.');
    expect(await w.result).toEqual({ code: 'thecode', redirectUri: base });
    w.close(); w.close();
  });
  it('rejects denied', async () => {
    const w = waitForCode({ state: 'abc', timeoutMs: 5000 });
    const base = await w.ready;
    const assertion = expect(w.result).rejects.toThrow('denied');
    const res = await fetch(`${base}/?error=access_denied&state=abc`);
    expect(await res.text()).toContain('Accesso annullato. Puoi chiudere questa pagina.');
    await assertion;
  });
  it('rejects on timeout', async () => {
    const w = waitForCode({ state: 'abc', timeoutMs: 50 });
    await w.ready;
    await expect(w.result).rejects.toThrow('timeout');
    w.close();
  });
});

const raw = (port, payload) => new Promise((resolve) => {
  const sock = net.connect(port, '127.0.0.1', () => sock.write(payload));
  let out = '';
  sock.on('data', (d) => { out += d; });
  sock.on('close', () => resolve(out));
  sock.on('error', () => resolve(out));
  setTimeout(() => { sock.destroy(); }, 1000);
});
const portOf = (base) => Number(new URL(base).port);

describe('waitForCode hardening', () => {
  it('the "Fatto!" page is sent completely before the server shuts down', async () => {
    const w = waitForCode({ state: 'abc', timeoutMs: 5000 });
    const base = await w.ready;
    const out = await raw(portOf(base), 'GET /?code=c&state=abc HTTP/1.1\r\nHost: x\r\n\r\n');
    expect(out).toMatch(/^HTTP\/1\.1 200/);
    const [head, body] = out.split('\r\n\r\n');
    expect(head).toMatch(/\r\nConnection: close/i);
    expect(Number(head.match(/\r\nContent-Length: (\d+)/i)?.[1])).toBe(Buffer.byteLength(body));
    expect(body).toContain('Fatto!');
    expect(body.endsWith('</html>')).toBe(true);
    expect((await w.result).code).toBe('c');
    await new Promise((r) => setTimeout(r, 50));
    await expect(fetch(`${base}/?code=x&state=abc`)).rejects.toThrow();
  });

  it('malformed targets get 400 and flow still completes', async () => {
    const w = waitForCode({ state: 'abc', timeoutMs: 5000 });
    const base = await w.ready;
    const port = portOf(base);
    for (const target of ['http://[', '//[', 'http://a:b:c/']) {
      const out = await raw(port, `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
      expect(out).toMatch(/^HTTP\/1\.1 400/);
    }
    const res = await fetch(`${base}/?code=ok&state=abc`);
    expect(res.status).toBe(200);
    expect((await w.result).code).toBe('ok');
  });
  it('close() before ready rejects ready and result, no listener remains', async () => {
    const w = waitForCode({ state: 'abc', timeoutMs: 5000 });
    w.close();
    await expect(w.ready).rejects.toThrow('closed');
    await expect(w.result).rejects.toThrow('closed');
  });
  it('close() after ready rejects result and stops listening', async () => {
    const w = waitForCode({ state: 'abc', timeoutMs: 5000 });
    const base = await w.ready;
    w.close();
    await expect(w.result).rejects.toThrow('closed');
    await new Promise((r) => setTimeout(r, 50));
    await expect(fetch(`${base}/?code=x&state=abc`)).rejects.toThrow();
  });
});

describe('exchangeCode', () => {
  it('posts form and returns tokens', async () => {
    const fetch = vi.fn(async () => jsonRes(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: ALL_SCOPES }));
    const t = await exchangeCode({ fetch, ...client, code: 'c', verifier: 'v', redirectUri: 'http://127.0.0.1:1', now: () => 1000 });
    expect(t).toEqual({ access_token: 'a', refresh_token: 'r', expires_at: 1000 + 3600000 });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://oauth2.googleapis.com/token');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    const b = new URLSearchParams(init.body);
    expect(b.get('grant_type')).toBe('authorization_code');
    expect(b.get('code_verifier')).toBe('v');
    expect(b.get('client_secret')).toBe('sec');
  });
  it('throws without refresh_token', async () => {
    const fetch = async () => jsonRes(200, { access_token: 'a', expires_in: 10, scope: ALL_SCOPES });
    await expect(exchangeCode({ fetch, ...client, code: 'c', verifier: 'v', redirectUri: 'x' })).rejects.toThrow();
  });
  it('accepts the scopes in any order, with extra ones', async () => {
    const scope = 'openid https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly';
    const fetch = async () => jsonRes(200, { access_token: 'a', refresh_token: 'r', expires_in: 10, scope });
    await expect(exchangeCode({ fetch, ...client, code: 'c', verifier: 'v', redirectUri: 'x' })).resolves.toMatchObject({ access_token: 'a' });
  });
  it('partial consent (a scope not granted) -> MissingScopeError', async () => {
    for (const scope of [
      'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
      'https://www.googleapis.com/auth/calendar.events',
      '',
      undefined,
    ]) {
      const fetch = async () => jsonRes(200, { access_token: 'a', refresh_token: 'r', expires_in: 10, scope });
      await expect(exchangeCode({ fetch, ...client, code: 'c', verifier: 'v', redirectUri: 'x' })).rejects.toBeInstanceOf(MissingScopeError);
    }
  });
});

describe('TokenManager', () => {
  const mk = (tokens, fetch, now = () => 1_000_000) => {
    const saveTokens = vi.fn();
    const tm = new TokenManager({ fetch, client, loadTokens: () => tokens, saveTokens, now });
    return { tm, saveTokens };
  };
  it('returns valid token without fetch', async () => {
    const fetch = vi.fn();
    const { tm } = mk({ access_token: 'a', refresh_token: 'r', expires_at: 1_000_000 + 120_000 }, fetch);
    expect(await tm.getAccessToken()).toBe('a');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('refreshes when under 60s left and saves', async () => {
    const fetch = vi.fn(async () => jsonRes(200, { access_token: 'new', expires_in: 3600 }));
    const { tm, saveTokens } = mk({ access_token: 'a', refresh_token: 'r', expires_at: 1_000_000 + 30_000 }, fetch);
    expect(await tm.getAccessToken()).toBe('new');
    expect(saveTokens).toHaveBeenCalledWith({ access_token: 'new', refresh_token: 'r', expires_at: 1_000_000 + 3_600_000 });
    const b = new URLSearchParams(fetch.mock.calls[0][1].body);
    expect(b.get('grant_type')).toBe('refresh_token');
    expect(b.get('client_secret')).toBe('sec');
  });
  it('uses new refresh_token if returned', async () => {
    const fetch = async () => jsonRes(200, { access_token: 'n', refresh_token: 'r2', expires_in: 10 });
    const { tm, saveTokens } = mk({ access_token: 'a', refresh_token: 'r', expires_at: 0 }, fetch);
    await tm.getAccessToken();
    expect(saveTokens.mock.calls[0][0].refresh_token).toBe('r2');
  });
  it('shares concurrent refresh', async () => {
    const fetch = vi.fn(async () => jsonRes(200, { access_token: 'n', expires_in: 3600 }));
    const { tm } = mk({ access_token: 'a', refresh_token: 'r', expires_at: 0 }, fetch);
    const r = await Promise.all([tm.getAccessToken(), tm.getAccessToken()]);
    expect(r).toEqual(['n', 'n']);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('invalid_grant -> AuthError', async () => {
    const fetch = async () => jsonRes(400, { error: 'invalid_grant' });
    const { tm } = mk({ access_token: 'a', refresh_token: 'r', expires_at: 0 }, fetch);
    await expect(tm.getAccessToken()).rejects.toBeInstanceOf(AuthError);
  });
  it('no tokens -> AuthError', async () => {
    const { tm } = mk(null, vi.fn());
    await expect(tm.getAccessToken()).rejects.toBeInstanceOf(AuthError);
  });
  it('network failure is not AuthError', async () => {
    const fetch = async () => { throw new TypeError('fetch failed'); };
    const { tm } = mk({ access_token: 'a', refresh_token: 'r', expires_at: 0 }, fetch);
    const e = await tm.getAccessToken().catch((x) => x);
    expect(e).toBeInstanceOf(TypeError);
    expect(e).not.toBeInstanceOf(AuthError);
  });
  it('other non-200 -> plain Error', async () => {
    const fetch = async () => jsonRes(500, { error: 'boom' });
    const { tm } = mk({ access_token: 'a', refresh_token: 'r', expires_at: 0 }, fetch);
    const e = await tm.getAccessToken().catch((x) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(AuthError);
  });
  it('any 400/401 from the token endpoint -> AuthError', async () => {
    const cases = [
      [400, { error: 'invalid_client' }], [401, { error: 'invalid_client' }], [400, { error: 'unauthorized_client' }],
      [401, { error: 'deleted_client' }], [400, null],
    ];
    for (const [status, body] of cases) {
      const fetch = async () => jsonRes(status, body);
      const { tm } = mk({ access_token: 'a', refresh_token: 'r', expires_at: 0 }, fetch);
      await expect(tm.getAccessToken()).rejects.toBeInstanceOf(AuthError);
    }
  });
  it('429 and 5xx from the token endpoint are not AuthError', async () => {
    for (const status of [429, 500, 503]) {
      const fetch = async () => jsonRes(status, { error: 'x' });
      const { tm } = mk({ access_token: 'a', refresh_token: 'r', expires_at: 0 }, fetch);
      const e = await tm.getAccessToken().catch((x) => x);
      expect(e).not.toBeInstanceOf(AuthError);
    }
  });
  it('invalidate(token) forces a refresh on the next call even if not expired', async () => {
    const fetch = vi.fn(async () => jsonRes(200, { access_token: 'new', expires_in: 3600 }));
    const { tm } = mk({ access_token: 'a', refresh_token: 'r', expires_at: 1_000_000 + 600_000 }, fetch);
    expect(await tm.getAccessToken()).toBe('a');
    tm.invalidate('a');
    expect(await tm.getAccessToken()).toBe('new');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('invalidate of an already replaced token does not refresh again', async () => {
    const fetch = vi.fn();
    const { tm } = mk({ access_token: 'b', refresh_token: 'r', expires_at: 1_000_000 + 600_000 }, fetch);
    tm.invalidate('a');
    expect(await tm.getAccessToken()).toBe('b');
    expect(fetch).not.toHaveBeenCalled();
  });
});
