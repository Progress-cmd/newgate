// Partage entre deux personnes d'un même espace (D-122, D-123), contre la vraie pile de dev : donner un accès, l'ouvrir
// de l'autre côté, copier, passer en modification, retirer.
import type { Locator, Page } from '@playwright/test';
import {
  ALICE,
  CAROL,
  expect,
  expectUsableScreen,
  login,
  newItem,
  openSection,
  signInApart,
  test,
} from './fixtures.ts';

/** Verdict de l'antivirus : quelques secondes, jusqu'à une minute en CI. */
const VERDICT = { timeout: 90_000 };

async function newFolder(page: Page, name: string): Promise<void> {
  await newItem(page, 'Dossier');
  const dialog = page.getByRole('dialog', { name: 'Nouveau dossier' });
  await dialog.getByRole('textbox', { name: 'Nom' }).fill(name);
  await dialog.getByRole('textbox', { name: 'Nom' }).press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
}

async function rowAction(page: Page, name: string, action: string): Promise<void> {
  await page.getByRole('button', { name: `Actions pour ${name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action }).click();
}

const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });

/** Choisit « Partagé avec moi », complète, puis lance la recherche (D-130). */
async function filterShared(page: Page, more: (dialog: Locator) => Promise<void>): Promise<void> {
  await page.getByRole('button', { name: /^Filtres/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Filtrer la recherche' });
  await dialog.getByLabel('Propriétaire').selectOption({ label: 'Partagé avec moi' });
  await more(dialog);
  await dialog.getByRole('button', { name: 'Voir les résultats' }).click();
  await expect(dialog).toBeHidden();
}

test('alice shares a folder with carol, who opens, copies, edits, then loses it', async ({
  page,
  browser,
  guard,
}, info) => {
  test.setTimeout(240_000);
  const folder = `e2e partage ${info.project.name} ${String(Date.now())}`;
  // Carol d'abord : son compte naît à sa première connexion, et l'annuaire ne la connaît pas avant.
  const carol = await signInApart(browser, info, guard, CAROL);
  await carol.goto('/drive');
  await expect(heading(carol, 'Mes fichiers')).toBeVisible();

  await login(page, ALICE);
  await page.goto('/drive');
  await expect(heading(page, 'Mes fichiers')).toBeVisible();
  await newFolder(page, folder);
  await page.getByRole('link', { name: folder, exact: true }).click();
  await expect(heading(page, folder)).toBeVisible();
  await newFolder(page, 'Photos');
  await page
    .locator('input[type="file"]:not([data-folder])')
    .setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('bonjour') });
  const note = page.getByRole('row').filter({ hasText: 'note.txt' });
  await expect(note).toBeVisible();
  await expect(note).not.toContainText('Analyse en cours', VERDICT);

  // --- Donner un accès en lecture.
  await page.goto('/drive');
  await rowAction(page, folder, 'Partager');
  const dialog = page.getByRole('dialog', { name: `Partager « ${folder} »` });
  await dialog.getByRole('combobox', { name: 'Personne ou groupe' }).fill('caro');
  await expect(dialog.getByRole('option', { name: /Carol Acme/ })).toBeVisible();
  await expectUsableScreen(page);
  await dialog.getByRole('option', { name: /Carol Acme/ }).click();
  await dialog.getByRole('button', { name: 'Partager', exact: true }).click();
  const access = dialog.getByRole('combobox', { name: 'Accès de Carol Acme' });
  await expect(access).toHaveValue('viewer');
  await expectUsableScreen(page);

  // --- De l'autre côté : lire et copier, rien d'autre.
  await openSection(carol, 'Partagés avec moi');
  await expect(heading(carol, 'Partagés avec moi')).toBeVisible();
  await expect(carol.getByRole('row').filter({ hasText: folder })).toContainText('Alice Acme');
  await expectUsableScreen(carol);
  await carol.getByRole('button', { name: `Actions pour ${folder}`, exact: true }).click();
  await expect(carol.getByRole('menuitem')).toHaveText([
    'Ouvrir',
    'Télécharger en ZIP',
    'Copier dans mes fichiers',
    'Détails',
  ]);
  await carol.getByRole('menuitem', { name: 'Copier dans mes fichiers' }).click();
  const jobs = carol.getByRole('region', { name: 'Archives, copies et mots de passe' });
  await expect(jobs).toContainText(`« ${folder} » est copié dans Mes fichiers.`, VERDICT);
  await carol.getByRole('link', { name: folder, exact: true }).click();
  await expect(carol.getByText('Partagé par Alice Acme · Lecture')).toBeVisible();
  await expect(carol.getByRole('row').filter({ hasText: 'note.txt' })).toBeVisible();
  // Lecture seule : « Nouveau » est grisé dans la barre latérale, absent là où il flotterait sur la liste.
  const add = carol.getByRole('button', { name: 'Nouveau', exact: true });
  if ((carol.viewportSize()?.width ?? 0) >= 1024) await expect(add).toBeDisabled();
  else await expect(add).toBeHidden();
  await expectUsableScreen(carol);

  // --- Modification : elle ajoute, et Alice le voit.
  await access.selectOption('editor');
  await expect(access).toHaveValue('editor');
  await carol.reload();
  await expect(carol.getByText('Partagé par Alice Acme · Modification')).toBeVisible();
  await newFolder(carol, 'De Carol');

  // --- Chercher sans un mot : le texte, dans ce dossier et ce qu'il contient.
  await filterShared(carol, async (filters) => {
    await filters.getByLabel('Type').selectOption({ label: 'Textes' });
    await filters.getByRole('button', { name: 'Choisir un dossier' }).click();
    await filters.getByRole('button', { name: `Chercher dans « ${folder} »` }).click();
    await expectUsableScreen(carol);
  });
  const chosen = carol.getByRole('group', { name: 'Filtres choisis' });
  await expect(chosen).toContainText(`Dans « ${folder} »`);
  await expect(carol.getByRole('rowheader')).toHaveCount(1);
  await expect(carol.getByRole('rowheader')).toContainText('note.txt');
  await expect(carol.getByRole('rowheader')).toContainText(`Partagés avec moi › ${folder}`);
  await expectUsableScreen(carol);
  await chosen.getByRole('button', { name: 'Tout effacer' }).click();
  await expect(heading(carol, folder)).toBeVisible();
  await dialog.getByRole('button', { name: 'Fermer' }).click();
  await page.getByRole('link', { name: folder, exact: true }).click();
  await expect(page.getByRole('link', { name: 'De Carol', exact: true })).toBeVisible();

  // --- Retrait : plus rien, sauf la copie, qui est à elle.
  await page.goto('/drive');
  await rowAction(page, folder, 'Partager');
  await dialog.getByRole('button', { name: "Retirer l'accès de Carol Acme" }).click();
  await expect(access).toHaveCount(0);
  await carol.reload();
  await expect(
    carol.getByText("Ce dossier n'existe pas ou vous n'y avez pas accès."),
  ).toBeVisible();
  await carol.goto('/drive');
  await filterShared(carol, () => Promise.resolve());
  await expect(carol.getByRole('group', { name: 'Filtres choisis' })).toBeVisible();
  await expect(carol.getByRole('main').getByRole('progressbar')).toHaveCount(0);
  await expect(carol.getByRole('main')).not.toContainText(folder);
  await carol.goto('/drive');
  await carol.getByRole('link', { name: folder, exact: true }).click();
  await expect(carol.getByRole('link', { name: 'Photos', exact: true })).toBeVisible();
  await expect(carol.getByRole('row').filter({ hasText: 'note.txt' })).toBeVisible();
  await carol.context().close();
});
