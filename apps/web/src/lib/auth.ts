// Authentification de l'interface (D-38) : OIDC Code + PKCE (S256) avec oidc-client-ts, client public.
// Les jetons restent en mémoire : jamais dans localStorage, sessionStorage ni l'URL. Le stockage de
// session ne garde que l'état et le vérificateur PKCE, le temps de la redirection vers Keycloak.
import {
  ErrorResponse,
  InMemoryWebStorage,
  type SigninRedirectArgs,
  type SigninSilentArgs,
  type SignoutRedirectArgs,
  type User,
  type UserManagerSettings,
  WebStorageStateStore,
} from 'oidc-client-ts';
import type { WebConfig } from './config.ts';
import { browserStorage } from './storage.ts';

export interface AuthUser {
  accessToken: string;
  idToken: string;
  profile: { sub: string; name?: string; email?: string };
}

export type LoginErrorCode = 'access_denied' | 'invalid_state' | 'unknown';

/** Échec du retour de connexion. Le message reste générique : l'interface traduit `code`. */
export class LoginError extends Error {
  override readonly name = 'LoginError';
  constructor(readonly code: LoginErrorCode) {
    super(`connexion refusée (${code})`);
  }
}

/** La partie de UserManager utilisée ici (remplaçable dans les tests). */
export interface UserManagerLike {
  signinSilent(args?: SigninSilentArgs): Promise<User | null>;
  signinRedirect(args?: SigninRedirectArgs): Promise<void>;
  signinRedirectCallback(url?: string): Promise<User>;
  signoutRedirect(args?: SignoutRedirectArgs): Promise<void>;
  clearStaleState(): Promise<void>;
  /** Oublie l'utilisateur et arrête ses minuteurs de renouvellement (événement userUnloaded). */
  removeUser(): Promise<void>;
  readonly events: {
    addUserLoaded(cb: (user: User) => void): () => void;
    addUserUnloaded(cb: () => void): () => void;
  };
}

export interface Auth {
  /** Restaure la session sans interaction (iframe prompt=none) ; null si aucune session Keycloak. */
  restore: () => Promise<AuthUser | null>;
  /** Redirige vers Keycloak. */
  login: () => Promise<void>;
  /** Redirige vers Keycloak en exigeant une nouvelle saisie (`max_age=0`) : connexion récente. */
  reauthenticate: () => Promise<void>;
  /** Termine la connexion au retour de Keycloak et nettoie l'URL ; rejette avec LoginError. */
  completeLogin: () => Promise<AuthUser>;
  /** Renouvelle les jetons (jeton de rafraîchissement, sinon iframe) ; null en cas d'échec. */
  renew: () => Promise<AuthUser | null>;
  /** Oublie les jetons sans quitter la session Keycloak (session refusée ou expirée côté API). */
  discard: () => Promise<void>;
  /** Déconnexion de Keycloak (end_session avec id_token_hint), puis retour à l'accueil. */
  logout: () => Promise<void>;
  current: () => AuthUser | null;
  subscribe: (listener: (user: AuthUser | null) => void) => () => void;
}

export const CALLBACK_PATH = '/auth/callback';
export const SILENT_RENEW_PATH = '/silent-renew.html';

/** Réglages OIDC de l'interface servie sur `origin`. */
export function oidcSettings(config: WebConfig, origin: string): UserManagerSettings {
  return {
    authority: config.oidcIssuer,
    client_id: config.oidcClientId,
    redirect_uri: `${origin}${CALLBACK_PATH}`,
    silent_redirect_uri: `${origin}${SILENT_RENEW_PATH}`,
    post_logout_redirect_uri: `${origin}/`,
    response_type: 'code',
    scope: 'openid profile email',
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
    stateStore: new WebStorageStateStore({
      store: browserStorage('sessionStorage'),
      prefix: 'newgate.oidc.',
    }),
    automaticSilentRenew: true,
    // Pas d'iframe de surveillance de session (check_session) : une seule iframe, celle du renouvellement.
    monitorSession: false,
    loadUserInfo: false,
    silentRequestTimeoutInSeconds: 5,
  };
}

function toAuthUser(user: User): AuthUser {
  const profile: AuthUser['profile'] = { sub: user.profile.sub };
  if (typeof user.profile.name === 'string') profile.name = user.profile.name;
  if (typeof user.profile.email === 'string') profile.email = user.profile.email;
  return { accessToken: user.access_token, idToken: user.id_token ?? '', profile };
}

function loginError(error: unknown, url: string): LoginError {
  const returned = new URL(url).searchParams.get('error');
  const code = returned ?? (error instanceof ErrorResponse ? error.error : null);
  if (code === 'access_denied') return new LoginError('access_denied');
  if (code !== null) return new LoginError('unknown');
  if (error instanceof Error && /\bstate\b/i.test(error.message)) {
    return new LoginError('invalid_state');
  }
  return new LoginError('unknown');
}

export interface CreateAuthOptions {
  config: WebConfig;
  userManager: UserManagerLike;
  location?: Pick<Location, 'href' | 'origin'>;
  history?: Pick<History, 'replaceState'>;
  /** Langue courante de l'interface, transmise à Keycloak (ui_locales). */
  language: () => string;
}

export function createAuth(options: CreateAuthOptions): Auth {
  const manager = options.userManager;
  const location = options.location ?? globalThis.location;
  const history = options.history ?? globalThis.history;
  const listeners = new Set<(user: AuthUser | null) => void>();
  let current: AuthUser | null = null;

  function set(user: User | null): AuthUser | null {
    current = user === null ? null : toAuthUser(user);
    for (const listener of listeners) listener(current);
    return current;
  }

  // Renouvellement automatique (avant expiration) et fin de session signalés par oidc-client-ts.
  manager.events.addUserLoaded((user) => set(user));
  manager.events.addUserUnloaded(() => set(null));

  // Un seul renouvellement à la fois : avec la rotation des jetons de rafraîchissement, deux
  // renouvellements simultanés présenteraient le même jeton, et le second serait refusé.
  let renewing: Promise<AuthUser | null> | null = null;

  async function renewOnce(): Promise<AuthUser | null> {
    const before = current?.accessToken;
    try {
      return set(await manager.signinSilent({ ui_locales: options.language() }));
    } catch {
      // Le minuteur automatique a pu renouveler entre-temps avec le même jeton de rafraîchissement.
      if (current !== null && current.accessToken !== before) return current;
      return set(null);
    } finally {
      renewing = null;
    }
  }

  function silent(): Promise<AuthUser | null> {
    renewing ??= renewOnce();
    return renewing;
  }

  return {
    async restore() {
      await manager.clearStaleState().catch(() => undefined);
      return silent();
    },
    login: () => manager.signinRedirect({ ui_locales: options.language() }),
    reauthenticate: () => manager.signinRedirect({ ui_locales: options.language(), max_age: 0 }),
    async completeLogin() {
      const url = location.href;
      try {
        const user = set(await manager.signinRedirectCallback(url));
        if (user === null) throw new LoginError('unknown');
        return user;
      } catch (error) {
        throw error instanceof LoginError ? error : loginError(error, url);
      } finally {
        // Ni code ni state dans l'historique du navigateur, réussite ou échec.
        history.replaceState(null, '', '/');
      }
    },
    renew: silent,
    async discard() {
      await manager.removeUser();
      if (current !== null) set(null);
    },
    async logout() {
      const idToken = current?.idToken;
      const args: SignoutRedirectArgs = { extraQueryParams: { ui_locales: options.language() } };
      if (idToken !== undefined && idToken !== '') args.id_token_hint = idToken;
      set(null);
      await manager.signoutRedirect(args);
    },
    current: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
