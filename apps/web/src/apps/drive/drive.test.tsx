import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import en from '../../locales/en.json';
import { ApiError } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import { live, openDrive, rowActions } from './fake-drive.ts';

// Les pages sont chargées à la demande (router.tsx) : sans préchargement, le premier test paie la
// transformation à froid du module dans la fenêtre de findBy, trop courte sous la charge de la CI.
beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

/** Choisit une entrée de « Nouveau » ; rend le bouton. */
async function newItem(user: UserEvent, entry: string) {
  const button = await screen.findByRole('button', { name: fr.drive.new });
  await waitFor(() => {
    expect(button.hasAttribute('disabled')).toBe(false);
  });
  await user.click(button);
  await user.click(screen.getByRole('menuitem', { name: entry }));
  return button;
}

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
    expect(header.className).toContain('md:table-cell');
    const row = within(table).getByRole('rowheader', { name: /notes\.txt/ });
    const date = within(row).getByText(/^Modifié le /);
    expect(date.tagName).toBe('TIME');
    expect(date.parentElement?.className).toContain('md:hidden');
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
    const button = await newItem(user, fr.drive.newFolderEntry);
    const dialog = screen.getByRole('dialog', { name: fr.drive.dialog.newFolderTitle });
    await user.type(
      within(dialog).getByRole('textbox', { name: fr.common.dialog.name }),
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
    await newItem(user, fr.drive.newFolderEntry);
    const input = screen.getByRole('textbox', { name: fr.common.dialog.name });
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
      name: fr.common.dialog.name,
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
      expect(live()).toBe('« rapport.pdf » renommé en « bilan.pdf ». Ctrl+Z pour annuler.');
    });
  });

  it('returns the focus to the row actions when the rename is cancelled', async () => {
    const user = userEvent.setup();
    openDrive();
    await user.click(await rowActions('rapport.pdf'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.rename }));
    const dialog = await screen.findByRole('dialog', { name: 'Renommer « rapport.pdf »' });
    await user.click(within(dialog).getByRole('button', { name: fr.common.dialog.cancel }));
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
      expect(live()).toBe('« notes.txt » déplacé dans « Photos ». Ctrl+Z pour annuler.');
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
      expect(live()).toBe('« notes.txt » mis à la corbeille. Ctrl+Z pour annuler.');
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

  it('downloads a folder, or several items, as one archive', async () => {
    const user = userEvent.setup();
    const hrefs: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      hrefs.push(this.getAttribute('href') ?? '');
    });
    const { api, photos } = openDrive();
    await user.click(await rowActions('Photos'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.archive.action }));
    await waitFor(() => {
      expect(hrefs).toEqual(['/api/v1/drive/archives/t.abc']);
    });
    expect(api.issueDriveArchive).toHaveBeenLastCalledWith([photos.nodeId]);

    await user.click(screen.getByRole('checkbox', { name: 'Sélectionner Photos' }));
    await user.click(screen.getByRole('checkbox', { name: 'Sélectionner rapport.pdf' }));
    await user.click(screen.getByRole('button', { name: fr.drive.archive.action }));
    await waitFor(() => {
      expect(hrefs).toHaveLength(2);
    });
    expect(vi.mocked(api.issueDriveArchive).mock.lastCall?.[0]).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
    click.mockRestore();
  });

  it('says which files the archive leaves out, and starts nothing when none is left', async () => {
    const user = userEvent.setup();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const { api } = openDrive();
    const skipped = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        nodeId: `0193a000-0000-7000-8000-00000000010${String(i)}`,
        name: `virus${String(i)}.exe`,
        reason: 'file-infected' as const,
      }));
    vi.mocked(api.issueDriveArchive).mockResolvedValueOnce({
      url: '/api/v1/drive/archives/t.abc',
      expiresAt: null,
      skipped: skipped(4),
      skippedCount: 250,
    });
    await user.click(await rowActions('Photos'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.archive.action }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      "250 fichiers ne sont pas dans l'archive (virus0.exe, virus1.exe, virus2.exe et 247 de plus).",
    );
    expect(alert.textContent).toContain(fr.drive.archive.reason['file-infected']);
    expect(click).toHaveBeenCalledOnce();

    vi.mocked(api.issueDriveArchive).mockResolvedValueOnce({
      url: null,
      expiresAt: null,
      skipped: skipped(1),
      skippedCount: 1,
    });
    await user.click(await rowActions('Photos'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.archive.action }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        'Ce fichier ne peut pas être téléchargé en ZIP (virus0.exe).',
      );
    });

    // Des raisons différentes : aucune n'est donnée pour toutes.
    vi.mocked(api.issueDriveArchive).mockResolvedValueOnce({
      url: null,
      expiresAt: null,
      skipped: skipped(2).map((s, n) => (n === 0 ? s : { ...s, reason: 'scan-pending' as const })),
      skippedCount: 2,
    });
    await user.click(await rowActions('Photos'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.archive.action }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(fr.drive.archive.reason.mixed);
    });
    expect(click).toHaveBeenCalledOnce();
    click.mockRestore();
  });

  it('explains that an archive is already on its way', async () => {
    const user = userEvent.setup();
    const { api } = openDrive();
    vi.mocked(api.issueDriveArchive).mockRejectedValueOnce(
      new ApiError(429, '/problems/archive-in-progress'),
    );
    await user.click(await rowActions('Photos'));
    await user.click(screen.getByRole('menuitem', { name: fr.drive.archive.action }));
    expect((await screen.findByRole('alert')).textContent).toBe(fr.problems['archive-in-progress']);
  });

  it('uploads the chosen files, lists them and announces the result', async () => {
    const { container, send } = openDrive();
    await screen.findByRole('table');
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
    expect(within(row).getByText(/^Mis à la corbeille le /).parentElement?.className).toContain(
      'md:hidden',
    );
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
      within(dialog).getByRole('button', { name: fr.common.dialog.cancel }),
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
    renderApp();
    await screen.findByRole('navigation', { name: 'Applications' });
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
    await userEvent.click(screen.getByRole('button', { name: fr.drive.new }));
    expect(screen.queryByRole('menuitem', { name: fr.drive.office.document })).toBeNull();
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
    await newItem(user, fr.drive.office.spreadsheet);
    const dialog = await screen.findByRole('dialog', {
      name: fr.drive.office.newTitle.spreadsheet,
    });
    const name = within(dialog).getByRole<HTMLInputElement>('textbox', {
      name: fr.common.dialog.name,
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

  it('creates a text without an Office editor, and opens it', async () => {
    const user = userEvent.setup();
    const { api, root } = openDrive('/drive', false);
    await newItem(user, fr.drive.text.markdown);
    const dialog = await screen.findByRole('dialog', { name: fr.drive.text.newTitle.markdown });
    const name = within(dialog).getByRole('textbox', { name: fr.common.dialog.name });
    await user.clear(name);
    await user.type(name, 'notes{Enter}');
    await waitFor(() => {
      expect(api.readDriveText).toHaveBeenCalled();
    });
    expect(api.createDriveDocument).toHaveBeenCalledWith(root.nodeId, 'markdown', 'notes');
  });

  it('opens a text to edit it from its menu', async () => {
    const user = userEvent.setup();
    const { api } = openDrive('/drive', false);
    await user.click(await rowActions('notes.txt'));
    await user.click(await screen.findByRole('menuitem', { name: fr.drive.text.edit }));
    await waitFor(() => {
      expect(api.readDriveText).toHaveBeenCalled();
    });
  });

  it('keeps the dialog open with the reason when the document is refused', async () => {
    const user = userEvent.setup();
    const { api, root } = openDrive('/drive', true);
    await api.createDriveDocument(root.nodeId, 'document', 'bilan');
    await newItem(user, fr.drive.office.document);
    const dialog = await screen.findByRole('dialog', { name: fr.drive.office.newTitle.document });
    const name = within(dialog).getByRole('textbox', { name: fr.common.dialog.name });
    await user.clear(name);
    await user.type(name, 'bilan{Enter}');
    expect(await within(dialog).findByText(fr.problems['name-taken'])).toBeTruthy();
    expect(api.openDriveEditor).not.toHaveBeenCalled();
  });
});
