// Compresser, protéger et extraire dans Fichiers (D-113 à D-115), contre la vraie pile de dev : l'archive passe par
// l'antivirus, et un outil ordinaire l'ouvre. Le worker et `clamd` sont nécessaires (pnpm dev:worker).
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import {
  ALICE,
  expect,
  expectTouchTarget,
  expectUsableScreen,
  login,
  newItem,
  test,
} from './fixtures.ts';

/** Le worker lit un contenu, passe `clamd`, écrit son verdict : quelques secondes, jusqu'à une minute en CI. */
const VERDICT = { timeout: 90_000 };
const PASSWORD = 'une phrase assez longue';

const cell = (page: Page, name: string) =>
  page.locator('tr').filter({ has: page.getByRole('rowheader', { name, exact: false }) });
async function act(page: Page, name: string, action: string) {
  await page.getByRole('button', { name: `Actions pour ${name}`, exact: true }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: action }).click();
}
const jobs = (page: Page) =>
  page.getByRole('region', { name: 'Archives, copies et mots de passe' });

async function openSandbox(page: Page, sandbox: string) {
  await login(page, ALICE);
  await page.goto('/drive');
  await newItem(page, 'Dossier');
  const create = page.getByRole('dialog', { name: 'Nouveau dossier' });
  await create.getByRole('textbox', { name: 'Nom' }).fill(sandbox);
  await create.getByRole('textbox', { name: 'Nom' }).press('Enter');
  await page.getByRole('link', { name: sandbox, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: sandbox, exact: true })).toBeVisible();
}

test('a folder is compressed, a file protected, and both come back', async ({ page }, info) => {
  test.setTimeout(240_000);
  const sandbox = `e2e archives ${info.project.name} ${String(Date.now())}`;
  // Les travaux finis restent listés une heure : un nom propre à cette exécution les distingue.
  const budget = `budget-${String(Date.now()).slice(-6)}.txt`;
  await openSandbox(page, sandbox);
  await page.locator('input[type="file"]:not([data-folder])').setInputFiles([
    { name: budget, mimeType: 'text/plain', buffer: Buffer.from('secret du budget') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('mes notes') },
  ]);
  for (const name of [budget, 'notes.txt']) {
    await expect(cell(page, name)).toBeVisible();
    await expect(cell(page, name)).not.toContainText('Analyse en cours', VERDICT);
  }

  // Deux fichiers choisis : une archive à côté d'eux, au nom de leur dossier.
  await page.getByRole('checkbox', { name: `Sélectionner ${budget}` }).click();
  await page.getByRole('checkbox', { name: 'Sélectionner notes.txt' }).click();
  await expectUsableScreen(page);
  await page
    .getByRole('group', { name: 'Actions sur la sélection' })
    .getByRole('button', { name: 'Compresser en ZIP' })
    .click();
  await expect(jobs(page)).toContainText(`« ${sandbox}.zip » est prêt.`);
  await expectUsableScreen(page);
  await page.keyboard.press('Escape');

  // Protéger un fichier : son archive est chiffrée, et son nom dit ce qu'elle est.
  await act(page, budget, 'Protéger par mot de passe');
  const protect = page.getByRole('dialog', { name: 'Protéger par mot de passe' });
  await expect(protect.getByLabel('Mot de passe', { exact: true })).toBeFocused();
  await expectUsableScreen(page);
  await protect.getByLabel('Mot de passe', { exact: true }).fill(PASSWORD);
  await protect.getByLabel('Confirmer le mot de passe').fill(PASSWORD);
  await expectTouchTarget(protect.getByRole('button', { name: "Créer l'archive protégée" }));
  await protect.getByRole('button', { name: "Créer l'archive protégée" }).click();
  await expect(protect).toBeHidden();
  await expect(cell(page, `${budget}.zip`)).toContainText('Protégé par mot de passe', VERDICT);

  // Rien à libérer : elle vient d'ici. Un outil ordinaire l'ouvre avec le mot de passe.
  const downloading = page.waitForEvent('download');
  await act(page, `${budget}.zip`, 'Télécharger');
  const file = await (await downloading).path();
  const unzip = (password: string) =>
    execFileSync('7z', ['x', '-so', `-p${password}`, file], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  expect(unzip(PASSWORD).toString()).toBe('secret du budget');
  expect(() => unzip('autre')).toThrow();

  // Extraire : le mot de passe est demandé, puis redemandé s'il est faux.
  await act(page, `${budget}.zip`, 'Extraire ici');
  const ask = page.getByRole('dialog', { name: 'Archive protégée' });
  await ask.getByLabel('Mot de passe', { exact: true }).fill('autre');
  await ask.getByRole('button', { name: 'Extraire' }).click();
  await expect(ask.getByRole('alert')).toContainText("Ce mot de passe n'ouvre pas cette archive.");
  await expectUsableScreen(page);
  await ask.getByLabel('Mot de passe', { exact: true }).fill(PASSWORD);
  await ask.getByRole('button', { name: 'Extraire' }).click();
  await expect(ask).toBeHidden();
  await expect(jobs(page)).toContainText(`Le dossier « ${budget} (2) » est prêt.`);
  await jobs(page)
    .getByRole('link', { name: `Ouvrir le dossier « ${budget} (2) »` })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: `${budget} (2)` })).toBeVisible();
  await expect(cell(page, budget)).toBeVisible();

  // Ménage : le dossier de l'exécution, à la corbeille.
  await page.goto('/drive');
  await act(page, sandbox, 'Mettre à la corbeille');
  await expect(page.getByRole('link', { name: sandbox, exact: true })).toHaveCount(0);
});

test('a document carries its own password, and gives it back', async ({ page }, info) => {
  test.setTimeout(240_000);
  const sandbox = `e2e motdepasse ${info.project.name} ${String(Date.now())}`;
  const contract = `contrat-${String(Date.now()).slice(-6)}`;
  const original = await readFile(
    new URL('../../../modules/drive/src/office/templates/blank.docx', import.meta.url),
  );
  await openSandbox(page, sandbox);
  await page.locator('input[type="file"]:not([data-folder])').setInputFiles({
    name: `${contract}.docx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: original,
  });
  await expect(cell(page, `${contract}.docx`)).toBeVisible();
  await expect(cell(page, `${contract}.docx`)).not.toContainText('Analyse en cours', VERDICT);

  await act(page, `${contract}.docx`, 'Protéger par mot de passe');
  const protect = page.getByRole('dialog', { name: 'Protéger par mot de passe' });
  await expect(protect.getByRole('radio', { name: 'Dans le fichier lui-même' })).toBeChecked();
  await expectUsableScreen(page);
  await protect.getByLabel('Mot de passe', { exact: true }).fill(PASSWORD);
  await protect.getByLabel('Confirmer le mot de passe').fill(PASSWORD);
  await protect.getByRole('checkbox', { name: "Mettre l'original à la corbeille" }).check();
  await protect.getByRole('button', { name: 'Créer la copie protégée' }).click();
  await expect(protect).toBeHidden();
  const locked = `${contract} (protégé).docx`;
  await expect(jobs(page)).toContainText(`« ${locked} » est prêt.`);
  await expect(cell(page, locked)).toContainText('Protégé par mot de passe', VERDICT);
  await expect(cell(page, `${contract}.docx`)).toHaveCount(0);

  // Le contenu est un conteneur chiffré, plus un ZIP.
  const downloading = page.waitForEvent('download');
  await act(page, locked, 'Télécharger');
  const file = await readFile(await (await downloading).path());
  expect(file.subarray(0, 4).toString('hex')).toBe('d0cf11e0');

  // Le nom mène à l'explication, pas à l'éditeur.
  await cell(page, locked).getByRole('button', { name: locked }).first().click();
  const viewer = page.getByRole('dialog', { name: locked });
  await expect(viewer).toContainText('Retirez son mot de passe dans une copie');
  await expectUsableScreen(page);
  await page.keyboard.press('Escape');

  await act(page, locked, 'Retirer le mot de passe');
  const remove = page.getByRole('dialog', { name: 'Retirer le mot de passe' });
  await remove.getByLabel('Mot de passe', { exact: true }).fill('autre');
  await remove.getByRole('button', { name: 'Créer la copie' }).click();
  await expect(remove.getByRole('alert')).toContainText("Ce mot de passe n'ouvre pas ce fichier.");
  await expectUsableScreen(page);
  await remove.getByLabel('Mot de passe', { exact: true }).fill(PASSWORD);
  await remove.getByRole('button', { name: 'Créer la copie' }).click();
  await expect(remove).toBeHidden();
  await expect(jobs(page)).toContainText(`« ${contract}.docx » est prêt, sans mot de passe.`);
  await expect(cell(page, `${contract}.docx`)).toBeVisible();

  await page.goto('/drive');
  await act(page, sandbox, 'Mettre à la corbeille');
  await expect(page.getByRole('link', { name: sandbox, exact: true })).toHaveCount(0);
});
