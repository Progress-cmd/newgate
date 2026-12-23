import { ErrorResponse, User, UserManager } from 'oidc-client-ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebConfig } from './config.ts';
import { createAuth, LoginError, oidcSettings, type UserManagerLike } from './auth.ts';

const config: WebConfig = {
  oidcIssuer: 'https://auth.newgate.localhost/realms/newgate',
  oidcClientId: 'newgate-web',
  sourceUrl: null,
  contentOrigin: null,
  webmail: false,
};
const ORIGIN = 'https://newgate.localhost';
const SECRET = 'eyJ-secret-access-token';

function oidcUser(overrides: Partial<ConstructorParameters<typeof User>[0]> = {}): User {
  return new User({
    access_token: SECRET,
    id_token: 'eyJ-id-token',
    refresh_token: 'eyJ-refresh-token',
    token_type: 'Bearer',
    profile: {
      sub: 'kc-alice',
      iss: config.oidcIssuer,
      aud: 'newgate-web',
      exp: 2_000_000_000,
      iat: 1_000_000_000,
      name: 'Alice Acme',
      email: 'alice@acme.test',
    },
    ...overrides,
  });
}

class FakeUserManager implements UserManagerLike {
  silent: () => Promise<User | null> = () => Promise.resolve(oidcUser());
  callback: (url: string) => Promise<User> = () => Promise.resolve(oidcUser());
  readonly calls: { method: string; args: unknown }[] = [];
  private loaded = new Set<(user: User) => void>();
  private unloaded = new Set<() => void>();

  readonly events = {
    addUserLoaded: (cb: (user: User) => void) => {
      this.loaded.add(cb);
      return () => this.loaded.delete(cb);
    },
    addUserUnloaded: (cb: () => void) => {
      this.unloaded.add(cb);
      return () => this.unloaded.delete(cb);
    },
  };

  signinSilent(args?: unknown) {
    this.calls.push({ method: 'signinSilent', args });
    return this.silent();
  }
  signinRedirect(args?: unknown) {
    this.calls.push({ method: 'signinRedirect', args });
    return Promise.resolve();
  }
  signinRedirectCallback(url?: string) {
    this.calls.push({ method: 'signinRedirectCallback', args: url });
    return this.callback(url ?? '');
  }
  signoutRedirect(args?: unknown) {
    this.calls.push({ method: 'signoutRedirect', args });
    return Promise.resolve();
  }
  clearStaleState() {
    return Promise.resolve();
  }
  removeUser() {
    this.calls.push({ method: 'removeUser', args: undefined });
    this.emitUnloaded();
    return Promise.resolve();
  }
  emitLoaded(user: User) {
    for (const cb of this.loaded) cb(user);
  }
  emitUnloaded() {
    for (const cb of this.unloaded) cb();
  }
}

function setup(url = `${ORIGIN}/`) {
  const manager = new FakeUserManager();
  const replaceState = vi.fn();
  const auth = createAuth({
    config,
    userManager: manager,
    location: { href: url, origin: ORIGIN },
    history: { replaceState },
    language: () => 'fr',
  });
  return { manager, auth, replaceState };
}

describe('auth', () => {
  it('restore returns the user after a silent sign-in', async () => {
    const { auth } = setup();
    const user = await auth.restore();
    expect(user).toEqual({
      accessToken: SECRET,
      idToken: 'eyJ-id-token',
      profile: { sub: 'kc-alice', name: 'Alice Acme', email: 'alice@acme.test' },
    });
    expect(auth.current()).toEqual(user);
  });

  it('restore returns null when silent sign-in fails', async () => {
    const { auth, manager } = setup();
    manager.silent = () => Promise.reject(new ErrorResponse({ error: 'login_required' }));
    expect(await auth.restore()).toBeNull();
    expect(auth.current()).toBeNull();
  });

  it('login redirects with the current language', async () => {
    const { auth, manager } = setup();
    await auth.login();
    expect(manager.calls).toEqual([{ method: 'signinRedirect', args: { ui_locales: 'fr' } }]);
  });

  it('reauthenticate forces a fresh sign-in (max_age=0) in the current language', async () => {
    const { auth, manager } = setup();
    await auth.reauthenticate();
    expect(manager.calls).toEqual([
      { method: 'signinRedirect', args: { ui_locales: 'fr', max_age: 0 } },
    ]);
  });

  it('completeLogin cleans code and state from the URL', async () => {
    const { auth, manager, replaceState } = setup(`${ORIGIN}/auth/callback?code=abc&state=xyz`);
    const user = await auth.completeLogin();
    expect(user.profile.sub).toBe('kc-alice');
    expect(manager.calls[0]).toEqual({
      method: 'signinRedirectCallback',
      args: `${ORIGIN}/auth/callback?code=abc&state=xyz`,
    });
    expect(replaceState).toHaveBeenCalledWith(null, '', '/');
  });

  it('completeLogin maps error=access_denied to LoginError access_denied', async () => {
    const { auth, manager, replaceState } = setup(
      `${ORIGIN}/auth/callback?error=access_denied&state=xyz`,
    );
    manager.callback = () => Promise.reject(new ErrorResponse({ error: 'access_denied' }));
    await expect(auth.completeLogin()).rejects.toMatchObject({
      name: 'LoginError',
      code: 'access_denied',
    });
    expect(replaceState).toHaveBeenCalledWith(null, '', '/');
  });

  it('completeLogin maps a forged error without state to access_denied, not a crash', async () => {
    const { auth, manager } = setup(`${ORIGIN}/auth/callback?error=access_denied`);
    manager.callback = () => Promise.reject(new Error('No state in response'));
    await expect(auth.completeLogin()).rejects.toMatchObject({ code: 'access_denied' });
  });

  it('completeLogin maps an unknown state to LoginError invalid_state', async () => {
    const { auth, manager, replaceState } = setup(`${ORIGIN}/auth/callback?code=abc&state=forged`);
    manager.callback = () => Promise.reject(new Error('No matching state found in storage'));
    const error: unknown = await auth.completeLogin().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LoginError);
    expect(error).toMatchObject({ code: 'invalid_state' });
    expect(replaceState).toHaveBeenCalledWith(null, '', '/');
  });

  it('completeLogin maps other failures to unknown', async () => {
    const { auth, manager } = setup(`${ORIGIN}/auth/callback?code=abc&state=xyz`);
    manager.callback = () => Promise.reject(new TypeError('Failed to fetch'));
    await expect(auth.completeLogin()).rejects.toMatchObject({ code: 'unknown' });
  });

  it('logout sends id_token_hint', async () => {
    const { auth, manager } = setup();
    await auth.restore();
    await auth.logout();
    expect(manager.calls.at(-1)).toEqual({
      method: 'signoutRedirect',
      args: { id_token_hint: 'eyJ-id-token', extraQueryParams: { ui_locales: 'fr' } },
    });
  });

  it('notifies subscribers on automatic renewal and sign-out', async () => {
    const { auth, manager } = setup();
    const seen: (string | null)[] = [];
    const unsubscribe = auth.subscribe((user) => seen.push(user?.accessToken ?? null));
    await auth.restore();
    manager.emitLoaded(oidcUser({ access_token: 'renewed' }));
    manager.emitUnloaded();
    unsubscribe();
    manager.emitLoaded(oidcUser({ access_token: 'ignored' }));
    expect(seen).toEqual([SECRET, 'renewed', null]);
    expect(auth.current()?.accessToken).toBe('ignored');
  });
});

describe('renewal', () => {
  it('renew is single-flight: concurrent calls share one signinSilent', async () => {
    const { auth, manager } = setup();
    let resolve: (user: User) => void = () => undefined;
    manager.silent = () =>
      new Promise<User>((r) => {
        resolve = r;
      });
    const first = auth.renew();
    const second = auth.renew();
    resolve(oidcUser({ access_token: 'renewed' }));
    expect((await first)?.accessToken).toBe('renewed');
    expect((await second)?.accessToken).toBe('renewed');
    expect(manager.calls.filter((c) => c.method === 'signinSilent')).toHaveLength(1);
    // Une fois terminé, un nouveau renouvellement repart.
    manager.silent = () => Promise.resolve(oidcUser({ access_token: 'again' }));
    expect((await auth.renew())?.accessToken).toBe('again');
  });

  it('a failed renew returns the user renewed meanwhile by the automatic timer', async () => {
    const { auth, manager } = setup();
    await auth.restore();
    manager.silent = () => {
      manager.emitLoaded(oidcUser({ access_token: 'by-timer' }));
      return Promise.reject(new ErrorResponse({ error: 'invalid_grant' }));
    };
    expect((await auth.renew())?.accessToken).toBe('by-timer');
    expect(auth.current()?.accessToken).toBe('by-timer');
  });

  it('discard removes the user and its renewal timers from the manager', async () => {
    const { auth, manager } = setup();
    await auth.restore();
    const seen: (string | null)[] = [];
    auth.subscribe((user) => seen.push(user?.accessToken ?? null));
    await auth.discard();
    expect(manager.calls.at(-1)?.method).toBe('removeUser');
    expect(auth.current()).toBeNull();
    expect(seen).toEqual([null]);
  });
});

describe('oidc settings', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('uses the authorization code flow with PKCE on this origin', () => {
    const settings = oidcSettings(config, ORIGIN);
    expect(settings).toMatchObject({
      authority: config.oidcIssuer,
      client_id: 'newgate-web',
      redirect_uri: `${ORIGIN}/auth/callback`,
      silent_redirect_uri: `${ORIGIN}/silent-renew.html`,
      post_logout_redirect_uri: `${ORIGIN}/`,
      response_type: 'code',
      scope: 'openid profile email',
      automaticSilentRenew: true,
      monitorSession: false,
    });
    expect(settings.disablePKCE).not.toBe(true);
  });

  it('does not throw when sessionStorage is blocked', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    try {
      expect(() => oidcSettings(config, ORIGIN)).not.toThrow();
    } finally {
      if (original !== undefined) Object.defineProperty(window, 'sessionStorage', original);
    }
  });

  it('tokens are never written to localStorage or sessionStorage', async () => {
    const manager = new UserManager({
      ...oidcSettings(config, ORIGIN),
      metadata: {
        issuer: config.oidcIssuer,
        authorization_endpoint: `${config.oidcIssuer}/protocol/openid-connect/auth`,
        token_endpoint: `${config.oidcIssuer}/protocol/openid-connect/token`,
      },
    });
    await manager.storeUser(oidcUser());
    expect((await manager.getUser())?.access_token).toBe(SECRET);
    const stored = [localStorage, sessionStorage].flatMap((storage) =>
      Object.keys(storage).map((key) => storage.getItem(key) ?? ''),
    );
    for (const value of stored) {
      expect(value).not.toContain(SECRET);
      expect(value).not.toContain('eyJ-refresh-token');
      expect(value).not.toContain('eyJ-id-token');
    }
  });
});
