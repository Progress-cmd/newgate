// Groupes de contacts à l'écran (D-136) : filtrer, ranger, renommer, retirer, écrire à tous.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApiClient, Contact } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, CONFIG, renderApp } from '../../test-support.tsx';
import { fakeMail } from '../mail/fake-mail.ts';
import { toVcf } from './vcard.ts';

const t = fr.contacts.groups;

beforeAll(async () => {
  await Promise.all([import('./pages.tsx'), import('../mail/pages.tsx')]);
}, 60_000);

const person = (id: string, full: string, groups: string[], email = true): Contact => ({
  id,
  addressBookId: 'ab1',
  name: { full },
  emails: email ? [{ key: 'e1', type: 'home', value: `${id}@example.org` }] : [],
  phones: [],
  addresses: [],
  websites: [],
  groups,
});

function open(
  all: Contact[] = [
    person('ana', 'Ana', ['Famille']),
    person('bob', 'Bob', ['Famille', 'Chorale'], false),
    person('cleo', 'Cléo', []),
  ],
  { webmail = true, path = '/contacts' } = {},
) {
  const change = (name: string, next: (groups: string[]) => string[]) => {
    let changed = 0;
    for (const contact of all) {
      if (!contact.groups.includes(name)) continue;
      contact.groups = next(contact.groups);
      changed += 1;
    }
    return Promise.resolve({ changed });
  };
  const api = {
    ...fakeMail(0).api,
    listAddressBooks: () => Promise.resolve([{ id: 'ab1', name: 'Contacts', isDefault: true }]),
    listContacts: vi.fn<ApiClient['listContacts']>(({ group, cursor, limit = 100 }) => {
      const found = all.filter((c) => group === undefined || c.groups.includes(group));
      const start = Number(cursor ?? '0');
      return Promise.resolve({
        items: structuredClone(found.slice(start, start + limit)),
        next: start + limit < found.length ? String(start + limit) : null,
      });
    }),
    getContact: (id) =>
      Promise.resolve(structuredClone(all.find((c) => c.id === id) ?? person(id, '?', []))),
    createContact: vi.fn<ApiClient['createContact']>((input) => {
      const made = person('new', input.name.full ?? '', input.groups ?? []);
      all.push(made);
      return Promise.resolve(made);
    }),
    updateContact: vi.fn<ApiClient['updateContact']>((id, changes) => {
      const found = all.find((c) => c.id === id) ?? person(id, '?', []);
      if (changes.groups !== undefined) found.groups = changes.groups;
      return Promise.resolve(structuredClone(found));
    }),
    listContactGroups: vi.fn(() =>
      Promise.resolve(
        [...new Set(all.flatMap((c) => c.groups))]
          .sort()
          .map((name) => ({ name, count: all.filter((c) => c.groups.includes(name)).length })),
      ),
    ),
    setContactGroupMembers: vi.fn<ApiClient['setContactGroupMembers']>((name, ids, member) => {
      for (const contact of all.filter((c) => ids.includes(c.id))) {
        contact.groups = contact.groups.filter((g) => g !== name);
        if (member) contact.groups.push(name);
      }
      return Promise.resolve({ changed: ids.length });
    }),
    renameContactGroup: vi.fn((name: string, to: string) =>
      change(name, (groups) => [...new Set(groups.map((g) => (g === name ? to : g)))]),
    ),
    removeContactGroup: vi.fn(async (name: string) => {
      await change(name, (groups) => groups.filter((g) => g !== name));
    }),
  } satisfies Partial<ApiClient>;
  renderApp({ path, api, config: { ...CONFIG, webmail } });
  return { api, all, user: userEvent.setup() };
}

const groups = () => screen.findByRole('list', { name: t.title });
const pick = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  await user.click(await within(await groups()).findByRole('button', { name }));
};
const names = () =>
  within(screen.getByRole('list', { name: fr.contacts.list }))
    .getAllByRole('link')
    .map((link) => link.querySelector('bdi')?.textContent);
const select = async (user: ReturnType<typeof userEvent.setup>, ...people: string[]) => {
  for (const name of people) {
    await user.click(
      await screen.findByRole('checkbox', { name: fr.contacts.select.replace('{{name}}', name) }),
    );
  }
  await user.click(screen.getByRole('button', { name: t.edit }));
  return within(await screen.findByRole('dialog', { name: t.edit }));
};
const button = (name: string) => screen.getByRole('button', { name });

describe('contacts: groups', () => {
  it('shows the groups with their size, and only the people of the one chosen', async () => {
    const { user } = open();
    await pick(user, /Famille.*2/);
    await waitFor(() => {
      expect(names()).toEqual(['Ana', 'Bob']);
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Famille' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await user.click(button(fr.contacts.all));
    await waitFor(() => {
      expect(names()).toEqual(['Ana', 'Bob', 'Cléo']);
    });
    expect(screen.queryByRole('button', { name: t.rename })).toBeNull();
  });

  it('says nothing about groups when there is none', async () => {
    open([person('ana', 'Ana', [])]);
    await screen.findByRole('link', { name: /Ana/ });
    expect(screen.queryByRole('list', { name: t.title })).toBeNull();
  });

  it('puts the chosen contacts in a group and a new one, leaving mixed groups alone', async () => {
    const { user, api, all } = open();
    const dialog = await select(user, 'Ana', 'Cléo');
    const family = dialog.getByRole<HTMLInputElement>('checkbox', { name: 'Famille' });
    expect(family.indeterminate).toBe(true);
    await user.click(dialog.getByRole('checkbox', { name: 'Chorale' }));
    await user.type(dialog.getByRole('textbox', { name: t.new }), ' Voisins ');
    expect(await axeViolations()).toEqual([]);
    await user.click(dialog.getByRole('button', { name: fr.contacts.form.save }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.setContactGroupMembers.mock.calls).toEqual([
      ['Chorale', ['ana', 'cleo'], true],
      ['Voisins', ['ana', 'cleo'], true],
    ]);
    expect(all.map((c) => c.groups)).toEqual([
      ['Famille', 'Chorale', 'Voisins'],
      ['Famille', 'Chorale'],
      ['Chorale', 'Voisins'],
    ]);
    expect(await within(await groups()).findByRole('button', { name: /Voisins.*2/ })).toBeTruthy();
  });

  it('takes the chosen contacts out of a group', async () => {
    const { user, api } = open();
    const dialog = await select(user, 'Ana', 'Bob');
    const family = dialog.getByRole<HTMLInputElement>('checkbox', { name: 'Famille' });
    expect(family.checked).toBe(true);
    await user.click(family);
    await user.click(dialog.getByRole('button', { name: fr.contacts.form.save }));
    await waitFor(() => {
      expect(api.setContactGroupMembers.mock.calls).toEqual([['Famille', ['ana', 'bob'], false]]);
    });
  });

  it('uses the existing group when only the case differs', async () => {
    const { user, api } = open();
    const dialog = await select(user, 'Cléo');
    await user.type(dialog.getByRole('textbox', { name: t.new }), 'famille');
    await user.click(dialog.getByRole('button', { name: fr.contacts.form.save }));
    await waitFor(() => {
      expect(api.setContactGroupMembers.mock.calls).toEqual([['Famille', ['cleo'], true]]);
    });
  });

  it('renames a group and stays on it', async () => {
    const { user, api } = open();
    await pick(user, /Famille/);
    await user.click(await screen.findByRole('button', { name: t.rename }));
    const field = within(await screen.findByRole('dialog', { name: t.rename })).getByRole(
      'textbox',
    );
    await user.clear(field);
    await user.type(field, 'Proches{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Proches' })).toBeTruthy();
    expect(api.renameContactGroup).toHaveBeenCalledWith('Famille', 'Proches');
    await waitFor(() => {
      expect(names()).toEqual(['Ana', 'Bob']);
    });
    // Le bouton utilisé n'existe plus : le focus va au titre de la page.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('asks before joining two groups', async () => {
    const { user, api } = open();
    await pick(user, /Famille/);
    await user.click(await screen.findByRole('button', { name: t.rename }));
    const field = within(await screen.findByRole('dialog', { name: t.rename })).getByRole(
      'textbox',
    );
    await user.clear(field);
    await user.type(field, 'chorale{Enter}');
    const question = within(await screen.findByRole('dialog', { name: t.joinTitle }));
    expect(api.renameContactGroup).not.toHaveBeenCalled();
    await user.click(question.getByRole('button', { name: t.join }));
    await waitFor(() => {
      expect(api.renameContactGroup).toHaveBeenCalledWith('Famille', 'Chorale');
    });
  });

  it('removes a group after a question, and keeps its contacts', async () => {
    const { user, api } = open();
    await pick(user, /Chorale/);
    await user.click(await screen.findByRole('button', { name: t.remove }));
    const question = within(await screen.findByRole('dialog'));
    expect(question.getByText(t.removeText)).toBeTruthy();
    await user.click(question.getByRole('button', { name: t.remove }));
    await waitFor(() => {
      expect(names()).toEqual(['Ana', 'Bob', 'Cléo']);
    });
    expect(api.removeContactGroup).toHaveBeenCalledWith('Chorale');
    // Le bouton utilisé n'existe plus : le focus va au titre de la page.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    expect(within(await groups()).queryByRole('button', { name: /Chorale/ })).toBeNull();
  });

  it('writes to the whole group, and says who has no address', async () => {
    const { user } = open();
    await pick(user, /Famille/);
    await user.click(await screen.findByRole('button', { name: t.write }));
    const to = await screen.findByRole<HTMLInputElement>('combobox', { name: fr.mail.compose.to });
    expect(to.value).toBe('Ana <ana@example.org>');
    expect(screen.getByText(/1 contact.*pas d'adresse e-mail/)).toBeTruthy();
  });

  it('refuses to write to more people than a message can have', async () => {
    const { user } = open(
      Array.from({ length: 101 }, (_, i) => person(`p${String(i)}`, `P${String(i)}`, ['Tous'])),
    );
    await pick(user, /Tous/);
    await user.click(await screen.findByRole('button', { name: t.write }));
    expect(await screen.findByText(/100 destinataires au plus/)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Tous' })).toBeTruthy();
  });

  it('offers to write only where there is a webmail', async () => {
    const { user } = open(undefined, { webmail: false });
    await pick(user, /Famille/);
    expect(await screen.findByRole('button', { name: t.rename })).toBeTruthy();
    expect(screen.queryByRole('button', { name: t.write })).toBeNull();
  });

  it('shows the groups of a card, and changes them in the form', async () => {
    const { user, api } = open(undefined, { path: '/contacts/bob' });
    const card = within(await screen.findByRole('region', { name: fr.contacts.card.pane }));
    expect(await card.findByText('Famille')).toBeTruthy();
    await user.click(card.getByRole('button', { name: fr.contacts.card.edit }));
    const form = within(await screen.findByRole('dialog'));
    await user.click(await form.findByRole('checkbox', { name: 'Famille' }));
    await user.type(form.getByRole('textbox', { name: t.new }), 'Travail');
    await user.click(form.getByRole('button', { name: fr.contacts.form.save }));
    await waitFor(() => {
      expect(api.updateContact).toHaveBeenCalledWith('bob', { groups: ['Chorale', 'Travail'] });
    });
  });

  it('creates a contact in the group on screen', async () => {
    const { user, api } = open();
    await pick(user, /Famille/);
    await user.click(button(fr.contacts.new));
    const form = within(await screen.findByRole('dialog'));
    expect((await form.findByRole<HTMLInputElement>('checkbox', { name: 'Famille' })).checked).toBe(
      true,
    );
    await user.type(form.getByLabelText(fr.contacts.form.given), 'Dan');
    await user.click(form.getByRole('button', { name: fr.contacts.form.save }));
    await waitFor(() => {
      expect(api.createContact).toHaveBeenCalledWith(
        expect.objectContaining({ groups: ['Famille'] }),
      );
    });
  });

  it('exports the groups', () => {
    expect(toVcf([person('ana', 'Ana', ['Famille', 'Sport, club'])])).toContain(
      'CATEGORIES:Famille,Sport\\, club\r\n',
    );
    expect(toVcf([person('ana', 'Ana', [])])).not.toContain('CATEGORIES');
  });
});
