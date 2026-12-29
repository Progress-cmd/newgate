// Doublons à l'écran (D-136) : les trouver, voir le résultat, puis fusionner.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient, type Contact, type MergePreview } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';

const t = fr.contacts.duplicates;

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

const person = (id: string, full: string, over: Partial<Contact> = {}): Contact => ({
  id,
  addressBookId: 'ab1',
  name: { full },
  emails: [{ key: 'e1', type: 'home', value: 'lea@example.org' }],
  phones: [],
  addresses: [],
  websites: [],
  groups: [],
  ...over,
});

function open(
  people = [person('1', 'Léa Durand'), person('2', 'Léa D.')],
  path = '/contacts',
  dropped: MergePreview['dropped'] = [{ field: 'name', value: 'Léa D.' }, { field: 'photo' }],
) {
  const all = [...people, person('9', 'Zoé Martin', { emails: [] })];
  const twins = () => all.filter((c) => c.emails.length > 0);
  const api = {
    listAddressBooks: () => Promise.resolve([{ id: 'ab1', name: 'Contacts', isDefault: true }]),
    listContacts: () => Promise.resolve({ items: [...all], next: null }),
    listContactGroups: () => Promise.resolve([]),
    getContact: vi.fn<ApiClient['getContact']>((id) => {
      const found = all.find((c) => c.id === id);
      return found === undefined
        ? Promise.reject(new ApiError(404, '/problems/not-found'))
        : Promise.resolve(found);
    }),
    readContactPhoto: vi.fn(() => Promise.resolve('data:image/jpeg;base64,eA==')),
    deleteContact: () => new Promise<void>(() => undefined),
    listContactDuplicates: vi.fn<ApiClient['listContactDuplicates']>(() =>
      Promise.resolve(
        twins().length > 1
          ? { items: [{ reasons: ['email', 'name'], contacts: twins() }], total: 1 }
          : { items: [], total: 0 },
      ),
    ),
    previewContactMerge: vi.fn<ApiClient['previewContactMerge']>(([id = '', ...rest]) =>
      Promise.resolve({
        contact: {
          ...(all.find((c) => c.id === id) ?? person(id, '?')),
          phones: [{ type: 'mobile' as const, value: '06 12' }],
        },
        dropped,
        version: `v-${[id, ...rest].join('-')}`,
      }),
    ),
    mergeContacts: vi.fn<ApiClient['mergeContacts']>(([id = '', ...rest]) => {
      for (const gone of rest) {
        all.splice(
          all.findIndex((c) => c.id === gone),
          1,
        );
      }
      return Promise.resolve(all.find((c) => c.id === id) ?? person(id, '?'));
    }),
  } satisfies Partial<ApiClient>;
  renderApp({ path, api });
  return { api, user: userEvent.setup() };
}
type User = ReturnType<typeof userEvent.setup>;
const dialog = async (name: string) => within(await screen.findByRole('dialog', { name }));
const compare = async (user: User) => {
  await user.click(await screen.findByRole('button', { name: t.open }));
  const found = await dialog(t.title);
  await user.click(await found.findByRole('button', { name: /^Comparer/ }));
  return dialog(t.mergeTitle);
};
const select = async (user: User, ...names: string[]) => {
  for (const name of names) {
    await user.click(
      await screen.findByRole('checkbox', { name: fr.contacts.select.replace('{{name}}', name) }),
    );
  }
};

describe('contacts: duplicates', () => {
  it('lists them with the reason, shows the result, merges, and comes back to the list', async () => {
    const { user, api } = open();
    await user.click(await screen.findByRole('button', { name: t.open }));
    const found = await dialog(t.title);
    expect(await found.findByText('Léa Durand')).toBeTruthy();
    expect(found.getByText(/même adresse e-mail, même nom/i)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await user.click(found.getByRole('button', { name: 'Comparer les fiches de Léa Durand' }));

    const merge = await dialog(t.mergeTitle);
    expect(await merge.findByText('06 12')).toBeTruthy();
    expect(merge.getByText(/« Léa D\. »/)).toBeTruthy();
    expect(merge.getByText(/la photo de l'autre fiche/)).toBeTruthy();
    expect(merge.getByText(t.warning)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await user.click(merge.getByRole('button', { name: t.merge }));
    expect(await (await dialog(t.title)).findByText(t.none)).toBeTruthy();
    expect(api.mergeContacts).toHaveBeenCalledWith(['1', '2'], 'v-1-2');
  });

  it('keeps the card chosen, and shows its result before anything can be merged', async () => {
    const { user, api } = open();
    const merge = await compare(user);
    await user.click(merge.getByRole('radio', { name: /Léa D\./ }));
    await waitFor(() => {
      expect(api.previewContactMerge).toHaveBeenLastCalledWith(['2', '1']);
    });
    await user.click(await merge.findByRole('button', { name: t.merge }));
    await waitFor(() => {
      expect(api.mergeContacts).toHaveBeenCalledWith(['2', '1'], 'v-2-1');
    });
  });

  it('shows the photos, to choose which one stays', async () => {
    const { user, api } = open([
      person('1', 'Léa Durand', { photo: 'p1' }),
      person('2', 'Léa D.', { photo: 'p2' }),
    ]);
    const merge = await compare(user);
    await waitFor(() => {
      expect(merge.getByRole('group').querySelectorAll('img')).toHaveLength(2);
    });
    expect(api.readContactPhoto).toHaveBeenCalledTimes(2);
  });

  it('shows in the result the photo that will stay, and says what no field shows', async () => {
    const people = [person('1', 'Léa Durand'), person('2', 'Léa D.', { photo: 'p2' })];
    const { user, api } = open(people, '/contacts', [{ field: 'details' }]);
    api.previewContactMerge.mockImplementation(() =>
      Promise.resolve({
        contact: { ...person('1', 'Léa Durand'), photo: 'p2' },
        dropped: [{ field: 'details' as const }],
        version: 'v',
      }),
    );
    const merge = await compare(user);
    await waitFor(() => {
      expect(merge.getByRole('region', { name: t.result }).querySelector('img')).not.toBeNull();
    });
    expect(merge.getByText(t.dropped.details)).toBeTruthy();
  });

  it('says that a long set is compared twenty at a time', async () => {
    const { user } = open(
      Array.from({ length: 22 }, (_, i) => person(`p${String(i)}`, `Léa ${String(i)}`)),
    );
    await user.click(await screen.findByRole('button', { name: t.open }));
    expect(await screen.findByText('Les 20 premières fiches sur 22.')).toBeTruthy();
  });

  it('no longer offers a set just merged while the list is read again', async () => {
    const { user, api } = open();
    const merge = await compare(user);
    api.listContactDuplicates.mockReturnValue(new Promise(() => undefined));
    await user.click(await merge.findByRole('button', { name: t.merge }));
    const list = await dialog(t.title);
    expect(list.queryByRole('button', { name: /^Comparer/ })).toBeNull();
  });

  it('leaves out a card that is someone else', async () => {
    const { user, api } = open([
      person('1', 'Léa Durand'),
      person('2', 'Léa D.'),
      person('3', 'Paul Durand'),
    ]);
    const merge = await compare(user);
    await user.click(merge.getByRole('checkbox', { name: 'Inclure Paul Durand' }));
    expect(
      merge.getByRole<HTMLInputElement>('checkbox', { name: 'Inclure Léa Durand' }).disabled,
    ).toBe(true);
    await waitFor(() => {
      expect(api.previewContactMerge).toHaveBeenLastCalledWith(['1', '2']);
    });
    // Seule, la fiche gardée n'a rien à recevoir.
    await user.click(merge.getByRole('checkbox', { name: 'Inclure Léa D.' }));
    expect(merge.getByRole<HTMLButtonElement>('button', { name: t.merge }).disabled).toBe(true);
  });

  it('merges the contacts chosen in the list, and opens the one kept', async () => {
    const { user, api } = open(undefined, '/contacts/2');
    await select(user, 'Léa Durand', 'Léa D.');
    await user.click(screen.getByRole('button', { name: t.merge }));
    const merge = await dialog(t.mergeTitle);
    await user.click(await merge.findByRole('button', { name: t.merge }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.mergeContacts).toHaveBeenCalledWith(['1', '2'], 'v-1-2');
    expect(await screen.findByRole('heading', { level: 1, name: 'Léa Durand' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: t.merge })).toBeNull();
    // La barre de sélection a disparu : le focus reste dans la page.
    expect(document.activeElement).not.toBe(document.body);
  });

  it('offers to merge only from two contacts', async () => {
    const { user } = open();
    await select(user, 'Léa Durand');
    expect(screen.queryByRole('button', { name: t.merge })).toBeNull();
  });

  it('says that a card changed meanwhile, and shows the new result', async () => {
    const { user, api } = open();
    const merge = await compare(user);
    api.mergeContacts.mockRejectedValueOnce(new ApiError(409, '/problems/contact-changed'));
    await waitFor(() => {
      expect(merge.getByRole<HTMLButtonElement>('button', { name: t.merge }).disabled).toBe(false);
    });
    const fresh = await api.previewContactMerge(['1', '2']);
    api.previewContactMerge.mockClear();
    let read: (value: MergePreview) => void = () => undefined;
    api.previewContactMerge.mockReturnValueOnce(
      new Promise((resolve) => {
        read = resolve;
      }),
    );
    await user.click(merge.getByRole('button', { name: t.merge }));
    expect(await merge.findByText(t.changed)).toBeTruthy();
    // L'ancien résultat n'est plus fusionnable : seul celui qui vient d'être relu l'est.
    expect(merge.getByRole<HTMLButtonElement>('button', { name: t.merge }).disabled).toBe(true);
    read(fresh);
    await waitFor(() => {
      expect(merge.getByRole<HTMLButtonElement>('button', { name: t.merge }).disabled).toBe(false);
    });
    expect(api.previewContactMerge).toHaveBeenCalledTimes(1);
    await user.click(await merge.findByRole('button', { name: t.merge }));
    expect(await dialog(t.title)).toBeTruthy();
  });

  it('forgets a card deleted on screen', async () => {
    const { user } = open();
    await select(user, 'Léa D.');
    await user.click(screen.getByRole('button', { name: fr.contacts.card.delete }));
    await user.click(await screen.findByRole('button', { name: t.open }));
    expect(await (await dialog(t.title)).findByText(t.none)).toBeTruthy();
  });
});
