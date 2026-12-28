// Filtres de la recherche de Fichiers (D-130).
import {
  type BoundFunctions,
  createEvent,
  fireEvent,
  type queries,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import fr from '../../locales/fr.json';
import { axeViolations } from '../../test-support.tsx';
import { CHLOE, type fakeDrive, live, openDrive } from './fake-drive.ts';

const t = fr.drive;
const f = { ...fr.common.filters, ...t.filters };

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

const names = () =>
  screen
    .queryAllByRole('rowheader')
    .map((row) => row.querySelector('[data-name]')?.textContent ?? '');
const searchBox = () => screen.getByRole<HTMLInputElement>('searchbox', { name: t.search.label });
const opener = () => screen.getByRole('button', { name: /^Filtres/ });
const chosen = () => screen.getByRole('group', { name: f.active });

const fill = ({ add, addShared, root, photos }: ReturnType<typeof fakeDrive>) => {
  add('file', root.nodeId, 'bilan.xlsx', 5_000, { updatedAt: '2026-01-05T12:00:00.000Z' });
  add('file', photos.nodeId, 'plage.png', 9_000, { updatedAt: '2026-06-15T12:00:00.000Z' });
  const common = addShared('folder', 'Commun', 'viewer');
  addShared('file', 'devis.pdf', 'viewer', common.nodeId);
};

async function open(path = '/drive') {
  const user = userEvent.setup();
  const drive = openDrive(path, false, { fill });
  await screen.findByRole('table');
  return { user, ...drive };
}
/** Ouvre la fenêtre, la remplit et l'applique. */
async function filter(
  user: ReturnType<typeof userEvent.setup>,
  choose: (dialog: BoundFunctions<typeof queries>) => Promise<void>,
) {
  await user.click(opener());
  const dialog = await screen.findByRole('dialog', { name: f.title });
  await choose(within(dialog));
  await user.click(within(dialog).getByRole('button', { name: f.apply }));
}

describe('files: search filters (D-130)', () => {
  it('filters without a word, says what is chosen, and removes one or all', async () => {
    const { user, api } = await open();
    await user.click(opener());
    const dialog = await screen.findByRole('dialog', { name: f.title });
    expect(await axeViolations()).toEqual([]);
    await user.selectOptions(within(dialog).getByLabelText(f.type), t.filter.pdf);
    await user.selectOptions(within(dialog).getByLabelText(f.owner), f.others);
    await user.click(within(dialog).getByRole('button', { name: f.apply }));
    await waitFor(() => {
      expect(names()).toEqual(['devis.pdf']);
    });
    expect(api.searchDrive).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.searchDrive).mock.calls[0]).toMatchObject([
      '',
      { type: 'pdf', owner: 'others' },
    ]);
    expect(screen.getByRole('heading', { level: 1, name: t.search.empty })).toBeTruthy();
    expect(screen.getByText('Partagés avec moi › Commun · Chloé Martin')).toBeTruthy();
    expect(opener().getAttribute('aria-label')).toBe('Filtres, 2 choisis');
    await waitFor(() => {
      expect(live()).toBe('1 résultat');
    });
    expect(await axeViolations()).toEqual([]);

    await user.click(
      within(chosen()).getByRole('button', { name: `Retirer le filtre : ${f.others}` }),
    );
    await waitFor(() => {
      expect(names()).toEqual(['devis.pdf', 'rapport.pdf']);
    });
    // Le bouton est parti avec son filtre : le focus reste parmi les filtres.
    expect(chosen().contains(document.activeElement)).toBe(true);
    await user.click(within(chosen()).getByRole('button', { name: f.clear }));
    expect(await screen.findByRole('heading', { level: 1, name: t.root })).toBeTruthy();
    expect(document.activeElement).toBe(opener());
  });

  it('combines a word and filters, and keeps them when the word goes', async () => {
    const { user } = await open();
    await filter(user, async (dialog) => {
      await user.selectOptions(dialog.getByLabelText(f.type), t.filter.pdf);
    });
    await waitFor(() => {
      expect(names()).toEqual(['devis.pdf', 'rapport.pdf']);
    });
    await user.type(searchBox(), 'rapp');
    await waitFor(() => {
      expect(names()).toEqual(['rapport.pdf']);
    });
    await user.type(searchBox(), 'zzz');
    expect(
      await screen.findByText('Aucun fichier trouvé pour « rappzzz » avec ces filtres.'),
    ).toBeTruthy();
    await user.clear(searchBox());
    await waitFor(() => {
      expect(names()).toEqual(['devis.pdf', 'rapport.pdf']);
    });
    // Le texte resté seul ne garde rien des filtres.
    await user.type(searchBox(), 'rapp');
    await screen.findByRole('heading', { level: 1, name: /« rapp »/ });
    await user.click(within(chosen()).getByRole('button', { name: f.clear }));
    await waitFor(() => {
      expect(screen.queryByRole('group', { name: f.active })).toBeNull();
    });
    expect(searchBox().value).toBe('rapp');
  });

  it('asks for the chosen days, and refuses a period that ends before it starts', async () => {
    const { user, api } = await open();
    await user.click(opener());
    const dialog = within(await screen.findByRole('dialog', { name: f.title }));
    await user.selectOptions(dialog.getByLabelText(f.when), f.dates);
    await user.click(dialog.getByRole('button', { name: f.apply }));
    expect(await dialog.findByText(f.noDate)).toBeTruthy();
    // Une année tapée de travers ne devient pas une autre.
    fireEvent.change(dialog.getByLabelText(f.to), { target: { value: '0026-06-15' } });
    await user.click(dialog.getByRole('button', { name: f.apply }));
    expect(await dialog.findByText(f.wrongDate)).toBeTruthy();
    expect(document.activeElement).toBe(dialog.getByLabelText(f.to));
    await user.clear(dialog.getByLabelText(f.to));
    await user.type(dialog.getByLabelText(f.from), '2026-06-16');
    await user.type(dialog.getByLabelText(f.to), '2026-06-15');
    await user.click(dialog.getByRole('button', { name: f.apply }));
    expect(await dialog.findByText(f.badDates)).toBeTruthy();
    expect(document.activeElement).toBe(dialog.getByLabelText(f.from));
    expect(api.searchDrive).not.toHaveBeenCalled();
    await user.clear(dialog.getByLabelText(f.from));
    await user.type(dialog.getByLabelText(f.from), '2026-06-15');
    await user.click(dialog.getByRole('button', { name: f.apply }));
    await waitFor(() => {
      expect(names()).toEqual(['plage.png']);
    });
    expect(within(chosen()).getByText('Du 15 juin 2026 au 15 juin 2026')).toBeTruthy();
  });

  it('finds what one person shares, and never offers a group', async () => {
    const { user, api } = await open();
    await user.click(opener());
    const dialog = within(await screen.findByRole('dialog', { name: f.title }));
    await user.selectOptions(dialog.getByLabelText(f.owner), f.person);
    await user.click(dialog.getByRole('button', { name: f.apply }));
    expect(await dialog.findByText(f.noPerson)).toBeTruthy();
    await user.type(dialog.getByRole('combobox', { name: f.who }), 'a');
    const chloe = await dialog.findByRole('option', { name: /Chloé/ });
    expect(dialog.queryByRole('option', { name: /Famille/ })).toBeNull();
    await user.click(chloe);
    await user.click(dialog.getByRole('button', { name: f.apply }));
    await waitFor(() => {
      expect(names()).toEqual(['Commun', 'devis.pdf']);
    });
    expect(vi.mocked(api.searchDrive).mock.calls[0]?.[1]).toMatchObject({ owner: CHLOE.id });
    expect(within(chosen()).getByText('Propriétaire : Chloé Martin')).toBeTruthy();
  });

  it('searches a folder and what is under it, starting from the one shown', async () => {
    const { user, photos, api } = await open();
    await user.click(screen.getByRole('link', { name: 'Photos' }));
    await screen.findByRole('heading', { level: 1, name: 'Photos' });
    await filter(user, async (dialog) => {
      expect(dialog.getByText(f.everywhere)).toBeTruthy();
      await user.click(dialog.getByRole('button', { name: f.chooseFolder }));
      const here = await dialog.findByRole('button', { name: 'Chercher dans « Photos »' });
      await waitFor(() => {
        expect(document.activeElement?.textContent).toBe('Dossier : Photos');
      });
      await user.click(here);
      expect(document.activeElement).toBe(dialog.getByRole('button', { name: f.chooseFolder }));
    });
    await waitFor(() => {
      expect(names()).toEqual(['plage.png']);
    });
    expect(vi.mocked(api.searchDrive).mock.calls[0]?.[1]).toMatchObject({ within: photos.nodeId });
    // La fenêtre rouverte montre ce qui est choisi.
    await user.click(opener());
    expect(within(await screen.findByRole('dialog')).getByText('Photos')).toBeTruthy();
  });

  it('reaches the folders shared with me, and says when the chosen one is gone', async () => {
    const { user, nodes } = await open();
    await filter(user, async (dialog) => {
      await user.click(dialog.getByRole('button', { name: f.chooseFolder }));
      await user.click(await dialog.findByRole('button', { name: `Ouvrir ${t.sharing.title}` }));
      // Ce n'est pas un dossier : rien à y choisir d'autre que ce qu'il contient.
      const common = await dialog.findByRole('button', { name: 'Ouvrir Commun' });
      expect(dialog.queryByRole('button', { name: /^Chercher dans/ })).toBeNull();
      await user.click(common);
      await user.click(await dialog.findByRole('button', { name: t.dialog.up }));
      await user.click(await dialog.findByRole('button', { name: 'Ouvrir Commun' }));
      await user.click(await dialog.findByRole('button', { name: 'Chercher dans « Commun »' }));
    });
    await waitFor(() => {
      expect(names()).toEqual(['devis.pdf']);
    });
    // L'accès est retiré ; le filtre, lui, est resté.
    for (const node of nodes.values()) if (node.name === 'Commun') nodes.delete(node.nodeId);
    await user.click(opener());
    const dialog = within(await screen.findByRole('dialog', { name: f.title }));
    await user.click(dialog.getByRole('button', { name: f.chooseFolder }));
    expect(await dialog.findByText(t.folderNotFound)).toBeTruthy();
    expect(dialog.queryByRole('button', { name: /^Chercher dans/ })).toBeNull();
    await user.click(dialog.getByRole('button', { name: `Ouvrir ${t.root}` }));
    expect(await dialog.findByRole('button', { name: 'Ouvrir Photos' })).toBeTruthy();
  });

  it('never drops a file of mine in the folder of another, among the results', async () => {
    const user = userEvent.setup();
    openDrive('/drive', false, {
      fill: ({ add, addShared, root }) => {
        add('file', root.nodeId, 'commande.pdf', 1);
        add('folder', root.nodeId, 'Communs à moi');
        addShared('folder', 'Commun', 'editor');
      },
    });
    await screen.findByRole('table');
    await user.type(searchBox(), 'comm');
    await screen.findByRole('rowheader', { name: /Commun ·|Chloé/ });
    const row = (name: string) =>
      screen.getAllByRole('row').find((r) => r.querySelector('[data-name]')?.textContent === name);
    const accepts = (from: string, to: string) => {
      const [source, target] = [row(from), row(to)];
      if (source === undefined || target === undefined) throw new Error('ligne absente');
      const data = new Map<string, string>();
      const dataTransfer = {
        get types() {
          return [...data.keys()];
        },
        files: [],
        items: [],
        setData: (type: string, value: string) => data.set(type, value),
        getData: (type: string) => data.get(type) ?? '',
        clearData: () => {
          data.clear();
        },
        setDragImage: () => undefined,
      };
      fireEvent.dragStart(source, { dataTransfer });
      fireEvent.dragEnter(target, { dataTransfer });
      const over = createEvent.dragOver(target, { dataTransfer });
      fireEvent(target, over);
      fireEvent.dragEnd(source, { dataTransfer });
      return over.defaultPrevented;
    };
    expect(accepts('commande.pdf', 'Communs à moi')).toBe(true);
    expect(accepts('commande.pdf', 'Commun')).toBe(false);
  });

  it('offers nothing on a shared file that only its owner can do', async () => {
    const { user } = await open();
    await user.type(searchBox(), 'devis');
    await user.click(await screen.findByRole('button', { name: 'Actions pour devis.pdf' }));
    const items = screen.getAllByRole('menuitem').map((m) => m.textContent);
    expect(items).toContain(t.download);
    expect(items).not.toContain(t.trash);
    expect(items).not.toContain(t.move);
    // Ni glissé vers un dossier à soi.
    const row = screen.getByRole('row', { name: /devis\.pdf/ });
    expect(row.getAttribute('draggable')).not.toBe('true');
  });
});
