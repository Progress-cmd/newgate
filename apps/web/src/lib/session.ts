// État de session de l'interface : chargement, anonyme (avec la raison éventuelle) ou connecté.
import {
  type Auth,
  type AuthUser,
  CALLBACK_PATH,
  LoginError,
  type LoginErrorCode,
} from './auth.ts';

/** session_expired : plus de jeton valable ; session_rejected : jeton valable, mais refusé par l'API. */
export type SessionReason = LoginErrorCode | 'session_expired' | 'session_rejected';

export type SessionState =
  | { status: 'loading' }
  | { status: 'anonymous'; reason: SessionReason | null }
  | { status: 'authenticated'; user: AuthUser };

export interface SessionStore {
  getState: () => SessionState;
  subscribe: (listener: () => void) => () => void;
  /** Retour de Keycloak sur CALLBACK_PATH, sinon restauration silencieuse. Une seule fois. */
  start: (pathname: string) => Promise<void>;
  /**
   * L'API refuse la session : retour à l'accueil, avec un message. État terminal : les jetons sont
   * oubliés, et un renouvellement tardif ne ramène pas le shell (seul un nouveau start le peut).
   */
  expire: (reason: 'session_expired' | 'session_rejected') => void;
}

export function createSessionStore(auth: Auth): SessionStore {
  let state: SessionState = { status: 'loading' };
  let started: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  function set(next: SessionState): void {
    state = next;
    for (const listener of listeners) listener();
  }

  // Renouvellements et déconnexion d'une session ouverte seulement : l'ouverture passe par start.
  auth.subscribe((user) => {
    if (state.status !== 'authenticated') return;
    set(user === null ? { status: 'anonymous', reason: null } : { status: 'authenticated', user });
  });

  async function run(pathname: string): Promise<void> {
    if (pathname === CALLBACK_PATH) {
      try {
        set({ status: 'authenticated', user: await auth.completeLogin() });
      } catch (error) {
        set({ status: 'anonymous', reason: error instanceof LoginError ? error.code : 'unknown' });
      }
      return;
    }
    const user = await auth.restore();
    set(user === null ? { status: 'anonymous', reason: null } : { status: 'authenticated', user });
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start(pathname) {
      started ??= run(pathname);
      return started;
    },
    expire(reason) {
      set({ status: 'anonymous', reason });
      void auth.discard().catch(() => undefined);
    },
  };
}
