import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../app.tsx';
import { ApiError, type ApiClient, type Me } from '../lib/api.ts';
import { type Auth, type AuthUser, LoginError } from '../lib/auth.ts';
import type { WebConfig } from '../lib/config.ts';
import { createI18n } from '../lib/i18n.ts';
import { createServices } from '../lib/services.ts';
import en from '../locales/en.json';
import fr from '../locales/fr.json';

const ALICE: AuthUser = {
  accessToken: 'token',
  idToken: 'id',
  profile: { sub: 'kc-alice', name: 'Alice Acme', email: 'alice@acme.test' },
};

const ME: Me = {
  user: {
    id: '01a25215-ba26-7e56-9b98-a8af7abc7001',
    email: 'alice@acme.test',
    displayName: 'Alice Acme',
  },
  tenant: { id: '01a25215-ba26-7e56-9b98-a8af7abc7002', name: 'Acme', kind: 'organization' },
  entitlements: { maxMembers: 50 },
};

const CONFIG: WebConfig = {
  oidcIssuer: 'https://auth.newgate.localhost/realms/newgate',
  oidcClientId: 'newgate-web',
  sourceUrl: null,
};

interface Setup {
  path?: string;
  user?: AuthUser | null | 'pending';
  me?: () => Promise<Me>;
  completeLogin?: () => Promise<AuthUser>;
  config?: WebConfig;
}

function memoryStorage(): Storage {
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

function renderApp(setup: Setup = {}) {
  let current: AuthUser | null = null;
  const listeners = new Set<(user: AuthUser | null) => void>();
  const auth: Auth = {
    restore: vi.fn(() => {
      if (setup.user === 'pending') return new Promise<AuthUser | null>(() => undefined);
      current = setup.user === undefined ? ALICE : setup.user;
      return Promise.resolve(current);
    }),
    login: vi.fn(() => Promise.resolve()),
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
  const api: ApiClient = { getMe: vi.fn(setup.me ?? (() => Promise.resolve(ME))) };
  const i18n = createI18n({ storage: memoryStorage(), navigatorLanguages: ['fr-FR'] });
  const services = createServices({
    config: setup.config ?? CONFIG,
    auth,
    i18n,
    api: (handlers) => {
      onUnauthenticated = handlers.onUnauthenticated;
      return api;
    },
  });
  const path = setup.path ?? '/';
  const view = render(<App services={services} initialPath={path} />);
  void services.session.start(new URL(path, 'https://newgate.localhost').pathname);
  return {
    ...view,
    auth,
    api,
    i18n,
    expireSession: (reason: 'expired' | 'rejected' = 'expired') => {
      onUnauthenticated(reason);
    },
  };
}

async function axeViolations(): Promise<string[]> {
  const results = await axe.run(document.body, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    rules: { 'color-contrast': { enabled: false } },
  });
  return results.violations.map((v) => `${v.id}: ${v.help}`);
}

afterEach(() => {
  document.title = '';
});

describe('landing', () => {
  it('shows a sign-in button and the source link', async () => {
    const user = userEvent.setup();
    const { auth } = renderApp({ user: null });
    const signIn = await screen.findByRole('button', { name: fr.landing.signIn });
    expect(screen.getByRole('link', { name: fr.footer.source }).getAttribute('href')).toBe(
      '/source',
    );
    await user.click(signIn);
    expect(auth.login).toHaveBeenCalledOnce();
  });

  it('shows a loading status while the session is restored', async () => {
    renderApp({ user: 'pending' });
    expect((await screen.findByRole('status')).textContent).toContain(fr.app.loading);
  });
});

describe('shell', () => {
  it('shows the user, the tenant and an empty launcher', async () => {
    const user = userEvent.setup();
    renderApp();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Bienvenue, Alice Acme' }),
    ).toBeTruthy();
    const main = screen.getByRole('main');
    expect(within(main).getByText(fr.shell.tenant.replace('{{name}}', 'Acme'))).toBeTruthy();
    const launcher = screen.getByRole('button', { name: fr.launcher.button });
    expect(launcher.getAttribute('aria-expanded')).toBe('false');
    await user.click(launcher);
    expect(launcher.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(fr.launcher.empty)).toBeTruthy();
    expect(screen.getByRole('link', { name: fr.footer.source })).toBeTruthy();
  });

  it('account menu shows the email and the tenant', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Alice Acme' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByText('alice@acme.test')).toBeTruthy();
    expect(within(menu).getByText('Acme')).toBeTruthy();
  });

  it('account menu switches language and updates html lang', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Alice Acme' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'English' }));
    expect(document.documentElement.lang).toBe('en');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Welcome, Alice Acme' }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: en.footer.source })).toBeTruthy();
  });

  it('account menu logs out', async () => {
    const user = userEvent.setup();
    const { auth } = renderApp();
    await user.click(await screen.findByRole('button', { name: 'Alice Acme' }));
    await user.click(screen.getByRole('menuitem', { name: fr.account.signOut }));
    expect(auth.logout).toHaveBeenCalledOnce();
  });

  it('has banner, navigation, main and contentinfo landmarks', async () => {
    renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Bienvenue, Alice Acme' });
    expect(screen.getByRole('banner')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: fr.nav.main })).toBeTruthy();
    expect(screen.getByRole('main')).toBeTruthy();
    expect(screen.getByRole('contentinfo')).toBeTruthy();
  });

  it('skip link moves focus to main content', async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole('heading', { level: 1 });
    await user.click(screen.getByRole('link', { name: fr.nav.skip }));
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('expired session returns to the landing page with a notice', async () => {
    const { expireSession } = renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Bienvenue, Alice Acme' });
    act(() => {
      expireSession();
    });
    expect(await screen.findByRole('button', { name: fr.landing.signIn })).toBeTruthy();
    expect(screen.getByText(fr.login.errors.session_expired)).toBeTruthy();
  });

  it('a session rejected by the API says so, not that it expired', async () => {
    const { expireSession } = renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Bienvenue, Alice Acme' });
    act(() => {
      expireSession('rejected');
    });
    expect((await screen.findByRole('alert')).textContent).toBe(fr.login.errors.session_rejected);
  });

  it.each([
    ['tenant-not-provisioned', 403],
    ['member-limit-reached', 403],
    ['account-conflict', 409],
    ['account-disabled', 403],
    ['invalid-profile', 403],
    ['network', 0],
    ['unavailable', 503],
  ] as const)('getMe problem %s shows its translated message', async (slug, status) => {
    renderApp({ me: () => Promise.reject(new ApiError(status, `/problems/${slug}`)) });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(fr.problems[slug]);
  });

  it('getMe with an unknown problem shows the generic message', async () => {
    renderApp({ me: () => Promise.reject(new ApiError(500, '/problems/internal-error')) });
    expect((await screen.findByRole('alert')).textContent).toContain(fr.problems.generic);
  });
});

describe('login callback', () => {
  it('callback error shows a translated alert, not the raw error', async () => {
    renderApp({
      path: '/auth/callback?error=access_denied',
      completeLogin: () => Promise.reject(new LoginError('access_denied')),
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(fr.login.errors.access_denied);
    expect(alert.textContent).not.toContain('access_denied');
    expect(screen.getByRole('button', { name: fr.landing.signIn })).toBeTruthy();
  });

  it('successful callback shows the shell', async () => {
    const { auth } = renderApp({ path: '/auth/callback?code=abc&state=xyz' });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Bienvenue, Alice Acme' }),
    ).toBeTruthy();
    expect(auth.completeLogin).toHaveBeenCalledOnce();
    expect(auth.restore).not.toHaveBeenCalled();
  });
});

describe('source page', () => {
  it('is public and says the repository is not open yet', async () => {
    const { auth } = renderApp({ path: '/source', user: null });
    expect(await screen.findByRole('heading', { level: 1, name: fr.source.title })).toBeTruthy();
    expect(screen.getByText(/AGPL-3.0/, { selector: 'main p' })).toBeTruthy();
    expect(screen.getByText(fr.source.notYetPublic.replace('{{product}}', 'NewGate'))).toBeTruthy();
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('links to the repository when configured', async () => {
    renderApp({
      path: '/source',
      config: { ...CONFIG, sourceUrl: 'https://code.example.org/newgate' },
    });
    const link = await screen.findByRole('link', { name: fr.source.repository });
    expect(link.getAttribute('href')).toBe('https://code.example.org/newgate');
  });
});

describe('document title', () => {
  it('every route sets a distinct document title', async () => {
    const titles: string[] = [];
    const visit = async (setup: Setup, heading: string) => {
      const view = renderApp(setup);
      await screen.findByRole('heading', { level: 1, name: heading });
      await waitFor(() => {
        expect(document.title).toMatch(/ · NewGate$/);
      });
      titles.push(document.title);
      view.unmount();
    };
    await visit({ user: null }, fr.landing.title);
    await visit({}, 'Bienvenue, Alice Acme');
    await visit({ path: '/source', user: null }, fr.source.title);
    await visit({ path: '/nope', user: null }, fr.notFound.title);
    expect(new Set(titles).size).toBe(4);
  });
});

describe('accessibility', () => {
  it.each([
    ['landing', { user: null }, fr.landing.title],
    ['shell', {}, 'Bienvenue, Alice Acme'],
    ['source', { path: '/source', user: null }, fr.source.title],
    ['not found', { path: '/nope', user: null }, fr.notFound.title],
  ] as const)('%s page has no axe violations', async (_name, setup, heading) => {
    renderApp(setup);
    await screen.findByRole('heading', { level: 1, name: heading });
    expect(await axeViolations()).toEqual([]);
  });
});
