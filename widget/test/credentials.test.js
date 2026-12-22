import { describe, it, expect } from 'vitest';
import { parseClientJson } from '../src/main/credentials.js';
import S from '../src/shared/strings.js';

describe('parseClientJson', () => {
  it('parses the Google installed-client shape', () => {
    const t = '{"installed":{"client_id":"x.apps.googleusercontent.com","client_secret":"y","redirect_uris":["http://localhost"]}}';
    expect(parseClientJson(t)).toEqual({ clientId: 'x.apps.googleusercontent.com', clientSecret: 'y' });
  });
  it('rejects web clients', () => {
    const t = '{"web":{"client_id":"x","client_secret":"y"}}';
    expect(() => parseClientJson(t)).toThrow(S.badCredentials);
  });
  it('rejects invalid JSON and missing fields', () => {
    expect(() => parseClientJson('nope')).toThrow(S.badCredentials);
    expect(() => parseClientJson('{"installed":{"client_id":"x"}}')).toThrow(S.badCredentials);
    expect(() => parseClientJson('null')).toThrow(S.badCredentials);
  });
});
