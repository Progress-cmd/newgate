// Services de l'interface, créés une fois au démarrage (main.tsx) ou par les tests.
import { QueryClient } from '@tanstack/react-query';
import type { i18n } from 'i18next';
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { ApiClient } from './api.ts';
import type { Auth } from './auth.ts';
import type { WebConfig } from './config.ts';
import { createPreferences, type Preferences } from './preferences.ts';
import { createSessionStore, type SessionState, type SessionStore } from './session.ts';
import { browserStorage } from './storage.ts';
import {
  type ContentSender,
  createContentSender,
  createUploadQueue,
  type UploadQueue,
} from './upload.ts';

export interface Services {
  config: WebConfig;
  auth: Auth;
  i18n: i18n;
  api: ApiClient;
  session: SessionStore;
  queryClient: QueryClient;
  /** Préférences d'affichage de cet appareil. */
  preferences: Preferences;
  /** File de téléversement du drive, qui survit à la navigation entre dossiers. */
  uploads: UploadQueue;
}

export interface CreateServicesOptions {
  config: WebConfig;
  auth: Auth;
  i18n: i18n;
  /** Fabrique du client API ; onUnauthenticated ramène à l'accueil. */
  api: (handlers: {
    onUnauthenticated: (reason: 'expired' | 'rejected') => void;
    onMailboxFull: () => void;
  }) => ApiClient;
  /** Envoi du contenu d'un téléversement ; par défaut XMLHttpRequest avec le jeton courant. */
  send?: ContentSender;
  /** Préférences ; par défaut celles du navigateur. */
  preferences?: Preferences;
}

export function createServices(options: CreateServicesOptions): Services {
  const session = createSessionStore(options.auth);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const api = options.api({
    onUnauthenticated: (reason) => {
      queryClient.clear();
      session.expire(reason === 'rejected' ? 'session_rejected' : 'session_expired');
    },
    // La jauge de Mail se relit : elle ne contredit pas le refus.
    onMailboxFull: () => void queryClient.invalidateQueries({ queryKey: ['mail', 'space'] }),
  });
  return {
    config: options.config,
    auth: options.auth,
    i18n: options.i18n,
    api,
    session,
    queryClient,
    preferences: options.preferences ?? createPreferences(browserStorage('localStorage')),
    uploads: createUploadQueue({
      api,
      send: options.send ?? createContentSender({ auth: options.auth }),
    }),
  };
}

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (services === null) throw new Error('ServicesContext absent');
  return services;
}

export function useSession(): SessionState {
  const { session } = useServices();
  return useSyncExternalStore(session.subscribe, session.getState);
}
