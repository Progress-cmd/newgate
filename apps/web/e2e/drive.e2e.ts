// Parcours de l'appli Fichiers (phase 1.1), sur Chromium, Firefox et WebKit, et sur mobile (phase 1.2,
// Chrome Android et Safari iOS) : dossiers, téléversement (d'un dossier sur ordinateur, de fichiers
// par le sélecteur sur mobile), téléchargement à l'identique, renommage, déplacement, corbeille,
// quota, cloisonnement.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  openApp,
  openSection,
  test,
  newItem,
} from './fixtures.ts';

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** Arborescence à téléverser : 3 niveaux, un nom en NFD (macOS), un DOCX. */
function folderToUpload(): { dir: string; docx: Buffer } {
  // Dans les résultats de Playwright, vidés au lancement suivant.
  const dir = test.info().outputPath('Projet');
  mkdirSync(join(dir, 'Niveau 2', 'Niveau 3'), { recursive: true });
  // Contenu quelconque : seul l'octet près compte (SHA-256), pas la validité du document.
  const docx = randomBytes(300_000);
  writeFileSync(join(dir, 'rapport.docx'), docx);
  writeFileSync(join(dir, 'Niveau 2', 'Niveau 3', 're\u0301sume\u0301.txt'), 'bonjour\n');
  return { dir, docx };
}

const quota = (page: Page) =>
  page
    // La barre latérale est repliée sur petit écran.
    .getByRole('meter', { name: 'Espace utilisé', includeHidden: true })
    .evaluate((meter) => (meter as HTMLMeterElement).value);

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

async function openFolder(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

test('alice manages her files; bob cannot open them', async ({
  page,
  browser,
  browserName,
}, info) => {
  const sandbox = `e2e ${info.project.name} ${String(Date.now())}`;
  // Sur mobile, ni glisser-déposer ni dossier : le sélecteur de fichiers.
  const mobile = info.project.name.startsWith('mobile-');
  const { dir, docx } = folderToUpload();

  await login(page, ALICE);
  await openApp(page, 'Fichiers');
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
    await newItem(page, 'Téléverser des fichiers');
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

  // Un dossier, puis une sélection, en une archive ZIP qu'un outil ordinaire ouvre.
  const unzip = (archive: string, ...inside: string[]) =>
    execFileSync('unzip', ['-p', archive, ...inside], { maxBuffer: 2 ** 21 });
  const zipping = page.waitForEvent('download');
  await rowAction(page, 'Niveau 2', 'Télécharger en ZIP');
  const folderZip = await zipping;
  // Le WebKit de Playwright remplace toujours les espaces par « _ », quel que soit l'en-tête.
  expect(folderZip.suggestedFilename()).toBe(
    browserName === 'webkit' ? 'Niveau_2.zip' : 'Niveau 2.zip',
  );
  if (!mobile) expect(unzip(await folderZip.path()).toString()).toBe('bonjour\n');
  await page.getByRole('checkbox', { name: 'Sélectionner rapport.docx' }).click();
  await page.getByRole('checkbox', { name: 'Sélectionner Niveau 2' }).click();
  await expectUsableScreen(page);
  const zippingBoth = page.waitForEvent('download');
  await page
    .getByRole('group', { name: 'Actions sur la sélection' })
    .getByRole('button', { name: 'Télécharger en ZIP' })
    .click();
  const both = await zippingBoth;
  expect(both.suggestedFilename()).toBe('Projet.zip');
  expect(sha256(unzip(await both.path(), 'rapport.docx'))).toBe(sha256(docx));
  await page.keyboard.press('Escape');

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
  await openSection(page, 'Corbeille');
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
  await openSection(page, 'Corbeille');
  await page.getByRole('button', { name: 'Vider la corbeille' }).click();
  const confirm = page.getByRole('dialog', { name: 'Vider la corbeille ?' });
  await expect(confirm.getByRole('button', { name: 'Annuler' })).toBeFocused();
  await expectUsableScreen(page);
  await confirm.getByRole('button', { name: 'Supprimer définitivement' }).click();
  await expect(page.getByText('La corbeille est vide.')).toBeVisible();
  await openSection(page, 'Mes fichiers');
  await expect.poll(() => quota(page)).toBeLessThanOrEqual(full - docx.length);
});

test('alice finds, sorts and organizes her files', async ({ page }, info) => {
  const mobile = info.project.name.startsWith('mobile-') || info.project.name.startsWith('reflow-');
  const run = String(Date.now());
  const sandbox = `tri ${info.project.name} ${run}`;
  const payload = (name: string, size: number) => ({
    name,
    mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(size, 'a'),
  });
  const row = (name: string) => page.locator('tr', { has: page.getByText(name, { exact: true }) });
  const box = (name: string) => page.getByRole('checkbox', { name: `Sélectionner ${name}` });
  const bar = page.getByRole('group', { name: 'Actions sur la sélection' });
  const order = () => page.locator('tbody [data-name]').allTextContents();
  const files = [`Été ${run}.txt`, 'b.txt', 'c.txt', 'd.txt'];
  const [summer = '', b = '', c = '', d = ''] = files;

  await login(page, ALICE);
  await page.goto('/drive');
  await newFolder(page, sandbox);
  await openFolder(page, sandbox);
  await newFolder(page, 'Archives');
  await page
    .locator('input[type="file"]:not([data-folder])')
    .setInputFiles([payload(summer, 30), payload(b, 3_000), payload(c, 20), payload(d, 100)]);
  await expect(row(d)).toBeVisible();
  await expect(row(summer)).toBeVisible();

  // Trier par taille : les dossiers restent en tête.
  if (mobile) await page.getByRole('combobox', { name: 'Trier par' }).selectOption('size:desc');
  else await page.getByRole('columnheader', { name: 'Taille' }).getByRole('button').click();
  await expect.poll(order).toEqual(['Archives', b, d, summer, c]);
  await expectUsableScreen(page);

  // La grille, puis retour à la liste ; le tri est gardé.
  await page.getByRole('button', { name: 'Vue en grille' }).click();
  await expect(page.getByRole('list', { name: 'Fichiers', exact: true })).toBeVisible();
  await expectUsableScreen(page);
  await page.getByRole('button', { name: 'Vue en liste' }).click();
  await expect.poll(order).toEqual(['Archives', b, d, summer, c]);

  // Favori, retrouvé dans sa vue.
  await rowAction(page, summer, 'Ajouter aux favoris');
  await openSection(page, 'Favoris');
  await expect(page.getByRole('heading', { level: 1, name: 'Favoris' })).toBeVisible();
  await expect(row(summer)).toContainText(`Mes fichiers › ${sandbox}`);
  await expectUsableScreen(page);
  await rowAction(page, summer, 'Retirer des favoris');
  await expect(row(summer)).toHaveCount(0);

  // Chercher sans accent ni majuscule ; le texte n'entre pas dans l'adresse.
  const search = page.getByRole('searchbox', { name: 'Rechercher dans Fichiers' });
  await search.fill(`ete ${run}`);
  await expect(page.getByRole('heading', { level: 1, name: /^Résultats pour/ })).toBeVisible();
  await expect(row(summer)).toBeVisible();
  expect(page.url()).not.toContain(run);
  await expectUsableScreen(page);
  await rowAction(page, summer, 'Détails');
  const details = page.getByRole('complementary', { name: 'Détails' });
  await expect(details.getByText(`Mes fichiers › ${sandbox}`)).toBeVisible();
  await expectUsableScreen(page);
  await details.getByRole('link', { name: `Mes fichiers › ${sandbox}` }).click();
  await expect(page.getByRole('heading', { level: 1, name: sandbox })).toBeVisible();
  await expect(search).toHaveValue('');

  // Trois fichiers déplacés : à la souris sur ordinateur, par le dialogue sur téléphone.
  for (const name of [b, c, d]) await box(name).click();
  await expect(bar).toContainText('3 sélectionnés');
  await expectUsableScreen(page);
  if (mobile) {
    await bar.getByRole('button', { name: 'Déplacer' }).click();
    const move = page.getByRole('dialog', { name: 'Déplacer 3 éléments' });
    await move.getByRole('button', { name: 'Ouvrir Archives' }).click();
    await move.getByRole('button', { name: 'Déplacer dans « Archives »' }).click();
  } else {
    await row(c).dragTo(row('Archives'));
  }
  await expect.poll(order).toEqual(['Archives', summer]);
  const undo = page.getByRole('button', { name: 'Annuler', exact: true });
  await expect(undo).toBeVisible();
  await expectUsableScreen(page);
  await undo.click();
  await expect.poll(order).toEqual(['Archives', b, d, summer, c]);

  // Clic droit : le menu tient dans l'écran.
  if (!mobile) {
    await row(d).click({ button: 'right' });
    const menu = page.getByRole('menu', { name: `Actions pour ${d}` });
    await expectInViewport(menu);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  }

  // Corbeille à plusieurs, défaite au clavier, puis refaite et restaurée depuis la corbeille.
  await bar
    .or(page.getByRole('group', { name: 'Filtrer par type' }))
    .first()
    .waitFor();
  if (await bar.isVisible()) await bar.getByRole('button', { name: 'Tout désélectionner' }).click();
  for (const name of [b, c]) await box(name).click();
  await bar.getByRole('button', { name: 'Mettre à la corbeille' }).click();
  await expect.poll(order).toEqual(['Archives', d, summer]);
  await page.keyboard.press('Control+z');
  await expect.poll(order).toEqual(['Archives', b, d, summer, c]);
  for (const name of [b, c]) await box(name).click();
  await page.keyboard.press('Delete');
  await expect.poll(order).toEqual(['Archives', d, summer]);
  await openSection(page, 'Corbeille');
  for (const name of [b, c]) await box(name).first().click();
  await bar.getByRole('button', { name: 'Restaurer' }).click();
  await expect(box(b)).toHaveCount(0);
  await expectUsableScreen(page);

  // Ménage.
  await openSection(page, 'Mes fichiers');
  await rowAction(page, sandbox, 'Mettre à la corbeille');
  await expect(page.getByRole('link', { name: sandbox, exact: true })).toHaveCount(0);
});
