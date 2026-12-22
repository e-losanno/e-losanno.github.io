import S from '../shared/strings.js';

export function parseClientJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(S.badCredentials);
  }
  const c = data && typeof data === 'object' ? data.installed : null;
  if (!c || typeof c !== 'object' || typeof c.client_id !== 'string' || !c.client_id ||
      typeof c.client_secret !== 'string' || !c.client_secret) {
    throw new Error(S.badCredentials);
  }
  return { clientId: c.client_id, clientSecret: c.client_secret };
}
