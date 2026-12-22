import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/store.js';

const crypto = {
  encrypt: (s) => Buffer.from('ENC:' + Buffer.from(s, 'utf8').toString('base64')),
  decrypt: (b) => {
    const t = b.toString();
    if (!t.startsWith('ENC:')) throw new Error('bad');
    return Buffer.from(t.slice(4), 'base64').toString('utf8');
  },
};

let dir, store;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-'));
  store = new Store(path.join(dir, 'sub'), crypto);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('Store', () => {
  it('settings round-trip and merge', () => {
    expect(store.getSettings()).toEqual({});
    store.setSettings({ a: 1 });
    store.setSettings({ b: 2 });
    expect(store.getSettings()).toEqual({ a: 1, b: 2 });
  });
  it('corrupt settings give {}', () => {
    store.setSettings({ a: 1 });
    fs.writeFileSync(path.join(dir, 'sub', 'settings.json'), '{oops');
    expect(store.getSettings()).toEqual({});
  });
  it('cache round-trip; missing or corrupt gives null', () => {
    expect(store.getCache()).toBeNull();
    const c = { events: [1], calendars: [2], lastSync: 3 };
    store.setCache(c);
    expect(store.getCache()).toEqual(c);
    store.setCache(null);
    expect(store.getCache()).toBeNull();
    store.setCache(c);
    fs.writeFileSync(path.join(dir, 'sub', 'cache.json'), '{oops');
    expect(store.getCache()).toBeNull();
  });
  it('secrets round-trip encrypted on disk', () => {
    expect(store.getSecret('tokens')).toBeNull();
    store.setSecret('tokens', { refresh_token: 'SUPERSECRET' });
    expect(store.getSecret('tokens')).toEqual({ refresh_token: 'SUPERSECRET' });
    const raw = fs.readFileSync(path.join(dir, 'sub', 'tokens.bin'));
    expect(raw.toString()).not.toContain('SUPERSECRET');
    expect(raw.toString('latin1')).not.toContain('SUPERSECRET');
  });
  it('corrupt secret gives null; clearSecret works and is a no-op when missing', () => {
    store.clearSecret('client');
    store.setSecret('client', { id: 1 });
    fs.writeFileSync(path.join(dir, 'sub', 'client.bin'), 'garbage');
    expect(store.getSecret('client')).toBeNull();
    store.clearSecret('client');
    expect(fs.existsSync(path.join(dir, 'sub', 'client.bin'))).toBe(false);
  });
  it('writes atomically via tmp then rename', () => {
    const calls = [];
    const orig = fs.renameSync;
    const spy = (a, b) => { calls.push([a, b]); return orig(a, b); };
    fs.renameSync = spy;
    try { store.setSettings({ a: 1 }); } finally { fs.renameSync = orig; }
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(calls[0][1] + '.tmp');
    expect(fs.existsSync(calls[0][0])).toBe(false);
  });
});
