// Parcours de l'appli Fichiers (phase 1.1), sur Chromium, Firefox et WebKit, et sur mobile (phase 1.2,
// Chrome Android et Safari iOS) : dossiers, téléversement (d'un dossier sur ordinateur, de fichiers
// par le sélecteur sur mobile), téléchargement à l'identique, renommage, déplacement, corbeille,
// quota, cloisonnement.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  ALICE,
  BOB,
  expect,
  expectInViewport,
  expectTouchTarget,
  expectUsableScreen,
  login,
  test,
} from './fixtures.ts';

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** Arborescence à téléverser : 3 niveaux, un nom en NFD (macOS), un DOCX. */
function folderToUpload(): { dir: string; docx: Buffer } {
  const base = mkdtempSync(join(tmpdir(), 'newgate-e2e-'));
  const dir = join(base, 'Projet');
  mkdirSync(join(dir, 'Niveau 2', 'Niveau 3'), { recursive: true });
  // Contenu quelconque : seul l'octet près compte (SHA-256), pas la validité du document.
  const docx = randomBytes(300_000);
  writeFileSync(join(dir, 'rapport.docx'), docx);
  writeFileSync(join(dir, 'Niveau 2', 'Niveau 3', 're\u0301sume\u0301.txt'), 'bonjour\n');
  return { dir, docx };
}

const quota = (page: Page) =>
  page
    .getByRole('meter', { name: 'Espace utilisé' })
    .evaluate((meter) => (meter as HTMLMeterElement).value);

async function newFolder(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Nouveau dossier' }).click();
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

async function openFolder(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

test('alice manages her files; bob cannot open them', async ({ page, browser }, info) => {
  const sandbox = `e2e ${info.project.name} ${String(Date.now())}`;
  // Sur mobile, ni glisser-déposer ni dossier : le sélecteur de fichiers.
  const mobile = info.project.name.startsWith('mobile-');
  const { dir, docx } = folderToUpload();

  await login(page, ALICE);
  await page.getByRole('button', { name: 'Applications' }).click();
  await expectInViewport(page.getByRole('link', { name: 'Fichiers' }));
  await page.getByRole('link', { name: 'Fichiers' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Mes fichiers' })).toBeVisible();
  await expect(page).toHaveTitle('Mes fichiers – Fichiers · NewGate');
  await expectUsableScreen(page);

  // Un dossier par exécution : les comptes de démonstration sont partagés entre navigateurs.
  await newFolder(page, sandbox);
  await openFolder(page, sandbox);
  const sandboxUrl = page.url();
  await newFolder(page, 'Factures 2026');
  await expectUsableScreen(page);
  await expectTouchTarget(page.getByRole('button', { name: 'Actions pour Factures 2026' }));

  const before = await quota(page);
  if (mobile) {
    // Les dossiers à la main, le fichier par le sélecteur ; le quota augmente.
    await newFolder(page, 'Projet');
    await openFolder(page, 'Projet');
    await newFolder(page, 'Niveau 2');
    const choosing = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Téléverser des fichiers' }).click();
    await (await choosing).setFiles(join(dir, 'rapport.docx'));
    await expect(page.getByRole('rowheader', { name: /rapport\.docx/ })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Téléversements' }).getByText('Envoyé'),
    ).toHaveCount(1);
    await expect.poll(() => quota(page)).toBeGreaterThanOrEqual(before + docx.length);
    await expectUsableScreen(page);
  } else {
    // Téléversement d'un dossier entier ; le quota augmente.
    await page.locator('input[type="file"][data-folder]').setInputFiles(dir);
    await expect(page.getByRole('link', { name: 'Projet', exact: true })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Téléversements' }).getByText('Envoyé'),
    ).toHaveCount(2);
    await expect.poll(() => quota(page)).toBeGreaterThanOrEqual(before + docx.length);
    await expectUsableScreen(page);

    // Trois niveaux, nom normalisé en NFC.
    await openFolder(page, 'Projet');
    await openFolder(page, 'Niveau 2');
    await openFolder(page, 'Niveau 3');
    await expect(page.getByRole('rowheader', { name: /résumé\.txt/ })).toBeVisible();
    await expectUsableScreen(page);
    const crumbs = page.getByRole('navigation', { name: "Fil d'Ariane" });
    await crumbs.getByRole('link', { name: 'Projet' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Projet' })).toBeVisible();
  }

  // Téléchargement : octet pour octet.
  const downloading = page.waitForEvent('download');
  await rowAction(page, 'rapport.docx', 'Télécharger');
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('rapport.docx');
  expect(sha256(readFileSync(await download.path()))).toBe(sha256(docx));

  // Versions : un fichier jamais modifié n'a que son contenu actuel, sans rien à restaurer.
  await rowAction(page, 'rapport.docx', 'Versions');
  const versions = page.getByRole('dialog', { name: 'Versions de « rapport.docx »' });
  await expect(versions.getByRole('listitem')).toHaveCount(1);
  await expect(versions.getByText('Version actuelle')).toBeVisible();
  await expect(versions.getByRole('button', { name: /^Restaurer/ })).toHaveCount(0);
  await expectUsableScreen(page);
  const again = page.waitForEvent('download');
  await versions.getByRole('button', { name: /^Télécharger/ }).click();
  expect(sha256(readFileSync(await (await again).path()))).toBe(sha256(docx));
  await versions.getByRole('button', { name: 'Fermer' }).click();
  await expect(versions).toBeHidden();

  // Renommer, déplacer, mettre à la corbeille, restaurer.
  await rowAction(page, 'rapport.docx', 'Renommer');
  const rename = page.getByRole('dialog', { name: 'Renommer « rapport.docx »' });
  await rename.getByRole('textbox', { name: 'Nom' }).fill('bilan.docx');
  await rename.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByRole('rowheader', { name: /bilan\.docx/ })).toBeVisible();

  await rowAction(page, 'bilan.docx', 'Déplacer');
  const move = page.getByRole('dialog', { name: 'Déplacer « bilan.docx »' });
  await move.getByRole('button', { name: 'Ouvrir Niveau 2' }).click();
  await move.getByRole('button', { name: 'Déplacer dans « Niveau 2 »' }).click();
  await expect(move).toBeHidden();
  await expect(page.getByRole('rowheader', { name: /bilan\.docx/ })).toHaveCount(0);

  await openFolder(page, 'Niveau 2');
  await rowAction(page, 'bilan.docx', 'Mettre à la corbeille');
  await expect(page.getByRole('rowheader', { name: /bilan\.docx/ })).toHaveCount(0);
  await page.getByRole('link', { name: 'Corbeille' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Corbeille' })).toBeVisible();
  await expectUsableScreen(page);
  await expectTouchTarget(page.getByRole('button', { name: 'Restaurer bilan.docx' }));
  await page.getByRole('button', { name: 'Restaurer bilan.docx' }).click();
  await expect(page.getByRole('button', { name: 'Restaurer bilan.docx' })).toHaveCount(0);

  // Bob, d'un autre tenant, colle l'adresse du dossier d'Alice : introuvable.
  const bobContext = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'fr-FR' });
  const bob = await bobContext.newPage();
  await login(bob, BOB);
  await bob.goto(sandboxUrl);
  await expect(bob.getByText("Ce dossier n'existe pas ou vous n'y avez pas accès.")).toBeVisible();
  await expectUsableScreen(bob);
  await bobContext.close();

  // Ménage : le dossier de l'exécution à la corbeille, puis la corbeille vidée.
  await page.goto('/drive');
  await expect(page.getByRole('heading', { level: 1, name: 'Mes fichiers' })).toBeVisible();
  const full = await quota(page);
  await rowAction(page, sandbox, 'Mettre à la corbeille');
  await expect(page.getByRole('link', { name: sandbox, exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Corbeille' }).click();
  await page.getByRole('button', { name: 'Vider la corbeille' }).click();
  const confirm = page.getByRole('dialog', { name: 'Vider la corbeille ?' });
  await expect(confirm.getByRole('button', { name: 'Annuler' })).toBeFocused();
  await expectUsableScreen(page);
  await confirm.getByRole('button', { name: 'Supprimer définitivement' }).click();
  await expect(page.getByText('La corbeille est vide.')).toBeVisible();
  await page.getByRole('link', { name: 'Retour à Mes fichiers' }).click();
  await expect.poll(() => quota(page)).toBeLessThanOrEqual(full - docx.length);
});
