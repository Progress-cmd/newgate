import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient, type AppPassword } from '../lib/api.ts';
import { rememberReauth } from '../lib/reauth.ts';
import { axeViolations, renderApp } from '../test-support.tsx';

const SECRET = 'abcd-efgh-ijkl-mnop';
/** Le secret est affiché par groupes : on cherche le `code` qui le contient entier. */
const secretShown = () =>
  [...document.querySelectorAll('code')].some((code) => code.textContent === SECRET);

const MAIL_SETTINGS = {
  imap: { host: 'dav.newgate.localhost', port: 993 },
  smtp: { host: 'dav.newgate.localhost', port: 465 },
  username: 'alice@newgate.localhost',
} as const;

function fakeSync(options: { reauthenticate?: boolean; mail?: boolean } = {}) {
  const passwords: AppPassword[] = [
    { id: 'ap1', label: 'Ancien téléphone', profile: 'dav', createdAt: '2026-11-02T08:00:00Z' },
  ];
  let refuse = options.reauthenticate === true;
  const api: Partial<ApiClient> = {
    getDavSettings: vi.fn(() =>
      Promise.resolve({ server: 'https://dav.newgate.localhost', username: 'u123@dav.test' }),
    ),
    getMailSettings: vi.fn(() => Promise.resolve(options.mail === true ? MAIL_SETTINGS : null)),
    listAppPasswords: vi.fn(() => Promise.resolve([...passwords])),
    createAppPassword: vi.fn((label: string, profile: 'dav' | 'mail') => {
      if (refuse) {
        refuse = false;
        return Promise.reject(new ApiError(401, '/problems/reauthentication-required'));
      }
      passwords.push({ id: 'ap2', label, profile, createdAt: '2026-12-09T10:00:00Z' });
      return Promise.resolve({
        id: 'ap2',
        secret: SECRET,
        username: 'u123@dav.test',
        server: 'https://dav.newgate.localhost',
      });
    }),
    revokeAllAppPasswords: vi.fn(() => {
      passwords.splice(0);
      return Promise.resolve();
    }),
    revokeAppPassword: vi.fn((id: string) => {
      passwords.splice(
        passwords.findIndex((p) => p.id === id),
        1,
      );
      return Promise.resolve();
    }),
  };
  return api;
}

afterEach(() => {
  sessionStorage.clear();
});

describe('sync page', () => {
  it('gives the server address and the user name, each with a copy button', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/sync', api: fakeSync() });
    expect(await screen.findByRole('heading', { level: 1, name: 'Synchronisation' })).toBeTruthy();
    expect(await screen.findByText('https://dav.newgate.localhost')).toBeTruthy();
    expect(screen.getByText('u123@dav.test')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: "Copier l'adresse du serveur" }));
    expect(await navigator.clipboard.readText()).toBe('https://dav.newgate.localhost');
    // Retour visible : le bouton dit « Copié ».
    expect(await screen.findByRole('button', { name: 'Copié' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Android (DAVx⁵)' })).toBeTruthy();
    // Google Agenda masque par défaut les agendas des autres comptes : relevé sur un vrai téléphone.
    expect(screen.getByText(/Google Agenda.*comptes non Google/)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Thunderbird' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'iPhone et iPad' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('shows a new password once, with a copy button, and never again', async () => {
    const user = userEvent.setup();
    const view = renderApp({ path: '/sync', api: fakeSync() });
    await user.type(await screen.findByLabelText("Nom de l'appareil"), 'Téléphone');
    await user.click(screen.getByRole('button', { name: 'Créer un mot de passe' }));
    const shown = await screen.findByRole('region', { name: 'Mot de passe pour « Téléphone »' });
    expect(shown.querySelector('code')?.textContent).toBe(SECRET);
    // Par groupes de 4 à l'écran, pour la saisie sur un téléphone ; le texte reste entier.
    expect([...shown.querySelectorAll('code > span')].map((s) => s.textContent)).toEqual([
      'abcd',
      '-efg',
      'h-ij',
      'kl-m',
      'nop',
    ]);
    await user.click(within(shown).getByRole('button', { name: 'Copier le mot de passe' }));
    expect(await navigator.clipboard.readText()).toBe(SECRET);
    expect(await screen.findByText('Téléphone')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);

    view.unmount();
    renderApp({ path: '/sync', api: fakeSync() });
    await screen.findByText('Ancien téléphone');
    expect(secretShown()).toBe(false);
  });

  it('asks for a fresh sign-in, then resumes the creation on return', async () => {
    const user = userEvent.setup();
    const first = renderApp({ path: '/sync', api: fakeSync({ reauthenticate: true }) });
    await user.type(await screen.findByLabelText("Nom de l'appareil"), 'Téléphone');
    await user.click(screen.getByRole('button', { name: 'Créer un mot de passe' }));
    // Prévenir avant de quitter la page pour Keycloak.
    expect(await screen.findByText('Confirmez votre identité pour continuer.')).toBeTruthy();
    expect(first.auth.reauthenticate).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await waitFor(() => {
      expect(first.auth.reauthenticate).toHaveBeenCalledTimes(1);
    });
    first.unmount();

    // Retour de Keycloak : la page de rappel ramène à /sync, qui reprend la création.
    const api = fakeSync();
    renderApp({ path: '/auth/callback?code=c&state=s', api });
    expect(await screen.findByRole('heading', { level: 1, name: 'Synchronisation' })).toBeTruthy();
    await waitFor(() => {
      expect(api.createAppPassword).toHaveBeenCalledWith('Téléphone', 'dav');
    });
    await waitFor(() => {
      expect(secretShown()).toBe(true);
    });
  });

  it('does not create anything from a pending label without the sign-in round trip', async () => {
    rememberReauth(
      sessionStorage,
      { returnTo: '/sync', appPassword: { label: 'Piège', profile: 'dav' } },
      0,
    );
    const api = fakeSync();
    renderApp({ path: '/sync', api });
    await screen.findByText('Ancien téléphone');
    expect(api.createAppPassword).not.toHaveBeenCalled();
  });

  it('offers no mail profile nor mail settings to a user without a mail address', async () => {
    renderApp({ path: '/sync', api: fakeSync() });
    await screen.findByText('Ancien téléphone');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText(/IMAP/)).toBeNull();
  });

  it('shows the mail settings and creates a mail password when chosen', async () => {
    const user = userEvent.setup();
    const api = fakeSync({ mail: true });
    renderApp({ path: '/sync', api });
    expect(await screen.findByText('alice@newgate.localhost')).toBeTruthy();
    expect(screen.getByText('dav.newgate.localhost, port 993, SSL/TLS')).toBeTruthy();
    expect(screen.getByText('dav.newgate.localhost, port 465, SSL/TLS')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Copier le serveur de réception' }));
    expect(await navigator.clipboard.readText()).toBe('dav.newgate.localhost');

    const group = screen.getByRole('radiogroup', { name: 'Usage du mot de passe' });
    expect(
      within(group).getByRole<HTMLInputElement>('radio', { name: 'Agenda et contacts' }).checked,
    ).toBe(true);
    await user.click(within(group).getByRole('radio', { name: 'Mail' }));
    await user.type(screen.getByLabelText("Nom de l'appareil"), 'Téléphone');
    await user.click(screen.getByRole('button', { name: 'Créer un mot de passe' }));
    await waitFor(() => {
      expect(api.createAppPassword).toHaveBeenCalledWith('Téléphone', 'mail');
    });
    expect(await screen.findByText('Mail · créé le 9 décembre 2026')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Mail dans Thunderbird' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('resumes a mail password after the sign-in, not a calendar one', async () => {
    const user = userEvent.setup();
    const first = renderApp({ path: '/sync', api: fakeSync({ reauthenticate: true, mail: true }) });
    await user.click(await screen.findByRole('radio', { name: 'Mail' }));
    await user.type(screen.getByLabelText("Nom de l'appareil"), 'Téléphone');
    await user.click(screen.getByRole('button', { name: 'Créer un mot de passe' }));
    await user.click(await screen.findByRole('button', { name: 'Continuer' }));
    first.unmount();
    const api = fakeSync({ mail: true });
    renderApp({ path: '/auth/callback?code=c&state=s', api });
    await waitFor(() => {
      expect(api.createAppPassword).toHaveBeenCalledWith('Téléphone', 'mail');
    });
  });

  it('revokes a password after a confirmation', async () => {
    const user = userEvent.setup();
    const api = fakeSync();
    renderApp({ path: '/sync', api });
    await user.click(await screen.findByRole('button', { name: 'Révoquer Ancien téléphone' }));
    const dialog = await screen.findByRole('dialog', { name: 'Révoquer « Ancien téléphone » ?' });
    await user.click(within(dialog).getByRole('button', { name: 'Révoquer' }));
    await waitFor(() => {
      expect(api.revokeAppPassword).toHaveBeenCalledWith('ap1');
    });
    await waitFor(() => {
      expect(screen.queryByText('Ancien téléphone')).toBeNull();
    });
    // La ligne a disparu : le focus va sur le champ du nom de l'appareil.
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText("Nom de l'appareil"));
    });
  });

  it('says a new account password keeps the devices, and revokes them all after a confirmation', async () => {
    const user = userEvent.setup();
    const api = fakeSync();
    renderApp({ path: '/sync', api });
    expect(await screen.findByText(/Changer le mot de passe de votre compte/)).toBeTruthy();
    // Un secret encore affiché ne vaudra plus rien : il disparaît aussi.
    await user.type(screen.getByLabelText("Nom de l'appareil"), 'Téléphone');
    await user.click(screen.getByRole('button', { name: 'Créer un mot de passe' }));
    await waitFor(() => {
      expect(secretShown()).toBe(true);
    });
    await user.click(screen.getByRole('button', { name: 'Tout révoquer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Déconnecter tous vos appareils ?' });
    expect(await axeViolations()).toEqual([]);
    expect(api.revokeAllAppPasswords).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Tout révoquer' }));
    expect(await screen.findByText("Aucun mot de passe d'application.")).toBeTruthy();
    expect(api.revokeAllAppPasswords).toHaveBeenCalledTimes(1);
    expect(secretShown()).toBe(false);
    // Plus rien à révoquer : ni avertissement, ni bouton.
    expect(screen.queryByRole('button', { name: 'Tout révoquer' })).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText("Nom de l'appareil"));
    });
  });

  it('keeps the list and says so when revoking them all fails', async () => {
    const user = userEvent.setup();
    const api = fakeSync();
    api.revokeAllAppPasswords = vi.fn(() => Promise.reject(new ApiError(503, '/problems/x')));
    renderApp({ path: '/sync', api });
    await user.click(await screen.findByRole('button', { name: 'Tout révoquer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Déconnecter tous vos appareils ?' });
    await user.click(within(dialog).getByRole('button', { name: 'Tout révoquer' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Ancien téléphone')).toBeTruthy();
  });

  it('shows what is left when revoking fails half way', async () => {
    const user = userEvent.setup();
    const api = fakeSync();
    const all = api.revokeAllAppPasswords;
    // Stalwart détruit tout, puis ne répond plus.
    api.revokeAllAppPasswords = vi.fn(async () => {
      await all?.();
      throw new ApiError(503, '/problems/x');
    });
    renderApp({ path: '/sync', api });
    await user.type(await screen.findByLabelText("Nom de l'appareil"), 'Téléphone');
    await user.click(screen.getByRole('button', { name: 'Créer un mot de passe' }));
    await waitFor(() => {
      expect(secretShown()).toBe(true);
    });
    await user.click(screen.getByRole('button', { name: 'Tout révoquer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Déconnecter tous vos appareils ?' });
    await user.click(within(dialog).getByRole('button', { name: 'Tout révoquer' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(await screen.findByText("Aucun mot de passe d'application.")).toBeTruthy();
    expect(secretShown()).toBe(false);
  });

  it('drops the error of a first try once everything is revoked', async () => {
    const user = userEvent.setup();
    const api = fakeSync();
    const all = api.revokeAllAppPasswords;
    api.revokeAllAppPasswords = vi
      .fn(() => all?.() ?? Promise.resolve())
      .mockRejectedValueOnce(new ApiError(503, '/problems/x'));
    renderApp({ path: '/sync', api });
    for (const failed of [true, false]) {
      await user.click(await screen.findByRole('button', { name: 'Tout révoquer' }));
      const dialog = await screen.findByRole('dialog', {
        name: 'Déconnecter tous vos appareils ?',
      });
      await user.click(within(dialog).getByRole('button', { name: 'Tout révoquer' }));
      if (failed) expect(await screen.findByRole('alert')).toBeTruthy();
    }
    expect(await screen.findByText("Aucun mot de passe d'application.")).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is in the account menu', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Alice Acme' }));
    expect(screen.getByRole('menuitem', { name: 'Synchronisation' })).toBeTruthy();
  });
});
