// Parcours de l'éditeur Office (D-85 à D-87) avec le vrai Collabora : créer, taper, retrouver son texte,
// revenir à une version ; et surtout, quand NewGate refuse un enregistrement, le savoir, pouvoir garder
// son texte et ne pas quitter par mégarde.
import { execFileSync } from 'node:child_process';
import { AxeBuilder } from '@axe-core/playwright';
import { type Dialog, devices, type Page } from '@playwright/test';
import { ALICE, expect, expectTouchTarget, login, test } from './fixtures.ts';

const UNSAVED = 'Vos dernières modifications ne sont pas enregistrées.';

/** Base de dev : seul moyen de mettre une session d'édition dans un état que l'interface évite. */
function sql(statement: string): void {
  execFileSync(
    'docker',
    [
      ...['exec', '-e', 'PGPASSWORD=dev-postgres-password', 'newgate-dev-postgres-1'],
      ...['psql', '-h', '127.0.0.1', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', 'newgate'],
      ...['-c', statement],
    ],
    { stdio: 'pipe' },
  );
}

const nodeId = (page: Page) => {
  const id = /\/drive\/edit\/([0-9a-f-]{36})$/.exec(page.url())?.[1];
  if (id === undefined) throw new Error(`pas une page d'éditeur : ${page.url()}`);
  return id;
};

/** Le contenu du fichier a changé sous la session d'édition : `core` refuse ses enregistrements (409). */
function makeStale(page: Page): void {
  const id = nodeId(page);
  sql(`update drive.edit_tokens set written_blob_id = null, archived = true where node_id = '${id}';
       update drive.edit_locks set archived = false where node_id = '${id}';
       update drive.nodes set content_at = now() where node_id = '${id}';`);
}

const editorFrame = (page: Page) => page.locator('iframe[title^="Éditeur : "]');

/** Attend l'éditeur prêt et passe la visite guidée de Collabora. */
async function ready(page: Page): Promise<void> {
  await expect(page.getByText("Ouverture de l'éditeur")).toBeHidden({ timeout: 60_000 });
  const skip = editorFrame(page).contentFrame().getByRole('button', { name: 'Passer' });
  await skip.click({ timeout: 6_000 }).catch(() => undefined);
  await expect(skip).toBeHidden();
}

/** Nouveau document dans un dossier à soi. */
async function newDocument(page: Page, name: string): Promise<string> {
  await page.goto('/drive');
  const folder = `office ${String(Date.now())}`;
  await page.getByRole('button', { name: 'Nouveau dossier' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'Nom' }).fill(folder);
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: folder, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible();
  await page.getByRole('button', { name: 'Nouveau', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Document' }).click();
  const input = page
    .getByRole('dialog', { name: 'Nouveau document' })
    .getByRole('textbox', { name: 'Nom' });
  await expect(input).toHaveValue('Sans titre');
  await input.fill(name);
  await input.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: `${name}.docx` })).toBeVisible();
  await ready(page);
  return folder;
}

async function type(page: Page, text: string): Promise<void> {
  const box = await editorFrame(page).boundingBox();
  if (box === null) throw new Error('éditeur invisible');
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text, { delay: 40 });
}

async function documentText(page: Page, click: () => Promise<void>): Promise<string> {
  const downloading = page.waitForEvent('download');
  await click();
  const path = await (await downloading).path();
  const xml = execFileSync('unzip', ['-p', path, 'word/document.xml'], { encoding: 'utf8' });
  return xml.replace(/<[^>]+>/g, '');
}

async function storedText(page: Page, file: string): Promise<string> {
  return documentText(page, async () => {
    await page.getByRole('button', { name: `Actions pour ${file}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Télécharger' }).click();
  });
}

/** Aucune violation axe dans la page de NewGate ; l'intérieur de l'iframe est celui de Collabora. */
async function expectAccessible(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .exclude('iframe')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join()}`),
  ).toEqual([]);
}

/** L'éditeur occupe toute la largeur, et toute la hauteur entre la barre et le pied. */
async function expectFullHeight(page: Page, share: number): Promise<void> {
  const size = page.viewportSize() ?? { width: 0, height: 0 };
  const box = await editorFrame(page).boundingBox();
  expect(box?.width).toBe(size.width);
  expect(box?.height ?? 0).toBeGreaterThan(size.height * share);
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    return [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight];
  });
  expect(overflow).toEqual([0, 0]);
}

const refusal = (page: Page) => page.getByRole('alert').filter({ hasText: UNSAVED });

const screenshot = async (page: Page, name: string) => {
  const dir = process.env.E2E_SCREENSHOTS;
  if (dir !== undefined) await page.screenshot({ path: `${dir}/${name}.png` });
};

test('alice writes a document, finds her text again and restores a version', async ({ page }) => {
  const urls: string[] = [];
  const tokens: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  page.on('response', (response) => {
    if (/\/nodes\/[^/]+\/edit$/.test(response.url())) {
      void response.json().then((body: { accessToken: string }) => tokens.push(body.accessToken));
    }
  });
  const questions: string[] = [];
  page.on('dialog', (dialog) => {
    questions.push(dialog.type());
    void dialog.accept();
  });
  await login(page, ALICE);
  const folder = await newDocument(page, 'lettre');
  await expectFullHeight(page, 0.85);
  await expectAccessible(page);
  await type(page, 'Bonjour Alice');
  await screenshot(page, 'bureau-normal');

  // Retour : l'enregistrement part, est attendu, et rien n'est demandé.
  await page.getByRole('link', { name: 'Retour' }).click();
  await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible({
    timeout: 20_000,
  });
  expect(await storedText(page, 'lettre.docx')).toContain('Bonjour Alice');

  // Rouvert d'un clic, sans rien modifier : ni question au retour, ni à la fermeture.
  await page.getByRole('link', { name: 'lettre.docx' }).click();
  await ready(page);
  await page.reload();
  await ready(page);
  await page.getByRole('link', { name: 'Retour' }).click();
  await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible();
  expect(questions).toEqual([]);

  // Version d'avant la frappe, puis retour au texte. Collabora garde le fichier quelques secondes
  // après la fermeture : d'ici là, la restauration est refusée avec un message.
  const restore = async (index: number, before: number, after: number) => {
    await page.getByRole('button', { name: 'Actions pour lettre.docx' }).click();
    await page.getByRole('menuitem', { name: 'Versions' }).click();
    const dialog = page.getByRole('dialog', { name: 'Versions de « lettre.docx »' });
    const items = dialog.getByRole('listitem');
    await expect(items).toHaveCount(before);
    await expect(async () => {
      await items
        .nth(index)
        .getByRole('button', { name: /^Restaurer/ })
        .click();
      await dialog.getByRole('button', { name: 'Restaurer', exact: true }).click();
      await expect(items).toHaveCount(after, { timeout: 2_000 });
    }).toPass({ timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Fermer' }).click();
  };
  await restore(1, 2, 3);
  expect(await storedText(page, 'lettre.docx')).not.toContain('Bonjour');
  await restore(1, 3, 4);
  expect(await storedText(page, 'lettre.docx')).toContain('Bonjour Alice');

  // Le jeton d'édition n'a été ni dans une adresse, ni dans le stockage du navigateur.
  expect(tokens.length).toBeGreaterThan(0);
  const stored = await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
  );
  for (const token of tokens) {
    expect(stored).not.toContain(token);
    expect(urls.filter((url) => url.includes(token) && url.startsWith('http'))).toEqual([]);
  }
});

test('a refused save is told, the text can be kept, and nothing is left by mistake', async ({
  page,
}) => {
  await login(page, ALICE);
  const folder = await newDocument(page, 'refus');
  makeStale(page);
  await type(page, 'Texte refusé par le serveur');
  await page.keyboard.press('Control+s');
  await expect(refusal(page)).toBeVisible({ timeout: 25_000 });
  await expectAccessible(page);
  await expectFullHeight(page, 0.7);
  await screenshot(page, 'bureau-refus');

  // La copie vient du document ouvert : elle contient le texte que le serveur refuse.
  const copy = () => refusal(page).getByRole('button', { name: 'Télécharger ma copie' }).click();
  expect(await documentText(page, copy)).toContain('Texte refusé par le serveur');

  await page.getByRole('link', { name: 'Retour' }).click();
  const question = page.getByRole('dialog', { name: 'Quitter sans enregistrer ?' });
  await expect(question).toBeVisible({ timeout: 20_000 });
  await expect(question.getByRole('button', { name: "Rester dans l'éditeur" })).toBeFocused();
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  await expect(editorFrame(page)).toBeVisible();
  await expect(refusal(page)).toBeVisible();

  await page.getByRole('link', { name: 'Retour' }).click();
  await question.getByRole('button', { name: 'Quitter sans enregistrer' }).click();
  await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible();
  expect(await storedText(page, 'refus.docx')).not.toContain('Texte refusé');
});

test('closing the tab just after a refused save asks first', async ({ page }) => {
  await login(page, ALICE);
  await newDocument(page, 'fermeture');
  makeStale(page);
  await type(page, 'Texte en danger');
  await page.keyboard.press('Control+s');
  // Collabora annonce un succès et l'alerte n'est pas encore là : la question doit l'être.
  await page.waitForTimeout(1_500);
  await expect(refusal(page)).toBeHidden();
  const asking = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const question: Dialog = await asking;
  expect(question.type()).toBe('beforeunload');
  await question.dismiss();
  expect(page.isClosed()).toBe(false);
  await expect(refusal(page)).toBeVisible({ timeout: 25_000 });
});

test('a withdrawn access is told, and the open text can still be kept', async ({ page }) => {
  await login(page, ALICE);
  await newDocument(page, 'retrait');
  const id = nodeId(page);
  await page.route(`**/api/v1/drive/nodes/${id}/edit`, (route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/problem+json',
      body: JSON.stringify({ type: '/problems/not-found', title: 'Introuvable', status: 404 }),
    }),
  );
  sql(`delete from drive.edit_tokens where node_id = '${id}';`);
  await type(page, 'Texte après le retrait');
  await page.keyboard.press('Control+s');
  const alert = page.getByRole('alert').filter({ hasText: 'a expiré ou a été retiré' });
  await expect(alert).toBeVisible({ timeout: 25_000 });
  const copy = () => alert.getByRole('button', { name: 'Télécharger ma copie' }).click();
  expect(await documentText(page, copy)).toContain('Texte après le retrait');
  await alert.getByRole('button', { name: 'Rouvrir le fichier' }).click();
  await page
    .getByRole('dialog', { name: 'Quitter sans enregistrer ?' })
    .getByRole('button', { name: 'Quitter sans enregistrer' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Fichier introuvable' })).toBeVisible();
});

test('an expired token is renewed without a word, and the text is stored', async ({ page }) => {
  await login(page, ALICE);
  const folder = await newDocument(page, 'jeton');
  sql(`delete from drive.edit_tokens where node_id = '${nodeId(page)}';`);
  await type(page, 'Texte avec un nouveau jeton');
  await page.getByRole('link', { name: 'Retour' }).click();
  await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible({
    timeout: 25_000,
  });
  expect(await storedText(page, 'jeton.docx')).toContain('Texte avec un nouveau jeton');
});

test('two tabs on one document keep both texts, in a single version', async ({ page }) => {
  await login(page, ALICE);
  const folder = await newDocument(page, 'duo');
  const other = await page.context().newPage();
  await other.goto(page.url());
  await ready(other);
  await type(page, 'Premier onglet. ');
  await other.bringToFront();
  await type(other, 'Second onglet.');
  await other.getByRole('link', { name: 'Retour' }).click();
  await expect(other.getByRole('heading', { level: 1, name: folder })).toBeVisible({
    timeout: 20_000,
  });
  await page.bringToFront();
  await page.getByRole('link', { name: 'Retour' }).click();
  await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible({
    timeout: 20_000,
  });
  const text = await storedText(page, 'duo.docx');
  expect(text).toContain('Premier onglet.');
  expect(text).toContain('Second onglet.');
  await page.getByRole('button', { name: 'Actions pour duo.docx' }).click();
  await page.getByRole('menuitem', { name: 'Versions' }).click();
  // Le contenu actuel et celui d'avant l'édition.
  await expect(page.getByRole('dialog').getByRole('listitem')).toHaveCount(2);
});

for (const width of [390, 320]) {
  test.describe(`phone, ${String(width)} px`, () => {
    // Un vrai téléphone : Collabora choisit son interface d'après le navigateur, pas la largeur.
    const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
    test.use({
      userAgent,
      deviceScaleFactor,
      isMobile,
      hasTouch,
      viewport: { width, height: 760 },
    });

    test('the editor page fits the screen, with and without the alert', async ({ page }) => {
      await login(page, ALICE);
      await newDocument(page, 'mobile avec un nom assez long pour être coupé');
      await expectFullHeight(page, 0.8);
      await expectAccessible(page);
      await expectTouchTarget(page.getByRole('link', { name: 'Retour' }));
      await expectTouchTarget(page.getByRole('button', { name: 'Versions' }));
      await screenshot(page, `${String(width)}-normal`);
      makeStale(page);
      // Sur téléphone, Collabora ouvre en lecture ; son crayon passe en édition.
      await editorFrame(page).contentFrame().locator('#mobile-edit-button').tap();
      await type(page, 'Texte mobile');
      await page.keyboard.press('Control+s');
      await expect(refusal(page)).toBeVisible({ timeout: 60_000 });
      await expectAccessible(page);
      await expectFullHeight(page, 0.45);
      await screenshot(page, `${String(width)}-refus`);
    });
  });
}
