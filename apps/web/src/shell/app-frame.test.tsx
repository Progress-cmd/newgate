import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import fr from '../locales/fr.json' with { type: 'json' };
import { axeViolations, CONFIG, renderApp } from '../test-support.tsx';

const apps = async () => within(await screen.findByRole('navigation', { name: fr.launcher.label }));

const openTrash = () =>
  renderApp({
    path: '/drive/trash',
    api: {
      listDriveTrash: () => Promise.resolve({ items: [], next: null }),
      getDriveUsage: () =>
        Promise.resolve({
          usedBytes: 1000,
          reservedBytes: 0,
          limitBytes: 5000,
          maxFileBytes: 1000,
          officeEnabled: false,
          previewEnabled: false,
        }),
    },
  });

describe('app frame', () => {
  it('always shows the apps, and marks the current one', async () => {
    openTrash();
    const nav = await apps();
    expect(nav.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
      '/mail',
      '/drive',
      '/calendar',
      '/contacts',
    ]);
    // La corbeille est dans Fichiers : l'appli reste la courante sur ses sous-pages.
    expect(nav.getByRole('link', { name: fr.launcher.files }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(nav.getByRole('link', { name: fr.launcher.mail }).hasAttribute('aria-current')).toBe(
      false,
    );
  });

  // Avec la seule visionneuse, l'instance a une origine de contenu mais pas de mail.
  it.each([
    ['a content origin without webmail', { webmail: false }, 0],
    ['a webmail', { contentOrigin: null, webmail: true }, 1],
  ])('lists Mail according to the webmail: %s', async (_, over, links) => {
    renderApp({ config: { ...CONFIG, ...over } });
    expect((await apps()).queryAllByRole('link', { name: fr.launcher.mail })).toHaveLength(links);
  });

  it('has no menu button on a page without a sidebar', async () => {
    renderApp();
    await apps();
    expect(screen.queryByRole('button', { name: fr.nav.menu })).toBeNull();
  });

  it('opens the sidebar on request, focuses it, and closes it with Escape', async () => {
    const user = userEvent.setup();
    openTrash();
    const toggle = await screen.findByRole('button', { name: fr.nav.menu });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(panel?.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
  });

  it('closes the sidebar when a link of it is followed, or when the focus leaves it', async () => {
    const user = userEvent.setup();
    openTrash();
    const toggle = await screen.findByRole('button', { name: fr.nav.menu });
    await user.click(toggle);
    await user.click(screen.getByRole('link', { name: fr.drive.trashLink }));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await user.click(toggle);
    screen.getByRole('main').querySelector<HTMLElement>('h1')?.focus();
    await waitFor(() => {
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
    });
  });

  it('gives the focus back when the backdrop is pressed', async () => {
    const user = userEvent.setup();
    openTrash();
    const toggle = await screen.findByRole('button', { name: fr.nav.menu });
    await user.click(toggle);
    const backdrop = document.querySelector<HTMLElement>('[data-backdrop]');
    if (backdrop === null) throw new Error('voile absent');
    await user.click(backdrop);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
  });

  it('names the open sidebar, and closes it when the screen becomes wide', async () => {
    const user = userEvent.setup();
    let widen: () => void = () => undefined;
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: (_: string, listener: (e: { matches: boolean }) => void) => {
        widen = () => {
          listener({ matches: true });
        };
      },
      removeEventListener: () => undefined,
    }));
    openTrash();
    const toggle = await screen.findByRole('button', { name: fr.nav.menu });
    await user.click(toggle);
    expect(document.activeElement).toBe(screen.getByRole('group', { name: fr.nav.menu }));
    act(widen);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    vi.unstubAllGlobals();
  });

  it('keeps one link to the source, the skip link and no accessibility violation', async () => {
    vi.stubGlobal('scrollTo', () => undefined);
    openTrash();
    await screen.findByText(fr.drive.trashPage.empty);
    expect(screen.getAllByRole('link', { name: fr.footer.source })).toHaveLength(1);
    expect(screen.getByRole('link', { name: fr.nav.skip }).getAttribute('href')).toBe('#contenu');
    expect(screen.getByRole('main').id).toBe('contenu');
    expect(await axeViolations()).toEqual([]);
  });

  it('puts the current section of Files in evidence, with the storage used', async () => {
    openTrash();
    const side = within(await screen.findByRole('navigation', { name: fr.drive.sections }));
    expect(side.getByRole('link', { name: fr.drive.trashLink }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(side.getByRole('link', { name: fr.drive.root }).hasAttribute('aria-current')).toBe(
      false,
    );
    expect(await screen.findByRole('meter', { name: fr.drive.quota.label })).toBeTruthy();
  });
});
