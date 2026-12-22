import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient, type DocumentKind, type DriveNode } from '../../lib/api.ts';
import type { ContentSender } from '../../lib/upload.ts';
import en from '../../locales/en.json';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';

const NOW = '2026-12-08T09:00:00.000Z';

/** Drive en mémoire, au comportement du serveur (noms sans casse, corbeille, 404). */
function fakeDrive(editor = false) {
  const nodes = new Map<string, DriveNode>();
  const pending = new Map<string, { parentId: string; name: string; sizeBytes: number }>();
  let seq = 0;
  const newId = () => `0193a000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
  const add = (kind: DriveNode['kind'], parentId: string | null, name: string, sizeBytes = 0) => {
    const node: DriveNode = {
      nodeId: newId(),
      kind,
      parentId,
      name,
      sizeBytes,
      createdAt: NOW,
      updatedAt: NOW,
      trashedAt: null,
      preview: null,
      scan: null,
    };
    nodes.set(node.nodeId, node);
    return node;
  };
  const root = add('root', null, '');
  const photos = add('folder', root.nodeId, 'Photos');
  add('file', root.nodeId, 'rapport.pdf', 1_234_000);
  add('file', root.nodeId, 'notes.txt', 300);

  const live = (n: DriveNode) => n.trashedAt === null;
  const get = (id: string) => {
    const n = nodes.get(id);
    if (n === undefined || !live(n)) throw new ApiError(404, '/problems/not-found');
    return n;
  };
  const taken = (parentId: string, name: string, self?: string) =>
    [...nodes.values()].some(
      (n) =>
        n.parentId === parentId &&
        live(n) &&
        n.nodeId !== self &&
        n.name.toLowerCase() === name.toLowerCase(),
    );
  const sorted = (list: DriveNode[]) =>
    list
      .sort((a, b) =>
        a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1,
      )
      .map((n) => ({ ...n }));
  const pathOf = (n: DriveNode) => {
    const path: { nodeId: string; name: string }[] = [];
    let c = n.parentId === null ? undefined : nodes.get(n.parentId);
    while (c !== undefined) {
      path.unshift({ nodeId: c.nodeId, name: c.name });
      c = c.parentId === null ? undefined : nodes.get(c.parentId);
    }
    return path;
  };

  const api: Partial<ApiClient> = {
    getDriveRoot: vi.fn(() => Promise.resolve({ ...root })),
    getDriveNode: vi.fn((id: string) =>
      Promise.resolve().then(() => {
        const n = get(id);
        return { ...n, path: pathOf(n) };
      }),
    ),
    listDriveChildren: vi.fn((id: string) =>
      Promise.resolve({
        items: sorted([...nodes.values()].filter((n) => n.parentId === id && live(n))),
        next: null,
      }),
    ),
    createDriveDocument: vi.fn((parentId: string, _kind: DocumentKind, name: string) =>
      Promise.resolve().then(() => {
        if (taken(parentId, `${name}.docx`)) throw new ApiError(409, '/problems/name-taken');
        return { ...add('file', parentId, `${name}.docx`, 3659) };
      }),
    ),
    openDriveEditor: vi.fn(() => new Promise<never>(() => undefined)),
    createDriveFolder: vi.fn((parentId: string, name: string) =>
      Promise.resolve().then(() => {
        if (taken(parentId, name)) throw new ApiError(409, '/problems/name-taken');
        return { ...add('folder', parentId, name) };
      }),
    ),
    updateDriveNode: vi.fn((id: string, patch: { name?: string; parentId?: string }) =>
      Promise.resolve().then(() => {
        const n = get(id);
        const parentId = patch.parentId ?? n.parentId ?? '';
        const name = patch.name ?? n.name;
        if (taken(parentId, name, id)) throw new ApiError(409, '/problems/name-taken');
        Object.assign(n, { parentId, name });
        return { ...n };
      }),
    ),
    trashDriveNode: vi.fn((id: string) =>
      Promise.resolve().then(() => {
        get(id).trashedAt = NOW;
      }),
    ),
    listDriveTrash: vi.fn(() =>
      Promise.resolve({ items: sorted([...nodes.values()].filter((n) => !live(n))), next: null }),
    ),
    restoreDriveNode: vi.fn((id: string) =>
      Promise.resolve().then(() => {
        const n = nodes.get(id);
        if (n === undefined) throw new ApiError(404, '/problems/not-found');
        n.trashedAt = null;
        return { ...n };
      }),
    ),
    emptyDriveTrash: vi.fn(() =>
      Promise.resolve().then(() => {
        const gone = [...nodes.values()].filter((n) => !live(n));
        for (const n of gone) nodes.delete(n.nodeId);
        return { deleted: gone.length };
      }),
    ),
    getDriveUsage: vi.fn(() =>
      Promise.resolve({
        usedBytes: 1_234_300,
        reservedBytes: 0,
        limitBytes: 5_000_000_000,
        maxFileBytes: 20_000_000_000,
        officeEnabled: editor,
        previewEnabled: false,
      }),
    ),
    ensureDriveFolders: vi.fn((parentId: string, paths: readonly string[]) =>
      Promise.resolve(Object.fromEntries(paths.map((p) => [p, add('folder', parentId, p).nodeId]))),
    ),
    startDriveUpload: vi.fn((input: { parentId: string; name: string; sizeBytes: number }) => {
      const uploadId = newId();
      pending.set(uploadId, input);
      return Promise.resolve({ uploadId, expiresAt: NOW });
    }),
    issueDriveDownload: vi.fn(() =>
      Promise.resolve({ url: '/api/v1/drive/downloads/t.abc', expiresAt: NOW }),
    ),
  };
  const send = vi.fn<ContentSender>((uploadId, file, onProgress) => {
    onProgress(file.size);
    const p = pending.get(uploadId);
    if (p !== undefined) add('file', p.parentId, p.name, p.sizeBytes);
    return Promise.resolve();
  });
  return { api, send, root, photos };
}

const live = () => document.querySelector('[aria-live="polite"]')?.textContent ?? '';

function openDrive(path = '/drive', editor = false) {
  const drive = fakeDrive(editor);
  const view = renderApp({ path, api: drive.api, send: drive.send });
  return { ...drive, ...view };
}

async function rowActions(name: string) {
  return screen.findByRole('button', { name: `Actions pour ${name}` });
}

// Les pages sont chargées à la demande (router.tsx) : sans préchargement, le premier test paie la
// transformation à froid du module dans la fenêtre de findBy, trop courte sous la charge de la CI.
beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

afterEach(() => {
  document.title = '';
});

describe('drive: folder page', () => {
  it('lists the root folder, folders first, with sizes, quota and title', async () => {
    openDrive();
    expect(await screen.findByRole('heading', { level: 1, name: fr.drive.root })).toBeTruthy();
    const table = await screen.findByRole('table', { name: 'Contenu du dossier Mes fichiers' });
    const rows = within(table).getAllByRole('rowheader');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Photos'),
      expect.stringContaining('notes.txt'),
      expect.stringContaining('rapport.pdf'),
    ]);
    expect(within(table).getByText(/^1,2\s?Mo$/)).toBeTruthy();
    expect(screen.getByRole('meter', { name: fr.drive.quota.label })).toBeTruthy();
    expect(screen.getByRole('link', { name: fr.drive.trashLink })).toBeTruthy();
    await waitFor(() => {
      expect(document.title).toBe('Mes fichiers – Fichiers · NewGate');
    });
  });

  it('repeats the date under the name for small screens, where its column is hidden', async () => {
    openDrive();
    const table = await screen.findByRole('table', { name: 'Contenu du dossier Mes fichiers' });
    const header = within(table).getByRole('columnheader', { name: fr.drive.columns.modified });
    expect(header.className).toContain('hidden');
    expect(header.className).toContain('sm:table-cell');
    const row = within(table).getByRole('rowheader', { name: /notes\.txt/ });
    const date = within(row).getByText(/^Modifié le /);
    expect(date.tagName).toBe('TIME');
    expect(date.className).toContain('sm:hidden');
  });

  it('opens a subfolder, shows the breadcrumb and moves focus to the heading', async () => {
    const user = userEvent.setup();
    openDrive();
    await user.click(await screen.findByRole('link', { name: 'Photos' }));
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Photos' });
    const crumbs = screen.getByRole('navigation', { name: fr.drive.breadcrumb });
    expect(within(crumbs).getByRole('link', { name: fr.drive.root })).toBeTruthy();
    expect(within(crumbs).getByText('Photos').getAttribute('aria-current')).toBe('page');
    expect(await screen.findByText(fr.drive.empty)).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(h1);
    });
  });

  it('says a missing or forbidden folder cannot be shown', async () => {
    openDrive('/drive/0193a000-0000-7000-8000-999999999999');
    expect(await screen.findByText(fr.drive.folderNotFound)).toBeTruthy();
  });

  it('creates a folder with Enter, announces it and returns focus to the button', async () => {
    const user = userEvent.setup();
    openDrive();
    const button = await screen.findByRole('button', { name: fr.drive.newFolder });
    await user.click(button);
    const dialog = screen.getByRole('dialog', { name: fr.drive.dialog.newFolderTitle });
    await user.type(
      within(dialog).getByRole('textbox', { name: fr.drive.dialog.name }),
      'Factures{Enter}',
    );
    expect(await screen.findByRole('rowheader', { name: /Factures/ })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => {
      expect(live()).toBe('Dossier « Factures » créé.');
    });
    expect(document.activeElement).toBe(button);
  });

  it('keeps the dialog open with the error when the name is taken', async () => {
    const user = userEvent.setup();
    openDrive();
    await user.click(await screen.findByRole('button', { name: fr.drive.newFolder }));
    const input = screen.getByRole('textbox', { name: fr.drive.dialog.name });
    await user.type(input, 'photos{Enter}');
    expect((await screen.findByRole('alert')).textContent).toBe(fr.problems['name-taken']);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input);
  });

  it('renames from the row menu, preselecting the name without its extension', async () => {
    const user = userEvent.setup();
    openDrive();
    await user.click(await rowActions('rapport.pdf'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.rename }));
    const dialog = await screen.findByRole('dialog', { name: 'Renommer « rapport.pdf »' });
    const input = within(dialog).getByRole<HTMLInputElement>('textbox', {
      name: fr.drive.dialog.name,
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(input);
    });
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 7]);
    await user.clear(input);
    await user.type(input, 'bilan.pdf{Enter}');
    const actions = await rowActions('bilan.pdf');
    await waitFor(() => {
      expect(document.activeElement).toBe(actions);
    });
    await waitFor(() => {
      expect(live()).toBe('« rapport.pdf » renommé en « bilan.pdf ».');
    });
  });

  it('returns the focus to the row actions when the rename is cancelled', async () => {
    const user = userEvent.setup();
    openDrive();
    await user.click(await rowActions('rapport.pdf'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.rename }));
    const dialog = await screen.findByRole('dialog', { name: 'Renommer « rapport.pdf »' });
    await user.click(within(dialog).getByRole('button', { name: fr.drive.dialog.cancel }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Actions pour rapport.pdf' }),
      );
    });
  });

  it('keeps the focus inside the folder picker while it opens a folder', async () => {
    const user = userEvent.setup();
    openDrive();
    await user.click(await rowActions('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.move }));
    const dialog = await screen.findByRole('dialog', { name: 'Déplacer « notes.txt »' });
    await user.click(await within(dialog).findByRole('button', { name: 'Ouvrir Photos' }));
    await within(dialog).findByRole('button', { name: 'Déplacer dans « Photos »' });
    await waitFor(() => {
      expect(dialog.contains(document.activeElement)).toBe(true);
    });
    expect(document.activeElement?.textContent).toContain('Photos');
  });

  it('moves an item with the folder picker', async () => {
    const user = userEvent.setup();
    openDrive();
    await user.click(await rowActions('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.move }));
    const dialog = await screen.findByRole('dialog', { name: 'Déplacer « notes.txt »' });
    const here = await within(dialog).findByRole('button', {
      name: 'Déplacer dans « Mes fichiers »',
    });
    expect(here.getAttribute('aria-disabled')).toBe('true');
    await user.click(within(dialog).getByRole('button', { name: 'Ouvrir Photos' }));
    await user.click(
      await within(dialog).findByRole('button', { name: 'Déplacer dans « Photos »' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('rowheader', { name: /notes\.txt/ })).toBeNull();
    });
    await waitFor(() => {
      expect(live()).toBe('« notes.txt » déplacé dans « Photos ».');
    });
  });

  it('trashes an item and gives the focus to the next row', async () => {
    const user = userEvent.setup();
    openDrive();
    await user.click(await rowActions('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.trash }));
    await waitFor(() => {
      expect(screen.queryByRole('rowheader', { name: /notes\.txt/ })).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Actions pour rapport.pdf' }),
      );
    });
    await waitFor(() => {
      expect(live()).toBe('« notes.txt » mis à la corbeille.');
    });
  });

  it('downloads a file through a short-lived ticket', async () => {
    const user = userEvent.setup();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const { api } = openDrive();
    await user.click(await rowActions('rapport.pdf'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.download }));
    await waitFor(() => {
      expect(click).toHaveBeenCalledOnce();
    });
    expect(api.issueDriveDownload).toHaveBeenCalledOnce();
    click.mockRestore();
  });

  it('offers no download for a folder', async () => {
    const user = userEvent.setup();
    openDrive();
    await user.click(await rowActions('Photos'));
    expect(screen.getByRole('menuitem', { name: fr.drive.rename })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: fr.drive.download })).toBeNull();
  });

  it('uploads the chosen files, lists them and announces the result', async () => {
    const { container, send } = openDrive();
    await screen.findByRole('button', { name: fr.drive.uploadFiles });
    const input = container.querySelector<HTMLInputElement>(
      'input[type="file"][multiple]:not([webkitdirectory])',
    );
    if (input === null) throw new Error('champ de fichiers absent');
    fireEvent.change(input, { target: { files: [new File(['abc'], 'nouveau.txt')] } });
    expect(await screen.findByRole('rowheader', { name: /nouveau\.txt/ })).toBeTruthy();
    expect(send).toHaveBeenCalledOnce();
    const uploads = screen.getByRole('region', { name: fr.drive.uploads.title });
    expect(within(uploads).getByRole('progressbar', { name: 'nouveau.txt' })).toBeTruthy();
    await waitFor(() => {
      expect(live()).toBe('1 fichier téléversé.');
    });
  });

  it('has no axe violation', async () => {
    openDrive();
    await screen.findByRole('table');
    expect(await axeViolations()).toEqual([]);
  });
});

describe('drive: trash', () => {
  it('lists trashed items, restores one and announces it', async () => {
    const user = userEvent.setup();
    openDrive();
    await user.click(await rowActions('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.trash }));
    await waitFor(() => {
      expect(screen.queryByRole('rowheader', { name: /notes\.txt/ })).toBeNull();
    });
    await user.click(screen.getByRole('link', { name: fr.drive.trashLink }));
    expect(
      await screen.findByRole('heading', { level: 1, name: fr.drive.trashPage.title }),
    ).toBeTruthy();
    const row = await screen.findByRole('rowheader', { name: /notes\.txt/ });
    expect(within(row).getByText(/^Mis à la corbeille le /).className).toContain('sm:hidden');
    await user.click(await screen.findByRole('button', { name: 'Restaurer notes.txt' }));
    expect(await screen.findByText(fr.drive.trashPage.empty)).toBeTruthy();
    await waitFor(() => {
      expect(live()).toBe('« notes.txt » restauré.');
    });
  });

  it('empties the trash after a confirmation that focuses Cancel', async () => {
    const user = userEvent.setup();
    const { api } = openDrive();
    await user.click(await rowActions('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.trash }));
    await waitFor(() => {
      expect(screen.queryByRole('rowheader', { name: /notes\.txt/ })).toBeNull();
    });
    await user.click(screen.getByRole('link', { name: fr.drive.trashLink }));
    await user.click(await screen.findByRole('button', { name: fr.drive.trashPage.emptyTrash }));
    const dialog = screen.getByRole('dialog', { name: fr.drive.trashPage.confirmTitle });
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: fr.drive.dialog.cancel }),
    );
    await user.click(within(dialog).getByRole('button', { name: fr.drive.trashPage.confirm }));
    expect(await screen.findByText(fr.drive.trashPage.empty)).toBeTruthy();
    expect(api.emptyDriveTrash).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(live()).toBe(fr.drive.announce.emptied);
    });
  });
});

describe('drive: shell', () => {
  it('the launcher links to Files', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: fr.launcher.button }));
    expect(screen.getByRole('link', { name: fr.launcher.files }).getAttribute('href')).toBe(
      '/drive',
    );
  });

  it('FR and EN have the same keys', () => {
    const keys = (o: object, prefix = ''): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        typeof v === 'object' && v !== null
          ? keys(v as object, `${prefix}${k}.`)
          : [`${prefix}${k}`],
      );
    expect(keys(en).sort()).toEqual(keys(fr).sort());
  });
});

describe('drive: office documents', () => {
  it('shows nothing of the editor when the instance has none', async () => {
    const { api, root } = openDrive();
    await api.createDriveDocument(root.nodeId, 'document', 'bilan');
    expect(await screen.findByRole('rowheader', { name: /bilan\.docx/ })).toBeTruthy();
    await screen.findByRole('meter', { name: fr.drive.quota.label });
    expect(screen.queryByRole('link', { name: 'bilan.docx' })).toBeNull();
    expect(screen.queryByRole('button', { name: fr.drive.office.new })).toBeNull();
  });

  it('opens an editable file on a click, and keeps « Télécharger » in its menu', async () => {
    const user = userEvent.setup();
    const { api, root } = openDrive('/drive', true);
    const file = await api.createDriveDocument(root.nodeId, 'document', 'bilan');
    const link = await screen.findByRole('link', { name: 'bilan.docx' });
    expect(link.getAttribute('href')).toBe(`/drive/edit/${file.nodeId}`);
    expect(screen.queryByRole('link', { name: 'rapport.pdf' })).toBeNull();
    await user.click(await rowActions('bilan.docx'));
    expect(screen.getByRole('menuitem', { name: fr.drive.download })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('creates a document under the chosen name and opens it', async () => {
    const user = userEvent.setup();
    const { api, root } = openDrive('/drive', true);
    await user.click(await screen.findByRole('button', { name: fr.drive.office.new }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      fr.drive.office.document,
      fr.drive.office.spreadsheet,
      fr.drive.office.presentation,
    ]);
    await user.click(screen.getByRole('menuitem', { name: fr.drive.office.spreadsheet }));
    const dialog = await screen.findByRole('dialog', {
      name: fr.drive.office.newTitle.spreadsheet,
    });
    const name = within(dialog).getByRole<HTMLInputElement>('textbox', {
      name: fr.drive.dialog.name,
    });
    expect(name.value).toBe(fr.drive.office.untitled);
    await user.clear(name);
    await user.type(name, 'budget{Enter}');
    await waitFor(() => {
      expect(api.openDriveEditor).toHaveBeenCalled();
    });
    expect(api.createDriveDocument).toHaveBeenCalledWith(root.nodeId, 'spreadsheet', 'budget');
    // Annoncé malgré le changement de page.
    await waitFor(() => {
      expect(live()).toContain('budget.docx');
    });
  });

  it('keeps the dialog open with the reason when the document is refused', async () => {
    const user = userEvent.setup();
    const { api, root } = openDrive('/drive', true);
    await api.createDriveDocument(root.nodeId, 'document', 'bilan');
    await user.click(await screen.findByRole('button', { name: fr.drive.office.new }));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.office.document }));
    const dialog = await screen.findByRole('dialog', { name: fr.drive.office.newTitle.document });
    const name = within(dialog).getByRole('textbox', { name: fr.drive.dialog.name });
    await user.clear(name);
    await user.type(name, 'bilan{Enter}');
    expect(await within(dialog).findByText(fr.problems['name-taken'])).toBeTruthy();
    expect(api.openDriveEditor).not.toHaveBeenCalled();
  });
});
