// Éditeur de texte (D-129) contre la vraie pile de dev : écrire, retrouver son texte, et ne jamais effacer celui
// de quelqu'un d'autre. La CSP stricte est vérifiée sur chaque page (fixtures.ts).
import type { Page } from '@playwright/test';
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

const VERDICT = { timeout: 90_000 };

const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const field = (page: Page, name: string) => page.getByRole('textbox', { name: `Texte de ${name}` });
const state = (page: Page) => page.locator('[data-text-state]');

async function create(page: Page, kind: string, title: string, name: string): Promise<void> {
  await newItem(page, kind);
  const dialog = page.getByRole('dialog', { name: title });
  await dialog.getByRole('textbox', { name: 'Nom' }).fill(name);
  await dialog.getByRole('textbox', { name: 'Nom' }).press('Enter');
}

async function openFolder(page: Page, name: string): Promise<void> {
  await login(page, ALICE);
  await page.goto('/drive');
  await expect(heading(page, 'Mes fichiers')).toBeVisible();
  await create(page, 'Dossier', 'Nouveau dossier', name);
  await page.getByRole('link', { name, exact: true }).click();
  await expect(heading(page, name)).toBeVisible();
}

async function rowAction(page: Page, name: string, action: string): Promise<void> {
  await page.getByRole('button', { name: `Actions pour ${name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

/** Les comptes de démonstration sont partagés : rien ne reste. */
async function trash(page: Page, folder: string): Promise<void> {
  await page.goto('/drive');
  await rowAction(page, folder, 'Mettre à la corbeille');
  await expect(page.getByRole('link', { name: folder, exact: true })).toBeHidden();
}

test('a new text is written, saved by itself, found again, and keeps one version', async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const folder = `e2e texte ${info.project.name} ${String(Date.now())}`;
  await openFolder(page, folder);
  await create(page, 'Markdown', 'Nouveau fichier Markdown', 'notes');
  const text = field(page, 'notes.md');
  await expect(text).toBeVisible();
  await expect(state(page)).toHaveText('Enregistré');
  await text.click();
  await page.keyboard.type('# Courses', { delay: 30 });
  await page.keyboard.press('Enter');
  await page.keyboard.type('Du pain, <b>du beurre</b>', { delay: 30 });
  await expect(state(page)).toHaveText('Modifié');
  // Tout seul, cinq secondes après la dernière touche.
  await expect(state(page)).toHaveText('Enregistré', { timeout: 15_000 });
  await expectUsableScreen(page);

  // Annuler et rétablir, par les boutons.
  await page.getByRole('button', { name: 'Annuler', exact: true }).click();
  await expect(text).not.toContainText('beurre');
  await page.getByRole('button', { name: 'Rétablir', exact: true }).click();
  await expect(text).toContainText('<b>du beurre</b>');

  // Chercher, puis remplacer.
  await page.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await page.getByRole('textbox', { name: 'Rechercher' }).fill('beurre');
  await page.getByRole('textbox', { name: 'Remplacer par' }).fill('fromage');
  await expectUsableScreen(page);
  await page.getByRole('button', { name: 'Tout remplacer' }).click();
  await expect(text).toContainText('du fromage');
  await page.keyboard.press('Escape');

  // Partir enregistre sans attendre.
  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
  await expect(heading(page, folder)).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'notes.md' });
  await expect(row).not.toContainText('Analyse en cours', VERDICT);

  await rowAction(page, 'notes.md', 'Modifier');
  await expect(text).toContainText('Du pain, <b>du fromage</b>');
  await expect(state(page)).toHaveText('Enregistré');
  await page.getByRole('button', { name: 'Versions' }).click();
  // Le fichier vide de départ, et une seule version pour toute la séance.
  await expect(page.getByRole('dialog').getByRole('listitem')).toHaveCount(2);
  await trash(page, folder);
});

test('two people do not overwrite each other, and a text changed elsewhere is kept beside', async ({
  page,
  browser,
  guard,
}, info) => {
  test.setTimeout(240_000);
  const folder = `e2e texte à deux ${info.project.name} ${String(Date.now())}`;
  // Carol d'abord : son compte naît à sa première connexion, et l'annuaire ne la connaît pas avant.
  const carol = await signInApart(browser, info, guard, CAROL);
  await carol.goto('/drive');
  await expect(heading(carol, 'Mes fichiers')).toBeVisible();
  await openFolder(page, folder);
  await page.locator('input[type="file"]:not([data-folder])').setInputFiles({
    name: 'plan.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('première ligne'),
  });
  const row = page.getByRole('row').filter({ hasText: 'plan.txt' });
  await expect(row).toBeVisible();
  await expect(row).not.toContainText('Analyse en cours', VERDICT);
  await page.goto('/drive');
  await rowAction(page, folder, 'Partager');
  const dialog = page.getByRole('dialog', { name: `Partager « ${folder} »` });
  await dialog.getByRole('combobox', { name: 'Personne ou groupe' }).fill('caro');
  await dialog.getByRole('option', { name: /Carol Acme/ }).click();
  await dialog.getByRole('button', { name: 'Partager', exact: true }).click();
  const access = dialog.getByRole('combobox', { name: 'Accès de Carol Acme' });
  await access.selectOption('editor');
  await expect(access).toHaveValue('editor');
  await dialog.getByRole('button', { name: 'Fermer' }).click();
  await page.getByRole('link', { name: folder, exact: true }).click();

  // Alice écrit : Carol lit, et sait pourquoi.
  await rowAction(page, 'plan.txt', 'Modifier');
  await expect(state(page)).toHaveText('Enregistré');
  await openSection(carol, 'Partagés avec moi');
  await carol.getByRole('link', { name: folder, exact: true }).click();
  await rowAction(carol, 'plan.txt', 'Modifier');
  await expect(carol.getByText(/^Alice Acme modifie ce fichier/)).toBeVisible();
  await expect(field(carol, 'plan.txt')).toHaveAttribute('aria-readonly', 'true');
  await expectUsableScreen(carol);

  // Alice rend le fichier en partant : Carol le prend.
  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
  await expect(heading(page, folder)).toBeVisible();
  const begun = carol.waitForResponse((r) => r.url().endsWith('/text/session') && r.ok());
  await carol.getByRole('button', { name: 'Réessayer' }).click();
  const opened = await begun;
  await expect(state(carol)).toHaveText('Enregistré');
  await field(carol, 'plan.txt').click();
  await carol.keyboard.press('Control+End');
  await carol.keyboard.type(' et la suite de Carol');
  await carol.keyboard.press('Control+s');
  await expect(state(carol)).toHaveText('Enregistré');

  // Le réseau de Carol tombe pendant qu'elle écrit. Le serveur libérerait le fichier au bout de deux minutes : rendu ici
  // à sa place, sans les attendre.
  await carol.context().setOffline(true);
  await carol.keyboard.type(', encore');
  await carol.keyboard.press('Control+s');
  const warning = carol.getByText(/^Le serveur ne répond pas/);
  await expect(warning).toBeVisible();
  // Les boutons ne l'écrasent pas, même à 320 px.
  expect((await warning.boundingBox())?.width).toBeGreaterThan(200);
  await expectUsableScreen(carol);
  const { session } = (await opened.json()) as { session: string };
  const authorization = (await opened.request().allHeaders())['authorization'] ?? '';
  const ended = await page.request.post(`${opened.url()}/end`, {
    headers: { authorization },
    data: { session },
  });
  expect(ended.status()).toBe(204);

  // Alice écrit entre-temps : le texte de Carol n'efface pas le sien, et n'est pas perdu.
  await rowAction(page, 'plan.txt', 'Modifier');
  await expect(state(page)).toHaveText('Enregistré');
  await field(page, 'plan.txt').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(', puis Alice');
  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
  await expect(heading(page, folder)).toBeVisible();
  await carol.context().setOffline(false);
  await expect(
    carol.getByText("Ce fichier a été modifié ailleurs. Votre texte n'est pas enregistré."),
  ).toBeVisible({ timeout: 45_000 });
  await expectUsableScreen(carol);
  await carol.getByRole('button', { name: 'Enregistrer une copie à côté' }).click();
  await expect(
    carol.getByRole('main').getByText(/^Votre texte est dans « plan \(copie du /),
  ).toBeVisible();
  await expect(field(carol, 'plan.txt')).toContainText('la suite de Carol, puis Alice');
  await carol.getByRole('link', { name: 'Retour aux fichiers' }).click();
  await expect(carol.getByRole('row').filter({ hasText: 'plan (copie du' })).toBeVisible();
  await carol.context().close();
  await trash(page, folder);
});
