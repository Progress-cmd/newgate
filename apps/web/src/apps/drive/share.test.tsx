// Partager, voir qui a accès, et ouvrir ce que d'autres partagent (D-122, D-123).
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type DriveNode } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations } from '../../test-support.tsx';
import { CHLOE, FAMILY, HUGO, live, openDrive, rowActions } from './fake-drive.ts';

const t = fr.drive;
const s = t.sharing;

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);
afterEach(() => {
  vi.restoreAllMocks();
});

const choose = async (user: UserEvent, name: string, action: string) => {
  await user.click(await rowActions(name));
  await user.click(await screen.findByRole('menuitem', { name: action }));
};
const entries = async (user: UserEvent, name: string) => {
  await user.click(await rowActions(name));
  const all = screen.getAllByRole('menuitem').map((m) => m.textContent);
  await user.keyboard('{Escape}');
  return all;
};
const dialog = () => screen.findByRole('dialog', { name: 'Partager « Photos »' });
const field = async () => within(await dialog()).getByRole('combobox', { name: s.who });
const people = async () => within(await dialog()).getByRole('list', { name: s.access });
/** Annonce faite dans la fenêtre : celle de l'appli, derrière elle, est inerte. */
const said = async () =>
  (await dialog()).querySelector('[aria-live="polite"]')?.textContent ?? 'aucune région';
const row = (name: string) => screen.getByRole('row', { name: new RegExp(name) });

/** Fenêtre assez large pour garder le panneau à côté de la liste. */
const wide = () =>
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (media) =>
      Object.assign(new EventTarget(), {
        matches: media.includes('73.75rem'),
        media,
      }) as unknown as MediaQueryList,
  );

describe('sharing one’s own files', () => {
  it('shares a folder with someone found by name, from the keyboard, and says so', async () => {
    const user = userEvent.setup();
    const { api, photos } = openDrive();
    await choose(user, 'Photos', t.share);
    const input = await field();
    expect(document.activeElement).toBe(input);
    expect(within(await people()).getByText('Alice Acme (vous)')).toBeTruthy();
    expect(within(await people()).getByText(s.owner)).toBeTruthy();
    await user.type(input, 'chl');
    expect(await screen.findByRole('option', { name: /Chloé Martin/ })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await waitFor(async () => {
      expect(await said()).toBe('1 résultat');
    });
    const shown = vi.spyOn(Element.prototype, 'scrollIntoView');
    await user.keyboard('{ArrowDown}');
    expect(shown).toHaveBeenCalledWith({ block: 'nearest' });
    await user.keyboard('{Enter}');
    expect((input as HTMLInputElement).value).toBe('Chloé Martin');
    await user.selectOptions(within(await dialog()).getByRole('combobox', { name: s.level }), [
      'editor',
    ]);
    await user.click(within(await dialog()).getByRole('button', { name: t.share }));
    expect(api.shareDriveNode).toHaveBeenCalledWith(
      photos.nodeId,
      { type: 'user', id: CHLOE.id },
      'editor',
    );
    const access = await within(await people()).findByRole('combobox', {
      name: 'Accès de Chloé Martin',
    });
    expect((access as HTMLSelectElement).value).toBe('editor');
    await waitFor(async () => {
      expect(await said()).toBe('Partagé avec Chloé Martin : Modification.');
    });
    // Prêt pour la personne suivante.
    expect((input as HTMLInputElement).value).toBe('');
    expect(document.activeElement).toBe(input);
    await user.click(within(await dialog()).getByRole('button', { name: s.close }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.activeElement).toBe(await rowActions('Photos'));
    expect(within(row('Photos')).getByText(s.shared)).toBeTruthy();
    expect(within(row('rapport.pdf')).queryByText(s.shared)).toBeNull();
  });

  it('changes and takes back an access at once, and names the folder an access comes from', async () => {
    const user = userEvent.setup();
    const { api, photos } = openDrive('/drive', false, {
      fill: ({ shares, photos, root }) => {
        photos.shared = true;
        shares.set(photos.nodeId, [
          { subject: CHLOE, permission: 'viewer', from: null },
          { subject: FAMILY, permission: 'viewer', from: null },
          {
            subject: HUGO,
            permission: 'editor',
            from: { nodeId: root.nodeId, name: 'Voyages' },
          },
        ]);
      },
    });
    await choose(user, 'Photos', t.share);
    const select = await within(await people()).findByRole('combobox', {
      name: 'Accès de Chloé Martin',
    });
    await user.selectOptions(select, ['editor']);
    expect(api.shareDriveNode).toHaveBeenCalledWith(
      photos.nodeId,
      { type: 'user', id: CHLOE.id },
      'editor',
    );
    await waitFor(async () => {
      expect(await said()).toBe('Chloé Martin : Modification.');
    });
    // Celui d'un dossier au-dessus se change là-haut.
    expect(screen.getByRole('link', { name: 'Voyages' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: "Retirer l'accès de Hugo Durand" })).toBeNull();
    expect(within(await people()).getByText(s.group)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: "Retirer l'accès de Chloé Martin" }));
    expect(api.unshareDriveNode).toHaveBeenCalledWith(photos.nodeId, {
      type: 'user',
      id: CHLOE.id,
    });
    await waitFor(() => {
      expect(screen.queryByText('Chloé Martin')).toBeNull();
    });
    await waitFor(async () => {
      expect(await said()).toBe('Accès de Chloé Martin retiré.');
    });
    // La ligne a disparu avec son bouton : le focus reste dans le dialogue.
    expect(document.activeElement).toBe(await field());
  });

  it('makes a change asked for while the previous one is still running, right after it', async () => {
    const user = userEvent.setup();
    const { api, photos } = openDrive('/drive', false, {
      fill: ({ shares, photos }) => {
        photos.shared = true;
        shares.set(photos.nodeId, [
          { subject: CHLOE, permission: 'viewer', from: null },
          { subject: FAMILY, permission: 'viewer', from: null },
        ]);
      },
    });
    await choose(user, 'Photos', t.share);
    const access = async (name: string) =>
      within(await people()).findByRole('combobox', { name: `Accès de ${name}` });
    let finish = () => {};
    vi.mocked(api.shareDriveNode).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await user.selectOptions(await access('Chloé Martin'), ['editor']);
    await user.selectOptions(await access(FAMILY.name), ['editor']);
    expect(api.shareDriveNode).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => {
      expect(api.shareDriveNode).toHaveBeenLastCalledWith(
        photos.nodeId,
        { type: 'group', id: FAMILY.id },
        'editor',
      );
    });
  });

  it('still says why a change was refused once the next one is done', async () => {
    const user = userEvent.setup();
    const { api, photos } = openDrive('/drive', false, {
      fill: ({ shares, photos }) => {
        photos.shared = true;
        shares.set(photos.nodeId, [
          { subject: CHLOE, permission: 'viewer', from: null },
          { subject: FAMILY, permission: 'viewer', from: null },
        ]);
      },
    });
    await choose(user, 'Photos', t.share);
    const access = async (name: string) =>
      within(await people()).findByRole('combobox', { name: `Accès de ${name}` });
    let refuse = () => {};
    vi.mocked(api.shareDriveNode).mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          refuse = () => {
            reject(new ApiError(409, '/problems/share-limit'));
          };
        }),
    );
    await user.selectOptions(await access('Chloé Martin'), ['editor']);
    await user.selectOptions(await access(FAMILY.name), ['editor']);
    refuse();
    await waitFor(async () => {
      expect(await said()).toBe(`${FAMILY.name} : Modification.`);
    });
    expect(api.shareDriveNode).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(fr.problems['share-limit'])).toBeTruthy();
  });

  it('asks to choose in the list, says when nobody matches, and why the server refuses', async () => {
    const user = userEvent.setup();
    const { api } = openDrive();
    await choose(user, 'Photos', t.share);
    const input = await field();
    const send = within(await dialog()).getByRole('button', { name: t.share });
    await user.type(input, 'zzz');
    expect(await screen.findByText(s.nobody)).toBeTruthy();
    await user.click(send);
    expect(within(await dialog()).getByRole('alert').textContent).toContain(s.choose);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(api.shareDriveNode).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, 'fam');
    await user.click(await screen.findByRole('option', { name: /Famille/ }));
    // La consigne suivie ne reste pas à l'écran.
    expect(within(await dialog()).queryByRole('alert')).toBeNull();
    expect(input.getAttribute('aria-invalid')).toBeNull();
    vi.mocked(api.shareDriveNode).mockRejectedValueOnce(new ApiError(422, '/problems/share-limit'));
    await user.click(send);
    expect(
      await within(await dialog()).findByText(fr.problems['share-limit'], { exact: false }),
    ).toBeTruthy();
    // Le choix reste : il suffit de réessayer.
    expect((input as HTMLInputElement).value).toBe('Famille');
  });

  it('says when the search itself fails', async () => {
    const user = userEvent.setup();
    const { api } = openDrive();
    await choose(user, 'Photos', t.share);
    vi.mocked(api.searchMembers).mockRejectedValue(new ApiError(429, '/problems/rate-limited'));
    await user.type(await field(), 'chl');
    expect(await within(await dialog()).findByText(fr.problems['rate-limited'])).toBeTruthy();
  });

  it('takes an address typed whole, without a click in the list', async () => {
    const user = userEvent.setup();
    const { api } = openDrive();
    await choose(user, 'Photos', t.share);
    await user.type(await field(), 'HUGO@acme.test');
    await screen.findByRole('option', { name: /Hugo Durand/ });
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(api.shareDriveNode).toHaveBeenCalledWith(
        expect.any(String),
        { type: 'user', id: HUGO.id },
        'viewer',
      );
    });
  });

  it('shows who has access in the details, and leads to the dialog', async () => {
    wide();
    const user = userEvent.setup();
    openDrive('/drive', false, {
      fill: ({ shares, photos, root }) => {
        shares.set(photos.nodeId, [
          { subject: CHLOE, permission: 'editor', from: null },
          { subject: HUGO, permission: 'viewer', from: { nodeId: root.nodeId, name: 'Voyages' } },
        ]);
      },
    });
    await user.click(await screen.findByRole('checkbox', { name: 'Sélectionner Photos' }));
    const panel = within(screen.getByRole('complementary', { name: t.details.title }));
    expect(await panel.findByText('Chloé Martin')).toBeTruthy();
    expect(panel.getByText(s.editor)).toBeTruthy();
    expect(panel.getByText('Lecture, par « Voyages »')).toBeTruthy();
    await user.click(panel.getByRole('button', { name: s.manage }));
    expect(await dialog()).toBeTruthy();
  });
});

describe('shared with me', () => {
  const open = (path = '/drive/shared', patch: Partial<DriveNode> = {}) => {
    const ids: Record<string, string> = {};
    const view = openDrive(path, false, {
      fill: ({ addShared }) => {
        const team = addShared('folder', 'Association', 'editor', null, patch);
        const album = addShared('folder', 'Mariage', 'viewer');
        ids.team = team.nodeId;
        ids.album = album.nodeId;
        addShared('file', 'compte rendu.txt', 'editor', team.nodeId);
        addShared('folder', 'Archives', 'editor', team.nodeId);
        addShared('file', 'photo.png', 'viewer', album.nodeId);
        const sorting = addShared('folder', 'Tri', 'editor', album.nodeId);
        ids.sorting = sorting.nodeId;
        addShared('file', 'floue.png', 'editor', sorting.nodeId);
        addShared('file', 'Programme.pdf', 'viewer', null, {
          scan: { status: 'pending', reason: null, signature: null, released: false, mine: false },
        });
      },
    });
    return { ...view, ids };
  };

  it('lists what others share, by whom and for what', async () => {
    const user = userEvent.setup();
    open('/drive');
    await user.click(await screen.findByRole('link', { name: s.title }));
    expect(await screen.findByRole('heading', { level: 1, name: s.title })).toBeTruthy();
    expect(screen.getByRole('link', { name: s.title }).getAttribute('aria-current')).toBe('page');
    const line = await screen.findByRole('row', { name: /Association/ });
    expect(within(line).getAllByText('Chloé Martin').length).toBeGreaterThan(0);
    expect(within(line).getAllByText(s.editor).length).toBeGreaterThan(0);
    expect(screen.getByRole('columnheader', { name: s.by })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Favori/ })).toBeNull();
    // Refusé tant que l'antivirus n'a pas fini, et dit pourquoi.
    expect(within(row('Programme.pdf')).getByText(t.scan.pendingOther)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('offers a reader nothing that would be refused, not even from the keyboard', async () => {
    const user = userEvent.setup();
    const { api } = open();
    expect(await entries(user, 'Mariage')).toEqual([
      t.open,
      t.archive.action,
      t.copy,
      t.details.open,
    ]);
    await user.click(screen.getByRole('checkbox', { name: 'Sélectionner Mariage' }));
    await user.keyboard('{Delete}{F2}');
    expect(api.trashDriveNode).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says when nothing is shared', async () => {
    openDrive('/drive/shared');
    expect(await screen.findByText(s.empty)).toBeTruthy();
  });

  it('in a folder shared for reading, says so and adds nothing', async () => {
    const user = userEvent.setup();
    const { api, ids, send } = open();
    await user.click(await screen.findByRole('link', { name: 'Mariage' }));
    expect(await screen.findByText('Partagé par Chloé Martin · Lecture')).toBeTruthy();
    const crumbs = within(screen.getByRole('navigation', { name: t.breadcrumb }));
    expect(crumbs.getByRole('link', { name: s.title }).getAttribute('href')).toBe('/drive/shared');
    expect(screen.queryByRole('link', { name: t.root, current: true })).toBeNull();
    expect(screen.getAllByRole('link', { name: s.title, current: true })).toHaveLength(1);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: t.new }).disabled).toBe(true);
    expect(screen.queryByText(t.dropHint)).toBeNull();
    expect(await entries(user, 'photo.png')).not.toContain(t.rename);
    const files = [new File(['x'], 'x.txt')];
    const dataTransfer = {
      types: ['Files'],
      files,
      items: files.map((file) => ({
        kind: 'file',
        webkitGetAsEntry: () => ({
          isFile: true,
          isDirectory: false,
          name: file.name,
          file: (ok: (found: File) => void) => {
            ok(file);
          },
        }),
      })),
    };
    fireEvent.dragEnter(screen.getByRole('table'), { dataTransfer });
    fireEvent.dragOver(screen.getByRole('table'), { dataTransfer });
    expect(screen.getByText(t.readOnlyFolder)).toBeTruthy();
    fireEvent.drop(screen.getByRole('table'), { dataTransfer });
    // Le même dépôt sur un sous-dossier ouvert en modification part bien : c'est lui la preuve.
    fireEvent.drop(row('Tri'), { dataTransfer });
    await waitFor(() => {
      expect(send).toHaveBeenCalled();
    });
    expect(vi.mocked(api.startDriveUpload).mock.calls.map(([u]) => u.parentId)).toEqual([
      ids.sorting,
    ]);
    expect(ids.album).toBeTruthy();
  });

  it('in a folder shared for writing, organises inside it and never above', async () => {
    const user = userEvent.setup();
    const { api, ids, nodes } = open();
    await user.click(await screen.findByRole('link', { name: 'Association' }));
    expect(await screen.findByText('Partagé par Chloé Martin · Modification')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: t.new }).disabled).toBe(false);
    await choose(user, 'compte rendu.txt', t.move);
    const picker = within(await screen.findByRole('dialog'));
    expect(await picker.findByText('Dossier : Association')).toBeTruthy();
    // Le dossier partagé est le sommet : rien au-dessus.
    expect(picker.queryByRole('button', { name: t.dialog.up })).toBeNull();
    await user.click(await picker.findByRole('button', { name: 'Ouvrir Archives' }));
    await user.click(await picker.findByRole('button', { name: 'Déplacer dans « Archives »' }));
    const moved = [...nodes.values()].find((n) => n.name === 'compte rendu.txt');
    const archives = [...nodes.values()].find((n) => n.name === 'Archives');
    await waitFor(() => {
      expect(moved?.parentId).toBe(archives?.nodeId);
    });
    await choose(user, 'Archives', t.trash);
    await waitFor(() => {
      expect(live()).toContain('« Archives » mis à la corbeille de Chloé Martin.');
    });
    expect(api.trashDriveNode).toHaveBeenCalledWith(archives?.nodeId);
    expect(ids.team).toBeTruthy();
  });

  it('never offers a folder above that is only readable as a destination', async () => {
    const user = userEvent.setup();
    const { ids } = open();
    await user.click(await screen.findByRole('link', { name: 'Mariage' }));
    await user.click(await screen.findByRole('link', { name: 'Tri' }));
    await screen.findByText('floue.png');
    const crumbs = within(screen.getByRole('navigation', { name: t.breadcrumb }));
    expect(crumbs.getByRole('link', { name: 'Mariage' }).dataset.dropFolder).toBeUndefined();
    await choose(user, 'floue.png', t.move);
    const picker = within(await screen.findByRole('dialog'));
    await user.click(await picker.findByRole('button', { name: t.dialog.up }));
    const here = await picker.findByRole('button', { name: 'Déplacer dans « Mariage »' });
    expect(here.getAttribute('aria-disabled')).toBe('true');
    expect(picker.getByText(t.readOnlyFolder)).toBeTruthy();
    expect(ids.sorting).toBeTruthy();
  });

  it('keeps the crumbs as destinations when everything above may be changed', async () => {
    const user = userEvent.setup();
    const { ids } = open();
    await user.click(await screen.findByRole('link', { name: 'Association' }));
    await user.click(await screen.findByRole('link', { name: 'Archives' }));
    await screen.findByRole('heading', { level: 1, name: 'Archives' });
    const crumbs = within(screen.getByRole('navigation', { name: t.breadcrumb }));
    await waitFor(() => {
      const crumb = crumbs.getByRole('link', { name: 'Association' });
      expect(crumb.dataset.dropFolder).toBe(ids.team);
    });
  });

  it('forgets a folder no longer shared as soon as the server refuses something in it', async () => {
    const user = userEvent.setup();
    const { api } = open();
    await user.click(await screen.findByRole('link', { name: 'Mariage' }));
    await screen.findByText('photo.png');
    const gone = new ApiError(404, '/problems/not-found');
    vi.mocked(api.startDriveCopy).mockRejectedValueOnce(gone);
    vi.mocked(api.getDriveNode).mockRejectedValue(gone);
    await choose(user, 'photo.png', t.copy);
    expect(await screen.findByText(t.folderNotFound)).toBeTruthy();
    expect(screen.queryByText('photo.png')).toBeNull();
  });

  it('also when a copy stops because the access was taken back', async () => {
    const user = userEvent.setup();
    const { api, jobs } = open();
    await user.click(await screen.findByRole('link', { name: 'Mariage' }));
    await choose(user, 'photo.png', t.copy);
    await screen.findByText('Copie de « photo.png »', { selector: 'li *' });
    vi.mocked(api.getDriveNode).mockRejectedValue(new ApiError(404, '/problems/not-found'));
    const [job] = jobs;
    if (job === undefined) throw new Error('aucun travail');
    Object.assign(job, { state: 'failed', error: 'not-found' });
    expect(await screen.findByText(t.folderNotFound, {}, { timeout: 4000 })).toBeTruthy();
  });

  it('speaks of a copy, not of an archive, when it is too large', async () => {
    const user = userEvent.setup();
    const { jobs } = open();
    await choose(user, 'Mariage', t.copy);
    await screen.findByText('Copie de « Mariage »', { selector: 'li *' });
    const [job] = jobs;
    if (job === undefined) throw new Error('aucun travail');
    Object.assign(job, { state: 'failed', error: 'archive-too-large' });
    expect(
      await screen.findByText(
        new RegExp(t.jobs.copyError['archive-too-large'].slice(0, 30)),
        { selector: 'li *' },
        { timeout: 4000 },
      ),
    ).toBeTruthy();
  });

  it('copies to one’s own files, and leads there', async () => {
    const user = userEvent.setup();
    const { api, ids, jobs } = open();
    await choose(user, 'Mariage', t.copy);
    expect(api.startDriveCopy).toHaveBeenCalledWith(ids.album);
    expect(await screen.findByText('Copie de « Mariage »', { selector: 'li *' })).toBeTruthy();
    const [job] = jobs;
    if (job === undefined) throw new Error('aucun travail');
    Object.assign(job, { state: 'done', resultId: ids.album });
    expect(
      await screen.findByText(
        '« Mariage » est copié dans Mes fichiers.',
        { selector: 'li *' },
        {
          timeout: 4000,
        },
      ),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: t.jobs.openRoot }).getAttribute('href')).toBe('/drive');
  });

  it('says in the details whose it is, without the versions a reader cannot see', async () => {
    wide();
    const user = userEvent.setup();
    const { api } = open('/drive/shared', { access: 'editor' });
    api.listDriveVersions = vi.fn(() => Promise.resolve([]));
    await user.click(await screen.findByRole('checkbox', { name: 'Sélectionner Programme.pdf' }));
    const panel = within(screen.getByRole('complementary', { name: t.details.title }));
    expect(panel.getByText(s.by)).toBeTruthy();
    expect(panel.getByText('Chloé Martin')).toBeTruthy();
    expect(panel.queryByRole('heading', { name: t.versions.open })).toBeNull();
    expect(panel.queryByRole('heading', { name: s.access })).toBeNull();
    expect(api.listDriveVersions).not.toHaveBeenCalled();
    expect(api.listDriveShares).not.toHaveBeenCalled();
  });
});

it('the trash says who put something there', async () => {
  openDrive('/drive/trash', false, {
    fill: ({ add, root }) => {
      add('file', root.nodeId, 'vieux.txt', 1, {
        trashedAt: '2026-12-08T09:00:00.000Z',
        trashedBy: { id: CHLOE.id, name: CHLOE.name },
      });
    },
  });
  expect(within(await screen.findByRole('row', { name: /vieux/ })).getByText('Par Chloé Martin'));
});
