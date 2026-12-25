// Extraire, compresser et protéger dans Fichiers (D-113, D-114).
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type ArchiveJob } from '../../lib/api.ts';
import { axeViolations } from '../../test-support.tsx';
import { live, openDrive, rowActions } from './fake-drive.ts';

const PASSWORD = 'une phrase assez longue';
const withZip = () =>
  openDrive('/drive', false, {
    fill: (d) => {
      d.add('file', d.root.nodeId, 'Vacances.zip', 900);
    },
  });
const choose = async (user: ReturnType<typeof userEvent.setup>, name: string, action: string) => {
  await user.click(await rowActions(name));
  await user.click(await screen.findByRole('menuitem', { name: action }));
};
const update = (jobs: ArchiveJob[], patch: Partial<ArchiveJob>) => {
  const [job] = jobs;
  if (job === undefined) throw new Error('aucun travail');
  Object.assign(job, patch);
};
const panel = () => screen.findByRole('region', { name: 'Archives, copies et mots de passe' });
const SOON = { timeout: 4000 };

describe('archives in the drive', () => {
  it('extracts a ZIP, shows its progress, then what it created', async () => {
    const user = userEvent.setup();
    const { api, jobs, add, root } = withZip();
    await choose(user, 'Vacances.zip', 'Extraire ici');
    expect(api.startDriveExtraction).toHaveBeenCalledWith(expect.any(String), undefined);
    expect(
      await screen.findByText('Extraction de « Vacances »', { selector: 'li *' }),
    ).toBeInstanceOf(HTMLElement);
    update(jobs, { doneBytes: 450, totalBytes: 900 });
    await within(await panel()).findByText(/50\s%/, {}, SOON);
    expect(await axeViolations()).toEqual([]);
    const folder = add('folder', root.nodeId, 'Vacances (2)');
    update(jobs, { state: 'done', name: folder.name, resultId: folder.nodeId });
    await waitFor(() => {
      expect(live()).toBe('Le dossier « Vacances (2) » est prêt.');
    }, SOON);
    expect(await rowActions('Vacances (2)')).toBeInstanceOf(HTMLElement);
    await user.click(screen.getByRole('link', { name: 'Ouvrir le dossier « Vacances (2) »' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Vacances (2)' })).toBeInstanceOf(
      HTMLElement,
    );
  });

  it('lets an old success leave the screen by itself, not a failure', async () => {
    const { api, jobs } = openDrive('/drive', false, {
      fill: (d) => {
        d.startJob({ state: 'done', name: 'Ancien', resultId: d.photos.nodeId });
        d.startJob({ state: 'failed', name: 'Raté', error: 'failed' });
      },
    });
    expect(await screen.findByText('Le dossier « Ancien » est prêt.')).toBeInstanceOf(HTMLElement);
    await waitFor(
      () => {
        expect(screen.queryByText('Le dossier « Ancien » est prêt.')).toBeNull();
      },
      { timeout: 10_000 },
    );
    expect(api.dismissDriveArchiveJob).toHaveBeenCalledTimes(1);
    expect(jobs.map((j) => j.name)).toEqual(['Raté']);
    // Rien n'est annoncé, ni demandé, pour ce qui était déjà fini.
    expect(live()).toBe('');
  }, 15_000);

  it('keeps a success on screen while it holds the focus', async () => {
    const { api } = openDrive('/drive', false, {
      fill: (d) => {
        d.startJob({ state: 'done', name: 'Ancien', resultId: d.photos.nodeId });
      },
    });
    const link = await screen.findByRole('link', { name: 'Ouvrir le dossier « Ancien »' });
    link.focus();
    await new Promise((resolve) => setTimeout(resolve, 8500));
    expect(document.activeElement).toBe(link);
    expect(api.dismissDriveArchiveJob).not.toHaveBeenCalled();
  }, 15_000);

  it('cancels a job', async () => {
    const user = userEvent.setup();
    const { api, jobs } = withZip();
    await choose(user, 'Vacances.zip', 'Extraire ici');
    const id = jobs[0]?.jobId;
    await user.click(await screen.findByRole('button', { name: 'Annuler « Vacances »' }));
    expect(api.cancelDriveArchiveJob).toHaveBeenCalledWith(id);
    await waitFor(() => {
      expect(
        screen.queryByRole('region', { name: 'Archives, copies et mots de passe' }),
      ).toBeNull();
    });
    await waitFor(() => {
      expect(live()).toBe('Annulé.');
    });
  });

  it('shows that it is stopping, then what really happened if it was too late', async () => {
    const user = userEvent.setup();
    const { api, jobs, add, root } = withZip();
    await choose(user, 'Vacances.zip', 'Extraire ici');
    vi.mocked(api.cancelDriveArchiveJob).mockImplementationOnce(() => {
      const [job] = jobs;
      return job === undefined ? Promise.reject(new Error('aucun')) : Promise.resolve({ ...job });
    });
    await user.click(await screen.findByRole('button', { name: 'Annuler « Vacances »' }));
    expect(await screen.findByText('Annulation…')).toBeInstanceOf(HTMLElement);
    expect(screen.queryByRole('button', { name: 'Annuler « Vacances »' })).toBeNull();
    expect(live()).not.toBe('Annulé.');
    const folder = add('folder', root.nodeId, 'Vacances (2)');
    update(jobs, { state: 'done', name: folder.name, resultId: folder.nodeId });
    await waitFor(() => {
      expect(live()).toBe('Le dossier « Vacances (2) » est prêt.');
    }, SOON);
    expect(await rowActions('Vacances (2)')).toBeInstanceOf(HTMLElement);
  });

  it('says so when a job disappears, and reads the folder again', async () => {
    const user = userEvent.setup();
    const { jobs, add, root } = withZip();
    await choose(user, 'Vacances.zip', 'Extraire ici');
    await screen.findByText('Extraction de « Vacances »', { selector: 'li *' });
    // Serveur redémarré, ou travail fini et fermé dans un autre onglet.
    add('folder', root.nodeId, 'Vacances (2)');
    jobs.length = 0;
    const lost = '« Vacances » : ce travail est terminé ou a été interrompu. Vérifiez le dossier.';
    expect(await screen.findByText(lost, { selector: 'li *' }, SOON)).toBeInstanceOf(HTMLElement);
    await waitFor(() => {
      expect(live()).toBe(lost);
    });
    expect(await rowActions('Vacances (2)')).toBeInstanceOf(HTMLElement);
    expect(await axeViolations()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Fermer « Vacances »' }));
    expect(screen.queryByRole('region', { name: 'Archives, copies et mots de passe' })).toBeNull();
  });

  it('asks for the password of an encrypted ZIP, again if it is wrong', async () => {
    const user = userEvent.setup();
    const { api, jobs } = withZip();
    await choose(user, 'Vacances.zip', 'Extraire ici');
    update(jobs, { state: 'failed', error: 'password-required' });
    const dialog = await screen.findByRole('dialog', { name: 'Archive protégée' }, SOON);
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(dialog.textContent).toContain('« Vacances.zip » est protégée');
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'faux');
    await user.click(within(dialog).getByRole('button', { name: 'Extraire' }));
    expect(api.startDriveExtraction).toHaveBeenLastCalledWith(expect.any(String), 'faux');
    expect(jobs).toHaveLength(1);
    update(jobs, { state: 'failed', error: 'wrong-password' });
    const again = await screen.findByRole('dialog', { name: 'Archive protégée' }, SOON);
    expect((await within(again).findByRole('alert')).textContent).toContain(
      "Ce mot de passe n'ouvre pas cette archive.",
    );
    expect(within(again).getByLabelText<HTMLInputElement>('Mot de passe').value).toBe('');
    expect(await axeViolations()).toEqual([]);
    // Fermé, il peut se rouvrir depuis la ligne.
    await user.click(within(again).getByRole('button', { name: 'Annuler' }));
    await user.click(screen.getByRole('button', { name: 'Saisir le mot de passe' }));
    expect(await screen.findByRole('dialog', { name: 'Archive protégée' })).toBeInstanceOf(
      HTMLElement,
    );
  });

  it('says why a job failed, until it is closed', async () => {
    const user = userEvent.setup();
    const { jobs } = withZip();
    await choose(user, 'Vacances.zip', 'Extraire ici');
    update(jobs, { state: 'failed', error: 'quota-exceeded' });
    expect(
      await screen.findByText(
        "Rien n'a été extrait. Votre espace de stockage est plein.",
        {},
        SOON,
      ),
    ).toBeInstanceOf(HTMLElement);
    await user.click(screen.getByRole('button', { name: 'Fermer « Vacances »' }));
    await waitFor(() => {
      expect(
        screen.queryByRole('region', { name: 'Archives, copies et mots de passe' }),
      ).toBeNull();
    });
    expect(jobs).toEqual([]);
  });

  it('compresses several items, and names what was left out', async () => {
    const user = userEvent.setup();
    const { api, jobs, photos } = openDrive();
    await user.click(await screen.findByRole('checkbox', { name: /Photos/ }));
    await user.click(screen.getByRole('checkbox', { name: /notes\.txt/ }));
    const bar = screen.getByRole('group', { name: 'Actions sur la sélection' });
    await user.click(within(bar).getByRole('button', { name: 'Compresser en ZIP' }));
    expect(api.startDriveCompression).toHaveBeenCalledWith({
      nodeIds: expect.arrayContaining([photos.nodeId]) as unknown,
    });
    update(jobs, {
      state: 'done',
      name: 'Mes fichiers.zip',
      skippedCount: 5,
      skipped: [
        { path: 'Photos/a.jpg', reason: 'file-infected' },
        { path: 'b', reason: 'scan-pending' },
        { path: 'c', reason: 'gone' },
        { path: 'd', reason: 'gone' },
      ],
    });
    const list = await screen.findByRole('list', { name: '5 fichiers laissés de côté' }, SOON);
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      "Photos/a.jpg : menace trouvée par l'antivirus",
      'b : analyse antivirus en cours',
      'c : supprimé ou déplacé entre-temps',
      'et 2 autres',
    ]);
    expect(await axeViolations()).toEqual([]);
  });

  it('protects a file: the password twice, what it means, and the original to the trash on demand', async () => {
    const user = userEvent.setup();
    const { api } = openDrive();
    await choose(user, 'notes.txt', 'Protéger par mot de passe…');
    const dialog = await screen.findByRole('dialog', { name: 'Protéger par mot de passe' });
    const field = within(dialog).getByLabelText('Mot de passe');
    const repeat = within(dialog).getByLabelText('Confirmer le mot de passe');
    const submit = within(dialog).getByRole('button', { name: "Créer l'archive protégée" });
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute('type')).toBe('password');
    expect(await axeViolations()).toEqual([]);
    await user.type(field, 'court');
    await user.click(submit);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(within(dialog).getByRole('alert').textContent).toContain('12 caractères au moins');
    await user.clear(field);
    await user.type(field, PASSWORD);
    await user.type(repeat, 'autre chose');
    await user.click(submit);
    expect(within(dialog).getByRole('alert').textContent).toContain('Les deux saisies diffèrent.');
    expect(document.activeElement).toBe(repeat);
    expect(api.startDriveCompression).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Afficher le mot de passe' }));
    expect(field.getAttribute('type')).toBe('text');
    await user.clear(repeat);
    await user.type(repeat, PASSWORD);
    await user.click(
      within(dialog).getByRole('checkbox', { name: /Mettre l'original à la corbeille/ }),
    );
    await user.click(submit);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.startDriveCompression).toHaveBeenCalledWith({
      nodeIds: [expect.any(String)],
      password: PASSWORD,
      trashOriginals: true,
    });
    expect(
      await screen.findByText('Création de « notes.txt.zip »', { selector: 'li *' }),
    ).toBeInstanceOf(HTMLElement);
    // Il ne reste nulle part dans la page.
    expect(document.body.innerHTML).not.toContain(PASSWORD);
  });

  it('says why only a ZIP can carry the password', async () => {
    const user = userEvent.setup();
    openDrive();
    await choose(user, 'notes.txt', 'Protéger par mot de passe…');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('radio')).toBeNull();
    expect(dialog.textContent).toContain('.docx, .xlsx et .pptx');
  });

  it('puts the password inside a PDF by default, or in a ZIP', async () => {
    const user = userEvent.setup();
    const { api, jobs } = openDrive();
    await choose(user, 'rapport.pdf', 'Protéger par mot de passe…');
    const dialog = await screen.findByRole('dialog', { name: 'Protéger par mot de passe' });
    const inside = within(dialog).getByRole<HTMLInputElement>('radio', {
      name: 'Dans le fichier lui-même',
    });
    expect(inside.checked).toBe(true);
    expect(dialog.textContent).toContain("L'aperçu de Fichiers demandera aussi ce mot de passe.");
    expect(await axeViolations()).toEqual([]);
    const field = within(dialog).getByLabelText('Mot de passe');
    const repeat = within(dialog).getByLabelText('Confirmer le mot de passe');
    const submit = within(dialog).getByRole('button', { name: 'Créer la copie protégée' });
    // Un PDF ne retient que 127 octets : 64 « é » en font 128.
    await user.type(field, 'é'.repeat(64));
    await user.click(submit);
    expect(within(dialog).getByRole('alert').textContent).toContain('trop long');
    // Un ZIP l'accepterait.
    await user.click(within(dialog).getByRole('radio', { name: 'Dans une archive ZIP' }));
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(within(dialog).getByRole('button', { name: "Créer l'archive protégée" })).toBeInstanceOf(
      HTMLElement,
    );
    await user.click(inside);
    await user.clear(field);
    await user.type(field, PASSWORD);
    await user.type(repeat, PASSWORD);
    await user.click(
      within(dialog).getByRole('checkbox', { name: /Mettre l'original à la corbeille/ }),
    );
    await user.click(submit);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.startDriveProtection).toHaveBeenCalledWith({
      nodeId: expect.any(String) as unknown,
      name: 'rapport (protégé).pdf',
      password: PASSWORD,
      trashOriginal: true,
    });
    expect(api.startDriveCompression).not.toHaveBeenCalled();
    update(jobs, { state: 'done', originalsTrashed: true });
    await waitFor(() => {
      expect(live()).toBe(
        "« rapport (protégé).pdf » est prêt. Il demande son mot de passe à l'ouverture. L'original est à la corbeille.",
      );
    }, SOON);
    expect(document.body.innerHTML).not.toContain(PASSWORD);
  });

  it('shows that an Office document has a password, not a PDF that may open without one', async () => {
    openDrive('/drive', false, {
      fill: (d) => {
        d.add('file', d.root.nodeId, 'Contrat.docx', 900, { locked: true });
        d.add('file', d.root.nodeId, 'Relevé.pdf', 900, { locked: true });
      },
    });
    const line = async (name: string) =>
      (await rowActions(name)).closest('tr')?.querySelector('[data-scan-line]')?.textContent;
    expect(await line('Contrat.docx')).toBe('Protégé par mot de passe');
    expect(await line('Relevé.pdf')).toBeUndefined();
  });

  it('removes the password of a document, asked again if it is wrong', async () => {
    const user = userEvent.setup();
    const { api, jobs } = openDrive('/drive', false, {
      fill: (d) => {
        d.add('file', d.root.nodeId, 'Contrat (protégé).docx', 900, { locked: true });
      },
    });
    await choose(user, 'Contrat (protégé).docx', 'Retirer le mot de passe…');
    const dialog = await screen.findByRole('dialog', { name: 'Retirer le mot de passe' });
    expect(await axeViolations()).toEqual([]);
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'faux');
    await user.click(within(dialog).getByRole('button', { name: 'Créer la copie' }));
    const input = { nodeId: expect.any(String) as unknown, name: 'Contrat.docx' };
    expect(api.startDriveUnprotection).toHaveBeenLastCalledWith({ ...input, password: 'faux' });
    update(jobs, { state: 'failed', error: 'wrong-password' });
    const again = await screen.findByRole('dialog', { name: 'Retirer le mot de passe' }, SOON);
    expect((await within(again).findByRole('alert')).textContent).toContain(
      "Ce mot de passe n'ouvre pas ce fichier.",
    );
    await user.type(within(again).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(again).getByRole('button', { name: 'Créer la copie' }));
    expect(api.startDriveUnprotection).toHaveBeenLastCalledWith({ ...input, password: PASSWORD });
    expect(api.startDriveExtraction).not.toHaveBeenCalled();
    expect(jobs).toHaveLength(1);
    update(jobs, { state: 'done', name: 'Contrat (2).docx' });
    await waitFor(() => {
      expect(live()).toBe('« Contrat (2).docx » est prêt, sans mot de passe.');
    }, SOON);
  });

  it('says why a document could not be protected', async () => {
    openDrive('/drive', false, {
      fill: (d) => {
        const failed = { state: 'failed', error: 'signed-document' } as const;
        d.startJob({ kind: 'protect', name: 'a.pdf', ...failed });
        d.startJob({ kind: 'unprotect', name: 'b.pdf', ...failed });
      },
    });
    const said = await screen.findAllByText(/signature électronique/, { selector: 'li *' });
    expect(said.map((line) => line.textContent)).toEqual([
      expect.not.stringContaining('ZIP'),
      expect.stringMatching(/^La copie n'a pas été créée\..*ZIP/),
    ]);
  });

  it('keeps the dialog open when the server refuses', async () => {
    const user = userEvent.setup();
    const { api } = openDrive();
    await choose(user, 'notes.txt', 'Protéger par mot de passe…');
    const dialog = await screen.findByRole('dialog');
    vi.mocked(api.startDriveCompression).mockRejectedValueOnce(
      new ApiError(429, '/problems/too-many-archive-jobs'),
    );
    await user.type(within(dialog).getByLabelText('Mot de passe'), PASSWORD);
    await user.type(within(dialog).getByLabelText('Confirmer le mot de passe'), PASSWORD);
    await user.click(within(dialog).getByRole('button', { name: "Créer l'archive protégée" }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      "Cinq travaux sont déjà en attente. Attendez que l'un d'eux finisse.",
    );
  });
});
