import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient, type Contact } from '../../lib/api.ts';
import { axeViolations, renderApp } from '../../test-support.tsx';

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

/** Carnet de 2 000 contacts, servi par pages comme l'API (curseur opaque). */
function fakeContacts() {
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
  const api: Partial<ApiClient> = {
    listAddressBooks: vi.fn(() =>
      Promise.resolve([{ id: 'ab1', name: 'Contacts', isDefault: true }]),
    ),
    listContacts: vi.fn(
      ({ query, cursor, limit = 100 }: { query?: string; cursor?: string; limit?: number }) => {
        // Recherche sans accents ni casse, comme l'API.
        const fold = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
        const matches = all.filter(
          (c) => query === undefined || fold(c.name.full).includes(fold(query)),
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
    deleteContact: vi.fn(() => Promise.resolve()),
    importContacts: vi.fn(() =>
      Promise.resolve({
        created: 3,
        skipped: 0,
        failed: [{ uid: 'big', reason: 'photoTooLarge' }],
      }),
    ),
  };
  return api;
}

function openContacts(path = '/contacts') {
  const api = fakeContacts();
  const view = renderApp({ path, api });
  return { api, view };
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
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Applications' }));
    expect(screen.getByRole('link', { name: 'Contacts' }).getAttribute('href')).toBe('/contacts');
  });
});

describe('contacts: card', () => {
  it('links e-mails and phones, and shows every field as text', async () => {
    openContacts('/contacts/c1');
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

  it('deletes a contact after a confirmation and goes back to the list', async () => {
    const user = userEvent.setup();
    const { api } = openContacts('/contacts/c1');
    await user.click(await screen.findByRole('button', { name: 'Supprimer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Supprimer « Hélène Durand » ?' });
    expect(within(dialog).getByText(/retiré de vos appareils synchronisés/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => {
      expect(api.deleteContact).toHaveBeenCalledWith('c1');
    });
    expect(await list()).toBeTruthy();
    expect(await screen.findByText('Contact supprimé.')).toBeTruthy();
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
    await user.type(within(dialog).getByLabelText('Adresse e-mail 1'), 'helene@example.org');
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
        emails: [{ type: 'work', value: 'helene@example.org' }],
        phones: [{ type: 'mobile', value: '+33 6 12 34 56 78' }],
      });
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
  });
});
