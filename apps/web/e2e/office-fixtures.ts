// Gestes communs aux parcours de l'éditeur Office, avec le vrai Collabora.
import { execFileSync } from 'node:child_process';
import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

export const UNSAVED = 'Vos dernières modifications ne sont pas enregistrées.';

/** Base de dev : seul moyen de mettre une session d'édition dans un état que l'interface évite. */
export function sql(statement: string): void {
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

export const nodeId = (page: Page) => {
  const id = /\/drive\/edit\/([0-9a-f-]{36})$/.exec(page.url())?.[1];
  if (id === undefined) throw new Error(`pas une page d'éditeur : ${page.url()}`);
  return id;
};

/** Le contenu du fichier a changé sous la session d'édition : `core` refuse ses enregistrements (409). */
export function makeStale(page: Page): void {
  const id = nodeId(page);
  sql(`update drive.edit_tokens set written_blob_id = null, archived = true where node_id = '${id}';
       update drive.edit_locks set archived = false where node_id = '${id}';
       update drive.nodes set content_at = now() where node_id = '${id}';`);
}

export const editorFrame = (page: Page) => page.locator('iframe[title^="Éditeur : "]');

export const opening = (page: Page) =>
  page.locator('main').getByText("Ouverture de l'éditeur…", { exact: true });

/** Attend l'éditeur prêt. Dans la demi-seconde qui suit l'ouverture, il perd encore des touches. */
export async function ready(page: Page): Promise<void> {
  await expect(editorFrame(page)).toBeVisible({ timeout: 20_000 });
  await expect(opening(page)).toBeHidden({ timeout: 60_000 });
  await page.waitForTimeout(1_500);
}

/**
 * Visite guidée de Collabora déjà vue : il la propose une fois par type de document et par navigateur,
 * donc à chaque essai, et l'attendre coûterait des minutes en tout.
 */
async function skipTour(page: Page): Promise<void> {
  await page.context().addInitScript(() => {
    if (!globalThis.location.host.startsWith('office.')) return;
    for (const type of ['text', 'spreadsheet', 'presentation']) {
      localStorage.setItem(`${type}.onboardingTourSeen`, 'true');
    }
  });
}

const KINDS = {
  docx: { item: 'Document', title: 'Nouveau document' },
  xlsx: { item: 'Tableur', title: 'Nouveau tableur' },
  pptx: { item: 'Présentation', title: 'Nouvelle présentation' },
};
export type Kind = keyof typeof KINDS;

/** Nouveau fichier dans un dossier à soi ; `tour` : avec la visite guidée, que l'on passe. */
export async function newDocument(
  page: Page,
  name: string,
  kind: Kind = 'docx',
  tour = false,
): Promise<string> {
  if (!tour) await skipTour(page);
  await page.goto('/drive');
  const folder = `office ${String(Date.now())}`;
  await page.getByRole('button', { name: 'Nouveau dossier' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'Nom' }).fill(folder);
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: folder, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible();
  await page.getByRole('button', { name: 'Nouveau', exact: true }).click();
  await page.getByRole('menuitem', { name: KINDS[kind].item }).click();
  const input = page
    .getByRole('dialog', { name: KINDS[kind].title })
    .getByRole('textbox', { name: 'Nom' });
  await expect(input).toHaveValue('Sans titre');
  await input.fill(name);
  await input.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: `${name}.${kind}` })).toBeVisible();
  await ready(page);
  if (tour) await editorFrame(page).contentFrame().getByRole('button', { name: 'Passer' }).click();
  return folder;
}

export async function type(page: Page, text: string): Promise<void> {
  await clickAt(page, 0.4, 0.5);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text, { delay: 40 });
}

export async function downloaded(page: Page, click: () => Promise<void>): Promise<string> {
  const downloading = page.waitForEvent('download');
  await click();
  const download = await downloading;
  // saveAs et non path : marche aussi avec un navigateur lancé dans un conteneur.
  const path = test.info().outputPath(`${String(Date.now())}-${download.suggestedFilename()}`);
  await download.saveAs(path);
  return path;
}

export const unzip = (path: string, ...options: string[]) =>
  execFileSync('unzip', [...options.slice(0, 1), path, ...options.slice(1)], { encoding: 'utf8' });

export async function documentText(page: Page, click: () => Promise<void>): Promise<string> {
  const path = await downloaded(page, click);
  return unzip(path, '-p', 'word/document.xml').replace(/<[^>]+>/g, '');
}

/** Chemin, sur le poste, du contenu enregistré dans NewGate. */
export async function storedFile(page: Page, file: string): Promise<string> {
  return downloaded(page, async () => {
    await page.getByRole('button', { name: `Actions pour ${file}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Télécharger' }).click();
  });
}

/** Retour aux fichiers, sans question : tout est enregistré. */
export async function leave(page: Page, folder: string): Promise<void> {
  await page.getByRole('link', { name: 'Retour aux fichiers' }).click();
  await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible({
    timeout: 20_000,
  });
}

export async function storedText(page: Page, file: string): Promise<string> {
  return unzip(await storedFile(page, file), '-p', 'word/document.xml').replace(/<[^>]+>/g, '');
}

/**
 * Structure du fichier rendu par l'éditeur : archive intacte, parties attendues, ni macro, ni objet
 * incorporé, ni lien vers l'extérieur. Rend le texte brut d'une partie.
 */
export function inspect(path: string, parts: string[]): (part: string) => string {
  expect(unzip(path, '-t')).toContain('No errors detected');
  const names = unzip(path, '-Z1').trim().split('\n');
  expect(names).toEqual(expect.arrayContaining(['[Content_Types].xml', '_rels/.rels', ...parts]));
  expect(names.filter((name) => /\.bin$|vba|embeddings|\.\.|^\//i.test(name))).toEqual([]);
  for (const rels of names.filter((name) => name.endsWith('.rels'))) {
    // Les crochets de [Content_Types].xml sont un motif pour unzip ; les .rels n'en ont pas.
    expect(unzip(path, '-p', rels)).not.toContain('TargetMode="External"');
  }
  return (part) => unzip(path, '-p', part);
}

/** Valeurs d'une feuille, telles qu'un tableur les lira : « A1 » → « =formule » ou le texte. */
export function cells(read: (part: string) => string): Record<string, string> {
  const strip = (xml: string) => xml.replace(/<[^>]+>/g, '');
  const shared = [...read('xl/sharedStrings.xml').matchAll(/<si>(.*?)<\/si>/gs)].map((m) =>
    strip(m[1] ?? ''),
  );
  const found = read('xl/worksheets/sheet1.xml').matchAll(/<c r="([A-Z]+\d+)"([^>]*)>(.*?)<\/c>/gs);
  return Object.fromEntries(
    [...found].map(([, ref = '', attributes = '', body = '']) => {
      const formula = /<f[^>]*>([^<]*)<\/f>/.exec(body)?.[1];
      const value = strip(body);
      if (formula !== undefined) return [ref, `=${formula}`];
      return [ref, attributes.includes('t="s"') ? (shared[Number(value)] ?? '') : value];
    }),
  );
}

/** Clique dans l'éditeur, à une fraction de sa largeur et de sa hauteur. */
export async function clickAt(page: Page, x: number, y: number): Promise<void> {
  const box = await editorFrame(page).boundingBox();
  if (box === null) throw new Error('éditeur invisible');
  await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
}

/** Aucune violation axe dans la page de NewGate ; l'intérieur de l'iframe est celui de Collabora. */
export async function expectAccessible(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .exclude('iframe')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join()}`),
  ).toEqual([]);
}

/** L'éditeur occupe toute la largeur, et toute la hauteur entre la barre et le pied. */
export async function expectFullHeight(page: Page, share: number): Promise<void> {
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

export const refusal = (page: Page) => page.getByRole('alert').filter({ hasText: UNSAVED });
