// Deux personnes dans le même document (D-128), avec le vrai Collabora : ce que l'une perd avec son droit, et ce que
// l'autre ne doit pas perdre.
import type { Browser, Page } from '@playwright/test';
import { ALICE, CAROL, expect, login, test } from './fixtures.ts';
import {
  editorFrame,
  leave,
  newDocument,
  nodeId,
  ready,
  storedText,
  type,
} from './office-fixtures.ts';

/** Messages reçus de l'éditeur par cette page, et ce qu'il faut pour lire son presse-papiers. */
function listen(page: Page) {
  const heard = { messages: [] as string[], open: 0 };
  page.on('websocket', (socket) => {
    heard.open += 1;
    socket.on('close', () => (heard.open -= 1));
    socket.on('framereceived', ({ payload }) => {
      heard.messages.push(String(payload).slice(0, 4_000));
    });
  });
  return heard;
}

/** Alice partage le dossier du document avec Carol, d'un autre onglet ; rend le réglage de son accès. */
async function share(alice: Page, folder: string) {
  const tab = await alice.context().newPage();
  await tab.goto('/drive');
  await tab.getByRole('button', { name: `Actions pour ${folder}`, exact: true }).click();
  await tab.getByRole('menuitem', { name: 'Partager' }).click();
  const dialog = tab.getByRole('dialog', { name: `Partager « ${folder} »` });
  await dialog.getByRole('combobox', { name: 'Personne ou groupe' }).fill('caro');
  await dialog.getByRole('option', { name: /Carol Acme/ }).click();
  await dialog.getByRole('button', { name: 'Partager', exact: true }).click();
  const access = dialog.getByRole('combobox', { name: 'Accès de Carol Acme' });
  await expect(access).toHaveValue('viewer');
  await access.selectOption('editor');
  await expect(access).toHaveValue('editor');
  return {
    async reduce() {
      await access.selectOption('viewer');
      await expect(access).toHaveValue('viewer');
    },
    async withdraw() {
      await dialog.getByRole('button', { name: "Retirer l'accès de Carol Acme" }).click();
      await expect(access).toHaveCount(0);
    },
  };
}

async function together(page: Page, browser: Browser) {
  const context = await browser.newContext({
    ...{ ignoreHTTPSErrors: true, locale: 'fr-FR', viewport: { width: 1280, height: 800 } },
  });
  await context.addInitScript(() => {
    if (globalThis.location.host.startsWith('office.')) {
      localStorage.setItem('text.onboardingTourSeen', 'true');
    }
  });
  const carol = await context.newPage();
  const heard = listen(carol);
  // Le compte de Carol naît à sa première connexion : avant, Alice ne la trouverait pas.
  await login(carol, CAROL);
  await carol.goto('/drive');
  await expect(carol.getByRole('heading', { level: 1, name: 'Mes fichiers' })).toBeVisible();
  await login(page, ALICE);
  const folder = await newDocument(page, 'duo');
  const rights = await share(page, folder);
  await page.bringToFront();
  await type(page, 'Alice avant. ');
  await carol.goto(`/drive/edit/${nodeId(page)}`);
  await ready(carol);
  await type(carol, 'Carol avant. ');
  return { carol, context, folder, heard, rights };
}

/** Ce que rend le presse-papiers de l'éditeur à qui détient la clé de cette page, sans passer par sa connexion. */
async function clipboard(page: Page, messages: readonly string[], file: string): Promise<string> {
  const last = (pattern: RegExp) =>
    messages.flatMap((m) => pattern.exec(m)?.[1] ?? []).at(-1) ?? '';
  const source = encodeURIComponent(`http://127.0.0.1:3000/wopi/files/${file}`);
  const server = last(/^coolserver .*"Id": *"([0-9a-f]+)"/i).toUpperCase();
  const view = last(/^status:.*"viewid": (\d+)/);
  const key = last(/^clipboardkey: (\w+)/);
  const response = await page.request.get(
    `https://office.newgate.localhost/cool/clipboard?WOPISrc=${source}&ServerId=${server}&ViewId=${view}&Tag=${key}&MimeType=text/html,text/plain;charset=utf-8`,
  );
  return response.text();
}

const notice = (page: Page, text: string) => page.getByRole('alert').filter({ hasText: text });

test('two people write together; the one who loses the right is out at once, and the other loses nothing', async ({
  page,
  browser,
}) => {
  const { carol, context, folder, heard, rights } = await together(page, browser);
  const id = nodeId(page);
  await carol.keyboard.press('Control+a');
  await carol.keyboard.press('Control+c');
  // Témoin : sa clé rend ce qu'elle a copié.
  await expect.poll(() => clipboard(carol, heard.messages, id)).toContain('Alice avant.');
  await rights.withdraw();
  const alert = notice(carol, 'vous a été retiré');
  await expect(alert).toBeVisible({ timeout: 4_000 });
  await expect(alert.getByRole('button', { name: 'Télécharger ma copie' })).toHaveCount(0);
  // Les mots de l'appli, à la place d'une raison fausse et en anglais.
  await expect(
    editorFrame(carol).contentFrame().getByText('Votre accès à ce fichier vous a été retiré.'),
  ).toBeVisible();
  await expect.poll(() => heard.open).toBe(0);

  const before = heard.messages.length;
  await page.bringToFront();
  await type(page, 'Alice après. ');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(1_000);
  // Rien de ce qui suit ne lui parvient, pas même par la clé de presse-papiers qu'elle a reçue.
  expect(heard.messages.slice(before)).toEqual([]);
  expect(await clipboard(carol, heard.messages, id)).not.toContain('Alice après');

  // Alice ferme juste après sa frappe : son texte est enregistré avec son jeton à elle.
  await page.keyboard.press('ArrowRight');
  await type(page, 'Alice fin.');
  await leave(page, folder);
  const text = await storedText(page, 'duo.docx');
  expect(text).toContain('Alice avant. Carol avant. Alice après. Alice fin.');
  await alert.getByRole('button', { name: 'Rouvrir le fichier' }).click();
  await expect(carol.getByRole('heading', { level: 1, name: 'Fichier introuvable' })).toBeVisible();
  await context.close();
});

test('the one who may only read any more leaves the editor, then reads on', async ({
  page,
  browser,
}) => {
  const { carol, context, heard, rights } = await together(page, browser);
  await rights.reduce();
  const alert = notice(carol, 'seulement le lire');
  await expect(alert).toBeVisible({ timeout: 4_000 });
  await alert.getByRole('button', { name: 'Rouvrir en lecture' }).click();
  await expect(alert).toBeHidden();
  await ready(carol);
  await expect
    .poll(() => heard.messages.filter((m) => m.startsWith('perm:')).at(-1))
    .toMatch(/readonly|view/);
  const before = heard.messages.length;
  await page.bringToFront();
  await type(page, 'Alice encore. ');
  // Elle voit la suite en direct.
  await expect
    .poll(() =>
      heard.messages
        .slice(before)
        .some(
          (m) =>
            m.startsWith('delta:') || m.startsWith('tile:') || m.startsWith('invalidatetiles:'),
        ),
    )
    .toBe(true);
  await context.close();
});

test('the owner who had left takes the document back at once after a withdrawal', async ({
  page,
  browser,
}) => {
  const { carol, context, folder, rights } = await together(page, browser);
  const id = nodeId(page);
  await leave(page, folder);
  await carol.keyboard.type('Carol seule. ', { delay: 40 });
  await rights.withdraw();
  await expect(notice(carol, 'vous a été retiré')).toBeVisible({ timeout: 4_000 });
  await page.goto(`/drive/edit/${id}`);
  await ready(page);
  // Ni lecture seule jusqu'à l'échéance d'un verrou, ni texte de Carol à moitié gardé.
  await type(page, 'Alice reprend.');
  await leave(page, folder);
  expect(await storedText(page, 'duo.docx')).toMatch(
    /Alice avant\. Carol avant\. (Carol seule\. )?Alice reprend\./,
  );
  await context.close();
});
