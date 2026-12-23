// Couverture de l'éditeur Office (D-85 à D-87) : tableurs et présentations, fonctions secondaires,
// pannes, et autres navigateurs. Les essais marqués @browsers tournent aussi sur Firefox et WebKit, ceux marqués @phone
// sur un téléphone Android et un iPhone.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import type { Page } from '@playwright/test';
import { ALICE, expect, login, test } from './fixtures.ts';
import {
  cells,
  clickAt,
  documentText,
  downloaded,
  editorFrame,
  inspect,
  leave,
  newDocument,
  nodeId,
  ready,
  refusal,
  sql,
  storedFile,
  storedText,
  type,
} from './office-fixtures.ts';

const DOCX = ['word/document.xml', 'word/styles.xml'];
const XLSX = ['xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/styles.xml'];
const PPTX = ['ppt/presentation.xml', 'ppt/slides/slide1.xml'];

const inside = (page: Page) => editorFrame(page).contentFrame();
/** Entrée d'un menu de l'affichage compact (D-99). */
const menuItem = (page: Page, name: string | RegExp) =>
  inside(page)
    .locator('#main-menu')
    .getByRole('menuitem', { name })
    .locator('visible=true')
    .first();

/**
 * Sur une machine lente, l'éditeur occupé ignore le clic : on le refait tant que le menu n'est pas ouvert, jamais
 * sur un menu ouvert, qu'il refermerait.
 */
async function openMenu(page: Page, name: string): Promise<void> {
  const menu = inside(page).locator('#main-menu > li > a').filter({ hasText: name });
  await expect(async () => {
    if ((await menu.getAttribute('aria-expanded')) !== 'true') await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true', { timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
}

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' });

/** L'onglet ne se ferme pas sans question ; elle est refusée, et l'éditeur reste. */
async function expectQuestionOnClose(page: Page): Promise<void> {
  const asking = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const question = await asking;
  expect(question.type()).toBe('beforeunload');
  await question.dismiss();
}

test('a document, a spreadsheet and a presentation are typed, saved and read again @browsers', async ({
  page,
}) => {
  await login(page, ALICE);
  let folder = await newDocument(page, 'lettre');
  await type(page, 'Bonjour Alice');
  await leave(page, folder);
  const letter = inspect(await storedFile(page, 'lettre.docx'), DOCX);
  expect(letter('word/document.xml')).toContain('Bonjour Alice');

  folder = await newDocument(page, 'budget', 'xlsx');
  await clickAt(page, 0.3, 0.5);
  await page.keyboard.press('Control+Home');
  for (const line of ['Loyer', '700', '=A2*12']) {
    await page.keyboard.type(line, { delay: 40 });
    await page.keyboard.press('Enter');
  }
  await leave(page, folder);
  const budget = cells(inspect(await storedFile(page, 'budget.xlsx'), XLSX));
  expect(budget).toEqual({ A1: 'Loyer', A2: '700', A3: '=A2*12' });

  folder = await newDocument(page, 'exposé', 'pptx');
  await clickAt(page, 0.47, 0.5);
  await page.keyboard.type('Mon exposé', { delay: 40 });
  await leave(page, folder);
  const talk = inspect(await storedFile(page, 'exposé.pptx'), PPTX);
  expect(talk('ppt/slides/slide1.xml')).toContain('Mon exposé');
});

/** La fermeture de l'onglet poserait-elle la question ? Demandé à la page, sans la fermer. */
const wouldAsk = (page: Page) =>
  page.evaluate(() => !globalThis.dispatchEvent(new Event('beforeunload', { cancelable: true })));

async function typeInFirstCell(page: Page, text: string): Promise<void> {
  await clickAt(page, 0.3, 0.5);
  await page.keyboard.press('Control+Home');
  await page.keyboard.type(text, { delay: 40 });
}

async function typeComment(page: Page, text: string): Promise<void> {
  await openMenu(page, 'Insertion');
  await menuItem(page, /Commentaire/).click();
  await page.waitForTimeout(1_000);
  await page.keyboard.type(text, { delay: 40 });
}

// La fermeture lance déjà un enregistrement : « Retour » a ses propres essais.
test('closing the tab on an open cell asks first', async ({ page }) => {
  await login(page, ALICE);
  await newDocument(page, 'saisie', 'xlsx');
  await typeInFirstCell(page, '12 rue');
  // L'éditeur n'a rien signalé : l'appli a dû chercher cette saisie, une fois par seconde.
  await page.waitForTimeout(2_500);
  await expectQuestionOnClose(page);
});

test('closing the tab on an open comment asks first', async ({ page }) => {
  await login(page, ALICE);
  await newDocument(page, 'remarque');
  await typeComment(page, 'ma remarque');
  await page.waitForTimeout(2_500);
  await expectQuestionOnClose(page);
});

test('going back at once keeps the open cell, and the open comment @browsers', async ({ page }) => {
  await login(page, ALICE);
  let folder = await newDocument(page, 'cellule', 'xlsx');
  await typeInFirstCell(page, '12 rue');
  await leave(page, folder);
  const sheet = inspect(await storedFile(page, 'cellule.xlsx'), XLSX);
  expect(cells(sheet)).toEqual({ A1: '12 rue' });

  folder = await newDocument(page, 'remarque');
  await typeComment(page, 'ma remarque');
  await leave(page, folder);
  const read = inspect(await storedFile(page, 'remarque.docx'), [...DOCX, 'word/comments.xml']);
  expect(read('word/comments.xml')).toContain('ma remarque');
});

test('going back on a wrong formula asks first: the editor would drop it in silence', async ({
  page,
}) => {
  await login(page, ALICE);
  await newDocument(page, 'fausse', 'xlsx');
  await typeInFirstCell(page, '=1+*');
  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
  const question = page.getByRole('dialog', { name: 'Quitter sans enregistrer ?' });
  await expect(question).toBeVisible({ timeout: 10_000 });
  await question.getByRole('button', { name: "Rester dans l'éditeur" }).click();
  // La fenêtre de correction est là, avec la formule.
  await expect(inside(page).getByRole('button', { name: 'Non', exact: true })).toBeVisible();
});

for (const kind of ['docx', 'xlsx'] as const) {
  test(`what is typed in a stored ${kind} once the network is cut is asked about`, async ({
    page,
  }) => {
    await login(page, ALICE);
    await newDocument(page, 'enregistré', kind);
    if (kind === 'docx') await type(page, 'Avant. ');
    else {
      await typeInFirstCell(page, 'Avant');
      await page.keyboard.press('Enter');
    }
    await page.keyboard.press('Control+s');
    // L'enregistrement prend parfois plus de 5 s sur une machine chargée : attendre sa preuve.
    await page.waitForTimeout(2_000);
    await expect.poll(() => wouldAsk(page), { intervals: [1_000], timeout: 15_000 }).toBe(false);
    await page.waitForTimeout(2_000);
    docker('pause', 'newgate-dev-caddy-1');
    try {
      await page.keyboard.type('Pendant.', { delay: 60 });
      await page.waitForTimeout(9_000);
      await expectQuestionOnClose(page);
    } finally {
      docker('unpause', 'newgate-dev-caddy-1');
    }
  });
}

// La copie qui cherche la cellule part pendant la coupure : sa réponse n'arrivera jamais.
test('a cell typed while the network is cut is asked about once it is back', async ({ page }) => {
  await login(page, ALICE);
  await newDocument(page, 'reprise', 'xlsx');
  await typeInFirstCell(page, 'Avant');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(5_000);
  docker('pause', 'newgate-dev-caddy-1');
  try {
    await page.keyboard.type('12 rue', { delay: 60 });
    await page.waitForTimeout(6_000);
  } finally {
    docker('unpause', 'newgate-dev-caddy-1');
  }
  // L'éditeur se reconnecte, et le serveur répond de nouveau.
  await page.waitForTimeout(15_000);
  await expectQuestionOnClose(page);
});

// Entrées sans issue chez NewGate : sites extérieurs, pages fermées.
const DEAD_ENDS = ['Forum', 'Signaler un problème', 'Audit du serveur'];

test('the display is compact, and the ribbon stays one click away and is remembered (D-99)', async ({
  page,
}) => {
  await login(page, ALICE);
  for (const kind of ['docx', 'xlsx', 'pptx'] as const) {
    const folder = await newDocument(page, 'compact', kind);
    await expect(inside(page).getByRole('tab', { name: 'Accueil' })).toBeHidden();
    await expect(inside(page).locator('#sidebar-dock-wrapper')).toBeHidden();
    // La somme et la moyenne d'une sélection ne se lisent que là.
    await expect(inside(page).locator('#toolbar-down')).toBeVisible({ visible: kind === 'xlsx' });
    await openMenu(page, 'Aide');
    await expect(menuItem(page, 'Raccourcis clavier')).toBeVisible();
    for (const name of DEAD_ENDS) await expect(menuItem(page, name)).toBeHidden();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    // Au clavier, la barre d'outils puis le bouton qui rend la main à l'appli : jamais plus d'un tour.
    const toolbar = inside(page).locator('#overflow-manager-toptoolbar');
    await clickAt(page, 0.5, 0.5);
    for (let region = 0; region < 6; region += 1) {
      await page.keyboard.press('Shift+F6');
      await page.waitForTimeout(400);
      if (await toolbar.evaluate((el) => el === document.activeElement)) break;
    }
    await expect(toolbar).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(inside(page).locator('#newgate-bar-button')).toBeFocused();
    await leave(page, folder);
  }

  await newDocument(page, 'ruban');
  await openMenu(page, 'Affichage');
  await menuItem(page, 'Utiliser la vue en onglets').click();
  await inside(page).getByRole('tab', { name: 'Aide' }).click();
  await expect(inside(page).getByRole('button', { name: 'Raccourcis clavier' })).toBeVisible();
  for (const name of DEAD_ENDS) {
    await expect(inside(page).getByRole('button', { name, exact: true })).toBeHidden();
  }
  await newDocument(page, 'ruban gardé');
  await expect(inside(page).getByRole('tab', { name: 'Accueil' })).toBeVisible();
});

test('the button « Insérer une diapo » adds a slide to the presentation', async ({ page }) => {
  await login(page, ALICE);
  const folder = await newDocument(page, 'diapos', 'pptx', true);
  await inside(page).getByRole('button', { name: 'Insérer une diapo', exact: true }).click();
  await expect(inside(page).getByRole('option', { name: /^aperçu de la page/ })).toHaveCount(2);
  await leave(page, folder);
  const read = inspect(await storedFile(page, 'diapos.pptx'), [...PPTX, 'ppt/slides/slide2.xml']);
  // Deux zones à remplir, et les quatre dispositions du modèle toujours là.
  expect(read('ppt/slides/slide2.xml').match(/<p:ph\b/g)).toHaveLength(2);
  read('ppt/slideLayouts/slideLayout4.xml');
});

test('copy and paste, a picture, the PDF and the shortcuts work through the allow-list @browsers', async ({
  page,
}) => {
  const refused: string[] = [];
  page.on('response', (response) => {
    if (response.url().includes('//office.') && response.status() >= 400) {
      refused.push(`${String(response.status())} ${new URL(response.url()).pathname}`);
    }
  });
  await login(page, ALICE);
  const folder = await newDocument(page, 'fonctions');
  await type(page, 'Écho ');
  const copied = page.waitForResponse((r) => r.url().includes('/cool/clipboard'));
  await page.keyboard.press('Control+a');
  await page.waitForTimeout(500);
  await page.keyboard.press('Control+c');
  expect((await copied).status()).toBe(200);
  await page.waitForTimeout(500);
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Control+v');
  await page.waitForTimeout(1_000);

  const inserted = page.waitForResponse((r) => r.url().includes('/insertfile'));
  await inside(page)
    .locator('#insertgraphic')
    .setInputFiles({
      name: 'point.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      ),
    });
  expect((await inserted).status()).toBe(200);
  await page.waitForTimeout(1_000);
  await page.keyboard.press('Escape');

  await openMenu(page, 'Fichier');
  await menuItem(page, /^Télécharger sous/).click();
  const pdf = await downloaded(page, () => menuItem(page, /PDF/).click());
  expect(execFileSync('head', ['-c', '5', pdf], { encoding: 'utf8' })).toBe('%PDF-');

  await openMenu(page, 'Aide');
  await menuItem(page, 'Raccourcis clavier').click();
  await expect(
    inside(page).getByRole('heading', { name: 'Raccourcis claviers généraux' }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  expect(refused).toEqual([]);

  await leave(page, folder);
  const path = await storedFile(page, 'fonctions.docx');
  const text = inspect(path, DOCX)('word/document.xml').replace(/<[^>]+>/g, '');
  expect(text.match(/Écho/g)).toHaveLength(2);
  expect(execFileSync('unzip', ['-Z1', path], { encoding: 'utf8' })).toMatch(/word\/media\//);
});

test('a full quota is told, and leaves the last save as it was', async ({ page }) => {
  await login(page, ALICE);
  const folder = await newDocument(page, 'quota');
  await type(page, 'Avant. ');
  const id = nodeId(page);
  const HUGE = '1000000000000000';
  const reserve = (sign: string) => {
    sql(`update drive.usage set reserved_bytes = reserved_bytes ${sign} ${HUGE}
         where tenant_id = (select tenant_id from drive.nodes where node_id = '${id}')`);
  };
  await leave(page, folder);
  await page.getByRole('link', { name: 'quota.docx' }).click();
  await ready(page);
  reserve('+');
  try {
    await type(page, 'Trop.');
    await page.keyboard.press('Control+s');
    await expect(refusal(page)).toBeVisible({ timeout: 25_000 });
    await expect(
      inside(page).getByText("dépasse l'espace de stockage restant").last(),
    ).toBeVisible();
    const copy = () => refusal(page).getByRole('button', { name: 'Télécharger ma copie' }).click();
    expect(await documentText(page, copy)).toContain('Avant. Trop.');
    await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
    await page.getByRole('button', { name: 'Quitter sans enregistrer' }).click({ timeout: 25_000 });
    await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible();
    const text = await storedText(page, 'quota.docx');
    expect(text).toContain('Avant.');
    expect(text).not.toContain('Trop');
  } finally {
    reserve('-');
  }
});

test('a last save that never ends is told to the one who leaves', async ({ page }) => {
  await login(page, ALICE);
  const folder = await newDocument(page, 'lent');
  const id = nodeId(page);
  // La base retient l'enregistrement plus longtemps que l'éditeur n'attend.
  const blocker = spawn('docker', [
    ...['exec', '-e', 'PGPASSWORD=dev-postgres-password', 'newgate-dev-postgres-1'],
    ...['psql', '-h', '127.0.0.1', '-U', 'postgres', 'newgate', '-c'],
    `begin; select 1 from drive.nodes where node_id = '${id}' for update; select pg_sleep(32); commit`,
  ]);
  const ended = once(blocker, 'exit');
  await page.waitForTimeout(1_000);
  await type(page, 'Dernier mot');
  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
  const question = page.getByRole('dialog', { name: 'Quitter sans enregistrer ?' });
  await expect(question).toBeVisible({ timeout: 20_000 });
  await expect(refusal(page)).toBeVisible();
  await question.getByRole('button', { name: "Rester dans l'éditeur" }).click();
  await ended;
  // Après un échec, l'éditeur espace ses envois : près d'une demi-minute (mesuré).
  await expect(async () => {
    const again = refusal(page).getByRole('button', { name: "Réessayer l'enregistrement" });
    await again.click({ timeout: 1_000 }).catch(() => undefined);
    await expect(refusal(page)).toBeHidden({ timeout: 12_000 });
  }).toPass({ timeout: 90_000 });
  await leave(page, folder);
  expect(await storedText(page, 'lent.docx')).toContain('Dernier mot');
});

test('what is typed while the network is cut is stored once it is back', async ({ page }) => {
  await login(page, ALICE);
  const folder = await newDocument(page, 'coupure');
  await type(page, 'Avant. ');
  docker('pause', 'newgate-dev-caddy-1');
  try {
    await page.keyboard.type('Pendant. ', { delay: 100 });
    await page.waitForTimeout(11_000);
    await expectQuestionOnClose(page);
  } finally {
    docker('unpause', 'newgate-dev-caddy-1');
  }
  await page.keyboard.type('Après.', { delay: 100 });
  await expect(async () => {
    await page.getByRole('link', { name: 'Retour aux fichiers' }).click({ timeout: 2_000 });
    await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible({
      timeout: 15_000,
    });
  }).toPass({ timeout: 60_000 });
  expect(await storedText(page, 'coupure.docx')).toContain('Avant. Pendant. Après.');
});

test('a phone says what to touch, then edits and saves @phone', async ({ page }) => {
  await login(page, ALICE);
  const folder = await newDocument(page, 'mobile', 'xlsx');
  const hint = page.getByText('Pour modifier, touchez le crayon.', { exact: true });
  await expect(hint).toBeVisible();
  await inside(page).getByRole('button', { name: 'Modifier le document' }).tap();
  const box = await editorFrame(page).boundingBox();
  await page.touchscreen.tap(150, (box?.y ?? 0) + 200);
  await page.waitForTimeout(700);
  await page.touchscreen.tap(150, (box?.y ?? 0) + 200);
  await page.waitForTimeout(150);
  await page.touchscreen.tap(150, (box?.y ?? 0) + 200);
  await page.waitForTimeout(1_000);
  await page.keyboard.type('Lait', { delay: 60 });
  await page.waitForTimeout(1_500);
  await leave(page, folder);
  const read = inspect(await storedFile(page, 'mobile.xlsx'), XLSX);
  expect(Object.values(cells(read))).toEqual(['Lait']);
});

// En dernier : arrête Collabora, donc tous les documents ouverts.
test('an editor killed in the middle of a text loses no save, and opens the file again', async ({
  page,
}) => {
  await login(page, ALICE);
  const folder = await newDocument(page, 'arrêt');
  await type(page, 'Enregistré. ');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(3_000);
  await page.keyboard.type('Perdu.', { delay: 40 });
  await page.waitForTimeout(500);
  docker('kill', 'newgate-dev-collabora-1');
  try {
    await expectQuestionOnClose(page);
    await expect(refusal(page)).toBeVisible({ timeout: 60_000 });
    await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
    await page.getByRole('button', { name: 'Quitter sans enregistrer' }).click({ timeout: 25_000 });
    await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible();
    const text = await storedText(page, 'arrêt.docx');
    expect(text).toContain('Enregistré.');
    expect(text).not.toContain('Perdu');
  } finally {
    docker('start', 'newgate-dev-collabora-1');
  }
  await expect(() => {
    const health = docker('inspect', '-f', '{{.State.Health.Status}}', 'newgate-dev-collabora-1');
    expect(health.trim()).toBe('healthy');
  }).toPass({ timeout: 90_000 });

  // Le verrou du serveur arrêté tient encore, 30 minutes au plus : lecture seule d'ici là.
  await page.getByRole('link', { name: 'arrêt.docx' }).click();
  await ready(page);
  await expect(inside(page).getByRole('button', { name: 'Visualisation' })).toBeVisible();
  const id = nodeId(page);
  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
  // L'appli se souvient que du texte a été laissé, et le dit tant qu'un enregistrement n'a pas réussi.
  await page.getByRole('button', { name: 'Quitter sans enregistrer' }).click({ timeout: 25_000 });
  await page.waitForTimeout(8_000);
  sql(`update drive.edit_locks set expires_at = now() where node_id = '${id}'`);
  await page.getByRole('link', { name: 'arrêt.docx' }).click();
  await ready(page);
  await type(page, 'Suite.');
  await leave(page, folder);
  expect(await storedText(page, 'arrêt.docx')).toContain('Enregistré. Suite.');
});
