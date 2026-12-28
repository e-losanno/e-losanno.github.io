// Requests to Google's APIs with the user's token, and what can go wrong.
import { AuthError } from './errors.js';

export class OfflineError extends Error {
  constructor(message = 'Offline') {
    super(message);
    this.name = 'OfflineError';
  }
}

export class ForbiddenError extends Error {
  constructor(message = 'Forbidden', { fromGmail = false } = {}) {
    super(message);
    this.name = 'ForbiddenError';
    this.fromGmail = fromGmail;
  }
}

export class NotFoundError extends Error {
  constructor(message = 'Not found') {
    super(message);
    this.name = 'NotFoundError';
  }
}

/** 403 reasons that only mean "slow down": temporary, like a 429. */
const RATE_LIMITS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded']);

export class GoogleApi {
  constructor({ fetch, tokens, base }) {
    this.fetch = fetch;
    this.tokens = tokens;
    this.base = base;
  }

  async #token() {
    try {
      return await this.tokens.getAccessToken();
    } catch (e) {
      if (e instanceof AuthError) throw e;
      throw new OfflineError(); // token endpoint unreachable, 429 or 5xx
    }
  }

  async request(method, path, opts = {}) {
    const token = await this.#token();
    const res = await this.#send(method, path, token, opts);
    if (res.status !== 401) return this.#handle(res, opts);
    // The access token may have been revoked before its expiry: get a new one and try once more.
    this.tokens.invalidate?.(token);
    const retry = await this.#send(method, path, await this.#token(), opts);
    return this.#handle(retry, opts);
  }

  async #send(method, path, token, { query, body, etag }) {
    let url = this.base + path;
    if (query) url += '?' + new URLSearchParams(query).toString();
    const headers = { Authorization: `Bearer ${token}` };
    if (etag) headers['If-Match'] = etag;
    const init = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    try {
      return await this.fetch(url, init);
    } catch {
      throw new OfflineError();
    }
  }

  async #handle(res, { fromGmail = false, okStatuses = [] }) {
    if (res.ok || okStatuses.includes(res.status)) {
      if (res.status === 204 || okStatuses.includes(res.status)) return null;
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }
    let message = `Google ${res.status}`;
    let reasons = [];
    try {
      const data = JSON.parse(await res.text());
      if (data?.error?.message) message = data.error.message;
      if (Array.isArray(data?.error?.errors)) reasons = data.error.errors.map((x) => x?.reason);
    } catch { /* non-JSON error body */ }
    if (res.status === 401) throw new AuthError();
    if (res.status === 403 && reasons.some((r) => RATE_LIMITS.has(r))) throw new OfflineError(message);
    if (res.status === 403) throw new ForbiddenError(message, { fromGmail });
    if (res.status === 404) throw new NotFoundError(message);
    if (res.status === 429 || res.status >= 500) throw new OfflineError(message);
    throw new Error(message);
  }
}
