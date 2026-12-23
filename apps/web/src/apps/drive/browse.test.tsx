// Vues de l'appli Fichiers : liste et grille, tri, filtres, recherche, récents, favoris (D-101, D-102).
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { DriveNode, DrivePathPage } from '../../lib/api.ts';
import { createPreferences } from '../../lib/preferences.ts';
import fr from '../../locales/fr.json';
import { axeViolations, memoryStorage } from '../../test-support.tsx';
import { fakeDrive, live, openDrive, rowActions } from './fake-drive.ts';

const t = fr.drive;
const T0 = '2026-12-01T09:00:00.000Z';
const T1 = '2026-12-20T09:00:00.000Z';

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

const names = () =>
  screen
    .getAllByRole('rowheader')
    .map((row) => row.querySelector('[data-name]')?.textContent ?? '');
const table = () => screen.findByRole('table');
const searchBox = () => screen.getByRole<HTMLInputElement>('searchbox', { name: t.search.label });

const several = ({ add, root, photos }: ReturnType<typeof fakeDrive>) => {
  add('file', root.nodeId, 'bilan.xlsx', 5_000, { updatedAt: T1 });
  add('file', photos.nodeId, 'Été à la mer.png', 9_000, { updatedAt: T0 });
};

describe('files: sorting and filters', () => {
  it('sorts from the column headers, says how, and remembers it', async () => {
    const user = userEvent.setup();
    const preferences = createPreferences(memoryStorage());
    const { unmount } = openDrive('/drive', false, { fill: several, preferences });
    await table();
    const header = (name: string) => screen.getByRole('columnheader', { name });
    expect(header(t.columns.name).getAttribute('aria-sort')).toBe('ascending');
    expect(header(t.columns.size).getAttribute('aria-sort')).toBeNull();

    await user.click(within(header(t.columns.size)).getByRole('button'));
    await waitFor(() => {
      expect(names()).toEqual(['Photos', 'rapport.pdf', 'bilan.xlsx', 'notes.txt']);
    });
    expect(header(t.columns.size).getAttribute('aria-sort')).toBe('descending');
    expect(header(t.columns.name).getAttribute('aria-sort')).toBeNull();
    await user.click(within(header(t.columns.size)).getByRole('button'));
    await waitFor(() => {
      expect(names()).toEqual(['Photos', 'notes.txt', 'bilan.xlsx', 'rapport.pdf']);
    });
    unmount();

    openDrive('/drive', false, { fill: several, preferences });
    await table();
    expect(header(t.columns.size).getAttribute('aria-sort')).toBe('ascending');
  });

  it('filters by type', async () => {
    const user = userEvent.setup();
    openDrive('/drive', false, { fill: several });
    await table();
    const filters = screen.getByRole('group', { name: t.filter.label });
    await user.click(within(filters).getByRole('button', { name: t.filter.spreadsheet }));
    await waitFor(() => {
      expect(names()).toEqual(['bilan.xlsx']);
    });
    expect(
      within(filters)
        .getByRole('button', { name: t.filter.spreadsheet })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    await user.click(within(filters).getByRole('button', { name: t.filter.image }));
    expect(await screen.findByText(t.filter.empty)).toBeTruthy();
    await user.click(within(filters).getByRole('button', { name: t.filter.all }));
    await waitFor(() => {
      expect(names()).toHaveLength(4);
    });
  });
});

describe('files: grid', () => {
  it('shows folders then files, remembers the view, and has no axe violation', async () => {
    const user = userEvent.setup();
    const preferences = createPreferences(memoryStorage());
    const { unmount } = openDrive('/drive', false, { fill: several, preferences });
    await table();
    const toGrid = screen.getByRole('button', { name: t.view.grid });
    expect(toGrid.getAttribute('aria-pressed')).toBe('false');
    await user.click(toGrid);
    expect(screen.queryByRole('table')).toBeNull();
    expect(toGrid.getAttribute('aria-pressed')).toBe('true');
    const folders = screen.getByRole('list', { name: t.view.folders });
    expect(within(folders).getAllByRole('listitem')).toHaveLength(1);
    const files = screen.getByRole('list', { name: t.view.files });
    expect(within(files).getAllByRole('listitem')).toHaveLength(3);
    expect(await axeViolations()).toEqual([]);
    // Sans en-tête de colonne, le tri a son propre champ.
    await user.selectOptions(screen.getByRole('combobox', { name: t.sortBy.label }), [
      t.sortBy.nameDesc,
    ]);
    await waitFor(() => {
      expect(
        within(screen.getByRole('list', { name: t.view.files }))
          .getAllByRole('listitem')
          .map((item) => item.querySelector('[data-name]')?.textContent),
      ).toEqual(['rapport.pdf', 'notes.txt', 'bilan.xlsx']);
    });
    unmount();
    openDrive('/drive', false, { fill: several, preferences });
    expect(await screen.findByRole('list', { name: t.view.files })).toBeTruthy();
  });

  it.each([
    ['clean', { status: 'clean' }],
    ['pending', { status: 'pending' }],
    ['infected', { status: 'infected', signature: 'Eicar' }],
    ['unscannable', { status: 'unscannable', reason: 'encrypted' }],
  ] as const)('offers the same actions as the list for a file %s', async (_name, verdict) => {
    const user = userEvent.setup();
    const scan: DriveNode['scan'] = {
      reason: null,
      signature: null,
      released: false,
      mine: true,
      ...verdict,
    };
    openDrive('/drive', false, {
      fill: ({ add, root }) => add('file', root.nodeId, 'vu.zip', 10, { scan }),
    });
    const menu = async () => {
      await user.click(await rowActions('vu.zip'));
      const entries = screen
        .getAllByRole('menuitem')
        .map((item) => `${item.textContent} ${item.getAttribute('aria-disabled') ?? ''}`);
      await user.keyboard('{Escape}');
      return entries;
    };
    await table();
    const inList = await menu();
    await user.click(screen.getByRole('button', { name: t.view.grid }));
    expect(await menu()).toEqual(inList);
    expect(inList.length).toBeGreaterThan(5);
  });
});

describe('files: search', () => {
  it('waits for the end of the typing, then announces how many it found', async () => {
    const user = userEvent.setup();
    const { api, container } = openDrive('/drive', false, { fill: several });
    await table();
    await user.type(searchBox(), 'ete');
    expect(api.searchDrive).not.toHaveBeenCalled();
    expect(await screen.findByRole('heading', { level: 1, name: /« ete »/ })).toBeTruthy();
    await waitFor(() => {
      expect(names()).toEqual(['Été à la mer.png']);
    });
    expect(api.searchDrive).toHaveBeenCalledTimes(1);
    // Le même champ, qui garde le focus et sa valeur.
    expect(document.activeElement).toBe(searchBox());
    expect(searchBox().value).toBe('ete');
    await waitFor(() => {
      expect(live()).toBe('1 résultat');
    });
    expect(screen.getByText('Mes fichiers › Photos')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    expect(container.innerHTML).not.toContain('?q=');
  });

  it('ignores an answer that comes after a newer one', async () => {
    const user = userEvent.setup();
    const { api } = openDrive('/drive', false, { fill: several });
    await table();
    const answers = new Map<string, (page: DrivePathPage) => void>();
    vi.mocked(api.searchDrive).mockImplementation(
      (q) => new Promise((resolve) => answers.set(q, resolve)),
    );
    const found = (name: string) => ({
      items: [{ ...fakeDrive().add('file', null, name), path: [] }],
      next: null,
    });
    await user.type(searchBox(), 'a');
    await waitFor(() => {
      expect(answers.has('a')).toBe(true);
    });
    await user.type(searchBox(), 'b');
    await waitFor(() => {
      expect(answers.has('ab')).toBe(true);
    });
    answers.get('ab')?.(found('ab.txt'));
    await waitFor(() => {
      expect(names()).toEqual(['ab.txt']);
    });
    answers.get('a')?.(found('a.txt'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(names()).toEqual(['ab.txt']);
  });

  it('goes back to the folder when the field is emptied', async () => {
    const user = userEvent.setup();
    openDrive('/drive', false, { fill: several });
    await user.click(await screen.findByRole('link', { name: 'Photos' }));
    await screen.findByRole('heading', { level: 1, name: 'Photos' });
    await user.type(searchBox(), 'rapport');
    await screen.findByRole('heading', { level: 1, name: /« rapport »/ });
    await user.clear(searchBox());
    expect(await screen.findByRole('heading', { level: 1, name: 'Photos' })).toBeTruthy();
    expect(document.activeElement).toBe(searchBox());
  });

  it('empties the field when a folder is opened from the results', async () => {
    const user = userEvent.setup();
    openDrive();
    await table();
    await user.type(searchBox(), 'phot');
    await screen.findByRole('heading', { level: 1, name: /« phot »/ });
    await user.click(await screen.findByRole('link', { name: 'Photos' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Photos' })).toBeTruthy();
    expect(searchBox().value).toBe('');
  });

  it('says it found nothing, and refuses too many words without asking', async () => {
    const user = userEvent.setup();
    const { api } = openDrive();
    await table();
    await user.type(searchBox(), 'zzz');
    expect(await screen.findByText('Aucun fichier trouvé pour « zzz ».')).toBeTruthy();
    vi.mocked(api.searchDrive).mockClear();
    await user.clear(searchBox());
    await user.type(searchBox(), 'a b c d e f g h i');
    expect(await screen.findByText('Cherchez avec 8 mots au plus.')).toBeTruthy();
    expect(api.searchDrive).not.toHaveBeenCalled();
  });

  it('focuses the field with « / », except from a field or when turned off', async () => {
    const user = userEvent.setup();
    const { services } = openDrive();
    await table();
    await user.keyboard('/');
    expect(document.activeElement).toBe(searchBox());
    expect(searchBox().value).toBe('');
    await user.keyboard('a/b');
    expect(searchBox().value).toBe('a/b');
    searchBox().blur();
    await user.click(screen.getByRole('button', { name: 'Alice Acme' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: fr.account.shortcuts }));
    expect(services.preferences.get('shortcuts')).toBe('off');
    await user.keyboard('{Escape}');
    (document.activeElement as HTMLElement).blur();
    await user.keyboard('/');
    expect(document.activeElement).not.toBe(searchBox());
  });
});

describe('files: recents and favorites', () => {
  it('lists the files last modified, with where they are', async () => {
    const user = userEvent.setup();
    openDrive('/drive', false, { fill: several });
    await user.click(await screen.findByRole('link', { name: t.recent }));
    expect(await screen.findByRole('heading', { level: 1, name: t.recent })).toBeTruthy();
    await waitFor(() => {
      expect(names()[0]).toBe('bilan.xlsx');
    });
    expect(names()).toHaveLength(4);
    expect(screen.getByText('Mes fichiers › Photos')).toBeTruthy();
    // Un ordre fixé par la page : rien à trier.
    expect(
      within(screen.getByRole('columnheader', { name: t.columns.name })).queryByRole('button'),
    ).toBeNull();
    await waitFor(() => {
      expect(document.title).toBe('Récents – Fichiers · NewGate');
    });
  });

  it('adds a favorite with its star, lists it, and removes it from there', async () => {
    const user = userEvent.setup();
    const { api } = openDrive();
    const star = await screen.findByRole('button', { name: 'Favori : notes.txt' });
    expect(star.getAttribute('aria-pressed')).toBe('false');
    await user.click(star);
    await waitFor(() => {
      expect(star.getAttribute('aria-pressed')).toBe('true');
    });
    await user.click(screen.getByRole('link', { name: t.favorites }));
    await screen.findByRole('heading', { level: 1, name: t.favorites });
    await waitFor(() => {
      expect(names()).toEqual(['notes.txt']);
    });
    await user.click(await rowActions('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: t.favorite.remove }));
    expect(await screen.findByText(t.favoritesEmpty)).toBeTruthy();
    expect(api.setDriveFavorite).toHaveBeenCalledTimes(2);
  });

  it('puts the star back when the server refuses', async () => {
    const user = userEvent.setup();
    const { api } = openDrive();
    vi.mocked(api.setDriveFavorite).mockRejectedValue(new Error('refus'));
    await user.click(await screen.findByRole('button', { name: 'Favori : notes.txt' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Favori : notes.txt' }).getAttribute('aria-pressed'),
      ).toBe('false');
    });
  });

  it('creates a folder at the root from there, then shows it', async () => {
    const user = userEvent.setup();
    openDrive('/drive/favorites');
    await screen.findByText(t.favoritesEmpty);
    await user.click(screen.getByRole('button', { name: t.new }));
    await user.click(screen.getByRole('menuitem', { name: t.newFolderEntry }));
    await user.type(screen.getByRole('textbox', { name: fr.common.dialog.name }), 'Voyages{Enter}');
    expect(await screen.findByRole('rowheader', { name: /Voyages/ })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: t.root })).toBeTruthy();
  });
});

it('a dropped file never replaces the page, even where nothing can be uploaded', async () => {
  openDrive('/drive/trash');
  await screen.findByRole('heading', { level: 1, name: t.trashPage.title });
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.assign(drop, { dataTransfer: { types: ['Files'], items: [] } });
  fireEvent(document.body, drop);
  expect(drop.defaultPrevented).toBe(true);
});
