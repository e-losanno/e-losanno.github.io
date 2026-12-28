// What can go wrong when signing in to Google. Apart, so that the phone can use it too.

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
