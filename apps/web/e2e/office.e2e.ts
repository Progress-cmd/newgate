// Parcours de l'éditeur Office (D-85 à D-87) avec le vrai Collabora : créer, taper, retrouver son texte,
// revenir à une version ; et surtout, quand NewGate refuse un enregistrement, le savoir, pouvoir garder
// son texte et ne pas quitter par mégarde.
import { readFileSync } from 'node:fs';
import { type Dialog, devices, type Page } from '@playwright/test';
import { ALICE, expect, expectTouchTarget, login, test } from './fixtures.ts';
import {
  UNSAVED,
  documentText,
  editorFrame,
  expectAccessible,
  expectFullHeight,
  makeStale,
  newDocument,
  nodeId,
  opening,
  ready,
  refusal,
  sql,
  storedText,
  type,
} from './office-fixtures.ts';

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
  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
  await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible({
    timeout: 20_000,
  });
  expect(await storedText(page, 'lettre.docx')).toContain('Bonjour Alice');

  // Rouvert d'un clic, sans rien modifier : ni question au retour, ni à la fermeture.
  await page.getByRole('link', { name: 'lettre.docx' }).click();
  await ready(page);
  await page.reload();
  await ready(page);
  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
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
  // core répond 428 : l'éditeur dit le refus avec nos mots, et ne propose pas d'« abandonner ».
  const inside = editorFrame(page).contentFrame();
  await expect(inside.getByText("NewGate n'a pas enregistré").last()).toBeVisible();
  await expect(inside.getByRole('button', { name: 'Abandonner' })).toHaveCount(0);
  await expectAccessible(page);
  await expectFullHeight(page, 0.65);
  await screenshot(page, 'bureau-refus');

  // La copie vient du document ouvert : elle contient le texte que le serveur refuse.
  const copy = () => refusal(page).getByRole('button', { name: 'Télécharger ma copie' }).click();
  expect(await documentText(page, copy)).toContain('Texte refusé par le serveur');

  // Un nouvel essai échoue aussi : le bandeau donne alors la suite, sans quitter la page sans question.
  await refusal(page).getByRole('button', { name: "Réessayer l'enregistrement" }).click();
  await expect(refusal(page)).toContainText('a de nouveau échoué', { timeout: 20_000 });
  await expectAccessible(page);
  await screenshot(page, 'bureau-refus-nouvel-echec');
  await refusal(page).getByRole('button', { name: 'Rouvrir le fichier' }).click();
  const reopening = page.getByRole('dialog', { name: 'Quitter sans enregistrer ?' });
  await expect(reopening).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(reopening).toBeHidden();

  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
  const question = page.getByRole('dialog', { name: 'Quitter sans enregistrer ?' });
  await expect(question).toBeVisible({ timeout: 20_000 });
  await expect(question.getByRole('button', { name: "Rester dans l'éditeur" })).toBeFocused();
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  await expect(editorFrame(page)).toBeVisible();
  await expect(refusal(page)).toBeVisible();

  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
  await question.getByRole('button', { name: 'Quitter sans enregistrer' }).click();
  await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible();
  expect(await storedText(page, 'refus.docx')).not.toContain('Texte refusé');
});

test('a file opened again after two refusals gets the text back, and keeps the other content', async ({
  page,
}) => {
  await login(page, ALICE);
  await newDocument(page, 'rouvert');
  makeStale(page);
  await type(page, 'Texte repris');
  await page.keyboard.press('Control+s');
  await expect(refusal(page)).toBeVisible({ timeout: 25_000 });
  await refusal(page).getByRole('button', { name: "Réessayer l'enregistrement" }).click();
  await refusal(page)
    .getByRole('button', { name: 'Rouvrir le fichier' })
    .click({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Quitter sans enregistrer' }).click();
  await ready(page);
  // Collabora a gardé le texte en mémoire et demande quoi en faire. Avec la nouvelle session,
  // « Écraser » l'enregistre, et l'ancien contenu devient une version.
  const overwrite = editorFrame(page)
    .contentFrame()
    .getByRole('button', { name: 'Écraser', exact: true });
  await overwrite.last().click({ timeout: 30_000 });
  await expect(refusal(page)).toBeHidden();
  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^office / })).toBeVisible({
    timeout: 20_000,
  });
  expect(await storedText(page, 'rouvert.docx')).toContain('Texte repris');
  await page.getByRole('button', { name: 'Actions pour rouvert.docx', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Versions' }).click();
  await expect(
    page
      .getByRole('dialog')
      .getByRole('button', { name: /^Restaurer/ })
      .first(),
  ).toBeVisible();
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

test('a withdrawn access is told at once, never renewed, and the open text can still be kept', async ({
  page,
}) => {
  await login(page, ALICE);
  await newDocument(page, 'retrait');
  const id = nodeId(page);
  let asked = 0;
  await page.route(`**/api/v1/drive/nodes/${id}/edit`, (route) => {
    asked += 1;
    return route.fulfill({
      status: 404,
      contentType: 'application/problem+json',
      body: JSON.stringify({ type: '/problems/not-found', title: 'Introuvable', status: 404 }),
    });
  });
  // Révocation : le jeton a encore près de 8 heures devant lui.
  sql(`delete from drive.edit_tokens where node_id = '${id}';`);
  await type(page, 'Texte après le retrait');
  await page.keyboard.press('Control+s');
  const alert = page.getByRole('alert').filter({ hasText: 'a pris fin' });
  await expect(alert).toBeVisible({ timeout: 25_000 });
  expect(asked).toBe(0);
  const copy = () => alert.getByRole('button', { name: 'Télécharger ma copie' }).click();
  expect(await documentText(page, copy)).toContain('Texte après le retrait');
  await alert.getByRole('button', { name: 'Rouvrir le fichier' }).click();
  await page
    .getByRole('dialog', { name: 'Quitter sans enregistrer ?' })
    .getByRole('button', { name: 'Quitter sans enregistrer' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Fichier introuvable' })).toBeVisible();
});

test('a tab opened after a refusal knows it; « Abandonner » is told, never taken for a save', async ({
  page,
}) => {
  await login(page, ALICE);
  await newDocument(page, 'second');
  makeStale(page);
  await type(page, 'Texte seulement en mémoire');
  await page.keyboard.press('Control+s');
  await expect(refusal(page)).toBeVisible({ timeout: 25_000 });

  const other = await page.context().newPage();
  await other.goto(page.url());
  await ready(other);
  // Le second onglet affiche le texte refusé : soit il le fait enregistrer, soit il le dit.
  const stored = async () =>
    (await refusal(other).count()) === 0 && (await refusal(page).count()) === 0;
  const told = async () => (await refusal(other).count()) > 0;
  await expect.poll(async () => (await told()) || (await stored()), { timeout: 30_000 }).toBe(true);
  expect(await told()).toBe(true);

  // Le premier reçoit alors la fenêtre de Collabora : le bandeau cite le libellé exact de son bouton.
  await page.bringToFront();
  const discard = editorFrame(page)
    .contentFrame()
    .getByRole('button', { name: 'Abandonner', exact: true });
  await expect(discard.last()).toBeVisible({ timeout: 20_000 });
  await expect(refusal(page)).toContainText('« Abandonner »');
  await discard.last().click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Si vous avez choisi « Abandonner »' }),
  ).toBeVisible({ timeout: 30_000 });
});

test('the English warnings quote the English buttons of the editor', async ({ page }) => {
  const en = JSON.parse(readFileSync('src/locales/en.json', 'utf8')) as {
    drive: { office: { discardWarning: string; overwriteHelp: string } };
  };
  await login(page, ALICE);
  const bundle = page.waitForResponse((r) => r.url().endsWith('/bundle.js'));
  await newDocument(page, 'anglais');
  const source = await (await bundle).text();
  for (const [id, text] of [
    ['discard', en.drive.office.discardWarning],
    ['overwrite', en.drive.office.overwriteHelp],
  ] as const) {
    const label = new RegExp(`id:"${id}-button",text:_\\("([^"]+)"\\)`).exec(source)?.[1];
    expect(label).toBeDefined();
    expect(text).toContain(`"${label ?? ''}"`);
  }
});

test('the keyboard gets out of the editor, to the bar or to the alert', async ({ page }) => {
  await login(page, ALICE);
  await newDocument(page, 'clavier');
  const leaveEditor = async () => {
    await page.keyboard.press('Shift+F6');
    await page.waitForTimeout(400);
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
  };
  await type(page, 'Mot');
  await leaveEditor();
  await expect(page.getByRole('link', { name: 'Retour aux fichiers' })).toBeFocused();
  makeStale(page);
  await type(page, ' de plus');
  await page.keyboard.press('Control+s');
  await expect(refusal(page)).toBeVisible({ timeout: 25_000 });
  await page.keyboard.press('Escape'); // la fenêtre de l'éditeur qui dit le refus
  await type(page, '');
  await leaveEditor();
  await expect(refusal(page).getByRole('button', { name: 'Télécharger ma copie' })).toBeFocused();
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
  await other.getByRole('link', { name: 'Retour aux fichiers' }).click();
  await expect(other.getByRole('heading', { level: 1, name: folder })).toBeVisible({
    timeout: 20_000,
  });
  await page.bringToFront();
  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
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
      await expectTouchTarget(page.getByRole('link', { name: 'Retour aux fichiers' }));
      await expectTouchTarget(page.getByRole('button', { name: 'Versions' }));
      await screenshot(page, `${String(width)}-normal`);

      // Pendant le chargement, le titre garde sa place et l'indicateur est dans la page.
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(/cool\.html/, async (route) => {
        await held;
        await route.continue();
      });
      await page.reload();
      await expect(opening(page)).toBeVisible();
      const title = await page.getByRole('heading', { level: 1 }).boundingBox();
      expect(title?.width ?? 0).toBeGreaterThan(width * 0.3);
      const indicator = await opening(page).boundingBox();
      const centre = (indicator?.x ?? 0) + (indicator?.width ?? 0) / 2;
      expect(Math.abs(centre - width / 2)).toBeLessThan(2);
      await screenshot(page, `${String(width)}-chargement`);
      release();
      await ready(page);
      makeStale(page);
      // Sur téléphone, Collabora ouvre en lecture ; son crayon passe en édition.
      await editorFrame(page).contentFrame().locator('#mobile-edit-button').tap();
      await type(page, 'Texte mobile');
      await page.keyboard.press('Control+s');
      await expect(refusal(page)).toBeVisible({ timeout: 60_000 });
      await expectAccessible(page);
      await expectFullHeight(page, 0.7);
      // Titre court seul visible ; la phrase entière reste pour les lecteurs d'écran.
      const long = await refusal(page).getByText(UNSAVED, { exact: true }).boundingBox();
      expect(long?.width ?? 0).toBeLessThanOrEqual(1);
      const short = await refusal(page).getByText('Non enregistré', { exact: true }).boundingBox();
      const warning = await refusal(page)
        .getByText("Si l'éditeur propose « Abandonner », ne le choisissez pas.", { exact: true })
        .boundingBox();
      const copy = await refusal(page)
        .getByRole('button', { name: 'Télécharger ma copie' })
        .boundingBox();
      expect(short?.height ?? 99).toBeLessThan(24);
      // Deux lignes au plus.
      expect(warning?.height ?? 99).toBeLessThan(48);
      // Sur la même ligne que le bouton, sans passer dessous.
      expect((short?.x ?? 0) + (short?.width ?? 999)).toBeLessThanOrEqual(copy?.x ?? 0);
      expect(warning?.y ?? 0).toBeGreaterThanOrEqual((copy?.y ?? 999) + (copy?.height ?? 0));
      await screenshot(page, `${String(width)}-refus`);

      await refusal(page).getByRole('button', { name: "Plus d'aide" }).tap();
      await refusal(page).getByRole('button', { name: "Réessayer l'enregistrement" }).tap();
      await expect(refusal(page)).toContainText('a de nouveau échoué', { timeout: 20_000 });
      await expectAccessible(page);
      await screenshot(page, `${String(width)}-refus-nouvel-echec`);
      await refusal(page).getByRole('button', { name: "Moins d'aide" }).tap();

      // L'éditeur perd sa session : l'avis tient sur une ligne, et la phrase entière se déplie.
      const url =
        page
          .frames()
          .find((f) => f.url().includes('cool.html'))
          ?.url() ?? '';
      await editorFrame(page).evaluate((frame: HTMLIFrameElement, origin) => {
        const data = JSON.stringify({
          MessageId: 'Session_Closed',
          Values: { Reason: 'OwnerTermination' },
        });
        const source = frame.contentWindow;
        globalThis.dispatchEvent(new MessageEvent('message', { data, origin, source }));
      }, new URL(url).origin);
      const lost = page.getByRole('alert').filter({ hasText: 'elles ont pu disparaître' });
      const heading = await lost.getByText('Texte peut-être perdu', { exact: true }).boundingBox();
      expect(heading?.height ?? 99).toBeLessThan(24);
      await expectAccessible(page);
      await screenshot(page, `${String(width)}-interrompu`);
      await lost.getByRole('button', { name: "Plus d'aide" }).tap();
      const told = await lost.getByText('elles ont pu disparaître').boundingBox();
      expect(told?.width ?? 0).toBeGreaterThan(width * 0.8);
      await screenshot(page, `${String(width)}-interrompu-aide`);
    });
  });
}
