import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient, type Contact } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { letterOf } from './place.ts';
import { axeViolations, CONFIG, renderApp } from '../../test-support.tsx';

const HELENE: Contact = {
  id: 'c1',
  addressBookId: 'ab1',
  name: { given: 'Hélène', family: 'Durand', full: 'Hélène Durand' },
  emails: [{ type: 'work', value: 'helene@example.org' }],
  phones: [{ type: 'mobile', value: '+33 6 12 34 56 78' }],
  address: { street: '1 rue de la Paix', postcode: '75002', locality: 'Paris', country: 'France' },
  organization: '<b>Durand & fils</b>',
  note: '<script>alert(1)</script>',
};

type Books = { id: string; name: string; isDefault: boolean }[];

/** Carnet de 2 000 contacts, servi par pages comme l'API (curseur opaque). */
function fakeContacts(books = [{ id: 'ab1', name: 'Contacts', isDefault: true }]) {
  const all: Contact[] = [
    HELENE,
    ...Array.from({ length: 1999 }, (_, i) => ({
      ...HELENE,
      id: `c${String(i + 2)}`,
      name: { full: `Contact ${String(i + 2).padStart(4, '0')}` },
      emails: [],
      phones: [],
      address: undefined,
      organization: undefined,
      note: undefined,
    })),
  ];
  let refusal: Error | null = null;
  let silent = false;
  const api: Partial<ApiClient> = {
    listAddressBooks: vi.fn(() => Promise.resolve(books)),
    listContacts: vi.fn(
      ({
        query,
        cursor,
        limit = 100,
        addressBookId,
      }: {
        query?: string;
        cursor?: string;
        limit?: number;
        addressBookId?: string;
      }) => {
        // Recherche sans accents ni casse, comme l'API.
        const fold = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
        const matches = all.filter(
          (c) =>
            (addressBookId === undefined || c.addressBookId === addressBookId) &&
            (query === undefined ||
              fold([c.name.full, ...c.emails.map((e) => e.value)].join(' ')).includes(fold(query))),
        );
        const start = cursor === undefined ? 0 : Number(cursor);
        const items = matches.slice(start, start + limit);
        const next = start + limit < matches.length ? String(start + limit) : null;
        return Promise.resolve({ items, next });
      },
    ),
    getContact: vi.fn((id: string) => {
      const found = all.find((c) => c.id === id);
      return found === undefined
        ? Promise.reject(new ApiError(404, '/problems/not-found'))
        : Promise.resolve(found);
    }),
    createContact: vi.fn(() => Promise.resolve(HELENE)),
    updateContact: vi.fn(() => Promise.resolve(HELENE)),
    deleteContact: vi.fn((id: string) => {
      if (silent) return new Promise<void>(() => undefined);
      if (refusal !== null) return Promise.reject(refusal);
      all.splice(
        all.findIndex((c) => c.id === id),
        1,
      );
      return Promise.resolve();
    }),
    listSignatures: () => Promise.resolve([]),
    listMailIdentities: vi.fn(() =>
      Promise.resolve([{ id: 'i1', name: 'Alice', email: 'alice@example.org' }]),
    ),
    importContacts: vi.fn(() =>
      Promise.resolve({
        created: 3,
        skipped: 0,
        failed: [
          { uid: 'big', reason: 'photoTooLarge' },
          { uid: 'late', reason: 'overQuota' },
        ],
      }),
    ),
  };
  const refuse = (error: Error) => {
    refusal = error;
  };
  const hang = () => {
    silent = true;
  };
  return { api, refuse, hang };
}

function openContacts(path = '/contacts', options: { webmail?: boolean; books?: Books } = {}) {
  const { api, refuse, hang } = fakeContacts(options.books);
  const view = renderApp({
    path,
    api,
    config: { ...CONFIG, webmail: options.webmail ?? true },
  });
  return { api, view, refuse, hang };
}

const list = () => screen.findByRole('list', { name: 'Liste des contacts' });

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

describe('contacts: list', () => {
  it('shows the first page of 2 000 contacts from a single request, then the next ones', async () => {
    // Le délai de 2 s se mesure dans un vrai navigateur (e2e/contacts.e2e.ts) : jsdom dépend trop
    // de la machine. Ici, ce qui le rend possible : une page de 200 fiches, une seule requête.
    const user = userEvent.setup();
    const { api } = openContacts();
    const contacts = await list();
    await waitFor(() => {
      expect(within(contacts).getAllByRole('link').length).toBe(200);
    });
    expect(api.listContacts).toHaveBeenCalledTimes(1);
    expect(
      within(contacts)
        .getByRole('link', { name: /Hélène Durand/ })
        .getAttribute('href'),
    ).toBe('/contacts/c1');
    await user.click(screen.getByRole('button', { name: 'Afficher plus de contacts' }));
    await waitFor(() => {
      expect(within(contacts).getAllByRole('link').length).toBe(400);
    });
    expect(await axeViolations()).toEqual([]);
  });

  it('searches as you type', async () => {
    const user = userEvent.setup();
    const { api } = openContacts();
    await list();
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher un contact' }), 'helene');
    await waitFor(() => {
      expect(api.listContacts).toHaveBeenCalledWith(expect.objectContaining({ query: 'helene' }));
    });
    const contacts = await list();
    await waitFor(() => {
      expect(within(contacts).getAllByRole('link')).toHaveLength(1);
    });
    // Le résultat est annoncé (WCAG 4.1.3).
    await waitFor(() => {
      expect(screen.getByRole('status', { name: '' }).textContent).toBe('1 contact trouvé');
    });
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher un contact' }), 'xyz');
    expect(await screen.findByText('Aucun contact ne correspond à cette recherche.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Liste des contacts' })).toBeNull();
  });

  it('warns when offline', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      openContacts();
      expect(await screen.findByText(/Vous êtes hors ligne/)).toBeTruthy();
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    }
  });

  it('is in the application launcher', async () => {
    renderApp();
    await screen.findByRole('navigation', { name: 'Applications' });
    expect(screen.getByRole('link', { name: 'Contacts' }).getAttribute('href')).toBe('/contacts');
  });
});

describe('contacts: card', () => {
  it('links e-mails and phones, and shows every field as text', async () => {
    openContacts('/contacts/c1', { webmail: false });
    expect(await screen.findByRole('heading', { level: 1, name: 'Hélène Durand' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'helene@example.org' }).getAttribute('href')).toBe(
      'mailto:helene@example.org',
    );
    expect(screen.getByRole('link', { name: '+33 6 12 34 56 78' }).getAttribute('href')).toBe(
      'tel:+33612345678',
    );
    expect(screen.getByText('<b>Durand & fils</b>')).toBeTruthy();
    expect(screen.getByText('<script>alert(1)</script>')).toBeTruthy();
    expect(document.querySelector('main script, main b')).toBeNull();
    expect(screen.getByText(/75002 Paris/)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('says when the contact does not exist or is not yours', async () => {
    openContacts('/contacts/inconnu');
    expect(await screen.findByText(/introuvable/)).toBeTruthy();
  });

  it('writes only what changed', async () => {
    const user = userEvent.setup();
    const { api } = openContacts('/contacts/c1');
    await user.click(await screen.findByRole('button', { name: 'Modifier' }));
    const dialog = await screen.findByRole('dialog', { name: 'Modifier le contact' });
    const phone = within(dialog).getByLabelText('Numéro 1');
    await user.clear(phone);
    await user.type(phone, '06 99 99 99 99');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.updateContact).toHaveBeenCalledWith('c1', {
        phones: [{ type: 'mobile', value: '06 99 99 99 99' }],
      });
    });
    expect(await screen.findByText('Contact enregistré.')).toBeTruthy();
  });

  it('writes with NewGate Mail when the instance has it, without the address in the page URL', async () => {
    const user = userEvent.setup();
    openContacts('/contacts/c1');
    const link = await screen.findByRole('link', { name: 'helene@example.org' });
    expect(link.getAttribute('href')).toBe('/mail/compose');
    await user.click(link);
    const to = await screen.findByRole<HTMLInputElement>('combobox', { name: 'À' });
    expect(to.value).toContain('Hélène Durand <helene@example.org>');
  });

  it('copies an address and says so', async () => {
    const user = userEvent.setup();
    openContacts('/contacts/c1');
    await user.click(await screen.findByRole('button', { name: 'Copier helene@example.org' }));
    expect(await navigator.clipboard.readText()).toBe('helene@example.org');
    expect((await screen.findAllByText('Copié.')).length).toBeGreaterThan(0);
  });

  it('goes back to its row when closed', async () => {
    const user = userEvent.setup();
    openContacts();
    await user.click(within(await list()).getByRole('link', { name: /Hélène Durand/ }));
    const heading = await screen.findByRole('heading', { level: 1, name: 'Hélène Durand' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('link', { name: /Hélène Durand/ }));
    });
  });
});

describe('contacts: delete', () => {
  const deleteFromCard = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Supprimer' }));
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: /Hélène Durand/ })).toBeNull();
    });
  };

  it('hides the contact at once, and deletes it only when the message closes', async () => {
    const user = userEvent.setup();
    const { api } = openContacts('/contacts/c1');
    await list();
    await deleteFromCard(user);
    expect(api.deleteContact).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: fr.common.undo.close }));
    await waitFor(() => {
      expect(api.deleteContact).toHaveBeenCalledWith('c1');
    });
    expect(screen.queryByRole('link', { name: /Hélène Durand/ })).toBeNull();
  });

  it('brings the contact back when undone, and never deletes it', async () => {
    const user = userEvent.setup();
    const { api, view } = openContacts('/contacts/c1');
    await list();
    await deleteFromCard(user);
    await user.click(screen.getByRole('button', { name: fr.common.undo.action }));
    expect(await screen.findByRole('link', { name: /Hélène Durand/ })).toBeTruthy();
    view.unmount();
    // L'envoi part après un tour de boucle : l'attendre, sinon ce test ne prouverait rien.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.deleteContact).not.toHaveBeenCalled();
  });

  it('deletes when the page is left before the message closes', async () => {
    const user = userEvent.setup();
    const { api, view } = openContacts('/contacts/c1');
    await list();
    await deleteFromCard(user);
    view.unmount();
    await waitFor(() => {
      expect(api.deleteContact).toHaveBeenCalledTimes(1);
    });
  });

  it('says on the next page that a deletion failed, until the message is closed', async () => {
    const user = userEvent.setup();
    const { refuse } = openContacts('/contacts/c1');
    refuse(new ApiError(500, '/problems/internal'));
    await list();
    await deleteFromCard(user);
    await user.click(screen.getByRole('link', { name: 'Accueil de NewGate' }));
    const alert = await screen.findByRole('alert');
    expect(screen.queryByRole('heading', { level: 1, name: 'Contacts' })).toBeNull();
    expect(alert.textContent).toContain("1 élément n'a pas pu être traité (Hélène Durand).");
    expect(await axeViolations()).toEqual([]);
    await user.click(within(alert).getByRole('button', { name: fr.common.undo.close }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement?.tagName).toBe('MAIN');
  });

  it.each(['before', 'after'])(
    'shows no name once the session has ended, when the failure comes %s it',
    async (order) => {
      const user = userEvent.setup();
      const { view, api, refuse } = openContacts('/contacts/c1');
      refuse(new ApiError(503, '/problems/unavailable'));
      await list();
      await deleteFromCard(user);
      if (order === 'before') {
        await user.click(screen.getByRole('link', { name: 'Accueil de NewGate' }));
        expect((await screen.findByRole('alert')).textContent).toContain('Hélène Durand');
      }
      act(() => {
        view.services.session.expire('session_expired');
      });
      expect(await screen.findByText(fr.login.errors.session_expired)).toBeTruthy();
      await waitFor(() => {
        expect(api.deleteContact).toHaveBeenCalledTimes(1);
      });
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(document.body.textContent).not.toContain('Hélène Durand');
    },
  );

  it('sends every deletion at once when the tab closes, and leaves nothing to undo', async () => {
    const user = userEvent.setup();
    const { api, hang } = openContacts();
    // Aucune réponse : ce qui attend son tour ne partirait jamais.
    hang();
    await list();
    await user.keyboard('{Control>}a{/Control}{Delete}');
    globalThis.dispatchEvent(new Event('pagehide'));
    await waitFor(() => {
      expect(api.deleteContact).toHaveBeenCalledTimes(200);
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: fr.common.undo.action })).toBeNull();
    });
  });

  it('does not reopen a contact deleted on screen', async () => {
    const user = userEvent.setup();
    const { api } = openContacts('/contacts/c1');
    await list();
    const button = await screen.findByRole('button', { name: 'Supprimer' });
    // Double clic : la seconde suppression n'emporte pas la première.
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Hélène Durand' })).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: fr.common.undo.action }));
    expect(await screen.findByRole('link', { name: /Hélène Durand/ })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.deleteContact).not.toHaveBeenCalled();
  });

  it('sends the deletion before signing out, while the session is still open', async () => {
    const user = userEvent.setup();
    const { api, view } = openContacts('/contacts/c1');
    await list();
    await deleteFromCard(user);
    await user.click(screen.getByRole('button', { name: /Alice Acme/ }));
    await user.click(await screen.findByRole('menuitem', { name: fr.account.signOut }));
    await waitFor(() => {
      expect(view.auth.logout).toHaveBeenCalled();
    });
    expect(vi.mocked(api.deleteContact ?? vi.fn()).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(view.auth).logout.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('shows again, and names, what the server refused to delete', async () => {
    const user = userEvent.setup();
    const { refuse } = openContacts('/contacts/c1');
    refuse(new ApiError(503, '/problems/unavailable'));
    await list();
    await deleteFromCard(user);
    await user.click(screen.getByRole('button', { name: fr.common.undo.close }));
    expect((await screen.findByRole('alert')).textContent).toContain('Hélène Durand');
    expect(screen.getByRole('link', { name: /Hélène Durand/ })).toBeTruthy();
  });
});

describe('contacts: letters', () => {
  it('files each name under the letter where the server sorts it', () => {
    const names = ['Élodie', 'Œuvre', 'Đorđe', 'Łukasz', 'ßen', '3 Suisses', ' anna', ''];
    expect(names.map(letterOf)).toEqual(['E', 'O', 'D', 'L', 'S', '#', 'A', '#']);
  });
});

describe('contacts: selection and address books', () => {
  it('exports then deletes the chosen contacts', async () => {
    const user = userEvent.setup();
    const { api } = openContacts();
    await list();
    const files: Blob[] = [];
    URL.createObjectURL = (file) => {
      files.push(file as Blob);
      return 'blob:vcf';
    };
    URL.revokeObjectURL = vi.fn();
    await user.click(screen.getByRole('checkbox', { name: 'Sélectionner « Hélène Durand »' }));
    await user.click(screen.getByRole('checkbox', { name: 'Sélectionner « Contact 0002 »' }));
    expect(await axeViolations()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Exporter' }));
    const text = (await files[0]?.text()) ?? '';
    expect(text.match(/BEGIN:VCARD/g)).toHaveLength(2);
    expect(text).toContain('FN:Contact 0002');
    await user.click(screen.getByRole('button', { name: 'Supprimer' }));
    expect(screen.queryByRole('link', { name: /Contact 0002/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: fr.common.undo.close }));
    await waitFor(() => {
      expect(api.deleteContact).toHaveBeenCalledTimes(2);
    });
  });

  it('shows one address book, where new contacts then go', async () => {
    const user = userEvent.setup();
    const { api } = openContacts('/contacts', {
      books: [
        { id: 'ab1', name: 'Contacts', isDefault: true },
        { id: 'ab2', name: 'Club', isDefault: false },
      ],
    });
    await list();
    await user.click(screen.getByRole('button', { name: 'Club' }));
    await waitFor(() => {
      expect(api.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ addressBookId: 'ab2' }),
      );
    });
    expect(screen.getByRole('button', { name: 'Club' }).getAttribute('aria-pressed')).toBe('true');
    expect(await screen.findByText(fr.contacts.empty)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Nouveau contact' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau contact' });
    await user.type(within(dialog).getByLabelText('Prénom'), 'Zoé');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.createContact).toHaveBeenCalledWith(
        expect.objectContaining({ addressBookId: 'ab2' }),
      );
    });
  });
});

describe('contacts: create and import', () => {
  it('creates a contact with a name, an e-mail and a phone kept as typed', async () => {
    const user = userEvent.setup();
    const { api } = openContacts();
    await user.click(await screen.findByRole('button', { name: 'Nouveau contact' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau contact' });
    await user.type(within(dialog).getByLabelText('Prénom'), 'Hélène');
    await user.type(within(dialog).getByLabelText('Nom'), 'Durand');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter une adresse e-mail' }));
    // Le focus va sur le champ ajouté.
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Adresse e-mail 1'));
    await user.type(within(dialog).getByLabelText('Adresse e-mail 1'), 'nouvelle@example.org');
    fireEvent.change(within(dialog).getByLabelText("Type de l'adresse e-mail 1"), {
      target: { value: 'work' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter un numéro' }));
    await user.type(within(dialog).getByLabelText('Numéro 1'), '+33 6 12 34 56 78');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.createContact).toHaveBeenCalledWith({
        addressBookId: 'ab1',
        name: { given: 'Hélène', family: 'Durand', full: 'Hélène Durand' },
        emails: [{ type: 'work', value: 'nouvelle@example.org' }],
        phones: [{ type: 'mobile', value: '+33 6 12 34 56 78' }],
      });
    });
  });

  it('warns once when the address is already in another contact', async () => {
    const user = userEvent.setup();
    const { api } = openContacts();
    await user.click(await screen.findByRole('button', { name: 'Nouveau contact' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau contact' });
    await user.type(within(dialog).getByLabelText('Prénom'), 'H.');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter une adresse e-mail' }));
    await user.type(within(dialog).getByLabelText('Adresse e-mail 1'), 'Helene@Example.org');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText(/déjà dans la fiche de « Hélène Durand »/)).toBeTruthy();
    expect(api.createContact).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer quand même' }));
    await waitFor(() => {
      expect(api.createContact).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps the focus in the form when a line is removed', async () => {
    const user = userEvent.setup();
    openContacts();
    await user.click(await screen.findByRole('button', { name: 'Nouveau contact' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau contact' });
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter un numéro' }));
    await user.click(within(dialog).getByRole('button', { name: 'Retirer le numéro 1' }));
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'Ajouter un numéro' }),
    );
  });

  it('asks for a name before sending anything', async () => {
    const user = userEvent.setup();
    const { api } = openContacts();
    await user.click(await screen.findByRole('button', { name: 'Nouveau contact' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau contact' });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText('Indiquez un prénom ou un nom.')).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Prénom'));
    expect(api.createContact).not.toHaveBeenCalled();
  });

  it('imports a .vcf file and shows what was imported, present or refused', async () => {
    const user = userEvent.setup();
    const { api } = openContacts();
    await user.click(await screen.findByRole('button', { name: 'Importer un fichier .vcf' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importer un fichier .vcf' });
    // Sans fichier : le champ est signalé et reçoit le focus.
    await user.click(within(dialog).getByRole('button', { name: 'Importer' }));
    const input = within(dialog).getByLabelText('Fichier .vcf');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input);
    const file = new File(['BEGIN:VCARD\r\nEND:VCARD\r\n'], 'android.vcf', { type: 'text/vcard' });
    await user.upload(within(dialog).getByLabelText('Fichier .vcf'), file);
    await user.click(within(dialog).getByRole('button', { name: 'Importer' }));
    await waitFor(() => {
      expect(api.importContacts).toHaveBeenCalledWith(file, 'ab1');
    });
    expect(await within(dialog).findByText('3 contacts importés')).toBeTruthy();
    expect(within(dialog).getByText('0 déjà présent')).toBeTruthy();
    expect(within(dialog).getByText('Un contact refusé : photo de plus de 1 Mo')).toBeTruthy();
    expect(within(dialog).getByText('Un contact refusé : boîte pleine')).toBeTruthy();
  });
});
