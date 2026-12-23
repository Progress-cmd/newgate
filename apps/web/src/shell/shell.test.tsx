import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api.ts';
import { LoginError } from '../lib/auth.ts';
import en from '../locales/en.json';
import fr from '../locales/fr.json';
import { axeViolations, CONFIG, renderApp, type Setup } from '../test-support.tsx';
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
    expect(screen.getByRole('link', { name: fr.launcher.files })).toBeTruthy();
    expect(screen.getByRole('link', { name: fr.footer.source })).toBeTruthy();
  });

  // Avec la seule visionneuse, l'instance a une origine de contenu mais pas de mail.
  it.each([
    ['a content origin without webmail', { webmail: false }, 0],
    ['a webmail', { contentOrigin: null, webmail: true }, 1],
  ])('lists Mail in the launcher according to the webmail: %s', async (_, over, links) => {
    const user = userEvent.setup();
    renderApp({ config: { ...CONFIG, ...over } });
    await user.click(await screen.findByRole('button', { name: fr.launcher.button }));
    expect(screen.queryAllByRole('link', { name: fr.launcher.mail })).toHaveLength(links);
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

  it('account menu links to the account page of the identity provider, in a new tab', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Alice Acme' }));
    const manage = screen.getByRole('menuitem', { name: fr.account.manage });
    expect(manage.tagName).toBe('A');
    expect(manage.getAttribute('href')).toBe(`${CONFIG.oidcIssuer}/account/`);
    expect(manage.getAttribute('target')).toBe('_blank');
    expect(manage.getAttribute('rel')).toBe('noopener noreferrer');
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
