// Statuts d'analyse dans Fichiers (D-90, tâche 10), contre la vraie pile de dev : clamd (signatures de
// test) et le worker, qui écrit le verdict. Sur Chromium, Firefox, WebKit et mobile (Chrome Android et
// Safari iOS émulés, 320 px de large).
//
// Aucun virus : EICAR est assemblé à l'exécution (`eicar()`), jamais écrit en clair dans le dépôt, et la
// pile de dev ne connaît que des signatures de test (`NewGate.Test.EICAR`).
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import type { Page } from '@playwright/test';
// Le fichier est pur (aucune dépendance) : pas besoin de tirer testcontainers dans Playwright.
import { eicar } from '../../../packages/testing/src/eicar.ts';
import {
  ALICE,
  APP,
  expect,
  expectTouchTarget,
  expectUsableScreen,
  login,
  test,
} from './fixtures.ts';

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** ZIP à une entrée marquée chiffrée (drapeau 1) : ClamAV répond `Heuristics.Encrypted.Zip` (D-88). */
function encryptedZip(): Buffer {
  const name = Buffer.from('secret.bin');
  const data = randomBytes(64);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(1, 6);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(1, 8);
  central.writeUInt32LE(crc32(data), 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const localPart = Buffer.concat([local, name, data]);
  const centralPart = Buffer.concat([central, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralPart.length, 12);
  end.writeUInt32LE(localPart.length, 16);
  return Buffer.concat([localPart, centralPart, end]);
}

/** Le worker lit un contenu, passe `clamd`, écrit son verdict : quelques secondes, jusqu'à une minute en CI. */
const VERDICT = { timeout: 90_000 };

const row = (page: Page, name: string) =>
  page.getByRole('rowheader', { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });
const cell = (page: Page, name: string) => row(page, name).locator('xpath=ancestor::tr');

async function upload(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page
    .locator('input[type="file"]:not([data-folder])')
    .setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(row(page, name)).toBeVisible();
}

async function openMenu(page: Page, name: string) {
  await page.getByRole('button', { name: `Actions pour ${name}`, exact: true }).click();
  return page.getByRole('menu');
}

test('uploaded files get a verdict that decides what can be done with them', async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  const sandbox = `e2e antivirus ${info.project.name} ${String(Date.now())}`;
  // Un nom de 100 caractères sans espace : il doit se replier, jamais faire défiler la page à 320 px.
  const longName = `eicar-${'a'.repeat(90)}.txt`;
  const clean = randomBytes(4096);
  const archive = encryptedZip();
  let authorization = '';
  page.on('request', (request) => {
    const header = request.headers()['authorization'];
    if (request.url().startsWith(`${APP}/api/`) && header !== undefined) authorization = header;
  });

  await login(page, ALICE);
  await page.goto('/drive');
  await expect(page.getByRole('heading', { level: 1, name: 'Mes fichiers' })).toBeVisible();
  await page.getByRole('button', { name: 'Nouveau dossier' }).click();
  const create = page.getByRole('dialog', { name: 'Nouveau dossier' });
  await create.getByRole('textbox', { name: 'Nom' }).fill(sandbox);
  await create.getByRole('textbox', { name: 'Nom' }).press('Enter');
  await page.getByRole('link', { name: sandbox, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: sandbox, exact: true })).toBeVisible();

  // --- Une menace (EICAR) : annoncée, bloquée, jamais affichée comme téléchargeable.
  await upload(page, longName, eicar());
  await expect(cell(page, longName)).toContainText(/Analyse en cours|Menace détectée/);
  await expect(cell(page, longName)).toContainText(
    /Menace détectée : NewGate\.Test\.EICAR/,
    VERDICT,
  );
  await expectUsableScreen(page);

  const nodeId = await page
    .getByRole('button', { name: `Actions pour ${longName}`, exact: true })
    .getAttribute('data-actions-for');
  expect(nodeId).not.toBeNull();
  const menu = await openMenu(page, longName);
  const download = menu.getByRole('menuitem', { name: /^Télécharger/ });
  await expect(download).toHaveAttribute('aria-disabled', 'true');
  await expect(menu).toContainText(
    'Ce fichier contient une menace et ne peut pas être téléchargé.',
  );
  // Rien à libérer pour une menace ; renommer, déplacer, versions et corbeille restent possibles.
  await expect(menu.getByRole('menuitem', { name: 'Libérer pour moi' })).toHaveCount(0);
  for (const action of ['Versions', 'Renommer', 'Déplacer', 'Mettre à la corbeille']) {
    await expect(menu.getByRole('menuitem', { name: action })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
  }
  await expectUsableScreen(page);
  // Atteinte au clavier ou au clic : aucun effet, le menu reste ouvert, aucun téléchargement.
  let downloads = 0;
  page.on('download', () => (downloads += 1));
  // `force` : Playwright tient une entrée `aria-disabled` pour inactive et attendrait sans fin ; un
  // utilisateur, lui, peut la cliquer.
  await download.click({ force: true });
  await expect(menu).toBeVisible();
  // Même un appel direct est refusé par le serveur (409), jamais un ticket.
  const direct = await page.request.post(`${APP}/api/v1/drive/nodes/${nodeId ?? ''}/download`, {
    headers: { authorization },
  });
  expect(direct.status()).toBe(409);
  expect((await direct.json()) as { type: string }).toMatchObject({
    type: '/problems/file-infected',
  });
  await page.keyboard.press('Escape');
  expect(downloads).toBe(0);

  // --- Un fichier sain : passe sain seul, se télécharge à l'identique.
  await upload(page, 'sain.bin', clean);
  await expect(cell(page, 'sain.bin')).not.toContainText(/Analyse en cours/, VERDICT);
  await expect(cell(page, 'sain.bin')).not.toContainText(/Menace|Archive|Trop/);
  const cleanDownload = page.waitForEvent('download');
  await (await openMenu(page, 'sain.bin')).getByRole('menuitem', { name: 'Télécharger' }).click();
  expect(sha256(readFileSync(await (await cleanDownload).path()))).toBe(sha256(clean));

  // --- Une archive chiffrée : non analysable, libérée par son déposant, puis téléchargée.
  await upload(page, 'secret.zip', archive);
  await expect(cell(page, 'secret.zip')).toContainText(
    'Archive protégée par mot de passe',
    VERDICT,
  );
  const zipMenu = await openMenu(page, 'secret.zip');
  const zipDownload = zipMenu.getByRole('menuitem', { name: /^Télécharger/ });
  await expect(zipDownload).toHaveAttribute('aria-disabled', 'true');
  await expect(zipMenu).toContainText(
    "Ce fichier n'a pas pu être analysé. Libérez-le d'abord pour pouvoir le télécharger.",
  );
  await zipMenu.getByRole('menuitem', { name: 'Libérer pour moi' }).click();
  const release = page.getByRole('dialog', { name: 'Libérer ce fichier pour vous ?' });
  await expect(release).toContainText(
    "Ce fichier n'a pas pu être analysé. Vous seul pourrez le télécharger ; il ne sera ni affiché ni partageable.",
  );
  await expect(release.getByRole('button', { name: 'Annuler' })).toBeFocused();
  await expectTouchTarget(release.getByRole('button', { name: 'Libérer pour moi' }));
  await expectUsableScreen(page);
  await release.getByRole('button', { name: 'Libérer pour moi' }).click();
  await expect(release).toBeHidden();
  await expect(cell(page, 'secret.zip')).toContainText('Libéré pour vous');
  const zipFile = page.waitForEvent('download');
  await (await openMenu(page, 'secret.zip')).getByRole('menuitem', { name: 'Télécharger' }).click();
  expect(sha256(readFileSync(await (await zipFile).path()))).toBe(sha256(archive));
  await expectUsableScreen(page);

  // --- Le panneau des versions dit le statut de chaque contenu.
  await (await openMenu(page, longName)).getByRole('menuitem', { name: 'Versions' }).click();
  const versions = page.getByRole('dialog', { name: /^Versions de/ });
  await expect(versions).toContainText('Menace détectée : NewGate.Test.EICAR');
  await expect(versions.getByRole('button', { name: /^Télécharger/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await expectUsableScreen(page);
  await versions.getByRole('button', { name: 'Fermer' }).click();
  await expect(versions).toBeHidden();

  // Ménage : le dossier de l'exécution à la corbeille, puis la corbeille vidée.
  await page.goto('/drive');
  await expect(page.getByRole('heading', { level: 1, name: 'Mes fichiers' })).toBeVisible();
  await (
    await openMenu(page, sandbox)
  )
    .getByRole('menuitem', { name: 'Mettre à la corbeille' })
    .click();
  await expect(page.getByRole('link', { name: sandbox, exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Corbeille' }).click();
  await page.getByRole('button', { name: 'Vider la corbeille' }).click();
  await page
    .getByRole('dialog', { name: 'Vider la corbeille ?' })
    .getByRole('button', { name: 'Supprimer définitivement' })
    .click();
  await expect(page.getByText('La corbeille est vide.')).toBeVisible();
});
