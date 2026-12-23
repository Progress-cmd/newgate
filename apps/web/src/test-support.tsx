// Rendu de l'application pour les tests : session, client API et i18n simulés.
import { render } from '@testing-library/react';
import axe from 'axe-core';
import type { i18n } from 'i18next';
import { vi } from 'vitest';
import { App } from './app.tsx';
import type { ApiClient, Me } from './lib/api.ts';
import type { Auth, AuthUser } from './lib/auth.ts';
import type { WebConfig } from './lib/config.ts';
import { createI18n } from './lib/i18n.ts';
import { createPreferences, type Preferences } from './lib/preferences.ts';
import { createServices, type Services } from './lib/services.ts';
import type { ContentSender } from './lib/upload.ts';

export const ALICE: AuthUser = {
  accessToken: 'token',
  idToken: 'id',
  profile: { sub: 'kc-alice', name: 'Alice Acme', email: 'alice@acme.test' },
};

export const ME: Me = {
  user: {
    id: '01a25215-ba26-7e56-9b98-a8af7abc7001',
    email: 'alice@acme.test',
    displayName: 'Alice Acme',
  },
  tenant: { id: '01a25215-ba26-7e56-9b98-a8af7abc7002', name: 'Acme', kind: 'organization' },
  entitlements: { maxMembers: 50 },
};

export const CONFIG: WebConfig = {
  oidcIssuer: 'https://auth.newgate.localhost/realms/newgate',
  oidcClientId: 'newgate-web',
  sourceUrl: null,
  contentOrigin: 'https://content.newgate.localhost',
  webmail: true,
};

export interface Setup {
  /** Méthodes du client API (getMe par défaut). */
  api?: Partial<ApiClient>;
  /** Envoi du contenu des téléversements. */
  send?: ContentSender;
  path?: string;
  user?: AuthUser | null | 'pending';
  me?: () => Promise<Me>;
  completeLogin?: () => Promise<AuthUser>;
  config?: WebConfig;
  /** Préférences de l'appareil ; neuves par défaut. */
  preferences?: Preferences;
}

export function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => {
      data.clear();
    },
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => {
      data.delete(k);
    },
    setItem: (k, v) => {
      data.set(k, v);
    },
  };
}

export interface Rendered {
  container: HTMLElement;
  unmount: () => void;
  auth: Auth;
  api: ApiClient;
  i18n: i18n;
  services: Services;
  expireSession: (reason?: 'expired' | 'rejected') => void;
}

export function renderApp(setup: Setup = {}): Rendered {
  let current: AuthUser | null = null;
  const listeners = new Set<(user: AuthUser | null) => void>();
  const auth: Auth = {
    restore: vi.fn(() => {
      if (setup.user === 'pending') return new Promise<AuthUser | null>(() => undefined);
      current = setup.user === undefined ? ALICE : setup.user;
      return Promise.resolve(current);
    }),
    login: vi.fn(() => Promise.resolve()),
    reauthenticate: vi.fn(() => Promise.resolve()),
    completeLogin: vi.fn(setup.completeLogin ?? (() => Promise.resolve(ALICE))),
    renew: vi.fn(() => Promise.resolve(current)),
    discard: vi.fn(() => Promise.resolve()),
    logout: vi.fn(() => Promise.resolve()),
    current: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  let onUnauthenticated: (reason: 'expired' | 'rejected') => void = () => undefined;
  const api = {
    getMe: vi.fn(setup.me ?? (() => Promise.resolve(ME))),
    ...setup.api,
  } as Partial<ApiClient> as ApiClient;
  const i18n = createI18n({ storage: memoryStorage(), navigatorLanguages: ['fr-FR'] });
  const services = createServices({
    config: setup.config ?? CONFIG,
    auth,
    i18n,
    preferences: setup.preferences ?? createPreferences(memoryStorage()),
    ...(setup.send === undefined ? {} : { send: setup.send }),
    api: (handlers) => {
      onUnauthenticated = handlers.onUnauthenticated;
      return api;
    },
  });
  const path = setup.path ?? '/';
  const view = render(<App services={services} initialPath={path} />);
  void services.session.start(new URL(path, 'https://newgate.localhost').pathname);
  return {
    container: view.container,
    unmount: view.unmount,
    services,
    auth,
    api,
    i18n,
    expireSession: (reason: 'expired' | 'rejected' = 'expired') => {
      onUnauthenticated(reason);
    },
  };
}

export async function axeViolations(): Promise<string[]> {
  const results = await axe.run(document.body, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    // jsdom ne charge pas le contenu des iframes.
    iframes: false,
    rules: { 'color-contrast': { enabled: false } },
  });
  return results.violations.map((v) => `${v.id}: ${v.help}`);
}
